import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  OBSERVABILITY_BUFFER_CAPACITY,
  OBSERVABILITY_FLUSH_BATCH_SIZE,
  OBSERVABILITY_FLUSH_INTERVAL_MS,
  __resetObservabilityBufferForTest,
  drainObservabilityBuffer,
  ensureTraceId,
  flushObservabilityBuffer,
  getObservabilityBufferSize,
  getObservabilityDropCount,
  getSharedObservabilityDropCount,
  recordAntiriskSignal,
  recordObservabilityEvent,
  resetObservabilityDropWindow,
} from '../src/services/observability.js';
import {
  __resetSharedRuntimeStoreForTest,
  setSharedRuntimeStoreForTest,
} from '../src/lib/shared-runtime-state.js';

const trackedEnvKeys = ['OBSERVABILITY_DROP_WINDOW_SECONDS'] as const;
const originalTrackedEnv = Object.fromEntries(trackedEnvKeys.map((key) => [key, process.env[key]])) as Record<
  (typeof trackedEnvKeys)[number],
  string | undefined
>;

const mockPrisma = vi.hoisted(() => ({
  observabilityEvent: {
    createMany: vi.fn(),
    create: vi.fn(),
  },
}));

vi.mock('../src/services/db-queries.js', () => ({
  prisma: () => mockPrisma,
}));

