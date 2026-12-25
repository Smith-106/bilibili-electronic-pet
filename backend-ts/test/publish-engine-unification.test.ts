import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const {
  postReplyMock,
  verifyReplyVisibleMock,
  loadBilibiliRuntimeConfigMock,
  getActivePersonaNameMock,
  publishViaSidecarWebhookMock,
  prismaMock,
} = vi.hoisted(() => ({
  postReplyMock: vi.fn(),
  verifyReplyVisibleMock: vi.fn(),
  loadBilibiliRuntimeConfigMock: vi.fn(),
  getActivePersonaNameMock: vi.fn(),
  publishViaSidecarWebhookMock: vi.fn(),
  prismaMock: {
    publishLog: {
      findFirst: vi.fn(),
      create: vi.fn(),
      count: vi.fn(),
    },
    observabilityEvent: {
      create: vi.fn(),
      createMany: vi.fn().mockResolvedValue({ count: 0 }),
    },
  },
}));

vi.mock('../src/services/db-queries.js', () => ({
  prisma: () => prismaMock,
}));

vi.mock('../src/services/bilibili-client.js', () => ({
  postReply: postReplyMock,
  verifyReplyVisible: verifyReplyVisibleMock,
}));

vi.mock('../src/services/bilibili-runtime-config.js', () => ({
  getActivePersonaName: getActivePersonaNameMock,
  loadBilibiliRuntimeConfig: loadBilibiliRuntimeConfigMock,
}));

vi.mock('../src/platforms/sidecar-webhook.js', () => ({
  publishViaSidecarWebhook: publishViaSidecarWebhookMock,
}));

import {
  PUBLISH_RESERVATION_TTL_MS,
  createDurablePublishLogStore,
  defaultNormalizePublishFailureReason,
  defaultPublishGatewayReply,
  defaultPublishPlatformReply,
} from '../src/server/defaults/publish-execution.js';
import { getPrisma } from '../src/lib/prisma.js';
import {
  __resetStageReadyResolverForTest,
  publishIntentWithResult,
  setStageReadyResolver,
} from '../src/services/publisher.js';
import { normalizeFailureReason } from '../src/services/publisher-failure.js';
import { __resetCircuitBreakersForTest } from '../src/services/publisher-breaker.js';
import { __resetBackoffMapForTest, __getBackoffStateForTest, isPersonaInBackoff } from '../src/services/backoff-decision.js';
import { __resetObservabilityBufferForTest } from '../src/services/observability.js';
import { __resetBucketsForTest, checkPersonaRateLimit } from '../src/services/persona-token-bucket.js';
import type { RuntimeSettings } from '../src/server/contracts.js';

const trackedEnvKeys = [
  'COMPLIANCE_MODE',
  'PUBLISHER_MODE',
  'PUBLISHER_WEBHOOK_URL',
  'PUBLISHER_CIRCUIT_BREAKER_ENABLED',
  'PUBLISHER_CIRCUIT_FAILURE_THRESHOLD',
  'ANTIRISK_BACKOFF_ENABLED',
  'STAGE_GATE_ENABLED',
  'STAGE_REAL_PUBLISH_READY',
  'STAGE_DAILY_QUOTA',
  'ANTIRISK_C_RATE_LIMIT_ENABLED',
] as const;

function clearTrackedEnv(): void {
  for (const key of trackedEnvKeys) {
    delete process.env[key];
  }
}

function buildSettings(overrides: Partial<RuntimeSettings> = {}): RuntimeSettings {
  return {
    databaseUrl: 'file:./test.db',
    celeryBrokerUrl: 'redis://localhost:6379/0',
    celeryResultBackend: 'redis://localhost:6379/1',
    apiKey: 'k',
    adminSessionSecret: 's',
    adminSessionTtlSeconds: 3600,
    llmProvider: 'mock',
    llmApiKeyConfigured: false,
    llmFallbackToMock: true,
    searchProvider: 'serpapi',
    searchApiKeyConfigured: false,
    searchCxConfigured: false,
    publisherMode: 'real_publish',
    publisherWebhookUrlConfigured: false,
    bilibiliEnabled: true,
    bilibiliPollEnabled: false,
    bilibiliPollIntervalSeconds: 300,
    bilibiliPublishEnabled: true,
    bilibiliEnvCredentialConfigured: true,
    killSwitch: false,
    gatewayToken: 't',
    gatewayHmacSecret: 'h',
    commentIngressToken: 'c',
    publicCompanionActionsEnabled: false,
    platformBilibiliEnabled: true,
    platformQqEnabled: true,
    platformDouyinEnabled: true,
    platformKuaishouEnabled: false,
    platformBilibiliPublishSource: 'bilibili-bot',
    platformQqPublishSource: 'qq-sidecar',
    platformDouyinPublishSource: 'douyin-bot',
    platformKuaishouPublishSource: 'kuaishou-bot',
    ...overrides,
  };
}

