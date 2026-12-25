/**
 * Publisher mode implementations (manual_queue / simulated / webhook / real_publish).
 * Extracted from publisher.ts (pure extraction — behavior unchanged).
 */

import type { PublishReason } from '../domain/publish/types.js';
import { createLogger } from '../lib/logger.js';
import { prisma as getPrisma } from './db-queries.js';
import * as bilibiliClient from './bilibili-client.js';
import { loadBilibiliRuntimeConfig } from './bilibili-runtime-config.js';
import { recordAntiriskSignal, recordObservabilityEvent } from './observability.js';
import { applyBackoff } from './backoff-decision.js';
import { checkPersonaRateLimit } from './persona-token-bucket.js';
import { isPublishLogStorageError, parseMockFromEnv, classifyAntiriskSubclass } from './publisher-failure.js';
import { dispatchWebhookPublish } from './publish-kernel.js';
import {
  safeCreatePublishLog,
  createReplyHash,
  resolveActivePersonaId,
  type PublishLogContext,
} from './publisher-store.js';

const log = createLogger('publisher-modes');

type PublishTuple = [boolean, PublishReason, Date | null, Record<string, unknown> | null];

export const MAX_STAGE_DAILY_QUOTA = 10_000;
export const STALE_PENDING_RESERVATION_MS = 5 * 60 * 1000;

export type BilibiliReplyTargetHint = {
  containerId?: string;
  parentExternalId?: string;
};

export type ResolvedBilibiliReplyTarget = {
  oid?: string;
  root: string;
  parent: string;
};

/**
 * Parse STAGE_DAILY_QUOTA strictly with dual bounds [0, MAX_STAGE_DAILY_QUOTA].
 * Returns default 10 when unset; returns null (fail-closed) on non-integer or out-of-range values.
 */
export function parseStageDailyQuota(rawQuota: string | undefined = process.env.STAGE_DAILY_QUOTA): number | null {
  if (rawQuota === undefined) {
    return 10;
  }
  const trimmed = rawQuota.trim();
  if (!/^\d+$/.test(trimmed)) {
    return null;
  }
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(parsed) || parsed < 0 || parsed > MAX_STAGE_DAILY_QUOTA) {
    return null;
  }
  return parsed;
}

/**
 * Shared daily real-publish quota check (W0-02).
 * Counts today's published/shadowbanned rows for the platform (excluding dry_run/simulated sources)
 * instead of filtering `source: 'real_publish'` which never matched production provenance strings.
 */
export async function checkStageDailyQuota(
  platform: string,
): Promise<{ ok: true } | { ok: false; reason: 'stage_quota_misconfigured' | 'stage_quota_exceeded' }> {
  const dailyQuota = parseStageDailyQuota(process.env.STAGE_DAILY_QUOTA);
  if (dailyQuota === null) {
    return { ok: false, reason: 'stage_quota_misconfigured' };
  }

  const startOfDay = new Date();
  startOfDay.setUTCHours(0, 0, 0, 0);
  let todayPublished = 0;
  try {
    const prisma = getPrisma();
    const publishLogModel = prisma.publishLog as {
      count?: (args: unknown) => Promise<number>;
    };
    if (typeof publishLogModel.count === 'function') {
      todayPublished = await publishLogModel.count({
        where: {
          platform,
          status: { in: ['published', 'shadowbanned'] },
          source: { notIn: ['dry_run', 'simulated'] },
          published_at: { gte: startOfDay },
        },
      });
    }
  } catch (error) {
    if (!isPublishLogStorageError(error)) {
      throw error;
    }
  }

  if (todayPublished >= dailyQuota) {
    return { ok: false, reason: 'stage_quota_exceeded' };
  }
  return { ok: true };
}

/**
 * Resolve Bilibili video numeric aid (oid) + root/parent rpid from Comment -> BilibiliVideo.
 * Fail-safe: returns `{ oid: undefined, root, parent }` when DB models/rows are absent (e.g. isolated unit tests).
 */
