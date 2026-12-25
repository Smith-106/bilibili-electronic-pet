import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    observabilityEvent: {
      groupBy: vi.fn(),
      count: vi.fn(),
      createMany: vi.fn(),
      create: vi.fn(),
    },
    publishLog: {
      count: vi.fn(),
    },
  },
}));

vi.mock('../src/lib/prisma.js', async () => {
  const actual = await vi.importActual<typeof import('../src/lib/prisma.js')>('../src/lib/prisma.js');
  return {
    ...actual,
    getPrisma: () => prismaMock,
  };
});

import { resolveDatabaseUrl } from '../src/lib/prisma.js';
import {
  assertSafeOutboundUrl,
  normalizeBaseUrl,
  resolveBilibiliUrlGuardOptions,
  UnsafeOutboundUrlError,
} from '../src/lib/outbound-url-guard.js';
import {
  __resetSharedRuntimeStoreForTest,
  setSharedRuntimeStoreForTest,
} from '../src/lib/shared-runtime-state.js';
import { __resetObservabilityBufferForTest } from '../src/services/observability.js';
import {
  defaultGetObservabilitySummary,
  defaultIsBackoffActiveRateExceeded,
} from '../src/server/defaults/observability-gates.js';
import {
  buildDefaultSettings,
  computeBilibiliAuthProbeCacheKey,
} from '../src/server/defaults/publish-diagnostics-capability.js';

const trackedEnvKeys = [
  'BILIBILI_ALLOW_CUSTOM_BASE_URL',
  'BILIBILI_POLL_INTERVAL_SECONDS',
  'NODE_ENV',
  'OBSERVABILITY_DROP_WINDOW_SECONDS',
] as const;

const originalEnv = Object.fromEntries(trackedEnvKeys.map((key) => [key, process.env[key]])) as Record<
  (typeof trackedEnvKeys)[number],
  string | undefined
>;

function restoreEnv(): void {
  for (const key of trackedEnvKeys) {
    if (originalEnv[key] === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = originalEnv[key];
    }
  }
}

beforeEach(() => {
  restoreEnv();
  __resetSharedRuntimeStoreForTest();
  __resetObservabilityBufferForTest();
  prismaMock.observabilityEvent.groupBy.mockReset();
  prismaMock.observabilityEvent.count.mockReset();
  prismaMock.publishLog.count.mockReset();
});

afterEach(() => {
  restoreEnv();
  __resetSharedRuntimeStoreForTest();
  __resetObservabilityBufferForTest();
  vi.restoreAllMocks();
});

describe('W1-02 observability-gates readiness contracts', () => {
  it('includes shadowbanned in backoff_active_rate denominator and fails closed when publishIntentCount===0 && backoffAppliedCount>0', async () => {
    // Case 1: backoff fired while publishIntentCount is 0 -> fail-closed true
    prismaMock.observabilityEvent.count.mockResolvedValueOnce(2);
    prismaMock.publishLog.count.mockResolvedValueOnce(0);
    await expect(defaultIsBackoffActiveRateExceeded()).resolves.toBe(true);
    expect(prismaMock.publishLog.count).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          status: { in: ['published', 'failed', 'shadowbanned'] },
        }),
      }),
    );

    // Case 2: neither backoff nor publish attempts -> false (idle healthy)
    prismaMock.observabilityEvent.count.mockResolvedValueOnce(0);
    prismaMock.publishLog.count.mockResolvedValueOnce(0);
    await expect(defaultIsBackoffActiveRateExceeded()).resolves.toBe(false);

    // Case 3: 1 backoff out of 4 delivery attempts (incl. shadowbanned) = 0.25 < 0.30 -> false
    prismaMock.observabilityEvent.count.mockResolvedValueOnce(1);
    prismaMock.publishLog.count.mockResolvedValueOnce(4);
    await expect(defaultIsBackoffActiveRateExceeded()).resolves.toBe(false);
  });

  it('aggregates canonical antirisk signal events without backoff_applied double-counting and reads shared drop_count', async () => {
    const backing = new Map<string, string>([['bili-pet:runtime:obs:drop_count', '7']]);
    setSharedRuntimeStoreForTest({
      async get(key) {
        return backing.get(key) ?? null;
      },
      async set(key, value) {
        backing.set(key, value);
      },
      async del(key) {
        backing.delete(key);
      },
      async incrBy(key, delta) {
        const next = Number.parseInt(backing.get(key) ?? '0', 10) + delta;
        backing.set(key, String(next));
        return next;
      },
    });

    prismaMock.observabilityEvent.groupBy.mockResolvedValueOnce([
      { error_subclass: 'behavior_anomaly', _count: { _all: 2 } },
      { error_subclass: 'shadowban', _count: { _all: 1 } },
    ]);

    const res = await defaultGetObservabilitySummary({ windowMinutes: 60 });
    expect(res).toEqual({
      ok: true,
      summary: {
        window_minutes: 60,
        by_error_subclass: {
          behavior_anomaly: 2,
          shadowban: 1,
        },
        observability_drop_count: 7,
      },
    });
    expect(prismaMock.observabilityEvent.groupBy).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          event_type: {
            in: ['antirisk_signal_detected', 'reply_visibility_check', 'account_alive_probe_failed'],
          },
        }),
      }),
    );
  });
});

