import type { FastifyInstance } from 'fastify';
import { listPlatformIngressRoutes } from '../platforms/registry.js';
import { checkCommentIngressAuth } from './auth-prehandler.js';
import { collectCommentEvent, type CollectorSource } from '../services/collector.js';
import type { CommentEvent, PlatformName, RuntimeSettings } from './contracts.js';

export function registerCommentIngressRoutes(
  app: FastifyInstance,
  deps: {
    settings: RuntimeSettings;
    ingestCommentEvent: (input: { event: CommentEvent; source: CollectorSource }) => Promise<unknown> | unknown;
  },
): void {
  const commentSources: Array<{ path: string; source: CollectorSource; platform?: PlatformName }> = [
    { path: '/events/comment', source: 'webhook' as const },
    { path: '/events/comment/poller', source: 'poller' as const },
    { path: '/events/comment/official', source: 'official' as const },
    ...listPlatformIngressRoutes(),
  ];

  for (const { path, source, platform } of commentSources) {
    app.post(path, async (request, reply) => {
      if (!checkCommentIngressAuth(request, reply, deps.settings)) return;

      const body = request.body as Record<string, unknown>;

      let event: CommentEvent;
      try {
        event = collectCommentEvent(body, source, platform);
      } catch (err) {
        const message = (err as Error).message;
        return reply.code(400).send({ detail: message });
      }

      const response = await deps.ingestCommentEvent({ event, source });
      return reply.send(response);
    });
  }
}
