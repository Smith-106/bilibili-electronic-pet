import { createPetCoreService } from '../app/pet-core/index.js';
import { createMemoryRepository } from '../infra/db/repositories/memory-repository.js';
import { getPrisma } from '../lib/prisma.js';
import { hydratePlatformControlStateFromSharedStore } from '../platforms/control-state.js';
import { summarizeAuditLogsWindow } from '../services/db-queries-admin.js';
import { writeAuditLog } from './audit-log.js';
import {
  buildCompanionStateV2FromLegacy,
  defaultBilibiliDiagnostics,
  defaultDependencies,
  defaultGetBilibiliStatus,
  defaultListPlatformConnections,
  defaultPublishGatewayReply,
  defaultPublishPlatformReply,
  defaultUpdatePlatformConnectionControl,
} from './default-dependencies.js';
import type { ServerDependencies } from './dependencies.js';
import { normalizeNullableIsoTimestamp } from './normalizers.js';

type RevokeMemoryGrantFn = (input: {
  grantId: number;
  spaceId?: number;
}) =>
  | Promise<{ ok: boolean; revoked: boolean; item: Record<string, unknown> } | null>
  | { ok: boolean; revoked: boolean; item: Record<string, unknown> }
  | null;

type FindMemoryIdentityLinkFn = (input: {
  platform?: string;
  externalId: string;
}) =>
  | Promise<{ subject_type: string; subject_id: string; platform: string; external_id: string } | null>
  | { subject_type: string; subject_id: string; platform: string; external_id: string }
  | null;

function mapSpaceRecord(record: {
  id: number;
  space_key: string;
  space_type: string;
  title: string;
  summary: string;
  created_at: Date | string | null;
  updated_at: Date | string | null;
}) {
  return {
    id: record.id,
    space_key: record.space_key,
    space_type: record.space_type,
    title: record.title,
    summary: record.summary,
    created_at: normalizeNullableIsoTimestamp(record.created_at),
    updated_at: normalizeNullableIsoTimestamp(record.updated_at),
  };
}

function mapGrantRecord(record: {
  id: number;
  space_id: number;
  subject_type: string;
  subject_id: string;
  access_level: string;
  created_at: Date | string | null;
  updated_at: Date | string | null;
}) {
  return {
    id: record.id,
    space_id: record.space_id,
    subject_type: record.subject_type,
    subject_id: record.subject_id,
    access_level: record.access_level,
    created_at: normalizeNullableIsoTimestamp(record.created_at),
    updated_at: normalizeNullableIsoTimestamp(record.updated_at),
  };
}

function mapIdentityLinkRecord(record: {
  id: number;
  subject_type: string;
  subject_id: string;
  platform: string;
  external_id: string;
  display_name: string | null;
  created_at: Date | string | null;
  updated_at: Date | string | null;
}) {
  return {
    id: record.id,
    subject_type: record.subject_type,
    subject_id: record.subject_id,
    platform: record.platform,
    external_id: record.external_id,
    display_name: record.display_name,
    created_at: normalizeNullableIsoTimestamp(record.created_at),
    updated_at: normalizeNullableIsoTimestamp(record.updated_at),
  };
}

