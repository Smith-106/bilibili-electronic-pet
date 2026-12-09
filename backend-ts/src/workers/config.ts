/**
 * Redis connection configuration for worker queues
 */

import { parseEnvInt } from '../lib/env-parse.js';

export type RedisConnectionConfig = {
  host: string;
  port: number;
  password?: string;
  db?: number;
  maxRetriesPerRequest?: number | null;
  enableReadyCheck?: boolean;
};

export function buildRedisConnectionConfig(): RedisConnectionConfig {
  return {
    host: process.env.REDIS_HOST ?? 'localhost',
    port: parseEnvInt(process.env.REDIS_PORT, 6379, 1, 65535),
    password: process.env.REDIS_PASSWORD ?? undefined,
    db: parseEnvInt(process.env.REDIS_DB, 0, 0, 15),
    maxRetriesPerRequest: null,
    enableReadyCheck: false,
  };
}
