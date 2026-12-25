/**
 * Unified Publish Execution Kernel (ISS-001).
 *
 * Single canonical publish transport + protection layer shared by BOTH:
 * - Gateway HTTP (`server/defaults/publish-execution.ts`)
 * - Worker (`services/publisher.ts` + `services/publisher-modes.ts`)
 *
 * Guarantees identical enforcement across both paths for:
 * - COMPLIANCE_MODE=passive override
 * - A-layer per-persona backoff guard & application
 * - Per-platform circuit breaker guard & outcome recording
 * - Bounded webhook HTTP POST transport (AbortSignal.timeout)
 * - Native Bilibili reply dispatch + antirisk (-352/-429) classification
 * - Sidecar webhook platform dispatch
 */

import type { PublishTargetKind, PublishTargetRoute } from '../domain/publish/types.js';
import type { PlatformName } from '../domain/contracts/platform.js';
import type { PublishExecutionResult } from '../domain/contracts/publish.js';
import { parseEnvInt } from '../lib/env-parse.js';
import { httpRequest } from '../lib/http-client.js';
import { createLogger } from '../lib/logger.js';
import { publishViaSidecarWebhook } from '../platforms/sidecar-webhook.js';
import { postReply } from './bilibili-client.js';
import { isCompliancePassive } from './compliance-mode.js';
import { applyBackoff, isPersonaInBackoffShared } from './backoff-decision.js';
import { recordAntiriskSignal, recordObservabilityEvent } from './observability.js';
import { isCircuitBreakerOpenShared, recordFailure, recordSuccess } from './publisher-breaker.js';
import {
  classifyAntiriskSubclass,
  normalizeFailureReason,
  normalizePublishFailureReasonString,
  type AntiriskSubclass,
} from './publisher-failure.js';
import { resolveActivePersonaId } from './publisher-store.js';

const log = createLogger('publish-kernel');

const SAFE_WEBHOOK_REASONS = new Set([
  'webhook_published',
  'published',
  'webhook_rejected',
  'sidecar_webhook_ok',
  'sidecar_publish_ok',
  'upstream_publish_ok',
  'onebot_http_ok',
  'qq_sidecar_publish_ok',
  'douyin_sidecar_publish_ok',
  'auth',
  'sidecar_auth_unconfigured',
  'not_configured',
  'invalid_payload',
  'unsupported_target',
  'upstream_error',
  'onebot_http_error',
  'rate_limited',
  'upstream_busy',
  'upstream_rejected',
  'upstream_invalid_response',
  'manual_review',
  'duplicate_reply',
  'dry_run',
  'accepted',
  'queued',
  'skipped',
  'blocked_by_policy',
  'sidecar_rejected',
]);

export const GUARD_SHORT_CIRCUIT_REASONS = new Set([
  'backoff_active',
  'circuit_breaker_open',
  'stage_gate_blocked',
  'stage_quota_misconfigured',
  'stage_quota_exceeded',
  'not_configured',
  'bilibili_not_configured',
  'bilibili_reference_adapter_only',
  'sidecar_webhook_not_configured',
  'runtime_credentials_required',
  'platform_disabled',
  'dry_run_skipped',
  'manual_queue_only',
  'manual_queued',
  'compliance_mode_passive',
  'simulated_mock_failed',
]);

export function resolveGatewayEffectivePublishMode(normalizedMode: string): string {
  if (isCompliancePassive() && (normalizedMode === 'native_bilibili' || normalizedMode === 'real_publish')) {
    return 'webhook';
  }
  return normalizedMode;
}

export type PublishGuardResult =
  | { blocked: false }
  | { blocked: true; reason: 'backoff_active' | 'circuit_breaker_open' };

/**
 * Pre-dispatch protection gate: per-persona backoff + per-platform circuit breaker.
 */
export async function checkUnifiedPublishGuards(input: {
  platform: string;
  commentId: string;
  traceId: string;
  source: string;
  checkPersonaBackoff?: boolean;
  checkCircuitBreaker?: boolean;
}): Promise<PublishGuardResult> {
  if (input.checkPersonaBackoff !== false) {
    const personaId = await resolveActivePersonaId();
    if (await isPersonaInBackoffShared(personaId)) {
      void recordObservabilityEvent({
        event_type: 'publish_blocked_by_backoff',
        trace_id: input.traceId,
        comment_id: input.commentId,
        status: 'backoff_active',
        metadata: { persona_id: personaId, platform: input.platform, source: input.source },
      }).catch((error: unknown) => {
        log.warn('publish_blocked_by_backoff_event_record_failed', {
          comment_id: input.commentId,
          error: error instanceof Error ? error.message : String(error),
        });
      });
      log.warn('publish_blocked_by_backoff', {
        persona_id: personaId,
        comment_id: input.commentId,
        trace_id: input.traceId,
      });
      return { blocked: true, reason: 'backoff_active' };
    }
  }

  if (input.checkCircuitBreaker !== false && (await isCircuitBreakerOpenShared(input.platform))) {
    void recordObservabilityEvent({
      event_type: 'circuit_breaker_blocked',
      trace_id: input.traceId,
      comment_id: input.commentId,
      status: 'blocked',
      metadata: { platform: input.platform, source: input.source },
    }).catch(() => {});
    return { blocked: true, reason: 'circuit_breaker_open' };
  }

  return { blocked: false };
}

