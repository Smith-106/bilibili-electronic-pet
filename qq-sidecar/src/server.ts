import Fastify, {
  type FastifyBaseLogger,
  type FastifyInstance,
} from 'fastify';
import {
  assertSafeSidecarUrl,
  createSidecarServer,
  hasText,
  publishViaWebhookProxy,
  resolveUpstreamTimeoutSeconds,
  SAFE_SIDECAR_ERROR_REASONS,
  sanitizeSidecarReason,
  type BasePublishPayload,
  type SidecarPublishResult,
} from '@bili-pet/sidecar-kit';

export type PublishPayload = BasePublishPayload<'qq'>;

function normalizeMode(
  value: string | undefined,
): 'mock' | 'webhook_proxy' | 'onebot_http' {
  if (value === 'webhook_proxy') return 'webhook_proxy';
  if (value === 'onebot_http') return 'onebot_http';
  return 'mock';
}

function joinActionUrl(baseUrl: string, action: string): string {
  const normalizedBaseUrl = baseUrl.trim().replace(/\/+$/, '');
  return `${normalizedBaseUrl}/${action}`;
}

function buildOneBotMessage(
  payload: PublishPayload,
): Array<{ type: 'reply' | 'text'; data: Record<string, string> }> {
  const replyToMessageId =
    payload.routing_metadata?.reply_to_message_id ||
    payload.parent_external_id ||
    payload.comment_id;

  return [
    {
      type: 'reply',
      data: {
        id: replyToMessageId,
      },
    },
    {
      type: 'text',
      data: {
        text: payload.reply_text,
      },
    },
  ];
}

function resolveOneBotAction(
  payload: PublishPayload,
):
  | {
      action: 'send_group_msg';
      params: {
        group_id: string;
        message: Array<{
          type: 'reply' | 'text';
          data: Record<string, string>;
        }>;
      };
    }
  | {
      action: 'send_private_msg';
      params: {
        user_id: string;
        message: Array<{
          type: 'reply' | 'text';
          data: Record<string, string>;
        }>;
      };
    }
  | { error: 'invalid_payload' | 'unsupported_target' } {
  const chatType = payload.routing_metadata?.chat_type?.trim().toLowerCase();
  const groupId = hasText(payload.routing_metadata?.group_id)
    ? payload.routing_metadata.group_id
    : payload.container_id;
  const userId = payload.routing_metadata?.user_id;
  const message = buildOneBotMessage(payload);

  if (chatType === 'group') {
    if (!hasText(groupId)) {
      return { error: 'invalid_payload' };
    }
    return {
      action: 'send_group_msg',
      params: {
        group_id: groupId,
        message,
      },
    };
  }

  if (chatType === 'private') {
    if (!hasText(userId)) {
      return { error: 'unsupported_target' };
    }
    return {
      action: 'send_private_msg',
      params: {
        user_id: userId,
        message,
      },
    };
  }

  if (!chatType && hasText(groupId)) {
    return {
      action: 'send_group_msg',
      params: {
        group_id: groupId,
        message,
      },
    };
  }

  if (!chatType && hasText(userId)) {
    return {
      action: 'send_private_msg',
      params: {
        user_id: userId,
        message,
      },
    };
  }

  return { error: 'unsupported_target' };
}

async function publishViaOneBotHttp(
  payload: PublishPayload,
  env: NodeJS.ProcessEnv,
  log: FastifyBaseLogger,
): Promise<SidecarPublishResult> {
  const onebotUrl = env.QQ_ONEBOT_URL;
  if (!hasText(onebotUrl)) {
    return { published: false, reason: 'not_configured' };
  }

  const resolvedAction = resolveOneBotAction(payload);
  if ('error' in resolvedAction) {
    return { published: false, reason: resolvedAction.error };
  }

  const headers: Record<string, string> = {
    Accept: 'application/json',
    'Content-Type': 'application/json',
    'X-Trace-Id': payload.trace_id,
  };
  if (hasText(env.QQ_ONEBOT_TOKEN)) {
    headers.Authorization = `Bearer ${env.QQ_ONEBOT_TOKEN}`;
  }

  let actionUrl: URL;
  try {
    actionUrl = assertSafeSidecarUrl(
      joinActionUrl(onebotUrl, resolvedAction.action),
    );
  } catch (error) {
    log.error(
      {
        err: error,
        trace_id: payload.trace_id,
        comment_id: payload.comment_id,
      },
      'qq_onebot_unsafe_url',
    );
    return { published: false, reason: 'unsafe_upstream_url' };
  }

  try {
    const response = await fetch(actionUrl.toString(), {
      method: 'POST',
      headers,
      body: JSON.stringify(resolvedAction.params),
      redirect: 'error',
      signal: AbortSignal.timeout(
        resolveUpstreamTimeoutSeconds(env, 'QQ_ONEBOT_TIMEOUT_SECONDS') * 1000,
      ),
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
        reason: `onebot_http_${response.status}`,
      };
    }

    if (!parsed) {
      log.error(
        {
          status: response.status,
          trace_id: payload.trace_id,
          comment_id: payload.comment_id,
        },
        'qq_onebot_invalid_json_response',
      );
      return {
        published: false,
        reason: 'upstream_invalid_response',
      };
    }

    const status = typeof parsed.status === 'string' ? parsed.status : '';
    const retcode = typeof parsed.retcode === 'number' ? parsed.retcode : 0;
    if (status === 'failed' || (retcode !== 0 && retcode !== 1)) {
      return {
        published: false,
        reason: sanitizeSidecarReason(
          parsed.wording,
          `onebot_retcode_${retcode}`,
          SAFE_SIDECAR_ERROR_REASONS,
        ),
      };
    }

    return {
      published: true,
      reason: 'onebot_http_ok',
      published_at: new Date().toISOString(),
    };
  } catch (error) {
    // CWE-209: 不透传原始 error.message 进 HTTP body (同 publishViaWebhookProxy).
    log.error(
      {
        err: error,
        trace_id: payload.trace_id,
        comment_id: payload.comment_id,
      },
      'qq_onebot_publish_failed',
    );
    return {
      published: false,
      reason: 'onebot_http_error',
    };
  }
}

export function createServer(
  env: NodeJS.ProcessEnv = process.env,
): FastifyInstance {
  const mode = normalizeMode(env.QQ_DRIVER_MODE);

  return createSidecarServer({
    fastifyFactory: Fastify,
    serviceName: 'qq-sidecar',
    platform: 'qq',
    mode,
    env,
    tokenEnvKey: 'QQ_SIDECAR_TOKEN',
    upstreamUrlEnvKey: 'QQ_UPSTREAM_URL',
    upstreamTokenEnvKey: 'QQ_UPSTREAM_TOKEN',
    upstreamTimeoutEnvKey: 'QQ_UPSTREAM_TIMEOUT_SECONDS',
    extraHealthFields: {
      onebot_configured: hasText(env.QQ_ONEBOT_URL),
    },
    publishHandler: async (payload, currentMode, log) =>
      currentMode === 'webhook_proxy'
        ? publishViaWebhookProxy(
            payload,
            {
              upstreamUrl: env.QQ_UPSTREAM_URL,
              upstreamToken: env.QQ_UPSTREAM_TOKEN,
              timeoutSeconds: resolveUpstreamTimeoutSeconds(
                env,
                'QQ_UPSTREAM_TIMEOUT_SECONDS',
              ),
              failureLogEvent: 'qq_upstream_publish_failed',
            },
            log,
          )
        : publishViaOneBotHttp(payload, env, log),
  });
}
