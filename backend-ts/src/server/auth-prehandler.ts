import type { FastifyReply, FastifyRequest } from 'fastify';

import {
  verifyAdminSessionFromRequest,
  verifyAdminSessionFromRequestAsync,
  verifyAdminSessionToken,
} from './admin-auth.js';
import type { RuntimeSettings } from './contracts.js';
import { isProductionRuntime } from './normalizers.js';
import { timingSafeStringCompare } from '../lib/timing-safe-compare.js';
import { createLogger } from '../lib/logger.js';
import { ensureTraceId, recordObservabilityEvent } from '../services/observability.js';

const log = createLogger('auth-prehandler');

function getHeaderValue(value: string | string[] | undefined): string {
  if (Array.isArray(value)) {
    return String(value[0] ?? '');
  }
  return String(value ?? '');
}

/**
 * Emit operator-facing event when production runtime lacks an auth gate config.
 * spec-018 readiness-red-without-event 反模式: 503 fail-closed (admin_auth/comment_ingress
 * unconfigured = 生产 API 裸奔无鉴权) MUST 有 event, 否则运维无法从统一 observability 流
 * 追踪. 401 unauthorized 路径保持静默 (防攻击者探测放大). fire-and-forget 非阻塞.
 */
function recordAuthUnconfigured(gate: 'admin_auth' | 'comment_ingress_auth'): void {
  void recordObservabilityEvent({
    event_type: 'auth_unconfigured',
    trace_id: ensureTraceId(),
    status: 'failed',
    metadata: { gate, runtime: 'production' },
  }).catch((error: unknown) => {
    log.warn('auth_unconfigured_event_record_failed', {
      gate,
      error: error instanceof Error ? error.message : String(error),
    });
  });
}

/**
 * 无副作用的管理员请求鉴权判定（ISS-003 供 /readiness 双视图分流使用）。
 * 与 checkApiKey 保持同源校验逻辑：
 * 1) 有效 x-admin-session → true；
 * 2) 若配置了 apiKey → 必须 timingSafeStringCompare(x-api-key, apiKey) 命中；
 * 3) 若仅配置了 adminSessionSecret 而未配 apiKey → false（需走 session）；
 * 4) 生产环境两者均未配置 → fail-closed 返回 false；非生产开发/测试态两者均未配置 → true。
 */
function checkApiKeyAuthFallback(request: FastifyRequest, settings: RuntimeSettings): boolean {
  const expected = settings.apiKey.trim();
  const hasSessionSecret = String(settings.adminSessionSecret ?? '').trim().length > 0;
  if (!expected) {
    if (hasSessionSecret) {
      return false;
    }
    return !isProductionRuntime();
  }

  const provided = getHeaderValue(request.headers['x-api-key']).trim();
  return timingSafeStringCompare(provided, expected);
}

function isAdminRequestAuthenticated(request: FastifyRequest, settings: RuntimeSettings): boolean {
  const sessionAuth = verifyAdminSessionFromRequest(request, settings);
  if (sessionAuth.authenticated) {
    return true;
  }
  return checkApiKeyAuthFallback(request, settings);
}

/**
 * 异步管理员请求鉴权判定（校验 Redis 跨实例 session 吊销状态）。
 */
async function isAdminRequestAuthenticatedAsync(
  request: FastifyRequest,
  settings: RuntimeSettings,
): Promise<boolean> {
  const sessionAuth = await verifyAdminSessionFromRequestAsync(request, settings);
  if (sessionAuth.authenticated) {
    return true;
  }
  if (sessionAuth.reason === 'session_revoked' || sessionAuth.reason === 'csrf_check_failed') {
    return false;
  }
  return checkApiKeyAuthFallback(request, settings);
}

/** Check x-api-key header; returns false and sends 401 on failure */
function checkApiKey(request: FastifyRequest, reply: FastifyReply, settings: RuntimeSettings): boolean {
  const providedSessionToken = getHeaderValue(request.headers['x-admin-session']).trim();
  if (providedSessionToken && verifyAdminSessionToken(providedSessionToken, settings)) {
    return true;
  }
  const sessionAuth = verifyAdminSessionFromRequest(request, settings);
  if (sessionAuth.authenticated) {
    return true;
  }
  if (sessionAuth.reason === 'csrf_check_failed') {
    void reply.code(403).send({ detail: 'csrf_rejected' });
    return false;
  }

  const expected = settings.apiKey.trim();
  const hasSessionSecret = String(settings.adminSessionSecret ?? '').trim().length > 0;
  if (!expected) {
    if (hasSessionSecret) {
      void reply.code(401).send({ detail: 'unauthorized' });
      return false;
    }
    if (isProductionRuntime()) {
      recordAuthUnconfigured('admin_auth');
      void reply.code(503).send({ detail: 'admin_auth_unconfigured' });
      return false;
    }
    return true;
  }

  const provided = getHeaderValue(request.headers['x-api-key']).trim();
  // security fix: timing-safe compare 防 apiKey timing attack (原 !== 非 constant-time).
  if (!timingSafeStringCompare(provided, expected)) {
    void reply.code(401).send({ detail: 'unauthorized' });
    return false;
  }
  return true;
}

function checkCommentIngressAuth(request: FastifyRequest, reply: FastifyReply, settings: RuntimeSettings): boolean {
  const expected = settings.commentIngressToken.trim();
  if (!expected) {
    if (isProductionRuntime()) {
      recordAuthUnconfigured('comment_ingress_auth');
      void reply.code(503).send({ detail: 'comment_ingress_auth_unconfigured' });
      return false;
    }
    return true;
  }

  const providedToken = getHeaderValue(request.headers['x-comment-ingress-token']).trim();
  const authorization = getHeaderValue(request.headers.authorization).trim();
  // security fix: timing-safe compare 防 ingress token timing attack (原 === 非 constant-time).
  // 两路都算再 OR (避免 || 短路泄露哪路匹配).
  const tokenMatch = timingSafeStringCompare(providedToken, expected);
  const bearerMatch = timingSafeStringCompare(authorization, `Bearer ${expected}`);
  if (tokenMatch || bearerMatch) {
    return true;
  }

  void reply.code(401).send({ detail: 'unauthorized' });
  return false;
}

export {
  checkApiKey,
  checkCommentIngressAuth,
  getHeaderValue,
  isAdminRequestAuthenticated,
  isAdminRequestAuthenticatedAsync,
};
