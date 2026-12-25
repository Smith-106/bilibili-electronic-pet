import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';

import { getSharedValue, setSharedValue } from '../lib/shared-runtime-state.js';
import { isTrustProxyEnabled } from '../lib/trust-proxy.js';
import type { RuntimeSettings } from './contracts.js';

export const ADMIN_SESSION_COOKIE_NAME = 'bili_pet_admin_session';

const ADMIN_SESSION_VERSION = 'admin-session-v1';
const DEFAULT_ADMIN_SESSION_TTL_SECONDS = 60 * 60 * 12;
const MAX_ADMIN_SESSION_TTL_SECONDS = 60 * 60 * 24 * 7;
const MAX_REVOKED_NONCES = 10_000;
const REVOKED_NONCE_KEY_PREFIX = 'admin:revoked:';

type AdminSessionPayload = {
  v: string;
  scope: 'admin';
  iat: number;
  exp: number;
  nonce: string;
};

export type AdminRequestLike = {
  method?: string;
  protocol?: string;
  headers?: Record<string, string | string[] | undefined>;
};

export type AdminSessionAuthResult = {
  authenticated: boolean;
  source?: 'header' | 'cookie';
  token?: string;
  reason?: string;
};

// 进程内有界吊销集合：nonce -> 过期毫秒时间戳
const revokedNonces = new Map<string, number>();

function pruneExpiredRevokedNonces(now: number): void {
  for (const [nonce, expiresAt] of revokedNonces.entries()) {
    if (expiresAt <= now) {
      revokedNonces.delete(nonce);
    }
  }
}

function recordLocalRevokedNonce(nonce: string, expiresAt: number, now = Date.now()): void {
  pruneExpiredRevokedNonces(now);
  if (revokedNonces.size >= MAX_REVOKED_NONCES && !revokedNonces.has(nonce)) {
    const oldestKey = revokedNonces.keys().next().value;
    if (oldestKey !== undefined) {
      revokedNonces.delete(oldestKey);
    }
  }
  revokedNonces.set(nonce, expiresAt);
}

export function isAdminSessionNonceRevoked(nonce: string, now = Date.now()): boolean {
  const normalized = String(nonce ?? '').trim();
  if (!normalized) {
    return false;
  }
  const expiresAt = revokedNonces.get(normalized);
  if (expiresAt === undefined) {
    return false;
  }
  if (expiresAt <= now) {
    revokedNonces.delete(normalized);
    return false;
  }
  return true;
}

export async function isAdminSessionNonceRevokedShared(nonce: string, now = Date.now()): Promise<boolean> {
  const normalized = String(nonce ?? '').trim();
  if (!normalized) {
    return false;
  }
  if (isAdminSessionNonceRevoked(normalized, now)) {
    return true;
  }
  const remote = await getSharedValue(`${REVOKED_NONCE_KEY_PREFIX}${normalized}`);
  if (remote !== null) {
    // 同步回本地缓存，确保后续同步 verifyAdminSessionToken 调用也立即拒绝
    recordLocalRevokedNonce(normalized, now + MAX_ADMIN_SESSION_TTL_SECONDS * 1000, now);
    return true;
  }
  return false;
}

export function __resetRevokedAdminSessionsForTest(): void {
  revokedNonces.clear();
}

function encodeBase64Url(value: string): string {
  return Buffer.from(value, 'utf8').toString('base64url');
}

function decodeBase64Url(value: string): string | null {
  return Buffer.from(value, 'base64url').toString('utf8');
}

function buildSignature(payload: string, secret: string): Buffer {
  return createHmac('sha256', secret).update(payload, 'utf8').digest();
}

export function deriveAdminSessionSecretFromApiKey(apiKey: string): string {
  return createHmac('sha256', apiKey).update(ADMIN_SESSION_VERSION, 'utf8').digest('hex');
}

export function resolveAdminSessionTtlSeconds(settings: RuntimeSettings): number {
  const raw = settings.adminSessionTtlSeconds;
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) {
    return DEFAULT_ADMIN_SESSION_TTL_SECONDS;
  }
  return Math.min(Math.max(60, Math.trunc(raw)), MAX_ADMIN_SESSION_TTL_SECONDS);
}

