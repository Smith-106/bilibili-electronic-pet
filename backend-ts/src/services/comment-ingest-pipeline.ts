/**
 * Unified Comment Ingest & Queue Dispatch Pipeline (ISS-002).
 *
 * Shared canonical post-persistence pipeline consumed by BOTH:
 * - HTTP ingress (`server/comment-ingest.ts`)
 * - Bilibili Poller (`services/bilibili-poller.ts`)
 *
 * Enforces identical C-layer passive-response gating (`isPassiveResponseEligible`),
 * BullMQ `comment-event` enqueueing (`enqueueCommentEventJob`), and
 * `CommentQueueBacklog` durability fallback (`upsertCommentQueueBacklog`) across
 * both paths without any reverse `services/ -> server/` imports.
 */

import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';

import type { InteractionEvent } from '../domain/interaction/types.js';
import { parseOptionalEnvInt } from '../lib/env-parse.js';
import { createLogger } from '../lib/logger.js';
import { createCommentEventQueue } from '../workers/tasks/comment-event.task.js';
import { tryEnqueueTask } from '../workers/task-queue.js';
import { buildDefaultWorkerRetryConfig, secondsToMs } from '../workers/worker-config.js';
import { normalizeInteractionEventToCommentEvent } from './collector.js';
import { isCompliancePassive } from './compliance-mode.js';
import { TRIGGER_KEYWORDS } from './decider-rules.js';
import { recordObservabilityEvent } from './observability.js';

const log = createLogger('comment-ingest-pipeline');

export type CommentQueueRecovery = {
  backlog_id: number;
  status: 'pending_requeue' | 'requeued';
  recoverable: true;
  recovered?: boolean;
};

export type CommentQueueJobResult = { queued: boolean; error?: string };

export type PersistedCommentDispatchResult =
  | { status: 'gated_out'; queued: false; gateReason: string }
  | { status: 'queued'; queued: true; recovery?: CommentQueueRecovery }
  | { status: 'queue_unavailable'; queued: false; error?: string; recovery?: CommentQueueRecovery };

export function isPassiveResponseGateEnabled(): boolean {
  if (isCompliancePassive()) {
    return true;
  }
  return process.env.PASSIVE_RESPONSE_GATE_ENABLED !== 'false';
}

export function isPassiveResponseEligible(
  content: string,
  personaName: string | null,
): { eligible: boolean; reason: string } {
  const text = content ?? '';

  if (personaName) {
    const mentionRegex = /@\s*[一-龥\w-]+\s*/g;
    const normalizedName = personaName.trim().toLowerCase();
    let match: RegExpExecArray | null;
    while ((match = mentionRegex.exec(text)) !== null) {
      const token = match[0].replace(/^@\s*/, '').trim().toLowerCase();
      if (token && token === normalizedName) {
        return { eligible: true, reason: '@self' };
      }
    }
  }

  const lowered = text.toLowerCase();
  for (const keyword of TRIGGER_KEYWORDS) {
    if (keyword && lowered.includes(keyword.toLowerCase())) {
      return { eligible: true, reason: 'trigger_keyword' };
    }
  }

  return { eligible: false, reason: 'no_trigger' };
}

const COMPANION_SYSTEM_SPACE_KEY = 'companion:system';
const MEMORY_SPACE_CACHE_TTL_MS = 30_000;
const memorySpaceResolutionCache = new Map<string, { spaceId: number | undefined; expiresAt: number }>();

export function clearMemorySpaceCacheForTest(): void {
  memorySpaceResolutionCache.clear();
}

function isPositiveInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0;
}

/**
 * 解析评论事件对应的生产 memory_space_id（C-009 per-pet 隔离优先级）：
 *   1. persona:<personaId>（当前激活人格专属记忆空间）
 *   2. platform:<platform>（平台级记忆空间）
 *   3. companion:system（系统伴侣默认记忆空间）
 *   4. DEFAULT_MEMORY_SPACE_ID 环境变量回退
 * 任一查询异常均 fail-open 返回 undefined，绝不阻断评论入队。
 */
