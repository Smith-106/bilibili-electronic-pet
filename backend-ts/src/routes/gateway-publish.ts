import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

import { timingSafeStringCompare } from '../lib/timing-safe-compare.js';
import { createLogger } from '../lib/logger.js';
import {
  getDefaultGatewayPublishRouteServiceDeps,
  type GatewayPublishRouteServiceDeps,
} from '../server/route-defaults.js';

const log = createLogger('gateway-publish');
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

export type GatewayPublishRouteDependencies = {
  settings: RuntimeSettings;
  checkApiKey: (request: FastifyRequest, reply: FastifyReply, settings: RuntimeSettings) => boolean;
  getHeaderValue: (value: string | string[] | undefined) => string;
  parseAdminLimit: (value: unknown, defaultValue: number, min: number, max: number) => number;
  parseAdminOffset: (value: unknown, defaultValue: number, min: number, max: number) => number;
  parseAdminString: (value: unknown) => string | undefined;
  parsePublishPayload: (body: unknown) => GatewayPublishPayload | null;
  buildReplyHash: (commentId: string, replyText: string) => string;
  gatewaySignaturePayload: (payload: GatewayPublishPayload) => Record<string, unknown>;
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
    const payload = deps.parsePublishPayload(requestBody);
    if (!payload) {
      return { statusCode: 400, body: { detail: 'invalid_payload' } };
    }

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

    const traceId = deps.createTraceId(payload.trace_id ?? deps.getHeaderValue(headers['x-trace-id']));

    if (expectedToken) {
      const authorization = deps.getHeaderValue(headers.authorization);
      const expectedAuthorization = `Bearer ${expectedToken}`;
      // security fix: timing-safe compare 防 Bearer token timing attack (原 !== 非 constant-time).
      if (!timingSafeStringCompare(authorization, expectedAuthorization)) {
        return { statusCode: 401, body: { detail: 'unauthorized' } };
      }
    }

    if (hmacSecret) {
      const signature = deps.getHeaderValue(headers['x-signature']);
      if (!signature) {
        return { statusCode: 401, body: { detail: 'missing_signature' } };
      }
      const valid = deps.verifyPayloadSignature(deps.gatewaySignaturePayload(payload), hmacSecret, signature);
      if (!valid) {
        return { statusCode: 401, body: { detail: 'invalid_signature' } };
      }
    }

    const resolvedPlatform: PlatformName = platform ?? 'bilibili';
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

    const publishResult = platform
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
    const result = await publishCore(request.body, request.headers as Record<string, string | string[] | undefined>);
    return reply.code(result.statusCode).send(result.body);
  });

  const platformRoutes: PlatformName[] = resolveServices().listPublishingPlatforms();
  for (const platform of platformRoutes) {
    app.post(`/gateway/publish/${platform}`, async (request, reply) => {
      if (!deps.isPlatformEnabled(platform, deps.settings)) {
        return reply.code(403).send({ detail: 'platform_disabled' });
      }

      const result = await publishCore(
        request.body,
        request.headers as Record<string, string | string[] | undefined>,
        platform,
      );
      return reply.code(result.statusCode).send(result.body);
    });
  }

  app.get('/gateway/publish-logs', async (request, reply) => {
    if (!deps.checkApiKey(request, reply, deps.settings)) return;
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
    if (!deps.checkApiKey(request, reply, deps.settings)) return;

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
    if (!deps.checkApiKey(request, reply, deps.settings)) return;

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