export async function resolveBilibiliReplyTarget(
  context: Pick<PublishLogContext, 'canonicalCommentId' | 'commentId'>,
  targetHint?: BilibiliReplyTargetHint,
): Promise<ResolvedBilibiliReplyTarget> {
  let videoId = targetHint?.containerId?.trim() || '';
  let parentId = targetHint?.parentExternalId?.trim() || '';

  const prisma = getPrisma() as unknown as {
    comment?: {
      findUnique?: (args: unknown) => Promise<{ video_id?: string | null; parent_id?: string | null } | null>;
      findFirst?: (args: unknown) => Promise<{ video_id?: string | null; parent_id?: string | null } | null>;
    };
    bilibiliVideo?: {
      findUnique?: (args: unknown) => Promise<{ aid?: bigint | number | string | null } | null>;
    };
  };

  if (!videoId || !parentId) {
    try {
      let commentRow: { video_id?: string | null; parent_id?: string | null } | null = null;
      if (typeof prisma.comment?.findUnique === 'function') {
        commentRow = await prisma.comment.findUnique({
          where: { canonical_comment_id: context.canonicalCommentId },
          select: { video_id: true, parent_id: true },
        });
      } else if (typeof prisma.comment?.findFirst === 'function') {
        commentRow = await prisma.comment.findFirst({
          where: { comment_id: context.commentId },
          select: { video_id: true, parent_id: true },
        });
      }
      if (!videoId && commentRow?.video_id) {
        videoId = commentRow.video_id.trim();
      }
      if (!parentId && commentRow?.parent_id) {
        parentId = commentRow.parent_id.trim();
      }
    } catch {
      // Fail-safe fallback when Comment lookup is unavailable
    }
  }

  let resolvedOid: string | undefined;
  if (videoId) {
    if (/^\d+$/.test(videoId)) {
      resolvedOid = videoId;
    } else if (typeof prisma.bilibiliVideo?.findUnique === 'function') {
      try {
        const videoRow = await prisma.bilibiliVideo.findUnique({
          where: { bvid: videoId },
          select: { aid: true },
        });
        if (videoRow?.aid !== null && videoRow?.aid !== undefined) {
          const aidStr = String(videoRow.aid).trim();
          if (/^\d+$/.test(aidStr) && aidStr !== '0') {
            resolvedOid = aidStr;
          }
        }
      } catch {
        // Fail-safe fallback when BilibiliVideo lookup is unavailable
      }
    }
  }

  const root = parentId && parentId !== '0' ? parentId : context.commentId;
  return {
    ...(resolvedOid ? { oid: resolvedOid } : {}),
    root,
    parent: context.commentId,
  };
}

/**
 * Reclaim a prior failed / pending_review / stale-pending PublishLog row in-place before falling back
 * to safeCreatePublishLog so retries and manual approvals are never wedged by uq_publish_logs_canonical_reply.
 */
export async function recordOrReclaimPublishLog(data: {
  platform: string;
  canonical_comment_id: string;
  comment_id: string;
  reply_hash: string;
  source: string;
  status: string;
  published_at: Date | null;
  failure_reason: string | null;
}): Promise<void> {
  const prisma = getPrisma();
  const publishLogModel = prisma.publishLog as {
    updateMany?: (args: unknown) => Promise<{ count: number }>;
  };
  if (typeof publishLogModel.updateMany === 'function') {
    const stalePendingCutoff = new Date(Date.now() - STALE_PENDING_RESERVATION_MS);
    try {
      const updated = await publishLogModel.updateMany({
        where: {
          canonical_comment_id: data.canonical_comment_id,
          reply_hash: data.reply_hash,
          OR: [
            { status: 'failed' },
            { status: 'pending_review' },
            { status: 'pending', created_at: { lt: stalePendingCutoff } },
          ],
        },
        data: {
          platform: data.platform,
          source: data.source,
          status: data.status,
          published_at: data.published_at,
          failure_reason: data.failure_reason,
          reservation_key: null,
        },
      });
      if (updated && updated.count > 0) {
        return;
      }
    } catch (error) {
      if (!isPublishLogStorageError(error)) {
        throw error;
      }
    }
  }
  await safeCreatePublishLog(data);
}

