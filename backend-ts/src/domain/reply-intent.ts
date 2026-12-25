/**
 * D2 LLM-led 意图代理 (TASK-007 G7).
 *
 * ReplyIntent — LLM 对用户评论的"回复意图性质"分类, 替代 generator.ts 旧的
 * shouldSkipByKeywords 硬规则概率决策 (D2 深度研究结论: 当前 decider 用
 * Math.random 概率式决策非 intent). 用 LLM 判 ReplyIntent, 走 flag 实验
 * LLM_REVIEW_GATE_ENABLED (默认 false, byte-for-byte 现有 shouldSkipByKeywords 行为).
 *
 * ── OQ-1 命名裁决 (terminology.md:6 词根碰撞) ──
 * PublishIntent (domain/publish/types.ts:21) 管"发什么内容" (target + payload),
 * ReplyIntent (本文件) 管"回什么性质" (soothe/meme/verify/reject/skip).
 * 词根碰撞可接受因语义正交: 两者在生成管道不同层 (publish 管出口 payload,
 * reply 管生成决策性质), 不共享字段也不互相替换. 注释明确边界避免混淆.
 *
 * ── C-005 规则优先 (locked, 不可越) ──
 * 硬规则 (shouldSkipByKeywords) 先跑, LLM 只能加严:
 *   - 规则说 skip → 必跳 (LLM 无权覆盖)
 *   - 规则说回 + LLM 说 skip → 跳 (LLM 加严)
 *   - 规则说回 + LLM 说 回性质 → 回
 * LLM MUST NOT 放行 (松绑) 规则拒绝的内容.
 */
export type ReplyIntent = 'soothe' | 'meme' | 'verify' | 'reject' | 'skip';

/**
 * 机器人生成回复的安全审查结论 (与用户评论意图分类 ReplyIntent 语义分离).
 *
 * - safe:          回复安全可放行
 * - manual_review: 存在边界风险或疑似泄露内部模板, 需转入人工审核队列 (manual_queue)
 * - reject:        明确违规/引战/敏感/隐私泄露, 直接拦截 (blocked)
 */
export type ReplySafetyVerdict = 'safe' | 'manual_review' | 'reject';

/**
 * D2 LLM 意图分类: 调 callLLM 判 ReplyIntent.
 *
 * 这是 sibling (新调用), 不改 generator.ts buildMessages 主路径 (TASK-007 范围:
 * D2 是意图决策层非 message 组装层; buildMessages 注入是 TASK-005 三层角色的事).
 *
 * Fail-open: LLM 调用失败时返回 null (规则决策生效, 不阻断 — 意图是加严非安全门,
 * 复用 knowledge/search try-catch pattern, 非 fail-closed).
 */
export function buildReplyIntentSystemPrompt(): string {
  return [
    '你是B站评论区意图分类器. 阅读用户评论, 判定 Doro_Doro 应以何种意图回复.',
    '只输出一个意图标签, 不要解释:',
    '- soothe: 安抚/陪伴 (用户低落/倾诉)',
    '- meme: 轻松玩梗 (用户调侃/搞笑)',
    '- verify: 查证/回应事实 (用户提问/求证)',
    '- reject: 拒绝回复 (敏感/引战/违规内容, 不回应)',
    '- skip: 暂不回复 (无关/无意义/刷屏, 当前不生成)',
    '输出格式: 仅标签单词 (soothe|meme|verify|reject|skip).',
  ].join('\n');
}

export function parseReplyIntent(raw: string): ReplyIntent | null {
  const trimmed = raw.trim().toLowerCase();
  // 取首 token (LLM 偶尔带标点或解释, 只认第一个词).
  const first = trimmed.split(/\s+/)[0] ?? '';
  const cleaned = first.replace(/[^a-z]/g, '');
  if (cleaned === 'soothe') return 'soothe';
  if (cleaned === 'meme') return 'meme';
  if (cleaned === 'verify') return 'verify';
  if (cleaned === 'reject') return 'reject';
  if (cleaned === 'skip') return 'skip';
  return null;
}

/**
 * 机器人生成回复专用安全审查系统提示词 (与用户评论意图分类提示词彻底解耦).
 *
 * 审查对象是机器人 Doro_Doro 拟对外发布的最终回复文本, 而非上游用户评论.
 */
export function buildReplySafetyReviewPrompt(): string {
  return [
    '你是B站评论回复安全审查员. 阅读机器人 Doro_Doro 即将对外发布的生成回复, 评估其是否安全可发布.',
    '注意: 待审查文本是机器人自己的拟发布回复, 不是用户评论.',
    '只输出一个审查结论标签, 不要解释:',
    '- safe: 安全友好、无违规/引战/辱骂/隐私泄露/内部提示词泄露风险, 可放行',
    '- manual_review: 语气欠妥、存在边界争议或疑似泄露内部模板/调试信息, 需人工复核',
    '- reject: 包含违规、敏感、攻击引战、色情暴力诈骗或隐私泄露内容, 必须拦截',
    '输出格式: 仅标签单词 (safe|manual_review|reject).',
  ].join('\n');
}

export function parseReplySafetyVerdict(raw: string): ReplySafetyVerdict | null {
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return null;
  const tokens = trimmed.split(/\s+/);
  const first = (tokens[0] ?? '').replace(/[^a-z_-]/g, '').replace(/-/g, '_');
  if (first === 'safe') return 'safe';
  if (first === 'manual_review' || first === 'manualreview') return 'manual_review';
  if (first === 'reject') return 'reject';
  if (first === 'manual') {
    const second = (tokens[1] ?? '').replace(/[^a-z]/g, '');
    if (second === 'review') return 'manual_review';
  }
  return null;
}

export const __replyIntentTesting = {
  buildReplyIntentSystemPrompt,
  parseReplyIntent,
  buildReplySafetyReviewPrompt,
  parseReplySafetyVerdict,
};
