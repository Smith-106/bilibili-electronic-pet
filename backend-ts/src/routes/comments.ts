import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

import { authorizeAdminRequestWithCookieFallback } from '../server/admin-auth.js';
import type { ReplyJob, RuntimeSettings } from '../server/contracts.js';
import { buildCommentRouteContext } from '../server/comment-job-queries.js';
import { getDefaultCommentRouteServiceDeps, type CommentRouteServiceDeps } from '../server/route-defaults.js';

export type CommentRoutesDependencies = {
  settings: RuntimeSettings;
  checkApiKey: (request: FastifyRequest, reply: FastifyReply, settings: RuntimeSettings) => boolean;
  parseAdminLimit: (value: unknown, defaultValue: number, min: number, max: number) => number;
  parseAdminOffset: (value: unknown, defaultValue: number, min: number, max: number) => number;
  getComment: (input: {
    commentId: string;
  }) =>
    | Promise<{ ok: boolean; comment: Record<string, unknown>; jobs: ReplyJob[] }>
    | { ok: boolean; comment: Record<string, unknown>; jobs: ReplyJob[] };
} & Partial<CommentRouteServiceDeps>;

export function registerCommentRoutes(app: FastifyInstance, deps: CommentRoutesDependencies): void {
  const resolveListComments = () => deps.listComments ?? getDefaultCommentRouteServiceDeps().listComments;

  app.get('/comments', async (request, reply) => {
    if (!(await authorizeAdminRequestWithCookieFallback(request, reply, deps.settings, deps.checkApiKey))) return;

    const query = request.query as Record<string, unknown>;
    const limit = deps.parseAdminLimit(query.limit, 50, 1, 500);
    const offset = deps.parseAdminOffset(query.offset, 0, 0, 100000);
    const { total, items } = await resolveListComments()({ offset, limit });
    return reply.send({
      ok: true,
      total,
      items: items.map((item) => ({
        ...item,
        route_context: buildCommentRouteContext({
          platform: item.platform,
          videoId: item.video_id,
          userId: item.user_id,
          parentId: item.parent_id,
        }),
      })),
    });
  });

  const handleGetCommentRoute = async (request: FastifyRequest, reply: FastifyReply) => {
    if (!(await authorizeAdminRequestWithCookieFallback(request, reply, deps.settings, deps.checkApiKey))) return;

    const params = request.params as Record<string, unknown>;
    const commentId = String(params.comment_id).trim();

    if (!commentId) {
      return reply.code(404).send({ detail: 'comment_not_found' });
    }

    const response = await deps.getComment({ commentId });
    return reply.send(response);
  };

  app.get('/comments/:comment_id', handleGetCommentRoute);
  app.get('/api/comments/:comment_id', handleGetCommentRoute);
}
