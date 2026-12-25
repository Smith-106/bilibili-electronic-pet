/**
 * Reply generation service
 * Migrated from Python: app/services/generator.py
 *
 * Enhanced: Full prompt_config + Doro mock replies + LLM integration
 Reads runtime config from prompt-config.ts
 */

import type { GenerateReplyService } from './interfaces.js';
import { generateWithLLM } from './llm-client.js';
import { recordObservabilityEvent, ensureTraceId } from './observability.js';
import { createLogger } from '../lib/logger.js';
import { getPrisma } from '../lib/prisma.js';
import { classifyReplyIntent, shouldSkipByRuleAndIntent } from './intent-agent.js';
import {
  deriveDynamicStateFromPetState,
  parseThreeLayerPersona,
  renderThreeLayerPersonaSegment,
  type DynamicState,
  type ThreeLayerPersona,
} from './three-layer-persona.js';
import {
  getPromptActionPool,
  getPromptBannedWords,
  getPromptLengthDistribution,
  getPromptSkipKeywords,
  type PromptLengthMode,
} from './prompt-config.js';

const log = createLogger('generator');

type PetStateSnapshot = {
  state_metadata?: Record<string, unknown> | string;
  needs?: Array<{ key: string; score: number }> | string;
};

type PetStateLoader = () => Promise<PetStateSnapshot | null>;

const PET_STATE_CACHE_TTL_MS = 5_000;
let cachedLiveDynamicState: { value: DynamicState | undefined; expiresAt: number } | null = null;
let petStateLoaderOverride: PetStateLoader | null = null;

async function defaultLoadPetStateSnapshot(): Promise<PetStateSnapshot | null> {
  const prisma = getPrisma() as unknown as {
    petState?: {
      findUnique?: (args: {
        where: { profile_key: string };
        select: { state_metadata: true; needs_json: true };
      }) => Promise<{ state_metadata?: string; needs_json?: string } | null>;
    };
  };
  if (typeof prisma?.petState?.findUnique !== 'function') {
    return null;
  }
  const row = await prisma.petState.findUnique({
    where: { profile_key: 'default' },
    select: { state_metadata: true, needs_json: true },
  });
  if (!row) {
    return null;
  }
  return {
    state_metadata: row.state_metadata,
    needs: row.needs_json,
  };
}

async function loadLiveDynamicState(): Promise<DynamicState | undefined> {
  const now = Date.now();
  if (!petStateLoaderOverride && cachedLiveDynamicState && now < cachedLiveDynamicState.expiresAt) {
    return cachedLiveDynamicState.value;
  }

  try {
    const snapshot = petStateLoaderOverride
      ? await petStateLoaderOverride()
      : await defaultLoadPetStateSnapshot();
    const derived = snapshot ? deriveDynamicStateFromPetState(snapshot) : {};
    const hasFields =
      derived.mood !== undefined || derived.energy !== undefined || derived.relationship !== undefined;
    const value = hasFields ? derived : undefined;
    if (!petStateLoaderOverride) {
      cachedLiveDynamicState = { value, expiresAt: now + PET_STATE_CACHE_TTL_MS };
    }
    return value;
  } catch (error) {
    log.debug('[generator] PetState dynamic state lookup skipped (fail-open)', {
      error: error instanceof Error ? error.message : String(error),
    });
    if (!petStateLoaderOverride) {
      cachedLiveDynamicState = { value: undefined, expiresAt: now + PET_STATE_CACHE_TTL_MS };
    }
    return undefined;
  }
}

function setPetStateLoaderForTest(loader: PetStateLoader | null): void {
  petStateLoaderOverride = loader;
  cachedLiveDynamicState = null;
}

function clearPetStateCacheForTest(): void {
  cachedLiveDynamicState = null;
}

// ── Prompt Configuration (loaded from YAML) ───────────────────────────

type LengthMode = PromptLengthMode;

function pickAction(index: number): string {
  const actionPool = getPromptActionPool();
  return actionPool[index % actionPool.length] ?? '';
}

