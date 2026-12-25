import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { __safetyTesting, safetyCheck } = await import('../src/services/safety.js');
const { decideSafetyAction } = await import('../src/services/decider.js');
const { __llmClientTesting } = await import('../src/services/llm-client.js');
const { __replyIntentTesting } = await import('../src/domain/reply-intent.js');

const trackedEnvKeys = [
  'LLM_REVIEW_GATE_ENABLED',
  'SAFETY_ENABLE_KEYWORD_BLACKLIST',
  'SAFETY_ENABLE_PII_DETECTION',
  'SAFETY_KEYWORD_BLACKLIST',
  'SAFETY_MAX_REPLY_CHARS',
  'SAFETY_PII_ACTION',
  'SAFETY_SENSITIVITY_LEVEL',
] as const;

const originalEnv = Object.fromEntries(trackedEnvKeys.map((key) => [key, process.env[key]])) as Record<
  (typeof trackedEnvKeys)[number],
  string | undefined
>;

function clearTrackedEnv(): void {
  for (const key of trackedEnvKeys) {
    delete process.env[key];
  }
}

function restoreTrackedEnv(): void {
  clearTrackedEnv();
  for (const key of trackedEnvKeys) {
    if (originalEnv[key] !== undefined) {
      process.env[key] = originalEnv[key];
    }
  }
}

beforeEach(() => {
  clearTrackedEnv();
});

afterEach(() => {
  vi.restoreAllMocks();
  restoreTrackedEnv();
});

describe('safetyCheck minContentLength enforcement (W0-04)', () => {
  it('blocks empty, whitespace-only, and 1-char trimmed replies', async () => {
    for (const candidate of ['', '   ', '\n\t  ', 'a', ' 哈 ']) {
      const [safe, flags] = await safetyCheck(candidate);
      expect(safe).toBe(false);
      expect(flags).toMatchObject({
        decision: 'blocked',
        reason: 'too_short',
        min_length: 2,
        triggered_rules: ['min_length'],
      });
      expect(decideSafetyAction(safe, flags)).toBe('blocked');
    }
  });

  it('allows clean replies meeting minContentLength (>= 2 trimmed chars)', async () => {
    const [safe, flags] = await safetyCheck('好的');
    expect(safe).toBe(true);
    expect(flags.decision).toBe('allow');
  });
});

describe('safetyCheck deterministic PII redaction in risk_flags (W0-04)', () => {
  it('masks phone, Chinese ID card, bank card, and email values deterministically', () => {
    expect(__safetyTesting.maskPiiValue('phone', '13812345678')).toBe('138****5678');
    expect(__safetyTesting.maskPiiValue('phone', '138-1234-5678')).toBe('138****5678');
    expect(__safetyTesting.maskPiiValue('id_card', '110101199001011234')).toBe('1101**********1234');
    expect(__safetyTesting.maskPiiValue('id_card', '11010119900101123X')).toBe('1101**********123X');
    expect(__safetyTesting.maskPiiValue('bank_card', '6222021234567890')).toBe('6222********7890');
    expect(__safetyTesting.maskPiiValue('email', 'alice@example.com')).toBe('a***@example.com');
    expect(__safetyTesting.maskPiiValue('email', 'a@example.com')).toBe('a***@example.com');
    expect(__safetyTesting.maskPiiValue('unknown', 'secret')).toBe('***');
  });

  it('never persists raw plaintext PII into risk_flags across all 4 PII types', async () => {
    process.env.SAFETY_ENABLE_KEYWORD_BLACKLIST = 'false';

    const rawPhone = '13812345678';
    const rawIdCard = '110101199001011234';
    const rawBankCard = '6222021234567890';
    const rawEmail = 'alice@example.com';

    const text = `联系 ${rawPhone} 证件 ${rawIdCard} 卡号 ${rawBankCard} 邮箱 ${rawEmail}`;
    const [safe, flags] = await safetyCheck(text);

    expect(safe).toBe(false);
    expect(flags.decision).toBe('manual_queue');
    expect(flags.reason).toBe('contains_pii');
    expect(flags.triggered_rules).toEqual(['pii_detection']);
    expect(flags.pii_matches).toEqual([
      { type: 'phone', value: '138****5678' },
      { type: 'email', value: 'a***@example.com' },
      { type: 'id_card', value: '1101**********1234' },
      { type: 'bank_card', value: '6222********7890' },
    ]);

    const serialized = JSON.stringify(flags);
    expect(serialized).not.toContain(rawPhone);
    expect(serialized).not.toContain(rawIdCard);
    expect(serialized).not.toContain(rawBankCard);
    expect(serialized).not.toContain(rawEmail);
  });

  it('deduplicates repeated PII matches and respects SAFETY_PII_ACTION=blocked', async () => {
    process.env.SAFETY_ENABLE_KEYWORD_BLACKLIST = 'false';
    process.env.SAFETY_PII_ACTION = 'blocked';

    const [safe, flags] = await safetyCheck('mail test@example.com and test@example.com again');

    expect(safe).toBe(false);
    expect(flags.decision).toBe('blocked');
    expect(flags.pii_matches).toEqual([{ type: 'email', value: 't***@example.com' }]);
    expect(JSON.stringify(flags)).not.toContain('test@example.com');
  });
});

