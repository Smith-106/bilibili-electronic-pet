import { Redis } from 'ioredis';

import type { ConnectionStatus } from '../domain/contracts/runtime.js';
import { buildRedisProbeConnectionConfig } from './redis-config.js';
import { createLogger } from './logger.js';

const log = createLogger('redis');

/**
 * One-shot Redis connectivity probe for readiness checks (H4 fix).
 *
 * entry (main.ts) 不再直接 new Redis() 越层构造 infra 客户端 — 委派给本 helper.
 * 建临时连接测 PING, finally disconnect 释放 (不污染共享 client 池).
 */
export async function checkRedisConnection(): Promise<ConnectionStatus> {
  const redis = new Redis({
    ...buildRedisProbeConnectionConfig(),
    lazyConnect: true,
    connectTimeout: 1000,
  });
  redis.on('error', () => {
    // Prevent unhandled EventEmitter 'error' crashes during one-shot probes; try/catch logs cleanly.
  });

  try {
    await redis.connect();
    const result = await redis.ping();
    return { connected: result === 'PONG' };
  } catch (error) {
    // SEC-003: 同 checkDatabaseConnection — raw error.message 经 readiness blocker 进 HTTP body (CWE-209).
    // 服务端 console 保留原始诊断, 返回安全固定 enum. finally disconnect 释放临时连接.
    log.error('[checkRedisConnection] Redis probe failed', error);
    return { connected: false, error: 'unavailable' };
  } finally {
    redis.disconnect();
  }
}