/**
 * Record per-platform circuit breaker outcome while ignoring local config / guard short-circuits.
 */
export function recordUnifiedPlatformOutcome(platform: string, published: boolean, reason?: string): void {
  if (published) {
    recordSuccess(platform);
    return;
  }
  if (reason && GUARD_SHORT_CIRCUIT_REASONS.has(reason)) {
    return;
  }
  recordFailure(platform);
}

/**
 * Classify antirisk failure (-352 / -429 / shadowban), apply per-persona backoff,
 * and persist a fail-closed ObservabilityEvent synchronously.
 */
export async function applyUnifiedAntiriskFailure(input: {
  error: unknown;
  platform: string;
  commentId: string;
  traceId: string;
  source: string;
  failureReason: string;
}): Promise<AntiriskSubclass | null> {
  const subclass = classifyAntiriskSubclass(input.error);
  if (!subclass) {
    return null;
  }

  const personaId = await resolveActivePersonaId();
  await applyBackoff(personaId, subclass, input.traceId);
  await recordAntiriskSignal({
    event_type: 'antirisk_signal_detected',
    trace_id: input.traceId,
    comment_id: input.commentId,
    status: subclass,
    error_subclass: subclass,
    persona_id: personaId,
    metadata: {
      source: input.source,
      platform: input.platform,
      error_message: input.failureReason,
    },
  });
  return subclass;
}

export interface WebhookDispatchInput {
  commentId: string;
  replyText: string;
  traceId?: string;
  forcePublish?: boolean;
  source?: string;
  includeTraceHeader?: boolean;
  fallbackCatchReason?: string;
}

export interface WebhookDispatchResult {
  published: boolean;
  reason: string;
  publishedAt: Date;
  status: 'published' | 'failed';
  httpStatus?: number;
  responsePayload?: unknown;
  transportError?: unknown;
}

/**
 * Unified bounded webhook HTTP POST transport shared by Gateway HTTP and Worker.
 */
export async function dispatchWebhookPublish(input: WebhookDispatchInput): Promise<WebhookDispatchResult> {
  const webhookUrl = process.env.PUBLISHER_WEBHOOK_URL;
  const webhookToken = process.env.PUBLISHER_WEBHOOK_TOKEN;
  const timeoutSeconds = parseEnvInt(process.env.PUBLISHER_TIMEOUT_SECONDS, 15, 1, 300);
  const now = new Date();

  if (!webhookUrl) {
    return {
      published: false,
      reason: 'webhook_not_configured',
      publishedAt: now,
      status: 'failed',
    };
  }

  try {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (webhookToken) {
      headers.Authorization = `Bearer ${webhookToken}`;
    }
    const normalizedTraceId = typeof input.traceId === 'string' && input.traceId.trim() ? input.traceId.trim() : undefined;
    if (input.includeTraceHeader && normalizedTraceId) {
      headers['X-Trace-Id'] = normalizedTraceId;
    }

    const bodyPayload: Record<string, unknown> = {
      comment_id: input.commentId,
      reply_text: input.replyText,
    };
    if (input.forcePublish !== undefined) {
      bodyPayload.force_publish = input.forcePublish;
    }
    if (input.source !== undefined) {
      bodyPayload.source = input.source;
    }
    if (normalizedTraceId) {
      bodyPayload.trace_id = normalizedTraceId;
    }

    const response = await httpRequest<Record<string, unknown>>(webhookUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify(bodyPayload),
      timeoutMs: timeoutSeconds * 1000,
      urlGuard: { allowPrivate: true, allowHttp: true },
      responseType: 'auto',
      readErrorBody: false,
    });

    if (!response.ok) {
      log.error(`[publish-kernel] webhook HTTP ${response.status}`, { status: response.status });
      return {
        published: false,
        reason: `webhook_http_${response.status}`,
        publishedAt: now,
        status: 'failed',
        httpStatus: response.status,
      };
    }

    if (
      response.jsonError !== undefined ||
      !response.data ||
      typeof response.data !== 'object' ||
      Array.isArray(response.data)
    ) {
      log.warn('webhook_invalid_json_response', {
        comment_id: input.commentId,
        trace_id: normalizedTraceId,
        status: response.status,
      });
      return {
        published: false,
        reason: 'upstream_invalid_response',
        publishedAt: now,
        status: 'failed',
      };
    }

    const payload = response.data;
    let resolvedPublishedAt = now;
    if (typeof payload.published_at === 'string' && payload.published_at.trim()) {
      const parsedDate = new Date(payload.published_at.trim());
      if (!Number.isNaN(parsedDate.getTime())) {
        resolvedPublishedAt = parsedDate;
      }
    }
    const published = payload.published !== false && payload.ok !== false;
    const rawReason =
      typeof payload.reason === 'string' && payload.reason.trim()
        ? payload.reason.trim()
        : typeof payload.wording === 'string' && payload.wording.trim()
          ? payload.wording.trim()
          : undefined;
    const fallbackReason = published ? 'webhook_published' : 'webhook_rejected';
    const reason = rawReason && SAFE_WEBHOOK_REASONS.has(rawReason) ? rawReason : fallbackReason;

    return {
      published,
      reason,
      publishedAt: resolvedPublishedAt,
      status: published ? 'published' : 'failed',
      responsePayload: payload,
    };
  } catch (error) {
    log.error('[publish-kernel] webhook publish failed', error);
    const normalized = input.fallbackCatchReason
      ? normalizePublishFailureReasonString(error instanceof Error ? error.message : '')
      : normalizeFailureReason(error);
    return {
      published: false,
      reason:
        input.fallbackCatchReason && normalized === 'invalid_response'
          ? input.fallbackCatchReason
          : normalized,
      publishedAt: now,
      status: 'failed',
      transportError: error,
    };
  }
}

