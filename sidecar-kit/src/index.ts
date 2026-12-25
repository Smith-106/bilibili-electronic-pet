import { timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import type Fastify from 'fastify';
import type { FastifyBaseLogger, FastifyInstance } from 'fastify';

const BLOCKED_METADATA_HOSTS = new Set([
  '169.254.169.254',
  '169.254.170.2',
  '100.100.100.200',
  'metadata.google.internal',
  'metadata.goog',
  'metadata.azure.internal',
  'instance-data',
  'fd00:ec2::254',
]);

export const SAFE_SIDECAR_ERROR_REASONS: ReadonlySet<string> = new Set([
  'auth',
  'sidecar_auth_unconfigured',
  'not_configured',
  'invalid_payload',
  'unsupported_target',
  'upstream_error',
  'onebot_http_error',
  'rate_limited',
  'upstream_busy',
  'upstream_rejected',
  'upstream_invalid_response',
  'unsafe_upstream_url',
  'mock_mode_forbidden_in_production',
  'missing_group_id',
  'missing_user_id',
]);

export const SAFE_SIDECAR_OK_REASONS: ReadonlySet<string> = new Set([
  ...SAFE_SIDECAR_ERROR_REASONS,
  'sidecar_publish_ok',
  'sidecar_webhook_ok',
  'upstream_publish_ok',
  'onebot_http_ok',
  'qq_sidecar_publish_ok',
  'douyin_sidecar_publish_ok',
  'published',
  'accepted',
  'queued',
  'manual_review',
  'duplicate_reply',
  'dry_run',
  'skipped',
  'blocked_by_policy',
  'sidecar_rejected',
]);

export function sanitizeSidecarReason(
  raw: unknown,
  fallback: string,
  allowlist: ReadonlySet<string> = SAFE_SIDECAR_OK_REASONS,
): string {
  if (typeof raw !== 'string') {
    return fallback;
  }
  const trimmed = raw.trim();
  if (!trimmed || !allowlist.has(trimmed)) {
    return fallback;
  }
  return trimmed;
}

function isBlockedIpv4(ip: string): boolean {
  const parts = ip.split('.').map((segment) => Number.parseInt(segment, 10));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b, c, d] = parts;
  // Block unspecified (0.0.0.0/8), link-local / AWS+GCP+Azure IMDS (169.254.0.0/16),
  // and Alibaba Cloud metadata (100.100.100.200).
  if (a === 0) return true;
  if (a === 169 && b === 254) return true;
  if (a === 100 && b === 100 && c === 100 && d === 200) return true;
  return false;
}

function isBlockedIpv6(rawHost: string): boolean {
  const normalized = rawHost.toLowerCase().replace(/^\[|\]$/g, '');
  if (normalized === '::' || normalized === 'fd00:ec2::254') {
    return true;
  }
  if (/^fe[89ab][0-9a-f]:/.test(normalized)) {
    return true;
  }
  const v4MappedDotted = normalized.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (v4MappedDotted && isBlockedIpv4(v4MappedDotted[1])) {
    return true;
  }
  const v4MappedHex = normalized.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (v4MappedHex) {
    const hi = Number.parseInt(v4MappedHex[1], 16);
    const lo = Number.parseInt(v4MappedHex[2], 16);
    const dotted = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
    return isBlockedIpv4(dotted);
  }
  return false;
}

/**
 * Zero-dependency SSRF guard for sidecar outbound upstream calls:
 * permits http/https (including internal Docker/loopback hosts) while unconditionally
 * blocking non-HTTP schemes, link-local ranges, and cloud metadata endpoints.
 */
export function assertSafeSidecarUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error('invalid_upstream_url');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('unsafe_upstream_protocol');
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (!host || BLOCKED_METADATA_HOSTS.has(host)) {
    throw new Error('blocked_metadata_host');
  }
  const ipVersion = isIP(host);
  if (ipVersion === 4 && isBlockedIpv4(host)) {
    throw new Error('blocked_ipv4_target');
  }
  if (ipVersion === 6 && isBlockedIpv6(host)) {
    throw new Error('blocked_ipv6_target');
  }
  return parsed;
}