beforeEach(() => {
  __resetObservabilityBufferForTest();
  mockPrisma.observabilityEvent.createMany.mockReset();
  mockPrisma.observabilityEvent.createMany.mockResolvedValue({ count: 0 });
  mockPrisma.observabilityEvent.create.mockReset();
  mockPrisma.observabilityEvent.create.mockResolvedValue({});
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  for (const key of trackedEnvKeys) {
    if (originalTrackedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = originalTrackedEnv[key];
  }
  __resetSharedRuntimeStoreForTest();
  __resetObservabilityBufferForTest();
});

describe('ensureTraceId', () => {
  it('uses crypto.randomUUID (no Math.random) for generated trace ids', () => {
    const mathSpy = vi.spyOn(Math, 'random');
    const id = ensureTraceId();
    expect(mathSpy).not.toHaveBeenCalled();
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it('preserves a caller-provided trimmed trace id', () => {
    expect(ensureTraceId('  abc-123  ')).toBe('abc-123');
  });

  it('generates distinct ids across calls', () => {
    const a = ensureTraceId();
    const b = ensureTraceId();
    expect(a).not.toBe(b);
  });
});

describe('recordObservabilityEvent drop_count', () => {
  it('increments drop_count when buffer capacity is exceeded', () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    // Force createMany to reject so microtask flushes fail and the buffer accumulates
    // rather than draining synchronously.
    mockPrisma.observabilityEvent.createMany.mockRejectedValue(new Error('db_down'));

    // Fire-and-forget: do NOT await. The first OBSERVABILITY_FLUSH_BATCH_SIZE (128)
    // events splice out synchronously into the in-flight batch, so pushing
    // OBSERVABILITY_BUFFER_CAPACITY + OBSERVABILITY_FLUSH_BATCH_SIZE + overflowCount
    // saturates the remaining buffer synchronously and triggers overflow drops.
    const overflowCount = 5;
    for (let i = 0; i < OBSERVABILITY_BUFFER_CAPACITY + OBSERVABILITY_FLUSH_BATCH_SIZE + overflowCount; i++) {
      void recordObservabilityEvent({
        event_type: 'overflow_probe',
        trace_id: `trace-${i}`,
      });
    }

    // Overflow pushes (beyond capacity) are dropped synchronously and counted via drop_count.
    // We assert the count is non-zero (overflow detected) rather than an exact number,
    // since concurrent microtask flush failures also contribute to drop_count.
    expect(getObservabilityDropCount()).toBeGreaterThan(0);
  });

  it('keeps drop_count at zero on healthy batched flush path (W2-02)', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);

    await recordObservabilityEvent({
      event_type: 'healthy',
      trace_id: 'trace-healthy-1',
    });

    // Sub-batch (<128) events must stay buffered until the 5s timer or explicit flush.
    expect(mockPrisma.observabilityEvent.createMany).not.toHaveBeenCalled();
    expect(getObservabilityBufferSize()).toBe(1);

    await flushObservabilityBuffer();

    expect(mockPrisma.observabilityEvent.createMany).toHaveBeenCalledTimes(1);
    expect(getObservabilityBufferSize()).toBe(0);
    expect(getObservabilityDropCount()).toBe(0);
  });

  it('batches <128 events until 5s timer fires and flushes immediately at batch size 128 (W2-02)', async () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'log').mockImplementation(() => undefined);

    for (let i = 0; i < 5; i += 1) {
      await recordObservabilityEvent({
        event_type: 'batched_event',
        trace_id: `trace-batch-${i}`,
      });
    }
    expect(mockPrisma.observabilityEvent.createMany).not.toHaveBeenCalled();
    expect(getObservabilityBufferSize()).toBe(5);

    await vi.advanceTimersByTimeAsync(OBSERVABILITY_FLUSH_INTERVAL_MS);
    expect(mockPrisma.observabilityEvent.createMany).toHaveBeenCalledTimes(1);
    expect(mockPrisma.observabilityEvent.createMany.mock.calls[0]?.[0]?.data).toHaveLength(5);

    // Pushing OBSERVABILITY_FLUSH_BATCH_SIZE (128) events triggers an immediate flush without waiting for 5s timer.
    for (let i = 0; i < OBSERVABILITY_FLUSH_BATCH_SIZE; i += 1) {
      await recordObservabilityEvent({
        event_type: 'threshold_batch',
        trace_id: `trace-full-${i}`,
      });
    }
    await Promise.resolve();
    expect(mockPrisma.observabilityEvent.createMany).toHaveBeenCalledTimes(2);
    expect(mockPrisma.observabilityEvent.createMany.mock.calls[1]?.[0]?.data).toHaveLength(
      OBSERVABILITY_FLUSH_BATCH_SIZE,
    );
  });

  it('drainObservabilityBuffer flushes all pending rows and clears both flush and alert timers (W2-02)', async () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);

    // Start both flushTimer and dropCountAlertTimer
    mockPrisma.observabilityEvent.create.mockRejectedValueOnce(new Error('db_down'));
    await recordAntiriskSignal({
      event_type: 'antirisk_signal_detected',
      trace_id: 'trace-drain-alert',
      error_subclass: 'behavior_anomaly',
    });
    await recordObservabilityEvent({
      event_type: 'drain_probe',
      trace_id: 'trace-drain-1',
    });
    expect(getObservabilityBufferSize()).toBe(1);

    await drainObservabilityBuffer();
    expect(getObservabilityBufferSize()).toBe(0);
    expect(mockPrisma.observabilityEvent.createMany).toHaveBeenCalledTimes(1);

    // Advancing timers well past 5s + 30s must NOT trigger cleared intervals
    mockPrisma.observabilityEvent.createMany.mockClear();
    await vi.advanceTimersByTimeAsync(65_000);
    expect(mockPrisma.observabilityEvent.createMany).not.toHaveBeenCalled();
  });

  it('increments drop_count on flush failure without bare console.error catch', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    mockPrisma.observabilityEvent.createMany.mockRejectedValueOnce(new Error('flush_down'));

    await recordObservabilityEvent({
      event_type: 'flush_fail',
      trace_id: 'trace-flush-fail',
    });

    await flushObservabilityBuffer();
    expect(getObservabilityDropCount()).toBe(1);
  });
});

