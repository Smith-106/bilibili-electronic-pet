import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// verifyReplyVisible imports fetchCommentsPage from bilibili-poller.js, which uses the
// global fetch. Stub fetch per-case to drive the probe's three verdicts. The poller module
// is NOT mocked — we exercise the real fetchCommentsPage parse path (replies[] → rpid match)
// so the probe's reuse of the poller logic is genuinely covered.

const fetchMock = vi.fn();
vi.stubGlobal('fetch', fetchMock);

const { verifyReplyVisible } = await import('../src/services/bilibili-client.js');
const { checkPersonaRateLimit, __resetBucketsForTest, __getBucketForTest } = await import(
  '../src/services/persona-token-bucket.js'
);

const trackedEnvKeys = ['ANTIRISK_C_RATE_LIMIT_ENABLED', 'VISIBILITY_PROBE_MAX_PAGES'] as const;

function clearEnv(): void {
  for (const key of trackedEnvKeys) {
    delete process.env[key];
  }
}

const probeConfig = {
  sessdata: 'sess',
  biliJct: 'jct',
  buvid: 'buv',
  baseUrl: 'https://api.bilibili.com',
  userAgent: 'TestAgent/1.0',
  timeout: 5000,
};

function replyListResponse(
  replies: Array<{ rpid: number | string; rpid_str?: string; mid: number; message?: string; parent?: number; ctime?: number }>,
) {
  return {
    ok: true,
    status: 200,
    json: async () => ({
      code: 0,
      data: {
        replies: replies.map((r) => ({
          rpid: r.rpid,
          ...(r.rpid_str !== undefined ? { rpid_str: r.rpid_str } : {}),
          mid: r.mid,
          content: { message: r.message ?? 'hi' },
          parent: r.parent ?? 0,
          ctime: r.ctime ?? Math.floor(Date.now() / 1000),
        })),
      },
    }),
  };
}

function fullPageWithoutTarget(baseRpid: number) {
  return replyListResponse(
    Array.from({ length: 20 }, (_, i) => ({
      rpid: baseRpid + i,
      mid: 900 + i,
    })),
  );
}

function emptyReplyListResponse() {
  return {
    ok: true,
    status: 200,
    json: async () => ({ code: 0, data: { replies: [] } }),
  };
}

beforeEach(() => {
  clearEnv();
  fetchMock.mockReset();
  __resetBucketsForTest();
});

afterEach(() => {
  // Do NOT call vi.unstubAllGlobals() — the fetch stub is module-scoped and must persist
  // across cases (resetting the mock's call history via fetchMock.mockReset is enough;
  // unstubbing fetch would leave verifyReplyVisible's second view hitting the real fetch).
  vi.restoreAllMocks();
  clearEnv();
  __resetBucketsForTest();
});