export interface BasePublishPayload<TPlatform extends string = string> {
  platform: TPlatform;
  target_kind?: 'comment-reply' | 'message';
  comment_id: string;
  canonical_id?: string;
  container_id?: string;
  parent_external_id?: string;
  routing_metadata?: Record<string, string>;
  reply_text: string;
  force_publish: boolean;
  trace_id: string;
}

export interface SidecarPublishResult {
  published: boolean;
  reason: string;
  published_at?: string;
}

export interface WebhookProxyOptions {
  upstreamUrl: string | undefined;
  upstreamToken?: string | undefined;
  timeoutSeconds: number;
  failureLogEvent: string;
}

export interface CreateSidecarServerOptions<
  TPlatform extends string,
  TMode extends string,
> {
  fastifyFactory: typeof Fastify;
  serviceName: string;
  platform: TPlatform;
  mode: TMode;
  env: NodeJS.ProcessEnv;
  tokenEnvKey: string;
  upstreamUrlEnvKey: string;
  upstreamTokenEnvKey: string;
  upstreamTimeoutEnvKey: string;
  extraHealthFields?: Record<string, unknown>;
  publishHandler?: (
    payload: BasePublishPayload<TPlatform>,
    mode: TMode,
    log: FastifyBaseLogger,
  ) => Promise<SidecarPublishResult>;
}

export interface StartSidecarServiceOptions {
  servicePrefix: string;
  createServer: () => FastifyInstance;
  env?: NodeJS.ProcessEnv;
  onSignal?: (signal: 'SIGTERM' | 'SIGINT', handler: () => void) => void;
  exit?: (code: number) => void;
}