/**
 * manual_queue mode: Record job for human review
 */
export async function publishManualQueue(
  context: PublishLogContext,
  replyText: string,
): Promise<PublishTuple> {
  const replyHash = createReplyHash(context.commentId, replyText);
  const now = new Date();

  await recordOrReclaimPublishLog({
    platform: context.platform,
    canonical_comment_id: context.canonicalCommentId,
    comment_id: context.commentId,
    reply_hash: replyHash,
    source: context.source,
    status: 'pending_review',
    published_at: now,
    failure_reason: null,
  });

  log.info(`[publisher] Queued for manual review: comment ${context.commentId}`, {
    comment_id: context.commentId,
  });
  return [true, 'manual_queued', now, null];
}

/**
 * simulated mode: Simulate a publish. Default behavior (no PUBLISHER_SIMULATED_RESPONSES)
 * records a 'published' row without calling the API (backward compatible).
 *
 * When PUBLISHER_SIMULATED_RESPONSES is set (P3 warmup / L7), inject a mock
 * PostReplyResult via postReply's config.mockPostReplyResult short-circuit (no fetch).
 * If the mock yields -352 behavior_anomaly, throw so publishIntentWithResult's catch
 * path runs classifyAntiriskSubclass → applyBackoff (reuses the publishReal -352 throw
 * path, end-to-end online eval for the simulated stage).
 */
export async function publishSimulated(
  context: PublishLogContext,
  replyText: string,
): Promise<PublishTuple> {
  const mock = parseMockFromEnv();
  if (mock) {
    // Mock injection: postReply short-circuits on config.mockPostReplyResult (no fetch).
    // On -352, throw to route through classifyAntiriskSubclass → applyBackoff (mirrors
    // publishReal -352 throw path) so the simulated stage can exercise the full
    // antirisk chain end-to-end.
    const result = await bilibiliClient.postReply(context.commentId, replyText, { mockPostReplyResult: mock });
    if (!result.success && result.error_code === -352) {
      throw new Error(`-352 behavior_anomaly v_voucher=${result.v_voucher ?? ''}`);
    }
    // Non-352 mock failure (e.g. success:false without -352): MUST NOT fall through to
    // record status:'published' — that would silently flip a mock-declared failure into a
    // success publish_log row (state inconsistency, pollutes drop_count/quota eval).
    // Return a distinct non-published tuple instead. L7 tuple contract (no throw).
    if (!result.success) {
      return [false, 'simulated_mock_failed', new Date(), { error_code: result.error_code ?? null }];
    }
    // success:true mock: fall through to record the simulated publish.
  }

  const replyHash = createReplyHash(context.commentId, replyText);
  const now = new Date();

  await recordOrReclaimPublishLog({
    platform: context.platform,
    canonical_comment_id: context.canonicalCommentId,
    comment_id: context.commentId,
    reply_hash: replyHash,
    source: context.source,
    status: 'published',
    published_at: now,
    failure_reason: null,
  });

  log.info(`[publisher] Simulated publish: comment ${context.commentId}`, {
    comment_id: context.commentId,
  });
  return [true, 'simulated', now, null];
}

/**
 * webhook mode: Call external webhook via unified publish kernel transport (ISS-001).
 * LOCKED CONTRACT: Write PublishLog ONLY on success; NEVER write PublishLog when webhook fails.
 */
