import type { PrismaClient } from '@prisma/client';

import type { CollectorSource } from '../services/collector.js';
import {
  normalizeCommentEventToInteractionEvent,
  normalizeInteractionEventToCommentEvent,
} from '../services/collector.js';
import { getActivePersonaName } from '../services/bilibili-runtime-config.js';
import {
  buildCommentEventQueuePayload,
  closeCommentEventQueue,
  dispatchPersistedCommentToQueue,
  enqueueCommentEventJob,
  getPendingCommentQueueBacklog,
  isPassiveResponseEligible,
  isPassiveResponseGateEnabled,
  resolveCommentQueueBacklog,
  upsertCommentQueueBacklog,
  type CommentQueueJobResult,
  type CommentQueueRecovery,
} from '../services/comment-ingest-pipeline.js';
import { recordObservabilityEvent } from '../services/observability.js';
import type { CommentEvent, InteractionEvent } from './contracts.js';

export { closeCommentEventQueue, isPassiveResponseEligible };
export type { CommentQueueJobResult };

export type CommentIngestResult = {
  ok: boolean;
  comment_id: string;
  trace_id: string;
  queued?: boolean;
  message?: string;
  recovery?: CommentQueueRecovery;
};

type AuditLogInput = {
  action: string;
  targetId: number | null;
  ok: boolean;
  traceId: string;
  commentId?: string;
  status?: string;
  payload?: Record<string, unknown>;
};

type CommentIngestDeps = {
  getPrisma: () => PrismaClient;
  createTraceId: (preferred?: string) => string;
  parseJsonRecord: (value: unknown) => Record<string, unknown>;
  writeAuditLog: (prisma: PrismaClient, input: AuditLogInput) => Promise<void>;
};

