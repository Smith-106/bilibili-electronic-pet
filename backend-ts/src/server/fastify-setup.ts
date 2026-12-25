import Fastify, { type FastifyInstance } from 'fastify';
import { getHeaderValue } from './auth-prehandler.js';
import { isSecureRequest } from './admin-auth.js';
import { ensureTraceId, recordObservabilityEvent } from '../services/observability.js';
import {
  isDomainHttpError,
  isPlatformNotConfiguredError,
  isPrismaP2003,
  isPrismaP2025,
} from '../lib/domain-errors.js';
import { DuplicateKeyError } from '../lib/duplicate-key-error.js';
import { parseEnvBoolean, parseEnvInt } from '../lib/env-parse.js';
import { parseTrustProxyConfig } from '../lib/trust-proxy.js';

export { parseTrustProxyConfig };

const DEFAULT_BODY_LIMIT_BYTES = 1_048_576; // 1 MiB
const MIN_BODY_LIMIT_BYTES = 1_024;
const MAX_BODY_LIMIT_BYTES = 10_485_760; // 10 MiB

const DEFAULT_CSP_HEADER =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'";

const HSTS_HEADER_VALUE = 'max-age=31536000; includeSubDomains';

export type RateLimitBucketName = 'admin_login' | 'companion_actions' | 'events_comment' | 'gateway_publish';

export type SlidingWindowRateLimitDecision = {
  allowed: boolean;
  limit: number;
  remaining: number;
  retryAfterSeconds: number;
};

export type SlidingWindowRateLimiterOptions = {
  windowMs: number;
  maxRequests: number;
  maxTrackedKeys: number;
};

export class BoundedSlidingWindowRateLimiter {
  private readonly buckets = new Map<string, number[]>();
  private readonly windowMs: number;
  private readonly maxRequests: number;
  private readonly maxTrackedKeys: number;

  constructor(options: SlidingWindowRateLimiterOptions) {
    this.windowMs = Math.max(1_000, Math.trunc(options.windowMs));
    this.maxRequests = Math.max(1, Math.trunc(options.maxRequests));
    this.maxTrackedKeys = Math.max(10, Math.trunc(options.maxTrackedKeys));
  }

  consume(key: string, now = Date.now()): SlidingWindowRateLimitDecision {
    const existing = this.buckets.get(key) ?? [];
    const recent = existing.filter((ts) => now - ts < this.windowMs);

    if (recent.length >= this.maxRequests) {
      this.buckets.set(key, recent);
      const oldest = recent[0] ?? now;
      const retryAfterSeconds = Math.max(1, Math.ceil((this.windowMs - (now - oldest)) / 1000));
      return {
        allowed: false,
        limit: this.maxRequests,
        remaining: 0,
        retryAfterSeconds,
      };
    }

    recent.push(now);
    if (!this.buckets.has(key) && this.buckets.size >= this.maxTrackedKeys) {
      this.evictStaleOrOldest(now);
    }
    this.buckets.set(key, recent);

    return {
      allowed: true,
      limit: this.maxRequests,
      remaining: Math.max(0, this.maxRequests - recent.length),
      retryAfterSeconds: 0,
    };
  }

  reset(): void {
    this.buckets.clear();
  }

  private evictStaleOrOldest(now: number): void {
    for (const [trackedKey, timestamps] of this.buckets.entries()) {
      const latest = timestamps[timestamps.length - 1] ?? 0;
      if (now - latest >= this.windowMs) {
        this.buckets.delete(trackedKey);
        if (this.buckets.size < this.maxTrackedKeys) {
          return;
        }
      }
    }
    const oldestKey = this.buckets.keys().next().value;
    if (oldestKey !== undefined) {
      this.buckets.delete(oldestKey);
    }
  }
}

type FastifyRateLimitRegistry = {
  enabled: boolean;
  limiters: Record<RateLimitBucketName, BoundedSlidingWindowRateLimiter>;
  resetAll: () => void;
};

const appRateLimiters = new WeakMap<FastifyInstance, FastifyRateLimitRegistry>();
const activeRateLimitRegistries = new Set<FastifyRateLimitRegistry>();
let rateLimitDisabledForTesting = false;

export function resetFastifyRateLimiters(): void {
  for (const registry of activeRateLimitRegistries) {
    registry.resetAll();
  }
}

export function setFastifyRateLimitDisabledForTesting(disabled: boolean): void {
  rateLimitDisabledForTesting = disabled;
}

