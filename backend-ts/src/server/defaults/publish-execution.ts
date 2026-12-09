import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';

import {
  buildGatewayPublishIntent,
  buildPlatformPublishIntent,
  resolveCommentReplyIntentParts,
} from '../../domain/publish/comment-reply-intent.js';
import { getPrisma } from '../../lib/prisma.js';
import {
  checkUnifiedPublishGuards,
  dispatchGatewayBilibiliPublish,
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
      traceId: intent.traceId,
      forcePublish: input.forcePublish,
      source: intent.source,
      includeTraceHeader: false,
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

    return dispatchGatewayBilibiliPublish({
      commentId,
      replyText,
      platform,
      traceId,
      source,
    });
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

export function createDurablePublishLogStore() {
  return {
    async reserve(input: PublishReservationInput): Promise<ReservePublishLogResult> {
      const prisma = getPrisma();
      let existing;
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
          },
        });
      }
      if (existing) {
        const existingWithReservationKey = existing as { id: number; reservation_key?: string | null };
        return {
          duplicate: true,
          reservationKey: existingWithReservationKey.reservation_key ?? `publish-log:${existing.id}`,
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
            select: { id: true },
          });
          if (conflict) {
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
          },
        });
        if (conflict) {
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
