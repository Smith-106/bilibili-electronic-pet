/**
 * Memory admin routes (spaces / items / grants / identity-links).
 * Extracted from admin-management.ts (pure extraction).
 */

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { isDomainHttpError } from '../../lib/domain-errors.js';
import { DuplicateKeyError } from '../../lib/duplicate-key-error.js';
import { asBodyRecord } from '../../lib/http-body.js';
import { authorizeAdminRequestWithCookieFallback } from '../../server/admin-auth.js';
import {
  parseOptionalInteger,
  parseOptionalString,
  type AdminManagementRouteDependencies,
} from './deps.js';

const ALLOWED_MEMORY_ACCESS_LEVELS = new Set(['read', 'write', 'admin']);

type ExtendedMemoryRouteDependencies = AdminManagementRouteDependencies & {
  revokeMemoryGrant?: (input: {
    grantId: number;
    spaceId?: number;
  }) =>
    | Promise<{ ok: boolean; revoked: boolean; item: Record<string, unknown> } | null>
    | { ok: boolean; revoked: boolean; item: Record<string, unknown> }
    | null;
  findMemoryIdentityLink?: (input: {
    platform?: string;
    externalId: string;
  }) =>
    | Promise<{ subject_type: string; subject_id: string; platform: string; external_id: string } | null>
    | { subject_type: string; subject_id: string; platform: string; external_id: string }
    | null;
};

