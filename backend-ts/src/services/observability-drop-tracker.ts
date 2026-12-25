/**
 * Bounded rolling drop-window tracker and shared Redis drop counter for observability (W1-02 / W2-02).
 * Preserves SC4 `drop_count === 0` fail-closed readiness semantics while letting ancient drops age out.
 */

import { parseEnvInt } from '../lib/env-parse.js';
import { emitStructuredLog } from '../lib/logger.js';
import { deleteSharedValue, getSharedValue, incrSharedCounter } from '../lib/shared-runtime-state.js';

const SHARED_DROP_COUNT_KEY = 'obs:drop_count';
const DEFAULT_DROP_WINDOW_SECONDS = 3600;

/**
 * Drop-count threshold (F2). When getObservabilityDropCount() >= this value,
 * an ObservabilityEvent {event_type:'observability_drop_count'} is emitted
 * periodically via the normal observation buffer path so readiness can flag red.
 */
// Guard (review-odyssey 002): NaN 会让 `dropCount >= NaN` 永真 false → 告警永不触发,
// 且 NaN 进 event_metadata 持久化。统一经 parseEnvInt 施加 [1, 1_000_000] 守护。
export const DROP_COUNT_THRESHOLD = parseEnvInt(
  process.env.OBSERVABILITY_DROP_COUNT_THRESHOLD,
  100,
  1,
  1_000_000,
);

type DropBucket = {
  bucketSec: number;
  count: number;
};

const dropBuckets: DropBucket[] = [];

export function resolveDropWindowSeconds(): number {
  return parseEnvInt(process.env.OBSERVABILITY_DROP_WINDOW_SECONDS, DEFAULT_DROP_WINDOW_SECONDS, 60, 86_400);
}

function pruneDropBuckets(nowMs = Date.now()): void {
  const windowSeconds = resolveDropWindowSeconds();
  const cutoffSec = Math.floor(nowMs / 1000) - windowSeconds;
  while (dropBuckets.length > 0 && dropBuckets[0].bucketSec <= cutoffSec) {
    dropBuckets.shift();
  }
}

export function getLocalWindowDropCount(nowMs = Date.now()): number {
  pruneDropBuckets(nowMs);
  let total = 0;
  for (const bucket of dropBuckets) {
    total += bucket.count;
  }
  return total;
}

export function recordDrop(delta: number): void {
  if (!Number.isFinite(delta) || delta <= 0) {
    return;
  }
  const nowMs = Date.now();
  const nowSec = Math.floor(nowMs / 1000);
  pruneDropBuckets(nowMs);
  const lastBucket = dropBuckets[dropBuckets.length - 1];
  if (lastBucket && lastBucket.bucketSec === nowSec) {
    lastBucket.count += delta;
  } else {
    dropBuckets.push({ bucketSec: nowSec, count: delta });
  }
  const windowTtlMs = resolveDropWindowSeconds() * 1000;
  void incrSharedCounter(SHARED_DROP_COUNT_KEY, delta, windowTtlMs).catch(() => {});
}

/**
 * Current dropped-event count within the bounded rolling window (default 3600s,
 * OBSERVABILITY_DROP_WINDOW_SECONDS). Preserves SC4 `drop_count === 0` fail-closed gate
 * while allowing ancient drops to age out naturally without permanent deadlock.
 */
export function getObservabilityDropCount(): number {
  return getLocalWindowDropCount();
}

/**
 * Whether drop_count has crossed the configured threshold (F2). Readiness route
 * (TASK-005) uses this to flag the antirisk:drop_count_threshold_exceeded blocker
 * red — silent event loss on Redis/DB pressure must surface, not stay hidden.
 */
export function isDropCountThresholdExceeded(): boolean {
  return getObservabilityDropCount() >= DROP_COUNT_THRESHOLD;
}

/**
 * Cross-process drop count combining bounded in-process rolling window and Redis shared counter (ISS-002).
 */
export async function getSharedObservabilityDropCount(): Promise<number> {
  const localCount = getLocalWindowDropCount();
  const raw = await getSharedValue(SHARED_DROP_COUNT_KEY);
  const remote = raw !== null ? Number.parseInt(raw, 10) : 0;
  return Math.max(localCount, Number.isFinite(remote) && remote > 0 ? remote : 0);
}

/**
 * Cross-process drop count threshold check consumed by /readiness (ISS-002).
 */
export async function isSharedDropCountThresholdExceeded(): Promise<boolean> {
  return (await getSharedObservabilityDropCount()) >= DROP_COUNT_THRESHOLD;
}

/**
 * Operator-audited reset for the rolling observability drop window (W1-02).
 * Clears both local rolling buckets and the shared Redis drop counter, emitting
 * a structured audit log so recovery actions remain traceable without relaxing SC4.
 */
export async function resetObservabilityDropWindow(reason: string): Promise<{
  previous_local_drop_count: number;
  reason: string;
  reset_at: string;
}> {
  const normalizedReason = reason.trim() || 'operator_reset';
  const previousLocalDropCount = getLocalWindowDropCount();
  const resetAt = new Date().toISOString();
  dropBuckets.length = 0;
  await deleteSharedValue(SHARED_DROP_COUNT_KEY).catch(() => {});
  emitStructuredLog(
    'warn',
    {
      module: 'observability',
      message: 'observability_drop_window_reset',
      audit: true,
      reason: normalizedReason,
      previous_local_drop_count: previousLocalDropCount,
      reset_at: resetAt,
    },
    'warn',
  );
  return {
    previous_local_drop_count: previousLocalDropCount,
    reason: normalizedReason,
    reset_at: resetAt,
  };
}

export function resetDropBucketsForTest(): void {
  dropBuckets.length = 0;
}