function normalizeLengthMode(mode: string): LengthMode {
  const m = mode.trim().toLowerCase();
  if (m === 'short' || m === 'medium' || m === 'long' || m === 'extra_long') return m as LengthMode;
  return 'medium';
}
function buildLengthHint(lengthMode: string): string {
  const mode = normalizeLengthMode(lengthMode);
  if (mode === 'short') return '回复长度偏短（1-2句），保持温柔和在场感。';
  if (mode === 'long') return '回复长度偏长（3-5句），允许更完整的安抚与陪伴表达。';
  return '回复长度中等（2-3句），简洁且有温度。';
}
function buildBannedWordsHint(): string {
  const bannedWords = getPromptBannedWords();
  if (bannedWords.length === 0) return '';
  return '禁用词: ' + bannedWords.join(', ') + '。';
}
function shouldExpandLongReply(lengthMode: string): boolean {
  if (normalizeLengthMode(lengthMode) !== 'long') return false;
  const dist = getPromptLengthDistribution();
  const longP = Math.max(0, dist.long ?? 0);
  const extraLongP = Math.max(0, dist.extra_long ?? 0);
  const threshold = Math.min(1, longP + extraLongP);
  return Math.random() < threshold;
}
// ── Skip keyword check (from prompt config) ──────────────────────────

function shouldSkipByKeywords(content: string): boolean {
  const keywords = getPromptSkipKeywords();
  const lower = content.toLowerCase();
  for (const kw of keywords) {
    if (lower.includes(kw.toLowerCase())) return true;
  }
  return false;
}

/**
 * 读取 LLM_FALLBACK_TO_MOCK 环境变量:
 * - 未设置或为空串时默认 true (保持本地开发与既有测试向后兼容)
 * - 显式设为 false/0/no/off 时返回 false, LLM 不可用时 fail-closed 拒绝降级外发 mock 调试文本
 */
export function isLlmFallbackToMockEnabled(): boolean {
  const raw = process.env.LLM_FALLBACK_TO_MOCK;
  if (raw == null || raw.trim() === '') return true;
  return ['1', 'true', 'yes', 'on'].includes(raw.trim().toLowerCase());
}

export class LlmFallbackDisabledError extends Error {
  readonly code = 'llm_fallback_disabled';

  constructor(message = 'LLM generation failed and LLM_FALLBACK_TO_MOCK is disabled') {
    super(message);
    this.name = 'LlmFallbackDisabledError';
  }
}

// ── Doro-style mock reply ──────────────────────────────────

function mockReply(
  content: string,
  styleMode: string,
  lengthMode: string,
  roleProfile: string,
  roleCardKey?: string,
): string {
  const quote = content.substring(0, 16);
  const roleHints: Record<string, string> = {
    auto: '',
    default: '',
    comfort: '(更关注安抚情绪，避免夸张段子)',
    playful: '(更活泼，允许轻松玩梗但不冒犯)',
  };
  let roleHint = roleHints[roleProfile] ?? '';

  if (roleCardKey) {
    roleHint = '(角色卡: ' + roleCardKey + ')';
  }

  let body: string;
  if (styleMode === 'empathy') {
    body =
      '[Doro_Doro] ' +
      roleHint +
      ' ' +
      pickAction(0) +
      ' 我看到你说"' +
      quote +
      '"，心里也跟着酸酸的。你不是一个人扛着，先慢一点喘口气没关系。' +
      '如果你愿意，把今天最难受的那一刻告诉我，我，我们一起把揉小一点。';
  } else if (styleMode === 'meme') {
    body =
      '[Doro_Doro] ' +
      roleHint +
      ' ' +
      pickAction(1) +
      ' "' +
      quote +
      '"——这句话太有画面感啦！Doro 已经在地上打滚三圈了。' +
      '今天这条评论先记作一颗快乐碎片，好好收藏起来~';
  } else {
    body =
      '[Doro_Doro] ' +
      roleHint +
      ' ' +
      pickAction(2) +
      ' 我看到"' +
      quote +
      '"，谢谢你认真留言，这种被看见的连接很珍贵。' +
      '要是一下子聊不完也没关系，我一直在评论区，慢慢聊。';
  }

  if (!roleCardKey) {
    if (roleProfile === 'comfort') {
      body += ' 先照顾好自己最重要，我会用更温柔的方式陪你。';
    } else if (roleProfile === 'playful') {
      body += ' 今天继续营业开心小剧场，给你加一颗星✨';
    }
  }

  if (shouldExpandLongReply(lengthMode)) {
    body += '\n\n有时候一句话背后，可能好多天没说出口的情绪。能写下来，本身就很勇敢了。';
  }
  return body;
}

// ── Build LLM messages ─────────────────────────────────────

