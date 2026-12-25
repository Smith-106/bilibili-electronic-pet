import { createHmac } from 'node:crypto';
import Fastify from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  __resetGatewayReplayCacheForTest,
  registerGatewayPublishRoutes,
  type GatewayPublishRouteDependencies,
} from '../src/routes/gateway-publish.js';
import {
  __resetSharedRuntimeStoreForTest,
  setSharedRuntimeStoreForTest,
} from '../src/lib/shared-runtime-state.js';
import {
  ADMIN_SESSION_COOKIE_NAME,
  __resetRevokedAdminSessionsForTest,
  issueAdminSession,
  revokeAdminSessionToken,
} from '../src/server/admin-auth.js';
import { checkApiKey } from '../src/server/auth-prehandler.js';
import type { GatewayPublishPayload, RuntimeSettings } from '../src/server/contracts.js';
import { gatewaySignaturePayload } from '../src/server/defaults/gateway-payload-helpers.js';
import { defaultVerifyPayloadSignature } from '../src/server/defaults/publish-execution.js';
import { stableStringify } from '../src/server/normalizers.js';

const prisma = vi.hoisted(() => ({
  publishLog: {
    count: vi.fn(),
    findMany: vi.fn(),
  },
}));

vi.mock('../src/lib/prisma.js', () => ({
  getPrisma: () => prisma,
}));

function buildSettings(overrides: Partial<RuntimeSettings> = {}): RuntimeSettings {
  return {
    databaseUrl: 'file:./test.db',
    celeryBrokerUrl: 'redis://localhost:6379/0',
    celeryResultBackend: 'redis://localhost:6379/1',
    apiKey: '',
    adminSessionSecret: '',
    adminSessionTtlSeconds: 3600,
    llmProvider: 'mock',
    llmApiKeyConfigured: false,
    llmFallbackToMock: true,
    searchProvider: 'serpapi',
    searchApiKeyConfigured: false,
    searchCxConfigured: false,
    publisherMode: 'webhook',
    publisherWebhookUrlConfigured: false,
    bilibiliEnabled: false,
    bilibiliPollEnabled: false,
    bilibiliPollIntervalSeconds: 300,
    bilibiliPublishEnabled: false,
    bilibiliEnvCredentialConfigured: false,
    killSwitch: false,
    gatewayToken: '',
    gatewayHmacSecret: '',
    commentIngressToken: '',
    publicCompanionActionsEnabled: false,
    platformBilibiliEnabled: true,
    platformQqEnabled: true,
    platformDouyinEnabled: true,
    platformKuaishouEnabled: true,
    platformBilibiliPublishSource: 'bilibili-bot',
    platformQqPublishSource: 'qq-sidecar',
    platformDouyinPublishSource: 'douyin-bot',
    platformKuaishouPublishSource: 'kuaishou-bot',
    ...overrides,
  };
}

function parsePublishPayload(body: unknown): GatewayPublishPayload | null {
  if (!body || typeof body !== 'object') return null;
  const record = body as Record<string, unknown>;
  if (typeof record.comment_id !== 'string' || typeof record.reply_text !== 'string') return null;
  if (!record.comment_id.trim() || !record.reply_text.trim()) return null;
  return {
    comment_id: record.comment_id,
    reply_text: record.reply_text,
    force_publish: Boolean(record.force_publish),
    source: typeof record.source === 'string' && record.source.trim() ? record.source : 'test-source',
    ...(typeof record.trace_id === 'string' ? { trace_id: record.trace_id } : {}),
    ...(typeof record.canonical_id === 'string' ? { canonical_id: record.canonical_id } : {}),
    ...(typeof record.container_id === 'string' ? { container_id: record.container_id } : {}),
    ...(typeof record.user_id === 'string' ? { user_id: record.user_id } : {}),
    ...(typeof record.parent_external_id === 'string' ? { parent_external_id: record.parent_external_id } : {}),
    ...(record.routing_metadata && typeof record.routing_metadata === 'object'
      ? { routing_metadata: record.routing_metadata as Record<string, string> }
      : {}),
  };
}

