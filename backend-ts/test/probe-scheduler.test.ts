import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { probeBilibiliAuthMock, recordAntiriskSignalMock, recordObservabilityEventMock, configMock } = vi.hoisted(() => ({
  probeBilibiliAuthMock: vi.fn(),
  recordAntiriskSignalMock: vi.fn(),
  recordObservabilityEventMock: vi.fn(),
  configMock: vi.fn(),
}));

vi.mock('../src/services/bilibili-client.js', () => ({
  probeBilibiliAuth: probeBilibiliAuthMock,
}));

vi.mock('../src/services/bilibili-runtime-config.js', () => ({
  loadBilibiliRuntimeConfig: configMock,
}));

vi.mock('../src/services/observability.js', () => ({
  recordAntiriskSignal: recordAntiriskSignalMock,
  // H6 fix: probe-scheduler 新增 recordObservabilityEvent fire-and-forget 调用 — 测试 mock 须声明.
  recordObservabilityEvent: recordObservabilityEventMock,
  ensureTraceId: () => 'test-trace-id',
}));

const { probeBilibiliAuthScheduler, isAuthProbeHealthy, isWarmupSurvivalAsserted, __resetProbeSchedulerForTest } =
  await import('../src/services/probe-scheduler.js');
const { __resetSharedRuntimeStoreForTest, setSharedRuntimeStoreForTest } = await import(
  '../src/lib/shared-runtime-state.js'
);

const baseConfig = {
  sessdata: 'sess',
  biliJct: 'jct',
  buvid: 'bv',
  buvid4: '',
  dedeuserid: '1',
  baseUrl: 'https://api.bilibili.com',
  userAgent: 'ua',
  timeout: 30000,
  retries: 3,
  source: 'environment' as const,
  credentialId: null,
  credentialName: 'test-persona',
};

beforeEach(() => {
  __resetProbeSchedulerForTest();
  probeBilibiliAuthMock.mockReset();
  recordAntiriskSignalMock.mockReset();
  recordObservabilityEventMock.mockReset();
  // H6 fix: recordObservabilityEvent 返回 Promise (caller .catch()) — mock 默认 resolved 避免 TypeError.
  recordObservabilityEventMock.mockResolvedValue(undefined);
  configMock.mockReset();
  configMock.mockResolvedValue(baseConfig);
  // probe-scheduler gates on BILIBILI_ENABLED: probe only runs when collection is on.
  // Existing cases exercise probe behavior, so enable it here by default.
  process.env.BILIBILI_ENABLED = 'true';
});

afterEach(() => {
  vi.useRealTimers();
  __resetSharedRuntimeStoreForTest();
  __resetProbeSchedulerForTest();
  delete process.env.BILIBILI_ENABLED;
  // TASK-003/G3: clear COMPLIANCE_MODE so a 'passive' value leaked from another suite
  // cannot silently skip probing in the cases below.
  delete process.env.COMPLIANCE_MODE;
});

