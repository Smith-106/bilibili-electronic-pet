/**
 * Unified Outbound HTTP Client (W2-02) in `src/lib/`.
 * Enforces: SSRF validation (`assertSafeOutboundUrl`), forced `redirect: 'error'`,
 * full-lifecycle timeout (headers + body), hard 2 MiB response byte cap, and optional
 * bounded full-jitter retries (`retries: 0` default so POSTs never double-submit).
 */

import {
  assertSafeOutboundUrl,
  UnsafeOutboundUrlError,
  type OutboundUrlGuardOptions,
} from './outbound-url-guard.js';

export { UnsafeOutboundUrlError, type OutboundUrlGuardOptions };

export const DEFAULT_MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
export const DEFAULT_HTTP_TIMEOUT_MS = 15_000;
const MAX_SAFE_TIMEOUT_MS = 2_147_483_647;
const DEFAULT_RETRY_BASE_DELAY_MS = 200;
const DEFAULT_RETRY_MAX_DELAY_MS = 5_000;

export class ResponseBodyTooLargeError extends Error {
  readonly maxBytes: number;
  readonly actualBytes?: number;
  readonly status?: number;

  constructor(maxBytes: number, actualBytes?: number, status?: number) {
    super(
      actualBytes !== undefined
        ? `Response body exceeded limit of ${maxBytes} bytes (received ${actualBytes} bytes)`
        : `Response body exceeded limit of ${maxBytes} bytes`,
    );
    this.name = 'ResponseBodyTooLargeError';
    this.maxBytes = maxBytes;
    this.actualBytes = actualBytes;
    this.status = status;
  }
}

export type HttpResponseType = 'json' | 'text' | 'auto' | 'none';

export interface HttpRequestOptions {
  method?: string;
  headers?: Record<string, string>;
  body?: string | Uint8Array;
  /** Total timeout covering both response headers and full body read (ms). */
  timeoutMs?: number;
  /** Maximum response body size in bytes (default 2 MiB). */
  maxResponseBytes?: number;
  /** SSRF / scheme / host allowlist policy passed to `assertSafeOutboundUrl`. */
  urlGuard?: OutboundUrlGuardOptions;
  /**
   * Optional bounded retries on transient network errors / 408 / 429 / 5xx.
   * Defaults to 0 so non-idempotent POST requests never double-submit.
   */
  retries?: number;
  retryBaseDelayMs?: number;
  retryMaxDelayMs?: number;
  /** How to decode the response body inside the timeout + byte-cap boundary. Default: 'auto'. */
  responseType?: HttpResponseType;
  /** Whether to read the response body when `!response.ok`. Default: true. */
  readErrorBody?: boolean;
}

export interface HttpResponse<T = unknown> {
  ok: boolean;
  status: number;
  statusText: string;
  headers: Headers | undefined;
  text: string;
  data: T | undefined;
  jsonError?: unknown;
  byteLength: number;
}

type BodyReadResult<T> = {
  text: string;
  data: T | undefined;
  jsonError?: unknown;
  byteLength: number;
};

function resolveTimeoutMs(raw: number | undefined): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) {
    return DEFAULT_HTTP_TIMEOUT_MS;
  }
  return Math.min(Math.floor(raw), MAX_SAFE_TIMEOUT_MS);
}

function resolveMaxResponseBytes(raw: number | undefined): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) {
    return DEFAULT_MAX_RESPONSE_BYTES;
  }
  return Math.floor(raw);
}

function resolveRetries(raw: number | undefined): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) {
    return 0;
  }
  return Math.min(10, Math.floor(raw));
}

function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 429 || (status >= 500 && status <= 599);
}

function isNonRetryableError(error: unknown): boolean {
  return error instanceof UnsafeOutboundUrlError || error instanceof ResponseBodyTooLargeError;
}

function computeJitteredBackoffMs(attempt: number, baseDelayMs: number, maxDelayMs: number): number {
  const safeBase = Number.isFinite(baseDelayMs) && baseDelayMs > 0 ? baseDelayMs : DEFAULT_RETRY_BASE_DELAY_MS;
  const safeMax = Number.isFinite(maxDelayMs) && maxDelayMs >= safeBase ? maxDelayMs : Math.max(safeBase, DEFAULT_RETRY_MAX_DELAY_MS);
  const ceiling = Math.min(safeMax, safeBase * 2 ** attempt);
  return Math.floor(Math.random() * ceiling);
}