function buildDeps(overrides: Partial<GatewayPublishRouteDependencies> = {}): GatewayPublishRouteDependencies {
  return {
    settings: buildSettings(),
    checkApiKey: (request, reply, settings) => {
      const expected = settings.apiKey.trim();
      if (!expected || request.headers['x-api-key'] === expected) return true;
      void reply.code(401).send({ detail: 'unauthorized' });
      return false;
    },
    getHeaderValue: (value) => (Array.isArray(value) ? String(value[0] ?? '') : String(value ?? '')),
    parseAdminLimit: (value, defaultValue, min, max) => {
      const parsed = Number.parseInt(String(value ?? ''), 10);
      if (!Number.isFinite(parsed)) return defaultValue;
      return Math.min(max, Math.max(min, parsed));
    },
    parseAdminOffset: (value, defaultValue, min, max) => {
      const parsed = Number.parseInt(String(value ?? ''), 10);
      if (!Number.isFinite(parsed)) return defaultValue;
      return Math.min(max, Math.max(min, parsed));
    },
    parseAdminString: (value) => (typeof value === 'string' && value.trim() ? value.trim() : undefined),
    parsePublishPayload,
    buildReplyHash: (commentId, replyText) => `${commentId}:${replyText}`,
    gatewaySignaturePayload: (payload) => ({ comment_id: payload.comment_id, reply_text: payload.reply_text }),
    createTraceId: (preferred) => preferred || 'trace-generated',
    verifyPayloadSignature: vi.fn(() => true),
    reservePublishLog: vi.fn(() => ({ duplicate: false, reservationKey: 'reservation-1' })),
    finalizePublishLog: vi.fn(),
    publishGatewayReply: vi.fn(() => ({
      published: true,
      reason: 'published',
      publishedAt: new Date('2026-06-09T00:00:00.000Z'),
    })),
    publishPlatformReply: vi.fn(() => ({
      published: true,
      reason: 'published',
      publishedAt: new Date('2026-06-09T00:00:00.000Z'),
    })),
    normalizePublishFailureReason: (reason) => reason || 'publish_failed',
    isPlatformEnabled: () => true,
    getPlatformPublishSource: (platform) => `${platform}-source`,
    listAdminGatewayLogs: vi.fn(() => ({
      total: 1,
      items: [
        {
          id: 1,
          comment_id: 'c-1',
          published_at: new Date('2026-06-09T00:00:00.000Z'),
          created_at: '2026-06-09T00:00:01.000Z',
        },
      ],
    })),
    normalizeIsoTimestamp: (value) =>
      value instanceof Date ? value.toISOString() : new Date(String(value)).toISOString(),
    ...overrides,
  };
}

function createApp(deps: Partial<GatewayPublishRouteDependencies> = {}) {
  const app = Fastify();
  const resolvedDeps = buildDeps(deps);
  registerGatewayPublishRoutes(app, resolvedDeps);
  return { app, deps: resolvedDeps };
}

const payload = {
  comment_id: 'comment-1',
  reply_text: 'hello',
  source: 'manual',
};

const trackedEnvKeys = ['NODE_ENV', 'GATEWAY_HMAC_REQUIRE_TIMESTAMP'] as const;
const savedEnv = new Map<string, string | undefined>();

function signCanonicalPayload(data: Record<string, unknown>, secret: string): string {
  return createHmac('sha256', secret).update(stableStringify(data), 'utf8').digest('hex');
}

beforeEach(() => {
  savedEnv.clear();
  for (const key of trackedEnvKeys) {
    savedEnv.set(key, process.env[key]);
  }
  delete process.env.GATEWAY_HMAC_REQUIRE_TIMESTAMP;
  __resetGatewayReplayCacheForTest();
  setSharedRuntimeStoreForTest(null);
});

