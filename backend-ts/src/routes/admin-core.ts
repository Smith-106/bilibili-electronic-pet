import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

import type {
  AdminJobsResponse,
  CompanionStateV2,
  PlatformConnectionSnapshot,
  RuntimeSettings,
} from '../server/contracts.js';
import { isPetActionName, type PetActionName } from '../server/pet-contracts.js';
import { isPlatformName } from '../server/platform-contracts.js';
import {
  authorizeAdminRequestWithCookieFallback,
  buildAdminSessionCookie,
  buildClearAdminSessionCookie,
  extractAdminSessionCookie,
  extractAdminSessionTokenFromRequest,
  isSameOriginCsrfSafe,
  isSecureRequest,
  resolveAdminSessionTtlSeconds,
  revokeAdminSessionToken,
} from '../server/admin-auth.js';
import { asBodyRecord } from '../lib/http-body.js';
import { isDomainHttpError, isPlatformNotConfiguredError } from '../lib/domain-errors.js';
import { timingSafeStringCompare } from '../lib/timing-safe-compare.js';
import { hasFastifyRateLimiter } from '../server/fastify-setup.js';

export type AdminCoreRouteDependencies = {
  settings: RuntimeSettings;
  checkApiKey: (request: FastifyRequest, reply: FastifyReply, settings: RuntimeSettings) => boolean;
  getHeaderValue: (value: string | string[] | undefined) => string;
  issueAdminSession: () => { token: string; expiresAt: string } | null;
  getAdminOverview: () => Promise<Record<string, unknown>> | Record<string, unknown>;
  getCompanionStateV2: () => Promise<CompanionStateV2> | CompanionStateV2;
  listPlatformConnections: () =>
    | Promise<{ ok: boolean; items: PlatformConnectionSnapshot[] }>
    | { ok: boolean; items: PlatformConnectionSnapshot[] };
  updatePlatformConnectionControl: (input: {
    platform: PlatformConnectionSnapshot['platform'];
    enabled: boolean;
  }) => Promise<{ ok: boolean; item: PlatformConnectionSnapshot }> | { ok: boolean; item: PlatformConnectionSnapshot };
  recordCompanionAction: (input: {
    action: PetActionName;
    note?: string;
  }) => Promise<{ ok: boolean; action: string; item_key: string }> | { ok: boolean; action: string; item_key: string };
  normalizeAdminOverviewPayload: (overview: Record<string, unknown>) => Record<string, unknown>;
  listAdminJobs: (input: {
    status?: string;
    limit: number;
    offset: number;
  }) => Promise<AdminJobsResponse> | AdminJobsResponse;
  parseAdminString: (value: unknown) => string | undefined;
  parseAdminLimit: (value: unknown, defaultValue: number, min: number, max: number) => number;
  parseAdminOffset: (value: unknown, defaultValue: number, min: number, max: number) => number;
  normalizeAdminJobListItem: (item: Record<string, unknown>) => Record<string, unknown>;
};

const LOGIN_RATE_LIMIT_WINDOW_MS = 60_000;
const LOGIN_RATE_LIMIT_MAX_ATTEMPTS = 20;
const LOGIN_RATE_LIMIT_MAX_TRACKED_IPS = 1_000;

