import { createHmac } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';

import {
  __resetSharedRuntimeStoreForTest,
  setSharedRuntimeStoreForTest,
  type SharedRuntimeStore,
} from '../src/lib/shared-runtime-state.js';
import {
  ADMIN_SESSION_COOKIE_NAME,
  __resetRevokedAdminSessionsForTest,
  buildAdminSessionCookie,
  buildClearAdminSessionCookie,
  deriveAdminSessionSecretFromApiKey,
  isSameOriginCsrfSafe,
  isSecureRequest,
  issueAdminSession,
  resolveAdminSessionSecret,
  revokeAdminSessionToken,
  verifyAdminSessionFromRequest,
  verifyAdminSessionFromRequestAsync,
  verifyAdminSessionToken,
  verifyAdminSessionTokenAsync,
} from '../src/server/admin-auth.js';
import type { RuntimeSettings } from '../src/server/contracts.js';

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
    publisherMode: 'manual_queue',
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
    platformBilibiliEnabled: false,
    platformQqEnabled: false,
    platformDouyinEnabled: false,
    platformKuaishouEnabled: false,
    platformBilibiliPublishSource: 'bilibili-bot',
    platformQqPublishSource: 'qq-sidecar',
    platformDouyinPublishSource: 'douyin-bot',
    platformKuaishouPublishSource: 'kuaishou-bot',
    ...overrides,
  };
}

function encodePayload(payload: unknown): string {
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
}

