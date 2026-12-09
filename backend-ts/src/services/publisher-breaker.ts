/**
 * Per-platform circuit breaker for the publisher.
 * Extracted from publisher.ts (pure extraction — behavior unchanged).
 */

import { recordObservabilityEvent, ensureTraceId } from './observability.js';
import { parseEnvInt } from '../lib/env-parse.js';
import { createLogger } from '../lib/logger.js';
import { deleteSharedValue, getSharedJson, setSharedJson } from '../lib/shared-runtime-state.js';

const log = createLogger('publisher-breaker');
const FAILURE_WINDOW_TTL_MS = 600_000;

function breakerSharedKey(platform: string): string {
  return `breaker:${platform}`;
}

interface CircuitBreaker {
  failureCount: number;
  openUntil: number;
}

const breakers = new Map<string, CircuitBreaker>();

function getPlatformBreaker(platform: string): CircuitBreaker {
  let breaker = breakers.get(platform);
  if (!breaker) {
    breaker = { failureCount: 0, openUntil: 0 };
    breakers.set(platform, breaker);
  }
  return breaker;
}

export function isCircuitBreakerOpen(platform: string): boolean {
  if (!isCircuitBreakerEnabled()) return false;
  const breaker = getPlatformBreaker(platform);
  if (breaker.openUntil > Date.now()) return true;
  return false;
}

/**
 * Cross-process circuit breaker check (ISS-002): checks local map first, then
 * falls back to Redis shared store so an open breaker in Worker immediately
 * shields Gateway HTTP (and vice-versa).
 */
export async function isCircuitBreakerOpenShared(platform: string): Promise<boolean> {
  if (!isCircuitBreakerEnabled()) return false;
  if (isCircuitBreakerOpen(platform)) return true;

  const remote = await getSharedJson<CircuitBreaker>(breakerSharedKey(platform));
  if (remote && typeof remote.openUntil === 'number' && remote.openUntil > Date.now()) {
    const breaker = getPlatformBreaker(platform);
    breaker.failureCount = Math.max(breaker.failureCount, Number(remote.failureCount) || 0);
    breaker.openUntil = remote.openUntil;
    return true;
  }
  return false;
}

export function recordFailure(platform: string): void {
  if (!isCircuitBreakerEnabled()) return;
  const breaker = getPlatformBreaker(platform);
  breaker.failureCount++;
  // Fix-Don't-Hide: parseInt can return NaN on a non-numeric env value (e.g. 'abc' is
  // truthy so the `|| '3'` fallback does not apply), which would make the threshold
  // comparison always false and silently disable the circuit breaker (fail-open).
  // Guard with isFinite — invalid config keeps the documented default.
  const threshold = parseEnvInt(process.env.PUBLISHER_CIRCUIT_FAILURE_THRESHOLD, 3, 1, 100);
  if (breaker.failureCount >= threshold) {
    const openSeconds = parseEnvInt(process.env.PUBLISHER_CIRCUIT_OPEN_SECONDS, 30, 1, 3600);
    breaker.openUntil = Date.now() + openSeconds * 1000;
    // H7 fix: circuit-breaker OPEN stdout-only 无 ObservabilityEvent 无 gate — 加 fire-and-forget
    // event 使 breaker 翻红可追溯 (平台级非 job 级, trace_id 用 ensureTraceId 占位, 非绑定单 comment).
    void recordObservabilityEvent({
      event_type: 'circuit_breaker_open',
      trace_id: ensureTraceId(),
      status: 'open',
      metadata: {
        platform,
        open_seconds: openSeconds,
        failure_count: breaker.failureCount,
      },
    }).catch((error: unknown) => {
      log.warn('circuit_breaker_open_event_record_failed', {
        platform,
        error: error instanceof Error ? error.message : String(error),
      });
    });
    log.warn(
      `[publisher] Circuit breaker OPEN for platform=${platform} for ${openSeconds}s after ${breaker.failureCount} failures`,
      { platform, open_seconds: openSeconds, failure_count: breaker.failureCount },
    );
  }
  const ttlMs = breaker.openUntil > Date.now() ? Math.max(1000, breaker.openUntil - Date.now()) : FAILURE_WINDOW_TTL_MS;
  void setSharedJson(breakerSharedKey(platform), breaker, ttlMs);
}

export function recordSuccess(platform: string): void {
  const breaker = getPlatformBreaker(platform);
  const wasOpen = breaker.openUntil > 0;
  breaker.failureCount = 0;
  breaker.openUntil = 0;
  void deleteSharedValue(breakerSharedKey(platform));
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
}