export async function resolveCommentMemorySpaceId(
  prisma: PrismaClient,
  input: { personaId?: string | null; platform?: string | null },
): Promise<number | undefined> {
  const normalizedPersona = (input.personaId ?? '').trim().toLowerCase();
  const normalizedPlatform = (input.platform ?? '').trim().toLowerCase();
  const envFallback = parseOptionalEnvInt(process.env.DEFAULT_MEMORY_SPACE_ID, 1, 2_147_483_647);

  const memorySpaceModel = (
    prisma as unknown as {
      memorySpace?: {
        findMany?: (args: {
          where: { space_key: { in: string[] } };
          select: { id: true; space_key: true };
        }) => Promise<Array<{ id: number; space_key: string }>>;
        findUnique?: (args: {
          where: { space_key: string };
          select: { id: true };
        }) => Promise<{ id: number } | null>;
      };
    }
  )?.memorySpace;

  if (!memorySpaceModel || (typeof memorySpaceModel.findMany !== 'function' && typeof memorySpaceModel.findUnique !== 'function')) {
    return envFallback;
  }

  const candidateKeys: string[] = [];
  if (normalizedPersona) {
    candidateKeys.push(`persona:${normalizedPersona}`);
  }
  if (normalizedPlatform && normalizedPlatform !== 'unknown') {
    candidateKeys.push(`platform:${normalizedPlatform}`);
  }
  candidateKeys.push(COMPANION_SYSTEM_SPACE_KEY);

  const cacheKey = `${normalizedPersona}::${normalizedPlatform}::${envFallback ?? ''}`;
  const now = Date.now();
  const cached = memorySpaceResolutionCache.get(cacheKey);
  if (cached && now < cached.expiresAt) {
    return cached.spaceId;
  }

  try {
    let resolved: number | undefined;
    if (typeof memorySpaceModel.findMany === 'function') {
      const rows = await memorySpaceModel.findMany({
        where: { space_key: { in: candidateKeys } },
        select: { id: true, space_key: true },
      });
      const byKey = new Map(rows.map((row) => [row.space_key.toLowerCase(), row.id]));
      for (const key of candidateKeys) {
        const hit = byKey.get(key.toLowerCase());
        if (isPositiveInt(hit)) {
          resolved = hit;
          break;
        }
      }
    } else if (typeof memorySpaceModel.findUnique === 'function') {
      for (const key of candidateKeys) {
        const row = await memorySpaceModel.findUnique({
          where: { space_key: key },
          select: { id: true },
        });
        if (isPositiveInt(row?.id)) {
          resolved = row.id;
          break;
        }
      }
    }

    const finalId = resolved ?? envFallback;
    memorySpaceResolutionCache.set(cacheKey, {
      spaceId: finalId,
      expiresAt: now + MEMORY_SPACE_CACHE_TTL_MS,
    });
    return finalId;
  } catch (error) {
    log.debug('comment_memory_space_resolution_failed', {
      persona_id: normalizedPersona || null,
      platform: normalizedPlatform || null,
      error: error instanceof Error ? error.message : String(error),
    });
    return envFallback;
  }
}

export function buildCommentEventQueuePayload(input: {
  event: InteractionEvent;
  source: string;
  traceId: string;
  memorySpaceId?: number;
}): Record<string, unknown> {
  const legacy = normalizeInteractionEventToCommentEvent(input.event);

  return {
    comment_id: legacy.comment_id,
    video_id: legacy.video_id,
    user_id: legacy.user_id,
    content: legacy.content,
    parent_id: legacy.parent_id,
    platform: input.event.platform,
    source: input.source,
    trace_id: input.traceId,
    ...(isPositiveInt(input.memorySpaceId) ? { memory_space_id: input.memorySpaceId } : {}),
    interaction: {
      ...input.event,
      ingressSource: input.source,
      traceId: input.traceId,
    },
  };
}

export async function getPendingCommentQueueBacklog(prisma: PrismaClient, canonicalCommentId: string) {
  if (!prisma.commentQueueBacklog || typeof prisma.commentQueueBacklog.findUnique !== 'function') {
    return null;
  }
  const backlog = await prisma.commentQueueBacklog.findUnique({
    where: { canonical_comment_id: canonicalCommentId },
  });
  if (!backlog || backlog.status !== 'pending_requeue') {
    return null;
  }
  return backlog;
}

