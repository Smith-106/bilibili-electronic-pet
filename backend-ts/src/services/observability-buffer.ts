/**
 * Bounded in-memory batch buffer & periodic flusher for observability events (W2-02).
 *
 * Restores true batching (F4-1-10): `pushToBuffer()` only triggers an immediate flush
 * when the buffer reaches `OBSERVABILITY_FLUSH_BATCH_SIZE` (128); smaller batches are
 * persisted on the 5-second `flushTimer` or on explicit `flushObservabilityBuffer()` /
 * `drainObservabilityBuffer()` calls.
 */

import { parseEnvInt } from '../lib/env-parse.js';
import { createLogger } from '../lib/logger.js';
import { prisma as getPrisma } from './db-queries.js';
import {
  DROP_COUNT_THRESHOLD,
  getObservabilityDropCount,
  isDropCountThresholdExceeded,
  recordDrop,
} from './observability-drop-tracker.js';

const log = createLogger('observability');

/**
 * Memory-bounded buffer capacity for observability events.
 * F1 (Free): tunable via OBSERVABILITY_BUFFER_CAPACITY env (default 4096).
 * Overflow drops incoming events and increments dropCount.
 *
 * Exported for tests that need the resolved capacity (env-driven, evaluated at
 * module load). Mutating the env after import does NOT retroactively resize
 * the running buffer.
 */
export const OBSERVABILITY_BUFFER_CAPACITY = parseEnvInt(
  process.env.OBSERVABILITY_BUFFER_CAPACITY,
  4096,
  1,
  1_000_000,
);

/** Flush batch size for background createMany writes. */
export const OBSERVABILITY_FLUSH_BATCH_SIZE = 128;

/** Background flush interval (ms). */
export const OBSERVABILITY_FLUSH_INTERVAL_MS = 5000;

/** Drop-count alert interval (ms). */
export const DROP_COUNT_ALERT_INTERVAL_MS = 30_000;

export type BufferedObservabilityEvent = {
  event_type: string;
  trace_id: string;
  comment_id: string | null;
  job_id: number | null;
  status: string | null;
  duration_ms: number | null;
  event_metadata: string;
};

type DropCountAlertEmitter = (count: number, threshold: number) => void;

const eventBuffer: BufferedObservabilityEvent[] = [];
let flushInFlight = false;
let activeFlushPromise: Promise<void> | null = null;
let flushTimer: NodeJS.Timeout | null = null;
let dropCountAlertTimer: NodeJS.Timeout | null = null;
let dropCountAlertEmitter: DropCountAlertEmitter | null = null;

export function setDropCountAlertEmitter(emitter: DropCountAlertEmitter): void {
  dropCountAlertEmitter = emitter;
}

export function getObservabilityBufferSize(): number {
  return eventBuffer.length;
}

export function scheduleBackgroundFlush(): void {
  if (flushTimer) {
    return;
  }
  flushTimer = setInterval(() => {
    void flushObservabilityBuffer().catch((error: unknown) => {
      recordDrop(1);
      log.warn('observability_background_flush_failed', {
        error: error instanceof Error ? error.message : String(error),
      });
    });
  }, OBSERVABILITY_FLUSH_INTERVAL_MS);
  if (typeof flushTimer.unref === 'function') {
    flushTimer.unref();
  }
}

/**
 * Schedule a periodic drop-count alert. When drop_count crosses DROP_COUNT_THRESHOLD,
 * an ObservabilityEvent {event_type:'observability_drop_count', metadata:{count}}
 * is emitted via the normal observation buffer path so overflow stays visible.
 */
export function scheduleDropCountAlert(): void {
  if (dropCountAlertTimer) {
    return;
  }
  dropCountAlertTimer = setInterval(() => {
    if (!isDropCountThresholdExceeded()) {
      return;
    }
    const count = getObservabilityDropCount();
    dropCountAlertEmitter?.(count, DROP_COUNT_THRESHOLD);
  }, DROP_COUNT_ALERT_INTERVAL_MS);
  if (typeof dropCountAlertTimer.unref === 'function') {
    dropCountAlertTimer.unref();
  }
}

/**
 * Flush buffered observability events to the database via createMany.
 * Exported for test synchronization and readiness probes.
 *
 * On flush failure, the entire spliced batch is counted as dropped
 * (dropCount += batch.length) so readiness reflects real loss (ISS-003).
 */
export async function flushObservabilityBuffer(): Promise<void> {
  if (flushInFlight || eventBuffer.length === 0) {
    return;
  }
  flushInFlight = true;
  const batch = eventBuffer.splice(0, OBSERVABILITY_FLUSH_BATCH_SIZE);
  const run = (async () => {
    try {
      const prisma = getPrisma();
      await prisma.observabilityEvent.createMany({ data: batch });
    } catch (error: unknown) {
      recordDrop(batch.length);
      scheduleDropCountAlert();
      log.warn('observability_flush_failed', {
        dropped: batch.length,
        error: error instanceof Error ? error.message : String(error),
      });
    } finally {
      flushInFlight = false;
      activeFlushPromise = null;
    }
  })();
  activeFlushPromise = run;
  await run;
}

/**
 * Drain all buffered observability events during graceful shutdown.
 * Clears both background flush and drop-count alert timers and flushes remaining batches.
 * Safe no-op when buffer is empty (does not touch Prisma).
 */
export async function drainObservabilityBuffer(maxBatches = 32): Promise<void> {
  if (flushTimer) {
    clearInterval(flushTimer);
    flushTimer = null;
  }
  if (dropCountAlertTimer) {
    clearInterval(dropCountAlertTimer);
    dropCountAlertTimer = null;
  }
  if (activeFlushPromise) {
    await activeFlushPromise;
  }
  for (let i = 0; i < maxBatches && eventBuffer.length > 0; i++) {
    const before = eventBuffer.length;
    await flushObservabilityBuffer();
    if (eventBuffer.length >= before) {
      break;
    }
  }
}

export function pushToBuffer(event: BufferedObservabilityEvent): void {
  if (eventBuffer.length >= OBSERVABILITY_BUFFER_CAPACITY) {
    recordDrop(1);
    scheduleDropCountAlert();
    return;
  }
  eventBuffer.push(event);
  // W2-02 (F4-1-10): Only flush immediately once a full batch (128 rows) accumulates;
  // smaller batches are flushed on the 5s background interval or explicit drain/flush.
  if (eventBuffer.length >= OBSERVABILITY_FLUSH_BATCH_SIZE) {
    void flushObservabilityBuffer().catch((error: unknown) => {
      recordDrop(1);
      scheduleDropCountAlert();
      log.warn('observability_flush_unexpected_error', {
        error: error instanceof Error ? error.message : String(error),
      });
    });
  }
  scheduleBackgroundFlush();
}

export function resetObservabilityBufferStateForTest(): void {
  eventBuffer.length = 0;
  flushInFlight = false;
  activeFlushPromise = null;
  if (flushTimer) {
    clearInterval(flushTimer);
    flushTimer = null;
  }
  if (dropCountAlertTimer) {
    clearInterval(dropCountAlertTimer);
    dropCountAlertTimer = null;
  }
}
