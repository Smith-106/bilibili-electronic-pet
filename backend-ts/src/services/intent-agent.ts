/**
 * D2 LLM-led 意图代理 (TASK-007 G7, sibling to shouldSkipByKeywords).
 *
 * 调 callLLM 判 ReplyIntent (soothe/meme/verify/reject/skip).
 * LLM_REVIEW_GATE_ENABLED flag (默认 false, backward-compat):
 *   - false: classifyReplyIntent 短路返回 null (generator 走原 shouldSkipByKeywords)
 *   - true: 调 callLLM, LLM 说 skip/reject 时加严跳过 (规则已跳的 LLM 无权覆盖)
 *
 * C-005 规则优先: 本函数只判定 LLM 意图, 与规则的 AND 由 generator 调用方合成
 * (规则 skip → 必跳; 规则回 + LLM skip/reject → 跳; 规则回 + LLM 回性质 → 回).
 *
 * Fail-open: LLM 调用失败返回 null (规则决策生效, 不阻断).
 */
import {
  buildReplyIntentSystemPrompt,
  buildReplySafetyReviewPrompt,
  parseReplyIntent,
  parseReplySafetyVerdict,
  type ReplyIntent,
  type ReplySafetyVerdict,
} from '../domain/reply-intent.js';
import { invokeLLM } from './llm-client.js';
import { recordObservabilityEvent, ensureTraceId } from './observability.js';
import { createLogger } from '../lib/logger.js';

const log = createLogger('intent-agent');

export function isLlmReviewGateEnabled(): boolean {
  return process.env.LLM_REVIEW_GATE_ENABLED === 'true';
}

/**
 * LLM 意图分类. gate 关闭时返回 null. 调用失败返回 null (fail-open).
 */
export async function classifyReplyIntent(userComment: string): Promise<ReplyIntent | null> {
  if (!isLlmReviewGateEnabled()) return null;

  try {
    const messages = [
      { role: 'system' as const, content: buildReplyIntentSystemPrompt() },
      { role: 'user' as const, content: userComment },
    ];
    const response = await invokeLLM(messages);
    return parseReplyIntent(response.content);
  } catch (error) {
    // OBS-006: LLM intent 失败 fail-open 返回 null (规则决策生效), 原仅 console.warn.
    // 补 fire-and-forget event 使 LLM intent 降级 (rule-only 决策) 可追踪, 让 eval 区分.
    void recordObservabilityEvent({
      event_type: 'intent_classification_failed',
      trace_id: ensureTraceId(),
      status: 'failed',
      metadata: { error_class: error instanceof Error ? error.name : typeof error },
    }).catch((err: unknown) => {
      log.warn('intent_classification_failed_event_record_failed', {
        error: err instanceof Error ? err.message : String(err),
      });
    });
    // fail-open: LLM 失败不阻断, 规则决策生效 (意图是加严非安全门).
    log.warn('[intent-agent] LLM intent classification failed, fail-open to rule', error);
    return null;
  }
}

/**
 * 机器人生成回复安全审查 (与用户评论意图分类 classifyReplyIntent 语义分离).
 *
 * - LLM_REVIEW_GATE_ENABLED !== 'true' 时短路返回 null (byte-for-byte 现有规则行为)
 * - 仅用于 safetyCheck() 在规则检查为 ok 时的加严复核 (C-005: 规则优先, LLM 只能加严)
 * - Fail-open: LLM 调用失败或解析失败返回 null (规则 ok 决策生效, 不阻断)
 */
export async function reviewGeneratedReplySafety(replyText: string): Promise<ReplySafetyVerdict | null> {
  if (!isLlmReviewGateEnabled()) return null;

  try {
    const messages = [
      { role: 'system' as const, content: buildReplySafetyReviewPrompt() },
      { role: 'user' as const, content: replyText },
    ];
    const response = await invokeLLM(messages);
    return parseReplySafetyVerdict(response.content);
  } catch (error) {
    void recordObservabilityEvent({
      event_type: 'reply_safety_review_failed',
      trace_id: ensureTraceId(),
      status: 'failed',
      metadata: { error_class: error instanceof Error ? error.name : typeof error },
    }).catch((err: unknown) => {
      log.warn('reply_safety_review_failed_event_record_failed', {
        error: err instanceof Error ? err.message : String(err),
      });
    });
    log.warn('[intent-agent] LLM reply safety review failed, fail-open to rule', error);
    return null;
  }
}

/**
 * C-005 规则优先合成: 硬规则结果 + LLM 意图 → 最终是否跳过.
 *
 * - 规则 skip → 必跳 (LLM 无权覆盖)
 * - 规则回 + LLM skip/reject → 跳 (LLM 加严)
 * - 规则回 + LLM 回性质 / null → 不跳
 */
export function shouldSkipByRuleAndIntent(ruleSkip: boolean, llmIntent: ReplyIntent | null): boolean {
  if (ruleSkip) return true; // C-005: 规则拒绝, LLM 无权放行
  if (llmIntent === 'skip' || llmIntent === 'reject') return true; // LLM 加严
  return false;
}

export const __intentAgentTesting = {
  isLlmReviewGateEnabled,
  shouldSkipByRuleAndIntent,
};