async function ingestInteractionEvent(
  deps: CommentIngestDeps,
  input: { event: InteractionEvent; source: string },
): Promise<CommentIngestResult> {
  const commentEvent = normalizeInteractionEventToCommentEvent(input.event);
  const traceId = deps.createTraceId(input.event.traceId);
  const platform = input.event.platform || 'unknown';
  const canonicalCommentId = input.event.reference.canonicalId;
  const queuePayload = buildCommentEventQueuePayload({
    event: input.event,
    source: input.source,
    traceId,
  });

  // TASK-002: read the active persona name (BilibiliCredential.name) and attach it to the
  // queue payload so the C-layer @self detection gate (TASK-003) can match incoming
  // mentions against the bot's own persona. Read here (before the duplicate/queue split)
  // so both the enqueue path AND the duplicate_ignored path carry the persona name — the
  // non-enqueued path stays auditable via the structured payload. getActivePersonaName is
  // fail-safe (null on error), so a persona lookup failure never breaks ingest.
  const personaId = await getActivePersonaName();
  if (personaId) {
    queuePayload.persona_id = personaId;
  }

  const prisma = deps.getPrisma();
  try {
    await prisma.comment.create({
      data: {
        platform,
        canonical_comment_id: canonicalCommentId,
        comment_id: commentEvent.comment_id,
        video_id: commentEvent.video_id || '',
        user_id: commentEvent.user_id || '',
        content: commentEvent.content || '',
        parent_id: commentEvent.parent_id || null,
      },
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes('UNIQUE') || msg.includes('unique') || msg.includes('duplicate')) {
      const pendingBacklog = await getPendingCommentQueueBacklog(prisma, canonicalCommentId);
      if (!pendingBacklog) {
        return { ok: true, message: 'duplicate_ignored', comment_id: commentEvent.comment_id, trace_id: traceId };
      }

      const backlogPayload = deps.parseJsonRecord(pendingBacklog.payload_json);
      const recoveredPayload = {
        ...backlogPayload,
        ...queuePayload,
        platform,
        source: input.source,
        trace_id: traceId,
      };

      // W1-01: Duplicate/replayed comments MUST still pass the passive compliance gate
      // so backlog replay cannot circumvent COMPLIANCE_MODE='passive' or PASSIVE_RESPONSE_GATE_ENABLED.
      if (isPassiveResponseGateEnabled()) {
        const replayContent =
          commentEvent.content ||
          (typeof backlogPayload.content === 'string' ? backlogPayload.content : '');
        const replayPersonaId =
          personaId ?? (typeof backlogPayload.persona_id === 'string' ? backlogPayload.persona_id : null);
        const { eligible, reason } = isPassiveResponseEligible(replayContent, replayPersonaId);
        void recordObservabilityEvent({
          event_type: 'passive_response_gate',
          trace_id: traceId,
          comment_id: commentEvent.comment_id,
          status: eligible ? 'passed' : 'gated_out',
          metadata: { reason, source: input.source, replay: true },
        }).catch(() => undefined);
        if (!eligible) {
          await deps.writeAuditLog(prisma, {
            action: 'comment_ingest_recovery',
            targetId: null,
            ok: true,
            traceId,
            commentId: commentEvent.comment_id,
            status: 'gated_out',
            payload: {
              backlog_id: pendingBacklog.id,
              gate_reason: reason,
              platform,
            },
          });
          return {
            ok: true,
            queued: false,
            message: 'not_passive_eligible',
            comment_id: commentEvent.comment_id,
            trace_id: traceId,
          };
        }
      }

      const queueResult = await enqueueCommentEventJob(recoveredPayload);

      if (!queueResult.queued) {
        const recovery = await upsertCommentQueueBacklog(prisma, {
          canonicalCommentId,
          commentId: commentEvent.comment_id,
          platform,
          source: input.source,
          payload: recoveredPayload,
          error: queueResult.error,
        });
        await deps.writeAuditLog(prisma, {
          action: 'comment_ingest_recovery',
          targetId: null,
          ok: false,
          traceId,
          commentId: commentEvent.comment_id,
          status: 'pending_requeue',
          payload: {
            backlog_id: recovery.backlog_id,
            queue_error: queueResult.error ?? 'queue_unavailable',
            platform,
          },
        });
        return {
          ok: false,
          queued: false,
          message: 'queue_unavailable',
          comment_id: commentEvent.comment_id,
          trace_id: traceId,
          recovery,
        };
      }

      const recovery = await resolveCommentQueueBacklog(prisma, {
        canonicalCommentId,
        payload: recoveredPayload,
        source: input.source,
      });
      await deps.writeAuditLog(prisma, {
        action: 'comment_ingest_recovery',
        targetId: null,
        ok: true,
        traceId,
        commentId: commentEvent.comment_id,
        status: 'requeued',
        payload: {
          backlog_id: recovery?.backlog_id ?? pendingBacklog.id,
          platform,
        },
      });
      return {
        ok: true,
        queued: true,
        message: 'requeued_from_backlog',
        comment_id: commentEvent.comment_id,
        trace_id: traceId,
        ...(recovery ? { recovery } : {}),
      };
    }
    throw err;
  }

  const dispatch = await dispatchPersistedCommentToQueue(prisma, {
    platform,
    canonicalCommentId,
    commentId: commentEvent.comment_id,
    content: commentEvent.content ?? '',
    source: input.source,
    traceId,
    personaId,
    queuePayload,
  });

  if (dispatch.status === 'gated_out') {
    return {
      ok: true,
      queued: false,
      message: 'not_passive_eligible',
      comment_id: commentEvent.comment_id,
      trace_id: traceId,
    };
  }

  if (dispatch.status === 'queue_unavailable') {
    await deps.writeAuditLog(prisma, {
      action: 'comment_ingest',
      targetId: null,
      ok: false,
      traceId,
      commentId: commentEvent.comment_id,
      status: 'pending_requeue',
      payload: {
        backlog_id: dispatch.recovery?.backlog_id ?? null,
        queue_error: dispatch.error ?? 'queue_unavailable',
        platform,
      },
    });
    return {
      ok: false,
      queued: false,
      message: 'queue_unavailable',
      comment_id: commentEvent.comment_id,
      trace_id: traceId,
      ...(dispatch.recovery ? { recovery: dispatch.recovery } : {}),
    };
  }

  return {
    ok: true,
    queued: true,
    message: 'queued',
    comment_id: commentEvent.comment_id,
    trace_id: traceId,
    ...(dispatch.recovery ? { recovery: dispatch.recovery } : {}),
  };
}

export function createCommentIngestHelpers(deps: CommentIngestDeps) {
  return {
    enqueueCommentEventJob,
    ingestInteractionEvent: (input: { event: InteractionEvent; source: string }) => ingestInteractionEvent(deps, input),
    ingestCommentEvent: (input: { event: CommentEvent; source: string }) =>
      ingestInteractionEvent(deps, {
        event: normalizeCommentEventToInteractionEvent({
          ...input.event,
          source: input.source as CollectorSource,
        }),
        source: input.source,
      }),
  };
}