function sleepMs(delayMs: number): Promise<void> {
  if (delayMs <= 0) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    setTimeout(resolve, delayMs);
  });
}

async function cancelBodyQuietly(response: Response): Promise<void> {
  if (response.body && typeof response.body.cancel === 'function') {
    await response.body.cancel().catch(() => {});
  }
}

function parseContentLength(response: Response): number | null {
  const headers = response.headers as { get?: (name: string) => string | null } | undefined;
  if (!headers || typeof headers.get !== 'function') {
    return null;
  }
  const raw = headers.get('content-length');
  if (raw === null || raw.trim() === '') {
    return null;
  }
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

function decodeJsonSafe<T>(text: string): { data: T | undefined; jsonError?: unknown } {
  try {
    return { data: JSON.parse(text) as T };
  } catch (error) {
    return { data: undefined, jsonError: error };
  }
}

async function readStreamWithLimit(
  stream: ReadableStream<Uint8Array>,
  maxBytes: number,
  status: number,
): Promise<{ text: string; byteLength: number }> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      if (!value || value.byteLength === 0) {
        continue;
      }
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new ResponseBodyTooLargeError(maxBytes, totalBytes, status);
      }
      chunks.push(value);
    }
  } finally {
    if (typeof reader.releaseLock === 'function') {
      try {
        reader.releaseLock();
      } catch {
        // Ignore if reader was already cancelled/released.
      }
    }
  }

  const buffer = chunks.length === 1 ? Buffer.from(chunks[0].buffer, chunks[0].byteOffset, chunks[0].byteLength) : Buffer.concat(chunks);
  return {
    text: buffer.toString('utf8'),
    byteLength: totalBytes,
  };
}

async function readBoundedBody<T>(
  response: Response,
  maxBytes: number,
  responseType: HttpResponseType,
  status: number,
): Promise<BodyReadResult<T>> {
  const declaredLength = parseContentLength(response);
  if (declaredLength !== null && declaredLength > maxBytes) {
    await cancelBodyQuietly(response);
    throw new ResponseBodyTooLargeError(maxBytes, declaredLength, status);
  }

  if (responseType === 'none') {
    await cancelBodyQuietly(response);
    return { text: '', data: undefined, byteLength: 0 };
  }

  // Real Fetch API / Undici Response: stream-read bytes with hard cap before decoding.
  if (response.body && typeof response.body.getReader === 'function') {
    const { text, byteLength } = await readStreamWithLimit(response.body, maxBytes, status);
    if (responseType === 'text') {
      return { text, data: undefined, byteLength };
    }
    const parsed = decodeJsonSafe<T>(text);
    return { text, data: parsed.data, jsonError: parsed.jsonError, byteLength };
  }

  // Fallback for partial/mocked Response objects (e.g. Vitest mocks providing only `.json()` or `.text()`).
  const hasJson = typeof response.json === 'function';
  const hasText = typeof response.text === 'function';

  if (responseType === 'text') {
    if (hasText) {
      const text = String(await response.text());
      const byteLength = Buffer.byteLength(text, 'utf8');
      if (byteLength > maxBytes) {
        throw new ResponseBodyTooLargeError(maxBytes, byteLength, status);
      }
      return { text, data: undefined, byteLength };
    }
    if (hasJson) {
      const data = (await response.json()) as T;
      const text = data === undefined ? '' : (JSON.stringify(data) ?? '');
      const byteLength = Buffer.byteLength(text, 'utf8');
      if (byteLength > maxBytes) {
        throw new ResponseBodyTooLargeError(maxBytes, byteLength, status);
      }
      return { text, data, byteLength };
    }
    return { text: '', data: undefined, byteLength: 0 };
  }

  if (hasJson) {
    try {
      const data = (await response.json()) as T;
      if (data === undefined) {
        return { text: '', data: undefined, byteLength: 0 };
      }
      const text = JSON.stringify(data) ?? '';
      const byteLength = Buffer.byteLength(text, 'utf8');
      if (byteLength > maxBytes) {
        throw new ResponseBodyTooLargeError(maxBytes, byteLength, status);
      }
      return { text, data, byteLength };
    } catch (jsonError) {
      if (jsonError instanceof ResponseBodyTooLargeError) {
        throw jsonError;
      }
      if (hasText) {
        const text = String(await response.text());
        const byteLength = Buffer.byteLength(text, 'utf8');
        if (byteLength > maxBytes) {
          throw new ResponseBodyTooLargeError(maxBytes, byteLength, status);
        }
        return { text, data: undefined, jsonError, byteLength };
      }
      return { text: '', data: undefined, jsonError, byteLength: 0 };
    }
  }

  if (hasText) {
    const text = String(await response.text());
    const byteLength = Buffer.byteLength(text, 'utf8');
    if (byteLength > maxBytes) {
      throw new ResponseBodyTooLargeError(maxBytes, byteLength, status);
    }
    const parsed = decodeJsonSafe<T>(text);
    return { text, data: parsed.data, jsonError: parsed.jsonError, byteLength };
  }

  return { text: '', data: undefined, byteLength: 0 };
}