/**
 * 合并三层角色: explicit card 优先, 缺失层回退 active card, Layer 3 动态状态缺失字段由实时 PetState 补齐.
 * (TASK-005 G5 / W2-01)
 */
function mergeDynamicState(
  live: DynamicState | undefined,
  active: DynamicState | undefined,
  explicit: DynamicState | undefined,
): DynamicState | undefined {
  const merged: DynamicState = {
    ...(live ?? {}),
    ...(active ?? {}),
    ...(explicit ?? {}),
  };
  return merged.mood !== undefined || merged.energy !== undefined || merged.relationship !== undefined
    ? merged
    : undefined;
}

function mergeThreeLayerPersona(
  explicit: ThreeLayerPersona,
  active: ThreeLayerPersona,
  liveDynamicState?: DynamicState,
): ThreeLayerPersona {
  const merged: ThreeLayerPersona = {};
  const core = explicit.core_traits ?? active.core_traits;
  if (core) merged.core_traits = core;
  const style = explicit.speaking_style ?? active.speaking_style;
  if (style) merged.speaking_style = style;
  const dyn = mergeDynamicState(liveDynamicState, active.dynamic_state, explicit.dynamic_state);
  if (dyn) merged.dynamic_state = dyn;
  return merged;
}

function buildMessages(
  systemPrompt: string,
  userComment: string,
  lengthMode: string,
  roleProfile: string,
): Array<{ role: string; content: string }> {
  const lengthInstruction = buildLengthHint(lengthMode);
  const bannedWordsHint = buildBannedWordsHint();

  let system =
    systemPrompt +
    '你在B站评论区扮演 Doro_Doro。回复要温柔、有在场感，默认中等长度，偶尔长文。' +
    '必须引用用户评论中的短句。禁止辱骂、引战、暴露隐私。输出只包含最终回复文本。' +
    lengthInstruction;

  if (bannedWordsHint) {
    system += '\n' + bannedWordsHint;
  }

  if (roleProfile === 'comfort') {
    system += '\n当前角色: comfort，优先安抚与陪伴，避免过于跳脱的段子。';
  } else if (roleProfile === 'playful') {
    system += '\n当前角色: playful，保持友善且更活泼，可以轻松玩梗但不冒犯。';
  } else if (roleProfile === 'default') {
    system += '\n当前角色: default，平衡温柔与日常互动语气。';
  }

  return [
    {
      role: 'system',
      content: system,
    },
    {
      role: 'user',
      content: '评论内容: ' + userComment + '\n风格: ' + roleProfile + '\n请生成一条可以直接发布的评论回复。',
    },
  ];
}

// ── Public API ──────────────────────────────────────────────

