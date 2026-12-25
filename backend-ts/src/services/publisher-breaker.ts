/**
 * Per-platform circuit breaker for the publisher.
 * Extracted from publisher.ts (pure extraction — behavior unchanged).
 */

import { recordObservabilityEvent, ensureTraceId } from './observability.js';
import { parseEnvInt } from '../lib/env-parse.js';
import { createLogger } from '../lib/logger.js';
import {
  deleteSharedValue,
  getSharedValueStatus,
  incrSharedCounter,
  setSharedValue,
} from '../lib/shared-runtime-state.js';

const log = createLogger('publisher-breaker');
export const FAILURE_WINDOW_TTL_MS = 600_000;

function breakerFailuresKey(platform: string): string {
  return `breaker:${platform}:failures`;
}

function breakerOpenUntilKey(platform: string): string {
  return `breaker:${platform}:open_until`;
}

interface CircuitBreaker {
  failureCount: number;
  lastFailureAt: number;
  openUntil: number;
  generation: number;
}

const breakers = new Map<string, CircuitBreaker>();
const pendingSyncByPlatform = new Map<string, Promise<void>>();

function getPlatformBreaker(platform: string): CircuitBreaker {
  let breaker = breakers.get(platform);
  if (!breaker) {
    breaker = { failureCount: 0, lastFailureAt: 0, openUntil: 0, generation: 0 };
    breakers.set(platform, breaker);
  }
  return breaker;
}

function enqueuePlatformSync(platform: string, task: () => Promise<void>): void {
  const previous = pendingSyncByPlatform.get(platform) ?? Promise.resolve();
  const next = previous
    .catch(() => undefined)
    .then(task)
    .catch((error: unknown) => {
      log.warn('circuit_breaker_shared_sync_failed', {
        platform,
        error: error instanceof Error ? error.message : String(error),
      });
    })
    .finally(() => {
      if (pendingSyncByPlatform.get(platform) === next) {
        pendingSyncByPlatform.delete(platform);
      }
    });
  pendingSyncByPlatform.set(platform, next);
}

function emitCircuitBreakerOpen(platform: string, openSeconds: number, failureCount: number): void {
  // H7 fix: circuit-breaker OPEN stdout-only 无 ObservabilityEvent 无 gate — 加 fire-and-forget
  // event 使 breaker 翻红可追溯 (平台级非 job 级, trace_id 用 ensureTraceId 占位, 非绑定单 comment).
  void recordObservabilityEvent({
    event_type: 'circuit_breaker_open',
    trace_id: ensureTraceId(),
    status: 'open',
    metadata: {
      platform,
      open_seconds: openSeconds,
      failure_count: failureCount,
    },
  }).catch((error: unknown) => {
    log.warn('circuit_breaker_open_event_record_failed', {
      platform,
      error: error instanceof Error ? error.message : String(error),
    });
  });
  log.warn(
    `[publisher] Circuit breaker OPEN for platform=${platform} for ${openSeconds}s after ${failureCount} failures`,
    { platform, open_seconds: openSeconds, failure_count: failureCount },
  );
}

export function isCircuitBreakerOpen(platform: string): boolean {
  if (!isCircuitBreakerEnabled()) return false;
  const breaker = getPlatformBreaker(platform);
  if (breaker.openUntil > Date.now()) return true;
  return false;
}

/**
 * Cross-process circuit breaker check (ISS-002 / W1-01):
 * When the shared Redis store is configured and responsive, consult Redis FIRST so
 * remote `recordSuccess()` closure propagates immediately across processes (even when
 * local memory still holds a previously hydrated `openUntil`). Falls back to local state
 * only when the shared store is unconfigured or returns unavailable/error.
 */
export async function isCircuitBreakerOpenShared(platform: string): Promise<boolean> {
  if (!isCircuitBreakerEnabled()) return false;

  const pending = pendingSyncByPlatform.get(platform);
  if (pending) {
    await pending;
  }

  const remote = await getSharedValueStatus(breakerOpenUntilKey(platform));
  if (remote.available) {
    const breaker = getPlatformBreaker(platform);
    const parsedOpenUntil = remote.value !== null ? Number(remote.value) : 0;
    if (Number.isFinite(parsedOpenUntil) && parsedOpenUntil > Date.now()) {
      breaker.openUntil = parsedOpenUntil;
      return true;
    }
    if (breaker.openUntil > 0) {
      breaker.openUntil = 0;
      breaker.failureCount = 0;
      breaker.lastFailureAt = 0;
    }
    return false;
  }

  return isCircuitBreakerOpen(platform);
}

