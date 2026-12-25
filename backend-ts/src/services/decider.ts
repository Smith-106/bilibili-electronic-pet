/**
 * Decision services for reply and safety actions
 * Migrated from Python: app/services/decider.py
 * Pure rule & timing helpers live in ./decider-rules.ts (ISS-008).
 */

import type {
  DecideSafetyActionService,
  InteractionDecisionInput,
  LegacyShouldReplyInput,
  ShouldReplyForInteractionService,
  ShouldReplyService,
} from './interfaces.js';
import { prisma as getPrisma } from './db-queries.js';
import { createLogger } from '../lib/logger.js';
import { recordObservabilityEvent, ensureTraceId } from './observability.js';
import {
  TRIGGER_KEYWORDS,
  analyzeContent,
  calculateEffectivePoissonLambda,
  calculateReplyProbability,
  getCurrentReplyState,
  isInQuietHours,
  isTimingEngineEnabled,
  loadReplyRules,
  samplePoisson,
  shouldReplyPoisson,
  type ReplyRules,
  type ReplyState,
} from './decider-rules.js';

export { TRIGGER_KEYWORDS };

const log = createLogger('decider');

async function checkUserCooldown(
  userId: string,
  rules: ReplyRules,
): Promise<{ inCooldown: boolean; remainingMinutes: number }> {
  try {
    const prisma = getPrisma();
    const userState = await prisma.userState.findUnique({
      where: { user_id: userId },
    });

    if (!userState || !userState.cooldown_enabled) {
      return { inCooldown: false, remainingMinutes: 0 };
    }

    const updatedAt = new Date(userState.updated_at);
    const cooldownMinutes = rules.userCooldownMinutes[userId] || rules.defaultCooldownMinutes;
    const cooldownEnd = new Date(updatedAt.getTime() + cooldownMinutes * 60 * 1000);
    const now = new Date();

    if (now < cooldownEnd) {
      const remainingMs = cooldownEnd.getTime() - now.getTime();
      const remainingMinutes = Math.ceil(remainingMs / (60 * 1000));
      return { inCooldown: true, remainingMinutes };
    }

    return { inCooldown: false, remainingMinutes: 0 };
  } catch (error) {
    log.error('[shouldReply] Error checking user cooldown', error);
    void recordObservabilityEvent({
      event_type: 'cooldown_check_failed',
      trace_id: ensureTraceId(),
      status: 'failed',
      metadata: { user_id: userId, error: error instanceof Error ? error.message : String(error) },
    }).catch((err: unknown) => {
      log.warn('cooldown_check_failed_event_record_failed', {
        user_id: userId,
        error: err instanceof Error ? err.message : String(err),
      });
    });
    return { inCooldown: false, remainingMinutes: 0 };
  }
}

export const shouldReply: ShouldReplyService = async (event) => {
  return shouldReplyForInteraction({
    interaction: legacyShouldReplyInputToInteraction(event),
    forceLong: event.force_long,
    styleProfile: event.style_profile,
    roleProfile: event.role_profile,
    roleCardKey: event.role_card_key,
  });
};

function legacyShouldReplyInputToInteraction(event: LegacyShouldReplyInput): InteractionDecisionInput['interaction'] {
  const platform = (event.platform ?? '').trim().toLowerCase() || 'unknown';

  return {
    platform,
    ingressSource: 'legacy-should-reply',
    traceId: event.trace_id,
    actor: event.user_id ? { platformUserId: event.user_id } : undefined,
    reference: {
      subjectKind: 'comment',
      externalId: event.comment_id,
      canonicalId: `${platform}:${event.comment_id}`,
      containerId: event.video_id,
      parentExternalId: event.parent_id,
    },
    content: {
      text: event.content,
    },
    legacyComment: {
      commentId: event.comment_id,
      videoId: event.video_id,
      parentId: event.parent_id,
    },
  };
}

export const shouldReplyForInteraction: ShouldReplyForInteractionService = async (input) => {
  const rules = loadReplyRules();
  const event = input.interaction;
  const styleProfile = input.styleProfile || 'doro';
  const actorUserId = event.actor?.platformUserId;
  const content = event.content.text || '';

  if (input.forceLong) {
    return [true, styleProfile, 'long'];
  }

  if (!rules.globalCooldownEnabled) {
    return [true, styleProfile, 'medium'];
  }

  if (actorUserId) {
    const cooldown = await checkUserCooldown(actorUserId, rules);
    if (cooldown.inCooldown) {
      log.info(`[shouldReply] User in cooldown for ${cooldown.remainingMinutes} more minutes`, {
        remaining_minutes: cooldown.remainingMinutes,
      });
      return [false, styleProfile, 'medium'];
    }
  }

  const contentAnalysis = analyzeContent(content, rules);
  if (!contentAnalysis.valid) {
    log.info(
      `[shouldReply] Content length ${contentAnalysis.length} outside bounds [${rules.minContentLength}, ${rules.maxContentLength}]`,
      { length: contentAnalysis.length },
    );
    return [false, styleProfile, 'medium'];
  }

  const isQuietHoursFlag = isInQuietHours(rules);
  const probability = calculateReplyProbability(contentAnalysis, isQuietHoursFlag, rules);

  let replyState: ReplyState | null = null;
  let poissonLambda: number | null = null;
  let shouldReplyFlag: boolean;
  if (isTimingEngineEnabled()) {
    replyState = getCurrentReplyState(rules);
    poissonLambda = calculateEffectivePoissonLambda(replyState, probability, rules);
    shouldReplyFlag = shouldReplyPoisson(poissonLambda);
  } else {
    shouldReplyFlag = Math.random() < probability;
  }

  const styleMode = styleProfile;
  const lengthMode = content.length > 100 ? 'long' : 'medium';

  const stateLog = replyState ? `, state: ${replyState}, λ: ${poissonLambda}` : '';
  log.info(
    `[shouldReply] Decision: ${shouldReplyFlag} (probability: ${(probability * 100).toFixed(1)}%, ` +
      `quiet hours: ${isQuietHoursFlag}, trigger keywords: ${contentAnalysis.hasTriggerKeywords}, ` +
      `block keywords: ${contentAnalysis.hasBlockKeywords}${stateLog})`,
    { should_reply: shouldReplyFlag, probability, quiet_hours: isQuietHoursFlag },
  );

  return [shouldReplyFlag, styleMode, lengthMode];
};

export const decideSafetyAction: DecideSafetyActionService = (safe, riskFlags) => {
  if (safe) {
    return 'ok';
  }

  const decision = (riskFlags as Record<string, unknown>).decision as string | undefined;

  if (decision === 'blocked') {
    return 'blocked';
  }

  if (decision === 'manual_review') {
    return 'manual_queue';
  }

  return 'manual_queue';
};

// MAINT-002 note: __deciderTesting is also consumed by scripts/replay-timing-engine.ts.
export const __deciderTesting = {
  loadReplyRules,
  samplePoisson,
  shouldReplyPoisson,
  calculateEffectivePoissonLambda,
  getCurrentReplyState,
  isTimingEngineEnabled,
};