export function resolveServerDependencies(overrides: Partial<ServerDependencies> = {}) {
  const defaults = defaultDependencies();
  const settings = overrides.settings ?? defaults.settings;
  const checkDatabaseConnection = overrides.checkDatabaseConnection ?? defaults.checkDatabaseConnection;
  const checkRedisConnection = overrides.checkRedisConnection ?? defaults.checkRedisConnection;
  const probeBilibiliAuth = overrides.probeBilibiliAuth ?? defaults.probeBilibiliAuth;
  const buildBilibiliDiagnostics =
    overrides.buildBilibiliDiagnostics ?? (() => defaultBilibiliDiagnostics(settings, probeBilibiliAuth));
  const verifyPayloadSignature = overrides.verifyPayloadSignature ?? defaults.verifyPayloadSignature;
  const reservePublishLog = overrides.reservePublishLog ?? defaults.reservePublishLog;
  const finalizePublishLog = overrides.finalizePublishLog ?? defaults.finalizePublishLog;
  const publishGatewayReply = overrides.publishGatewayReply ?? ((input) => defaultPublishGatewayReply(settings, input));
  const publishPlatformReply = overrides.publishPlatformReply ?? defaultPublishPlatformReply;
  const normalizePublishFailureReason =
    overrides.normalizePublishFailureReason ?? defaults.normalizePublishFailureReason;
  const isPlatformEnabled = overrides.isPlatformEnabled ?? defaults.isPlatformEnabled;
  const getPlatformPublishSource = overrides.getPlatformPublishSource ?? defaults.getPlatformPublishSource;
  const createTraceId = overrides.createTraceId ?? defaults.createTraceId;
  const getAdminOverview = overrides.getAdminOverview ?? defaults.getAdminOverview;
  const listAdminJobs = overrides.listAdminJobs ?? defaults.listAdminJobs;
  const listAdminGatewayLogs = overrides.listAdminGatewayLogs ?? defaults.listAdminGatewayLogs;
  const summarizeAdminAuditLogs =
    overrides.summarizeAdminAuditLogs ?? ((input) => summarizeAuditLogsWindow(input));
  const listKnowledgeEntries = overrides.listKnowledgeEntries ?? defaults.listKnowledgeEntries;
  const createKnowledgeEntry = overrides.createKnowledgeEntry ?? defaults.createKnowledgeEntry;
  const disableKnowledgeEntry = overrides.disableKnowledgeEntry ?? defaults.disableKnowledgeEntry;

  const listMemorySpaces =
    overrides.listMemorySpaces ??
    (async (input) => {
      const repo = createMemoryRepository();
      if (input.subjectType && input.subjectId) {
        const grants = await repo.listGrants({
          subjectType: input.subjectType,
          subjectId: input.subjectId,
        });
        const spaceIds = [...new Set(grants.map((grant) => grant.space_id))];
        if (spaceIds.length === 0) {
          return { ok: true, items: [] };
        }
        const spaces = await repo.listSpaces({
          ids: spaceIds,
          spaceType: input.spaceType,
          offset: input.offset,
          limit: input.limit,
        });
        return { ok: true, items: spaces.map(mapSpaceRecord) };
      }
      const spaces = await repo.listSpaces({
        spaceType: input.spaceType,
        offset: input.offset,
        limit: input.limit,
      });
      return { ok: true, items: spaces.map(mapSpaceRecord) };
    });

  const createMemorySpace = overrides.createMemorySpace ?? defaults.createMemorySpace;

  const listMemoryItems =
    overrides.listMemoryItems ??
    (async (input) => {
      const repo = createMemoryRepository();
      const items = await repo.listItems({
        spaceId: input.spaceId,
        itemKey: input.itemKey,
        contentType: input.contentType,
        source: input.source,
        offset: input.offset,
        limit: input.limit,
      });
      return {
        ok: true,
        items: items.map((record) => ({
          id: record.id,
          space_id: record.space_id,
          item_key: record.item_key,
          content: record.content,
          content_type: record.content_type,
          source: record.source,
          item_metadata: record.item_metadata,
          created_at: normalizeNullableIsoTimestamp(record.created_at),
          updated_at: normalizeNullableIsoTimestamp(record.updated_at),
        })),
      };
    });

  const upsertMemoryItem = overrides.upsertMemoryItem ?? defaults.upsertMemoryItem;
  const deleteMemoryItem = overrides.deleteMemoryItem ?? defaults.deleteMemoryItem;

  const listMemoryGrants =
    overrides.listMemoryGrants ??
    (async (input) => {
      const repo = createMemoryRepository();
      const grants = await repo.listGrants({
        spaceId: input.spaceId,
        subjectType: input.subjectType,
        subjectId: input.subjectId,
        offset: input.offset,
        limit: input.limit,
      });
      return { ok: true, items: grants.map(mapGrantRecord) };
    });

  const grantMemorySpaceAccess = overrides.grantMemorySpaceAccess ?? defaults.grantMemorySpaceAccess;

  const revokeMemoryGrant =
    (overrides as { revokeMemoryGrant?: RevokeMemoryGrantFn }).revokeMemoryGrant ??
    (async (input: { grantId: number; spaceId?: number }) => {
      const repo = createMemoryRepository();
      const revoked = repo.revokeGrant ? await repo.revokeGrant(input) : null;
      if (!revoked) {
        return null;
      }
      await writeAuditLog(getPrisma(), {
        action: 'memory_grant_revoke',
        targetType: 'memory_grant',
        targetId: revoked.id,
        ok: true,
        traceId: createTraceId(),
        payload: {
          grant_id: revoked.id,
          space_id: revoked.space_id,
          subject_type: revoked.subject_type,
          subject_id: revoked.subject_id,
        },
      });
      return { ok: true, revoked: true, item: mapGrantRecord(revoked) };
    });

  const listMemoryIdentityLinks =
    overrides.listMemoryIdentityLinks ??
    (async (input) => {
      const repo = createMemoryRepository();
      const links = await repo.listIdentityLinks({
        subjectType: input.subjectType,
        subjectId: input.subjectId,
        platform: input.platform,
        externalId: input.externalId,
        offset: input.offset,
        limit: input.limit,
      });
      return { ok: true, items: links.map(mapIdentityLinkRecord) };
    });

  const findMemoryIdentityLink =
    (overrides as { findMemoryIdentityLink?: FindMemoryIdentityLinkFn }).findMemoryIdentityLink ??
    (overrides.linkMemoryIdentity
      ? undefined
      : async (input: { platform?: string; externalId: string }) => {
          const repo = createMemoryRepository();
          const existing = repo.findIdentityLinkByExternal
            ? await repo.findIdentityLinkByExternal(input)
            : null;
          if (!existing) {
            return null;
          }
          return {
            subject_type: existing.subject_type,
            subject_id: existing.subject_id,
            platform: existing.platform,
            external_id: existing.external_id,
          };
        });

  const linkMemoryIdentity =
    overrides.linkMemoryIdentity ??
    (async (input) => {
      const repo = createMemoryRepository();
      const allowReassign = Boolean((input as { allow_reassign?: boolean }).allow_reassign);
      const record = await repo.upsertIdentityLink({
        subject_type: input.subject_type,
        subject_id: input.subject_id,
        platform: input.platform,
        external_id: input.external_id,
        display_name: input.display_name,
        allowReassign,
      });
      return { ok: true, item: mapIdentityLinkRecord(record) };
    });

  const getStyleProfile = overrides.getStyleProfile ?? defaults.getStyleProfile;
  const setStyleProfile = overrides.setStyleProfile ?? defaults.setStyleProfile;
  const getRoleProfile = overrides.getRoleProfile ?? defaults.getRoleProfile;
  const setRoleProfile = overrides.setRoleProfile ?? defaults.setRoleProfile;
  const listRoleCards = overrides.listRoleCards ?? defaults.listRoleCards;
  const createRoleCard = overrides.createRoleCard ?? defaults.createRoleCard;
  const updateRoleCard = overrides.updateRoleCard ?? defaults.updateRoleCard;
  const disableRoleCard = overrides.disableRoleCard ?? defaults.disableRoleCard;
  const activateRoleCard = overrides.activateRoleCard ?? defaults.activateRoleCard;
  const getObservabilitySummary = overrides.getObservabilitySummary ?? defaults.getObservabilitySummary;
  const ingestCommentEvent = overrides.ingestCommentEvent ?? defaults.ingestCommentEvent;
  const retryJob = overrides.retryJob ?? defaults.retryJob;
  const approveJob = overrides.approveJob ?? defaults.approveJob;
  const approveJobsBatch = overrides.approveJobsBatch ?? defaults.approveJobsBatch;
  const retryJobsBatch = overrides.retryJobsBatch ?? defaults.retryJobsBatch;
  const getComment = overrides.getComment ?? defaults.getComment;
  const getJob = overrides.getJob ?? defaults.getJob;
  const listJobs = overrides.listJobs ?? defaults.listJobs;
  const exportJobsCsv = overrides.exportJobsCsv ?? defaults.exportJobsCsv;
  const getBilibiliStatus =
    overrides.getBilibiliStatus ??
    (() =>
      defaultGetBilibiliStatus({
        settings,
        buildBilibiliDiagnostics,
      }));
  const listBilibiliVideos = overrides.listBilibiliVideos ?? defaults.listBilibiliVideos;
  const addBilibiliVideo = overrides.addBilibiliVideo ?? defaults.addBilibiliVideo;
  const getCompanionState = overrides.getCompanionState ?? defaults.getCompanionState;
  const recordCompanionAction = overrides.recordCompanionAction ?? defaults.recordCompanionAction;
  const listPlatformConnections =
    overrides.listPlatformConnections ??
    (async () => {
      await hydratePlatformControlStateFromSharedStore();
      return defaultListPlatformConnections(settings);
    });
  const updatePlatformConnectionControl =
    overrides.updatePlatformConnectionControl ?? ((input) => defaultUpdatePlatformConnectionControl(settings, input));
  const getCompanionStateV2Compat = overrides.getCompanionStateV2
    ? overrides.getCompanionStateV2
    : overrides.getCompanionState
      ? async () => buildCompanionStateV2FromLegacy(await getCompanionState())
      : async () => {
          try {
            const petCoreService = createPetCoreService();
            const state = await petCoreService.getCompanionStateV2({ bootstrap: true });
            if (state) {
              return state;
            }
          } catch {
            // Fall back to the active companion state provider for compatibility.
          }

          return buildCompanionStateV2FromLegacy(await getCompanionState());
        };

  return {
    settings,
    checkDatabaseConnection,
    checkRedisConnection,
    buildBilibiliDiagnostics,
    verifyPayloadSignature,
    reservePublishLog,
    finalizePublishLog,
    publishGatewayReply,
    publishPlatformReply,
    normalizePublishFailureReason,
    isPlatformEnabled,
    getPlatformPublishSource,
    createTraceId,
    getAdminOverview,
    listAdminJobs,
    listAdminGatewayLogs,
    summarizeAdminAuditLogs,
    listKnowledgeEntries,
    createKnowledgeEntry,
    disableKnowledgeEntry,
    listMemorySpaces,
    createMemorySpace,
    listMemoryItems,
    upsertMemoryItem,
    deleteMemoryItem,
    listMemoryGrants,
    grantMemorySpaceAccess,
    revokeMemoryGrant,
    listMemoryIdentityLinks,
    findMemoryIdentityLink,
    linkMemoryIdentity,
    getStyleProfile,
    setStyleProfile,
    getRoleProfile,
    setRoleProfile,
    listRoleCards,
    createRoleCard,
    updateRoleCard,
    disableRoleCard,
    activateRoleCard,
    getObservabilitySummary,
    ingestCommentEvent,
    retryJob,
    approveJob,
    approveJobsBatch,
    retryJobsBatch,
    getComment,
    getJob,
    listJobs,
    exportJobsCsv,
    getBilibiliStatus,
    listBilibiliVideos,
    addBilibiliVideo,
    getCompanionState,
    recordCompanionAction,
    listPlatformConnections,
    updatePlatformConnectionControl,
    getCompanionStateV2Compat,
  };
}

export type ResolvedServerDependencies = ReturnType<typeof resolveServerDependencies>;