describe('drop_count threshold alert (TASK-004)', () => {
  // Dynamic import with stubbed env so DROP_COUNT_THRESHOLD / BUFFER_CAPACITY are
  // evaluated at module load with small test values. The static import above keeps
  // the default 4096/100 constants and must NOT be affected by these stubs.
  async function loadWithThreshold(threshold: string, capacity: string) {
    vi.resetModules();
    vi.stubEnv('OBSERVABILITY_DROP_COUNT_THRESHOLD', threshold);
    vi.stubEnv('OBSERVABILITY_BUFFER_CAPACITY', capacity);
    const mod = await import('../src/services/observability.js');
    mod.__resetObservabilityBufferForTest();
    return mod;
  }

  it('isDropCountThresholdExceeded flips true once drop_count reaches the threshold', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    // recordAntiriskSignal catches prisma.create rejection and increments drop_count
    // deterministically (synchronous await path), giving us precise control over the
    // count without depending on buffer-overflow microtask timing.
    mockPrisma.observabilityEvent.create.mockRejectedValue(new Error('db_down'));

    const mod = await loadWithThreshold('2', '2');

    expect(mod.isDropCountThresholdExceeded()).toBe(false);

    await mod.recordAntiriskSignal({
      event_type: 'antirisk_signal_detected',
      trace_id: 'trace-1',
      error_subclass: 'behavior_anomaly',
    });
    // drop_count = 1, threshold = 2 → not yet exceeded.
    expect(mod.getObservabilityDropCount()).toBe(1);
    expect(mod.isDropCountThresholdExceeded()).toBe(false);

    await mod.recordAntiriskSignal({
      event_type: 'antirisk_signal_detected',
      trace_id: 'trace-2',
      error_subclass: 'rate_limit',
    });
    // drop_count = 2 >= threshold(2) → exceeded.
    expect(mod.getObservabilityDropCount()).toBe(2);
    expect(mod.isDropCountThresholdExceeded()).toBe(true);
  });

  it('emits an observability_drop_count event via the buffer path when threshold is breached', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    // Drive drop_count past the threshold via the antirisk-reject path (deterministic).
    mockPrisma.observabilityEvent.create.mockRejectedValue(new Error('db_down'));

    // Fake timers BEFORE module load so the setInterval registered by
    // scheduleDropCountAlert is owned by the fake timer system and can be advanced.
    vi.useFakeTimers();
    const mod = await loadWithThreshold('2', '2');

    for (let i = 0; i < 2; i += 1) {
      await mod.recordAntiriskSignal({
        event_type: 'antirisk_signal_detected',
        trace_id: `trace-${i}`,
        error_subclass: 'behavior_anomaly',
      });
    }
    expect(mod.getObservabilityDropCount()).toBe(2);
    expect(mod.isDropCountThresholdExceeded()).toBe(true);

    // Switch createMany to a healthy path so the alert event (emitted via the normal
    // observation buffer) actually reaches createMany when the timer fires.
    mockPrisma.observabilityEvent.createMany.mockReset();
    mockPrisma.observabilityEvent.createMany.mockResolvedValue({ count: 0 });

    // Advance past the 30s alert interval + 5s batch flush timer. The alert timer emits
    // recordObservabilityEvent({event_type:'observability_drop_count'}) into the buffer,
    // and the 5s flush timer persists it via createMany.
    await vi.advanceTimersByTimeAsync(36_000);
    const calls = mockPrisma.observabilityEvent.createMany.mock.calls;
    const dropAlertCall = calls.find((batch) =>
      batch[0].data.some(
        (row: { event_type: string }) => row.event_type === 'observability_drop_count',
      ),
    );
    expect(dropAlertCall).toBeDefined();
  });
});