/**
 * Execute an outbound HTTP request with unified SSRF validation, forced `redirect: 'error'`,
 * full-lifecycle timeout (headers + body), 2 MiB response size cap, and optional bounded retries.
 */
export async function httpRequest<T = unknown>(
  url: string,
  options: HttpRequestOptions = {},
): Promise<HttpResponse<T>> {
  assertSafeOutboundUrl(url, options.urlGuard);

  const timeoutMs = resolveTimeoutMs(options.timeoutMs);
  const maxBytes = resolveMaxResponseBytes(options.maxResponseBytes);
  const maxRetries = resolveRetries(options.retries);
  const retryBaseDelayMs = options.retryBaseDelayMs ?? DEFAULT_RETRY_BASE_DELAY_MS;
  const retryMaxDelayMs = options.retryMaxDelayMs ?? DEFAULT_RETRY_MAX_DELAY_MS;
  const responseType = options.responseType ?? 'auto';
  const readErrorBody = options.readErrorBody ?? true;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const fetchInit: RequestInit = {
        redirect: 'error',
        signal: controller.signal,
      };
      if (options.method !== undefined) {
        fetchInit.method = options.method;
      }
      if (options.headers !== undefined) {
        fetchInit.headers = options.headers;
      }
      if (options.body !== undefined) {
        fetchInit.body = options.body as BodyInit;
      }

      const response = await fetch(url, fetchInit);
      const status = typeof response.status === 'number' ? response.status : response.ok ? 200 : 500;
      const statusText = typeof response.statusText === 'string' ? response.statusText : '';

      if (!response.ok && attempt < maxRetries && isRetryableStatus(status)) {
        await cancelBodyQuietly(response);
        const delayMs = computeJitteredBackoffMs(attempt, retryBaseDelayMs, retryMaxDelayMs);
        clearTimeout(timeoutId);
        await sleepMs(delayMs);
        continue;
      }

      const effectiveResponseType: HttpResponseType = !response.ok && !readErrorBody ? 'none' : responseType;
      const bodyResult = await readBoundedBody<T>(response, maxBytes, effectiveResponseType, status);

      return {
        ok: Boolean(response.ok),
        status,
        statusText,
        headers: response.headers,
        text: bodyResult.text,
        data: bodyResult.data,
        ...(bodyResult.jsonError !== undefined ? { jsonError: bodyResult.jsonError } : {}),
        byteLength: bodyResult.byteLength,
      };
    } catch (error) {
      if (attempt < maxRetries && !isNonRetryableError(error)) {
        const delayMs = computeJitteredBackoffMs(attempt, retryBaseDelayMs, retryMaxDelayMs);
        clearTimeout(timeoutId);
        await sleepMs(delayMs);
        continue;
      }
      throw error;
    } finally {
      clearTimeout(timeoutId);
    }
  }

  // Unreachable because the loop always returns or throws on the final attempt.
  throw new Error('http_request_exhausted');
}

/**
 * Outbound JSON helper built on `httpRequest`.
 * Throws the JSON parse error when `response.ok` is true and the body is not valid JSON.
 */
export async function fetchJson<T = unknown>(
  url: string,
  options: Omit<HttpRequestOptions, 'responseType'> = {},
): Promise<HttpResponse<T>> {
  const response = await httpRequest<T>(url, { ...options, responseType: 'json' });
  if (response.ok && response.jsonError !== undefined) {
    throw response.jsonError;
  }
  return response;
}

/**
 * Outbound UTF-8 text helper built on `httpRequest`.
 */
export async function fetchText(
  url: string,
  options: Omit<HttpRequestOptions, 'responseType'> = {},
): Promise<HttpResponse<undefined>> {
  return httpRequest<undefined>(url, { ...options, responseType: 'text' });
}
