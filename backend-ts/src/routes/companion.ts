import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

import { redactCompanionStateForPublic, redactCompanionStateV2ForPublic } from '../app/pet-core/service.js';
import { asBodyRecord } from '../lib/http-body.js';
import { authorizeAdminRequestWithCookieFallback } from '../server/admin-auth.js';
import type { CompanionState, CompanionStateV2, RuntimeSettings } from '../server/contracts.js';
import { isPetActionName, type PetActionName } from '../server/pet-contracts.js';

export type CompanionRouteDependencies = {
  settings: RuntimeSettings;
  checkApiKey: (request: FastifyRequest, reply: FastifyReply, settings: RuntimeSettings) => boolean;
  getCompanionState: () => Promise<CompanionState> | CompanionState;
  getCompanionStateV2: () => Promise<CompanionStateV2> | CompanionStateV2;
  recordCompanionAction: (input: {
    action: PetActionName;
    note?: string;
  }) => Promise<{ ok: boolean; action: string; item_key: string }> | { ok: boolean; action: string; item_key: string };
};

async function authorizeCompanionAction(
  request: FastifyRequest,
  reply: FastifyReply,
  deps: CompanionRouteDependencies,
): Promise<boolean> {
  if (deps.settings.publicCompanionActionsEnabled === true) {
    return true;
  }

  const hasAdminAccessConfigured = Boolean(deps.settings.apiKey?.trim() || deps.settings.adminSessionSecret?.trim());
  if (!hasAdminAccessConfigured) {
    void reply.code(503).send({ detail: 'companion_action_auth_unconfigured' });
    return false;
  }

  return authorizeAdminRequestWithCookieFallback(request, reply, deps.settings, deps.checkApiKey);
}

export function registerCompanionRoutes(app: FastifyInstance, deps: CompanionRouteDependencies): void {
  // 公开 companion 视图必须剥离 PetAction 原始操作员/用户 note 中的 PII，仅保留受控摘要
  app.get('/companion/state', async () => redactCompanionStateForPublic(await deps.getCompanionState()));
  app.get('/companion/state-v2', async () => redactCompanionStateV2ForPublic(await deps.getCompanionStateV2()));

  app.post('/companion/actions', async (request, reply) => {
    if (!(await authorizeCompanionAction(request, reply, deps))) return;

    const body = asBodyRecord(request.body);
    const action = String(body.action ?? '')
      .trim()
      .toLowerCase();
    const note = typeof body.note === 'string' ? body.note.trim().slice(0, 256) : undefined;

    if (!isPetActionName(action)) {
      return reply.code(400).send({ detail: 'action_invalid' });
    }

    const response = await deps.recordCompanionAction({
      action,
      note,
    });
    return reply.send(response);
  });
}