export function hasText(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

export function isAuthorizedBearer(
  authHeader: string | undefined,
  expectedToken: string,
): boolean {
  if (typeof authHeader !== 'string' || !authHeader.startsWith('Bearer ')) {
    return false;
  }
  const actualBuf = Buffer.from(authHeader.slice('Bearer '.length), 'utf8');
  const expectedBuf = Buffer.from(expectedToken, 'utf8');
  return (
    actualBuf.length === expectedBuf.length &&
    timingSafeEqual(actualBuf, expectedBuf)
  );
}

// fetch timeout 防御 (对齐 backend publisher / sidecar-webhook):
// isFinite + 上界守护, 非 numeric env 回退默认 15s, 防 AbortSignal.timeout(NaN) RangeError.
export function resolveUpstreamTimeoutSeconds(
  env: NodeJS.ProcessEnv,
  envKey: string,
  defaultSeconds = 15,
  maxSeconds = 300,
): number {
  const raw = Number.parseInt(env[envKey] || String(defaultSeconds), 10);
  return Number.isFinite(raw) && raw > 0 && raw <= maxSeconds
    ? raw
    : defaultSeconds;
}

export function resolveListenPort(env: NodeJS.ProcessEnv, defaultPort = 8080): number {
  const portRaw = Number.parseInt(env.PORT ?? String(defaultPort), 10);
  return Number.isFinite(portRaw) && portRaw >= 1 && portRaw <= 65535
    ? portRaw
    : defaultPort;
}

export function isBasePublishPayload<TPlatform extends string>(
  value: unknown,
  platform: TPlatform,
): value is BasePublishPayload<TPlatform> {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Record<string, unknown>;
  return (
    candidate.platform === platform &&
    hasText(candidate.comment_id) &&
    hasText(candidate.reply_text) &&
    typeof candidate.force_publish === 'boolean' &&
    hasText(candidate.trace_id)
  );
}

export async function publishViaWebhookProxy<TPlatform extends string>(
  payload: BasePublishPayload<TPlatform>,
  options: WebhookProxyOptions,
  log: FastifyBaseLogger,
): Promise<SidecarPublishResult> {
  if (!hasText(options.upstreamUrl)) {
    return { published: false, reason: 'not_configured' };
  }

  let targetUrl: URL;
  try {
    targetUrl = assertSafeSidecarUrl(options.upstreamUrl);
  } catch (error) {
    log.error(
      {
        err: error,
        trace_id: payload.trace_id,
        comment_id: payload.comment_id,
      },
      options.failureLogEvent,
    );
    return { published: false, reason: 'unsafe_upstream_url' };
  }

  const headers: Record<string, string> = {
    Accept: 'application/json',
    'Content-Type': 'application/json',
    'X-Trace-Id': payload.trace_id,
  };
  if (hasText(options.upstreamToken)) {
    headers.Authorization = `Bearer ${options.upstreamToken}`;
  }

  try {
    const response = await fetch(targetUrl.toString(), {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      redirect: 'error',
      signal: AbortSignal.timeout(options.timeoutSeconds * 1000),
    });

    let parsed: Record<string, unknown> | null = null;
    try {
      const raw: unknown = await response.json();
      if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
        parsed = raw as Record<string, unknown>;
      }
    } catch {
      parsed = null;
    }

    if (!response.ok) {
      return {
        published: false,
        reason: sanitizeSidecarReason(
          parsed?.reason,
          `upstream_${response.status}`,
          SAFE_SIDECAR_ERROR_REASONS,
        ),
      };
    }

    // Fail-closed on non-JSON / non-object HTTP 200 responses (e.g. HTML proxy error pages).
    if (!parsed) {
      log.error(
        {
          status: response.status,
          trace_id: payload.trace_id,
          comment_id: payload.comment_id,
        },
        options.failureLogEvent,
      );
      return {
        published: false,
        reason: 'upstream_invalid_response',
      };
    }

    const published = parsed.published !== false;
    const fallbackReason = published ? 'sidecar_publish_ok' : 'upstream_rejected';
    return {
      published,
      reason: sanitizeSidecarReason(
        parsed.reason,
        fallbackReason,
        SAFE_SIDECAR_OK_REASONS,
      ),
      published_at:
        typeof parsed.published_at === 'string' && parsed.published_at
          ? parsed.published_at
          : new Date().toISOString(),
    };
  } catch (error) {
    // CWE-209: 不透传原始 error.message 进 HTTP body (reason 经 route reply.code(502).send
    // 序列化, 显式 send 绕过 setErrorHandler). 收敛为固定 enum, error 仅服务端 logger 可见.
    log.error(
      {
        err: error,
        trace_id: payload.trace_id,
        comment_id: payload.comment_id,
      },
      options.failureLogEvent,
    );
    return {
      published: false,
      reason: 'upstream_error',
    };
  }
}

export function createSidecarServer<
  TPlatform extends string,
  TMode extends string,
