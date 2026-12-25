import { createHash } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

import { asBodyRecord } from '../lib/http-body.js';
import { incrSharedCounter } from '../lib/shared-runtime-state.js';
import { timingSafeStringCompare } from '../lib/timing-safe-compare.js';
import { createLogger } from '../lib/logger.js';
import { authorizeAdminRequestWithCookieFallback } from '../server/admin-auth.js';
import type {
  AdminGatewayLogsResponse,
  GatewayPublishPayload,
  PlatformName,
  PublishExecutionResult,
  PublishFinalizeInput,
  PublishGatewayInput,
  PublishPlatformInput,
  PublishReservationInput,
  ReservePublishLogResult,
  RuntimeSettings,
} from '../server/contracts.js';
import {
  getDefaultGatewayPublishRouteServiceDeps,
  type GatewayPublishRouteServiceDeps,
} from '../server/route-defaults.js';

const log = createLogger('gateway-publish');
const GATEWAY_HMAC_WINDOW_SECONDS = 300;
const GATEWAY_REPLAY_TTL_MS = GATEWAY_HMAC_WINDOW_SECONDS * 2 * 1000;
const MAX_LOCAL_REPLAY_ENTRIES = 4096;

// Bounded local fallback anti-replay map (replayKey -> expiresAtMs) used alongside Redis shared-runtime-state.
const localReplayExpiryByKey = new Map<string, number>();

function pruneLocalReplayCache(nowMs: number): void {
  for (const [key, expiresAt] of localReplayExpiryByKey.entries()) {
    if (expiresAt <= nowMs) {
      localReplayExpiryByKey.delete(key);
    }
  }
  while (localReplayExpiryByKey.size >= MAX_LOCAL_REPLAY_ENTRIES) {
    const oldestKey = localReplayExpiryByKey.keys().next().value;
    if (oldestKey === undefined) break;
    localReplayExpiryByKey.delete(oldestKey);
  }
}

async function detectAndRecordGatewayReplay(replayKey: string): Promise<boolean> {
  const nowMs = Date.now();
  pruneLocalReplayCache(nowMs);

  const sharedCount = await incrSharedCounter(replayKey, 1, GATEWAY_REPLAY_TTL_MS);
  if (sharedCount !== null) {
    if (sharedCount > 1) {
      return true;
    }
    localReplayExpiryByKey.set(replayKey, nowMs + GATEWAY_REPLAY_TTL_MS);
    return false;
  }

  const localExpiresAt = localReplayExpiryByKey.get(replayKey);
  if (localExpiresAt !== undefined && localExpiresAt > nowMs) {
    return true;
  }
  localReplayExpiryByKey.set(replayKey, nowMs + GATEWAY_REPLAY_TTL_MS);
  return false;
}

export function __resetGatewayReplayCacheForTest(): void {
  localReplayExpiryByKey.clear();
}

export type GatewayPublishRouteDependencies = {
  settings: RuntimeSettings;
  checkApiKey: (request: FastifyRequest, reply: FastifyReply, settings: RuntimeSettings) => boolean;
  getHeaderValue: (value: string | string[] | undefined) => string;
  parseAdminLimit: (value: unknown, defaultValue: number, min: number, max: number) => number;
  parseAdminOffset: (value: unknown, defaultValue: number, min: number, max: number) => number;
  parseAdminString: (value: unknown) => string | undefined;
  parsePublishPayload: (body: unknown) => GatewayPublishPayload | null;
  buildReplyHash: (commentId: string, replyText: string) => string;
  gatewaySignaturePayload: (
    payload: GatewayPublishPayload,
    binding?: { platform?: string; timestamp?: string; nonce?: string },
  ) => Record<string, unknown>;
  createTraceId: (preferred?: string) => string;
  verifyPayloadSignature: (payload: Record<string, unknown>, secret: string, signature: string) => boolean;
  reservePublishLog: (input: PublishReservationInput) => Promise<ReservePublishLogResult> | ReservePublishLogResult;
  finalizePublishLog: (input: PublishFinalizeInput) => Promise<void> | void;
  publishGatewayReply: (input: PublishGatewayInput) => Promise<PublishExecutionResult> | PublishExecutionResult;
  publishPlatformReply: (input: PublishPlatformInput) => Promise<PublishExecutionResult> | PublishExecutionResult;
  normalizePublishFailureReason: (reason: string | undefined) => string;
  isPlatformEnabled: (platform: PlatformName, settings: RuntimeSettings) => boolean;
  getPlatformPublishSource: (platform: PlatformName, settings: RuntimeSettings) => string;
  listAdminGatewayLogs: (input: {
    commentId?: string;
    limit: number;
  }) => Promise<AdminGatewayLogsResponse> | AdminGatewayLogsResponse;
  normalizeIsoTimestamp: (value: Date | string | undefined) => string;
} & Partial<GatewayPublishRouteServiceDeps>;

