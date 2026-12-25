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
let redisClientFactoryOverride: (() => Redis) | null = null;
let redisClient: Redis | null = null;
let connectInFlight: Promise<Redis | null> | null = null;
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

function clearRedisClientReference(client: Redis): void {
  if (redisClient === client) {
    redisClient = null;
    connectInFlight = null;
  }
}

function createRedisClient(): Redis {
  const client = redisClientFactoryOverride
    ? redisClientFactoryOverride()
    : new Redis({
        ...buildRedisConnectionConfig(),
        lazyConnect: true,
        maxRetriesPerRequest: 1,
        connectTimeout: 500,
        commandTimeout: 1000,
        disableClientInfo: true,
        enableOfflineQueue: false,
        retryStrategy: () => null,
      });
  client.on('error', (error: Error) => {
    markRedisFailure('connection_error', error, client);
  });
  // Clean Redis restarts or idle TCP closes emit 'close'/'end' without 'error'.
  // Clear the cached reference so the next call creates a fresh client instead of zombifying.
  client.on('close', () => {
    clearRedisClientReference(client);
  });
  client.on('end', () => {
    clearRedisClientReference(client);
  });
  return client;
}

function dropFailedRedisClient(target?: Redis): void {
  const client = target ?? redisClient;
  if (client && redisClient === client) {
    redisClient = null;
    connectInFlight = null;
  } else if (!target) {
    redisClient = null;
    connectInFlight = null;
  }
  if (client) {
    try {
      client.disconnect();
    } catch {
      // ignore disconnect errors
    }
  }
}

function markRedisFailure(op: string, error: unknown, target?: Redis): void {
  const now = Date.now();
  const shouldLog = now - lastRedisFailureAt >= ERROR_COOLDOWN_MS;
  lastRedisFailureAt = now;
  dropFailedRedisClient(target);
  if (shouldLog) {
    log.warn('shared_runtime_state_redis_unavailable', {
      op,
      error_class: error instanceof Error ? error.name : typeof error,
    });
  }
}

/**
 * Coalesces concurrent cold-start initialization into a single in-flight promise so
 * parallel boot callers share one Redis client and never send commands before 'ready'.
 */
async function getConnectedRedisClient(): Promise<Redis | null> {
  if (!isSharedRedisEnabled()) {
    return null;
  }
  if (lastRedisFailureAt > 0 && Date.now() - lastRedisFailureAt < ERROR_COOLDOWN_MS) {
    return null;
  }
  if (redisClient && (redisClient.status === 'end' || redisClient.status === 'close')) {
    clearRedisClientReference(redisClient);
  }
  if (redisClient && redisClient.status === 'ready') {
    return redisClient;
  }
  if (connectInFlight) {
    return connectInFlight;
  }

  const client = redisClient ?? createRedisClient();
  redisClient = client;

  let connecting: Promise<Redis | null> | null = null;
  connecting = (async (): Promise<Redis | null> => {
    try {
      if (client.status === 'wait') {
        await client.connect();
      }
      if (redisClient !== client || client.status !== 'ready') {
        return null;
      }
      return client;
    } catch (error) {
      if (redisClient === client) {
        markRedisFailure('connect', error, client);
      }
      return null;
    } finally {
      if (connectInFlight === connecting) {
        connectInFlight = null;
      }
    }
  })();

  connectInFlight = connecting;
  return connecting;
}

function namespacedKey(key: string): string {
  return key.startsWith(SHARED_STATE_PREFIX) ? key : `${SHARED_STATE_PREFIX}${key}`;
}

export interface SharedValueLookupResult {
  available: boolean;
  value: string | null;
}

/**
 * Read a shared value along with store availability so callers can distinguish
 * a responsive store returning key-absent (`available: true, value: null`) from
 * an unconfigured/degraded fallback (`available: false, value: null`).
 */
export async function getSharedValueStatus(key: string): Promise<SharedValueLookupResult> {
  const fullKey = namespacedKey(key);
  if (testStoreOverride) {
    try {
      return { available: true, value: await testStoreOverride.get(fullKey) };
    } catch {
      return { available: false, value: null };
    }
  }
  const client = await getConnectedRedisClient();
  if (!client) return { available: false, value: null };
  try {
    return { available: true, value: await client.get(fullKey) };
  } catch (error) {
    markRedisFailure('get', error, client);
    return { available: false, value: null };
  }
}

export async function getSharedValue(key: string): Promise<string | null> {
  const result = await getSharedValueStatus(key);
  return result.value;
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
  const client = await getConnectedRedisClient();
  if (!client) return;
  try {
    if (ttlMs !== undefined && Number.isFinite(ttlMs) && ttlMs > 0) {
      await client.set(fullKey, value, 'PX', Math.ceil(ttlMs));
    } else {
      await client.set(fullKey, value);
    }
  } catch (error) {
    markRedisFailure('set', error, client);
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
  const client = await getConnectedRedisClient();
  if (!client) return;
  try {
    await client.del(fullKey);
  } catch (error) {
    markRedisFailure('del', error, client);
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
  const client = await getConnectedRedisClient();
  if (!client) return null;
  try {
    const next = await client.incrby(fullKey, delta);
    if (ttlMs !== undefined && Number.isFinite(ttlMs) && ttlMs > 0) {
      await client.pexpire(fullKey, Math.ceil(ttlMs));
    }
    return next;
  } catch (error) {
    markRedisFailure('incrby', error, client);
    return null;
  }
}

export async function closeSharedRuntimeState(): Promise<void> {
  if (testStoreOverride?.close) {
    await testStoreOverride.close().catch(() => undefined);
  }
  const client = redisClient;
  redisClient = null;
  connectInFlight = null;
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

export function __setRedisClientFactoryForTest(factory: (() => Redis) | null): void {
  redisClientFactoryOverride = factory;
}

export function __resetSharedRuntimeStoreForTest(): void {
  testStoreOverride = null;
  redisClientFactoryOverride = null;
  dropFailedRedisClient();
  lastRedisFailureAt = 0;
}
