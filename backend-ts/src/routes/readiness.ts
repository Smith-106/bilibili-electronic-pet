import type { FastifyInstance } from 'fastify';
import { isAdminRequestAuthenticated } from '../server/auth-prehandler.js';
import {
  evaluateFullReadiness,
  type ReadinessRouteDependencies,
} from './readiness-evaluator.js';

export type { ReadinessRouteDependencies };

// TASK-003/P3 SC4 gate: antirisk three-layer flag aggregation.
export function threeLayerFlagsAllOn(): boolean {
  return (
    process.env.ANTIRISK_BACKOFF_ENABLED !== 'false' &&
    process.env.TIMING_ENGINE_ENABLED !== 'false' &&
    process.env.PASSIVE_RESPONSE_GATE_ENABLED !== 'false' &&
    process.env.ANTIRISK_C_RATE_LIMIT_ENABLED !== 'false'
  );
}

export function registerReadinessRoute(app: FastifyInstance, deps: ReadinessRouteDependencies): void {
  app.get('/readiness', async (request) => {
    const dbStatus = await deps.checkDatabaseConnection();
    const redisStatus = await deps.checkRedisConnection();

    const foundationBlockers: string[] = [];
    if (!dbStatus.connected) {
      deps.addBlocker(foundationBlockers, `database:${dbStatus.error ?? 'unavailable'}`);
    }
    if (!redisStatus.connected) {
      deps.addBlocker(foundationBlockers, `redis:${redisStatus.error ?? 'unavailable'}`);
    }
    const foundationReady = foundationBlockers.length === 0;

    // ISS-003: 双视图脱敏 — 未认证请求仅返回最小健康摘要，绝不暴露内部安全配置/阻断器，
    // 亦不触发外部 Bilibili 探针或 DB 观测事件写入（根治未认证放大风险）。
    const isAuthenticated = (deps.isReadinessAuthenticated ?? isAdminRequestAuthenticated)(request, deps.settings);
    if (!isAuthenticated) {
      return {
        status: foundationReady ? 'ready' : 'degraded',
        ready: foundationReady,
        foundation_ready: foundationReady,
        authenticated: false,
        view: 'public',
        checks: {
          database: dbStatus.connected,
          redis: redisStatus.connected,
        },
      };
    }

    return evaluateFullReadiness(deps, dbStatus, redisStatus, foundationBlockers, foundationReady);
  });
}
