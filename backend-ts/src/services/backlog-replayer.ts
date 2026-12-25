/**
 * Bounded periodic CommentQueueBacklog replay & dead-letter service (W1-01).
 *
 * Closes the durability loop for comments persisted into `CommentQueueBacklog`
 * when BullMQ/Redis was temporarily unavailable during HTTP ingest or polling:
 * - Queries bounded `status = 'pending_requeue'` rows ordered oldest-first (`created_at: 'asc'`)
 * - Re-enqueues via `enqueueCommentEventJob`
 * - Marks recovered rows `status = 'requeued'` with `recovered_at` and incremented `queue_attempts`
 * - Moves rows exceeding `maxAttempts` (default 5) or carrying unparseable payloads to `status = 'dead_letter'`
 * - Enforces `COMPLIANCE_MODE='passive'` compliance gating so replays never violate passive mode
 */

import type { PrismaClient } from '@prisma/client';

import { parseEnvInt } from '../lib/env-parse.js';
import { createLogger } from '../lib/logger.js';
import { prisma as getPrisma } from './db-queries.js';
import { isCompliancePassive } from './compliance-mode.js';
import {
  enqueueCommentEventJob,
  isPassiveResponseEligible,
  type CommentQueueJobResult,
} from './comment-ingest-pipeline.js';
import { recordObservabilityEvent } from './observability.js';

const log = createLogger('backlog-replayer');

export const DEFAULT_BACKLOG_REPLAY_BATCH_SIZE = 20;
export const DEFAULT_BACKLOG_REPLAY_MAX_ATTEMPTS = 5;
export const DEFAULT_BACKLOG_REPLAY_INTERVAL_MS = 60_000;

export interface ReplayCommentBacklogOptions {
  /** Maximum pending rows to scan per tick (default 20, clamped to 1..200). */
  batchSize?: number;
  /** Maximum total attempts before moving row to 'dead_letter' (default 5, clamped to 1..50). */
  maxAttempts?: number;
  /** Optional Prisma client override (defaults to singleton `prisma()`). */
  prismaClient?: PrismaClient;
  /** Optional enqueuer override (defaults to `enqueueCommentEventJob`). */
  enqueue?: (payload: Record<string, unknown>) => Promise<CommentQueueJobResult>;
  /** Optional clock override for deterministic unit tests. */
  now?: () => Date;
}

export interface ReplayCommentBacklogResult {
  scanned: number;
  requeued: number;
  failed: number;
  deadLettered: number;
  gatedOut: number;
}

export interface CommentBacklogReplayerHandle {
  stop: () => void;
  runOnce: () => Promise<ReplayCommentBacklogResult>;
}

function clampInt(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, Math.trunc(value)));
}

function parseBacklogPayload(rawJson: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(rawJson);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return null;
  } catch {
    return null;
  }
}

function emitBacklogReplayEvent(input: {
  eventType: string;
  traceId: string;
  commentId: string;
  status: string;
  metadata: Record<string, unknown>;
}): void {
  void recordObservabilityEvent({
    event_type: input.eventType,
    trace_id: input.traceId,
    comment_id: input.commentId,
    status: input.status,
    metadata: input.metadata,
  }).catch((error: unknown) => {
    log.warn('backlog_replay_observability_failed', {
      event_type: input.eventType,
      comment_id: input.commentId,
      error: error instanceof Error ? error.message : String(error),
    });
  });
}

/**
 * Replay a bounded batch of `pending_requeue` rows from `CommentQueueBacklog`.
 */
