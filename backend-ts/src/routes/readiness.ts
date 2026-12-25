import type { FastifyInstance } from 'fastify';
import { isAdminRequestAuthenticatedAsync } from '../server/auth-prehandler.js';
import {
  evaluateFullReadiness,
  type ReadinessRouteDependencies,
} from './readiness-evaluator.js';

import { threeLayerFlagsAllOn } from '../lib/three-layer-flags.js';

export type { ReadinessRouteDependencies };
export { threeLayerFlagsAllOn };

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
    const isAuthenticated = await (deps.isReadinessAuthenticated ?? isAdminRequestAuthenticatedAsync)(
      request,
      deps.settings,
    );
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
