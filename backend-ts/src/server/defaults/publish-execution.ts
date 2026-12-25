import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';

import {
  buildGatewayPublishIntent,
  buildPlatformPublishIntent,
  resolveCommentReplyIntentParts,
} from '../../domain/publish/comment-reply-intent.js';
import { createLogger } from '../../lib/logger.js';
import { getPrisma } from '../../lib/prisma.js';
import * as bilibiliClient from '../../services/bilibili-client.js';
import { applyBackoff } from '../../services/backoff-decision.js';
import { loadBilibiliRuntimeConfig } from '../../services/bilibili-runtime-config.js';
import {
  getObservabilityDropCount,
  recordAntiriskSignal,
  recordObservabilityEvent,
} from '../../services/observability.js';
import { checkPersonaRateLimit } from '../../services/persona-token-bucket.js';
import { recordFailure, recordSuccess } from '../../services/publisher-breaker.js';
import { isStageGateEnabled, isStageRealPublishReady } from '../../services/publisher-mode.js';
import {
  STALE_PENDING_RESERVATION_MS,
  checkStageDailyQuota,
  resolveBilibiliReplyTarget,
} from '../../services/publisher-modes.js';
import { resolveActivePersonaId } from '../../services/publisher-store.js';
import { classifyAntiriskSubclass } from '../../services/publisher.js';
import {
  applyUnifiedAntiriskFailure,
  checkUnifiedPublishGuards,
  dispatchSidecarPlatformPublish,
  dispatchWebhookPublish,
  recordUnifiedPlatformOutcome,
  resolveGatewayEffectivePublishMode,
} from '../../services/publish-kernel.js';
import { normalizePublishFailureReasonString } from '../../services/publisher-failure.js';
import type {
  PublishExecutionResult,
  PublishFinalizeInput,
  PublishGatewayInput,
  PublishPlatformInput,
  PublishReservationInput,
  ReservePublishLogResult,
  RuntimeSettings,
} from '../contracts.js';
import { stableStringify } from '../normalizers.js';
import { normalizePublishMode } from '../runtime-platform.js';

const log = createLogger('publish-execution');

export const PUBLISH_RESERVATION_TTL_MS = STALE_PENDING_RESERVATION_MS;

export function defaultVerifyPayloadSignature(
  payload: Record<string, unknown>,
  secret: string,
  signature: string,
): boolean {
  const canonical = stableStringify(payload);
  const expected = createHmac('sha256', secret).update(canonical, 'utf8').digest();

  const normalizedSignature = String(signature).trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(normalizedSignature)) {
    return false;
  }

  const actual = Buffer.from(normalizedSignature, 'hex');
  return timingSafeEqual(expected, actual);
}

/**
 * Delegates directly to the canonical failure reason normalizer shared with Worker (ISS-001).
 */
export function defaultNormalizePublishFailureReason(reason: string | undefined): string {
  return normalizePublishFailureReasonString(reason);
}

/**
 * Gateway HTTP publish reply — executes through the unified publish kernel (ISS-001)
 * so compliance mode, per-persona backoff, per-platform circuit breaker, bounded webhook
 * transport, and Bilibili antirisk handling match the Worker path.
 */