export async function publishWebhook(
  contextOrCommentId: PublishLogContext | string,
  replyText: string,
  traceId?: string,
): Promise<PublishTuple> {
  const context: PublishLogContext =
    typeof contextOrCommentId === 'string'
      ? {
          platform: 'bilibili',
          canonicalCommentId: `bilibili:${contextOrCommentId}`,
          commentId: contextOrCommentId,
          source: 'webhook',
        }
      : contextOrCommentId;

  const dispatch = await dispatchWebhookPublish({
    commentId: context.commentId,
    replyText,
    traceId,
    includeTraceHeader: true,
  });

  if (dispatch.httpStatus !== undefined) {
    const reason: PublishReason = dispatch.httpStatus >= 500 ? '5xx' : 'publish_failed';
    return [false, reason, dispatch.publishedAt, { webhook_http_status: dispatch.httpStatus }];
  }

  if (dispatch.published) {
    const replyHash = createReplyHash(context.commentId, replyText);
    await recordOrReclaimPublishLog({
      platform: context.platform,
      canonical_comment_id: context.canonicalCommentId,
      comment_id: context.commentId,
      reply_hash: replyHash,
      source: context.source || 'webhook',
      status: 'published',
      published_at: dispatch.publishedAt,
      failure_reason: null,
    });
    return [true, 'webhook_published', dispatch.publishedAt, { webhook_response: dispatch.responsePayload }];
  }

  return [false, dispatch.reason as PublishReason, dispatch.publishedAt, null];
}

/**
 * real_publish mode: Post reply via Bilibili API
 *
 * On a structured API failure (e.g. -352 behavior_anomaly, -429 / -412 rate_limit),
 * postReply surfaces `error_code` + `v_voucher`. We throw an Error preserving the actual
 * error_code so publishIntentWithResult's catch path classifies it accurately via
 * classifyAntiriskSubclass and applies the right backoff cap (600s behavior_anomaly vs 60s rate_limit).
 */
