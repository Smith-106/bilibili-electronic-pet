import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { createObsMock, findManyObsMock, loadConfigMock, probeAuthMock } = vi.hoisted(() => ({
  createObsMock: vi.fn().mockResolvedValue({ id: 1 }),
  findManyObsMock: vi.fn().mockResolvedValue([]),
  loadConfigMock: vi.fn(),
  probeAuthMock: vi.fn(),
}));

vi.mock('../src/services/db-queries.js', () => ({
  prisma: () => ({
    observabilityEvent: {
      create: createObsMock,
      createMany: vi.fn().mockRejectedValue(new Error('db_down')),
      findMany: findManyObsMock,
    },
    bilibiliCredential: {
      findFirst: vi.fn().mockResolvedValue({ name: 'persona-redis' }),
    },
  }),
}));

vi.mock('../src/services/bilibili-runtime-config.js', () => ({
  loadBilibiliRuntimeConfig: loadConfigMock,
  getActivePersonaName: vi.fn().mockResolvedValue('persona-redis'),
}));

vi.mock('../src/services/bilibili-client.js', () => ({
  probeBilibiliAuth: probeAuthMock,
  postReply: vi.fn(),
}));

import {
  __resetSharedRuntimeStoreForTest,
  setSharedRuntimeStoreForTest,
  type SharedRuntimeStore,
} from '../src/lib/shared-runtime-state.js';
import {
  __resetObservabilityBufferForTest,
  flushObservabilityBuffer,
  getSharedObservabilityDropCount,
  isSharedDropCountThresholdExceeded,
  recordObservabilityEvent,
} from '../src/services/observability.js';
import {
  __resetBackoffMapForTest,
  applyBackoff,
  isPersonaInBackoff,
  isPersonaInBackoffShared,
} from '../src/services/backoff-decision.js';
import {
  __resetCircuitBreakersForTest,
  isCircuitBreakerOpen,
  isCircuitBreakerOpenShared,
  recordFailure,
  recordSuccess,
} from '../src/services/publisher-breaker.js';
import {
  __resetProbeSchedulerForTest,
  isAuthProbeHealthy,
  isAuthProbeHealthyShared,
  probeBilibiliAuthScheduler,
} from '../src/services/probe-scheduler.js';
import {
  getPlatformControlState,
  hydratePlatformControlStateFromSharedStore,
  resetPlatformControlState,
  setPlatformControlState,
} from '../src/platforms/control-state.js';

function createMemorySharedStore(): {
  store: SharedRuntimeStore;
  data: Map<string, { value: string; expiresAt: number | null }>;
} {
  const data = new Map<string, { value: string; expiresAt: number | null }>();
  const readLive = (key: string): string | null => {
    const entry = data.get(key);
    if (!entry) return null;
    if (entry.expiresAt !== null && entry.expiresAt <= Date.now()) {
      data.delete(key);
      return null;
    }
    return entry.value;
  };
  const store: SharedRuntimeStore = {
    async get(key) {
      return readLive(key);
    },
    async set(key, value, ttlMs) {
      data.set(key, {
        value,
        expiresAt: ttlMs && ttlMs > 0 ? Date.now() + ttlMs : null,
      });
    },
    async del(key) {
      data.delete(key);
    },
    async incrBy(key, delta, ttlMs) {
      const cur = Number.parseInt(readLive(key) ?? '0', 10) || 0;
      const next = cur + delta;
      data.set(key, {
        value: String(next),
        expiresAt: ttlMs && ttlMs > 0 ? Date.now() + ttlMs : null,
      });
      return next;
    },
  };
  return { store, data };
}