export function registerAdminCoreRoutes(app: FastifyInstance, deps: AdminCoreRouteDependencies): void {
  const loginAttemptsByIp = new Map<string, number[]>();

  app.post('/api/admin/session/login', async (request, reply) => {
    // 仅当未挂载 fastify-setup 统一滑动窗口限流器（例如独立路由单测直接挂载裸 Fastify）时启用局部回退限流，
    // 避免同一请求被双重计数。
    if (!hasFastifyRateLimiter(app)) {
      const now = Date.now();
      const clientIp = request.ip || 'unknown';
      const existing = loginAttemptsByIp.get(clientIp) ?? [];
      const recent = existing.filter((ts) => now - ts < LOGIN_RATE_LIMIT_WINDOW_MS);
      if (recent.length >= LOGIN_RATE_LIMIT_MAX_ATTEMPTS) {
        const oldest = recent[0] ?? now;
        const retryAfterSeconds = Math.max(1, Math.ceil((LOGIN_RATE_LIMIT_WINDOW_MS - (now - oldest)) / 1000));
        reply.header('Retry-After', String(retryAfterSeconds));
        return reply.code(429).send({ detail: 'rate_limited' });
      }
      recent.push(now);
      if (loginAttemptsByIp.size >= LOGIN_RATE_LIMIT_MAX_TRACKED_IPS && !loginAttemptsByIp.has(clientIp)) {
        const oldestKey = loginAttemptsByIp.keys().next().value;
        if (oldestKey !== undefined) {
          loginAttemptsByIp.delete(oldestKey);
        }
      }
      loginAttemptsByIp.set(clientIp, recent);
    }

    const expectedApiKey = deps.settings.apiKey.trim();
    if (!expectedApiKey) {
      return reply.code(503).send({ detail: 'admin_auth_unconfigured' });
    }

    const body = asBodyRecord(request.body);
    const providedApiKey = String(body.api_key ?? body.apiKey ?? '').trim();
    // security fix: admin login 端点用 !== 直接比对 request body api_key 与 settings.apiKey (admin
    // 主密钥), 是独立 timing-attack 入口 (不经 checkApiKey — checkApiKey 已修为 timingSafeStringCompare,
    // 但 login 路径在 issueAdminSession 之前直接明文比对). 改 timing-safe 与 main.ts checkApiKey /
    // gateway-publish.ts 保持一致 (security pattern P2). expected 已在 line 44 守非空 (空则 503 早返).
    if (!timingSafeStringCompare(providedApiKey, expectedApiKey)) {
      return reply.code(401).send({ detail: 'unauthorized' });
    }

    const session = deps.issueAdminSession();
    if (!session) {
      return reply.code(503).send({ detail: 'admin_session_unavailable' });
    }

    const ttlSeconds = resolveAdminSessionTtlSeconds(deps.settings);
    reply.header(
      'Set-Cookie',
      buildAdminSessionCookie(session.token, ttlSeconds, { secure: isSecureRequest(request) }),
    );

    return reply.send({
      ok: true,
      session_token: session.token,
      expires_at: session.expiresAt,
    });
  });

  app.post('/api/admin/session/logout', async (request, reply) => {
    const extracted = extractAdminSessionTokenFromRequest(request);
    if (extracted?.source === 'cookie' && !isSameOriginCsrfSafe(request)) {
      return reply.code(403).send({ detail: 'csrf_rejected' });
    }

    let revoked = false;
    if (extracted?.token) {
      const result = await revokeAdminSessionToken(extracted.token, deps.settings);
      revoked = result.revoked;
    }
    const cookieToken = extractAdminSessionCookie(request);
    if (cookieToken && cookieToken !== extracted?.token) {
      const cookieResult = await revokeAdminSessionToken(cookieToken, deps.settings);
      revoked = revoked || cookieResult.revoked;
    }

    reply.header('Set-Cookie', buildClearAdminSessionCookie({ secure: isSecureRequest(request) }));
    return reply.send({ ok: true, revoked });
  });

  app.get('/api/admin/overview', async (request, reply) => {
    if (!(await authorizeAdminRequestWithCookieFallback(request, reply, deps.settings, deps.checkApiKey))) return;
    const overview = await deps.getAdminOverview();
    return reply.send({ ok: true, ...deps.normalizeAdminOverviewPayload(overview) });
  });

  app.get('/api/admin/metrics/overview', async (request, reply) => {
    if (!(await authorizeAdminRequestWithCookieFallback(request, reply, deps.settings, deps.checkApiKey))) return;
    const overview = await deps.getAdminOverview();
    return reply.send(overview);
  });

  app.get('/api/admin/pet/overview', async (request, reply) => {
    if (!(await authorizeAdminRequestWithCookieFallback(request, reply, deps.settings, deps.checkApiKey))) return;
    const item = await deps.getCompanionStateV2();
    return reply.send({ ok: true, item });
  });

  app.post('/api/admin/pet/actions', async (request, reply) => {
    if (!(await authorizeAdminRequestWithCookieFallback(request, reply, deps.settings, deps.checkApiKey))) return;

    const body = asBodyRecord(request.body);
    const action = String(body.action ?? '')
      .trim()
      .toLowerCase();
    const note = typeof body.note === 'string' ? body.note.trim().slice(0, 256) : undefined;

    if (!isPetActionName(action)) {
      return reply.code(400).send({ detail: 'action_invalid' });
    }

    const response = await deps.recordCompanionAction({
      action,
      note,
    });
    return reply.send(response);
  });

  app.get('/api/admin/platforms', async (request, reply) => {
    if (!(await authorizeAdminRequestWithCookieFallback(request, reply, deps.settings, deps.checkApiKey))) return;
    const response = await deps.listPlatformConnections();
    return reply.send(response);
  });

  app.post('/api/admin/platforms/:platform/control', async (request, reply) => {
    if (!(await authorizeAdminRequestWithCookieFallback(request, reply, deps.settings, deps.checkApiKey))) return;
    const platform = String((request.params as Record<string, unknown>).platform)
      .trim()
      .toLowerCase();
    if (!isPlatformName(platform)) {
      return reply.code(400).send({ detail: 'platform_invalid' });
    }
    const body = asBodyRecord(request.body);
    try {
      const response = await deps.updatePlatformConnectionControl({
        platform,
        enabled: Boolean(body.enabled),
      });
      return reply.send(response);
    } catch (error) {
      if (isDomainHttpError(error)) {
        return reply.code(error.statusCode).send({ detail: error.detail });
      }
      if (isPlatformNotConfiguredError(error)) {
        return reply.code(409).send({ detail: 'platform_not_configured' });
      }
      throw error;
    }
  });

  app.get('/api/admin/jobs', async (request, reply) => {
    if (!(await authorizeAdminRequestWithCookieFallback(request, reply, deps.settings, deps.checkApiKey))) return;

    const query = request.query as Record<string, unknown>;
    const response = await deps.listAdminJobs({
      status: deps.parseAdminString(query.status),
      limit: deps.parseAdminLimit(query.limit, 50, 1, 1000),
      offset: deps.parseAdminOffset(query.offset, 0, 0, 100000),
    });
    return reply.send({
      ok: true,
      ...response,
      items: response.items.map((item) => deps.normalizeAdminJobListItem(item)),
    });
  });
}