export function resolveAdminSessionSecret(settings: RuntimeSettings): string | null {
  const explicitSecret = String(settings.adminSessionSecret ?? '').trim();
  if (explicitSecret) {
    return explicitSecret;
  }

  // 未显式配置 ADMIN_SESSION_SECRET 时派生独立子密钥，避免直接复用主 API Key 签名会话
  const apiKey = String(settings.apiKey ?? '').trim();
  if (!apiKey) {
    return null;
  }
  return deriveAdminSessionSecretFromApiKey(apiKey);
}

export function issueAdminSession(
  settings: RuntimeSettings,
  now = Date.now(),
): { token: string; expiresAt: string } | null {
  const secret = resolveAdminSessionSecret(settings);
  if (!secret) {
    return null;
  }

  const ttlSeconds = resolveAdminSessionTtlSeconds(settings);
  const payload: AdminSessionPayload = {
    v: ADMIN_SESSION_VERSION,
    scope: 'admin',
    iat: now,
    exp: now + ttlSeconds * 1000,
    nonce: randomUUID(),
  };

  const encodedPayload = encodeBase64Url(JSON.stringify(payload));
  const encodedSignature = buildSignature(encodedPayload, secret).toString('base64url');

  return {
    token: `${encodedPayload}.${encodedSignature}`,
    expiresAt: new Date(payload.exp).toISOString(),
  };
}

function parseVerifiedAdminSessionPayload(
  token: string,
  settings: RuntimeSettings,
  now = Date.now(),
): AdminSessionPayload | null {
  const secret = resolveAdminSessionSecret(settings);
  if (!secret) {
    return null;
  }

  const normalizedToken = String(token ?? '').trim();
  if (!normalizedToken) {
    return null;
  }

  const parts = normalizedToken.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    return null;
  }

  const [encodedPayload, encodedSignature] = parts;
  // IMP-M01: verify HMAC-SHA256 signature in constant time BEFORE decoding or parsing JSON
  // so unauthenticated input never reaches JSON.parse and cannot probe payload-parse vs signature timing.
  const expectedSignature = buildSignature(encodedPayload, secret);
  const actualSignature = Buffer.from(encodedSignature, 'base64url');
  if (expectedSignature.length !== actualSignature.length || !timingSafeEqual(expectedSignature, actualSignature)) {
    return null;
  }

  const decodedPayload = decodeBase64Url(encodedPayload);
  if (!decodedPayload) {
    return null;
  }

  let payload: AdminSessionPayload;
  try {
    payload = JSON.parse(decodedPayload) as AdminSessionPayload;
  } catch {
    return null;
  }

  if (
    payload.v !== ADMIN_SESSION_VERSION ||
    payload.scope !== 'admin' ||
    typeof payload.exp !== 'number' ||
    !Number.isFinite(payload.exp) ||
    payload.exp <= now
  ) {
    return null;
  }

  return payload;
}

export function verifyAdminSessionToken(token: string, settings: RuntimeSettings, now = Date.now()): boolean {
  const payload = parseVerifiedAdminSessionPayload(token, settings, now);
  if (!payload) {
    return false;
  }
  if (typeof payload.nonce === 'string' && payload.nonce.trim() && isAdminSessionNonceRevoked(payload.nonce, now)) {
    return false;
  }
  return true;
}

export async function verifyAdminSessionTokenAsync(
  token: string,
  settings: RuntimeSettings,
  now = Date.now(),
): Promise<boolean> {
  const payload = parseVerifiedAdminSessionPayload(token, settings, now);
  if (!payload) {
    return false;
  }
  if (
    typeof payload.nonce === 'string' &&
    payload.nonce.trim() &&
    (await isAdminSessionNonceRevokedShared(payload.nonce, now))
  ) {
    return false;
  }
  return true;
}

export async function revokeAdminSessionToken(
  token: string,
  settings: RuntimeSettings,
  now = Date.now(),
): Promise<{ revoked: boolean; nonce?: string }> {
  const payload = parseVerifiedAdminSessionPayload(token, settings, now);
  if (!payload || typeof payload.nonce !== 'string' || !payload.nonce.trim()) {
    return { revoked: false };
  }
  const nonce = payload.nonce.trim();
  const remainingMs = Math.max(1_000, payload.exp - now);
  recordLocalRevokedNonce(nonce, payload.exp, now);
  await setSharedValue(`${REVOKED_NONCE_KEY_PREFIX}${nonce}`, '1', remainingMs);
  return { revoked: true, nonce };
}

