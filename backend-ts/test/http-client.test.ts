import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  DEFAULT_MAX_RESPONSE_BYTES,
  ResponseBodyTooLargeError,
  UnsafeOutboundUrlError,
  fetchJson,
  fetchText,
  httpRequest,
} from '../src/lib/http-client.js';

function createStreamResponse(chunks: Uint8Array[], init?: { status?: number; headers?: Record<string, string> }) {
  let index = 0;
  const cancel = vi.fn(async () => undefined);
  const body = {
    getReader: () => ({
      read: vi.fn(async () => {
        if (index < chunks.length) {
          return { done: false, value: chunks[index++] };
        }
        return { done: true, value: undefined };
      }),
      cancel,
      releaseLock: vi.fn(),
    }),
    cancel,
  };
  const status = init?.status ?? 200;
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers(init?.headers),
    body,
    cancel,
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('lib/http-client', () => {
  it('blocks private IP and metadata SSRF URLs before calling fetch', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    await expect(httpRequest('http://169.254.169.254/latest/meta-data')).rejects.toBeInstanceOf(
      UnsafeOutboundUrlError,
    );
    await expect(httpRequest('https://127.0.0.1/internal')).rejects.toBeInstanceOf(UnsafeOutboundUrlError);
    await expect(httpRequest('http://api.example.com/resource')).rejects.toBeInstanceOf(UnsafeOutboundUrlError);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('allows private/http targets only when urlGuardOptions explicitly permits them and enforces allowedHosts', async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      headers: new Headers(),
      text: async () => '{"ok":true}',
    }));
    vi.stubGlobal('fetch', fetchMock);

    const res = await fetchJson<{ ok: boolean }>('http://127.0.0.1:8080/webhook', {
      urlGuard: { allowPrivate: true, allowHttp: true },
    });
    expect(res.ok).toBe(true);
    expect(res.data).toEqual({ ok: true });
    expect(fetchMock).toHaveBeenCalledWith(
      'http://127.0.0.1:8080/webhook',
      expect.objectContaining({
        redirect: 'error',
        signal: expect.any(AbortSignal),
      }),
    );

    await expect(
      httpRequest('https://evil.example.com/path', {
        urlGuard: { allowedHosts: ['api.bilibili.com'] },
      }),
    ).rejects.toBeInstanceOf(UnsafeOutboundUrlError);
  });

  it('enforces timeout across both response headers and slow body reads and clears timer in finally', async () => {
    const clearTimeoutSpy = vi.spyOn(globalThis, 'clearTimeout');

    // Case 1: headers hang until abort fires
    const hangingFetch = vi.fn(
      (_url: string, init?: RequestInit) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('The operation was aborted', 'AbortError'));
          });
        }),
    );
    vi.stubGlobal('fetch', hangingFetch);

    await expect(
      httpRequest('https://api.example.com/slow-headers', { timeoutMs: 25 }),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(clearTimeoutSpy).toHaveBeenCalled();

    // Case 2: headers arrive immediately, but body stream stalls beyond timeoutMs
    clearTimeoutSpy.mockClear();
    const cancelSpy = vi.fn(async () => undefined);
    const slowBodyFetch = vi.fn(async (_url: string, init?: RequestInit) => ({
      ok: true,
      status: 200,
      headers: new Headers(),
      body: {
        getReader: () => ({
          read: () =>
            new Promise((_resolve, reject) => {
              init?.signal?.addEventListener('abort', () => {
                reject(new DOMException('Body read aborted', 'AbortError'));
              });
            }),
          cancel: cancelSpy,
          releaseLock: vi.fn(),
        }),
      },
    }));
    vi.stubGlobal('fetch', slowBodyFetch);

    await expect(
      httpRequest('https://api.example.com/slow-body', { timeoutMs: 25 }),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(clearTimeoutSpy).toHaveBeenCalled();
  });

  it('defaults response cap to 2 MiB and rejects oversized Content-Length before reading body', async () => {
    expect(DEFAULT_MAX_RESPONSE_BYTES).toBe(2 * 1024 * 1024);

    const streamRes = createStreamResponse([new TextEncoder().encode('hello')], {
      headers: { 'content-length': String(DEFAULT_MAX_RESPONSE_BYTES + 1) },
    });
    vi.stubGlobal('fetch', vi.fn(async () => streamRes));

    await expect(httpRequest('https://api.example.com/huge-header')).rejects.toMatchObject({
      name: 'ResponseBodyTooLargeError',
      maxBytes: DEFAULT_MAX_RESPONSE_BYTES,
      actualBytes: DEFAULT_MAX_RESPONSE_BYTES + 1,
    });
    expect(streamRes.cancel).toHaveBeenCalled();
  });

  it('cancels stream and throws ResponseBodyTooLargeError when streamed chunks exceed maxResponseBytes', async () => {
    const encoder = new TextEncoder();
    const streamRes = createStreamResponse([encoder.encode('123456'), encoder.encode('789012')]);
    vi.stubGlobal('fetch', vi.fn(async () => streamRes));

    await expect(
      httpRequest('https://api.example.com/huge-stream', { maxResponseBytes: 10 }),
    ).rejects.toBeInstanceOf(ResponseBodyTooLargeError);
    expect(streamRes.cancel).toHaveBeenCalled();
  });

  it('enforces maxResponseBytes on Vitest mock responses without a ReadableStream body (UTF-8 byte length)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        status: 200,
        text: async () => '你好世界', // 12 UTF-8 bytes > 10
      })),
    );

    await expect(
      fetchText('https://api.example.com/mock-text', { maxResponseBytes: 10 }),
    ).rejects.toBeInstanceOf(ResponseBodyTooLargeError);

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => ({ payload: 'a'.repeat(50) }),
      })),
    );

    await expect(
      fetchJson('https://api.example.com/mock-json', { maxResponseBytes: 20 }),
    ).rejects.toBeInstanceOf(ResponseBodyTooLargeError);
  });

  it('defaults retries to 0 (no double-POST) and supports bounded jittered retries on transient errors and 408/429/5xx', async () => {
    const failOnce = vi.fn(async () => ({ ok: false, status: 503, text: async () => '{}' }));
    vi.stubGlobal('fetch', failOnce);

    const noRetry = await fetchJson('https://api.example.com/post', { method: 'POST' });
    expect(noRetry.status).toBe(503);
    expect(failOnce).toHaveBeenCalledTimes(1);

    // Retries transient network error -> 429 -> 200
    let attempt = 0;
    const flakyFetch = vi.fn(async () => {
      attempt += 1;
      if (attempt === 1) throw new TypeError('network reset');
      if (attempt === 2) return { ok: false, status: 429, text: async () => '{}' };
      return { ok: true, status: 200, text: async () => '{"recovered":true}' };
    });
    vi.stubGlobal('fetch', flakyFetch);

    const recovered = await fetchJson<{ recovered: boolean }>('https://api.example.com/flaky', {
      retries: 2,
      retryBaseDelayMs: 1,
      retryMaxDelayMs: 2,
    });
    expect(recovered.ok).toBe(true);
    expect(recovered.data).toEqual({ recovered: true });
    expect(flakyFetch).toHaveBeenCalledTimes(3);

    // Never retries 400/404 or ResponseBodyTooLargeError
    const badReqFetch = vi.fn(async () => ({ ok: false, status: 400, text: async () => '{"err":"bad"}' }));
    vi.stubGlobal('fetch', badReqFetch);
    const badReq = await fetchJson('https://api.example.com/bad', { retries: 3, retryBaseDelayMs: 1 });
    expect(badReq.status).toBe(400);
    expect(badReqFetch).toHaveBeenCalledTimes(1);

    const tooLargeFetch = vi.fn(async () => ({
      ok: true,
      status: 200,
      text: async () => 'x'.repeat(100),
    }));
    vi.stubGlobal('fetch', tooLargeFetch);
    await expect(
      fetchText('https://api.example.com/large', { maxResponseBytes: 10, retries: 3, retryBaseDelayMs: 1 }),
    ).rejects.toBeInstanceOf(ResponseBodyTooLargeError);
    expect(tooLargeFetch).toHaveBeenCalledTimes(1);
  });

  it('handles fetchJson invalid JSON on 2xx vs non-2xx and supports Vitest json-only mocks', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        status: 200,
        text: async () => 'not-json',
      })),
    );
    await expect(fetchJson('https://api.example.com/invalid-200')).rejects.toBeInstanceOf(SyntaxError);

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: false,
        status: 502,
        text: async () => '<html>Bad Gateway</html>',
      })),
    );
    const badGateway = await fetchJson('https://api.example.com/invalid-502');
    expect(badGateway.ok).toBe(false);
    expect(badGateway.status).toBe(502);
    expect(badGateway.data).toBeUndefined();
    expect(badGateway.text).toContain('Bad Gateway');

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => ({ code: 0, message: 'ok' }),
      })),
    );
    const mockOnlyJson = await fetchJson<{ code: number; message: string }>('https://api.example.com/json-only');
    expect(mockOnlyJson.data).toEqual({ code: 0, message: 'ok' });
  });
});