export async function publishReal(
  context: PublishLogContext,
  replyText: string,
  traceId?: string,
  targetHint?: BilibiliReplyTargetHint,
): Promise<PublishTuple> {
  // STAGE_DAILY_QUOTA (P3 warmup / W0-02): bounded quota check over platform real publishes.
  const quotaCheck = await checkStageDailyQuota(context.platform);
  if (!quotaCheck.ok) {
    return [false, quotaCheck.reason, new Date(), null];
  }

  const replyTarget = await resolveBilibiliReplyTarget(context, targetHint);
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
  const result = replyTarget.oid
    ? await postReplyWithTarget(context.commentId, replyText, undefined, {
        oid: replyTarget.oid,
        root: replyTarget.root,
        parent: replyTarget.parent,
      })
    : await bilibiliClient.postReply(context.commentId, replyText);
  const publishedAt = new Date();

  if (!result.success) {
    const replyHash = createReplyHash(context.commentId, replyText);

    // W0-02: preserve actual error_code (-352 behavior_anomaly vs -429/-412 rate_limit)
    // instead of collapsing -429/-412 into a hardcoded '-352 behavior_anomaly' string.
    if (result.error_code !== undefined) {
      const code = result.error_code;
      if (code === -352) {
        const voucher = result.v_voucher ?? '';
        const err = new Error(`-352 behavior_anomaly v_voucher=${voucher}`) as Error & { code?: number };
        err.code = -352;
        throw err;
      }
      if (code === -429) {
        const err = new Error('Bilibili reply API error: -429 rate_limit') as Error & { code?: number };
        err.code = -429;
        throw err;
      }
      if (code === -412 || code === 412) {
        const err = new Error('Bilibili reply API error: -412 rate_limit') as Error & { code?: number };
        err.code = -412;
        throw err;
      }
      const codeProbe = { code, message: String(code) };
      const detectedSubclass = classifyAntiriskSubclass(codeProbe);
      if (detectedSubclass) {
        const voucherPart = result.v_voucher ? ` v_voucher=${result.v_voucher}` : '';
        const err = new Error(
          `Bilibili reply API error: ${code} ${detectedSubclass}${voucherPart}`,
        ) as Error & { code?: number };
        err.code = code;
        throw err;
      }
    }

    await recordOrReclaimPublishLog({
      platform: context.platform,
      canonical_comment_id: context.canonicalCommentId,
      comment_id: context.commentId,
      reply_hash: replyHash,
      source: context.source,
      status: 'failed',
      failure_reason: 'publish_failed',
      published_at: publishedAt,
    });

    return [false, 'publish_failed', publishedAt, null];
  }

  const replyHash = createReplyHash(context.commentId, replyText);

  // TASK-002/D1: post-publish visibility self-check. postReply returned a real rpid, but the
  // platform may have silently shadowbanned the reply (Avalon 阿瓦隆风控 ShadowBan 8-state —
  // the reply is accepted with 200 + rpid yet never appears in the public comment list). Probe
  // the comment list via verifyReplyVisible to close the platform-side semantic gap: a
  // publish_success MUST mean the reply is actually visible, not just accepted.
  //
  // C-008: the probe shares the C-layer persona token bucket (capacity 20 / refill 20-min) —
  // checkPersonaRateLimit consumes 1 token so the probe counts against the publish quota (a
  // probe-heavy loop leaves fewer tokens for real publishing). A null persona never consumes
  // (checkPersonaRateLimit fail-open on null). The probe runs regardless of the rate-limit
  // verdict: the publish already succeeded, withholding the visibility check would hide a
  // shadowban — the token accounting is the budget signal, not a probe gate.
  const probePersonaId = await resolveActivePersonaId();
  checkPersonaRateLimit(probePersonaId);

  const probeConfig = await loadBilibiliRuntimeConfig();
  // Visibility probe outcome — default fail-open ('probe_failed' with reason 'config_unavailable')
  // when the runtime config could not be reloaded: the publish itself succeeded (postReply
  // surfaced the rpid), so a config-reload gap MUST NOT flip this to shadowbanned (C-004
  // fail-open). Only a successful dual-view probe that finds the rpid absent in BOTH views
  // is classified shadowbanned (fail-closed).
  let visibilityStatus: 'visible' | 'shadowbanned' | 'probe_failed' = 'probe_failed';
  let visibilityProbeMethod: 'sender_cookie' | 'seek_rpid' | null = null;
  let visibilityReason: string | null = 'config_unavailable';
  if (probeConfig && 'verifyReplyVisible' in bilibiliClient && typeof bilibiliClient.verifyReplyVisible === 'function') {
    const probeTargetOid = replyTarget.oid ?? context.commentId;
    const probeResult = await bilibiliClient.verifyReplyVisible(result.rpid, probeTargetOid, probeConfig);
    visibilityStatus = probeResult.status;
    visibilityProbeMethod = probeResult.probe_method;
    visibilityReason = probeResult.reason ?? null;
  }

  // Map the probe verdict to the PublishLog row. Reuses the existing `status` column to carry
  // the visibility_status value (status='shadowbanned' on a confirmed shadowban; 'published'
  // otherwise) + `failure_reason` for the probe_method/detail — ZERO schema migration
  // (C-002/ZM-001: no new ReplyVisibilityLog model, no metadata JSON column added; the
  // visibility_status semantic rides on the existing status enum). The ObservabilityEvent
  // side of the double-write (event_type='reply_visibility_check') is persisted below only
  // for the shadowbanned verdict (antirisk signal path) per C-004 — probe_failed is fail-open
  // and records NO antirisk signal (only this PublishLog row + a normal observability event).
  const publishLogStatus =
    visibilityStatus === 'shadowbanned'
      ? 'shadowbanned'
      : visibilityStatus === 'probe_failed'
        ? 'published' // publish succeeded; probe faulted — keep 'published', record detail in failure_reason
        : 'published';
  const publishLogFailureReason =
    visibilityStatus === 'shadowbanned'
      ? `shadowbanned:${visibilityProbeMethod ?? 'unknown'}`
      : visibilityStatus === 'probe_failed'
        ? `probe_failed:${visibilityReason ?? 'unknown'}`
        : null;

  await recordOrReclaimPublishLog({
    platform: context.platform,
    canonical_comment_id: context.canonicalCommentId,
    comment_id: context.commentId,
    reply_hash: replyHash,
    source: context.source,
    // visibility_status (TASK-002/D1): 'shadowbanned' on a confirmed shadowban, else 'published'.
    status: publishLogStatus,
    published_at: publishedAt,
    failure_reason: publishLogFailureReason,
  });

  // C-002/C-004 double-write: only a confirmed shadowbanned verdict records an antirisk
  // signal (event_type='reply_visibility_check', error_subclass='shadowban') + applies the
  // A-layer 600s backoff (mirrors behavior_anomaly cap). probe_failed records NOTHING here
  // (fail-open — a transient probe glitch must not trip 600s backoff / readiness red); the
  // visible verdict records a normal fire-and-forget observability event for online eval.
  if (visibilityStatus === 'shadowbanned') {
    // applyBackoff writes its own ObservabilityEvent {event_type:'backoff_applied'} with
    // error_subclass='shadowban' (fail-closed, never throws) — TASK-004 A-layer seam.
    // H2 fix: applyBackoff (内部含 recordAntiriskSignal 写 backoff_applied) 与本处
    // recordAntiriskSignal (写 reply_visibility_check) 是两条独立 antirisk signal, 各自
    // fail-closed (recordAntiriskSignal 内部 catch 不抛). Promise.all 并行省 1 个串行 DB
    // round-trip, 仍同步 await 完成 — 守 LD-04 (antirisk signal MUST 同步持久化, 非移 fire-and-forget).
    await Promise.all([
      applyBackoff(probePersonaId, 'shadowban', traceId ?? context.canonicalCommentId),
      recordAntiriskSignal({
        event_type: 'reply_visibility_check',
        trace_id: traceId ?? context.canonicalCommentId,
        comment_id: context.commentId,
        status: 'shadowbanned',
        error_subclass: 'shadowban',
        persona_id: probePersonaId,
        metadata: {
          visibility_status: 'shadowbanned',
          probe_method: visibilityProbeMethod ?? 'unknown',
          rpid: result.rpid,
          reason: visibilityReason ?? 'rpid_absent',
        },
      }),
    ]);
    // Fail-closed tuple: the publish is not actually visible, so surface failure (not
    // 'published') so the catch path / circuit breaker / readiness all reflect the truth.
    // Does NOT throw (L7 tuple contract) — publishIntentWithResult returns this tuple and
    // classifyAntiriskSubclass is NOT re-invoked (the antirisk signal was already recorded
    // inline above, the backoff already applied).
    return [false, 'shadowbanned', publishedAt, { new_rpid: result.rpid, visibility: visibilityStatus }];
  }

  // visible / probe_failed: record a normal observability event (fire-and-forget) for online
  // eval of the visibility-probe pass rate. NOT an antirisk signal.
  void recordObservabilityEvent({
    event_type: 'reply_visibility_check',
    trace_id: traceId ?? context.canonicalCommentId,
    comment_id: context.commentId,
    status: visibilityStatus,
    metadata: {
      visibility_status: visibilityStatus,
      probe_method: visibilityProbeMethod ?? 'unknown',
      rpid: result.rpid,
      reason: visibilityReason,
    },
  }).catch((error: unknown) => {
    // Fire-and-forget failure must not break the publish tuple (mirrors recordObservabilityEvent
    // containment in observability.ts). Log only.
    log.warn('reply_visibility_check_record_failed', {
      trace_id: traceId ?? context.canonicalCommentId,
      comment_id: context.commentId,
      error: error instanceof Error ? error.message : String(error),
    });
  });

  if (visibilityStatus === 'probe_failed') {
    // Fail-open: publish succeeded, probe faulted. Return published (not 'published_visible'
    // to avoid a status enum explosion — the probe detail is in failure_reason). Keep the
    // success tuple so the publish pipeline proceeds; the probe detail is auditable.
    return [true, 'published', publishedAt, { new_rpid: result.rpid, visibility: 'probe_failed' }];
  }

  return [true, 'published', publishedAt, { new_rpid: result.rpid, visibility: 'visible' }];
}