>(options: CreateSidecarServerOptions<TPlatform, TMode>): FastifyInstance {
  const {
    fastifyFactory,
    serviceName,
    platform,
    mode,
    env,
    tokenEnvKey,
    upstreamUrlEnvKey,
    upstreamTokenEnvKey,
    upstreamTimeoutEnvKey,
    extraHealthFields,
    publishHandler,
  } = options;

  const app = fastifyFactory({
    logger: {
      redact: ['req.headers.authorization'],
    },
  });

  // CWE-209 纵深防御: 未显式 reply.code().send() 的 throw (运行时异常/JSON 序列化错) 兜底为
  // 500 {detail:'internal_error'}, 不透传原始 error.message 给客户端. 显式 send 路径不受影响.
  app.setErrorHandler((error, request, reply) => {
    const fastifyError = error as {
      statusCode?: number;
      validation?: unknown;
      code?: string;
    };
    const statusCode = fastifyError.statusCode;
    if (statusCode !== undefined && statusCode >= 400 && statusCode < 500) {
      const isSafeClientError =
        Boolean(fastifyError.validation) ||
        fastifyError.code === 'FST_ERR_CTP_INVALID_JSON_BODY' ||
        fastifyError.code === 'FST_ERR_CTP_EMPTY_JSON_BODY';
      const message = isSafeClientError
        ? error instanceof Error
          ? error.message
          : String(error)
        : 'bad_request';
      return reply.code(statusCode).send({ detail: message });
    }
    request.log.error({ err: error }, 'unhandled_error');
    return reply.code(500).send({ detail: 'internal_error' });
  });

  const expectedToken = env[tokenEnvKey];
  const isProduction = env.NODE_ENV?.trim().toLowerCase() === 'production';

  const buildHealthPayload = () => ({
    ok: true,
    service: serviceName,
    mode,
    upstream_configured: hasText(env[upstreamUrlEnvKey]),
    ...extraHealthFields,
  });

  app.get('/health', async () => buildHealthPayload());
  app.get('/healthz', async () => buildHealthPayload());

  app.post('/publish', async (request, reply) => {
    const headerTraceId = request.headers['x-trace-id'];
    if (typeof headerTraceId === 'string' && headerTraceId.trim()) {
      reply.header('x-trace-id', headerTraceId.trim());
    }

    if (hasText(expectedToken)) {
      if (!isAuthorizedBearer(request.headers.authorization, expectedToken)) {
        return reply.code(401).send({ published: false, reason: 'auth' });
      }
    } else if (isProduction) {
      request.log.error(`${platform}_sidecar_token_missing_in_production`);
      return reply
        .code(503)
        .send({ published: false, reason: 'sidecar_auth_unconfigured' });
    }

    if (!isBasePublishPayload(request.body, platform)) {
      return reply
        .code(400)
        .send({ published: false, reason: 'invalid_payload' });
    }

    reply.header('x-trace-id', request.body.trace_id);

    if (mode === 'mock') {
      if (isProduction) {
        request.log.error(`${platform}_sidecar_mock_mode_forbidden_in_production`);
        return reply
          .code(503)
          .send({ published: false, reason: 'mock_mode_forbidden_in_production' });
      }
      return reply.send({
        published: true,
        reason: 'sidecar_publish_ok',
        published_at: new Date().toISOString(),
      });
    }

    const result = publishHandler
      ? await publishHandler(request.body, mode, request.log)
      : await publishViaWebhookProxy(
          request.body,
          {
            upstreamUrl: env[upstreamUrlEnvKey],
            upstreamToken: env[upstreamTokenEnvKey],
            timeoutSeconds: resolveUpstreamTimeoutSeconds(
              env,
              upstreamTimeoutEnvKey,
            ),
            failureLogEvent: `${platform}_upstream_publish_failed`,
          },
          request.log,
        );

    const statusCode = result.published
      ? 200
      : result.reason === 'auth'
        ? 401
        : result.reason === 'invalid_payload'
          ? 400
          : 502;
    return reply.code(statusCode).send(result);
  });

  return app;
}

export async function startSidecarService(
  options: StartSidecarServiceOptions,
): Promise<FastifyInstance> {
  const env = options.env ?? process.env;
  const app = options.createServer();
  const port = resolveListenPort(env);
  const host = env.HOST ?? '0.0.0.0';
  const registerSignal =
    options.onSignal ??
    ((signal, handler) => {
      process.on(signal, handler);
    });
  const exit = options.exit ?? ((code: number) => process.exit(code));

  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    app.log.info({ signal }, `${options.servicePrefix}_shutting_down`);
    try {
      await app.close();
    } catch (error) {
      app.log.error({ err: error }, `${options.servicePrefix}_close_failed`);
    }
    exit(0);
  };

  registerSignal('SIGTERM', () => void shutdown('SIGTERM'));
  registerSignal('SIGINT', () => void shutdown('SIGINT'));

  await app.listen({ port, host });
  return app;
}