export function registerMemoryRoutes(app: FastifyInstance, deps: ExtendedMemoryRouteDependencies): void {
  app.get('/api/admin/memory/spaces', async (request, reply) => {
    if (!(await authorizeAdminRequestWithCookieFallback(request, reply, deps.settings, deps.checkApiKey))) return;

    const query = request.query as Record<string, unknown>;
    const subjectType = parseOptionalString(query.subject_type, 64);
    const subjectId = parseOptionalString(query.subject_id, 128);

    if ((subjectType && !subjectId) || (!subjectType && subjectId)) {
      return reply.code(400).send({ detail: 'subject_pair_required' });
    }

    const response = await deps.listMemorySpaces({
      limit: deps.parseAdminLimit(query.limit, 200, 1, 1000),
      offset: deps.parseAdminOffset(query.offset, 0, 0, 100000),
      spaceType: parseOptionalString(query.space_type, 64),
      subjectType,
      subjectId,
    });
    return reply.send(response);
  });

  app.post('/api/admin/memory/spaces', async (request, reply) => {
    if (!(await authorizeAdminRequestWithCookieFallback(request, reply, deps.settings, deps.checkApiKey))) return;

    const body = asBodyRecord(request.body);
    const spaceKey = String(body.space_key ?? '')
      .trim()
      .slice(0, 128);
    const spaceType = parseOptionalString(body.space_type, 64);
    const title = String(body.title ?? '')
      .trim()
      .slice(0, 128);
    const summary = String(body.summary ?? '')
      .trim()
      .slice(0, 4096);

    if (!spaceKey) {
      return reply.code(400).send({ detail: 'space_key_required' });
    }
    if (!title) {
      return reply.code(400).send({ detail: 'title_required' });
    }

    try {
      const response = await deps.createMemorySpace({
        space_key: spaceKey,
        space_type: spaceType,
        title,
        summary,
      });
      return reply.send(response);
    } catch (error) {
      // ISS-002: @unique space_key P2002 surfaced as DuplicateKeyError → 409 conflict.
      if (error instanceof DuplicateKeyError) {
        return reply.code(409).send({ detail: 'duplicate' });
      }
      throw error;
    }
  });

  app.get('/api/admin/memory/items', async (request, reply) => {
    if (!(await authorizeAdminRequestWithCookieFallback(request, reply, deps.settings, deps.checkApiKey))) return;

    const query = request.query as Record<string, unknown>;
    const spaceId = parseOptionalInteger(query.space_id);
    if (query.space_id !== undefined && spaceId === undefined) {
      return reply.code(400).send({ detail: 'space_id_invalid' });
    }

    const response = await deps.listMemoryItems({
      limit: deps.parseAdminLimit(query.limit, 200, 1, 1000),
      offset: deps.parseAdminOffset(query.offset, 0, 0, 100000),
      spaceId,
      itemKey: parseOptionalString(query.item_key, 128),
      contentType: parseOptionalString(query.content_type, 64),
      source: parseOptionalString(query.source, 64),
    });
    return reply.send(response);
  });

  app.post('/api/admin/memory/items', async (request, reply) => {
    if (!(await authorizeAdminRequestWithCookieFallback(request, reply, deps.settings, deps.checkApiKey))) return;

    const body = asBodyRecord(request.body);
    const spaceId = Number.parseInt(String(body.space_id ?? ''), 10);
    const itemKey = String(body.item_key ?? '')
      .trim()
      .slice(0, 128);
    const content = String(body.content ?? '')
      .trim()
      .slice(0, 65535);
    const contentType = parseOptionalString(body.content_type, 64);
    const source = parseOptionalString(body.source, 64);
    const itemMetadata =
      body.item_metadata && typeof body.item_metadata === 'object' && !Array.isArray(body.item_metadata)
        ? (body.item_metadata as Record<string, unknown>)
        : undefined;

    if (!Number.isFinite(spaceId) || spaceId <= 0) {
      return reply.code(400).send({ detail: 'space_id_required' });
    }
    if (!itemKey) {
      return reply.code(400).send({ detail: 'item_key_required' });
    }
    if (!content) {
      return reply.code(400).send({ detail: 'content_required' });
    }

    const response = await deps.upsertMemoryItem({
      space_id: spaceId,
      item_key: itemKey,
      content,
      content_type: contentType,
      source,
      item_metadata: itemMetadata,
    });
    return reply.send(response);
  });

  app.delete('/api/admin/memory/items/:itemId', async (request, reply) => {
    if (!(await authorizeAdminRequestWithCookieFallback(request, reply, deps.settings, deps.checkApiKey))) return;

    const params = request.params as Record<string, unknown>;
    const query = (request.query ?? {}) as Record<string, unknown>;
    const itemId = parseOptionalInteger(params.itemId);
    if (itemId === undefined || itemId <= 0) {
      return reply.code(400).send({ detail: 'item_id_invalid' });
    }

    const spaceId = parseOptionalInteger(query.space_id);
    if (query.space_id !== undefined && (spaceId === undefined || spaceId <= 0)) {
      return reply.code(400).send({ detail: 'space_id_invalid' });
    }

    if (!deps.deleteMemoryItem) {
      return reply.code(404).send({ detail: 'memory_item_not_found' });
    }

    const response = await deps.deleteMemoryItem({ itemId, spaceId });
    if (!response) {
      return reply.code(404).send({ detail: 'memory_item_not_found' });
    }
    return reply.send(response);
  });

  app.get('/api/admin/memory/grants', async (request, reply) => {
    if (!(await authorizeAdminRequestWithCookieFallback(request, reply, deps.settings, deps.checkApiKey))) return;

    const query = request.query as Record<string, unknown>;
    const spaceId = parseOptionalInteger(query.space_id);
    if (query.space_id !== undefined && spaceId === undefined) {
      return reply.code(400).send({ detail: 'space_id_invalid' });
    }

    const response = await deps.listMemoryGrants({
      limit: deps.parseAdminLimit(query.limit, 200, 1, 1000),
      offset: deps.parseAdminOffset(query.offset, 0, 0, 100000),
      spaceId,
      subjectType: parseOptionalString(query.subject_type, 64),
      subjectId: parseOptionalString(query.subject_id, 128),
    });
    return reply.send(response);
  });

  app.post('/api/admin/memory/grants', async (request, reply) => {
    if (!(await authorizeAdminRequestWithCookieFallback(request, reply, deps.settings, deps.checkApiKey))) return;

    const body = asBodyRecord(request.body);
    const spaceId = Number.parseInt(String(body.space_id ?? ''), 10);
    const subjectType = String(body.subject_type ?? '')
      .trim()
      .slice(0, 64);
    const subjectId = String(body.subject_id ?? '')
      .trim()
      .slice(0, 128);
    const accessLevelRaw = body.access_level;
    let accessLevel: string | undefined;
    if (accessLevelRaw !== undefined && accessLevelRaw !== null) {
      if (typeof accessLevelRaw !== 'string') {
        return reply.code(400).send({ detail: 'access_level_invalid' });
      }
      const normalized = accessLevelRaw.trim().toLowerCase().slice(0, 32);
      if (normalized) {
        if (!ALLOWED_MEMORY_ACCESS_LEVELS.has(normalized)) {
          return reply.code(400).send({ detail: 'access_level_invalid' });
        }
        accessLevel = normalized;
      }
    }

    if (!Number.isFinite(spaceId) || spaceId <= 0) {
      return reply.code(400).send({ detail: 'space_id_required' });
    }
    if (!subjectType) {
      return reply.code(400).send({ detail: 'subject_type_required' });
    }
    if (!subjectId) {
      return reply.code(400).send({ detail: 'subject_id_required' });
    }

    try {
      const response = await deps.grantMemorySpaceAccess({
        space_id: spaceId,
        subject_type: subjectType,
        subject_id: subjectId,
        access_level: accessLevel,
      });
      return reply.send(response);
    } catch (error) {
      if (isDomainHttpError(error)) {
        return reply.code(error.statusCode).send({ detail: error.detail });
      }
      throw error;
    }
  });

  const handleRevokeGrant = async (
    request: FastifyRequest,
    reply: FastifyReply,
    spaceIdFromPath?: unknown,
  ) => {
    if (!(await authorizeAdminRequestWithCookieFallback(request, reply, deps.settings, deps.checkApiKey))) return;

    const params = request.params as Record<string, unknown>;
    const query = (request.query ?? {}) as Record<string, unknown>;
    const grantId = parseOptionalInteger(params.grantId);
    if (grantId === undefined || grantId <= 0) {
      return reply.code(400).send({ detail: 'grant_id_invalid' });
    }

    const rawSpaceId = spaceIdFromPath !== undefined ? spaceIdFromPath : query.space_id;
    const spaceId = parseOptionalInteger(rawSpaceId);
    if (rawSpaceId !== undefined && (spaceId === undefined || spaceId <= 0)) {
      return reply.code(400).send({ detail: 'space_id_invalid' });
    }

    if (!deps.revokeMemoryGrant) {
      return reply.code(404).send({ detail: 'memory_grant_not_found' });
    }

    const response = await deps.revokeMemoryGrant({ grantId, spaceId });
    if (!response) {
      return reply.code(404).send({ detail: 'memory_grant_not_found' });
    }
    return reply.send(response);
  };

  app.delete('/api/admin/memory/grants/:grantId', async (request, reply) => {
    return handleRevokeGrant(request, reply);
  });

  app.delete('/api/admin/memory/spaces/:spaceId/grants/:grantId', async (request, reply) => {
    const params = request.params as Record<string, unknown>;
    return handleRevokeGrant(request, reply, params.spaceId);
  });

  app.get('/api/admin/memory/identity-links', async (request, reply) => {
    if (!(await authorizeAdminRequestWithCookieFallback(request, reply, deps.settings, deps.checkApiKey))) return;

    const query = request.query as Record<string, unknown>;
    const response = await deps.listMemoryIdentityLinks({
      limit: deps.parseAdminLimit(query.limit, 200, 1, 1000),
      offset: deps.parseAdminOffset(query.offset, 0, 0, 100000),
      subjectType: parseOptionalString(query.subject_type, 64),
      subjectId: parseOptionalString(query.subject_id, 128),
      platform: parseOptionalString(query.platform, 64),
      externalId: parseOptionalString(query.external_id, 128),
    });
    return reply.send(response);
  });

  app.post('/api/admin/memory/identity-links', async (request, reply) => {
    if (!(await authorizeAdminRequestWithCookieFallback(request, reply, deps.settings, deps.checkApiKey))) return;

    const body = asBodyRecord(request.body);
    const subjectType = String(body.subject_type ?? '')
      .trim()
      .slice(0, 64);
    const subjectId = String(body.subject_id ?? '')
      .trim()
      .slice(0, 128);
    const platform = parseOptionalString(body.platform, 64);
    const externalId = String(body.external_id ?? '')
      .trim()
      .slice(0, 128);
    const displayName = parseOptionalString(body.display_name, 128) ?? null;
    const allowReassign = body.allow_reassign === true || body.allowReassign === true;

    if (!subjectType) {
      return reply.code(400).send({ detail: 'subject_type_required' });
    }
    if (!subjectId) {
      return reply.code(400).send({ detail: 'subject_id_required' });
    }
    if (!externalId) {
      return reply.code(400).send({ detail: 'external_id_required' });
    }

    if (!allowReassign && deps.findMemoryIdentityLink) {
      const existing = await deps.findMemoryIdentityLink({
        platform,
        externalId,
      });
      if (existing && (existing.subject_type !== subjectType || existing.subject_id !== subjectId)) {
        return reply.code(409).send({ detail: 'identity_link_conflict' });
      }
    }

    try {
      const payload = allowReassign
        ? {
            subject_type: subjectType,
            subject_id: subjectId,
            platform,
            external_id: externalId,
            display_name: displayName,
            allow_reassign: true,
          }
        : {
            subject_type: subjectType,
            subject_id: subjectId,
            platform,
            external_id: externalId,
            display_name: displayName,
          };
      const response = await deps.linkMemoryIdentity(payload);
      return reply.send(response);
    } catch (error) {
      if (isDomainHttpError(error)) {
        return reply.code(error.statusCode).send({ detail: error.detail });
      }
      throw error;
    }
  });
}