export const generateReplyWithMeta: GenerateReplyService = async (params) => {
  const {
    content,
    style_mode,
    length_mode,
    role_profile,
    role_card,
    knowledge_context,
    search_context,
    memory_context,
  } = params;

  const explicitRoleCard = role_card && role_card.enabled !== false ? role_card : undefined;
  const activeRoleCard =
    params.active_role_card && params.active_role_card.enabled !== false ? params.active_role_card : undefined;
  const resolvedRoleCardKey = (explicitRoleCard?.key ?? activeRoleCard?.key) as string | undefined;
  const effectiveRoleCardPrompt =
    explicitRoleCard?.system_prompt?.trim() || activeRoleCard?.system_prompt?.trim() || undefined;

  // Skip by keywords from config (硬规则先跑, C-005 规则优先: 命中即短路, 0 次 LLM 调用).
  const ruleSkip = shouldSkipByKeywords(content);
  if (ruleSkip) {
    return {
      reply_text: '',
      provider: 'skip',
      used_fallback: true,
      resolved_role_profile: role_profile,
      resolved_role_card_key: resolvedRoleCardKey,
    };
  }

  let llmFailureError: unknown = null;

  try {
    // D2 LLM-led 意图代理 (TASK-007 G7): 仅规则未跳过且 LLM_REVIEW_GATE_ENABLED=true 时调 invokeLLM
    // 判 ReplyIntent. C-005: 规则 skip 已在上方提前短路 (0 LLM 调用); 规则回 + LLM skip/reject
    // → 跳 (LLM 加严); 规则回 + LLM 回性质/null → 回.
    const llmIntent = await classifyReplyIntent(content);
    if (shouldSkipByRuleAndIntent(ruleSkip, llmIntent)) {
      return {
        reply_text: '',
        provider: 'skip',
        used_fallback: true,
        resolved_role_profile: role_profile,
        resolved_role_card_key: resolvedRoleCardKey,
      };
    }

    const messages = buildMessages('', content, length_mode || 'medium', role_profile || 'auto');

    // D4 三层角色 (TASK-005 G5 / W2-01):
    // 从 role_card.tone 解析三层 (CoreTraits/SpeakingStyle/DynamicState), 缺失层回退 active_role_card.tone,
    // Layer 3 动态状态缺失字段由实时 PetState 派生补齐 (fail-open, DB 不可用时安全回退).
    const personaFromExplicit = explicitRoleCard ? parseThreeLayerPersona(explicitRoleCard.tone) : {};
    const personaFromActive = activeRoleCard ? parseThreeLayerPersona(activeRoleCard.tone) : {};
    const liveDynamicState = await loadLiveDynamicState();
    const mergedPersona = mergeThreeLayerPersona(personaFromExplicit, personaFromActive, liveDynamicState);
    const threeLayerSegment = renderThreeLayerPersonaSegment(mergedPersona, content);

    const result = await generateWithLLM({
      systemPrompt: messages[0].content,
      userComment: content,
      knowledgeContext: knowledge_context || '',
      searchContext: search_context || '',
      memoryContext: memory_context,
      roleProfile: role_profile,
      roleCardPrompt: effectiveRoleCardPrompt,
      lengthMode: length_mode,
      threeLayerSegment,
    });

    if (!result.used_fallback) {
      return {
        reply_text: result.reply_text,
        provider: result.provider,
        used_fallback: false,
        resolved_role_profile: role_profile,
        resolved_role_card_key: resolvedRoleCardKey,
      };
    }
  } catch (error) {
    llmFailureError = error;
  }

  // LLM 失败或降级且显式禁用 mock 兜底时 fail-closed, 绝不静默输出带内部角色卡信息的调试模板.
  if (!isLlmFallbackToMockEnabled()) {
    const detail = llmFailureError instanceof Error ? llmFailureError.message : 'primary provider unavailable';
    log.error('[generator] LLM failed and LLM_FALLBACK_TO_MOCK is disabled; failing closed', llmFailureError);
    void recordObservabilityEvent({
      event_type: 'llm_fallback_blocked',
      trace_id: ensureTraceId(),
      status: 'failed',
      metadata: {
        scope: 'generator',
        role_profile: role_profile,
        style_mode: style_mode,
        error_class:
          llmFailureError instanceof Error
            ? llmFailureError.name
            : llmFailureError !== null
              ? typeof llmFailureError
              : 'LlmFallbackDisabledError',
      },
    }).catch((err: unknown) => {
      log.warn('llm_fallback_blocked_event_record_failed', {
        error: err instanceof Error ? err.message : String(err),
      });
    });
    throw new LlmFallbackDisabledError(`LLM generation failed and LLM_FALLBACK_TO_MOCK is disabled: ${detail}`);
  }

  if (llmFailureError !== null) {
    log.warn('[generator] LLM failed, using Doro mock fallback', llmFailureError);
    // OBS: LLM 生成降级到 mock 模板回复, 原仅 console.warn 不可追踪. 补 fire-and-forget
    // event 使 mock fallback 频率/原因可从统一观测流统计 (不 await 不阻塞回复).
    void recordObservabilityEvent({
      event_type: 'llm_mock_fallback',
      trace_id: ensureTraceId(),
      status: 'failed',
      metadata: {
        scope: 'generator',
        role_profile: role_profile,
        style_mode: style_mode,
        error_class: llmFailureError instanceof Error ? llmFailureError.name : typeof llmFailureError,
      },
    }).catch((err: unknown) => {
      log.warn('llm_mock_fallback_event_record_failed', {
        error: err instanceof Error ? err.message : String(err),
      });
    });
  }

  // Fallback: Doro-style mock reply
  return {
    reply_text: mockReply(
      content,
      style_mode || 'normal',
      length_mode || 'medium',
      role_profile || 'auto',
      resolvedRoleCardKey,
    ),
    provider: 'mock',
    used_fallback: true,
    resolved_role_profile: role_profile,
    resolved_role_card_key: resolvedRoleCardKey,
  };
};

export const __generatorTesting = {
  isLlmFallbackToMockEnabled,
  shouldSkipByKeywords,
  setPetStateLoaderForTest,
  clearPetStateCacheForTest,
};