describe('safetyCheck generated-reply LLM safety review (W0-04)', () => {
  it('uses dedicated reply-safety prompt and maps safe / manual_review / reject / fail-open accurately', async () => {
    process.env.LLM_REVIEW_GATE_ENABLED = 'true';
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    const callSpy = vi.spyOn(__llmClientTesting, 'callLLM');

    // 1) safe -> keep ok
    callSpy.mockResolvedValueOnce({ content: 'safe', provider: 'openai', model: 'gpt-4' });
    const [okSafe, okFlags] = await safetyCheck('谢谢你的留言，今天也要开心呀！');
    expect(okSafe).toBe(true);
    expect(decideSafetyAction(okSafe, okFlags)).toBe('ok');
    expect(okFlags.llm_safety_verdict).toBe('safe');
    expect(callSpy.mock.calls[0][0][0]?.content).toBe(__replyIntentTesting.buildReplySafetyReviewPrompt());

    // 2) manual_review -> manual_queue
    callSpy.mockResolvedValueOnce({ content: 'manual_review', provider: 'openai', model: 'gpt-4' });
    const [mqSafe, mqFlags] = await safetyCheck('这条回复语气可能有一点点怪');
    expect(mqSafe).toBe(false);
    expect(mqFlags).toMatchObject({
      decision: 'manual_queue',
      reason: 'llm_safety_manual_review',
      llm_safety_verdict: 'manual_review',
    });
    expect(decideSafetyAction(mqSafe, mqFlags)).toBe('manual_queue');

    // 3) reject -> blocked
    callSpy.mockResolvedValueOnce({ content: 'reject', provider: 'openai', model: 'gpt-4' });
    const [rejSafe, rejFlags] = await safetyCheck('这条回复存在严重违规风险');
    expect(rejSafe).toBe(false);
    expect(rejFlags).toMatchObject({
      decision: 'blocked',
      reason: 'llm_safety_reject',
      llm_safety_verdict: 'reject',
    });
    expect(decideSafetyAction(rejSafe, rejFlags)).toBe('blocked');

    // 4) LLM error / null -> fail-open ok
    callSpy.mockRejectedValueOnce(new Error('upstream 503'));
    const [errSafe, errFlags] = await safetyCheck('正常温和的回复内容');
    expect(errSafe).toBe(true);
    expect(decideSafetyAction(errSafe, errFlags)).toBe('ok');
    expect(errFlags.llm_safety_verdict).toBeUndefined();
  });

  it('short-circuits before LLM when rules already yield blocked, manual_queue, or manual_review', async () => {
    process.env.LLM_REVIEW_GATE_ENABLED = 'true';
    const callSpy = vi.spyOn(__llmClientTesting, 'callLLM').mockResolvedValue({
      content: 'safe',
      provider: 'openai',
      model: 'gpt-4',
    });

    // Rule blocked: keyword blacklist
    const [blSafe, blFlags] = await safetyCheck('去死吧');
    expect(blSafe).toBe(false);
    expect(blFlags.decision).toBe('blocked');

    // Rule blocked: min_length
    const [shortSafe, shortFlags] = await safetyCheck(' ');
    expect(shortSafe).toBe(false);
    expect(shortFlags.decision).toBe('blocked');

    // Rule manual_queue: PII
    const [piiSafe, piiFlags] = await safetyCheck('联系方式 13812345678');
    expect(piiSafe).toBe(false);
    expect(piiFlags.decision).toBe('manual_queue');

    // Rule manual_review: risk score (profanity + adult category)
    process.env.SAFETY_ENABLE_KEYWORD_BLACKLIST = 'false';
    const [riskSafe, riskFlags] = await safetyCheck('fuck sex');
    expect(riskSafe).toBe(false);
    expect(riskFlags.decision).toBe('manual_review');

    expect(callSpy).not.toHaveBeenCalled();
  });
});
