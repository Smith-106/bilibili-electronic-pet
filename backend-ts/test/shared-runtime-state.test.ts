import { EventEmitter } from 'node:events';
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
  __setRedisClientFactoryForTest,
  getSharedValue,
  incrSharedCounter,
  setSharedRuntimeStoreForTest,
  setSharedValue,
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
  FAILURE_WINDOW_TTL_MS,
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
    SHARED_RUNTIME_STATE_REDIS_ENABLED: process.env.SHARED_RUNTIME_STATE_REDIS_ENABLED,
    PUBLISHER_CIRCUIT_BREAKER_ENABLED: process.env.PUBLISHER_CIRCUIT_BREAKER_ENABLED,
    PUBLISHER_CIRCUIT_FAILURE_THRESHOLD: process.env.PUBLISHER_CIRCUIT_FAILURE_THRESHOLD,
    PUBLISHER_CIRCUIT_OPEN_SECONDS: process.env.PUBLISHER_CIRCUIT_OPEN_SECONDS,
  };
  let tempDir: string;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'shared-runtime-state-'));
    process.env.PLATFORM_CONTROL_STATE_FILE = join(tempDir, 'control-state.json');
    process.env.BILIBILI_ENABLED = 'true';
    process.env.COMPLIANCE_MODE = 'off';
    delete process.env.SHARED_RUNTIME_STATE_REDIS_ENABLED;
    delete process.env.PUBLISHER_CIRCUIT_BREAKER_ENABLED;
    delete process.env.PUBLISHER_CIRCUIT_FAILURE_THRESHOLD;
    delete process.env.PUBLISHER_CIRCUIT_OPEN_SECONDS;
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
    vi.restoreAllMocks();
    __resetSharedRuntimeStoreForTest();
    __resetObservabilityBufferForTest();
    __resetBackoffMapForTest();
    __resetCircuitBreakersForTest();
    __resetProbeSchedulerForTest();
    resetPlatformControlState();
    for (const [key, value] of Object.entries(envBackup)) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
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

  it('coalesces concurrent cold-start Redis connects into a single client and recovers cleanly on end/close (W1-01)', async () => {
    process.env.SHARED_RUNTIME_STATE_REDIS_ENABLED = 'true';
    const backing = new Map<string, string>();
    const createdClients: Array<
      EventEmitter & {
        status: string;
        connect: ReturnType<typeof vi.fn>;
        disconnect: ReturnType<typeof vi.fn>;
        quit: ReturnType<typeof vi.fn>;
        get: ReturnType<typeof vi.fn>;
        set: ReturnType<typeof vi.fn>;
        del: ReturnType<typeof vi.fn>;
        incrby: ReturnType<typeof vi.fn>;
        pexpire: ReturnType<typeof vi.fn>;
      }
    > = [];

    const createFakeRedisClient = () => {
      const emitter = new EventEmitter() as (typeof createdClients)[number];
      emitter.status = 'wait';
      emitter.connect = vi.fn(async () => {
        emitter.status = 'connecting';
        await new Promise((r) => setTimeout(r, 15));
        emitter.status = 'ready';
      });
      emitter.disconnect = vi.fn(() => {
        emitter.status = 'end';
      });
      emitter.quit = vi.fn(async () => {
        emitter.status = 'end';
        return 'OK';
      });
      emitter.get = vi.fn(async (key: string) => {
        if (emitter.status !== 'ready') throw new Error('offline queue disabled');
        return backing.get(key) ?? null;
      });
      emitter.set = vi.fn(async (key: string, value: string) => {
        if (emitter.status !== 'ready') throw new Error('offline queue disabled');
        backing.set(key, value);
        return 'OK';
      });
      emitter.del = vi.fn(async (key: string) => {
        if (emitter.status !== 'ready') throw new Error('offline queue disabled');
        backing.delete(key);
        return 1;
      });
      emitter.incrby = vi.fn(async (key: string, delta: number) => {
        if (emitter.status !== 'ready') throw new Error('offline queue disabled');
        const next = (Number.parseInt(backing.get(key) ?? '0', 10) || 0) + delta;
        backing.set(key, String(next));
        return next;
      });
      emitter.pexpire = vi.fn(async () => 1);
      createdClients.push(emitter);
      return emitter;
    };

    __setRedisClientFactoryForTest(() => createFakeRedisClient() as never);

    // 1. Concurrent cold-start calls share ONE Redis client and ONE connect() call.
    const [r1, r2, r3, c1] = await Promise.all([
      setSharedValue('boot:k1', 'v1'),
      setSharedValue('boot:k2', 'v2'),
      getSharedValue('boot:missing'),
      incrSharedCounter('boot:counter', 1, 5000),
    ]);
    expect(r1).toBeUndefined();
    expect(r2).toBeUndefined();
    expect(r3).toBeNull();
    expect(c1).toBe(1);
    expect(createdClients).toHaveLength(1);
    expect(createdClients[0].connect).toHaveBeenCalledTimes(1);
    expect(createdClients[0].disconnect).not.toHaveBeenCalled();

    // 2. Clean TCP 'end' event clears zombie reference so next call creates a fresh client.
    createdClients[0].status = 'end';
    createdClients[0].emit('end');
    expect(await getSharedValue('boot:k1')).toBe('v1');
    expect(createdClients).toHaveLength(2);
    expect(createdClients[1].connect).toHaveBeenCalledTimes(1);

    // 3. Clean 'close' event also clears cached reference so reconnect creates a fresh client.
    createdClients[1].status = 'close';
    createdClients[1].emit('close');
    expect(await getSharedValue('boot:k2')).toBe('v2');
    expect(createdClients).toHaveLength(3);
  });

  it('accumulates cross-process failures atomically, prevents peer clobbering, propagates remote recovery, and decays local failures (W1-01)', async () => {
    const { store, data } = createMemorySharedStore();
    setSharedRuntimeStoreForTest(store);

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

    // 1. Cross-process 2 + 1 failure accumulation opens breaker at threshold 3.
    recordFailure('douyin');
    recordFailure('douyin');
    await new Promise((r) => setTimeout(r, 10));
    expect(await isCircuitBreakerOpenShared('douyin')).toBe(false);

    // Simulate peer API process with empty local map recording 1 failure (total = 3).
    __resetCircuitBreakersForTest();
    recordFailure('douyin');
    expect(await isCircuitBreakerOpenShared('douyin')).toBe(true);
    expect(data.has('bili-pet:runtime:breaker:douyin:open_until')).toBe(true);

    // 2. A single failure on a fresh peer (even if failure counter key reset) NEVER overwrites open_until.
    data.delete('bili-pet:runtime:breaker:douyin:failures');
    __resetCircuitBreakersForTest();
    recordFailure('douyin');
    await new Promise((r) => setTimeout(r, 10));
    expect(await isCircuitBreakerOpenShared('douyin')).toBe(true);
    // Peer has now hydrated local openUntil (isCircuitBreakerOpen is true).
    expect(isCircuitBreakerOpen('douyin')).toBe(true);

    // 3. Remote recordSuccess() closure propagates immediately even while peer holds cached local openUntil.
    await store.del('bili-pet:runtime:breaker:douyin:open_until');
    await store.del('bili-pet:runtime:breaker:douyin:failures');
    expect(await isCircuitBreakerOpenShared('douyin')).toBe(false);
    expect(isCircuitBreakerOpen('douyin')).toBe(false);

    // 4. Local 10-minute sliding failure window decays isolated failures when shared store is unconfigured.
    setSharedRuntimeStoreForTest(null);
    __resetCircuitBreakersForTest();
    const baseNow = Date.parse('2026-12-25T10:00:00.000Z');
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(baseNow);
    recordFailure('qq');
    recordFailure('qq');
    expect(isCircuitBreakerOpen('qq')).toBe(false);
    // Jump past FAILURE_WINDOW_TTL_MS (600_000 ms): local failureCount resets before incrementing.
    nowSpy.mockReturnValue(baseNow + FAILURE_WINDOW_TTL_MS + 1_000);
    recordFailure('qq');
    expect(isCircuitBreakerOpen('qq')).toBe(false);
    expect(await isCircuitBreakerOpenShared('qq')).toBe(false);

    // 5. PUBLISHER_CIRCUIT_BREAKER_ENABLED=false kill-flag disables tripping locally and in Redis.
    setSharedRuntimeStoreForTest(store);
    __resetCircuitBreakersForTest();
    process.env.PUBLISHER_CIRCUIT_BREAKER_ENABLED = 'false';
    for (let i = 0; i < 5; i += 1) {
      recordFailure('kuaishou');
    }
    await new Promise((r) => setTimeout(r, 10));
    expect(isCircuitBreakerOpen('kuaishou')).toBe(false);
    expect(await isCircuitBreakerOpenShared('kuaishou')).toBe(false);
    expect(data.has('bili-pet:runtime:breaker:kuaishou:open_until')).toBe(false);

    nowSpy.mockRestore();
    warnSpy.mockRestore();
    logSpy.mockRestore();
  });
});
