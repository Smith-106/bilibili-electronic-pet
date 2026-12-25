/**
 * Pure decision rules, Poisson timing engine, quiet-hours calculation, and
 * content scoring helpers extracted from decider.ts (ISS-008).
 */

import { parseEnvFloat, parseEnvInt } from '../lib/env-parse.js';

export interface ReplyRules {
  globalCooldownEnabled: boolean;
  defaultCooldownMinutes: number;
  baseReplyProbability: number;
  keywordBoostProbability: number;
  lengthPenaltyThreshold: number;
  lengthPenaltyFactor: number;
  quietHoursStart: number;
  quietHoursEnd: number;
  quietHoursProbabilityFactor: number;
  minContentLength: number;
  maxContentLength: number;
  triggerKeywords: string[];
  blockKeywords: string[];
  userCooldownMinutes: Record<string, number>;
  poissonStates: {
    active: { lambda: number };
    drowsy: { lambda: number };
    quiet: { lambda: number };
  };
  stateDriftIntervalMinutes: number;
  stateTransitionJitter: number;
}

export type ReplyState = 'active' | 'drowsy' | 'quiet';

export const DEFAULT_RULES: ReplyRules = {
  globalCooldownEnabled: true,
  defaultCooldownMinutes: 5,

  baseReplyProbability: 0.7,
  keywordBoostProbability: 0.2,
  lengthPenaltyThreshold: 200,
  lengthPenaltyFactor: 0.1,

  quietHoursStart: 23,
  quietHoursEnd: 7,
  quietHoursProbabilityFactor: 0.3,

  minContentLength: 1,
  maxContentLength: 1000,
  triggerKeywords: [
    '你好',
    '在吗',
    '问题',
    '求助',
    '请问',
    '怎么',
    '为什么',
    'help',
    '请问',
    '谢谢',
    '感谢',
    '大佬',
    '大神',
  ],
  blockKeywords: ['广告', '推广', '加群', '加微', '加QQ', '私聊'],

  userCooldownMinutes: {},

  poissonStates: {
    active: { lambda: 1.204 },
    drowsy: { lambda: 0.6 },
    quiet: { lambda: 0.2 },
  },
  stateDriftIntervalMinutes: 30,
  stateTransitionJitter: 0.1,
};

/**
 * Trigger keywords reused by the C-layer passive-response gate (TASK-003).
 */
export const TRIGGER_KEYWORDS: readonly string[] = DEFAULT_RULES.triggerKeywords;

export function loadReplyRules(): ReplyRules {
  const rules: ReplyRules = {
    ...DEFAULT_RULES,
    userCooldownMinutes: { ...DEFAULT_RULES.userCooldownMinutes },
    poissonStates: {
      active: { ...DEFAULT_RULES.poissonStates.active },
      drowsy: { ...DEFAULT_RULES.poissonStates.drowsy },
      quiet: { ...DEFAULT_RULES.poissonStates.quiet },
    },
  };

  rules.baseReplyProbability = parseEnvFloat(process.env.REPLY_BASE_PROBABILITY, rules.baseReplyProbability, 0, 1);

  const rampFactor = parseEnvFloat(process.env.RAMPUP_FIRST_DAY_FACTOR, 0.1, 0, 1, { exclusiveMin: true });
  rules.baseReplyProbability = rules.baseReplyProbability * rampFactor;

  const p = rules.baseReplyProbability;
  if (p <= 0) {
    rules.poissonStates.active.lambda = 0;
    rules.poissonStates.drowsy.lambda = 0;
    rules.poissonStates.quiet.lambda = 0;
  } else if (p < 1) {
    rules.poissonStates.active.lambda = -Math.log(1 - p);
    rules.poissonStates.drowsy.lambda = -Math.log(1 - p * 0.5);
    rules.poissonStates.quiet.lambda = -Math.log(1 - p * 0.15);
  } else {
    const capped = 0.9999;
    rules.poissonStates.active.lambda = -Math.log(1 - capped);
    rules.poissonStates.drowsy.lambda = -Math.log(1 - capped * 0.5);
    rules.poissonStates.quiet.lambda = -Math.log(1 - capped * 0.15);
  }

  if (process.env.REPLY_GLOBAL_COOLDOWN_ENABLED) {
    rules.globalCooldownEnabled = process.env.REPLY_GLOBAL_COOLDOWN_ENABLED !== 'false';
  }
  rules.defaultCooldownMinutes = parseEnvInt(process.env.REPLY_COOLDOWN_MINUTES, rules.defaultCooldownMinutes, 0, 10080);
  rules.quietHoursStart = parseEnvInt(process.env.REPLY_QUIET_HOURS_START, rules.quietHoursStart, 0, 23);
  rules.quietHoursEnd = parseEnvInt(process.env.REPLY_QUIET_HOURS_END, rules.quietHoursEnd, 0, 23);

  return rules;
}

export function isInQuietHours(rules: ReplyRules): boolean {
  return isInQuietHoursAt(rules, new Date());
}