function normalizeGatewayLogItems(
  items: Array<Record<string, unknown>>,
  deps: GatewayPublishRouteDependencies,
): Array<Record<string, unknown>> {
  return items.map((item) => ({
    ...item,
    published_at: deps.normalizeIsoTimestamp(item.published_at as Date | string | undefined),
    created_at: deps.normalizeIsoTimestamp(item.created_at as Date | string | undefined),
  }));
}

function isProductionRuntime(): boolean {
  return (
    String(process.env.NODE_ENV ?? '')
      .trim()
      .toLowerCase() === 'production'
  );
}

export function registerGatewayPublishRoutes(app: FastifyInstance, deps: GatewayPublishRouteDependencies): void {
  const resolveServices = () => ({
    ...getDefaultGatewayPublishRouteServiceDeps(),
    ...(deps.listPublishLogs ? { listPublishLogs: deps.listPublishLogs } : {}),
    ...(deps.listPublishingPlatforms ? { listPublishingPlatforms: deps.listPublishingPlatforms } : {}),
    ...(deps.ensureTraceId ? { ensureTraceId: deps.ensureTraceId } : {}),
    ...(deps.recordObservabilityEvent ? { recordObservabilityEvent: deps.recordObservabilityEvent } : {}),
  });

  const publishCore = async (
    requestBody: unknown,
    headers: Record<string, string | string[] | undefined>,
    platform?: PlatformName,
  ) => {
    // W0-06: Enforce all Gateway auth gates BEFORE payload validation so unauthenticated
    // callers never receive 400 validation oracle details or trigger DB/side effects.
    const expectedApiKey = deps.settings.apiKey.trim();
    const expectedToken = deps.settings.gatewayToken.trim();
    const hmacSecret = deps.settings.gatewayHmacSecret.trim();
    if (isProductionRuntime() && (!expectedApiKey || !expectedToken || !hmacSecret)) {
      return { statusCode: 503, body: { detail: 'gateway_auth_unconfigured' } };
    }

    if (expectedApiKey) {
      const providedApiKey = deps.getHeaderValue(headers['x-api-key']).trim();
      // security fix: timing-safe compare 防 apiKey timing attack (原 !== 非 constant-time).
      if (!timingSafeStringCompare(providedApiKey, expectedApiKey)) {
        return { statusCode: 401, body: { detail: 'unauthorized' } };
      }
    }

    if (expectedToken) {
      const authorization = deps.getHeaderValue(headers.authorization);
      const expectedAuthorization = `Bearer ${expectedToken}`;
      // security fix: timing-safe compare 防 Bearer token timing attack (原 !== 非 constant-time).
      if (!timingSafeStringCompare(authorization, expectedAuthorization)) {
        return { statusCode: 401, body: { detail: 'unauthorized' } };
      }
    }

    const resolvedPlatform: PlatformName = platform ?? 'bilibili';
    const bodyRecord = asBodyRecord(requestBody);
    const payload = deps.parsePublishPayload(bodyRecord);

    if (hmacSecret) {
      const signature = deps.getHeaderValue(headers['x-signature']).trim();
      if (!signature) {
        return { statusCode: 401, body: { detail: 'missing_signature' } };
      }

      const rawTimestamp = deps.getHeaderValue(headers['x-timestamp']).trim();
      const requireTimestamp = isProductionRuntime()
        ? process.env.GATEWAY_HMAC_REQUIRE_TIMESTAMP !== 'false'
        : process.env.GATEWAY_HMAC_REQUIRE_TIMESTAMP === 'true';

      let normalizedTimestamp: string | undefined;
      if (rawTimestamp) {
        if (!/^\d+$/.test(rawTimestamp)) {
          return { statusCode: 401, body: { detail: 'timestamp_out_of_window' } };
        }
        const parsedTs = Number.parseInt(rawTimestamp, 10);
        const nowSec = Math.floor(Date.now() / 1000);
        if (!Number.isSafeInteger(parsedTs) || Math.abs(nowSec - parsedTs) > GATEWAY_HMAC_WINDOW_SECONDS) {
          return { statusCode: 401, body: { detail: 'timestamp_out_of_window' } };
        }
        normalizedTimestamp = String(parsedTs);
      } else if (requireTimestamp) {
        return { statusCode: 401, body: { detail: 'timestamp_out_of_window' } };
      }

      const rawNonce = deps.getHeaderValue(headers['x-nonce']).trim();
      const binding = {
        platform: resolvedPlatform,
        ...(normalizedTimestamp ? { timestamp: normalizedTimestamp } : {}),
        ...(rawNonce ? { nonce: rawNonce } : {}),
      };
      const baseSignedPayload = payload ? deps.gatewaySignaturePayload(payload, binding) : { ...bodyRecord };
      const signedPayload: Record<string, unknown> = {
        ...baseSignedPayload,
        platform: baseSignedPayload.platform ?? resolvedPlatform,
        ...(normalizedTimestamp ? { timestamp: baseSignedPayload.timestamp ?? normalizedTimestamp } : {}),
        ...(rawNonce ? { nonce: baseSignedPayload.nonce ?? rawNonce } : {}),
      };

      const valid = deps.verifyPayloadSignature(signedPayload, hmacSecret, signature);
      if (!valid) {
        return { statusCode: 401, body: { detail: 'invalid_signature' } };
      }

      const replayDigest = createHash('sha256')
        .update(`${resolvedPlatform}:${normalizedTimestamp ?? ''}:${rawNonce}:${signature.toLowerCase()}`, 'utf8')
        .digest('hex');
      const isReplay = await detectAndRecordGatewayReplay(`gateway:hmac:replay:${replayDigest}`);
      if (isReplay) {
        return { statusCode: 401, body: { detail: 'replay_detected' } };
      }
    }

    if (platform && !deps.isPlatformEnabled(platform, deps.settings)) {
      return { statusCode: 403, body: { detail: 'platform_disabled' } };
    }

    if (!payload) {
      return { statusCode: 400, body: { detail: 'invalid_payload' } };
    }

    const traceId = deps.createTraceId(payload.trace_id ?? deps.getHeaderValue(headers['x-trace-id']));

    // W0-02: Short-circuit dry_run BEFORE reservePublishLog so dry runs never pollute PublishLog.
    const normalizedPublisherMode = String(deps.settings.publisherMode ?? '')
      .trim()
      .toLowerCase();
    if (!platform && normalizedPublisherMode === 'dry_run') {
      const dryRunAt = new Date();
      return {
        statusCode: 200,
        body: {
          ok: true,
          published: true,
          reason: 'dry_run_skipped',
          comment_id: payload.comment_id,
          published_at: dryRunAt.toISOString(),
          trace_id: traceId,
        },
      };
    }

    const canonicalCommentId = `${resolvedPlatform}:${payload.comment_id}`;
    const hashed = deps.buildReplyHash(payload.comment_id, payload.reply_text);

    const reservation = await deps.reservePublishLog({
      platform: resolvedPlatform,
      canonicalCommentId,
      commentId: payload.comment_id,
      replyHash: hashed,
      source: payload.source,
    });

    if (reservation.duplicate) {
      return {
        statusCode: 200,
        body: {
          ok: true,
          published: false,
          duplicate: true,
          reason: 'idempotent_replay',
          trace_id: traceId,
        },
      };
    }

    // W0-02: Wrap dispatch after reservePublishLog in try/catch so any unexpected throw marks
    // the pending reservation as 'failed' instead of leaving a permanent pending zombie deadlock.
    let publishResult: PublishExecutionResult;
    try {
      publishResult = platform
        ? await deps.publishPlatformReply({
            platform,
            commentId: payload.comment_id,
            replyText: payload.reply_text,
            forcePublish: payload.force_publish,
            traceId,
            canonicalId: payload.canonical_id,
            containerId: payload.container_id,
            userId: payload.user_id,
            parentExternalId: payload.parent_external_id,
            routingMetadata: payload.routing_metadata,
          })
        : await deps.publishGatewayReply({
            commentId: payload.comment_id,
            replyText: payload.reply_text,
            forcePublish: payload.force_publish,
            source: payload.source,
            traceId,
          });
    } catch (error) {
      const normalizedFromErr = deps.normalizePublishFailureReason(
        error instanceof Error ? error.message : 'publish_failed',
      );
      const safeReason = normalizedFromErr === 'invalid_response' ? 'publish_failed' : normalizedFromErr;
      log.error('gateway_publish_dispatch_threw', {
        trace_id: traceId,
        comment_id: payload.comment_id,
        platform: resolvedPlatform,
        reason: safeReason,
        error_class: error instanceof Error ? error.name : typeof error,
      });
      const svc = resolveServices();
      void svc
        .recordObservabilityEvent({
          event_type: 'gateway_publish_failed',
          trace_id: svc.ensureTraceId(traceId),
          comment_id: payload.comment_id,
          status: 'failed',
          metadata: {
            reason: safeReason,
            mode: platform ? 'platform' : 'gateway',
            ...(platform ? { platform } : {}),
            unexpected_throw: true,
          },
        })
        .catch((recordError: unknown) => {
          log.warn('gateway_publish_failed_event_record_failed', {
            trace_id: traceId,
            error: recordError instanceof Error ? recordError.message : String(recordError),
          });
        });
      try {
        await deps.finalizePublishLog({
          reservationKey: reservation.reservationKey,
          status: 'failed',
          source: payload.source,
          failureReason: safeReason,
        });
      } catch (finalizeError) {
        log.error('gateway_publish_finalize_after_throw_failed', {
          trace_id: traceId,
          reservation_key: reservation.reservationKey,
          error_class: finalizeError instanceof Error ? finalizeError.name : typeof finalizeError,
        });
      }
      return {
        statusCode: 200,
        body: {
          ok: false,
          published: false,
          reason: safeReason,
          comment_id: payload.comment_id,
          trace_id: traceId,
        },
      };
    }

    if (!publishResult.published) {
      const normalizedReason = deps.normalizePublishFailureReason(publishResult.reason);
      // observability F1: gateway HTTP 路径 publish 失败 (webhook fetch 异常/native postReply 异常/
      // webhook non-2xx) 原仅返回 tuple, 失败瞬时证据 (error.message/reason) 在此函数内丢失, 运营无法
      // 从 observability 流追踪单次发布为何失败. 对照 publisher.ts worker 路径每 catch 配 event.
      // defaultPublishGatewayReply 纯函数无 deps 注入, event emit 在此调用方完成 (H9 pattern, 非阻塞).
      const svc = resolveServices();
      void svc
        .recordObservabilityEvent({
          event_type: 'gateway_publish_failed',
          trace_id: svc.ensureTraceId(traceId),
          comment_id: payload.comment_id,
          status: 'failed',
          metadata: {
            reason: normalizedReason,
            mode: platform ? 'platform' : 'gateway',
            ...(platform ? { platform } : {}),
          },
        })
        .catch((error: unknown) => {
          log.warn('gateway_publish_failed_event_record_failed', {
            trace_id: traceId,
            error: error instanceof Error ? error.message : String(error),
          });
        });
      await deps.finalizePublishLog({
        reservationKey: reservation.reservationKey,
        status: 'failed',
        source: payload.source,
        failureReason: normalizedReason,
      });
      return {
        statusCode: 200,
        body: {
          ok: false,
          published: false,
          reason: normalizedReason,
          comment_id: payload.comment_id,
          trace_id: traceId,
        },
      };
    }

    const sourceValue = platform ? deps.getPlatformPublishSource(platform, deps.settings) : payload.source;

    await deps.finalizePublishLog({
      reservationKey: reservation.reservationKey,
      status: publishResult.status ?? 'published',
      source: sourceValue,
      publishedAt: publishResult.publishedAt,
    });

    return {
      statusCode: 200,
      body: {
        ok: true,
        published: true,
        reason: publishResult.reason,
        comment_id: payload.comment_id,
        published_at: publishResult.publishedAt ? publishResult.publishedAt.toISOString() : null,
        trace_id: traceId,
      },
    };
  };

  app.post('/gateway/publish', async (request, reply) => {
    const result = await publishCore(
      asBodyRecord(request.body),
      request.headers as Record<string, string | string[] | undefined>,
    );
    return reply.code(result.statusCode).send(result.body);
  });

  const platformRoutes: PlatformName[] = resolveServices().listPublishingPlatforms();
  for (const platform of platformRoutes) {
    app.post(`/gateway/publish/${platform}`, async (request, reply) => {
      const result = await publishCore(
        asBodyRecord(request.body),
        request.headers as Record<string, string | string[] | undefined>,
        platform,
      );
      return reply.code(result.statusCode).send(result.body);
    });
  }

  app.get('/gateway/publish-logs', async (request, reply) => {
    if (!(await authorizeAdminRequestWithCookieFallback(request, reply, deps.settings, deps.checkApiKey))) return;
    const query = request.query as Record<string, unknown>;
    const limit = deps.parseAdminLimit(query.limit, 50, 1, 500);
    const offset = deps.parseAdminOffset(query.offset, 0, 0, 100000);
    const status = deps.parseAdminString(query.status);
    const { total, items } = await resolveServices().listPublishLogs({ status, offset, limit });

    return reply.send({
      ok: true,
      total,
      items: items.map((item) => ({
        id: item.id,
        platform: item.platform,
        canonical_comment_id: item.canonical_comment_id,
        comment_id: item.comment_id,
        reply_hash: item.reply_hash,
        source: item.source,
        status: item.status,
        published_at: item.published_at?.toISOString() ?? null,
        failure_reason: item.failure_reason,
        created_at: item.created_at?.toISOString() ?? null,
      })),
    });
  });

  app.get('/api/admin/gateway/logs', async (request, reply) => {
    if (!(await authorizeAdminRequestWithCookieFallback(request, reply, deps.settings, deps.checkApiKey))) return;

    const query = request.query as Record<string, unknown>;
    const response = await deps.listAdminGatewayLogs({
      commentId: deps.parseAdminString(query.comment_id),
      limit: deps.parseAdminLimit(query.limit, 50, 1, 200),
    });

    return reply.send({
      ok: true,
      ...response,
      items: normalizeGatewayLogItems(response.items, deps),
    });
  });

  app.get('/api/admin/gateway/publish-logs', async (request, reply) => {
    if (!(await authorizeAdminRequestWithCookieFallback(request, reply, deps.settings, deps.checkApiKey))) return;

    const query = request.query as Record<string, unknown>;
    const response = await deps.listAdminGatewayLogs({
      commentId: deps.parseAdminString(query.comment_id),
      limit: deps.parseAdminLimit(query.limit, 50, 1, 200),
    });

    return reply.send({
      ...response,
      items: normalizeGatewayLogItems(response.items, deps),
    });
  });
}