export async function defaultPublishGatewayReply(
  settings: RuntimeSettings,
  input: PublishGatewayInput,
): Promise<PublishExecutionResult> {
  const normalizedMode = normalizePublishMode(settings.publisherMode);
  const effectiveMode = resolveGatewayEffectivePublishMode(normalizedMode);
  const publishedAt = new Date();
  const intent = buildGatewayPublishIntent(input);
  const { commentId, replyText, platform } = resolveCommentReplyIntentParts(intent);
  const traceId = intent.traceId ?? `${platform}:${commentId}`;
  const source = intent.source ?? 'gateway';

  if (effectiveMode === 'dry_run') {
    return {
      published: true,
      reason: 'dry_run_skipped',
      publishedAt,
      status: 'published',
    };
  }

  if (effectiveMode === 'manual_queue') {
    return {
      published: true,
      reason: 'manual_queued',
      publishedAt,
      status: 'pending_review',
    };
  }

  if (effectiveMode === 'simulated') {
    return {
      published: true,
      reason: 'simulated',
      publishedAt,
      status: 'published',
    };
  }

  if (effectiveMode === 'webhook') {
    const guard = await checkUnifiedPublishGuards({
      platform,
      commentId,
      traceId,
      source,
      checkPersonaBackoff: true,
    });
    if (guard.blocked) {
      return {
        published: false,
        reason: guard.reason,
        publishedAt,
        status: 'failed',
      };
    }

    const result = await dispatchWebhookPublish({
      commentId,
      replyText,
      traceId,
      forcePublish: input.forcePublish,
      source: intent.source,
      includeTraceHeader: true,
      fallbackCatchReason: 'webhook_failed',
    });
    recordUnifiedPlatformOutcome(platform, result.published, result.reason);
    return {
      published: result.published,
      reason: result.reason,
      publishedAt: result.publishedAt,
      status: result.status,
    };
  }

  if (effectiveMode === 'native_bilibili' || effectiveMode === 'real_publish') {
    if (!settings.bilibiliEnabled || !settings.bilibiliPublishEnabled) {
      return {
        published: false,
        reason: 'bilibili_not_configured',
        publishedAt,
        status: 'failed',
      };
    }

    // W0-02 Gateway parity: enforce stage gate (STAGE_GATE_ENABLED + readiness ACK + drop_count=0)
    if (isStageGateEnabled() && !isStageRealPublishReady()) {
      void recordObservabilityEvent({
        event_type: 'publish_blocked_by_stage_gate',
        trace_id: traceId,
        comment_id: commentId,
        status: 'stage_gate_blocked',
        metadata: {
          drop_count: getObservabilityDropCount(),
          source,
          mode: 'gateway',
        },
      }).catch((error: unknown) => {
        log.warn('gateway_publish_blocked_by_stage_gate_event_record_failed', {
          comment_id: commentId,
          error: error instanceof Error ? error.message : String(error),
        });
      });
      log.warn('gateway_publish_blocked_by_stage_gate', {
        drop_count: getObservabilityDropCount(),
        comment_id: commentId,
        trace_id: traceId,
      });
      return {
        published: false,
        reason: 'stage_gate_blocked',
        publishedAt,
        status: 'failed',
      };
    }

    const guard = await checkUnifiedPublishGuards({
      platform,
      commentId,
      traceId,
      source,
      checkPersonaBackoff: true,
    });
    if (guard.blocked) {
      return {
        published: false,
        reason: guard.reason,
        publishedAt,
        status: 'failed',
      };
    }

    // W0-02 Gateway parity: enforce STAGE_DAILY_QUOTA
    const quotaCheck = await checkStageDailyQuota(platform);
    if (!quotaCheck.ok) {
      return {
        published: false,
        reason: quotaCheck.reason,
        publishedAt,
        status: 'failed',
      };
    }

    // W0-02 Gateway parity: enforce C-layer per-persona token bucket before dispatch
    const personaId = await resolveActivePersonaId();
    const rateLimitVerdict = checkPersonaRateLimit(personaId);
    if (!rateLimitVerdict.allowed) {
      return {
        published: false,
        reason: 'rate_limited',
        publishedAt,
        status: 'failed',
      };
    }

    const canonicalCommentId = `${platform}:${commentId}`;
    const replyTarget = await resolveBilibiliReplyTarget({
      canonicalCommentId,
      commentId,
    });

    let result: { success: boolean; rpid?: string; error_code?: number; v_voucher?: string };
    try {
      const postReplyWithTarget = bilibiliClient.postReply as (
        commentId: string,
        replyText: string,
        config?: Parameters<typeof bilibiliClient.postReply>[2],
        target?: {
          oid?: string | number | bigint;
          root?: string | number | bigint;
          parent?: string | number | bigint;
        },
      ) => ReturnType<typeof bilibiliClient.postReply>;
      result = replyTarget.oid
        ? await postReplyWithTarget(commentId, replyText, undefined, {
            oid: replyTarget.oid,
            root: replyTarget.root,
            parent: replyTarget.parent,
          })
        : await bilibiliClient.postReply(commentId, replyText);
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
      recordFailure(platform);
      const detectedSubclass = classifyAntiriskSubclass(error);
      const antiriskError =
        detectedSubclass === 'rate_limit' &&
        error instanceof Error &&
        !error.message.toLowerCase().includes('rate_limit') &&
        !error.message.includes('429')
          ? Object.assign(new Error('Bilibili reply API error: -412 rate_limit'), { code: -412 })
          : error;
      const subclass = await applyUnifiedAntiriskFailure({
        error: antiriskError,
        platform,
        commentId,
        traceId,
        source,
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
      recordFailure(platform);
      if (result.error_code !== undefined) {
        const errorCode = result.error_code;
        const codeProbe =
          errorCode === -412 || errorCode === 412
            ? Object.assign(new Error('Bilibili reply API error: -412 rate_limit'), { code: -412 })
            : errorCode === -429
              ? Object.assign(new Error('Bilibili reply API error: -429 rate_limit'), { code: -429 })
              : Object.assign(new Error(`${errorCode} ${result.v_voucher ?? ''}`), { code: errorCode });
        const subclass = await applyUnifiedAntiriskFailure({
          error: codeProbe,
          platform,
          commentId,
          traceId,
          source,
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

    // W0-02 Gateway parity: Avalon visibility probe (C-004 fail-open on probe_failed, fail-closed on shadowbanned)
    const probeConfig = await loadBilibiliRuntimeConfig();
    if (
      probeConfig &&
      result.rpid &&
      'verifyReplyVisible' in bilibiliClient &&
      typeof bilibiliClient.verifyReplyVisible === 'function'
    ) {
      checkPersonaRateLimit(personaId);
      const probeTargetOid = replyTarget.oid ?? commentId;
      const probeResult = await bilibiliClient.verifyReplyVisible(result.rpid, probeTargetOid, probeConfig);
      if (probeResult.status === 'shadowbanned') {
        await Promise.all([
          applyBackoff(personaId, 'shadowban', traceId),
          recordAntiriskSignal({
            event_type: 'reply_visibility_check',
            trace_id: traceId,
            comment_id: commentId,
            status: 'shadowbanned',
            error_subclass: 'shadowban',
            persona_id: personaId,
            metadata: {
              visibility_status: 'shadowbanned',
              probe_method: probeResult.probe_method ?? 'unknown',
              rpid: result.rpid,
              reason: probeResult.reason ?? 'rpid_absent',
              source,
            },
          }),
        ]);
        recordFailure(platform);
        return {
          published: false,
          reason: 'shadowbanned',
          publishedAt,
          status: 'failed',
        };
      }

      void recordObservabilityEvent({
        event_type: 'reply_visibility_check',
        trace_id: traceId,
        comment_id: commentId,
        status: probeResult.status,
        metadata: {
          visibility_status: probeResult.status,
          probe_method: probeResult.probe_method ?? 'unknown',
          rpid: result.rpid,
          reason: probeResult.reason ?? null,
          source,
        },
      }).catch((error: unknown) => {
        log.warn('gateway_reply_visibility_check_record_failed', {
          trace_id: traceId,
          comment_id: commentId,
          error: error instanceof Error ? error.message : String(error),
        });
      });
    }

    recordSuccess(platform);
    return {
      published: true,
      reason: 'published',
      publishedAt,
      status: 'published',
    };
  }

  return {
    published: false,
    reason: 'not_configured',
    status: 'failed',
  };
}

export async function defaultPublishPlatformReply(input: PublishPlatformInput): Promise<PublishExecutionResult> {
  const intent = buildPlatformPublishIntent(input);
  const { commentId, replyText, canonicalId, route } = resolveCommentReplyIntentParts(intent);

  return dispatchSidecarPlatformPublish({
    platform: input.platform,
    commentId,
    canonicalId,
    targetKind: intent.target.targetKind,
    route,
    replyText,
    forcePublish: input.forcePublish,
    traceId: input.traceId,
  });
}

export function isMissingReservationKeyColumnError(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false;
  }
  const normalized = error.message.toLowerCase();
  return normalized.includes('no such column') && normalized.includes('reservation_key');
}

type ExistingPublishLogRow = {
  id: number;
  reservation_key?: string | null;
  status?: string | null;
  created_at?: Date | string | null;
};

function isReclaimablePublishLogRow(existing: ExistingPublishLogRow, nowMs: number): boolean {
  const status = typeof existing.status === 'string' ? existing.status.trim().toLowerCase() : '';
  if (status === 'failed') {
    return true;
  }
  if (status === 'pending') {
    if (!existing.created_at) {
      return false;
    }
    const createdMs =
      existing.created_at instanceof Date ? existing.created_at.getTime() : Date.parse(String(existing.created_at));
    if (!Number.isFinite(createdMs)) {
      return false;
    }
    return nowMs - createdMs >= PUBLISH_RESERVATION_TTL_MS;
  }
  return false;
}

async function tryReclaimExistingReservation(
  prisma: ReturnType<typeof getPrisma>,
  existing: ExistingPublishLogRow,
  input: PublishReservationInput,
  nowMs: number,
): Promise<ReservePublishLogResult> {
  const nextReservationKey = `publish-log:${randomUUID()}`;
  const status = typeof existing.status === 'string' ? existing.status.trim().toLowerCase() : '';
  const where =
    status === 'pending'
      ? {
          id: existing.id,
          status: 'pending',
          created_at: { lte: new Date(nowMs - PUBLISH_RESERVATION_TTL_MS) },
        }
      : {
          id: existing.id,
          status: 'failed',
        };
  try {
    const updated = await prisma.publishLog.updateMany({
      where,
      data: {
        platform: input.platform,
        source: input.source,
        status: 'pending',
        reservation_key: nextReservationKey,
        published_at: null,
        failure_reason: null,
        created_at: new Date(nowMs),
      },
    });
    if (updated.count > 0) {
      return { duplicate: false, reservationKey: nextReservationKey };
    }
  } catch (error) {
    if (!isMissingReservationKeyColumnError(error)) {
      throw error;
    }
    const updated = await prisma.publishLog.updateMany({
      where,
      data: {
        platform: input.platform,
        source: input.source,
        status: 'pending',
        published_at: null,
        failure_reason: null,
        created_at: new Date(nowMs),
      },
    });
    if (updated.count > 0) {
      return { duplicate: false, reservationKey: nextReservationKey };
    }
  }

  return {
    duplicate: true,
    reservationKey: existing.reservation_key ?? `publish-log:${existing.id}`,
  };
}

export function createDurablePublishLogStore() {
  return {
    async reserve(input: PublishReservationInput): Promise<ReservePublishLogResult> {
      const prisma = getPrisma();
      const nowMs = Date.now();
      let existing: ExistingPublishLogRow | null = null;
      try {
        existing = await prisma.publishLog.findUnique({
          where: {
            uq_publish_logs_canonical_reply: {
              canonical_comment_id: input.canonicalCommentId,
              reply_hash: input.replyHash,
            },
          },
          select: {
            id: true,
            reservation_key: true,
            status: true,
            created_at: true,
          },
        });
      } catch (error) {
        if (!isMissingReservationKeyColumnError(error)) {
          throw error;
        }
        existing = await prisma.publishLog.findFirst({
          where: {
            canonical_comment_id: input.canonicalCommentId,
            reply_hash: input.replyHash,
          },
          select: {
            id: true,
            status: true,
            created_at: true,
          },
        });
      }
      if (existing) {
        if (isReclaimablePublishLogRow(existing, nowMs)) {
          return tryReclaimExistingReservation(prisma, existing, input, nowMs);
        }
        return {
          duplicate: true,
          reservationKey: existing.reservation_key ?? `publish-log:${existing.id}`,
        };
      }

      const reservationKey = `publish-log:${randomUUID()}`;
      try {
        await prisma.publishLog.create({
          data: {
            platform: input.platform,
            reservation_key: reservationKey,
            canonical_comment_id: input.canonicalCommentId,
            comment_id: input.commentId,
            reply_hash: input.replyHash,
            source: input.source,
            status: 'pending',
            published_at: null,
            failure_reason: null,
          },
        });
      } catch (error) {
        const fallbackConflict = async () => {
          const conflict = await prisma.publishLog.findFirst({
            where: {
              canonical_comment_id: input.canonicalCommentId,
              reply_hash: input.replyHash,
            },
            select: { id: true, status: true, created_at: true },
          });
          if (conflict) {
            if (isReclaimablePublishLogRow(conflict, nowMs)) {
              return tryReclaimExistingReservation(prisma, conflict, input, nowMs);
            }
            return {
              duplicate: true,
              reservationKey: `publish-log:${conflict.id}`,
            };
          }
          throw error;
        };

        if (isMissingReservationKeyColumnError(error)) {
          try {
            await prisma.publishLog.create({
              data: {
                platform: input.platform,
                canonical_comment_id: input.canonicalCommentId,
                comment_id: input.commentId,
                reply_hash: input.replyHash,
                source: input.source,
                status: 'pending',
                published_at: null,
                failure_reason: null,
              },
            });
            return { duplicate: false, reservationKey };
          } catch (retryError) {
            if (isMissingReservationKeyColumnError(retryError)) {
              return fallbackConflict();
            }
            throw retryError;
          }
        }

        const conflict = await prisma.publishLog.findUnique({
          where: {
            uq_publish_logs_canonical_reply: {
              canonical_comment_id: input.canonicalCommentId,
              reply_hash: input.replyHash,
            },
          },
          select: {
            id: true,
            reservation_key: true,
            status: true,
            created_at: true,
          },
        });
        if (conflict) {
          if (isReclaimablePublishLogRow(conflict, nowMs)) {
            return tryReclaimExistingReservation(prisma, conflict, input, nowMs);
          }
          return {
            duplicate: true,
            reservationKey: conflict.reservation_key ?? `publish-log:${conflict.id}`,
          };
        }
        throw error;
      }

      return { duplicate: false, reservationKey };
    },
    async finalize(input: PublishFinalizeInput): Promise<void> {
      const prisma = getPrisma();
      try {
        await prisma.publishLog.updateMany({
          where: { reservation_key: input.reservationKey },
          data: {
            status: input.status,
            source: input.source,
            failure_reason: input.failureReason ?? null,
            published_at: input.publishedAt ?? null,
            reservation_key: null,
          },
        });
      } catch (error) {
        if (!isMissingReservationKeyColumnError(error)) {
          throw error;
        }
      }
    },
  };
}

export function defaultCreateTraceId(preferred?: string): string {
  const normalized = String(preferred ?? '').trim();
  return normalized || randomUUID();
}