function readHeaderSingle(
  headers: Record<string, string | string[] | undefined> | undefined,
  name: string,
): string {
  if (!headers) {
    return '';
  }
  const value = headers[name] ?? headers[name.toLowerCase()];
  if (Array.isArray(value)) {
    return String(value[0] ?? '').trim();
  }
  return String(value ?? '').trim();
}

export function isSecureRequest(
  request: AdminRequestLike,
  options: { trustProxy?: boolean } = {},
): boolean {
  if (String(request.protocol ?? '').trim().toLowerCase() === 'https') {
    return true;
  }
  const trustProxy = options.trustProxy ?? isTrustProxyEnabled();
  if (!trustProxy) {
    return false;
  }
  const forwardedProto = readHeaderSingle(request.headers, 'x-forwarded-proto');
  const firstProto = forwardedProto.split(',')[0]?.trim().toLowerCase() ?? '';
  return firstProto === 'https';
}

export function buildAdminSessionCookie(
  token: string,
  ttlSeconds: number,
  options: { secure?: boolean } = {},
): string {
  const maxAge = Math.max(0, Math.trunc(ttlSeconds));
  const parts = [
    `${ADMIN_SESSION_COOKIE_NAME}=${token}`,
    'HttpOnly',
    'SameSite=Lax',
    'Path=/',
    `Max-Age=${maxAge}`,
  ];
  if (options.secure) {
    parts.push('Secure');
  }
  return parts.join('; ');
}

export function buildClearAdminSessionCookie(options: { secure?: boolean } = {}): string {
  const parts = [
    `${ADMIN_SESSION_COOKIE_NAME}=`,
    'HttpOnly',
    'SameSite=Lax',
    'Path=/',
    'Max-Age=0',
  ];
  if (options.secure) {
    parts.push('Secure');
  }
  return parts.join('; ');
}

export function extractAdminSessionCookie(request: AdminRequestLike): string {
  const cookieHeader = readHeaderSingle(request.headers, 'cookie');
  if (!cookieHeader) {
    return '';
  }
  for (const part of cookieHeader.split(';')) {
    const eqIndex = part.indexOf('=');
    if (eqIndex <= 0) {
      continue;
    }
    const name = part.slice(0, eqIndex).trim();
    if (name === ADMIN_SESSION_COOKIE_NAME) {
      return part.slice(eqIndex + 1).trim();
    }
  }
  return '';
}

export function isSameOriginCsrfSafe(
  request: AdminRequestLike,
  options: { trustProxy?: boolean } = {},
): boolean {
  const method = String(request.method ?? 'GET').trim().toUpperCase();
  if (method !== 'POST' && method !== 'PUT' && method !== 'PATCH' && method !== 'DELETE') {
    return true;
  }

  const secFetchSite = readHeaderSingle(request.headers, 'sec-fetch-site').toLowerCase();
  if (secFetchSite && secFetchSite !== 'same-origin' && secFetchSite !== 'none') {
    return false;
  }

  const originHeader = readHeaderSingle(request.headers, 'origin');
  if (originHeader) {
    let parsedOrigin: URL;
    try {
      parsedOrigin = new URL(originHeader);
    } catch {
      return false;
    }
    const trustProxy = options.trustProxy ?? isTrustProxyEnabled();
    const forwardedHost = trustProxy
      ? readHeaderSingle(request.headers, 'x-forwarded-host').split(',')[0]?.trim() ?? ''
      : '';
    const hostHeader = forwardedHost || readHeaderSingle(request.headers, 'host');
    if (!hostHeader) {
      return false;
    }
    const expectedProtocol = isSecureRequest(request, { trustProxy }) ? 'https:' : 'http:';
    let expectedHost: string;
    try {
      expectedHost = new URL(`${expectedProtocol}//${hostHeader}`).host.toLowerCase();
    } catch {
      return false;
    }
    return (
      parsedOrigin.protocol.toLowerCase() === expectedProtocol &&
      parsedOrigin.host.toLowerCase() === expectedHost
    );
  }

  return secFetchSite === 'same-origin' || secFetchSite === 'none';
}