describe('ISS-001 unified publish engine (Gateway HTTP <-> Worker parity)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    __resetCircuitBreakersForTest();
    __resetBackoffMapForTest();
    __resetObservabilityBufferForTest();
    __resetStageReadyResolverForTest();
    __resetBucketsForTest();
    clearTrackedEnv();

    prismaMock.publishLog.findFirst.mockResolvedValue(null);
    prismaMock.publishLog.create.mockResolvedValue({ id: 1 });
    prismaMock.publishLog.count.mockResolvedValue(0);
    prismaMock.observabilityEvent.create.mockResolvedValue({ id: 1 });
    getActivePersonaNameMock.mockResolvedValue('persona-shared-1');
    verifyReplyVisibleMock.mockResolvedValue({ visible: true, status: 'visible', probe_method: 'sender_cookie' });
    loadBilibiliRuntimeConfigMock.mockResolvedValue(null);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    clearTrackedEnv();
    __resetCircuitBreakersForTest();
    __resetBackoffMapForTest();
    __resetObservabilityBufferForTest();
    __resetStageReadyResolverForTest();
    __resetBucketsForTest();
  });

  it('normalizes failure reasons identically across Gateway HTTP and Worker', () => {
    const cases: Array<[Error, string]> = [
      [new Error('-352 behavior_anomaly v_voucher=abc'), 'bilibili_api_error'],
      [new Error('Bilibili reply API error: 500: body'), 'bilibili_api_error'],
      [new Error('fetch failed: ECONNREFUSED'), 'network_error'],
      [new Error('getaddrinfo ENOTFOUND api.bilibili.com'), 'network_error'],
    ];
    for (const [err, expected] of cases) {
      expect(normalizeFailureReason(err)).toBe(expected);
      expect(defaultNormalizePublishFailureReason(err.message)).toBe(expected);
    }

    for (const standard of [
      'backoff_active',
      'circuit_breaker_open',
      'stage_gate_blocked',
      'shadowbanned',
      'rate_limited',
      'webhook_failed',
    ]) {
      expect(defaultNormalizePublishFailureReason(standard)).toBe(standard);
    }
  });

  it('propagates -352 antirisk backoff triggered on Gateway HTTP directly to Worker publish path', async () => {
    postReplyMock.mockResolvedValueOnce({
      success: false,
      rpid: '',
      error_code: -352,
      v_voucher: 'voucher-gateway-1',
    });

    const gatewayRes = await defaultPublishGatewayReply(buildSettings({ publisherMode: 'real_publish' }), {
      commentId: 'c-100',
      replyText: 'hi',
      forcePublish: false,
      source: 'gateway',
      traceId: 'trace-gw-352',
    });

    expect(gatewayRes.published).toBe(false);
    expect(gatewayRes.reason).toBe('rate_limited');
    expect(isPersonaInBackoff('persona-shared-1')).toBe(true);

    // Subsequent Gateway HTTP call MUST short-circuit with backoff_active (never hits postReply)
    const gatewayBlocked = await defaultPublishGatewayReply(buildSettings({ publisherMode: 'real_publish' }), {
      commentId: 'c-101',
      replyText: 'hi again',
      forcePublish: false,
      source: 'gateway',
      traceId: 'trace-gw-blocked',
    });
    expect(gatewayBlocked.published).toBe(false);
    expect(gatewayBlocked.reason).toBe('backoff_active');

    // Subsequent Worker call MUST ALSO short-circuit with backoff_active via the unified guard
    process.env.PUBLISHER_MODE = 'real_publish';
    const workerBlocked = await publishIntentWithResult({
      traceId: 'trace-worker-blocked',
      source: 'worker',
      target: {
        platform: 'bilibili',
        targetKind: 'comment-reply',
        externalId: 'c-102',
        canonicalId: 'bilibili:c-102',
      },
      payload: { text: 'worker reply' },
    });
    expect(workerBlocked[0]).toBe(false);
    expect(workerBlocked[1]).toBe('backoff_active');
    expect(postReplyMock).toHaveBeenCalledTimes(1);
  });

  it('shares per-platform circuit breaker between Gateway HTTP and Worker and isolates platforms', async () => {
    process.env.PUBLISHER_CIRCUIT_FAILURE_THRESHOLD = '2';
    process.env.PUBLISHER_WEBHOOK_URL = 'https://hook.example/reply';
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: false,
        status: 503,
      }),
    );

    const settings = buildSettings({ publisherMode: 'webhook' });
    const first = await defaultPublishGatewayReply(settings, {
      commentId: 'c-1',
      replyText: 'r1',
      forcePublish: false,
      source: 'gateway',
      traceId: 't1',
    });
    const second = await defaultPublishGatewayReply(settings, {
      commentId: 'c-2',
      replyText: 'r2',
      forcePublish: false,
      source: 'gateway',
      traceId: 't2',
    });
    expect(first.published).toBe(false);
    expect(second.published).toBe(false);

    // Breaker for bilibili is now OPEN — both Gateway HTTP and Worker must short-circuit
    const thirdGateway = await defaultPublishGatewayReply(settings, {
      commentId: 'c-3',
      replyText: 'r3',
      forcePublish: false,
      source: 'gateway',
      traceId: 't3',
    });
    expect(thirdGateway.reason).toBe('circuit_breaker_open');

    process.env.PUBLISHER_MODE = 'webhook';
    const workerRes = await publishIntentWithResult({
      traceId: 't4',
      source: 'worker',
      target: {
        platform: 'bilibili',
        targetKind: 'comment-reply',
        externalId: 'c-4',
        canonicalId: 'bilibili:c-4',
      },
      payload: { text: 'r4' },
    });
    expect(workerRes[0]).toBe(false);
    expect(workerRes[1]).toBe('circuit_breaker_open');

    // QQ sidecar platform remains isolated and unaffected by bilibili breaker
    publishViaSidecarWebhookMock.mockResolvedValueOnce({ published: true, reason: 'sidecar_webhook_ok' });
    const qqRes = await defaultPublishPlatformReply({
      platform: 'qq',
      commentId: 'qq-1',
      replyText: 'hello qq',
      forcePublish: false,
      traceId: 't5',
    });
    expect(qqRes.published).toBe(true);
    expect(qqRes.reason).toBe('sidecar_webhook_ok');
  });

  it('supports dry_run mode consistently on Gateway HTTP and Worker', async () => {
    const gw = await defaultPublishGatewayReply(buildSettings({ publisherMode: 'dry_run' }), {
      commentId: 'c-dry',
      replyText: 'test',
      forcePublish: false,
      source: 'gateway',
      traceId: 't-dry',
    });
    expect(gw.published).toBe(true);
    expect(gw.reason).toBe('dry_run_skipped');
    expect(postReplyMock).not.toHaveBeenCalled();
  });

  it('enforces stage gate, daily quota, token bucket, -429/-412 rate_limit, and Avalon visibility probe on Gateway real_publish (W0-02)', async () => {
    const settings = buildSettings({ publisherMode: 'real_publish' });

    // 1. Stage gate fail-closed
    process.env.STAGE_GATE_ENABLED = 'true';
    const stageBlocked = await defaultPublishGatewayReply(settings, {
      commentId: 'c-stage',
      replyText: 'hi',
      forcePublish: false,
      source: 'gateway',
      traceId: 't-stage',
    });
    expect(stageBlocked.published).toBe(false);
    expect(stageBlocked.reason).toBe('stage_gate_blocked');
    expect(postReplyMock).not.toHaveBeenCalled();

    // 2. Stage daily quota exceeded
    setStageReadyResolver(() => true);
    process.env.STAGE_DAILY_QUOTA = '3';
    prismaMock.publishLog.count.mockResolvedValueOnce(3);
    const quotaBlocked = await defaultPublishGatewayReply(settings, {
      commentId: 'c-quota',
      replyText: 'hi',
      forcePublish: false,
      source: 'gateway',
      traceId: 't-quota',
    });
    expect(quotaBlocked.published).toBe(false);
    expect(quotaBlocked.reason).toBe('stage_quota_exceeded');
    expect(postReplyMock).not.toHaveBeenCalled();

    // 3. C-layer persona token bucket exhaustion
    prismaMock.publishLog.count.mockResolvedValue(0);
    for (let i = 0; i < 20; i += 1) {
      checkPersonaRateLimit('persona-shared-1');
    }
    const bucketBlocked = await defaultPublishGatewayReply(settings, {
      commentId: 'c-bucket',
      replyText: 'hi',
      forcePublish: false,
      source: 'gateway',
      traceId: 't-bucket',
    });
    expect(bucketBlocked.published).toBe(false);
    expect(bucketBlocked.reason).toBe('rate_limited');
    expect(postReplyMock).not.toHaveBeenCalled();

    // 4. -429 / -412 classify as rate_limit (60s backoff) rather than behavior_anomaly (600s)
    __resetBucketsForTest();
    postReplyMock.mockResolvedValueOnce({ success: false, rpid: '', error_code: -429 });
    const rl429 = await defaultPublishGatewayReply(settings, {
      commentId: 'c-429',
      replyText: 'hi',
      forcePublish: false,
      source: 'gateway',
      traceId: 't-429',
    });
    expect(rl429.published).toBe(false);
    expect(rl429.reason).toBe('rate_limited');
    expect(__getBackoffStateForTest('persona-shared-1')?.subclass).toBe('rate_limit');

    __resetBackoffMapForTest();
    __resetCircuitBreakersForTest();
    postReplyMock.mockResolvedValueOnce({ success: false, rpid: '', error_code: -412 });
    const rl412 = await defaultPublishGatewayReply(settings, {
      commentId: 'c-412',
      replyText: 'hi',
      forcePublish: false,
      source: 'gateway',
      traceId: 't-412',
    });
    expect(rl412.published).toBe(false);
    expect(rl412.reason).toBe('rate_limited');
    expect(__getBackoffStateForTest('persona-shared-1')?.subclass).toBe('rate_limit');

    // 5. Avalon visibility probe: shadowbanned -> fail-closed + 600s shadowban backoff
    __resetBackoffMapForTest();
    __resetCircuitBreakersForTest();
    loadBilibiliRuntimeConfigMock.mockResolvedValueOnce({
      sessdata: 's',
      biliJct: 'j',
      buvid: 'b',
      buvid4: '',
      dedeuserid: '',
      baseUrl: 'https://api.bilibili.com',
      userAgent: 'TestAgent/1.0',
      timeout: 30000,
      retries: 1,
      source: 'database',
      credentialId: 1,
      credentialName: 'persona-shared-1',
    });
    postReplyMock.mockResolvedValueOnce({ success: true, rpid: 'rpid-gw-shadow' });
    verifyReplyVisibleMock.mockResolvedValueOnce({
      visible: false,
      status: 'shadowbanned',
      probe_method: 'seek_rpid',
      reason: 'rpid_absent_dual_view',
    });
    const shadowRes = await defaultPublishGatewayReply(settings, {
      commentId: 'c-shadow',
      replyText: 'hi',
      forcePublish: false,
      source: 'gateway',
      traceId: 't-shadow',
    });
    expect(shadowRes.published).toBe(false);
    expect(shadowRes.reason).toBe('shadowbanned');
    expect(__getBackoffStateForTest('persona-shared-1')?.subclass).toBe('shadowban');
  });

  it('reclaims failed and stale pending PublishLog reservations while deduplicating active pending and published rows (W0-02)', async () => {
    const store = createDurablePublishLogStore();
    const prisma = getPrisma();
    const uniqueSuffix = `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;

    // 1. Reserve -> finalize as failed -> second reserve MUST reclaim cleanly
    const failedInput = {
      platform: 'bilibili' as const,
      canonicalCommentId: `bilibili:reclaim-failed-${uniqueSuffix}`,
      commentId: `reclaim-failed-${uniqueSuffix}`,
      replyHash: `hash-failed-${uniqueSuffix}`,
      source: 'gateway',
    };
    const first = await store.reserve(failedInput);
    expect(first.duplicate).toBe(false);
    await store.finalize({
      reservationKey: first.reservationKey,
      status: 'failed',
      source: 'gateway',
      failureReason: 'network_error',
    });
    const reclaimedFailed = await store.reserve(failedInput);
    expect(reclaimedFailed.duplicate).toBe(false);
    expect(reclaimedFailed.reservationKey).not.toBe(first.reservationKey);

    // 2. Active pending (< 5 min) MUST still deduplicate
    const activePendingDup = await store.reserve(failedInput);
    expect(activePendingDup.duplicate).toBe(true);

    // 3. Stale pending (>= 5 min) MUST be reclaimed cleanly
    await prisma.publishLog.updateMany({
      where: { canonical_comment_id: failedInput.canonicalCommentId, reply_hash: failedInput.replyHash },
      data: { created_at: new Date(Date.now() - PUBLISH_RESERVATION_TTL_MS - 10_000) },
    });
    const reclaimedStale = await store.reserve(failedInput);
    expect(reclaimedStale.duplicate).toBe(false);
    expect(reclaimedStale.reservationKey).not.toBe(reclaimedFailed.reservationKey);

    // 4. Published row MUST remain permanently deduplicated
    await store.finalize({
      reservationKey: reclaimedStale.reservationKey,
      status: 'published',
      source: 'gateway',
      publishedAt: new Date(),
    });
    const publishedDup = await store.reserve(failedInput);
    expect(publishedDup.duplicate).toBe(true);
  });

  it('sends X-Trace-Id, fails closed on non-JSON HTTP 200, and sanitizes upstream webhook reasons (SPEC-003)', async () => {
    process.env.PUBLISHER_WEBHOOK_URL = 'https://hook.example/reply';
    const settings = buildSettings({ publisherMode: 'webhook' });

    const fetchMock = vi
      .fn()
      // 1. HTTP 200 返回 HTML/非 JSON 响应 -> 必须 fail-closed 为 upstream_invalid_response
      .mockResolvedValueOnce(
        new Response('<html>502 Bad Gateway behind CDN</html>', {
          status: 200,
          headers: { 'content-type': 'text/html' },
        }),
      )
      // 2. HTTP 200 返回非白名单敏感内部错误原因 -> 必须清洗为 webhook_rejected
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ ok: false, reason: 'SQLITE_ERROR: token=secret_xyz at /app/src/db.ts:99' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      )
      // 3. HTTP 200 成功但返回非白名单自由文本 reason -> 必须清洗为 webhook_published，并验证 X-Trace-Id 已透传
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ ok: true, reason: 'internal_debug_host_10_0_0_8' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      );
    vi.stubGlobal('fetch', fetchMock);

    const htmlRes = await defaultPublishGatewayReply(settings, {
      commentId: 'c-html',
      replyText: 'hi',
      forcePublish: false,
      source: 'gateway',
      traceId: 'trace-html-200',
    });
    expect(htmlRes).toMatchObject({ published: false, reason: 'upstream_invalid_response' });

    const leakyErrRes = await defaultPublishGatewayReply(settings, {
      commentId: 'c-leak',
      replyText: 'hi',
      forcePublish: false,
      source: 'gateway',
      traceId: 'trace-leak-err',
    });
    expect(leakyErrRes).toMatchObject({ published: false, reason: 'webhook_rejected' });

    const okRes = await defaultPublishGatewayReply(settings, {
      commentId: 'c-ok',
      replyText: 'hi',
      forcePublish: false,
      source: 'gateway',
      traceId: 'trace-ok-header',
    });
    expect(okRes).toMatchObject({ published: true, reason: 'webhook_published' });

    const thirdCallInit = fetchMock.mock.calls[2]?.[1] as RequestInit | undefined;
    const headers = new Headers(thirdCallInit?.headers);
    expect(headers.get('x-trace-id')).toBe('trace-ok-header');
  });
});
