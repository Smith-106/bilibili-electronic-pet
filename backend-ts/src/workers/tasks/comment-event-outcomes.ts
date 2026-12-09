/**
 * Observability, companion feed signal, and terminal outcome persistence helpers
 * extracted from comment-event-processor.ts (ISS-008).
 */

import { upsertCompanionFeedItem } from '../../app/memory/companion-feed.js';
import type { WorkerServices } from '../../services/interfaces.js';
import { createLogger } from '../../lib/logger.js';

const log = createLogger('comment-event-processor');

export interface JobObservabilityHelpers {
  finishObservability: (status: string, options?: { jobId?: number; metadata?: Record<string, unknown> }) => void;
  recordCompanionSignal: (itemKey: string, content: string, metadata: Record<string, unknown>) => Promise<void>;
}

export function createJobObservabilityHelpers(params: {
  startedAt: number;
  traceId: string;
  commentId: string;
  services: WorkerServices;
}): JobObservabilityHelpers {
  const { startedAt, traceId, commentId, services } = params;

  const finishObservability = (
    status: string,
    options?: { jobId?: number; metadata?: Record<string, unknown> },
  ) => {
    const durationMs = Math.max(0, Date.now() - startedAt);
    services.recordObservabilityEvent({
      event_type: 'job_finished',
      trace_id: traceId,
      comment_id: commentId,
      job_id: options?.jobId,
      status,
      duration_ms: durationMs,
      metadata: options?.metadata,
    });
  };

  const recordCompanionSignal = async (
    itemKey: string,
    content: string,
    metadata: Record<string, unknown>,
  ): Promise<void> => {
    try {
      await upsertCompanionFeedItem({
        itemKey,
        content,
        source: 'worker',
        metadata: {
          trace_id: traceId,
          comment_id: commentId,
          ...metadata,
        },
      });
    } catch (error) {
      void services
        .recordObservabilityEvent({
          event_type: 'worker_companion_signal_failed',
          trace_id: traceId,
          comment_id: commentId,
          metadata: {
            error: error instanceof Error ? error.message : String(error),
          },
        })
        .catch((err) => log.warn('[recordObservabilityEvent] failed', err));
      log.warn('worker_companion_signal_failed', {
        trace_id: traceId,
        comment_id: commentId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  };

  return { finishObservability, recordCompanionSignal };
}

export async function finalizeCommentJobOutcome(params: {
  services: WorkerServices;
  obs: JobObservabilityHelpers;
  traceId: string;
  platform: string;
  comment: { comment_id: string; canonical_comment_id: string };
  status: string;
  styleMode: string;
  lengthMode: string;
  replyText: string | null;
  riskFlags: Record<string, unknown>;
  attempts: number;
  publishedAt: Date | null;
  logExtra?: Record<string, unknown>;
  obsMetadata?: Record<string, unknown>;
  signalKey: string;
  signalContent: string;
  signalExtra?: Record<string, unknown>;
}): Promise<number> {
  const {
    services,
    obs,
    traceId,
    platform,
    comment,
    status,
    styleMode,
    lengthMode,
    replyText,
    riskFlags,
    attempts,
    publishedAt,
    logExtra,
    obsMetadata,
    signalKey,
    signalContent,
    signalExtra,
  } = params;

  const jobId = await services.createReplyJob({
    comment_id: comment.comment_id,
    canonical_comment_id: comment.canonical_comment_id,
    status: status as 'queued' | 'skipped' | 'dedupe_skipped' | 'blocked' | 'manual_queue' | 'published',
    style_mode: styleMode,
    length_mode: lengthMode,
    reply_text: replyText,
    risk_flags: riskFlags,
    attempts,
    published_at: publishedAt,
  });

  log.info('worker_job_finished', {
    trace_id: traceId,
    comment_id: comment.comment_id,
    job_id: jobId,
    status,
    style_mode: styleMode,
    length_mode: lengthMode,
    ...logExtra,
  });

  obs.finishObservability(status, {
    jobId,
    metadata: {
      style_mode: styleMode,
      length_mode: lengthMode,
      ...obsMetadata,
    },
  });

  await obs.recordCompanionSignal(signalKey, signalContent, {
    job_id: jobId,
    status,
    platform,
    ...signalExtra,
  });

  return jobId;
}
