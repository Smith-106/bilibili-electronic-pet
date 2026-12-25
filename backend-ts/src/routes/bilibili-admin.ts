import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

import { DuplicateKeyError } from '../lib/duplicate-key-error.js';
import { parseEnvInt } from '../lib/env-parse.js';
import { asBodyRecord } from '../lib/http-body.js';
import { authorizeAdminRequestWithCookieFallback } from '../server/admin-auth.js';
import type { RuntimeSettings } from '../server/contracts.js';
import { maskBilibiliBuvid3 } from '../server/normalizers.js';
import {
  getDefaultBilibiliAdminRouteServiceDeps,
  getDefaultReadinessRouteServiceDeps,
  type BilibiliAdminRouteServiceDeps,
} from '../server/route-defaults.js';

type BilibiliStatusResponse = {
  ok: boolean;
  config: Record<string, unknown>;
  credential: Record<string, unknown> | null;
  videos: Record<string, unknown>;
  diagnostics: Record<string, unknown>;
};

type BilibiliVideoResponse = {
  ok: boolean;
  total: number;
  items: Array<Record<string, unknown>>;
};

type BilibiliVideoCreateResponse = {
  ok: boolean;
  item: Record<string, unknown>;
};

export type BilibiliAdminRouteDependencies = {
  settings: RuntimeSettings;
  checkApiKey: (request: FastifyRequest, reply: FastifyReply, settings: RuntimeSettings) => boolean;
  parseAdminBoolean: (value: unknown) => boolean | undefined;
  parseAdminLimit: (value: unknown, defaultValue: number, min: number, max: number) => number;
  parseAdminOffset: (value: unknown, defaultValue: number, min: number, max: number) => number;
  getBilibiliStatus: () => Promise<BilibiliStatusResponse> | BilibiliStatusResponse;
  listBilibiliVideos: (input: {
    pollEnabled?: boolean;
    limit: number;
    offset: number;
  }) => Promise<BilibiliVideoResponse> | BilibiliVideoResponse;
  addBilibiliVideo: (input: {
    bvid: string;
    pollEnabled?: boolean;
  }) => Promise<BilibiliVideoCreateResponse> | BilibiliVideoCreateResponse;
  normalizeBilibiliStatusPayload: (payload: Record<string, unknown>) => Record<string, unknown>;
  normalizeBilibiliVideoRecord: (
    row: Record<string, unknown>,
    options?: { commentCount?: number },
  ) => Record<string, unknown>;
  isCompliancePassive?: () => boolean;
  decrypt?: (ciphertext: string) => string;
} & Partial<BilibiliAdminRouteServiceDeps>;

