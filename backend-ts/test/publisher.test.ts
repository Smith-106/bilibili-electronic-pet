import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const prismaMock = {
  publishLog: {
    findFirst: vi.fn(),
    create: vi.fn(),
  },
};

vi.mock('../src/services/db-queries.js', () => ({
  prisma: () => prismaMock,
}));

vi.mock('../src/services/bilibili-client.js', () => ({
  postReply: vi.fn(),
}));

import { classifyAntiriskSubclass, publishIntentWithResult } from '../src/services/publisher.js';
import { GUARD_SHORT_CIRCUIT_REASONS, recordUnifiedPlatformOutcome } from '../src/services/publish-kernel.js';
import { __resetCircuitBreakersForTest, isCircuitBreakerOpen } from '../src/services/publisher-breaker.js';

const trackedEnvKeys = [
  'PUBLISHER_MODE',
  'PUBLISHER_CIRCUIT_BREAKER_ENABLED',
  'PUBLISHER_CIRCUIT_FAILURE_THRESHOLD',
] as const;

function clearTrackedEnv(): void {
  for (const key of trackedEnvKeys) {
    delete process.env[key];
  }
}

function buildIntent() {
  return {
    traceId: 'trace-publisher-1',
    source: 'publisher-test',
    target: {
      platform: 'qq',
      targetKind: 'comment-reply' as const,
      externalId: 'message-1',
      canonicalId: 'qq:message-1',
    },
    payload: {
      text: 'reply text',
    },
  };
}

describe('publisher duplicate log lookup fallback', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearTrackedEnv();
    __resetCircuitBreakersForTest();
    process.env.PUBLISHER_MODE = 'manual_queue';
  });

  afterEach(() => {
    clearTrackedEnv();
    __resetCircuitBreakersForTest();
  });

  it('continues publish flow when duplicate lookup hits a known publish_log storage error', async () => {
    prismaMock.publishLog.findFirst.mockRejectedValueOnce(new Error('no such table: main.publish_logs'));
    prismaMock.publishLog.create.mockResolvedValueOnce({ id: 1 });

    const [published, reason, publishedAt, metadata] = await publishIntentWithResult(buildIntent());

    expect(published).toBe(true);
    expect(reason).toBe('manual_queued');
    expect(publishedAt).toBeInstanceOf(Date);
    expect(metadata).toBeNull();
    expect(prismaMock.publishLog.create).toHaveBeenCalledOnce();
  });

  it('returns publish_failed for non-storage lookup failures and records a failed publish log', async () => {
    prismaMock.publishLog.findFirst.mockRejectedValueOnce(new Error('db offline'));
    prismaMock.publishLog.create.mockResolvedValueOnce({ id: 2 });

    const [published, reason, publishedAt, metadata] = await publishIntentWithResult(buildIntent());

    expect(published).toBe(false);
    expect(reason).toBe('publish_failed');
    expect(publishedAt).toBeInstanceOf(Date);
    expect(metadata).toBeNull();
    expect(prismaMock.publishLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: 'failed',
          // BUG-006: failure_reason is the normalized enum, not the raw error message (which
          // could contain upstream content / DB internals). 'db offline' → 'publish_failed'.
          failure_reason: 'publish_failed',
        }),
      }),
    );
  });

  it('scopes duplicate lookup to published or active pending rows so failed/stale rows are retryable (W0-02)', async () => {
    prismaMock.publishLog.findFirst.mockResolvedValueOnce(null);
    prismaMock.publishLog.create.mockResolvedValueOnce({ id: 3 });

    const [published, reason] = await publishIntentWithResult(buildIntent());

    expect(published).toBe(true);
    expect(reason).toBe('manual_queued');
    expect(prismaMock.publishLog.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          canonical_comment_id: 'qq:message-1',
          OR: [
            { status: 'published' },
            { status: 'pending', created_at: { gte: expect.any(Date) } },
          ],
        }),
      }),
    );
  });

  it('classifies -352 as behavior_anomaly and -429 / -412 / HTTP 412 as rate_limit (W0-02)', () => {
    expect(classifyAntiriskSubclass(new Error('-352 behavior_anomaly v_voucher=abc'))).toBe('behavior_anomaly');
    expect(classifyAntiriskSubclass(new Error('Bilibili reply API error: -429 rate_limit'))).toBe('rate_limit');
    expect(classifyAntiriskSubclass(new Error('Bilibili reply API error: -412 request blocked'))).toBe('rate_limit');
    expect(classifyAntiriskSubclass({ code: -412, message: 'risk control' })).toBe('rate_limit');
    expect(classifyAntiriskSubclass(new Error('HTTP 412 Precondition Failed'))).toBe('rate_limit');
    expect(classifyAntiriskSubclass(new Error('generic network failure'))).toBeNull();
  });

  it('does not poison the shared circuit breaker on local guard, config, quota, or simulation reasons (W1-01)', () => {
    process.env.PUBLISHER_CIRCUIT_BREAKER_ENABLED = 'true';
    process.env.PUBLISHER_CIRCUIT_FAILURE_THRESHOLD = '1';
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    const nonPoisonReasons = [
      'backoff_active',
      'circuit_breaker_open',
      'stage_gate_blocked',
      'stage_quota_misconfigured',
      'stage_quota_exceeded',
      'not_configured',
      'bilibili_not_configured',
      'sidecar_webhook_not_configured',
      'dry_run_skipped',
      'manual_queue_only',
      'compliance_mode_passive',
      'simulated_mock_failed',
    ];

    for (const reason of nonPoisonReasons) {
      expect(GUARD_SHORT_CIRCUIT_REASONS.has(reason)).toBe(true);
      recordUnifiedPlatformOutcome('bilibili', false, reason);
      expect(isCircuitBreakerOpen('bilibili')).toBe(false);
    }

    // Real upstream failure still trips the circuit breaker.
    recordUnifiedPlatformOutcome('bilibili', false, 'network_error');
    expect(isCircuitBreakerOpen('bilibili')).toBe(true);
    warnSpy.mockRestore();
  });
});