export async function replayPendingCommentBacklog(
  options: ReplayCommentBacklogOptions = {},
): Promise<ReplayCommentBacklogResult> {
  const defaultBatchSize = parseEnvInt(
    process.env.BACKLOG_REPLAY_BATCH_SIZE,
    DEFAULT_BACKLOG_REPLAY_BATCH_SIZE,
    1,
    200,
  );
  const defaultMaxAttempts = parseEnvInt(
    process.env.BACKLOG_REPLAY_MAX_ATTEMPTS,
    DEFAULT_BACKLOG_REPLAY_MAX_ATTEMPTS,
    1,
    50,
  );
  const batchSize =
    options.batchSize !== undefined ? clampInt(options.batchSize, 1, 200) : defaultBatchSize;
  const maxAttempts =
    options.maxAttempts !== undefined ? clampInt(options.maxAttempts, 1, 50) : defaultMaxAttempts;
  const client = options.prismaClient ?? getPrisma();
  const enqueue = options.enqueue ?? enqueueCommentEventJob;
  const now = options.now ?? (() => new Date());

  const result: ReplayCommentBacklogResult = {
    scanned: 0,
    requeued: 0,
    failed: 0,
    deadLettered: 0,
    gatedOut: 0,
  };

  if (
    !client.commentQueueBacklog ||
    typeof client.commentQueueBacklog.findMany !== 'function' ||
    typeof client.commentQueueBacklog.update !== 'function'
  ) {
    return result;
  }

  const rows = await client.commentQueueBacklog.findMany({
    where: { status: 'pending_requeue' },
    orderBy: { created_at: 'asc' },
    take: batchSize,
  });

  result.scanned = rows.length;

  for (const row of rows) {
    const attemptTime = now();
    const parsedPayload = parseBacklogPayload(row.payload_json);
    const traceId =
      parsedPayload && typeof parsedPayload.trace_id === 'string' && parsedPayload.trace_id.trim()
        ? parsedPayload.trace_id.trim()
        : `backlog-replay:${row.id}`;

    if (!parsedPayload) {
      await client.commentQueueBacklog.update({
        where: { id: row.id },
        data: {
          status: 'dead_letter',
          last_error: 'invalid_payload_json',
          queue_attempts: { increment: 1 },
          last_attempt_at: attemptTime,
          updated_at: attemptTime,
        },
      });
      result.deadLettered += 1;
      log.warn('comment_backlog_dead_lettered', {
        backlog_id: row.id,
        comment_id: row.comment_id,
        platform: row.platform,
        reason: 'invalid_payload_json',
      });
      emitBacklogReplayEvent({
        eventType: 'backlog_replay_dead_letter',
        traceId,
        commentId: row.comment_id,
        status: 'dead_letter',
        metadata: {
          backlog_id: row.id,
          platform: row.platform,
          reason: 'invalid_payload_json',
          queue_attempts: row.queue_attempts + 1,
        },
      });
      continue;
    }

    if (row.queue_attempts >= maxAttempts) {
      await client.commentQueueBacklog.update({
        where: { id: row.id },
        data: {
          status: 'dead_letter',
          last_error: row.last_error ?? 'max_attempts_exceeded',
          last_attempt_at: attemptTime,
          updated_at: attemptTime,
        },
      });
      result.deadLettered += 1;
      log.warn('comment_backlog_dead_lettered', {
        backlog_id: row.id,
        comment_id: row.comment_id,
        platform: row.platform,
        queue_attempts: row.queue_attempts,
        max_attempts: maxAttempts,
      });
      emitBacklogReplayEvent({
        eventType: 'backlog_replay_dead_letter',
        traceId,
        commentId: row.comment_id,
        status: 'dead_letter',
        metadata: {
          backlog_id: row.id,
          platform: row.platform,
          reason: 'max_attempts_exceeded',
          queue_attempts: row.queue_attempts,
        },
      });
      continue;
    }

    if (isCompliancePassive()) {
      const content = typeof parsedPayload.content === 'string' ? parsedPayload.content : '';
      const personaId = typeof parsedPayload.persona_id === 'string' ? parsedPayload.persona_id : null;
      const eligibility = isPassiveResponseEligible(content, personaId);
      if (!eligibility.eligible) {
        await client.commentQueueBacklog.update({
          where: { id: row.id },
          data: {
            status: 'gated_out',
            last_error: 'compliance_mode_passive',
            last_attempt_at: attemptTime,
            updated_at: attemptTime,
          },
        });
        result.gatedOut += 1;
        emitBacklogReplayEvent({
          eventType: 'passive_response_gate',
          traceId,
          commentId: row.comment_id,
          status: 'gated_out',
          metadata: {
            backlog_id: row.id,
            platform: row.platform,
            reason: eligibility.reason,
            source: 'backlog_replay',
          },
        });
        continue;
      }
    }

    const replayPayload: Record<string, unknown> = {
      ...parsedPayload,
      comment_id: parsedPayload.comment_id ?? row.comment_id,
      platform: parsedPayload.platform ?? row.platform,
      source: parsedPayload.source ?? row.source,
      trace_id: traceId,
    };

    const queueResult = await enqueue(replayPayload);
    if (queueResult.queued) {
      await client.commentQueueBacklog.update({
        where: { id: row.id },
        data: {
          status: 'requeued',
          last_error: null,
          queue_attempts: { increment: 1 },
          last_attempt_at: attemptTime,
          recovered_at: attemptTime,
          updated_at: attemptTime,
        },
      });
      result.requeued += 1;
      emitBacklogReplayEvent({
        eventType: 'backlog_replay_requeued',
        traceId,
        commentId: row.comment_id,
        status: 'requeued',
        metadata: {
          backlog_id: row.id,
          platform: row.platform,
          queue_attempts: row.queue_attempts + 1,
        },
      });
      continue;
    }

    const nextAttempts = row.queue_attempts + 1;
    const shouldDeadLetter = nextAttempts >= maxAttempts;
    const errorMessage = queueResult.error ?? 'queue_unavailable';

    await client.commentQueueBacklog.update({
      where: { id: row.id },
      data: {
        status: shouldDeadLetter ? 'dead_letter' : 'pending_requeue',
        last_error: errorMessage,
        queue_attempts: { increment: 1 },
        last_attempt_at: attemptTime,
        updated_at: attemptTime,
      },
    });

    if (shouldDeadLetter) {
      result.deadLettered += 1;
      log.warn('comment_backlog_dead_lettered', {
        backlog_id: row.id,
        comment_id: row.comment_id,
        platform: row.platform,
        queue_attempts: nextAttempts,
        max_attempts: maxAttempts,
        last_error: errorMessage,
      });
      emitBacklogReplayEvent({
        eventType: 'backlog_replay_dead_letter',
        traceId,
        commentId: row.comment_id,
        status: 'dead_letter',
        metadata: {
          backlog_id: row.id,
          platform: row.platform,
          reason: errorMessage,
          queue_attempts: nextAttempts,
        },
      });
    } else {
      result.failed += 1;
    }
  }

  return result;
}

