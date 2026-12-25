import type { PlatformName } from '../domain/contracts/platform.js';
import type { PublishExecutionResult } from '../domain/contracts/publish.js';
import type { PublishTargetKind, PublishTargetRoute } from '../domain/publish/types.js';
import { parseEnvInt } from '../lib/env-parse.js';
import { httpRequest, UnsafeOutboundUrlError } from '../lib/http-client.js';
import { createLogger } from '../lib/logger.js';
import { recordObservabilityEvent } from '../services/observability.js';

const log = createLogger('sidecar-webhook');

const SAFE_SIDECAR_ERROR_REASONS = new Set([
  'auth',
  'sidecar_auth_unconfigured',
  'not_configured',
  'invalid_payload',
  'unsupported_target',
  'upstream_error',
  'onebot_http_error',
  'rate_limited',
  'mock_mode_forbidden_in_production',
  'missing_group_id',
  'missing_user_id',
]);

const SAFE_SIDECAR_OK_REASONS = new Set([
  ...SAFE_SIDECAR_ERROR_REASONS,
  'sidecar_webhook_ok',
  'sidecar_publish_ok',
  'onebot_http_ok',
  'qq_sidecar_publish_ok',
  'douyin_sidecar_publish_ok',
  'manual_review',
  'duplicate_reply',
  'dry_run',
  'accepted',
  'queued',
  'skipped',
  'blocked_by_policy',
  'sidecar_rejected',
  'upstream_invalid_response',
]);

function sanitizeSidecarReason(raw: unknown, fallback: string, allowlist: Set<string>): string {
  if (typeof raw !== 'string') {
    return fallback;
  }
  const trimmed = raw.trim();
  if (!trimmed || !allowlist.has(trimmed)) {
    return fallback;
  }
  return trimmed;
}

function parseValidPublishedAt(raw: unknown): Date {
  if (typeof raw === 'string' && raw.trim()) {
    const parsed = new Date(raw.trim());
    if (!Number.isNaN(parsed.getTime())) {
      return parsed;
    }
  }
  return new Date();
}

function getPlatformEnvPrefix(platform: PlatformName): string {
  return `PLATFORM_${platform.toUpperCase()}`;
}

export interface SidecarWebhookPublishPayload {
  platform: PlatformName;
  target_kind?: PublishTargetKind;
  comment_id: string;
  canonical_id?: string;
  container_id?: string;
  parent_external_id?: string;
  routing_metadata?: Record<string, string>;
  reply_text: string;
  force_publish: boolean;
  trace_id: string;
}

export interface SidecarWebhookConfig {
  envPrefix: string;
  webhookUrlEnv: string;
  webhookTokenEnv: string;
  webhookUrl?: string;
  hasToken: boolean;
}

export function getSidecarWebhookConfig(platform: PlatformName): SidecarWebhookConfig {
  const envPrefix = getPlatformEnvPrefix(platform);
  const webhookUrlEnv = `${envPrefix}_WEBHOOK_URL`;
  const webhookTokenEnv = `${envPrefix}_WEBHOOK_TOKEN`;
  const webhookUrl = process.env[webhookUrlEnv];
  const webhookToken = process.env[webhookTokenEnv];

  return {
    envPrefix,
    webhookUrlEnv,
    webhookTokenEnv,
    webhookUrl,
    hasToken: Boolean(webhookToken),
  };
}

export function buildSidecarWebhookPayload(input: {
  platform: PlatformName;
  commentId: string;
  canonicalId?: string;
  targetKind?: PublishTargetKind;
  route?: PublishTargetRoute;
  replyText: string;
  forcePublish: boolean;
  traceId: string;
}): SidecarWebhookPublishPayload {
  return {
    platform: input.platform,
    target_kind: input.targetKind,
    comment_id: input.commentId,
    canonical_id: input.canonicalId,
    container_id: input.route?.containerId,
    parent_external_id: input.route?.parentExternalId,
    routing_metadata: input.route?.metadata,
    reply_text: input.replyText,
    force_publish: input.forcePublish,
    trace_id: input.traceId,
  };
}

