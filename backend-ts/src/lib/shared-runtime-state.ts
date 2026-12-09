/**
 * Cross-process shared runtime state store backed by Redis (ISS-002).
 *
 * Externalizes the 4 API/Worker in-memory singletons so multi-process and
 * container deployments share one consistent view of:
 * 1. observability dropCount
 * 2. per-persona antirisk backoff windows
 * 3. per-platform circuit breaker open states
 * 4. Bilibili auth probe health & platform rollout control overrides
 *
 * Design invariants:
 * - Fail-soft: Redis outages never throw or block request/publish hot paths;
 *   callers seamlessly fall back to local in-process state / DB persistence.
 * - Zero test-network leakage: disabled automatically under VITEST/NODE_ENV=test
 *   unless explicitly enabled or injected via setSharedRuntimeStoreForTest().
 */

import { Redis } from 'ioredis';

import { createLogger } from './logger.js';
import { buildRedisConnectionConfig } from './redis-config.js';

const log = createLogger('shared-runtime-state');

export const SHARED_STATE_PREFIX = 'bili-pet:runtime:';
const ERROR_COOLDOWN_MS = 5_000;

export interface SharedRuntimeStore {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, ttlMs?: number): Promise<void>;
  del(key: string): Promise<void>;
  incrBy(key: string, delta: number, ttlMs?: number): Promise<number | null>;
  close?(): Promise<void>;
}

let testStoreOverride: SharedRuntimeStore | null = null;
let redisClient: Redis | null = null;
let lastRedisFailureAt = 0;

function isTestRuntime(): boolean {
  return Boolean(process.env.VITEST) || process.env.NODE_ENV === 'test';
}

function isSharedRedisEnabled(): boolean {
  if (process.env.SHARED_RUNTIME_STATE_REDIS_ENABLED === 'false') {
    return false;
  }
  if (isTestRuntime() && process.env.SHARED_RUNTIME_STATE_REDIS_ENABLED !== 'true') {
    return false;
  }
  return true;
}

function getOrCreateRedisClient(): Redis | null {
  if (!isSharedRedisEnabled()) {
    return null;
  }
  if (lastRedisFailureAt > 0 && Date.now() - lastRedisFailureAt < ERROR_COOLDOWN_MS) {
    return null;
  }
  if (!redisClient) {
    const client = new Redis({
      ...buildRedisConnectionConfig(),
      lazyConnect: true,
      maxRetriesPerRequest: 1,
      connectTimeout: 500,
      enableOfflineQueue: false,
      retryStrategy: () => null,
    });
    client.on('error', (error: Error) => {
      markRedisFailure('connection_error', error);
    });
    redisClient = client;
  }
  return redisClient;
}

function dropFailedRedisClient(): void {
  const client = redisClient;
  redisClient = null;
  if (client) {
    try {
      client.disconnect();
    } catch {
      // ignore disconnect errors
    }
  }
}

function markRedisFailure(op: string, error: unknown): void {
  const now = Date.now();
  const shouldLog = now - lastRedisFailureAt >= ERROR_COOLDOWN_MS;
  lastRedisFailureAt = now;
  dropFailedRedisClient();
  if (shouldLog) {
    log.warn('shared_runtime_state_redis_unavailable', {
      op,
      error_class: error instanceof Error ? error.name : typeof error,
    });
  }
}

async function ensureConnected(client: Redis): Promise<boolean> {
  if (client.status === 'ready') {
    return true;
  }
  if (client.status === 'wait') {
    await client.connect();
    return true;
  }
  return client.status === 'connect' || client.status === 'connecting';
}

function namespacedKey(key: string): string {
  return key.startsWith(SHARED_STATE_PREFIX) ? key : `${SHARED_STATE_PREFIX}${key}`;
}

export async function getSharedValue(key: string): Promise<string | null> {
  const fullKey = namespacedKey(key);
  if (testStoreOverride) {
    try {
      return await testStoreOverride.get(fullKey);
    } catch {
      return null;
    }
  }
  const client = getOrCreateRedisClient();
  if (!client) return null;
  try {
    if (!(await ensureConnected(client))) return null;
    return await client.get(fullKey);
  } catch (error) {
    markRedisFailure('get', error);
    return null;
  }
}

export async function getSharedJson<T>(key: string): Promise<T | null> {
  const raw = await getSharedValue(key);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export async function setSharedValue(key: string, value: string, ttlMs?: number): Promise<void> {
  const fullKey = namespacedKey(key);
  if (testStoreOverride) {
    try {
      await testStoreOverride.set(fullKey, value, ttlMs);
    } catch {
      // fail-soft
    }
    return;
  }
  const client = getOrCreateRedisClient();
  if (!client) return;
  try {
    if (!(await ensureConnected(client))) return;
    if (ttlMs !== undefined && Number.isFinite(ttlMs) && ttlMs > 0) {
      await client.set(fullKey, value, 'PX', Math.ceil(ttlMs));
    } else {
      await client.set(fullKey, value);
    }
  } catch (error) {
    markRedisFailure('set', error);
  }
}

export async function setSharedJson(key: string, value: unknown, ttlMs?: number): Promise<void> {
  await setSharedValue(key, JSON.stringify(value), ttlMs);
}

export async function deleteSharedValue(key: string): Promise<void> {
  const fullKey = namespacedKey(key);
  if (testStoreOverride) {
    try {
      await testStoreOverride.del(fullKey);
    } catch {
      // fail-soft
    }
    return;
  }
  const client = getOrCreateRedisClient();
  if (!client) return;
  try {
    if (!(await ensureConnected(client))) return;
    await client.del(fullKey);
  } catch (error) {
    markRedisFailure('del', error);
  }
}

export async function incrSharedCounter(key: string, delta = 1, ttlMs?: number): Promise<number | null> {
  const fullKey = namespacedKey(key);
  if (testStoreOverride) {
    try {
      return await testStoreOverride.incrBy(fullKey, delta, ttlMs);
    } catch {
      return null;
    }
  }
  const client = getOrCreateRedisClient();
  if (!client) return null;
  try {
    if (!(await ensureConnected(client))) return null;
    const next = await client.incrby(fullKey, delta);
    if (ttlMs !== undefined && Number.isFinite(ttlMs) && ttlMs > 0) {
      await client.pexpire(fullKey, Math.ceil(ttlMs));
    }
    return next;
  } catch (error) {
    markRedisFailure('incrby', error);
    return null;
  }
}

export async function closeSharedRuntimeState(): Promise<void> {
  if (testStoreOverride?.close) {
    await testStoreOverride.close().catch(() => undefined);
  }
  const client = redisClient;
  redisClient = null;
  lastRedisFailureAt = 0;
  if (!client) return;
  try {
    await client.quit();
  } catch {
    client.disconnect();
  }
}

export function setSharedRuntimeStoreForTest(store: SharedRuntimeStore | null): void {
  testStoreOverride = store;
}

export function __resetSharedRuntimeStoreForTest(): void {
  testStoreOverride = null;
  lastRedisFailureAt = 0;
}