export function registerBilibiliAdminRoutes(app: FastifyInstance, deps: BilibiliAdminRouteDependencies): void {
  const resolveServices = () => ({
    ...getDefaultBilibiliAdminRouteServiceDeps(),
    isCompliancePassive: deps.isCompliancePassive ?? getDefaultReadinessRouteServiceDeps().isCompliancePassive,
    ...(deps.activateBilibiliCredential ? { activateBilibiliCredential: deps.activateBilibiliCredential } : {}),
    ...(deps.countBilibiliCredentials ? { countBilibiliCredentials: deps.countBilibiliCredentials } : {}),
    ...(deps.countCommentsByVideoId ? { countCommentsByVideoId: deps.countCommentsByVideoId } : {}),
    ...(deps.createBilibiliCredential ? { createBilibiliCredential: deps.createBilibiliCredential } : {}),
    ...(deps.deleteBilibiliCredential ? { deleteBilibiliCredential: deps.deleteBilibiliCredential } : {}),
    ...(deps.deleteBilibiliVideo ? { deleteBilibiliVideo: deps.deleteBilibiliVideo } : {}),
    ...(deps.getBilibiliCredentialById ? { getBilibiliCredentialById: deps.getBilibiliCredentialById } : {}),
    ...(deps.getBilibiliVideoById ? { getBilibiliVideoById: deps.getBilibiliVideoById } : {}),
    ...(deps.listBilibiliCredentials ? { listBilibiliCredentials: deps.listBilibiliCredentials } : {}),
    ...(deps.updateBilibiliVideoPollEnabled
      ? { updateBilibiliVideoPollEnabled: deps.updateBilibiliVideoPollEnabled }
      : {}),
    ...(deps.pollAllVideos ? { pollAllVideos: deps.pollAllVideos } : {}),
    ...(deps.pollVideoById ? { pollVideoById: deps.pollVideoById } : {}),
    ...(deps.encrypt ? { encrypt: deps.encrypt } : {}),
  });
  app.get('/api/admin/bilibili/status', async (request, reply) => {
    if (!(await authorizeAdminRequestWithCookieFallback(request, reply, deps.settings, deps.checkApiKey))) return;
    const response = await deps.getBilibiliStatus();
    return reply.send(deps.normalizeBilibiliStatusPayload(response as unknown as Record<string, unknown>));
  });

  app.get('/api/admin/bilibili/videos', async (request, reply) => {
    if (!(await authorizeAdminRequestWithCookieFallback(request, reply, deps.settings, deps.checkApiKey))) return;

    const query = request.query as Record<string, unknown>;
    const pollEnabledRaw = query.poll_enabled;
    const pollEnabled =
      pollEnabledRaw === 'true' || pollEnabledRaw === '1'
        ? true
        : pollEnabledRaw === 'false' || pollEnabledRaw === '0'
          ? false
          : undefined;

    const response = await deps.listBilibiliVideos({
      pollEnabled,
      limit: deps.parseAdminLimit(query.limit, 50, 1, 200),
      offset: deps.parseAdminOffset(query.offset, 0, 0, 100000),
    });
    return reply.send(response);
  });

  app.post('/api/admin/bilibili/videos', async (request, reply) => {
    if (!(await authorizeAdminRequestWithCookieFallback(request, reply, deps.settings, deps.checkApiKey))) return;

    const body = asBodyRecord(request.body);
    const bvid = String(body.bvid ?? '')
      .trim()
      .slice(0, 20);
    const pollEnabled = body.poll_enabled !== undefined ? deps.parseAdminBoolean(body.poll_enabled) : undefined;

    if (!bvid) {
      return reply.code(400).send({ detail: 'bvid_required' });
    }
    if (body.poll_enabled !== undefined && pollEnabled === undefined) {
      return reply.code(400).send({ detail: 'invalid_poll_enabled' });
    }
    if (!/^BV[a-zA-Z0-9]{10}$/.test(bvid)) {
      return reply.code(400).send({ detail: 'invalid_bvid_format' });
    }

    try {
      const response = await deps.addBilibiliVideo({ bvid, pollEnabled: pollEnabled ?? true });
      return reply.send(response);
    } catch (error) {
      // ISS-002: @unique bilibiliVideo.bvid P2002 surfaced as DuplicateKeyError → 409 conflict.
      if (error instanceof DuplicateKeyError) {
        return reply.code(409).send({ detail: 'duplicate' });
      }
      throw error;
    }
  });

  app.post('/api/admin/bilibili/videos/:videoId/toggle-poll', async (request, reply) => {
    if (!(await authorizeAdminRequestWithCookieFallback(request, reply, deps.settings, deps.checkApiKey))) return;
    const videoId = Number((request.params as Record<string, string>).videoId);
    if (!Number.isFinite(videoId)) return reply.code(400).send({ detail: 'invalid_video_id' });

    const svc = resolveServices();
    const video = await svc.getBilibiliVideoById(videoId);
    if (!video) return reply.code(404).send({ detail: 'video_not_found' });

    const body = asBodyRecord(request.body);
    const requestedPollEnabled =
      body.poll_enabled !== undefined ? deps.parseAdminBoolean(body.poll_enabled) : undefined;
    if (body.poll_enabled !== undefined && requestedPollEnabled === undefined) {
      return reply.code(400).send({ detail: 'invalid_poll_enabled' });
    }
    const pollEnabled = requestedPollEnabled ?? !video.poll_enabled;
    await svc.updateBilibiliVideoPollEnabled(videoId, pollEnabled);

    return reply.send({ ok: true, item: { id: videoId, bvid: video.bvid, poll_enabled: pollEnabled } });
  });

  app.delete('/api/admin/bilibili/videos/:videoId', async (request, reply) => {
    if (!(await authorizeAdminRequestWithCookieFallback(request, reply, deps.settings, deps.checkApiKey))) return;
    const videoId = Number((request.params as Record<string, string>).videoId);
    if (!Number.isFinite(videoId)) return reply.code(400).send({ detail: 'invalid_video_id' });

    const svc = resolveServices();
    const video = await svc.getBilibiliVideoById(videoId);
    if (!video) return reply.code(404).send({ detail: 'video_not_found' });

    await svc.deleteBilibiliVideo(videoId);
    return reply.send({ ok: true, deleted_id: videoId });
  });

  app.post('/api/admin/bilibili/videos/:videoId/sync', async (request, reply) => {
    if (!(await authorizeAdminRequestWithCookieFallback(request, reply, deps.settings, deps.checkApiKey))) return;
    const svc = resolveServices();
    if (svc.isCompliancePassive()) {
      return reply.code(409).send({ detail: 'compliance_mode_passive' });
    }

    const videoId = Number((request.params as Record<string, string>).videoId);
    if (!Number.isFinite(videoId)) return reply.code(400).send({ detail: 'invalid_video_id' });

    const video = await svc.getBilibiliVideoById(videoId);
    if (!video) return reply.code(404).send({ detail: 'video_not_found' });

    const result = await svc.pollVideoById(videoId);
    if (result.status === 'disabled') {
      return reply.code(409).send({ detail: 'bilibili_not_configured', result });
    }
    if (result.status === 'not_found') {
      return reply.code(404).send({ detail: 'video_not_found', result });
    }
    if (result.status === 'error') {
      return reply.code(502).send({ detail: 'bilibili_sync_failed', result });
    }

    const refreshedVideo = await svc.getBilibiliVideoById(videoId);
    const resolvedVideo = refreshedVideo ?? video;
    const commentCount = await svc.countCommentsByVideoId(resolvedVideo.bvid);

    return reply.send({
      ok: true,
      item: deps.normalizeBilibiliVideoRecord(resolvedVideo as unknown as Record<string, unknown>, { commentCount }),
      result,
    });
  });

  app.post('/api/admin/bilibili/poll', async (request, reply) => {
    if (!(await authorizeAdminRequestWithCookieFallback(request, reply, deps.settings, deps.checkApiKey))) return;
    const svc = resolveServices();
    if (svc.isCompliancePassive()) {
      return reply.code(409).send({ detail: 'compliance_mode_passive' });
    }
    const result = await svc.pollAllVideos();
    if (result.status === 'disabled') {
      return reply.code(409).send({ detail: 'bilibili_not_configured', result });
    }
    return reply.send({ ok: true, result });
  });

  app.get('/api/admin/bilibili/credentials', async (request, reply) => {
    if (!(await authorizeAdminRequestWithCookieFallback(request, reply, deps.settings, deps.checkApiKey))) return;
    const credLimit = parseEnvInt(process.env.BILIBILI_CREDENTIAL_LIST_LIMIT, 100, 1, 1000);
    const items = await resolveServices().listBilibiliCredentials(credLimit);

    return reply.send({
      ok: true,
      items: items.map((item) => ({
        id: item.id,
        name: item.name,
        is_active: item.is_active,
        has_sessdata: Boolean(item.sessdata),
        has_bili_jct: Boolean(item.bili_jct),
        buvid3: maskBilibiliBuvid3(item.buvid3, deps.decrypt),
        expires_at: item.expires_at?.toISOString() ?? null,
        last_used_at: item.last_used_at?.toISOString() ?? null,
        created_at: item.created_at?.toISOString() ?? null,
        updated_at: item.updated_at?.toISOString() ?? null,
      })),
    });
  });

  app.post('/api/admin/bilibili/credentials', async (request, reply) => {
    if (!(await authorizeAdminRequestWithCookieFallback(request, reply, deps.settings, deps.checkApiKey))) return;
    const body = asBodyRecord(request.body);
    const name = String(body.name ?? '')
      .trim()
      .slice(0, 64);
    const sessdata = String(body.sessdata ?? '')
      .trim()
      .slice(0, 512);
    const biliJct = String(body.bili_jct ?? '')
      .trim()
      .slice(0, 128);
    const buvid3 = String(body.buvid3 ?? '')
      .trim()
      .slice(0, 128);
    const buvid4 = String(body.buvid4 ?? '')
      .trim()
      .slice(0, 128);
    const expiresAt = body.expires_at ? new Date(body.expires_at as string) : null;

    if (!name) return reply.code(400).send({ detail: 'name_required' });
    if (!sessdata) return reply.code(400).send({ detail: 'sessdata_required' });
    if (!biliJct) return reply.code(400).send({ detail: 'bili_jct_required' });
    if (!buvid3) return reply.code(400).send({ detail: 'buvid3_required' });
    if (expiresAt && Number.isNaN(expiresAt.getTime())) {
      return reply.code(400).send({ detail: 'invalid_expires_at' });
    }

    const svc = resolveServices();
    const existingCount = await svc.countBilibiliCredentials();
    const isActive = existingCount === 0;
    const encSessdata = svc.encrypt(sessdata);
    const encBiliJct = svc.encrypt(biliJct);
    const encBuvid3 = svc.encrypt(buvid3);
    const encBuvid4 = buvid4 ? svc.encrypt(buvid4) : null;

    const credential = await svc.createBilibiliCredential({
      name,
      sessdata: encSessdata,
      bili_jct: encBiliJct,
      buvid3: encBuvid3,
      buvid4: encBuvid4,
      is_active: isActive,
      expires_at: expiresAt,
    });

    return reply.send({
      ok: true,
      item: {
        id: credential.id,
        name: credential.name,
        is_active: credential.is_active,
        expires_at: credential.expires_at?.toISOString() ?? null,
      },
    });
  });

  app.post('/api/admin/bilibili/credentials/:credentialId/activate', async (request, reply) => {
    if (!(await authorizeAdminRequestWithCookieFallback(request, reply, deps.settings, deps.checkApiKey))) return;
    const credentialId = Number((request.params as Record<string, string>).credentialId);
    if (!Number.isFinite(credentialId)) return reply.code(400).send({ detail: 'invalid_credential_id' });

    const svc = resolveServices();
    const activated = await svc.activateBilibiliCredential(credentialId);
    if (activated === null) return reply.code(404).send({ detail: 'credential_not_found' });

    return reply.send({ ok: true, active_credential_id: credentialId });
  });

  app.delete('/api/admin/bilibili/credentials/:credentialId', async (request, reply) => {
    if (!(await authorizeAdminRequestWithCookieFallback(request, reply, deps.settings, deps.checkApiKey))) return;
    const credentialId = Number((request.params as Record<string, string>).credentialId);
    if (!Number.isFinite(credentialId)) return reply.code(400).send({ detail: 'invalid_credential_id' });

    const svc = resolveServices();
    const credential = await svc.getBilibiliCredentialById(credentialId);
    if (!credential) return reply.code(404).send({ detail: 'credential_not_found' });

    await svc.deleteBilibiliCredential(credentialId);
    return reply.send({ ok: true, deleted_id: credentialId });
  });
}