export function hasFastifyRateLimiter(app: FastifyInstance): boolean {
  return appRateLimiters.has(app);
}

function normalizeRoutePathname(url: string): string {
  const withoutQuery = url.split('?')[0] || '/';
  if (withoutQuery.length > 1 && withoutQuery.endsWith('/')) {
    return withoutQuery.replace(/\/+$/, '');
  }
  return withoutQuery;
}

function resolveRateLimitBucket(method: string, pathname: string): RateLimitBucketName | null {
  if (method.toUpperCase() !== 'POST') {
    return null;
  }
  if (pathname === '/api/admin/session/login') {
    return 'admin_login';
  }
  if (pathname === '/companion/actions') {
    return 'companion_actions';
  }
  if (pathname === '/events/comment' || pathname.startsWith('/events/comment/')) {
    return 'events_comment';
  }
  if (pathname === '/gateway/publish' || pathname.startsWith('/gateway/publish/')) {
    return 'gateway_publish';
  }
  return null;
}

function isNoStoreApiPath(pathname: string): boolean {
  return (
    pathname === '/api' ||
    pathname.startsWith('/api/') ||
    pathname === '/gateway' ||
    pathname.startsWith('/gateway/')
  );
}

function createAppRateLimitRegistry(): FastifyRateLimitRegistry {
  const enabled = parseEnvBoolean(process.env.RATE_LIMIT_ENABLED, true);
  const windowMs = parseEnvInt(process.env.RATE_LIMIT_WINDOW_MS, 60_000, 1_000, 3_600_000);
  const maxTrackedKeys = parseEnvInt(process.env.RATE_LIMIT_MAX_KEYS, 2_000, 10, 50_000);

  const limiters: Record<RateLimitBucketName, BoundedSlidingWindowRateLimiter> = {
    admin_login: new BoundedSlidingWindowRateLimiter({
      windowMs,
      maxRequests: parseEnvInt(process.env.RATE_LIMIT_ADMIN_LOGIN_MAX, 20, 1, 10_000),
      maxTrackedKeys,
    }),
    companion_actions: new BoundedSlidingWindowRateLimiter({
      windowMs,
      maxRequests: parseEnvInt(process.env.RATE_LIMIT_COMPANION_ACTIONS_MAX, 60, 1, 10_000),
      maxTrackedKeys,
    }),
    events_comment: new BoundedSlidingWindowRateLimiter({
      windowMs,
      maxRequests: parseEnvInt(process.env.RATE_LIMIT_EVENTS_COMMENT_MAX, 300, 1, 50_000),
      maxTrackedKeys,
    }),
    gateway_publish: new BoundedSlidingWindowRateLimiter({
      windowMs,
      maxRequests: parseEnvInt(process.env.RATE_LIMIT_GATEWAY_PUBLISH_MAX, 120, 1, 50_000),
      maxTrackedKeys,
    }),
  };

  return {
    enabled,
    limiters,
    resetAll: () => {
      for (const limiter of Object.values(limiters)) {
        limiter.reset();
      }
    },
  };
}

function toFastifyTrustProxy(
  config: boolean | number | string | string[],
): boolean | string | string[] | ((address: string, hop: number) => boolean) {
  if (typeof config === 'number') {
    const maxHops = config;
    return (_address: string, hop: number) => hop < maxHops;
  }
  return config;
}

