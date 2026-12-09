import { timingSafeEqual } from "node:crypto";
import Fastify, { type FastifyBaseLogger, type FastifyInstance } from "fastify";

export interface PublishPayload {
  platform: "douyin";
  target_kind?: "comment-reply" | "message";
  comment_id: string;
  canonical_id?: string;
  container_id?: string;
  parent_external_id?: string;
  routing_metadata?: Record<string, string>;
  reply_text: string;
  force_publish: boolean;
  trace_id: string;
}

function hasText(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function isAuthorizedBearer(
  authHeader: string | undefined,
  expectedToken: string,
): boolean {
  if (typeof authHeader !== "string" || !authHeader.startsWith("Bearer ")) {
    return false;
  }
  const actualBuf = Buffer.from(authHeader.slice("Bearer ".length), "utf8");
  const expectedBuf = Buffer.from(expectedToken, "utf8");
  return (
    actualBuf.length === expectedBuf.length &&
    timingSafeEqual(actualBuf, expectedBuf)
  );
}

// fetch timeout 防御 (对齐 backend sibling publisher.ts:538-539 / sidecar-webhook.ts):
// isFinite + 上界守护, 非 numeric env 回退 15s 默认, 防 AbortSignal.timeout(NaN) RangeError.
function resolveUpstreamTimeoutSeconds(
  env: NodeJS.ProcessEnv,
  envKey: string,
): number {
  const raw = Number.parseInt(env[envKey] || "15", 10);
  return Number.isFinite(raw) && raw > 0 && raw <= 300 ? raw : 15;
}

function normalizeMode(value: string | undefined): "mock" | "webhook_proxy" {
  return value === "webhook_proxy" ? "webhook_proxy" : "mock";
}

function isPublishPayload(value: unknown): value is PublishPayload {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Record<string, unknown>;
  return (
    candidate.platform === "douyin" &&
    hasText(candidate.comment_id) &&
    hasText(candidate.reply_text) &&
    typeof candidate.force_publish === "boolean" &&
    hasText(candidate.trace_id)
  );
}

async function publishViaWebhookProxy(
  payload: PublishPayload,
  env: NodeJS.ProcessEnv,
  log: FastifyBaseLogger,
) {
  const upstreamUrl = env.DOUYIN_UPSTREAM_URL;
  if (!hasText(upstreamUrl)) {
    return { published: false, reason: "not_configured" };
  }

  const headers: Record<string, string> = {
    Accept: "application/json",
    "Content-Type": "application/json",
    "X-Trace-Id": payload.trace_id,
  };
  if (hasText(env.DOUYIN_UPSTREAM_TOKEN)) {
    headers.Authorization = `Bearer ${env.DOUYIN_UPSTREAM_TOKEN}`;
  }

  try {
    const response = await fetch(upstreamUrl, {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(
        resolveUpstreamTimeoutSeconds(env, "DOUYIN_UPSTREAM_TIMEOUT_SECONDS") *
          1000,
      ),
    });
    const parsed = (await response.json().catch(() => ({}))) as Record<
      string,
      unknown
    >;
    if (!response.ok) {
      return {
        published: false,
        reason:
          typeof parsed.reason === "string" && parsed.reason
            ? parsed.reason
            : `upstream_${response.status}`,
      };
    }
    return {
      published: parsed.published !== false,
      reason:
        typeof parsed.reason === "string" && parsed.reason
          ? parsed.reason
          : "sidecar_publish_ok",
      published_at:
        typeof parsed.published_at === "string" && parsed.published_at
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
      "douyin_upstream_publish_failed",
    );
    return {
      published: false,
      reason: "upstream_error",
    };
  }
}

export function createServer(
  env: NodeJS.ProcessEnv = process.env,
): FastifyInstance {
  const app = Fastify({
    logger: {
      redact: ["req.headers.authorization"],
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
        fastifyError.code === "FST_ERR_CTP_INVALID_JSON_BODY" ||
        fastifyError.code === "FST_ERR_CTP_EMPTY_JSON_BODY";
      const message = isSafeClientError
        ? error instanceof Error
          ? error.message
          : String(error)
        : "bad_request";
      return reply.code(statusCode).send({ detail: message });
    }
    request.log.error({ err: error }, "unhandled_error");
    return reply.code(500).send({ detail: "internal_error" });
  });

  const mode = normalizeMode(env.DOUYIN_DRIVER_MODE);
  const expectedToken = env.DOUYIN_SIDECAR_TOKEN;
  const isProduction = env.NODE_ENV === "production";

  app.get("/health", async () => ({
    ok: true,
    service: "douyin-sidecar",
    mode,
    upstream_configured: hasText(env.DOUYIN_UPSTREAM_URL),
  }));

  app.post("/publish", async (request, reply) => {
    const headerTraceId = request.headers["x-trace-id"];
    if (typeof headerTraceId === "string" && headerTraceId.trim()) {
      reply.header("x-trace-id", headerTraceId.trim());
    }

    if (hasText(expectedToken)) {
      if (!isAuthorizedBearer(request.headers.authorization, expectedToken)) {
        return reply.code(401).send({ published: false, reason: "auth" });
      }
    } else if (isProduction) {
      request.log.error("douyin_sidecar_token_missing_in_production");
      return reply
        .code(503)
        .send({ published: false, reason: "sidecar_auth_unconfigured" });
    }

    if (!isPublishPayload(request.body)) {
      return reply
        .code(400)
        .send({ published: false, reason: "invalid_payload" });
    }

    reply.header("x-trace-id", request.body.trace_id);

    if (mode === "mock") {
      return reply.send({
        published: true,
        reason: "sidecar_publish_ok",
        published_at: new Date().toISOString(),
      });
    }

    const result = await publishViaWebhookProxy(
      request.body,
      env,
      request.log,
    );
    const statusCode = result.published
      ? 200
      : result.reason === "auth"
        ? 401
        : 502;
    return reply.code(statusCode).send(result);
  });

  return app;
}