describe('admin auth session helpers', () => {
  afterEach(() => {
    __resetRevokedAdminSessionsForTest();
    __resetSharedRuntimeStoreForTest();
  });

  it('uses explicit admin session secrets before derived API-key subkeys and returns null without either', () => {
    expect(
      resolveAdminSessionSecret(buildSettings({ adminSessionSecret: ' session-secret ', apiKey: 'api-key' })),
    ).toBe('session-secret');
    const derived = resolveAdminSessionSecret(buildSettings({ adminSessionSecret: ' ', apiKey: ' api-key ' }));
    expect(derived).toBe(deriveAdminSessionSecretFromApiKey('api-key'));
    expect(derived).not.toBe('api-key');
    expect(resolveAdminSessionSecret(buildSettings())).toBeNull();
    expect(issueAdminSession(buildSettings())).toBeNull();
    expect(verifyAdminSessionToken('token', buildSettings())).toBe(false);
  });

  it('normalizes invalid, minimum, and maximum TTL values when issuing sessions', () => {
    const now = Date.UTC(2026, 5, 8, 0, 0, 0);

    const defaultTtl = issueAdminSession(
      buildSettings({ adminSessionSecret: 'secret', adminSessionTtlSeconds: Number.NaN }),
      now,
    );
    const minTtl = issueAdminSession(buildSettings({ adminSessionSecret: 'secret', adminSessionTtlSeconds: 1 }), now);
    const maxTtl = issueAdminSession(
      buildSettings({ adminSessionSecret: 'secret', adminSessionTtlSeconds: 60 * 60 * 24 * 30 }),
      now,
    );

    expect(defaultTtl?.expiresAt).toBe('2026-06-08T12:00:00.000Z');
    expect(minTtl?.expiresAt).toBe('2026-06-08T00:01:00.000Z');
    expect(maxTtl?.expiresAt).toBe('2026-06-15T00:00:00.000Z');
  });

  it('verifies issued tokens and rejects malformed, expired, or tampered tokens', () => {
    const now = Date.UTC(2026, 5, 8, 0, 0, 0);
    const settings = buildSettings({ adminSessionSecret: 'secret', adminSessionTtlSeconds: 3600 });
    const issued = issueAdminSession(settings, now);

    expect(issued).not.toBeNull();
    expect(verifyAdminSessionToken(` ${issued?.token} `, settings, now + 1000)).toBe(true);
    expect(verifyAdminSessionToken('', settings, now)).toBe(false);
    expect(verifyAdminSessionToken('payloadonly', settings, now)).toBe(false);
    expect(
      verifyAdminSessionToken(`${encodePayload({ v: 'wrong', scope: 'admin', exp: now + 1 })}.sig`, settings, now),
    ).toBe(false);
    expect(
      verifyAdminSessionToken(
        `${encodePayload({ v: 'admin-session-v1', scope: 'user', exp: now + 1 })}.sig`,
        settings,
        now,
      ),
    ).toBe(false);
    expect(
      verifyAdminSessionToken(
        `${encodePayload({ v: 'admin-session-v1', scope: 'admin', exp: now - 1 })}.sig`,
        settings,
        now,
      ),
    ).toBe(false);
    expect(
      verifyAdminSessionToken(
        `${encodePayload({ v: 'admin-session-v1', scope: 'admin', exp: now + 1 })}.sig`,
        settings,
        now,
      ),
    ).toBe(false);
    expect(verifyAdminSessionToken(`${issued?.token}extra`, settings, now)).toBe(false);
  });

  it('verifies signature before parsing JSON and rejects multi-segment or signed invalid-JSON tokens (IMP-M01)', () => {
    const settings = buildSettings({ apiKey: 'api-key' });
    const encodedPayload = Buffer.from('not-json', 'utf8').toString('base64url');

    expect(verifyAdminSessionToken(`${encodedPayload}.sig`, settings)).toBe(false);
    expect(verifyAdminSessionToken('a.b.c', settings)).toBe(false);

    const derivedSecret = deriveAdminSessionSecretFromApiKey('api-key');
    const validSigForInvalidJson = createHmac('sha256', derivedSecret).update(encodedPayload, 'utf8').digest('base64url');
    expect(verifyAdminSessionToken(`${encodedPayload}.${validSigForInvalidJson}`, settings)).toBe(false);
  });

  it('revokes session nonces locally and across instances via shared-runtime-state', async () => {
    const storeMap = new Map<string, string>();
    const store: SharedRuntimeStore = {
      async get(key) {
        return storeMap.get(key) ?? null;
      },
      async set(key, value) {
        storeMap.set(key, value);
      },
      async del(key) {
        storeMap.delete(key);
      },
      async incrBy() {
        return null;
      },
    };
    setSharedRuntimeStoreForTest(store);

    const now = Date.UTC(2026, 5, 8, 0, 0, 0);
    const settings = buildSettings({ apiKey: 'master-key', adminSessionTtlSeconds: 3600 });
    const session = issueAdminSession(settings, now);
    expect(session).not.toBeNull();
    const token = session!.token;

    expect(verifyAdminSessionToken(token, settings, now + 1000)).toBe(true);
    await expect(verifyAdminSessionTokenAsync(token, settings, now + 1000)).resolves.toBe(true);

    const revoked = await revokeAdminSessionToken(token, settings, now + 1000);
    expect(revoked.revoked).toBe(true);
    expect(verifyAdminSessionToken(token, settings, now + 2000)).toBe(false);

    // 模拟另一台 API 实例：清空进程内 Map，但共享存储中仍保留吊销记录
    __resetRevokedAdminSessionsForTest();
    await expect(verifyAdminSessionTokenAsync(token, settings, now + 2000)).resolves.toBe(false);
    // 查询命中共享存储后同步回本地缓存，后续同步校验也立即拒绝
    expect(verifyAdminSessionToken(token, settings, now + 2000)).toBe(false);
  });

  it('builds HttpOnly session cookies and enforces same-origin CSRF checks for cookie auth', async () => {
    expect(buildAdminSessionCookie('tok', 3600)).toBe(
      `${ADMIN_SESSION_COOKIE_NAME}=tok; HttpOnly; SameSite=Lax; Path=/; Max-Age=3600`,
    );
    expect(buildAdminSessionCookie('tok', 3600, { secure: true })).toContain('; Secure');
    expect(buildClearAdminSessionCookie({ secure: true })).toBe(
      `${ADMIN_SESSION_COOKIE_NAME}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0; Secure`,
    );

    const now = Date.UTC(2026, 5, 8, 0, 0, 0);
    const settings = buildSettings({ apiKey: 'master-key', adminSessionTtlSeconds: 3600 });
    const token = issueAdminSession(settings, now)!.token;
    const cookieHeader = `foo=bar; ${ADMIN_SESSION_COOKIE_NAME}=${token}`;

    // GET 请求使用 cookie 无需额外 CSRF 头
    expect(
      verifyAdminSessionFromRequest({ method: 'GET', headers: { cookie: cookieHeader } }, settings, now + 100),
    ).toEqual({ authenticated: true, source: 'cookie', token });

    // 状态变更请求使用同源 Origin 或 Sec-Fetch-Site: same-origin 通过
    expect(
      isSameOriginCsrfSafe({
        method: 'POST',
        protocol: 'https',
        headers: { origin: 'https://admin.example.com', host: 'admin.example.com' },
      }),
    ).toBe(true);
    expect(
      verifyAdminSessionFromRequest(
        {
          method: 'POST',
          protocol: 'http',
          headers: { cookie: cookieHeader, origin: 'http://localhost:3000', host: 'localhost:3000' },
        },
        settings,
        now + 100,
      ),
    ).toEqual({ authenticated: true, source: 'cookie', token });
    expect(
      verifyAdminSessionFromRequest(
        {
          method: 'POST',
          headers: { cookie: cookieHeader, 'sec-fetch-site': 'same-origin' },
        },
        settings,
        now + 100,
      ),
    ).toEqual({ authenticated: true, source: 'cookie', token });

    // 跨站 Origin、cross-site Sec-Fetch-Site 或缺少 CSRF 头均拒绝
    expect(
      verifyAdminSessionFromRequest(
        {
          method: 'POST',
          protocol: 'http',
          headers: { cookie: cookieHeader, origin: 'https://evil.example', host: 'localhost:3000' },
        },
        settings,
        now + 100,
      ),
    ).toEqual({ authenticated: false, reason: 'csrf_check_failed' });
    expect(
      verifyAdminSessionFromRequest(
        {
          method: 'POST',
          headers: { cookie: cookieHeader, 'sec-fetch-site': 'cross-site' },
        },
        settings,
        now + 100,
      ),
    ).toEqual({ authenticated: false, reason: 'csrf_check_failed' });
    expect(
      verifyAdminSessionFromRequest({ method: 'POST', headers: { cookie: cookieHeader } }, settings, now + 100),
    ).toEqual({ authenticated: false, reason: 'csrf_check_failed' });

    // 显式携带 x-api-key 时不走 cookie fallback
    expect(
      verifyAdminSessionFromRequest(
        { method: 'GET', headers: { cookie: cookieHeader, 'x-api-key': 'other' } },
        settings,
        now + 100,
      ),
    ).toEqual({ authenticated: false, reason: 'api_key_header_present' });

    await expect(
      verifyAdminSessionFromRequestAsync({ method: 'GET', headers: { cookie: cookieHeader } }, settings, now + 100),
    ).resolves.toEqual({ authenticated: true, source: 'cookie', token });
  });

  it('honors x-forwarded-proto and x-forwarded-host only when trustProxy is enabled (STD-006)', () => {
    const previousTrustProxy = process.env.TRUST_PROXY;
    delete process.env.TRUST_PROXY;

    try {
      expect(isSecureRequest({ protocol: 'http', headers: { 'x-forwarded-proto': 'https' } })).toBe(false);
      expect(
        isSecureRequest({ protocol: 'http', headers: { 'x-forwarded-proto': 'https' } }, { trustProxy: true }),
      ).toBe(true);
      expect(isSecureRequest({ protocol: 'https', headers: {} })).toBe(true);

      // 未开启 trustProxy 时，伪造 x-forwarded-host 无法绕过同源校验
      expect(
        isSameOriginCsrfSafe({
          method: 'POST',
          protocol: 'http',
          headers: {
            origin: 'https://evil.example',
            host: 'admin.internal:8000',
            'x-forwarded-host': 'evil.example',
            'x-forwarded-proto': 'https',
          },
        }),
      ).toBe(false);

      // 显式开启 trustProxy 时，反向代理写入的 x-forwarded-host / x-forwarded-proto 生效
      expect(
        isSameOriginCsrfSafe(
          {
            method: 'POST',
            protocol: 'http',
            headers: {
              origin: 'https://admin.example.com',
              host: '127.0.0.1:8000',
              'x-forwarded-host': 'admin.example.com',
              'x-forwarded-proto': 'https',
            },
          },
          { trustProxy: true },
        ),
      ).toBe(true);

      process.env.TRUST_PROXY = '1';
      expect(isSecureRequest({ protocol: 'http', headers: { 'x-forwarded-proto': 'https' } })).toBe(true);
    } finally {
      if (previousTrustProxy === undefined) {
        delete process.env.TRUST_PROXY;
      } else {
        process.env.TRUST_PROXY = previousTrustProxy;
      }
    }
  });
});