afterEach(() => {
  vi.restoreAllMocks();
  for (const key of trackedEnvKeys) {
    const previous = savedEnv.get(key);
    if (previous === undefined) delete process.env[key];
    else process.env[key] = previous;
  }
  __resetGatewayReplayCacheForTest();
  setSharedRuntimeStoreForTest(null);
  prisma.publishLog.count.mockReset();
  prisma.publishLog.findMany.mockReset();
});

describe('gateway publish route coverage', () => {
  it('enforces auth before payload validation in production (W0-06)', async () => {
    process.env.NODE_ENV = 'production';
    const partialApp = createApp({
      settings: buildSettings({ apiKey: 'api-key', gatewayToken: 'token', gatewayHmacSecret: '' }),
    });
    const fullAuthApp = createApp({
      settings: buildSettings({ apiKey: 'api-key', gatewayToken: 'token', gatewayHmacSecret: 'hmac-secret' }),
      gatewaySignaturePayload,
      verifyPayloadSignature: defaultVerifyPayloadSignature,
    });

    try {
      // Production with partial auth must fail closed (503) BEFORE payload validation (400)
      const invalidUnderPartialAuth = await partialApp.app.inject({
        method: 'POST',
        url: '/gateway/publish',
        payload: { comment_id: 'comment-1' },
      });
      const partialAuth = await partialApp.app.inject({
        method: 'POST',
        url: '/gateway/publish',
        payload,
        headers: { 'x-api-key': 'api-key', authorization: 'Bearer token' },
      });

      expect(invalidUnderPartialAuth.statusCode).toBe(503);
      expect(invalidUnderPartialAuth.json()).toEqual({ detail: 'gateway_auth_unconfigured' });
      expect(partialAuth.statusCode).toBe(503);
      expect(partialAuth.json()).toEqual({ detail: 'gateway_auth_unconfigured' });

      // Full auth configured: unauthenticated invalid payload gets 401 BEFORE 400
      const unauthInvalid = await fullAuthApp.app.inject({
        method: 'POST',
        url: '/gateway/publish',
        payload: { comment_id: 'comment-1' },
      });
      expect(unauthInvalid.statusCode).toBe(401);
      expect(unauthInvalid.json()).toEqual({ detail: 'unauthorized' });

      // Only a fully authenticated + validly signed request reaches 400 invalid_payload
      const ts = String(Math.floor(Date.now() / 1000));
      const invalidBody = { comment_id: 'comment-1' };
      const sig = signCanonicalPayload({ ...invalidBody, platform: 'bilibili', timestamp: ts }, 'hmac-secret');
      const authInvalid = await fullAuthApp.app.inject({
        method: 'POST',
        url: '/gateway/publish',
        headers: {
          'x-api-key': 'api-key',
          authorization: 'Bearer token',
          'x-timestamp': ts,
          'x-signature': sig,
        },
        payload: invalidBody,
      });
      expect(authInvalid.statusCode).toBe(400);
      expect(authInvalid.json()).toEqual({ detail: 'invalid_payload' });
    } finally {
      await partialApp.app.close();
      await fullAuthApp.app.close();
    }
  });

  it('fails closed in production when gateway auth is not fully configured', async () => {
    const previous = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    const { app } = createApp();

    try {
      const response = await app.inject({ method: 'POST', url: '/gateway/publish', payload });

      expect(response.statusCode).toBe(503);
      expect(response.json()).toEqual({ detail: 'gateway_auth_unconfigured' });
    } finally {
      if (previous == null) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = previous;
      await app.close();
    }
  });

  it('rejects invalid api keys, bearer tokens, missing signatures, and invalid signatures', async () => {
    const verifyPayloadSignature = vi.fn(() => false);
    const { app } = createApp({
      settings: buildSettings({ apiKey: 'api-key', gatewayToken: 'token', gatewayHmacSecret: 'secret' }),
      verifyPayloadSignature,
    });

    const wrongApiKey = await app.inject({
      method: 'POST',
      url: '/gateway/publish',
      headers: { 'x-api-key': 'wrong' },
      payload,
    });
    const wrongToken = await app.inject({
      method: 'POST',
      url: '/gateway/publish',
      headers: { 'x-api-key': 'api-key', authorization: 'Bearer wrong' },
      payload,
    });
    const missingSignature = await app.inject({
      method: 'POST',
      url: '/gateway/publish',
      headers: { 'x-api-key': 'api-key', authorization: 'Bearer token' },
      payload,
    });
    const invalidSignature = await app.inject({
      method: 'POST',
      url: '/gateway/publish',
      headers: { 'x-api-key': 'api-key', authorization: 'Bearer token', 'x-signature': 'bad' },
      payload,
    });

    expect(wrongApiKey.statusCode).toBe(401);
    expect(wrongToken.statusCode).toBe(401);
    expect(missingSignature.statusCode).toBe(401);
    expect(missingSignature.json()).toEqual({ detail: 'missing_signature' });
    expect(invalidSignature.statusCode).toBe(401);
    expect(invalidSignature.json()).toEqual({ detail: 'invalid_signature' });
    expect(verifyPayloadSignature).toHaveBeenCalledOnce();

    await app.close();
  });

  it('returns duplicate replays and successful publishes without published timestamps', async () => {
    const reservePublishLog = vi
      .fn()
      .mockReturnValueOnce({ duplicate: true, reservationKey: 'reservation-duplicate' })
      .mockReturnValueOnce({ duplicate: false, reservationKey: 'reservation-success' });
    const finalizePublishLog = vi.fn();
    const publishGatewayReply = vi.fn(() => ({ published: true, reason: undefined }));
    const { app } = createApp({ reservePublishLog, finalizePublishLog, publishGatewayReply });

    const duplicate = await app.inject({ method: 'POST', url: '/gateway/publish', payload });
    const success = await app.inject({
      method: 'POST',
      url: '/gateway/publish',
      headers: { 'x-trace-id': 'trace-header' },
      payload,
    });

    expect(duplicate.json()).toMatchObject({
      ok: true,
      published: false,
      duplicate: true,
      reason: 'idempotent_replay',
    });
    expect(success.json()).toEqual({
      ok: true,
      published: true,
      comment_id: 'comment-1',
      published_at: null,
      trace_id: 'trace-header',
    });
    expect(finalizePublishLog).toHaveBeenCalledWith(
      expect.objectContaining({ reservationKey: 'reservation-success', status: 'published', publishedAt: undefined }),
    );

    await app.close();
  });

  it('uses platform publish metadata and finalizes failed and successful platform attempts', async () => {
    const finalizePublishLog = vi.fn();
    const publishPlatformReply = vi
      .fn()
      .mockResolvedValueOnce({ published: false, reason: undefined })
      .mockResolvedValueOnce({
        published: true,
        reason: 'published',
        publishedAt: new Date('2026-06-09T00:00:00.000Z'),
      });
    const { app } = createApp({
      finalizePublishLog,
      publishPlatformReply,
      createTraceId: () => 'trace-platform',
    });

    const failed = await app.inject({
      method: 'POST',
      url: '/gateway/publish/qq',
      payload: {
        ...payload,
        canonical_id: 'qq:comment-1',
        container_id: 'room-1',
        user_id: 'user-1',
        parent_external_id: 'parent-1',
        routing_metadata: { scene: 'comment' },
      },
    });
    const success = await app.inject({ method: 'POST', url: '/gateway/publish/qq', payload });

    expect(failed.statusCode).toBe(200);
    expect(failed.json()).toMatchObject({ ok: false, reason: 'publish_failed', trace_id: 'trace-platform' });
    expect(success.json()).toMatchObject({
      ok: true,
      published: true,
      comment_id: 'comment-1',
      published_at: '2026-06-09T00:00:00.000Z',
    });
    expect(publishPlatformReply).toHaveBeenCalledWith(
      expect.objectContaining({
        platform: 'qq',
        canonicalId: 'qq:comment-1',
        containerId: 'room-1',
        userId: 'user-1',
        parentExternalId: 'parent-1',
        routingMetadata: { scene: 'comment' },
      }),
    );
    expect(finalizePublishLog).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ status: 'failed', failureReason: 'publish_failed', source: 'manual' }),
    );
    expect(finalizePublishLog).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ status: 'published', source: 'qq-source' }),
    );

    await app.close();
  });

  it('returns Prisma backed gateway publish logs with parsed filters', async () => {
    prisma.publishLog.count.mockResolvedValue(1);
    prisma.publishLog.findMany.mockResolvedValue([
      {
        id: 7,
        platform: 'bilibili',
        canonical_comment_id: 'bilibili:c-1',
        comment_id: 'c-1',
        reply_hash: 'hash',
        source: 'manual',
        status: 'published',
        published_at: new Date('2026-06-09T00:00:00.000Z'),
        failure_reason: null,
        created_at: new Date('2026-06-09T00:00:01.000Z'),
      },
    ]);
    const { app } = createApp({ settings: buildSettings({ apiKey: 'admin-key' }) });

    const response = await app.inject({
      method: 'GET',
      url: '/gateway/publish-logs?status=published&limit=999&offset=2',
      headers: { 'x-api-key': 'admin-key' },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      ok: true,
      total: 1,
      items: [
        {
          id: 7,
          platform: 'bilibili',
          canonical_comment_id: 'bilibili:c-1',
          comment_id: 'c-1',
          reply_hash: 'hash',
          source: 'manual',
          status: 'published',
          published_at: '2026-06-09T00:00:00.000Z',
          failure_reason: null,
          created_at: '2026-06-09T00:00:01.000Z',
        },
      ],
    });
    expect(prisma.publishLog.count).toHaveBeenCalledWith({ where: { status: 'published' } });
    expect(prisma.publishLog.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ skip: 2, take: 500, where: { status: 'published' } }),
    );

    await app.close();
  });

  it('rejects unauthorized gateway log aliases and serializes missing log timestamps', async () => {
    prisma.publishLog.count.mockResolvedValue(1);
    prisma.publishLog.findMany.mockResolvedValue([
      {
        id: 8,
        platform: 'qq',
        canonical_comment_id: 'qq:c-8',
        comment_id: 'c-8',
        reply_hash: 'hash-8',
        source: 'qq-sidecar',
        status: 'failed',
        published_at: null,
        failure_reason: 'publish_failed',
        created_at: null,
      },
    ]);
    const { app } = createApp({ settings: buildSettings({ apiKey: 'admin-key' }) });

    const unauthorizedPublishLogs = await app.inject({ method: 'GET', url: '/gateway/publish-logs' });
    const unauthorizedAdminLogs = await app.inject({ method: 'GET', url: '/api/admin/gateway/logs' });
    const unauthorizedAdminPublishLogs = await app.inject({ method: 'GET', url: '/api/admin/gateway/publish-logs' });
    const logs = await app.inject({
      method: 'GET',
      url: '/gateway/publish-logs',
      headers: { 'x-api-key': 'admin-key' },
    });

    expect(unauthorizedPublishLogs.statusCode).toBe(401);
    expect(unauthorizedAdminLogs.statusCode).toBe(401);
    expect(unauthorizedAdminPublishLogs.statusCode).toBe(401);
    expect(logs.json().items[0]).toMatchObject({
      id: 8,
      published_at: null,
      created_at: null,
      failure_reason: 'publish_failed',
    });
    expect(prisma.publishLog.count).toHaveBeenCalledWith({ where: {} });

    await app.close();
  });

  it('normalizes admin gateway log aliases and preserves alias envelope differences', async () => {
    const listAdminGatewayLogs = vi.fn(() => ({
      total: 1,
      items: [
        {
          id: 2,
          comment_id: 'c-2',
          published_at: new Date('2026-06-09T00:00:02.000Z'),
          created_at: '2026-06-09T00:00:03.000Z',
        },
      ],
    }));
    const { app } = createApp({
      settings: buildSettings({ apiKey: 'admin-key' }),
      listAdminGatewayLogs,
    });

    const logs = await app.inject({
      method: 'GET',
      url: '/api/admin/gateway/logs?comment_id=c-2&limit=500',
      headers: { 'x-api-key': 'admin-key' },
    });
    const publishLogs = await app.inject({
      method: 'GET',
      url: '/api/admin/gateway/publish-logs?comment_id=c-2&limit=500',
      headers: { 'x-api-key': 'admin-key' },
    });

    expect(logs.json()).toMatchObject({ ok: true, total: 1 });
    expect(publishLogs.json()).toMatchObject({ total: 1 });
    expect(publishLogs.json()).not.toHaveProperty('ok');
    expect(logs.json().items[0]).toMatchObject({
      published_at: '2026-06-09T00:00:02.000Z',
      created_at: '2026-06-09T00:00:03.000Z',
    });
    expect(listAdminGatewayLogs).toHaveBeenCalledWith({ commentId: 'c-2', limit: 200 });

    await app.close();
  });

  it('binds platform + x-timestamp in HMAC, enforces ±300s window, and rejects replays (W0-06)', async () => {
    process.env.GATEWAY_HMAC_REQUIRE_TIMESTAMP = 'true';
    const secret = 'hmac-secret-w006';
    const { app } = createApp({
      settings: buildSettings({
        apiKey: 'api-key',
        gatewayToken: 'token',
        gatewayHmacSecret: secret,
      }),
      gatewaySignaturePayload,
      verifyPayloadSignature: defaultVerifyPayloadSignature,
    });

    const parsed = parsePublishPayload(payload)!;
    const nowSec = Math.floor(Date.now() / 1000);
    const ts = String(nowSec);
    const douyinSignedPayload = gatewaySignaturePayload(parsed, { platform: 'douyin', timestamp: ts });
    const douyinSig = signCanonicalPayload(douyinSignedPayload, secret);

    // 1. Missing x-timestamp rejected when timestamp enforcement is active
    const missingTs = await app.inject({
      method: 'POST',
      url: '/gateway/publish/douyin',
      headers: {
        'x-api-key': 'api-key',
        authorization: 'Bearer token',
        'x-signature': douyinSig,
      },
      payload,
    });
    expect(missingTs.statusCode).toBe(401);
    expect(missingTs.json()).toEqual({ detail: 'timestamp_out_of_window' });

    // 2. Stale (>300s), future (>300s), and malformed x-timestamp rejected
    for (const badTs of [String(nowSec - 301), String(nowSec + 301), 'not-a-ts']) {
      const badTsSig = signCanonicalPayload(
        gatewaySignaturePayload(parsed, { platform: 'douyin', timestamp: badTs }),
        secret,
      );
      const res = await app.inject({
        method: 'POST',
        url: '/gateway/publish/douyin',
        headers: {
          'x-api-key': 'api-key',
          authorization: 'Bearer token',
          'x-timestamp': badTs,
          'x-signature': badTsSig,
        },
        payload,
      });
      expect(res.statusCode).toBe(401);
      expect(res.json()).toEqual({ detail: 'timestamp_out_of_window' });
    }

    // 3. Cross-platform replay (signature bound to 'douyin' sent to '/gateway/publish/qq') rejected
    const crossPlatform = await app.inject({
      method: 'POST',
      url: '/gateway/publish/qq',
      headers: {
        'x-api-key': 'api-key',
        authorization: 'Bearer token',
        'x-timestamp': ts,
        'x-signature': douyinSig,
      },
      payload,
    });
    expect(crossPlatform.statusCode).toBe(401);
    expect(crossPlatform.json()).toEqual({ detail: 'invalid_signature' });

    // 4. First valid signed request succeeds
    const okRes = await app.inject({
      method: 'POST',
      url: '/gateway/publish/douyin',
      headers: {
        'x-api-key': 'api-key',
        authorization: 'Bearer token',
        'x-timestamp': ts,
        'x-signature': douyinSig,
      },
      payload,
    });
    expect(okRes.statusCode).toBe(200);
    expect(okRes.json()).toMatchObject({ ok: true, published: true });

    // 5. Replaying exact same signed request within 300s is rejected (in-memory fallback)
    const replayRes = await app.inject({
      method: 'POST',
      url: '/gateway/publish/douyin',
      headers: {
        'x-api-key': 'api-key',
        authorization: 'Bearer token',
        'x-timestamp': ts,
        'x-signature': douyinSig,
      },
      payload,
    });
    expect(replayRes.statusCode).toBe(401);
    expect(replayRes.json()).toEqual({ detail: 'replay_detected' });

    // 6. Shared runtime store (Redis-backed anti-replay) detects replay across instances
    const counters = new Map<string, number>();
    setSharedRuntimeStoreForTest({
      get: async () => null,
      set: async () => {},
      del: async () => {},
      incrBy: async (key: string, by = 1) => {
        const next = (counters.get(key) ?? 0) + by;
        counters.set(key, next);
        return next;
      },
    });
    const nonceSig = signCanonicalPayload(
      gatewaySignaturePayload(parsed, { platform: 'douyin', timestamp: ts, nonce: 'nonce-redis-1' }),
      secret,
    );
    const firstShared = await app.inject({
      method: 'POST',
      url: '/gateway/publish/douyin',
      headers: {
        'x-api-key': 'api-key',
        authorization: 'Bearer token',
        'x-timestamp': ts,
        'x-nonce': 'nonce-redis-1',
        'x-signature': nonceSig,
      },
      payload,
    });
    expect(firstShared.statusCode).toBe(200);
    // Simulate second process with empty local replay cache hitting same shared store
    __resetGatewayReplayCacheForTest();
    const secondShared = await app.inject({
      method: 'POST',
      url: '/gateway/publish/douyin',
      headers: {
        'x-api-key': 'api-key',
        authorization: 'Bearer token',
        'x-timestamp': ts,
        'x-nonce': 'nonce-redis-1',
        'x-signature': nonceSig,
      },
      payload,
    });
    expect(secondShared.statusCode).toBe(401);
    expect(secondShared.json()).toEqual({ detail: 'replay_detected' });

    await app.close();
  });

  it('short-circuits dry_run before reservePublishLog and finalizes reservation on unexpected dispatch throw (W0-02)', async () => {
    const reservePublishLog = vi.fn(() => ({ duplicate: false, reservationKey: 'reservation-throw' }));
    const finalizePublishLog = vi.fn();
    const publishGatewayReply = vi.fn();

    const dryApp = createApp({
      settings: buildSettings({ publisherMode: 'dry_run' }),
      reservePublishLog,
      finalizePublishLog,
      publishGatewayReply,
    });
    const dryRes = await dryApp.app.inject({
      method: 'POST',
      url: '/gateway/publish',
      payload,
    });
    expect(dryRes.statusCode).toBe(200);
    expect(dryRes.json()).toMatchObject({ ok: true, published: true, reason: 'dry_run_skipped' });
    expect(reservePublishLog).not.toHaveBeenCalled();
    expect(publishGatewayReply).not.toHaveBeenCalled();
    await dryApp.app.close();

    // Unexpected throw after reservePublishLog must finalize reservation as 'failed' (no pending zombie)
    const throwingGateway = vi.fn().mockRejectedValueOnce(new Error('connect ECONNREFUSED'));
    const throwApp = createApp({
      settings: buildSettings({ publisherMode: 'real_publish' }),
      reservePublishLog,
      finalizePublishLog,
      publishGatewayReply: throwingGateway,
      normalizePublishFailureReason: (reason) => (reason?.includes('ECONNREFUSED') ? 'network_error' : 'publish_failed'),
    });
    const throwRes = await throwApp.app.inject({
      method: 'POST',
      url: '/gateway/publish',
      payload,
    });
    expect(throwRes.statusCode).toBe(200);
    expect(throwRes.json()).toMatchObject({ ok: false, published: false, reason: 'network_error' });
    expect(reservePublishLog).toHaveBeenCalledOnce();
    expect(finalizePublishLog).toHaveBeenCalledWith(
      expect.objectContaining({
        reservationKey: 'reservation-throw',
        status: 'failed',
        failureReason: 'network_error',
      }),
    );
    await throwApp.app.close();
  });

  it('uses 2x HMAC window TTL (600s) for gateway anti-replay and enforces cross-instance Redis revocation on log routes (STD-001/STD-002)', async () => {
    const secret = 'hmac-secret-2x-window';
    const settings = buildSettings({
      apiKey: 'api-key',
      adminSessionSecret: 'gateway-log-session-secret',
      adminSessionTtlSeconds: 3600,
      gatewayToken: 'token',
      gatewayHmacSecret: secret,
    });
    const capturedTtls: number[] = [];
    const sharedMap = new Map<string, string>();
    const counters = new Map<string, number>();
    setSharedRuntimeStoreForTest({
      async get(key) {
        return sharedMap.get(key) ?? null;
      },
      async set(key, value) {
        sharedMap.set(key, value);
      },
      async del(key) {
        sharedMap.delete(key);
      },
      async incrBy(key, by = 1, ttlMs = 0) {
        capturedTtls.push(ttlMs);
        const next = (counters.get(key) ?? 0) + by;
        counters.set(key, next);
        return next;
      },
    });

    prisma.publishLog.count.mockResolvedValue(0);
    prisma.publishLog.findMany.mockResolvedValue([]);

    const { app } = createApp({
      settings,
      checkApiKey: (request, reply) => checkApiKey(request, reply, settings),
      verifyPayloadSignature: defaultVerifyPayloadSignature,
      gatewaySignaturePayload,
    });

    try {
      const ts = String(Math.floor(Date.now() / 1000) + 120);
      const parsed = parsePublishPayload(payload)!;
      const sig = createHmac('sha256', secret)
        .update(stableStringify(gatewaySignaturePayload(parsed, { platform: 'douyin', timestamp: ts, nonce: 'n-2x' })), 'utf8')
        .digest('hex');

      const publishRes = await app.inject({
        method: 'POST',
        url: '/gateway/publish/douyin',
        headers: {
          'x-api-key': 'api-key',
          authorization: 'Bearer token',
          'x-timestamp': ts,
          'x-nonce': 'n-2x',
          'x-signature': sig,
        },
        payload,
      });
      expect(publishRes.statusCode).toBe(200);
      expect(capturedTtls).toContain(600_000);

      // 日志读取端点在跨进程 Redis 吊销后必须返回 401
      const token = issueAdminSession(settings)!.token;
      const beforeRevoke = await app.inject({
        method: 'GET',
        url: '/gateway/publish-logs',
        headers: { cookie: `${ADMIN_SESSION_COOKIE_NAME}=${token}` },
      });
      expect(beforeRevoke.statusCode).toBe(200);

      await revokeAdminSessionToken(token, settings);
      __resetRevokedAdminSessionsForTest();

      const afterRevoke = await app.inject({
        method: 'GET',
        url: '/gateway/publish-logs',
        headers: { cookie: `${ADMIN_SESSION_COOKIE_NAME}=${token}` },
      });
      expect(afterRevoke.statusCode).toBe(401);
    } finally {
      __resetGatewayReplayCacheForTest();
      __resetRevokedAdminSessionsForTest();
      __resetSharedRuntimeStoreForTest();
      await app.close();
    }
  });
});
