import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createLogger,
  emitStructuredLog,
  getActiveLogLevel,
  redactSensitiveString,
  redactSensitiveValue,
} from '../src/lib/logger.js';

describe('structured logger (ISS-008)', () => {
  const originalLevel = process.env.LOG_LEVEL;

  afterEach(() => {
    if (originalLevel === undefined) delete process.env.LOG_LEVEL;
    else process.env.LOG_LEVEL = originalLevel;
    vi.restoreAllMocks();
  });

  it('emits structured JSON lines with redaction for sensitive keys and cookie tokens', () => {
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const log = createLogger('bilibili-poller');

    log.info('poll_ok', {
      bvid: 'BV1xx',
      sessdata: 'secret-cookie-value',
      cookie: 'SESSDATA=abc123; bili_jct=def456',
      note: 'Bearer super_secret_token_99',
    });

    expect(infoSpy).toHaveBeenCalledTimes(1);
    const parsed = JSON.parse(String(infoSpy.mock.calls[0][0])) as Record<string, unknown>;
    expect(parsed.level).toBe('info');
    expect(parsed.module).toBe('bilibili-poller');
    expect(parsed.message).toBe('poll_ok');
    expect(parsed.bvid).toBe('BV1xx');
    expect(parsed.sessdata).toBe('[REDACTED]');
    expect(parsed.cookie).toBe('[REDACTED]');
    expect(parsed.note).toBe('Bearer [REDACTED]');
    expect(typeof parsed.timestamp).toBe('string');
  });

  it('serializes Error objects safely and redacts secrets inside error messages', () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const log = createLogger('search');

    log.error('search_failed', new Error('failed with api_key=sk-123456 and SESSDATA=xyz999'));

    expect(errorSpy).toHaveBeenCalledTimes(1);
    const parsed = JSON.parse(String(errorSpy.mock.calls[0][0])) as Record<string, unknown>;
    expect(parsed.level).toBe('error');
    expect(parsed.module).toBe('search');
    expect(parsed.error_class).toBe('Error');
    expect(parsed.error).toContain('api_key=[REDACTED]');
    expect(parsed.error).toContain('SESSDATA=[REDACTED]');
    expect(String(parsed.error)).not.toContain('sk-123456');
    expect(String(parsed.error)).not.toContain('xyz999');
  });

  it('respects LOG_LEVEL threshold and supports child loggers and emitStructuredLog', () => {
    process.env.LOG_LEVEL = 'warn';
    expect(getActiveLogLevel()).toBe('warn');

    const debugSpy = vi.spyOn(console, 'debug').mockImplementation(() => undefined);
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);

    const log = createLogger('worker').child('poll');
    log.debug('hidden');
    log.info('hidden');
    log.warn('visible_warn', { retries: 2 });
    emitStructuredLog('warn', { message: 'structured_warn', token: 'top-secret' }, 'log');

    expect(debugSpy).not.toHaveBeenCalled();
    expect(infoSpy).not.toHaveBeenCalled();
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(logSpy).toHaveBeenCalledTimes(1);

    const warnPayload = JSON.parse(String(warnSpy.mock.calls[0][0])) as Record<string, unknown>;
    expect(warnPayload.module).toBe('worker:poll');
    expect(warnPayload.retries).toBe(2);

    const logPayload = JSON.parse(String(logSpy.mock.calls[0][0])) as Record<string, unknown>;
    expect(logPayload.token).toBe('[REDACTED]');
  });

  it('handles circular references and primitive details safely', () => {
    const obj: Record<string, unknown> = { ok: true };
    obj.self = obj;
    const redacted = redactSensitiveValue(obj) as Record<string, unknown>;
    expect(redacted.self).toBe('[Circular]');
    expect(redactSensitiveString('bili_jct=secret123')).toBe('bili_jct=[REDACTED]');
  });

  it('redacts ?key=, BUVID3, buvid4, x-api-key, x_api_key, x-admin-session, and x_admin_session (W1-02)', () => {
    const redactedObj = redactSensitiveValue({
      BUVID3: 'buvid3-secret',
      buvid4: 'buvid4-secret',
      'x-api-key': 'hdr-api-secret',
      x_api_key: 'snake-api-secret',
      'x-admin-session': 'hdr-session-secret',
      x_admin_session: 'snake-session-secret',
      safe: 'visible',
    }) as Record<string, unknown>;

    expect(redactedObj.BUVID3).toBe('[REDACTED]');
    expect(redactedObj.buvid4).toBe('[REDACTED]');
    expect(redactedObj['x-api-key']).toBe('[REDACTED]');
    expect(redactedObj.x_api_key).toBe('[REDACTED]');
    expect(redactedObj['x-admin-session']).toBe('[REDACTED]');
    expect(redactedObj.x_admin_session).toBe('[REDACTED]');
    expect(redactedObj.safe).toBe('visible');

    const redactedUrl = redactSensitiveString(
      'GET https://www.googleapis.com/customsearch/v1?key=AIzaSecret999&cx=12345&q=hello',
    );
    expect(redactedUrl).toContain('?key=[REDACTED]&cx=12345');
    expect(redactedUrl).not.toContain('AIzaSecret999');

    const redactedCookie = redactSensitiveString('Cookie: BUVID3=bv3_secret; buvid4=bv4_secret');
    expect(redactedCookie).toContain('BUVID3=[REDACTED]');
    expect(redactedCookie).toContain('buvid4=[REDACTED]');
    expect(redactedCookie).not.toContain('bv3_secret');
    expect(redactedCookie).not.toContain('bv4_secret');

    const redactedHeaders = redactSensitiveString(
      'x-api-key: key_hdr_1, x_api_key=key_snake_2, x-admin-session: sess_hdr_3, x_admin_session=sess_snake_4',
    );
    expect(redactedHeaders).not.toContain('key_hdr_1');
    expect(redactedHeaders).not.toContain('key_snake_2');
    expect(redactedHeaders).not.toContain('sess_hdr_3');
    expect(redactedHeaders).not.toContain('sess_snake_4');
  });
});