export async function upsertCommentQueueBacklog(
  prisma: PrismaClient,
  input: {
    canonicalCommentId: string;
    commentId: string;
    platform: string;
    source: string;
    payload: Record<string, unknown>;
    error?: string;
  },
): Promise<CommentQueueRecovery> {
  const now = new Date();
  const backlog = await prisma.commentQueueBacklog.upsert({
    where: { canonical_comment_id: input.canonicalCommentId },
    update: {
      platform: input.platform,
      comment_id: input.commentId,
      source: input.source,
      payload_json: JSON.stringify(input.payload),
      status: 'pending_requeue',
      last_error: input.error ?? 'queue_unavailable',
      queue_attempts: { increment: 1 },
      last_attempt_at: now,
      updated_at: now,
    },
    create: {
      platform: input.platform,
      canonical_comment_id: input.canonicalCommentId,
      comment_id: input.commentId,
      source: input.source,
      payload_json: JSON.stringify(input.payload),
      status: 'pending_requeue',
      last_error: input.error ?? 'queue_unavailable',
      queue_attempts: 1,
      last_attempt_at: now,
      updated_at: now,
    },
  });

  return {
    backlog_id: backlog.id,
    status: 'pending_requeue',
    recoverable: true,
  };
}

export async function resolveCommentQueueBacklog(
  prisma: PrismaClient,
  input: {
    canonicalCommentId: string;
    payload: Record<string, unknown>;
    source: string;
  },
): Promise<CommentQueueRecovery | null> {
  const existing = await getPendingCommentQueueBacklog(prisma, input.canonicalCommentId);
  if (!existing) {
    return null;
  }

  const now = new Date();
  const backlog = await prisma.commentQueueBacklog.update({
    where: { canonical_comment_id: input.canonicalCommentId },
    data: {
      source: input.source,
      payload_json: JSON.stringify(input.payload),
      status: 'requeued',
      last_error: null,
      queue_attempts: { increment: 1 },
      last_attempt_at: now,
      recovered_at: now,
      updated_at: now,
    },
  });

  return {
    backlog_id: backlog.id,
    status: 'requeued',
    recoverable: true,
    recovered: true,
  };
}

function emitCommentEnqueueFailed(payload: Record<string, unknown>, reason: string): void {
  void recordObservabilityEvent({
    event_type: 'comment_enqueue_failed',
    trace_id: String(payload.trace_id ?? ''),
    status: 'failed',
    metadata: {
      comment_id: String(payload.comment_id ?? ''),
      platform: String(payload.platform ?? 'bilibili'),
      error: reason,
    },
  }).catch((err: unknown) => {
    log.warn('comment_enqueue_failed_event_record_failed', {
      comment_id: String(payload.comment_id ?? ''),
      error: err instanceof Error ? err.message : String(err),
    });
  });
}

let sharedCommentEventQueue: ReturnType<typeof createCommentEventQueue> | null = null;
let commentEventEnqueuerOverride: ((payload: Record<string, unknown>) => Promise<CommentQueueJobResult>) | null = null;

function getSharedCommentEventQueue(): ReturnType<typeof createCommentEventQueue> {
  if (!sharedCommentEventQueue) {
    sharedCommentEventQueue = createCommentEventQueue('comment-event');
  }
  return sharedCommentEventQueue;
}

export async function closeCommentEventQueue(): Promise<void> {
  const queue = sharedCommentEventQueue;
  sharedCommentEventQueue = null;
  if (!queue) {
    return;
  }
  await queue.close().catch(() => undefined);
}

export function setCommentEventEnqueuerForTest(
  fn: ((payload: Record<string, unknown>) => Promise<CommentQueueJobResult>) | null,
): void {
  commentEventEnqueuerOverride = fn;
}

export function buildCommentEventJobId(payload: Record<string, unknown>): string {
  const platform = String(payload.platform ?? 'bilibili');
  const commentId = String(payload.comment_id ?? '');
  const baseJobId = `comment-event:${platform}:${commentId}`;
  // 重试任务必须构造独立 jobId，避免被 BullMQ 24h/7d completed/failed 保留窗口静默去重吞掉
  if (String(payload.source ?? '').trim().toLowerCase() === 'retry') {
    const rawTraceId = typeof payload.trace_id === 'string' ? payload.trace_id.trim() : '';
    const retrySuffix = rawTraceId || randomUUID();
    return `${baseJobId}:retry:${retrySuffix}`;
  }
  return baseJobId;
}

const DEFAULT_WORKER_RETRY_JITTER = 0.5;