export function isInQuietHoursAt(rules: ReplyRules, date: Date): boolean {
  const utc8Hours = (date.getUTCHours() + 8) % 24;
  if (rules.quietHoursStart > rules.quietHoursEnd) {
    return utc8Hours >= rules.quietHoursStart || utc8Hours < rules.quietHoursEnd;
  }
  return utc8Hours >= rules.quietHoursStart && utc8Hours < rules.quietHoursEnd;
}

export function samplePoisson(lambda: number): number {
  if (!Number.isFinite(lambda) || lambda <= 0) {
    return 0;
  }
  const L = Math.exp(-lambda);
  let k = 0;
  let p = 1;
  do {
    k++;
    p *= Math.random();
  } while (p > L);
  return k - 1;
}

export function shouldReplyPoisson(lambda: number): boolean {
  return samplePoisson(lambda) >= 1;
}

const POISSON_STATE_SCALE: Record<ReplyState, number> = {
  active: 1,
  drowsy: 0.5,
  quiet: 0.15,
};

/**
 * 将内容概率（含 trigger keyword boost、block keyword penalty、长度惩罚）
 * 映射到当前节奏状态的等效泊松 λ，确保启用 TimingEngine 时内容规则不被丢弃。
 * 中性评论（contentProbability === baseReplyProbability）恒等还原为对应状态基准 λ。
 */
export function calculateEffectivePoissonLambda(
  replyState: ReplyState,
  contentProbability: number,
  rules: ReplyRules,
): number {
  const baseP = rules.baseReplyProbability;
  const baseStateLambda = Math.max(0, rules.poissonStates[replyState].lambda);
  const stateScale =
    baseP > 0
      ? Math.min(1, Math.max(0, (1 - Math.exp(-baseStateLambda)) / baseP))
      : POISSON_STATE_SCALE[replyState];

  const effectiveProbability = Math.max(0, Math.min(0.9999, contentProbability * stateScale));
  if (effectiveProbability <= 0) {
    return 0;
  }
  return -Math.log(1 - effectiveProbability);
}

export function getCurrentReplyState(rules: ReplyRules, date: Date = new Date()): ReplyState {
  if (isInQuietHoursAt(rules, date)) {
    return 'quiet';
  }

  const slotMs = rules.stateDriftIntervalMinutes * 60 * 1000;
  const slotIndex = Math.floor(date.getTime() / slotMs);
  const clampedJitter = Math.max(0, Math.min(0.5, rules.stateTransitionJitter));
  const jitterSeed = Math.abs(Math.sin(slotIndex * 12.9898) * 43758.5453) % 1;
  // 独立确定性 thresholdSeed（不同哈希盐），消除旧公式 jitterSeed < 0.5 + (jitterSeed - 0.5) * 2j 的代数抵消，
  // 使 stateTransitionJitter 真正围绕 0.5 对称扰动状态转移阈值。
  const thresholdSeed = Math.abs(Math.sin(slotIndex * 78.233 + 37.719) * 24634.6345) % 1;
  const jitterThreshold = 0.5 + (thresholdSeed - 0.5) * clampedJitter * 2;

  return slotIndex % 2 === 0
    ? jitterSeed < jitterThreshold
      ? 'active'
      : 'drowsy'
    : jitterSeed < jitterThreshold
      ? 'drowsy'
      : 'active';
}

export function isTimingEngineEnabled(): boolean {
  return process.env.TIMING_ENGINE_ENABLED !== 'false';
}

export function analyzeContent(
  content: string,
  rules: ReplyRules,
): {
  valid: boolean;
  hasTriggerKeywords: boolean;
  hasBlockKeywords: boolean;
  length: number;
  lengthPenalty: number;
} {
  const length = content.length;
  const normalizedContent = content.toLowerCase();

  const valid = length >= rules.minContentLength && length <= rules.maxContentLength;
  const hasTriggerKeywords = rules.triggerKeywords.some((keyword) => normalizedContent.includes(keyword.toLowerCase()));
  const hasBlockKeywords = rules.blockKeywords.some((keyword) => normalizedContent.includes(keyword.toLowerCase()));

  let lengthPenalty = 0;
  if (length > rules.lengthPenaltyThreshold) {
    const excess = length - rules.lengthPenaltyThreshold;
    lengthPenalty = Math.min((excess * rules.lengthPenaltyFactor) / 100, 0.5);
  }

  return {
    valid,
    hasTriggerKeywords,
    hasBlockKeywords,
    length,
    lengthPenalty,
  };
}

export function calculateReplyProbability(
  contentAnalysis: ReturnType<typeof analyzeContent>,
  isQuietHoursFlag: boolean,
  rules: ReplyRules,
): number {
  let probability = rules.baseReplyProbability;

  if (contentAnalysis.hasTriggerKeywords) {
    probability += rules.keywordBoostProbability;
  }

  probability -= contentAnalysis.lengthPenalty;

  if (isQuietHoursFlag && !isTimingEngineEnabled()) {
    probability *= rules.quietHoursProbabilityFactor;
  }

  if (contentAnalysis.hasBlockKeywords) {
    probability *= 0.05;
  }

  return Math.max(0, Math.min(1, probability));
}
