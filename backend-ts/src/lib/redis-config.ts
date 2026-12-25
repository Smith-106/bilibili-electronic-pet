/**
 * Redis connection configuration shared by lib/redis, shared-runtime-state, and workers.
 */

import { parseEnvInt } from './env-parse.js';

export type RedisConnectionConfig = {
  host: string;
  port: number;
  password?: string;
  db?: number;
  maxRetriesPerRequest?: number | null;
  enableReadyCheck?: boolean;
  enableOfflineQueue?: boolean;
  connectTimeout?: number;
  commandTimeout?: number;
  retryStrategy?: (times: number) => number | null;
};

const DEFAULT_PRODUCER_CONNECT_TIMEOUT_MS = 2000;
const DEFAULT_PRODUCER_COMMAND_TIMEOUT_MS = 3000;
const DEFAULT_PROBE_CONNECT_TIMEOUT_MS = 1000;
const DEFAULT_PROBE_COMMAND_TIMEOUT_MS = 1500;

function buildBaseRedisConnectionConfig(): Pick<RedisConnectionConfig, 'host' | 'port' | 'password' | 'db'> {
  return {
    host: process.env.REDIS_HOST ?? 'localhost',
    port: parseEnvInt(process.env.REDIS_PORT, 6379, 1, 65535),
    password: process.env.REDIS_PASSWORD ?? undefined,
    db: parseEnvInt(process.env.REDIS_DB, 0, 0, 15),
  };
}

/**
 * BullMQ Worker Redis connection config.
 * Retains `maxRetriesPerRequest: null` as required by BullMQ blocking worker reads.
 */
export function buildWorkerRedisConnectionConfig(): RedisConnectionConfig {
  return {
    ...buildBaseRedisConnectionConfig(),
    maxRetriesPerRequest: null,
    enableReadyCheck: false,
  };
}

/**
 * Fast-fail Redis connection config for BullMQ Queue producers and short-lived probes.
 * Disables offline queueing and bounds connect/command timeouts so Redis outages
 * fail fast into durable fallbacks (e.g. CommentQueueBacklog) instead of hanging.
 */
export function buildProducerRedisConnectionConfig(
  overrides: Partial<RedisConnectionConfig> = {},
): RedisConnectionConfig {
  return {
    ...buildBaseRedisConnectionConfig(),
    maxRetriesPerRequest: 1,
    enableReadyCheck: false,
    enableOfflineQueue: false,
    connectTimeout: DEFAULT_PRODUCER_CONNECT_TIMEOUT_MS,
    commandTimeout: DEFAULT_PRODUCER_COMMAND_TIMEOUT_MS,
    ...overrides,
  };
}

/**
 * Fast-fail one-shot Redis health-check / readiness probe config.
 */
export function buildRedisProbeConnectionConfig(): RedisConnectionConfig {
  return buildProducerRedisConnectionConfig({
    connectTimeout: DEFAULT_PROBE_CONNECT_TIMEOUT_MS,
    commandTimeout: DEFAULT_PROBE_COMMAND_TIMEOUT_MS,
    retryStrategy: () => null,
  });
}

/**
 * Default Redis connection config for producers, readiness probes, and shared runtime state.
 * Workers must explicitly use `buildWorkerRedisConnectionConfig()`.
 */
export function buildRedisConnectionConfig(): RedisConnectionConfig {
  return buildProducerRedisConnectionConfig();
}