export async function publishViaSidecarWebhook(input: {
  platform: PlatformName;
  commentId: string;
  canonicalId?: string;
  targetKind?: PublishTargetKind;
  route?: PublishTargetRoute;
  replyText: string;
  forcePublish: boolean;
  traceId: string;
}): Promise<PublishExecutionResult> {
  const config = getSidecarWebhookConfig(input.platform);
  const webhookUrl = config.webhookUrl;
  const webhookToken = process.env[config.webhookTokenEnv];

  if (!webhookUrl) {
    return { published: false, reason: 'not_configured' };
  }

  try {
    // Sidecar webhooks may target local loopback / internal Docker services, but cloud metadata
    // endpoints (169.254.169.254, metadata.google.internal, etc.) and non-HTTP schemes are always blocked.
    const timeoutSeconds = parseEnvInt(process.env.SIDECAR_WEBHOOK_TIMEOUT_SECONDS, 15, 1, 300);
    const response = await httpRequest<unknown>(webhookUrl, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'X-Trace-Id': input.traceId,
        ...(webhookToken ? { Authorization: `Bearer ${webhookToken}` } : {}),
      },
      body: JSON.stringify(buildSidecarWebhookPayload(input)),
      timeoutMs: timeoutSeconds * 1000,
      urlGuard: { allowPrivate: true, allowHttp: true },
      responseType: 'auto',
    });

    if (!response.ok) {
      const parsed =
        response.data && typeof response.data === 'object' && !Array.isArray(response.data)
          ? (response.data as Record<string, unknown>)
          : undefined;
      const rawErrReason =
        parsed && typeof parsed.reason === 'string' && parsed.reason.trim() ? parsed.reason : parsed?.wording;
      const safeReason = sanitizeSidecarReason(
        rawErrReason,
        `sidecar_http_${response.status}`,
        SAFE_SIDECAR_ERROR_REASONS,
      );
      return { published: false, reason: safeReason };
    }

    // Fail-closed on non-JSON HTTP 200 responses (e.g. HTML login/proxy pages) rather than
    // treating an empty parse fallback as published: true.
    if (response.jsonError !== undefined) {
      log.warn('sidecar_webhook_invalid_json', {
        platform: input.platform,
        comment_id: input.commentId,
        trace_id: input.traceId,
        status: response.status,
      });
      return { published: false, reason: 'upstream_invalid_response' };
    }
    const rawPayload = response.data;
    if (!rawPayload || typeof rawPayload !== 'object' || Array.isArray(rawPayload)) {
      log.warn('sidecar_webhook_invalid_payload', {
        platform: input.platform,
        comment_id: input.commentId,
        trace_id: input.traceId,
        status: response.status,
      });
      return { published: false, reason: 'upstream_invalid_response' };
    }

    const payload = rawPayload as Record<string, unknown>;
    const published = payload.published !== false;
    const publishedAt = parseValidPublishedAt(payload.published_at);
    const fallbackReason = published ? 'sidecar_webhook_ok' : 'sidecar_rejected';
    const rawReason =
      typeof payload.reason === 'string' && payload.reason.trim() ? payload.reason : payload.wording;
    const reason = sanitizeSidecarReason(rawReason, fallbackReason, SAFE_SIDECAR_OK_REASONS);

    return {
      published,
      reason,
      publishedAt,
    };
  } catch (error) {
    // CWE-209: 不透传原始 error.message (如 'connection refused'/'fetch failed') 进 reason
    // — reason 经 gateway-publish normalizePublishFailureReason 归一化后写入 PublishLog.failure_reason
    // 与 HTTP body reason, 会泄露内部网络/上游细节给客户端. 收敛为固定 enum.
    const errorClass = error instanceof Error ? error.name : typeof error;
    const failureReason = error instanceof UnsafeOutboundUrlError ? 'unsafe_webhook_url' : 'sidecar_webhook_failed';
    log.warn('sidecar_webhook_failed', {
      platform: input.platform,
      comment_id: input.commentId,
      trace_id: input.traceId,
      error_class: errorClass,
      ...(error instanceof UnsafeOutboundUrlError ? { guard_reason: error.reason } : {}),
    });
    void recordObservabilityEvent({
      event_type: 'sidecar_webhook_failed',
      trace_id: input.traceId,
      comment_id: input.commentId,
      status: 'failed',
      metadata: {
        platform: input.platform,
        error_class: errorClass,
        ...(error instanceof UnsafeOutboundUrlError ? { guard_reason: error.reason } : {}),
      },
    }).catch(() => {});
    return {
      published: false,
      reason: failureReason,
    };
  }
}
