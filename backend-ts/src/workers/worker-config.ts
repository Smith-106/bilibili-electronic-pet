/**
 * Worker configuration types and defaults
 */

import { parseEnvBoolean, parseEnvInt } from '../lib/env-parse.js';

export type WorkerRetryConfig = {
  maxRetries: number;
  retryBackoff: number; // seconds
  retryJitter: boolean;
};

export type WorkerKillSwitchConfig = {
  /**
   * Global kill switch for task workers.
   * When true, workers short-circuit before processing jobs.
   */
  killSwitch: boolean;
};

export type WorkerConfig = WorkerRetryConfig & WorkerKillSwitchConfig;

/**
 * Default worker retry configuration
 * Matches Python settings:
 * - worker_max_retries = 3
 * - worker_retry_backoff = 2 (seconds)
 * - worker_retry_jitter = True
 */
export function buildDefaultWorkerRetryConfig(): WorkerRetryConfig {
  return {
    maxRetries: parseEnvInt(process.env.WORKER_MAX_RETRIES, 3, 0, 20),
    retryBackoff: parseEnvInt(process.env.WORKER_RETRY_BACKOFF, 2, 0, 300),
    retryJitter: process.env.WORKER_RETRY_JITTER !== 'false',
  };
}

/**
 * Default kill-switch configuration
 */
export function buildDefaultWorkerKillSwitchConfig(): WorkerKillSwitchConfig {
  return {
    killSwitch: parseEnvBoolean(process.env.KILL_SWITCH, false),
  };
}

/**
 * Build complete worker configuration
 */
export function buildDefaultWorkerConfig(): WorkerConfig {
  return {
    ...buildDefaultWorkerRetryConfig(),
    ...buildDefaultWorkerKillSwitchConfig(),
  };
}

/**
 * Convert seconds to milliseconds for BullMQ backoff
 */
export function secondsToMs(seconds: number): number {
  return seconds * 1000;
}