describe('ISS-002 cross-process Redis shared runtime state', () => {
  const envBackup = {
    BILIBILI_ENABLED: process.env.BILIBILI_ENABLED,
    COMPLIANCE_MODE: process.env.COMPLIANCE_MODE,
    PLATFORM_CONTROL_STATE_FILE: process.env.PLATFORM_CONTROL_STATE_FILE,
  };
  let tempDir: string;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'shared-runtime-state-'));
    process.env.PLATFORM_CONTROL_STATE_FILE = join(tempDir, 'control-state.json');
    process.env.BILIBILI_ENABLED = 'true';
    process.env.COMPLIANCE_MODE = 'off';
    __resetSharedRuntimeStoreForTest();
    __resetObservabilityBufferForTest();
    __resetBackoffMapForTest();
    __resetCircuitBreakersForTest();
    __resetProbeSchedulerForTest();
    resetPlatformControlState();
    createObsMock.mockClear();
    loadConfigMock.mockReset();
    probeAuthMock.mockReset();
  });

  afterEach(() => {
    __resetSharedRuntimeStoreForTest();
    __resetObservabilityBufferForTest();
    __resetBackoffMapForTest();
    __resetCircuitBreakersForTest();
    __resetProbeSchedulerForTest();
    resetPlatformControlState();
    process.env.BILIBILI_ENABLED = envBackup.BILIBILI_ENABLED;
    process.env.COMPLIANCE_MODE = envBackup.COMPLIANCE_MODE;
    process.env.PLATFORM_CONTROL_STATE_FILE = envBackup.PLATFORM_CONTROL_STATE_FILE;
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('syncs observability dropCount across processes so API readiness sees Worker drops', async () => {
    const { store } = createMemorySharedStore();
    setSharedRuntimeStoreForTest(store);

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

    // Simulate Worker flushing to a down DB (105 dropped events across flush failure).
    for (let i = 0; i < 105; i++) {
      await recordObservabilityEvent({ event_type: 'test_evt', trace_id: `t-${i}` });
    }
    await flushObservabilityBuffer();
    await new Promise((r) => setTimeout(r, 10));

    // Simulate separate API process with fresh local memory (dropCount = 0).
    __resetObservabilityBufferForTest();

    expect(await getSharedObservabilityDropCount()).toBeGreaterThanOrEqual(105);
    expect(await isSharedDropCountThresholdExceeded()).toBe(true);

    warnSpy.mockRestore();
    logSpy.mockRestore();
  });

  it('syncs per-persona backoff across processes', async () => {
    const { store } = createMemorySharedStore();
    setSharedRuntimeStoreForTest(store);

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

    // Worker applies -352 behavior_anomaly backoff
    await applyBackoff('persona-redis', 'behavior_anomaly', 'trace-backoff');

    // Simulate separate API process with empty local backoff map
    __resetBackoffMapForTest();
    expect(isPersonaInBackoff('persona-redis')).toBe(false);

    // Cross-process shared check detects active Redis backoff and hydrates local map
    expect(await isPersonaInBackoffShared('persona-redis')).toBe(true);
    expect(isPersonaInBackoff('persona-redis')).toBe(true);

    warnSpy.mockRestore();
    logSpy.mockRestore();
  });

  it('syncs per-platform circuit breaker open and close transitions across processes', async () => {
    const { store } = createMemorySharedStore();
    setSharedRuntimeStoreForTest(store);

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

    // Worker trips circuit breaker after 3 failures
    recordFailure('douyin');
    recordFailure('douyin');
    recordFailure('douyin');
    await new Promise((r) => setTimeout(r, 10));

    // Simulate separate API process with fresh local breaker map
    __resetCircuitBreakersForTest();
    expect(isCircuitBreakerOpen('douyin')).toBe(false);
    expect(await isCircuitBreakerOpenShared('douyin')).toBe(true);

    // Recovery deletes shared breaker key
    recordSuccess('douyin');
    await new Promise((r) => setTimeout(r, 10));
    __resetCircuitBreakersForTest();
    expect(await isCircuitBreakerOpenShared('douyin')).toBe(false);

    warnSpy.mockRestore();
    logSpy.mockRestore();
  });

  it('syncs auth probe health and platform control overrides across processes', async () => {
    const { store } = createMemorySharedStore();
    setSharedRuntimeStoreForTest(store);

    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

    // Worker probe sees account logged out
    loadConfigMock.mockResolvedValue({ credentialName: 'persona-redis' });
    probeAuthMock.mockResolvedValue({ ok: false, reason: 'not_logged_in' });
    await probeBilibiliAuthScheduler();
    await new Promise((r) => setTimeout(r, 10));

    // Separate API process starts with default healthy local state
    __resetProbeSchedulerForTest();
    expect(isAuthProbeHealthy()).toBe(true);
    expect(await isAuthProbeHealthyShared()).toBe(false);
    expect(isAuthProbeHealthy()).toBe(false);

    // API writes platform control state override; Worker hydrates it from Redis
    setPlatformControlState('qq', { enabled: false, updatedAt: '2026-12-09T12:00:00.000Z' });
    await new Promise((r) => setTimeout(r, 10));

    // Switch local file path to simulate a different container without the local file
    process.env.PLATFORM_CONTROL_STATE_FILE = join(tempDir, 'other-container.json');
    await store.set(
      'bili-pet:runtime:control:platform_overrides',
      JSON.stringify({
        qq: { enabled: false, stage: 'paused', updatedAt: '2026-12-09T12:00:01.000Z' },
      }),
    );
    await hydratePlatformControlStateFromSharedStore();
    expect(getPlatformControlState('qq')).toMatchObject({
      enabled: false,
      stage: 'paused',
    });

    errorSpy.mockRestore();
    logSpy.mockRestore();
  });
});
