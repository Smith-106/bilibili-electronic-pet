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
  defaultNormalizePublishFailureReason,
  defaultPublishGatewayReply,
  defaultPublishPlatformReply,
} from '../src/server/defaults/publish-execution.js';
import { publishIntentWithResult } from '../src/services/publisher.js';
import { normalizeFailureReason } from '../src/services/publisher-failure.js';
import { __resetCircuitBreakersForTest } from '../src/services/publisher-breaker.js';
import { __resetBackoffMapForTest, isPersonaInBackoff } from '../src/services/backoff-decision.js';
import { __resetObservabilityBufferForTest } from '../src/services/observability.js';
import type { RuntimeSettings } from '../src/server/contracts.js';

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
    delete process.env.COMPLIANCE_MODE;
    delete process.env.PUBLISHER_MODE;
    delete process.env.PUBLISHER_WEBHOOK_URL;
    delete process.env.PUBLISHER_CIRCUIT_BREAKER_ENABLED;
    delete process.env.PUBLISHER_CIRCUIT_FAILURE_THRESHOLD;
    delete process.env.ANTIRISK_BACKOFF_ENABLED;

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
    __resetCircuitBreakersForTest();
    __resetBackoffMapForTest();
    __resetObservabilityBufferForTest();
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
});