export function recordFailure(platform: string): void {
  if (!isCircuitBreakerEnabled()) return;
  const now = Date.now();
  const breaker = getPlatformBreaker(platform);

  // Sliding failure window decay: isolated failures > FAILURE_WINDOW_TTL_MS apart never accumulate.
  if (breaker.lastFailureAt > 0 && now - breaker.lastFailureAt > FAILURE_WINDOW_TTL_MS) {
    breaker.failureCount = 0;
  }
  breaker.failureCount += 1;
  breaker.lastFailureAt = now;

  // Fix-Don't-Hide: parseInt can return NaN on a non-numeric env value (e.g. 'abc' is
  // truthy so the `|| '3'` fallback does not apply), which would make the threshold
  // comparison always false and silently disable the circuit breaker (fail-open).
  // Guard with isFinite — invalid config keeps the documented default.
  const threshold = parseEnvInt(process.env.PUBLISHER_CIRCUIT_FAILURE_THRESHOLD, 3, 1, 100);
  const openSeconds = parseEnvInt(process.env.PUBLISHER_CIRCUIT_OPEN_SECONDS, 30, 1, 3600);
  const localCount = breaker.failureCount;
  const callGeneration = breaker.generation;
  let openedSynchronously = false;

  if (localCount >= threshold) {
    const targetOpenUntil = now + openSeconds * 1000;
    breaker.openUntil = Math.max(breaker.openUntil, targetOpenUntil);
    openedSynchronously = true;
    emitCircuitBreakerOpen(platform, openSeconds, localCount);
  }

  // Separate atomic failure-window counting from open-state lease key so a single peer
  // failure (< threshold) NEVER overwrites or closes an already-open breaker in Redis.
  enqueuePlatformSync(platform, async () => {
    const sharedCount = await incrSharedCounter(breakerFailuresKey(platform), 1, FAILURE_WINDOW_TTL_MS);
    if (breaker.generation !== callGeneration) {
      return;
    }
    const effectiveCount = Math.max(localCount, sharedCount ?? 0);
    if (effectiveCount >= threshold) {
      const openNow = Date.now();
      const targetOpenUntil = openedSynchronously
        ? breaker.openUntil
        : Math.max(breaker.openUntil, openNow + openSeconds * 1000);
      const alreadyOpenLocally = openedSynchronously || breaker.openUntil > openNow;
      breaker.failureCount = Math.max(breaker.failureCount, effectiveCount);
      breaker.openUntil = targetOpenUntil;
      if (!alreadyOpenLocally) {
        emitCircuitBreakerOpen(platform, openSeconds, effectiveCount);
      }
      const ttlMs = Math.max(1000, targetOpenUntil - openNow);
      await setSharedValue(breakerOpenUntilKey(platform), String(targetOpenUntil), ttlMs);
    }
  });
}

export function recordSuccess(platform: string): void {
  const breaker = getPlatformBreaker(platform);
  const wasOpen = breaker.openUntil > 0;
  breaker.generation += 1;
  breaker.failureCount = 0;
  breaker.lastFailureAt = 0;
  breaker.openUntil = 0;

  enqueuePlatformSync(platform, async () => {
    await Promise.all([
      deleteSharedValue(breakerOpenUntilKey(platform)),
      deleteSharedValue(breakerFailuresKey(platform)),
    ]);
  });

  if (wasOpen) {
    void recordObservabilityEvent({
      event_type: 'circuit_breaker_closed',
      trace_id: ensureTraceId(),
      status: 'closed',
      metadata: { platform },
    }).catch((error: unknown) => {
      log.warn('circuit_breaker_closed_event_record_failed', {
        platform,
        error: error instanceof Error ? error.message : String(error),
      });
    });
  }
}

function isCircuitBreakerEnabled(): boolean {
  return process.env.PUBLISHER_CIRCUIT_BREAKER_ENABLED !== 'false';
}

export function __resetCircuitBreakersForTest(): void {
  breakers.clear();
  pendingSyncByPlatform.clear();
}
