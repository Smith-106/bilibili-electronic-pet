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

import type { PrismaClient } from '@prisma/client';

import type { InteractionEvent } from '../domain/interaction/types.js';
import { createLogger } from '../lib/logger.js';
import { createCommentEventQueue } from '../workers/tasks/comment-event.task.js';
import { tryEnqueueTask } from '../workers/task-queue.js';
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

export function buildCommentEventQueuePayload(input: {
  event: InteractionEvent;
  source: string;
  traceId: string;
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

export async function enqueueCommentEventJob(payload: Record<string, unknown>): Promise<CommentQueueJobResult> {
  if (commentEventEnqueuerOverride) {
    return commentEventEnqueuerOverride(payload);
  }
  try {
    const queue = getSharedCommentEventQueue();
    const jobId = `comment-event:${String(payload.platform ?? 'bilibili')}:${String(payload.comment_id ?? '')}`;
    const result = await tryEnqueueTask(queue, payload as never, jobId, {
      attempts: 3,
      backoff: { type: 'exponential', delay: 5000 },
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
      status: eligible ? 'passed' : 'rejected',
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

  const queueResult = await enqueueCommentEventJob(input.queuePayload);
  if (!queueResult.queued) {
    let recovery: CommentQueueRecovery | undefined;
    if (prisma.commentQueueBacklog && typeof prisma.commentQueueBacklog.upsert === 'function') {
      recovery = await upsertCommentQueueBacklog(prisma, {
        canonicalCommentId: input.canonicalCommentId,
        commentId: input.commentId,
        platform: input.platform,
        source: input.source,
        payload: input.queuePayload,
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
    payload: input.queuePayload,
    source: input.source,
  });

  return {
    status: 'queued',
    queued: true,
    ...(recovery ? { recovery } : {}),
  };
}