describe('verifyReplyVisible (TASK-002/D1, W0-01 inverted Avalon dual-view)', () => {
  it('probes anonymous public view FIRST with no Cookie header and sort=0, returning visible on hit', async () => {
    fetchMock.mockResolvedValueOnce(
      replyListResponse([
        { rpid: 1001, mid: 999 },
        { rpid: 2002, mid: 888 },
      ]),
    );

    const result = await verifyReplyVisible(2002, '12345', probeConfig);

    expect(result).toEqual({
      visible: true,
      status: 'visible',
      probe_method: 'seek_rpid',
    });
    // Anonymous public view succeeded on page 1 — no sender_cookie call needed.
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const url = String(fetchMock.mock.calls[0][0]);
    expect(url).toContain('/x/v2/reply?type=1&oid=12345&pn=1&ps=20&sort=0');
    const headers = (fetchMock.mock.calls[0][1] as { headers: Record<string, string> }).headers;
    expect(headers.Cookie).toBeUndefined();
  });

  it('catches Avalon self-visible shadowban (absent in anonymous view, present in sender view) as shadowbanned', async () => {
    // View 1 (anonymous public view): rpid absent, <20 replies -> early-breaks after page 1!
    fetchMock.mockResolvedValueOnce(replyListResponse([{ rpid: 1001, mid: 901 }]));
    // View 2 (diagnostic sender_cookie view): rpid IS visible to sender -> self_visible_shadowban!
    fetchMock.mockResolvedValueOnce(replyListResponse([{ rpid: 9999, mid: 777 }]));

    const result = await verifyReplyVisible(9999, '12345', probeConfig);

    expect(result).toEqual({
      visible: false,
      status: 'shadowbanned',
      probe_method: 'seek_rpid',
      reason: 'self_visible_shadowban',
    });
    // Early-break: 1 anonymous page + 1 sender page = 2 calls (instead of 10).
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const anonHeaders = (fetchMock.mock.calls[0][1] as { headers: Record<string, string> }).headers;
    const senderHeaders = (fetchMock.mock.calls[1][1] as { headers: Record<string, string> }).headers;
    expect(anonHeaders.Cookie).toBeUndefined();
    expect(senderHeaders.Cookie).toBe('SESSDATA=sess; bili_jct=jct; BUVID3=buv');
  });

  it('returns shadowbanned (rpid_absent_dual_view) when absent in both anonymous and sender views across full pages', async () => {
    // View 1 (anonymous): 5 full pages (20 items each), none containing 9999.
    for (let page = 1; page <= 5; page++) {
      fetchMock.mockResolvedValueOnce(fullPageWithoutTarget(page * 100));
    }
    // View 2 (diagnostic sender): empty page -> early-breaks after 1 page.
    fetchMock.mockResolvedValueOnce(emptyReplyListResponse());

    const result = await verifyReplyVisible(9999, '12345', probeConfig);

    expect(result).toEqual({
      visible: false,
      status: 'shadowbanned',
      probe_method: 'seek_rpid',
      reason: 'rpid_absent_dual_view',
    });
    expect(fetchMock).toHaveBeenCalledTimes(6);
    const anonHeaders = (fetchMock.mock.calls[0][1] as { headers: Record<string, string> }).headers;
    expect(anonHeaders.Cookie).toBeUndefined();
  });

  it('keeps shadowbanned verdict when diagnostic sender view throws after anonymous absence', async () => {
    // View 1 (anonymous): empty page -> confirmed not publicly visible.
    fetchMock.mockResolvedValueOnce(emptyReplyListResponse());
    // View 2 (diagnostic sender): network error -> swallowed, verdict stays shadowbanned.
    fetchMock.mockRejectedValueOnce(new Error('sender view timeout'));

    const result = await verifyReplyVisible(9999, '12345', probeConfig);

    expect(result).toEqual({
      visible: false,
      status: 'shadowbanned',
      probe_method: 'seek_rpid',
      reason: 'rpid_absent_dual_view',
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('returns probe_failed (fail-open) when the anonymous primary fetch rejects (C-004 network/5xx)', async () => {
    fetchMock.mockRejectedValueOnce(new Error('network down'));

    const result = await verifyReplyVisible(2002, '12345', probeConfig);

    expect(result).toEqual({
      visible: false,
      status: 'probe_failed',
      probe_method: 'seek_rpid',
      reason: 'seek_fetch_failed',
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('returns probe_failed (fail-open) when the anonymous primary fetch returns HTTP 5xx', async () => {
    fetchMock.mockResolvedValueOnce({
      ok: false,
      status: 503,
      json: async () => ({}),
    });

    const result = await verifyReplyVisible(2002, '12345', probeConfig);

    expect(result.status).toBe('probe_failed');
    expect(result.probe_method).toBe('seek_rpid');
    expect(result.reason).toBe('seek_fetch_failed');
  });

  it('returns probe_failed (fail-open) on non-zero Bilibili JSON error codes (-412/-352/-404), never shadowbanned', async () => {
    for (const code of [-412, -352, -404]) {
      fetchMock.mockReset();
      fetchMock.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ code, message: 'risk blocked' }),
      });

      const result = await verifyReplyVisible(2002, '12345', probeConfig);

      expect(result).toEqual({
        visible: false,
        status: 'probe_failed',
        probe_method: 'seek_rpid',
        reason: 'seek_fetch_failed',
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    }
  });

  it('returns visible when rpid is on anonymous page 2 after a full 20-item page 1', async () => {
    fetchMock.mockResolvedValueOnce(fullPageWithoutTarget(100));
    fetchMock.mockResolvedValueOnce(replyListResponse([{ rpid: 2002, mid: 888 }]));

    const result = await verifyReplyVisible(2002, '12345', probeConfig);

    expect(result).toEqual({
      visible: true,
      status: 'visible',
      probe_method: 'seek_rpid',
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const urlPage1 = String(fetchMock.mock.calls[0][0]);
    const urlPage2 = String(fetchMock.mock.calls[1][0]);
    expect(urlPage1).toContain('pn=1&ps=20&sort=0');
    expect(urlPage2).toContain('pn=2&ps=20&sort=0');
  });

  it('returns probe_failed (fail-open) when a mid-scan anonymous page faults', async () => {
    // Page 1 full (20 items) without target, page 2 network fault -> probe_failed (NOT shadowbanned).
    fetchMock.mockResolvedValueOnce(fullPageWithoutTarget(100));
    fetchMock.mockRejectedValueOnce(new Error('page 2 network down'));

    const result = await verifyReplyVisible(9999, '12345', probeConfig);

    expect(result).toEqual({
      visible: false,
      status: 'probe_failed',
      probe_method: 'seek_rpid',
      reason: 'seek_fetch_failed',
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('preserves 64-bit precision for rpids > 2^53-1 via rpid_str / bigint without false matches', async () => {
    // 9007199254740995 and 9007199254740996 collide under IEEE-754 Number()
    fetchMock.mockResolvedValueOnce(
      replyListResponse([{ rpid: 9007199254740996, rpid_str: '9007199254740996', mid: 1 }]),
    );
    fetchMock.mockResolvedValueOnce(emptyReplyListResponse());

    const miss = await verifyReplyVisible('9007199254740995', 9007199254740993n, probeConfig);
    expect(miss.status).toBe('shadowbanned');

    fetchMock.mockReset();
    fetchMock.mockResolvedValueOnce(
      replyListResponse([{ rpid: 9007199254740996, rpid_str: '9007199254740995', mid: 1 }]),
    );

    const hit = await verifyReplyVisible(9007199254740995n, '9007199254740993', probeConfig);
    expect(hit).toEqual({
      visible: true,
      status: 'visible',
      probe_method: 'seek_rpid',
    });
    expect(String(fetchMock.mock.calls[0][0])).toContain('oid=9007199254740993');
  });

  it('returns probe_failed for an invalid rpid (non-finite / non-positive) — fail-open, no fetch', async () => {
    const result = await verifyReplyVisible(NaN, '12345', probeConfig);
    expect(result.status).toBe('probe_failed');
    expect(result.reason).toBe('invalid_rpid');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('returns probe_failed for an invalid oid (non-finite commentId) — fail-open, no fetch', async () => {
    const result = await verifyReplyVisible(2002, 'not-a-number', probeConfig);
    expect(result.status).toBe('probe_failed');
    expect(result.reason).toBe('invalid_oid');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('verifyReplyVisible token bucket integration (TASK-002/D1, C-008)', () => {
  // The probe itself does NOT call checkPersonaRateLimit (publisher.ts publishReal does, so the
  // probe shares the publish quota). This test verifies the shared-bucket contract the probe
  // relies on: a single checkPersonaRateLimit call consumes one token from the same bucket the
  // publish path uses, and a probe_failed verdict does NOT re-deduct (single deduction per
  // publish, C-008).

  it('checkPersonaRateLimit consumes one token per call from the shared publish bucket', () => {
    const persona = 'shared-bucket-persona';
    // Fresh bucket starts full (capacity 20). After 3 probe/publish checks, 3 tokens consumed.
    expect(checkPersonaRateLimit(persona)).toEqual({ allowed: true, reason: 'ok' });
    expect(checkPersonaRateLimit(persona)).toEqual({ allowed: true, reason: 'ok' });
    expect(checkPersonaRateLimit(persona)).toEqual({ allowed: true, reason: 'ok' });
    const bucket = __getBucketForTest(persona);
    expect(bucket).toBeDefined();
    // 20 capacity - 3 consumed = 17 remaining (within float tolerance).
    expect(bucket!.tokens).toBeGreaterThanOrEqual(16.99);
    expect(bucket!.tokens).toBeLessThanOrEqual(17.01);
  });

  it('probe + publish share the same bucket: a probe deduction lowers the budget for the next publish', () => {
    const persona = 'probe-then-publish';
    // Simulate the publishReal sequence: probe consumes 1 (C-008), then a publish consumes 1.
    expect(checkPersonaRateLimit(persona)).toEqual({ allowed: true, reason: 'ok' });
    expect(checkPersonaRateLimit(persona)).toEqual({ allowed: true, reason: 'ok' });
    const bucket = __getBucketForTest(persona);
    expect(bucket!.tokens).toBeLessThanOrEqual(18.01);
    expect(bucket!.tokens).toBeGreaterThanOrEqual(17.99);
  });

  it('checkPersonaRateLimit returns rate_limited when the shared bucket is exhausted', () => {
    const persona = 'exhausted-persona';
    // Drain the bucket: capacity 20, exhaust with 20 calls, 21st is rate_limited.
    for (let i = 0; i < 20; i++) {
      expect(checkPersonaRateLimit(persona).allowed).toBe(true);
    }
    const result = checkPersonaRateLimit(persona);
    expect(result).toEqual({ allowed: false, reason: 'rate_limited' });
  });

  it('a null persona never consumes a token (fail-open, L7 tuple contract)', () => {
    expect(checkPersonaRateLimit(null)).toEqual({ allowed: true, reason: 'ok' });
    expect(checkPersonaRateLimit(undefined)).toEqual({ allowed: true, reason: 'ok' });
    // No bucket created for null persona.
    expect(__getBucketForTest('null')).toBeUndefined();
  });

  it('checkPersonaRateLimit bypasses the bucket when ANTIRISK_C_RATE_LIMIT_ENABLED=false (L8 rollback)', () => {
    process.env.ANTIRISK_C_RATE_LIMIT_ENABLED = 'false';
    const persona = 'flag-off-persona';
    // Even after many calls, always allowed (bucket bypassed).
    for (let i = 0; i < 30; i++) {
      expect(checkPersonaRateLimit(persona)).toEqual({ allowed: true, reason: 'ok' });
    }
    // No bucket created (flag off → bypass).
    expect(__getBucketForTest(persona)).toBeUndefined();
  });
});
