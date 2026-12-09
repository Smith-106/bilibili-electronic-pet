import Fastify, { type FastifyInstance } from 'fastify';
import { getHeaderValue } from './auth-prehandler.js';
import { ensureTraceId, recordObservabilityEvent } from '../services/observability.js';

export function createConfiguredFastifyApp(): FastifyInstance {
  const app = Fastify({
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

  const requestTraceIds = new WeakMap<object, string>();
  app.addHook('onRequest', async (request, reply) => {
    const incomingTraceId = getHeaderValue(request.headers['x-trace-id']).trim();
    const traceId = ensureTraceId(incomingTraceId || undefined);
    requestTraceIds.set(request, traceId);
    reply.header('x-trace-id', traceId);
  });

  app.addHook('onSend', async (_request, reply, payload) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('X-Frame-Options', 'DENY');
    reply.header('Referrer-Policy', 'no-referrer');
    return payload;
  });

  app.setErrorHandler((error, request, reply) => {
    const statusCode = (error as { statusCode?: number }).statusCode;
    const errorClass = error instanceof Error ? error.constructor.name : typeof error;
    const traceId =
      requestTraceIds.get(request) ?? ensureTraceId(getHeaderValue(request.headers['x-trace-id']).trim() || undefined);
    const routePath = request.routeOptions?.url || request.url.split('?')[0];
    if (statusCode !== undefined && statusCode >= 400 && statusCode < 500) {
      if ((error as { validation?: unknown }).validation) {
        const message = error instanceof Error ? error.message : String(error);
        return reply.code(statusCode).send({ detail: message });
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