describe('W1-02 outbound-url-guard SSRF & scheme checks', () => {
  it('blocks disallowed schemes, embedded credentials, and always blocks cloud metadata even when allowPrivate=true', () => {
    expect(() => assertSafeOutboundUrl('file:///etc/passwd', { allowPrivate: true, allowHttp: true })).toThrow(
      UnsafeOutboundUrlError,
    );
    expect(() => assertSafeOutboundUrl('gopher://127.0.0.1:6379/', { allowPrivate: true, allowHttp: true })).toThrow(
      UnsafeOutboundUrlError,
    );
    expect(() => assertSafeOutboundUrl('http://api.bilibili.com/x/v2/reply')).toThrow(UnsafeOutboundUrlError);
    expect(() => assertSafeOutboundUrl('https://user:pass@api.bilibili.com/x')).toThrow(UnsafeOutboundUrlError);

    for (const metaUrl of [
      'http://169.254.169.254/latest/meta-data/',
      'https://169.254.169.254/latest/meta-data/',
      'http://metadata.google.internal/computeMetadata/v1/',
      'http://100.100.100.200/latest/meta-data/',
      'http://[fd00:ec2::254]/latest/meta-data/',
      'http://[::ffff:169.254.169.254]/latest/meta-data/',
      'http://[fe80::1]/',
    ]) {
      expect(() => assertSafeOutboundUrl(metaUrl, { allowPrivate: true, allowHttp: true })).toThrow(
        UnsafeOutboundUrlError,
      );
    }
  });

  it('isolates private/loopback networks by default while allowing local Ollama/sidecar when allowPrivate=true', () => {
    expect(() => assertSafeOutboundUrl('https://127.0.0.1/chat/completions')).toThrow(UnsafeOutboundUrlError);
    expect(() => assertSafeOutboundUrl('https://10.0.0.5/chat/completions')).toThrow(UnsafeOutboundUrlError);
    expect(() => assertSafeOutboundUrl('https://ollama/chat/completions')).toThrow(UnsafeOutboundUrlError);

    expect(assertSafeOutboundUrl('http://127.0.0.1:11434/chat/completions', { allowPrivate: true, allowHttp: true }).hostname).toBe('127.0.0.1');
    expect(assertSafeOutboundUrl('http://sidecar:8080/publish', { allowPrivate: true, allowHttp: true }).hostname).toBe('sidecar');
    expect(normalizeBaseUrl('https://api.bilibili.com///')).toBe('https://api.bilibili.com');
  });

  it('enforces api.bilibili.com in production unless BILIBILI_ALLOW_CUSTOM_BASE_URL=true', () => {
    process.env.NODE_ENV = 'production';
    delete process.env.BILIBILI_ALLOW_CUSTOM_BASE_URL;

    const prodOpts = resolveBilibiliUrlGuardOptions();
    expect(prodOpts.allowedHosts).toEqual(['api.bilibili.com']);
    expect(() => assertSafeOutboundUrl('https://evil.example.com/x/v2/reply/add', prodOpts)).toThrow(
      UnsafeOutboundUrlError,
    );
    expect(assertSafeOutboundUrl('https://api.bilibili.com/x/v2/reply/add', prodOpts).hostname).toBe(
      'api.bilibili.com',
    );

    process.env.BILIBILI_ALLOW_CUSTOM_BASE_URL = 'true';
    const overrideOpts = resolveBilibiliUrlGuardOptions();
    expect(overrideOpts.allowedHosts).toBeUndefined();
    expect(assertSafeOutboundUrl('https://proxy.example.com/x/v2/reply/add', overrideOpts).hostname).toBe(
      'proxy.example.com',
    );
  });
});

describe('W1-02 prisma URL preservation & diagnostics SHA-256 cache key', () => {
  it('preserves ?query and #hash suffixes on file: SQLite URLs without altering :memory:', () => {
    const resolved = resolveDatabaseUrl('file:./dev.db?connection_limit=1&socket_timeout=5#main');
    expect(resolved.startsWith('file:')).toBe(true);
    expect(resolved.endsWith('dev.db?connection_limit=1&socket_timeout=5#main')).toBe(true);
    expect(resolveDatabaseUrl('file::memory:?cache=shared')).toBe('file::memory:?cache=shared');
    expect(resolveDatabaseUrl('libsql://example.turso.io?authToken=abc')).toBe(
      'libsql://example.turso.io?authToken=abc',
    );
  });

  it('hashes Bilibili auth probe cache keys with SHA-256 instead of embedding raw credential prefixes', () => {
    const sessA = 'SESSDATA_SECRET_PREFIX_1234567890_SUFFIX_A';
    const sessB = 'SESSDATA_SECRET_PREFIX_1234567890_SUFFIX_B';
    const keyA = computeBilibiliAuthProbeCacheKey({
      baseUrl: 'https://api.bilibili.com',
      credentialId: 42,
      sessdata: sessA,
      biliJct: 'JCT_SECRET_9999',
      buvid: 'BUVID_SECRET_8888',
      buvid4: 'BUVID4_SECRET_7777',
    });
    const keyB = computeBilibiliAuthProbeCacheKey({
      baseUrl: 'https://api.bilibili.com',
      credentialId: 42,
      sessdata: sessB,
      biliJct: 'JCT_SECRET_9999',
      buvid: 'BUVID_SECRET_8888',
      buvid4: 'BUVID4_SECRET_7777',
    });

    expect(keyA).toMatch(/^[0-9a-f]{64}$/);
    expect(keyA).not.toContain('SESSDATA_SECRET');
    expect(keyA).not.toContain('JCT_SECRET');
    expect(keyA).not.toContain('BUVID_SECRET');
    // Distinct even when only characters past prefix length 16 differ
    expect(keyA).not.toBe(keyB);

    // buildDefaultSettings clamps oversized poll intervals below 32-bit timer overflow
    process.env.BILIBILI_POLL_INTERVAL_SECONDS = '999999999';
    expect(buildDefaultSettings().bilibiliPollIntervalSeconds).toBe(2_147_483);
  });
});