export function extractAdminSessionTokenFromRequest(
  request: AdminRequestLike,
): { token: string; source: 'header' | 'cookie' } | null {
  const headerToken = readHeaderSingle(request.headers, 'x-admin-session');
  if (headerToken) {
    return { token: headerToken, source: 'header' };
  }
  const cookieToken = extractAdminSessionCookie(request);
  if (cookieToken) {
    return { token: cookieToken, source: 'cookie' };
  }
  return null;
}

/**
 * Resolve and verify an admin session from `x-admin-session` header or fallback HttpOnly cookie.
 * Cookie fallback is only accepted when `x-admin-session` and `x-api-key` headers are absent,
 * and state-changing methods require same-origin CSRF verification (`Origin` or `Sec-Fetch-Site`).
 */
export function verifyAdminSessionFromRequest(
  request: AdminRequestLike,
  settings: RuntimeSettings,
  now = Date.now(),
): AdminSessionAuthResult {
  const headerToken = readHeaderSingle(request.headers, 'x-admin-session');
  if (headerToken) {
    return verifyAdminSessionToken(headerToken, settings, now)
      ? { authenticated: true, source: 'header', token: headerToken }
      : { authenticated: false, reason: 'invalid_session_header' };
  }

  const apiKeyHeader = readHeaderSingle(request.headers, 'x-api-key');
  if (apiKeyHeader) {
    return { authenticated: false, reason: 'api_key_header_present' };
  }

  const cookieToken = extractAdminSessionCookie(request);
  if (!cookieToken) {
    return { authenticated: false, reason: 'missing_session' };
  }

  if (!isSameOriginCsrfSafe(request)) {
    return { authenticated: false, reason: 'csrf_check_failed' };
  }

  return verifyAdminSessionToken(cookieToken, settings, now)
    ? { authenticated: true, source: 'cookie', token: cookieToken }
    : { authenticated: false, reason: 'invalid_session_cookie' };
}

export async function verifyAdminSessionFromRequestAsync(
  request: AdminRequestLike,
  settings: RuntimeSettings,
  now = Date.now(),
): Promise<AdminSessionAuthResult> {
  const syncResult = verifyAdminSessionFromRequest(request, settings, now);
  if (!syncResult.authenticated || !syncResult.token) {
    return syncResult;
  }
  const validShared = await verifyAdminSessionTokenAsync(syncResult.token, settings, now);
  return validShared ? syncResult : { authenticated: false, reason: 'session_revoked' };
}

/**
 * Authorize admin routes with HttpOnly cookie fallback and shared-store revocation check.
 * When headers are absent and the admin session cookie is present, validates cookie + same-origin CSRF.
 * Otherwise delegates directly to `checkApiKey` (preserving existing header/API-key auth and test mocks).
 */
export async function authorizeAdminRequestWithCookieFallback<
  TRequest extends AdminRequestLike,
  TReply extends { code: (statusCode: number) => { send: (payload: unknown) => unknown } },
>(
  request: TRequest,
  reply: TReply,
  settings: RuntimeSettings,
  checkApiKey: (request: TRequest, reply: TReply, settings: RuntimeSettings) => boolean,
): Promise<boolean> {
  const headerToken = readHeaderSingle(request.headers, 'x-admin-session');
  const apiKeyHeader = readHeaderSingle(request.headers, 'x-api-key');

  if (headerToken) {
    if (verifyAdminSessionToken(headerToken, settings)) {
      const stillValid = await verifyAdminSessionTokenAsync(headerToken, settings);
      if (!stillValid) {
        void reply.code(401).send({ detail: 'unauthorized' });
        return false;
      }
    }
    return checkApiKey(request, reply, settings);
  }

  if (!apiKeyHeader && extractAdminSessionCookie(request)) {
    const cookieAuth = await verifyAdminSessionFromRequestAsync(request, settings);
    if (cookieAuth.authenticated) {
      return true;
    }
    if (cookieAuth.reason === 'csrf_check_failed') {
      void reply.code(403).send({ detail: 'csrf_rejected' });
      return false;
    }
  }

  return checkApiKey(request, reply, settings);
}
