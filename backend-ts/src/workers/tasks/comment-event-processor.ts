/**
 * Comment event job processor — the worker's processJob body.
 * Context enrichment and outcome persistence extracted to sibling modules (ISS-008).
 *
 * Migrated from Python: app/workers/jobs.py::process_comment_event_task
 */

import { Job } from 'bullmq';
import { parseEnvBoolean } from '../../lib/env-parse.js';
import { NonRetryableWorkerError, RetryableWorkerError } from '../errors.js';
import {
  checkPersonaRateLimit,
  peekPersonaRateLimit,
  resolvePersonaIdForRateLimit,
} from '../../services/persona-token-bucket.js';
import { resolveEffectivePublisherMode } from '../../services/publisher-mode.js';
import {
  getRoleProfileOverride,
  getStyleProfileOverride,
  refreshRuntimeProfilesIfStale,
} from '../../services/runtime-profiles.js';
import type { WorkerServices } from '../../services/interfaces.js';
import {
  buildInteractionEventFromPayload,
  buildPublishIntent,
  type CommentEventPayload,
} from './comment-event-task-helpers.js';
import { buildGenerationFlags, enrichCommentContext } from './comment-event-enrichment.js';
import { createJobObservabilityHelpers, finalizeCommentJobOutcome } from './comment-event-outcomes.js';
import { createLogger } from '../../lib/logger.js';

const log = createLogger('comment-event-processor');

function isLivePublishMode(): boolean {
  const rawMode = (process.env.PUBLISHER_MODE || '').trim().toLowerCase();
  if (rawMode === 'dry_run') {
    return false;
  }
  if (rawMode === 'gateway' || rawMode === 'native_bilibili') {
    return true;
  }
  const effectiveMode = resolveEffectivePublisherMode();
  return effectiveMode === 'real_publish' || effectiveMode === 'webhook';
}