describe('recordAntiriskSignal DB-reject containment (TASK-004 fail-closed propagation)', () => {
  it('catches prisma.create rejection, increments drop_count, and does NOT reject', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    mockPrisma.observabilityEvent.create.mockRejectedValueOnce(new Error('db_down'));

    // The await must NOT throw — containment means no unhandledRejection escapes
    // into publisher.ts's enclosing catch block.
    await expect(
      recordAntiriskSignal({
        event_type: 'antirisk_signal_detected',
        trace_id: 'trace-antirisk-1',
        error_subclass: 'behavior_anomaly',
        metadata: { platform: 'bilibili', error_message: '-352' },
      }),
    ).resolves.toBeUndefined();

    // The lost signal is accounted into drop_count (same channel as buffer overflow),
    // so the readiness drop_count blocker (TASK-005) can flag red.
    expect(getObservabilityDropCount()).toBe(1);
  });

  it('always emits an immediate critical alert log on single antirisk signal write failure without waiting for 100 drops (W1-02)', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    mockPrisma.observabilityEvent.create.mockRejectedValueOnce(new Error('sqlite_locked'));

    await recordAntiriskSignal({
      event_type: 'antirisk_signal_detected',
      trace_id: 'trace-immediate-alert',
      error_subclass: 'behavior_anomaly',
      persona_id: 'persona-alert',
    });

    expect(getObservabilityDropCount()).toBe(1);
    expect(errorSpy).toHaveBeenCalledTimes(1);
    const parsed = JSON.parse(String(errorSpy.mock.calls[0][0])) as Record<string, unknown>;
    expect(parsed.message).toBe('antirisk_signal_persist_failed');
    expect(parsed.alert).toBe(true);
    expect(parsed.severity).toBe('critical');
    expect(parsed.drop_count).toBe(1);
  });
});

describe('bounded rolling drop window & audited reset (W1-02)', () => {
  it('expires ancient drops after OBSERVABILITY_DROP_WINDOW_SECONDS without relaxing SC4 drop_count===0', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-09T00:00:00.000Z'));
    process.env.OBSERVABILITY_DROP_WINDOW_SECONDS = '60';
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    mockPrisma.observabilityEvent.create.mockRejectedValueOnce(new Error('transient_db_blip'));

    await recordAntiriskSignal({
      event_type: 'antirisk_signal_detected',
      trace_id: 'trace-window-1',
      error_subclass: 'rate_limit',
    });
    expect(getObservabilityDropCount()).toBe(1);

    // Still active at +59s (fail-closed preserved)
    vi.advanceTimersByTime(59_000);
    expect(getObservabilityDropCount()).toBe(1);

    // Naturally expires once rolling window passes (>= 60s)
    vi.advanceTimersByTime(2_000);
    expect(getObservabilityDropCount()).toBe(0);
  });

  it('clears local and shared drop counters with an audited warning log via resetObservabilityDropWindow', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    const backing = new Map<string, string>();
    setSharedRuntimeStoreForTest({
      async get(key) {
        return backing.get(key) ?? null;
      },
      async set(key, value) {
        backing.set(key, value);
      },
      async del(key) {
        backing.delete(key);
      },
      async incrBy(key, delta) {
        const next = Number.parseInt(backing.get(key) ?? '0', 10) + delta;
        backing.set(key, String(next));
        return next;
      },
    });

    mockPrisma.observabilityEvent.create.mockRejectedValueOnce(new Error('db_down'));
    await recordAntiriskSignal({
      event_type: 'antirisk_signal_detected',
      trace_id: 'trace-reset-1',
      error_subclass: 'behavior_anomaly',
    });
    await Promise.resolve();

    expect(getObservabilityDropCount()).toBe(1);
    expect(await getSharedObservabilityDropCount()).toBe(1);

    const audit = await resetObservabilityDropWindow('post_incident_recovery');
    expect(audit.previous_local_drop_count).toBe(1);
    expect(audit.reason).toBe('post_incident_recovery');
    expect(getObservabilityDropCount()).toBe(0);
    expect(await getSharedObservabilityDropCount()).toBe(0);
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('observability_drop_window_reset'));
  });
});