/**
 * Unified native Bilibili publish primitive with antirisk classification & breaker recording
 * for the Gateway HTTP path.
 */
export async function dispatchGatewayBilibiliPublish(input: {
  commentId: string;
  replyText: string;
  platform: string;
  traceId: string;
  source: string;
}): Promise<PublishExecutionResult> {
  const publishedAt = new Date();
  let result: { success: boolean; rpid: string; error_code?: number; v_voucher?: string };
  try {
    result = await postReply(input.commentId, input.replyText);
  } catch (error) {
    const isNotConfigured = error instanceof Error && error.name === 'NotConfiguredError';
    if (isNotConfigured) {
      return {
        published: false,
        reason: 'not_configured',
        publishedAt,
        status: 'failed',
      };
    }

    const normalizedFromErr = normalizePublishFailureReasonString(error instanceof Error ? error.message : '');
    const reason = normalizedFromErr === 'invalid_response' ? 'publish_failed' : normalizedFromErr;
    recordFailure(input.platform);
    const subclass = await applyUnifiedAntiriskFailure({
      error,
      platform: input.platform,
      commentId: input.commentId,
      traceId: input.traceId,
      source: input.source,
      failureReason: reason,
    });
    return {
      published: false,
      reason: subclass ? 'rate_limited' : reason,
      publishedAt,
      status: 'failed',
    };
  }

  if (!result.success) {
    const rawReason = result.error_code !== undefined ? `bilibili_error_${result.error_code}` : 'publish_failed';
    recordFailure(input.platform);
    if (result.error_code !== undefined) {
      const codeProbe = { code: result.error_code, message: `${result.error_code} ${result.v_voucher ?? ''}` };
      const subclass = await applyUnifiedAntiriskFailure({
        error: codeProbe,
        platform: input.platform,
        commentId: input.commentId,
        traceId: input.traceId,
        source: input.source,
        failureReason: 'bilibili_api_error',
      });
      if (subclass) {
        return {
          published: false,
          reason: 'rate_limited',
          publishedAt,
          status: 'failed',
        };
      }
    }
    return {
      published: false,
      reason: rawReason,
      publishedAt,
      status: 'failed',
    };
  }

  recordSuccess(input.platform);
  return {
    published: true,
    reason: 'published',
    publishedAt,
    status: 'published',
  };
}

/**
 * Unified sidecar platform webhook dispatch with per-platform circuit breaker enforcement.
 */
export async function dispatchSidecarPlatformPublish(input: {
  platform: PlatformName;
  commentId: string;
  canonicalId?: string;
  targetKind?: PublishTargetKind;
  route?: PublishTargetRoute;
  replyText: string;
  forcePublish: boolean;
  traceId: string;
}): Promise<PublishExecutionResult> {
  if (input.platform === 'bilibili') {
    return { published: false, reason: 'bilibili_reference_adapter_only', status: 'failed' };
  }

  const guard = await checkUnifiedPublishGuards({
    platform: input.platform,
    commentId: input.commentId,
    traceId: input.traceId,
    source: `${input.platform}-sidecar`,
    checkPersonaBackoff: false,
  });
  if (guard.blocked) {
    return {
      published: false,
      reason: guard.reason,
      publishedAt: new Date(),
      status: 'failed',
    };
  }

  const result = await publishViaSidecarWebhook(input);
  if (!result.published && result.reason === 'not_configured') {
    return {
      ...result,
      reason: 'sidecar_webhook_not_configured',
      status: 'failed',
    };
  }

  recordUnifiedPlatformOutcome(input.platform, result.published, result.reason);
  return {
    ...result,
    status: result.published ? 'published' : 'failed',
  };
}