export async function processCommentEventJob(job: Job<CommentEventPayload>, services: WorkerServices) {
  const startedAt = Date.now();
  const traceId = services.ensureTraceId(job.data.trace_id);
  const obs = createJobObservabilityHelpers({
    startedAt,
    traceId,
    commentId: job.data.comment_id,
    services,
  });

  if (services.killSwitch || parseEnvBoolean(process.env.KILL_SWITCH, false)) {
    log.warn('worker_kill_switch_enabled', {
      trace_id: traceId,
      comment_id: job.data.comment_id,
      status: 'kill_switch_enabled',
    });
    obs.finishObservability('kill_switch_enabled');
    throw new NonRetryableWorkerError('kill_switch_enabled');
  }

  if (!job.data.comment_id) {
    throw new NonRetryableWorkerError('comment_id_missing');
  }

  const interaction = buildInteractionEventFromPayload(job.data);
  const platform = interaction.platform;
  const canonicalCommentId = interaction.reference.canonicalId;

  const comment = await services.getCommentByCanonicalId(canonicalCommentId);
  if (!comment) {
    log.warn('worker_comment_not_found', {
      trace_id: traceId,
      comment_id: job.data.comment_id,
      status: 'comment_not_found',
    });
    obs.finishObservability('comment_not_found');
    return { ok: false, reason: 'comment_not_found', trace_id: traceId };
  }

  log.info('worker_process_started', {
    trace_id: traceId,
    comment_id: comment.comment_id,
    status: 'processing',
  });

  services.recordObservabilityEvent({
    event_type: 'job_started',
    trace_id: traceId,
    comment_id: comment.comment_id,
    status: 'processing',
    metadata: { force_long: job.data.force_long || false },
  });

  await refreshRuntimeProfilesIfStale();
  const sharedStyleOverride = getStyleProfileOverride();
  const effectiveStyleProfile =
    job.data.style_profile ||
    (sharedStyleOverride && sharedStyleOverride !== 'auto' ? sharedStyleOverride : undefined);
  const sharedRoleOverride = getRoleProfileOverride();
  const effectiveRoleProfile =
    job.data.role_profile && job.data.role_profile !== 'auto'
      ? job.data.role_profile
      : sharedRoleOverride && sharedRoleOverride !== 'auto'
        ? sharedRoleOverride
        : services.roleProfileDefault;

  const [should, styleMode, lengthMode] = await services.shouldReplyForInteraction({
    interaction: {
      ...interaction,
      actor:
        comment.user_id && !interaction.actor?.platformUserId
          ? { platformUserId: comment.user_id }
          : interaction.actor,
      content: {
        text: comment.content || interaction.content.text,
      },
      legacyComment: {
        commentId: comment.comment_id,
        videoId: comment.video_id || undefined,
        parentId: comment.parent_id || undefined,
      },
    },
    forceLong: job.data.force_long,
    styleProfile: effectiveStyleProfile,
    roleProfile: job.data.role_profile,
    roleCardKey: job.data.role_card_key,
  });

  if (!should) {
    await finalizeCommentJobOutcome({
      services,
      obs,
      traceId,
      platform,
      comment,
      status: 'skipped',
      styleMode,
      lengthMode,
      replyText: null,
      riskFlags: {},
      attempts: 0,
      publishedAt: null,
      signalKey: 'signal:job-skipped',
      signalContent: `Skipped reply generation for comment ${comment.comment_id} because shouldReply returned false.`,
    });
    return { ok: true, status: 'skipped', trace_id: traceId };
  }

  let preResolvedRateLimitPersonaId: string | null | undefined;
  if (isLivePublishMode()) {
    preResolvedRateLimitPersonaId = await resolvePersonaIdForRateLimit(job.data.persona_id);
    const preRateLimit = peekPersonaRateLimit(preResolvedRateLimitPersonaId);
    if (!preRateLimit.allowed) {
      log.warn('worker_persona_rate_limited', {
        trace_id: traceId,
        comment_id: comment.comment_id,
        persona_id: preResolvedRateLimitPersonaId,
        reason: preRateLimit.reason,
        stage: 'pre_generation',
        status: 'rate_limited_retryable',
      });

      obs.finishObservability('rate_limited_retryable', {
        metadata: {
          persona_id: preResolvedRateLimitPersonaId,
          reason: preRateLimit.reason,
          stage: 'pre_generation',
        },
      });

      throw new RetryableWorkerError('rate_limited_retryable');
    }
  }

  const enrichment = await enrichCommentContext({
    contentQuery: comment.content || '',
    commentId: job.data.comment_id,
    traceId,
    memorySpaceId: job.data.memory_space_id,
    roleCardKey: job.data.role_card_key,
    services,
  });

  const generation = await services.generateReplyWithMeta({
    content: comment.content || '',
    style_mode: styleMode,
    length_mode: lengthMode,
    knowledge_context: enrichment.knowledgeContext,
    search_context: enrichment.searchContext,
    memory_context: enrichment.memoryContext,
    role_profile: effectiveRoleProfile,
    role_card: enrichment.explicitRoleCard,
    active_role_card: enrichment.activeRoleCard,
  });

  const replyText = generation.reply_text;
  const generationFlags = buildGenerationFlags(enrichment, generation);

  if (generation.provider === 'skip' || !replyText?.trim()) {
    const skipReason = generation.provider === 'skip' ? 'generator_skip' : 'empty_reply';
    await finalizeCommentJobOutcome({
      services,
      obs,
      traceId,
      platform,
      comment,
      status: 'skipped',
      styleMode,
      lengthMode,
      replyText: null,
      riskFlags: { ...generationFlags, reason: skipReason },
      attempts: 0,
      publishedAt: null,
      obsMetadata: { reason: skipReason },
      signalKey: 'signal:job-skipped',
      signalContent: `Skipped reply publishing for comment ${comment.comment_id} because generation returned ${skipReason}.`,
      signalExtra: { reason: skipReason },
    });
    return { ok: true, status: 'skipped', trace_id: traceId };
  }

  if (comment.user_id && (await services.isRecentDuplicate(comment.user_id, replyText))) {
    await finalizeCommentJobOutcome({
      services,
      obs,
      traceId,
      platform,
      comment,
      status: 'dedupe_skipped',
      styleMode,
      lengthMode,
      replyText,
      riskFlags: { ...generationFlags, reason: 'recent_phrase_duplicate' },
      attempts: 1,
      publishedAt: null,
      obsMetadata: { reason: 'recent_phrase_duplicate' },
      signalKey: 'signal:dedupe-latest',
      signalContent: `Deduped reply for comment ${comment.comment_id}; recent phrase matched an existing user reply.`,
    });
    return { ok: true, status: 'dedupe_skipped', trace_id: traceId };
  }

  const [safe, riskFlags] = await services.safetyCheck(replyText);
  const safetyAction = services.decideSafetyAction(safe, riskFlags);

  if (safetyAction === 'blocked' || safetyAction === 'manual_queue') {
    const decision = (riskFlags as Record<string, unknown>).decision;
    await finalizeCommentJobOutcome({
      services,
      obs,
      traceId,
      platform,
      comment,
      status: safetyAction,
      styleMode,
      lengthMode,
      replyText,
      riskFlags: { ...generationFlags, ...riskFlags },
      attempts: 1,
      publishedAt: null,
      obsMetadata: { decision },
      signalKey: `signal:${safetyAction}-latest`,
      signalContent: `Moved comment ${comment.comment_id} into ${safetyAction} after safety review.`,
      signalExtra: { decision },
    });

    if (safetyAction === 'blocked') {
      return {
        ok: false,
        status: 'hard_reject',
        risk_flags: riskFlags,
        trace_id: traceId,
      };
    }

    return {
      ok: true,
      status: safetyAction,
      risk_flags: riskFlags,
      trace_id: traceId,
    };
  }

  const rateLimitPersonaId =
    preResolvedRateLimitPersonaId !== undefined
      ? preResolvedRateLimitPersonaId
      : await resolvePersonaIdForRateLimit(job.data.persona_id);
  const rateLimitDecision = checkPersonaRateLimit(rateLimitPersonaId);
  if (!rateLimitDecision.allowed) {
    log.warn('worker_persona_rate_limited', {
      trace_id: traceId,
      comment_id: comment.comment_id,
      persona_id: rateLimitPersonaId,
      reason: rateLimitDecision.reason,
      status: 'rate_limited_retryable',
    });

    obs.finishObservability('rate_limited_retryable', {
      metadata: {
        persona_id: rateLimitPersonaId,
        reason: rateLimitDecision.reason,
      },
    });

    throw new RetryableWorkerError('rate_limited_retryable');
  }

  const [published, publishReason, publishedAt, publishResult] = await services.publishIntentWithResult(
    buildPublishIntent({
      interaction,
      replyText,
      traceId,
    }),
  );

  const publishMetadata: Record<string, unknown> = { reason: publishReason };
  let newRpidValue: string | number | null = null;
  if (publishResult && typeof publishResult === 'object') {
    const newRpidCandidate = (publishResult as Record<string, unknown>).new_rpid;
    if (publishReason !== 'idempotent_replay') {
      newRpidValue = newRpidCandidate as string | number | null;
    }
  }
  if (newRpidValue !== null && newRpidValue !== undefined) {
    publishMetadata.new_rpid = newRpidValue;
  }

  services.recordObservabilityEvent({
    event_type: 'publish_result',
    trace_id: traceId,
    comment_id: comment.comment_id,
    status: published ? 'published' : 'failed',
    metadata: publishMetadata,
  });

  const status = published ? 'published' : 'manual_queue';
  const effectivePublishedAt = published ? publishedAt : null;
  const jobRiskFlags: Record<string, unknown> = {
    ...generationFlags,
    publish_reason: publishReason,
    gateway_reason: publishReason,
    gateway_duplicate: publishReason === 'idempotent_replay',
  };
  if (newRpidValue !== null && newRpidValue !== undefined) {
    jobRiskFlags.new_rpid = newRpidValue;
  }

  await finalizeCommentJobOutcome({
    services,
    obs,
    traceId,
    platform,
    comment,
    status,
    styleMode,
    lengthMode,
    replyText,
    riskFlags: jobRiskFlags,
    attempts: 1,
    publishedAt: effectivePublishedAt,
    logExtra: { publish_reason: publishReason },
    obsMetadata: { publish_reason: publishReason },
    signalKey: published ? 'signal:publish-latest' : 'signal:manual-queue-latest',
    signalContent: published
      ? `Published reply for comment ${comment.comment_id} with reason ${publishReason}.`
      : `Publish attempt for comment ${comment.comment_id} fell back to manual_queue with reason ${publishReason}.`,
    signalExtra: { publish_reason: publishReason },
  });

  if (published && comment.user_id) {
    await services.rememberReplyPhrase(comment.user_id, replyText);
  }

  return {
    ok: true,
    status,
    published_at: effectivePublishedAt?.toISOString() || null,
    trace_id: traceId,
  };
}