export function createConfiguredFastifyApp(): FastifyInstance {
  const trustProxy = parseTrustProxyConfig(process.env.TRUST_PROXY);
  const bodyLimit = parseEnvInt(
    process.env.HTTP_BODY_LIMIT_BYTES,
    DEFAULT_BODY_LIMIT_BYTES,
    MIN_BODY_LIMIT_BYTES,
    MAX_BODY_LIMIT_BYTES,
  );

  const app = Fastify({
    trustProxy: toFastifyTrustProxy(trustProxy),
    bodyLimit,
    logger:
      process.env.NODE_ENV === 'test'
        ? false
        : {
            level: process.env.LOG_LEVEL || 'info',
            redact: [
              'req.headers.authorization',
              'req.headers["x-api-key"]',
              'req.headers["x-admin-session"]',
              'req.headers["x-comment-ingress-token"]',
            ],
          },
  });

  const rateLimitRegistry = createAppRateLimitRegistry();
  appRateLimiters.set(app, rateLimitRegistry);
  activeRateLimitRegistries.add(rateLimitRegistry);
  app.addHook('onClose', async () => {
    activeRateLimitRegistries.delete(rateLimitRegistry);
  });

  const requestTraceIds = new WeakMap<object, string>();
  app.addHook('onRequest', async (request, reply) => {
    const incomingTraceId = getHeaderValue(request.headers['x-trace-id']).trim();
    const traceId = ensureTraceId(incomingTraceId || undefined);
    requestTraceIds.set(request, traceId);
    reply.header('x-trace-id', traceId);

    if (rateLimitRegistry.enabled && !rateLimitDisabledForTesting) {
      const pathname = normalizeRoutePathname(request.url);
      const bucket = resolveRateLimitBucket(request.method, pathname);
      if (bucket) {
        const clientIp = request.ip || 'unknown';
        const decision = rateLimitRegistry.limiters[bucket].consume(clientIp);
        reply.header('X-RateLimit-Limit', String(decision.limit));
        reply.header('X-RateLimit-Remaining', String(decision.remaining));
        if (!decision.allowed) {
          reply.header('Retry-After', String(decision.retryAfterSeconds));
          return reply.code(429).send({ detail: 'rate_limited' });
        }
      }
    }
  });

  app.addHook('onSend', async (request, reply, payload) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('X-Frame-Options', 'DENY');
    reply.header('Referrer-Policy', 'no-referrer');
    if (!reply.getHeader('content-security-policy')) {
      reply.header('Content-Security-Policy', DEFAULT_CSP_HEADER);
    }
    if (isSecureRequest(request, { trustProxy: trustProxy !== false })) {
      reply.header('Strict-Transport-Security', HSTS_HEADER_VALUE);
    }
    const pathname = normalizeRoutePathname(request.url);
    if (isNoStoreApiPath(pathname) && !reply.getHeader('cache-control')) {
      reply.header('Cache-Control', 'no-store');
    }
    return payload;
  });

  app.setErrorHandler((error, request, reply) => {
    const errorClass = error instanceof Error ? error.constructor.name : typeof error;
    const traceId =
      requestTraceIds.get(request) ?? ensureTraceId(getHeaderValue(request.headers['x-trace-id']).trim() || undefined);
    const routePath = request.routeOptions?.url || request.url.split('?')[0];

    if (isDomainHttpError(error)) {
      if (error.statusCode >= 400 && error.statusCode < 500) {
        void recordObservabilityEvent({
          event_type: 'http_client_error',
          trace_id: traceId,
          status: 'failed',
          metadata: { status_code: error.statusCode, method: request.method, path: routePath, error_class: errorClass },
        }).catch(() => undefined);
      }
      return reply.code(error.statusCode).send({ detail: error.detail });
    }

    if (isPlatformNotConfiguredError(error)) {
      return reply.code(409).send({ detail: 'platform_not_configured' });
    }

    if (error instanceof DuplicateKeyError) {
      return reply.code(409).send({ detail: 'duplicate' });
    }

    if (isPrismaP2025(error)) {
      return reply.code(404).send({ detail: 'record_not_found' });
    }

    if (isPrismaP2003(error)) {
      return reply.code(400).send({ detail: 'foreign_key_constraint_failed' });
    }

    const statusCode = (error as { statusCode?: number }).statusCode;
    if (statusCode !== undefined && statusCode >= 400 && statusCode < 500) {
      if ((error as { validation?: unknown }).validation) {
        const message = error instanceof Error ? error.message : String(error);
        return reply.code(statusCode).send({ detail: message });
      }
      if (statusCode === 413) {
        return reply.code(413).send({ detail: 'payload_too_large' });
      }
      request.log.error({ err: error, trace_id: traceId }, 'client_error');
      void recordObservabilityEvent({
        event_type: 'http_client_error',
        trace_id: traceId,
        status: 'failed',
        metadata: { status_code: statusCode, method: request.method, path: routePath, error_class: errorClass },
      }).catch(() => undefined);
      return reply.code(statusCode).send({ detail: 'client_error' });
    }
    request.log.error({ err: error, trace_id: traceId }, 'unhandled_error');
    void recordObservabilityEvent({
      event_type: 'http_unhandled_error',
      trace_id: traceId,
      status: 'failed',
      metadata: { status_code: 500, method: request.method, path: routePath, error_class: errorClass },
    }).catch(() => undefined);
    return reply.code(500).send({ detail: 'internal_error' });
  });

  app.get('/health', async () => ({ ok: true }));

  return app;
}