/**
 * Start a bounded, unref'd periodic CommentQueueBacklog replay scheduler suitable for worker-main.ts.
 */
export function startCommentBacklogReplayer(
  options: ReplayCommentBacklogOptions & { intervalMs?: number } = {},
): CommentBacklogReplayerHandle {
  const defaultIntervalMs = parseEnvInt(
    process.env.BACKLOG_REPLAY_INTERVAL_SECONDS,
    DEFAULT_BACKLOG_REPLAY_INTERVAL_MS / 1000,
    5,
    3600,
  ) * 1000;
  const intervalMs =
    options.intervalMs !== undefined ? clampInt(options.intervalMs, 1_000, 3_600_000) : defaultIntervalMs;

  let running = false;
  const runOnce = async (): Promise<ReplayCommentBacklogResult> => {
    if (running) {
      return { scanned: 0, requeued: 0, failed: 0, deadLettered: 0, gatedOut: 0 };
    }
    running = true;
    try {
      return await replayPendingCommentBacklog(options);
    } finally {
      running = false;
    }
  };

  const timer = setInterval(() => {
    void runOnce().catch((error: unknown) => {
      log.warn('comment_backlog_replay_tick_failed', {
        error: error instanceof Error ? error.message : String(error),
      });
    });
  }, intervalMs);
  timer.unref?.();

  return {
    stop: () => clearInterval(timer),
    runOnce,
  };
}
