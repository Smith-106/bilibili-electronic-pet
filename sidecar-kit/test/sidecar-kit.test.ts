import Fastify from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  assertSafeSidecarUrl,
  createSidecarServer,
  hasText,
  isAuthorizedBearer,
  isBasePublishPayload,
  publishViaWebhookProxy,
  resolveListenPort,
  resolveUpstreamTimeoutSeconds,
  SAFE_SIDECAR_ERROR_REASONS,
  sanitizeSidecarReason,
  startSidecarService,
} from '../src/index.js';

function createTestServer(
  env: NodeJS.ProcessEnv = {},
  mode: 'mock' | 'webhook_proxy' | 'custom' = 'mock',
) {
  return createSidecarServer({
    fastifyFactory: Fastify,
    serviceName: 'demo-sidecar',
    platform: 'demo',
    mode,
    env,
    tokenEnvKey: 'DEMO_SIDECAR_TOKEN',
    upstreamUrlEnvKey: 'DEMO_UPSTREAM_URL',
    upstreamTokenEnvKey: 'DEMO_UPSTREAM_TOKEN',
    upstreamTimeoutEnvKey: 'DEMO_UPSTREAM_TIMEOUT_SECONDS',
    extraHealthFields: { custom_flag: true },
  });
}

describe('sidecar-kit helpers', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('validates text, bearer tokens, timeout bounds, ports, and payloads', () => {
    expect(hasText('abc')).toBe(true);
    expect(hasText('   ')).toBe(false);
    expect(hasText(123)).toBe(false);

    expect(isAuthorizedBearer(undefined, 'secret')).toBe(false);
    expect(isAuthorizedBearer('Basic secret', 'secret')).toBe(false);
    expect(isAuthorizedBearer('Bearer short', 'secret')).toBe(false);
    expect(isAuthorizedBearer('Bearer wrong!', 'secret')).toBe(false);
    expect(isAuthorizedBearer('Bearer secret', 'secret')).toBe(true);

    expect(resolveUpstreamTimeoutSeconds({}, 'DEMO_TIMEOUT')).toBe(15);
    expect(resolveUpstreamTimeoutSeconds({ DEMO_TIMEOUT: '30' }, 'DEMO_TIMEOUT')).toBe(30);
    expect(resolveUpstreamTimeoutSeconds({ DEMO_TIMEOUT: 'abc' }, 'DEMO_TIMEOUT')).toBe(15);
    expect(resolveUpstreamTimeoutSeconds({ DEMO_TIMEOUT: '0' }, 'DEMO_TIMEOUT')).toBe(15);
    expect(resolveUpstreamTimeoutSeconds({ DEMO_TIMEOUT: '999' }, 'DEMO_TIMEOUT')).toBe(15);

    expect(resolveListenPort({})).toBe(8080);
    expect(resolveListenPort({ PORT: '9000' })).toBe(9000);
    expect(resolveListenPort({ PORT: '0' })).toBe(8080);
    expect(resolveListenPort({ PORT: '70000' })).toBe(8080);
    expect(resolveListenPort({ PORT: 'bad' })).toBe(8080);

    expect(isBasePublishPayload(null, 'demo')).toBe(false);
    expect(isBasePublishPayload('str', 'demo')).toBe(false);
    expect(
      isBasePublishPayload(
        {
          platform: 'other',
          comment_id: 'c1',
          reply_text: 'hi',
          force_publish: false,
          trace_id: 't1',
        },
        'demo',
      ),
    ).toBe(false);
    expect(
      isBasePublishPayload(
        {
          platform: 'demo',
          comment_id: 'c1',
          reply_text: 'hi',
          force_publish: true,
          trace_id: 't1',
        },
        'demo',
      ),
    ).toBe(true);
  });

  it('handles health, trace headers, auth, validation, mock mode, webhook mode, and custom handlers', async () => {
    const app = createTestServer({ DEMO_SIDECAR_TOKEN: 'secret-token' }, 'mock');
    const health = await app.inject({ method: 'GET', url: '/health' });
    expect(health.statusCode).toBe(200);
    expect(health.json()).toEqual({
      ok: true,
      service: 'demo-sidecar',
      mode: 'mock',
      upstream_configured: false,
      custom_flag: true,
    });

    const healthz = await app.inject({ method: 'GET', url: '/healthz' });
    expect(healthz.statusCode).toBe(200);
    expect(healthz.json()).toEqual(health.json());

    const unauth = await app.inject({
      method: 'POST',
      url: '/publish',
      headers: { 'x-trace-id': '  hdr-trace  ' },
      payload: {},
    });
    expect(unauth.statusCode).toBe(401);
    expect(unauth.headers['x-trace-id']).toBe('hdr-trace');

    const invalid = await app.inject({
      method: 'POST',
      url: '/publish',
      headers: { authorization: 'Bearer secret-token' },
      payload: { platform: 'demo' },
    });
    expect(invalid.statusCode).toBe(400);

    const mockOk = await app.inject({
      method: 'POST',
      url: '/publish',
      headers: { authorization: 'Bearer secret-token' },
      payload: {
        platform: 'demo',
        comment_id: 'c1',
        reply_text: 'hello',
        force_publish: false,
        trace_id: 'trace-1',
      },
    });
    expect(mockOk.statusCode).toBe(200);
    expect(mockOk.headers['x-trace-id']).toBe('trace-1');
    expect(mockOk.json()).toMatchObject({ published: true, reason: 'sidecar_publish_ok' });
    await app.close();

    const prodFailClosed = createTestServer({ NODE_ENV: 'production' }, 'mock');
    const prodResp = await prodFailClosed.inject({
      method: 'POST',
      url: '/publish',
      payload: {
        platform: 'demo',
        comment_id: 'c1',
        reply_text: 'hello',
        force_publish: false,
        trace_id: 'trace-prod',
      },
    });
    expect(prodResp.statusCode).toBe(503);
    expect(prodResp.json()).toEqual({ published: false, reason: 'sidecar_auth_unconfigured' });
    await prodFailClosed.close();

    const prodMockForbidden = createTestServer(
      { NODE_ENV: 'production', DEMO_SIDECAR_TOKEN: 'secret-token' },
      'mock',
    );
    const prodMockResp = await prodMockForbidden.inject({
      method: 'POST',
      url: '/publish',
      headers: { authorization: 'Bearer secret-token' },
      payload: {
        platform: 'demo',
        comment_id: 'c1',
        reply_text: 'hello',
        force_publish: false,
        trace_id: 'trace-prod-mock',
      },
    });
    expect(prodMockResp.statusCode).toBe(503);
    expect(prodMockResp.json()).toEqual({
      published: false,
      reason: 'mock_mode_forbidden_in_production',
    });
    await prodMockForbidden.close();

    const customInvalidApp = createSidecarServer({
      fastifyFactory: Fastify,
      serviceName: 'demo-sidecar',
      platform: 'demo',
      mode: 'custom',
      env: {},
      tokenEnvKey: 'DEMO_SIDECAR_TOKEN',
      upstreamUrlEnvKey: 'DEMO_UPSTREAM_URL',
      upstreamTokenEnvKey: 'DEMO_UPSTREAM_TOKEN',
      upstreamTimeoutEnvKey: 'DEMO_UPSTREAM_TIMEOUT_SECONDS',
      publishHandler: async () => ({ published: false, reason: 'invalid_payload' }),
    });
    const customInvalidResp = await customInvalidApp.inject({
      method: 'POST',
      url: '/publish',
      payload: {
        platform: 'demo',
        comment_id: 'c1',
        reply_text: 'hello',
        force_publish: false,
        trace_id: 'trace-custom-invalid',
      },
    });
    expect(customInvalidResp.statusCode).toBe(400);
    expect(customInvalidResp.json()).toEqual({ published: false, reason: 'invalid_payload' });
    await customInvalidApp.close();

    const customApp = createSidecarServer({
      fastifyFactory: Fastify,
      serviceName: 'demo-sidecar',
      platform: 'demo',
      mode: 'custom',
      env: {},
      tokenEnvKey: 'DEMO_SIDECAR_TOKEN',
      upstreamUrlEnvKey: 'DEMO_UPSTREAM_URL',
      upstreamTokenEnvKey: 'DEMO_UPSTREAM_TOKEN',
      upstreamTimeoutEnvKey: 'DEMO_UPSTREAM_TIMEOUT_SECONDS',
      publishHandler: async () => ({ published: false, reason: 'auth' }),
    });
    const customResp = await customApp.inject({
      method: 'POST',
      url: '/publish',
      payload: {
        platform: 'demo',
        comment_id: 'c1',
        reply_text: 'hello',
        force_publish: false,
        trace_id: 'trace-custom',
      },
    });
    expect(customResp.statusCode).toBe(401);
    await customApp.close();
  });

  it('validates sidecar outbound URLs against SSRF and sanitizes upstream reasons', () => {
    expect(assertSafeSidecarUrl('https://upstream.example.test/publish').href).toBe(
      'https://upstream.example.test/publish',
    );
    expect(assertSafeSidecarUrl('http://127.0.0.1:3000/send_group_msg').hostname).toBe('127.0.0.1');
    expect(assertSafeSidecarUrl('http://[::1]:3000/send_group_msg').hostname).toBe('[::1]');
    expect(assertSafeSidecarUrl('http://[::ffff:127.0.0.1]:3000/hook').protocol).toBe('http:');

    for (const badUrl of [
      'not-a-url',
      'file:///etc/passwd',
      'ftp://example.test/file',
      'http://169.254.169.254/latest/meta-data',
      'http://169.254.170.2/v2/credentials',
      'http://100.100.100.200/latest/meta-data',
      'http://0.0.0.0:8080/publish',
      'http://metadata.google.internal/computeMetadata/v1/',
      'http://[fd00:ec2::254]/latest/meta-data',
      'http://[fe80::1]/publish',
      'http://[::]/publish',
      'http://[::ffff:169.254.169.254]/latest/meta-data',
      'http://[::ffff:a9fe:a9fe]/latest/meta-data',
    ]) {
      expect(() => assertSafeSidecarUrl(badUrl)).toThrow();
    }

    expect(sanitizeSidecarReason(null, 'fallback')).toBe('fallback');
    expect(sanitizeSidecarReason('   ', 'fallback')).toBe('fallback');
    expect(sanitizeSidecarReason('SQLSTATE[28000] secret', 'fallback')).toBe('fallback');
    expect(sanitizeSidecarReason('  upstream_publish_ok  ', 'fallback')).toBe('upstream_publish_ok');
    expect(
      sanitizeSidecarReason('sidecar_publish_ok', 'upstream_500', SAFE_SIDECAR_ERROR_REASONS),
    ).toBe('upstream_500');
  });

  it('handles webhook proxy success, failure, non-json errors, auth errors, SSRF blocks, and network throws', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          published: true,
          reason: 'upstream_publish_ok',
          published_at: '2026-12-09T00:00:00.000Z',
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ published: false }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => {
          throw new Error('html_login_page');
        },
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ['not', 'an', 'object'],
      })
      .mockResolvedValueOnce({
        ok: false,
        status: 503,
        json: async () => ({ reason: 'upstream_busy' }),
      })
      .mockResolvedValueOnce({
        ok: false,
        status: 503,
        json: async () => ({ reason: 'SQLSTATE[28000] raw internal message' }),
      })
      .mockResolvedValueOnce({
        ok: false,
        status: 500,
        json: async () => {
          throw new Error('bad json');
        },
      })
      .mockRejectedValueOnce(new Error('network_down'));
    vi.stubGlobal('fetch', fetchMock);

    const log = { error: vi.fn() } as unknown as Parameters<typeof publishViaWebhookProxy>[2];
    const payload = {
      platform: 'demo' as const,
      comment_id: 'c1',
      reply_text: 'hello',
      force_publish: false,
      trace_id: 'trace-wh',
    };

    expect(
      await publishViaWebhookProxy(
        payload,
        { upstreamUrl: undefined, timeoutSeconds: 15, failureLogEvent: 'demo_failed' },
        log,
      ),
    ).toEqual({ published: false, reason: 'not_configured' });

    expect(
      await publishViaWebhookProxy(
        payload,
        {
          upstreamUrl: 'http://169.254.169.254/latest/meta-data',
          timeoutSeconds: 15,
          failureLogEvent: 'demo_failed',
        },
        log,
      ),
    ).toEqual({ published: false, reason: 'unsafe_upstream_url' });
    expect(fetchMock).not.toHaveBeenCalled();

    expect(
      await publishViaWebhookProxy(
        payload,
        {
          upstreamUrl: 'https://example.test/publish',
          upstreamToken: 'tok',
          timeoutSeconds: 15,
          failureLogEvent: 'demo_failed',
        },
        log,
      ),
    ).toEqual({
      published: true,
      reason: 'upstream_publish_ok',
      published_at: '2026-12-09T00:00:00.000Z',
    });
    expect(fetchMock).toHaveBeenLastCalledWith(
      'https://example.test/publish',
      expect.objectContaining({ redirect: 'error' }),
    );

    const falsePub = await publishViaWebhookProxy(
      payload,
      {
        upstreamUrl: 'https://example.test/publish',
        timeoutSeconds: 15,
        failureLogEvent: 'demo_failed',
      },
      log,
    );
    expect(falsePub).toMatchObject({ published: false, reason: 'upstream_rejected' });
    expect(falsePub.published_at).toEqual(expect.any(String));

    expect(
      await publishViaWebhookProxy(
        payload,
        {
          upstreamUrl: 'https://example.test/publish',
          timeoutSeconds: 15,
          failureLogEvent: 'demo_failed',
        },
        log,
      ),
    ).toEqual({ published: false, reason: 'upstream_invalid_response' });

    expect(
      await publishViaWebhookProxy(
        payload,
        {
          upstreamUrl: 'https://example.test/publish',
          timeoutSeconds: 15,
          failureLogEvent: 'demo_failed',
        },
        log,
      ),
    ).toEqual({ published: false, reason: 'upstream_invalid_response' });

    expect(
      await publishViaWebhookProxy(
        payload,
        {
          upstreamUrl: 'https://example.test/publish',
          timeoutSeconds: 15,
          failureLogEvent: 'demo_failed',
        },
        log,
      ),
    ).toEqual({ published: false, reason: 'upstream_busy' });

    expect(
      await publishViaWebhookProxy(
        payload,
        {
          upstreamUrl: 'https://example.test/publish',
          timeoutSeconds: 15,
          failureLogEvent: 'demo_failed',
        },
        log,
      ),
    ).toEqual({ published: false, reason: 'upstream_503' });

    expect(
      await publishViaWebhookProxy(
        payload,
        {
          upstreamUrl: 'https://example.test/publish',
          timeoutSeconds: 15,
          failureLogEvent: 'demo_failed',
        },
        log,
      ),
    ).toEqual({ published: false, reason: 'upstream_500' });

    expect(
      await publishViaWebhookProxy(
        payload,
        {
          upstreamUrl: 'https://example.test/publish',
          timeoutSeconds: 15,
          failureLogEvent: 'demo_failed',
        },
        log,
      ),
    ).toEqual({ published: false, reason: 'upstream_error' });

    const webhookServer = createTestServer(
      {
        DEMO_UPSTREAM_URL: 'https://example.test/publish',
      },
      'webhook_proxy',
    );
    fetchMock
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ published: true }),
      })
      .mockResolvedValueOnce({
        ok: false,
        status: 503,
        json: async () => ({ reason: 'downstream_down' }),
      });
    const okResp = await webhookServer.inject({
      method: 'POST',
      url: '/publish',
      payload,
    });
    expect(okResp.statusCode).toBe(200);
    const errResp = await webhookServer.inject({
      method: 'POST',
      url: '/publish',
      payload,
    });
    expect(errResp.statusCode).toBe(502);
    expect(errResp.json()).toEqual({ published: false, reason: 'upstream_503' });
    await webhookServer.close();
  });

  it('enforces CWE-209 error handler for client JSON errors, generic 4xx, and unhandled 500 errors', async () => {
    const app = createTestServer();
    app.get('/err-400', async () => {
      const err = new Error('secret_client_detail') as Error & { statusCode: number };
      err.statusCode = 400;
      throw err;
    });
    app.get('/err-400-validation-non-error', async () => {
      throw { statusCode: 400, validation: [{ message: 'bad' }] };
    });
    app.get('/err-500', async () => {
      throw new Error('sensitive_db_password');
    });

    const invalidJson = await app.inject({
      method: 'POST',
      url: '/publish',
      headers: { 'content-type': 'application/json' },
      payload: '{broken',
    });
    expect(invalidJson.statusCode).toBe(400);
    expect(invalidJson.json().detail).toEqual(expect.any(String));

    const generic400 = await app.inject({ method: 'GET', url: '/err-400' });
    expect(generic400.statusCode).toBe(400);
    expect(generic400.json()).toEqual({ detail: 'bad_request' });

    const nonError400 = await app.inject({ method: 'GET', url: '/err-400-validation-non-error' });
    expect(nonError400.statusCode).toBe(400);
    expect(nonError400.json()).toEqual({ detail: '[object Object]' });

    const internal500 = await app.inject({ method: 'GET', url: '/err-500' });
    expect(internal500.statusCode).toBe(500);
    expect(internal500.json()).toEqual({ detail: 'internal_error' });

    await app.close();
  });

  it('starts sidecar service and handles idempotent SIGTERM/SIGINT graceful shutdown', async () => {
    const handlers = new Map<string, () => void>();
    const exit = vi.fn();
    const close = vi.fn().mockResolvedValue(undefined);
    const listen = vi.fn().mockResolvedValue('http://127.0.0.1:8080');
    const log = { info: vi.fn(), error: vi.fn() };
    const fakeApp = { listen, close, log } as unknown as ReturnType<typeof createTestServer>;

    await startSidecarService({
      servicePrefix: 'demo_sidecar',
      createServer: () => fakeApp,
      env: { HOST: '127.0.0.1', PORT: '8123' },
      onSignal: (sig, fn) => {
        handlers.set(sig, fn);
      },
      exit,
    });

    expect(listen).toHaveBeenCalledWith({ port: 8123, host: '127.0.0.1' });
    handlers.get('SIGTERM')?.();
    handlers.get('SIGINT')?.();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(close).toHaveBeenCalledTimes(1);
    expect(exit).toHaveBeenCalledWith(0);

    // Also cover close error branch and default env/onSignal/exit fallback resolution
    const handlersErr = new Map<string, () => void>();
    const exitErr = vi.fn();
    const closeErr = vi.fn().mockRejectedValue(new Error('close_boom'));
    const listenErr = vi.fn().mockResolvedValue('http://0.0.0.0:8080');
    const logErr = { info: vi.fn(), error: vi.fn() };
    const fakeAppErr = {
      listen: listenErr,
      close: closeErr,
      log: logErr,
    } as unknown as ReturnType<typeof createTestServer>;

    await startSidecarService({
      servicePrefix: 'demo_sidecar',
      createServer: () => fakeAppErr,
      onSignal: (sig, fn) => {
        handlersErr.set(sig, fn);
      },
      exit: exitErr,
    });
    handlersErr.get('SIGINT')?.();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(logErr.error).toHaveBeenCalledWith(
      expect.objectContaining({ err: expect.any(Error) }),
      'demo_sidecar_close_failed',
    );
    expect(exitErr).toHaveBeenCalledWith(0);

    // Cover default process.on and process.exit bindings
    const defaultSignals = new Map<string, () => void>();
    const onSpy = vi
      .spyOn(process, 'on')
      .mockImplementation(((event: string, listener: () => void) => {
        defaultSignals.set(event, listener);
        return process;
      }) as typeof process.on);
    const exitSpy = vi
      .spyOn(process, 'exit')
      .mockImplementation((() => undefined) as never);
    const defaultClose = vi.fn().mockResolvedValue(undefined);
    const defaultListen = vi.fn().mockResolvedValue('http://0.0.0.0:8080');
    const defaultApp = {
      listen: defaultListen,
      close: defaultClose,
      log: { info: vi.fn(), error: vi.fn() },
    } as unknown as ReturnType<typeof createTestServer>;

    await startSidecarService({
      servicePrefix: 'demo_sidecar',
      createServer: () => defaultApp,
    });
    defaultSignals.get('SIGTERM')?.();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(defaultClose).toHaveBeenCalledTimes(1);
    expect(exitSpy).toHaveBeenCalledWith(0);
    onSpy.mockRestore();
    exitSpy.mockRestore();
  });
});