export async function enqueueCommentEventJob(payload: Record<string, unknown>): Promise<CommentQueueJobResult> {
  if (commentEventEnqueuerOverride) {
    return commentEventEnqueuerOverride(payload);
  }
  try {
    const queue = getSharedCommentEventQueue();
    const jobId = buildCommentEventJobId(payload);
    const retryConfig = buildDefaultWorkerRetryConfig();
    const result = await tryEnqueueTask(queue, payload as never, jobId, {
      attempts: Math.max(1, retryConfig.maxRetries),
      backoff: {
        type: 'exponential',
        delay: secondsToMs(retryConfig.retryBackoff),
        ...(retryConfig.retryJitter ? { jitter: DEFAULT_WORKER_RETRY_JITTER } : {}),
      },
    });
    if (!result.queued) {
      emitCommentEnqueueFailed(payload, result.error ?? 'queue_unavailable');
    }
    return result;
  } catch (error) {
    const reason = error instanceof Error ? error.message : 'queue_unavailable';
    emitCommentEnqueueFailed(payload, reason);
    return {
      queued: false,
      error: reason,
    };
  }
}

/**
 * Shared post-persistence dispatch used by both HTTP ingress and Bilibili poller:
 * applies the C-layer passive-response gate, enqueues eligible comments to BullMQ,
 * and saves a recoverable CommentQueueBacklog entry if Redis/BullMQ is unavailable.
 */
export async function dispatchPersistedCommentToQueue(
  prisma: PrismaClient,
  input: {
    platform: string;
    canonicalCommentId: string;
    commentId: string;
    content: string;
    source: string;
    traceId: string;
    personaId: string | null;
    queuePayload: Record<string, unknown>;
  },
): Promise<PersistedCommentDispatchResult> {
  if (isPassiveResponseGateEnabled()) {
    const { eligible, reason } = isPassiveResponseEligible(input.content, input.personaId);
    void recordObservabilityEvent({
      event_type: 'passive_response_gate',
      trace_id: input.traceId,
      comment_id: input.commentId,
      // 正常非触发评论记为 gated_out，避免误计入 readiness 的 rejected 违例阈值导致自 DoS
      status: eligible ? 'passed' : 'gated_out',
      metadata: { reason, source: input.source },
    }).catch((error: unknown) => {
      log.warn('passive_response_gate_counter_failed', {
        trace_id: input.traceId,
        comment_id: input.commentId,
        error: error instanceof Error ? error.message : String(error),
      });
    });
    if (!eligible) {
      return { status: 'gated_out', queued: false, gateReason: reason };
    }
  }

  // W2-01: 传播生产 memory_space_id，确保 comment-event worker 与 backlog 回放携带记忆空间上下文。
  const effectiveQueuePayload: Record<string, unknown> = { ...input.queuePayload };
  if (!isPositiveInt(effectiveQueuePayload.memory_space_id)) {
    const resolvedMemorySpaceId = await resolveCommentMemorySpaceId(prisma, {
      personaId: input.personaId,
      platform: input.platform,
    });
    if (isPositiveInt(resolvedMemorySpaceId)) {
      effectiveQueuePayload.memory_space_id = resolvedMemorySpaceId;
    }
  }

  const queueResult = await enqueueCommentEventJob(effectiveQueuePayload);
  if (!queueResult.queued) {
    let recovery: CommentQueueRecovery | undefined;
    if (prisma.commentQueueBacklog && typeof prisma.commentQueueBacklog.upsert === 'function') {
      recovery = await upsertCommentQueueBacklog(prisma, {
        canonicalCommentId: input.canonicalCommentId,
        commentId: input.commentId,
        platform: input.platform,
        source: input.source,
        payload: effectiveQueuePayload,
        error: queueResult.error,
      });
    }
    log.warn('comment_event_queue_unavailable', {
      trace_id: input.traceId,
      comment_id: input.commentId,
      source: input.source,
      error: queueResult.error,
      backlog_id: recovery?.backlog_id ?? null,
    });
    return {
      status: 'queue_unavailable',
      queued: false,
      error: queueResult.error,
      ...(recovery ? { recovery } : {}),
    };
  }

  const recovery = await resolveCommentQueueBacklog(prisma, {
    canonicalCommentId: input.canonicalCommentId,
    payload: effectiveQueuePayload,
    source: input.source,
  });

  return {
    status: 'queued',
    queued: true,
    ...(recovery ? { recovery } : {}),
  };
}