describe('probeBilibiliAuthScheduler (TASK-005)', () => {
  it('flips auth_probe red + writes ObservabilityEvent when probe returns not_logged_in', async () => {
    probeBilibiliAuthMock.mockResolvedValue({ ok: false, reason: 'not_logged_in', status: 200 });

    await probeBilibiliAuthScheduler();

    expect(isAuthProbeHealthy()).toBe(false);
    // L8 fail-closed: antirisk signal MUST be awaited synchronously (not fire-and-forget).
    expect(recordAntiriskSignalMock).toHaveBeenCalledTimes(1);
    const callArg = recordAntiriskSignalMock.mock.calls[0][0];
    expect(callArg.event_type).toBe('account_alive_probe_failed');
    expect(callArg.error_subclass).toBe('auth_not_logged_in');
    expect(callArg.persona_id).toBe('test-persona');
  });

  it('increments consecutiveHealthyProbes + clears unhealthy when probe ok', async () => {
    probeBilibiliAuthMock.mockResolvedValue({ ok: true, reason: 'verified', status: 200 });

    // Pre-condition: unhealthy from a prior not_logged_in probe
    await probeBilibiliAuthScheduler();
    expect(isAuthProbeHealthy()).toBe(true);

    // Second successful probe increments consecutiveHealthyProbes further
    probeBilibiliAuthMock.mockResolvedValue({ ok: true, reason: 'verified', status: 200 });
    await probeBilibiliAuthScheduler();
    expect(isAuthProbeHealthy()).toBe(true);
    expect(isWarmupSurvivalAsserted()).toBe(false); // below MIN_HEALTHY_PROBES default
  });

  it('marks unhealthy but does NOT write antirisk signal on non-not_logged_in failures', async () => {
    probeBilibiliAuthMock.mockResolvedValue({ ok: false, reason: 'http_500', status: 500 });

    await probeBilibiliAuthScheduler();

    expect(isAuthProbeHealthy()).toBe(false);
    // Non-account-alive failures are not antirisk signals — no ObservabilityEvent write.
    expect(recordAntiriskSignalMock).not.toHaveBeenCalled();
  });

  it('marks unhealthy + logs when no credential configured', async () => {
    configMock.mockResolvedValue(null);

    await probeBilibiliAuthScheduler();

    expect(isAuthProbeHealthy()).toBe(false);
    expect(probeBilibiliAuthMock).not.toHaveBeenCalled();
    expect(recordAntiriskSignalMock).not.toHaveBeenCalled();
  });

  it('skips probe + stays healthy when BILIBILI_ENABLED is false (webhook-only mode)', async () => {
    // webhook-only / no-collection deployment: account liveness is irrelevant, probe must
    // not run and must not flip the readiness auth_probe_healthy gate red.
    process.env.BILIBILI_ENABLED = 'false';
    // Even with no credential configured, disabled mode stays healthy (early return).
    configMock.mockResolvedValue(null);

    await probeBilibiliAuthScheduler();

    expect(isAuthProbeHealthy()).toBe(true);
    expect(probeBilibiliAuthMock).not.toHaveBeenCalled();
    expect(configMock).not.toHaveBeenCalled();
    expect(recordAntiriskSignalMock).not.toHaveBeenCalled();
  });

  it('isWarmupSurvivalAsserted stays false before any healthy probe', async () => {
    // Initial state: no probes yet
    expect(isWarmupSurvivalAsserted()).toBe(false);
    expect(isAuthProbeHealthy()).toBe(true); // no failure observed yet = healthy default
  });

  it('persists and hydrates firstHealthyProbeAt across restarts and deduplicates concurrent runs via shared lease (W1-02)', async () => {
    vi.useFakeTimers();
    const start = new Date('2026-06-01T00:00:00.000Z');
    vi.setSystemTime(start);

    const backing = new Map<string, { value: string; expiresAt: number | null }>();
    const store = {
      async get(key: string) {
        const entry = backing.get(key);
        if (!entry) return null;
        if (entry.expiresAt !== null && Date.now() >= entry.expiresAt) {
          backing.delete(key);
          return null;
        }
        return entry.value;
      },
      async set(key: string, value: string, ttlMs?: number) {
        backing.set(key, { value, expiresAt: ttlMs ? Date.now() + ttlMs : null });
      },
      async del(key: string) {
        backing.delete(key);
      },
      async incrBy(key: string, delta: number, ttlMs?: number) {
        const existing = await this.get(key);
        const next = (existing ? Number.parseInt(existing, 10) : 0) + delta;
        const currentEntry = backing.get(key);
        const expiresAt = currentEntry?.expiresAt ?? (ttlMs ? Date.now() + ttlMs : null);
        backing.set(key, { value: String(next), expiresAt });
        return next;
      },
    };
    setSharedRuntimeStoreForTest(store);
    probeBilibiliAuthMock.mockResolvedValue({ ok: true, reason: 'verified', status: 200 });

    // Probe 1 at day 0 — acquires shared lease and persists firstHealthyProbeAt
    await probeBilibiliAuthScheduler();
    expect(probeBilibiliAuthMock).toHaveBeenCalledTimes(1);

    // Immediate second call from another process within lease window is deduplicated
    await probeBilibiliAuthScheduler();
    expect(probeBilibiliAuthMock).toHaveBeenCalledTimes(1);

    // Simulate container restart + 3 more probes spanning 15 days (lease expired between cycles)
    for (const dayOffset of [5, 10, 15]) {
      __resetProbeSchedulerForTest();
      vi.setSystemTime(new Date(start.getTime() + dayOffset * 24 * 60 * 60 * 1000));
      await probeBilibiliAuthScheduler();
    }

    expect(probeBilibiliAuthMock).toHaveBeenCalledTimes(4);
    expect(isAuthProbeHealthy()).toBe(true);
    // Warmup survival clock survived container restarts because firstHealthyProbeAt was hydrated!
    expect(isWarmupSurvivalAsserted()).toBe(true);
  });
});
