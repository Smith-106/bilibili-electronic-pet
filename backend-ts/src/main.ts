import { type FastifyInstance } from 'fastify';
import { createPetCoreService } from './app/pet-core/index.js';
import { registerAdminCoreRoutes } from './routes/admin-core.js';
import { registerAdminManagementRoutes } from './routes/admin-management.js';
import { registerAdminReportingRoutes } from './routes/admin-reporting.js';
import { registerAdminStaticRoutes } from './routes/admin-static.js';
import { registerBilibiliAdminRoutes } from './routes/bilibili-admin.js';
import { registerCommentRoutes } from './routes/comments.js';
import { registerCompanionRoutes } from './routes/companion.js';
import { registerGatewayPublishRoutes } from './routes/gateway-publish.js';
import { registerJobRoutes } from './routes/jobs.js';
import { registerReadinessRoute } from './routes/readiness.js';
import { threeLayerFlagsAllOn } from './lib/three-layer-flags.js';
import { hydratePlatformControlStateFromSharedStore } from './platforms/control-state.js';
import { type ServerDependencies } from './server/dependencies.js';
import { issueAdminSession } from './server/admin-auth.js';
import {
  buildAdminJobStatusWhere,
  buildCompanionInteraction,
  extractRiskFlagLabels,
  getGroupCount,
  hasText,
  isNonEmptyString,
  isProductionRuntime,
  normalizeAdminAuditSummaryPayload,
  normalizeAdminJobListItem,
  normalizeAdminJobStatus,
  normalizeAdminOverviewPayload,
  normalizeBilibiliStatusPayload,
  normalizeBilibiliVideoRecord,
  normalizeCompanionInteractionKind,
  normalizeIsoTimestamp,
  normalizeNullableIsoTimestamp,
  normalizeRoleCardInputValue,
  normalizeRoleCardRecord,
  normalizeRoleProfilePayload,
  normalizeStyleProfilePayload,
  parseAdminBoolean,
  parseAdminLimit,
  parseAdminOffset,
  parseAdminString,
  parseBoolean,
  parseInteger,
  parseJsonRecord,
  parseRoleCardValue,
  serializeRoleCardValue,
  stableStringify,
  startCase,
} from './server/normalizers.js';
import { csvEscape, getAuditLogDetail, writeAuditLog } from './server/audit-log.js';
import { checkApiKey, checkCommentIngressAuth, getHeaderValue, isAdminRequestAuthenticated } from './server/auth-prehandler.js';
import { normalizePublishMode } from './server/runtime-platform.js';
import { isSharedDropCountThresholdExceeded } from './services/observability.js';
import { isAuthProbeHealthyShared } from './services/probe-scheduler.js';
import { isCompliancePassive } from './services/compliance-mode.js';
import { isEncryptionAvailable } from './services/credential-crypto.js';
import { createConfiguredFastifyApp } from './server/fastify-setup.js';
import { registerCommentIngressRoutes } from './server/comment-ingress-routes.js';
import {
  getDefaultAdminReportingRouteServiceDeps,
  getDefaultBilibiliAdminRouteServiceDeps,
  getDefaultCommentRouteServiceDeps,
  getDefaultGatewayPublishRouteServiceDeps,
  getDefaultJobRouteServiceDeps,
  getDefaultReadinessRouteServiceDeps,
} from './server/route-defaults.js';

export type {
  AdminAuditSummaryResponse,
  AdminGatewayLogsResponse,
  AdminJobsResponse,
  BilibiliDiagnostics,
  BilibiliVideo,
  CommentEvent,
  ConnectionStatus,
  GatewayPublishPayload,
  KnowledgeEntry,
  PlatformName,
  PublishExecutionResult,
  PublishFinalizeInput,
  PublishGatewayInput,
  PublishPlatformInput,
  PublishReservationInput,
  ReplyJob,
  ReservePublishLogResult,
  RoleCard,
  RoleCardValue,
  RuntimeSettings,
} from './server/contracts.js';
export type { ServerDependencies } from './server/dependencies.js';

import {
  buildCompanionStateV2FromLegacy,
  buildDefaultReadinessSummary,
  buildDefaultSettings,
  buildDegradedCompanionState,
  buildDeliveryCapabilityMatrix,
  createDeliveryCapability,
  defaultBilibiliDiagnostics,
  defaultCreateTraceId,
  defaultDependencies,
  defaultGetBilibiliStatus,
  defaultIsBackoffActiveRateExceeded,
  defaultIsBehaviorAnomalyCountZero,
  defaultIsPassiveResponseViolationExceeded,
  defaultIsReplyVisibilityHealthy,
  defaultListPlatformConnections,
  defaultNormalizePublishFailureReason,
  defaultPublishGatewayReply,
  defaultPublishPlatformReply,
  defaultUpdatePlatformConnectionControl,
  defaultVerifyPayloadSignature,
  isMissingReservationKeyColumnError,
} from './server/default-dependencies.js';
import {
  addBlocker,
  buildReplyHash,
  gatewaySignaturePayload,
  parsePublishPayload,
} from './server/defaults/gateway-payload-helpers.js';
export { buildDegradedCompanionState };

export function createServer(overrides: Partial<ServerDependencies> = {}): FastifyInstance {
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
  const summarizeAdminAuditLogs = overrides.summarizeAdminAuditLogs ?? defaults.summarizeAdminAuditLogs;
  const listKnowledgeEntries = overrides.listKnowledgeEntries ?? defaults.listKnowledgeEntries;
  const createKnowledgeEntry = overrides.createKnowledgeEntry ?? defaults.createKnowledgeEntry;
  const disableKnowledgeEntry = overrides.disableKnowledgeEntry ?? defaults.disableKnowledgeEntry;
  const listMemorySpaces = overrides.listMemorySpaces ?? defaults.listMemorySpaces;
  const createMemorySpace = overrides.createMemorySpace ?? defaults.createMemorySpace;
  const listMemoryItems = overrides.listMemoryItems ?? defaults.listMemoryItems;
  const upsertMemoryItem = overrides.upsertMemoryItem ?? defaults.upsertMemoryItem;
  const deleteMemoryItem = overrides.deleteMemoryItem ?? defaults.deleteMemoryItem;
  const listMemoryGrants = overrides.listMemoryGrants ?? defaults.listMemoryGrants;
  const grantMemorySpaceAccess = overrides.grantMemorySpaceAccess ?? defaults.grantMemorySpaceAccess;
  const listMemoryIdentityLinks = overrides.listMemoryIdentityLinks ?? defaults.listMemoryIdentityLinks;
  const linkMemoryIdentity = overrides.linkMemoryIdentity ?? defaults.linkMemoryIdentity;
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
  const getCompanionStateV2Compat = async () => {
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

  const app = createConfiguredFastifyApp();

  registerReadinessRoute(app, {
    ...getDefaultReadinessRouteServiceDeps(),
    settings,
    checkDatabaseConnection,
    checkRedisConnection,
    buildBilibiliDiagnostics,
    getCompanionStateV2: getCompanionStateV2Compat,
    listPlatformConnections,
    buildDefaultReadinessSummary,
    defaultBilibiliDiagnostics,
    normalizePublishMode,
    addBlocker,
    buildDeliveryCapabilityMatrix,
    isEncryptionAvailable,
    isDropCountThresholdExceeded: isSharedDropCountThresholdExceeded,
    isBackoffActiveRateExceeded: defaultIsBackoffActiveRateExceeded,
    isPassiveResponseViolationExceeded: defaultIsPassiveResponseViolationExceeded,
    threeLayerFlagsAllOn: () => threeLayerFlagsAllOn(),
    isBehaviorAnomalyCountZero: defaultIsBehaviorAnomalyCountZero,
    isAuthProbeHealthy: () => isAuthProbeHealthyShared(),
    isReplyVisibilityHealthy: defaultIsReplyVisibilityHealthy,
    isComplianceModePassive: () => isCompliancePassive(),
    isReadinessAuthenticated: isAdminRequestAuthenticated,
  });

  registerGatewayPublishRoutes(app, {
    ...getDefaultGatewayPublishRouteServiceDeps(),
    settings,
    checkApiKey,
    getHeaderValue,
    parseAdminLimit,
    parseAdminOffset,
    parseAdminString,
    parsePublishPayload,
    buildReplyHash,
    gatewaySignaturePayload,
    createTraceId,
    verifyPayloadSignature,
    reservePublishLog,
    finalizePublishLog,
    publishGatewayReply,
    publishPlatformReply,
    normalizePublishFailureReason,
    isPlatformEnabled,
    getPlatformPublishSource,
    listAdminGatewayLogs,
    normalizeIsoTimestamp,
  });

  registerAdminCoreRoutes(app, {
    settings,
    checkApiKey,
    getHeaderValue,
    issueAdminSession: () => issueAdminSession(settings),
    getAdminOverview,
    getCompanionStateV2: getCompanionStateV2Compat,
    listPlatformConnections,
    updatePlatformConnectionControl,
    recordCompanionAction,
    normalizeAdminOverviewPayload,
    listAdminJobs,
    parseAdminString,
    parseAdminLimit,
    parseAdminOffset,
    normalizeAdminJobListItem,
  });

  registerAdminReportingRoutes(app, {
    ...getDefaultAdminReportingRouteServiceDeps(),
    settings,
    checkApiKey,
    parseAdminString,
    parseAdminLimit,
    parseAdminOffset,
    parseAdminBoolean,
    parseJsonRecord,
    getAuditLogDetail,
    csvEscape,
    summarizeAdminAuditLogs,
    normalizeAdminAuditSummaryPayload,
    getObservabilitySummary,
  });

  registerAdminManagementRoutes(app, {
    settings,
    checkApiKey,
    parseAdminLimit,
    parseAdminOffset,
    normalizeStyleProfilePayload,
    normalizeRoleProfilePayload,
    normalizeRoleCardInputValue,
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
    listMemoryIdentityLinks,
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
  });

  registerCommentIngressRoutes(app, {
    settings,
    ingestCommentEvent,
  });

  registerCommentRoutes(app, {
    ...getDefaultCommentRouteServiceDeps(),
    settings,
    checkApiKey,
    parseAdminLimit,
    parseAdminOffset,
    getComment,
  });

  registerJobRoutes(app, {
    ...getDefaultJobRouteServiceDeps(),
    settings,
    checkApiKey,
    parseAdminString,
    parseAdminLimit,
    parseAdminOffset,
    retryJob,
    approveJob,
    approveJobsBatch,
    retryJobsBatch,
    getJob,
    listJobs,
    exportJobsCsv,
  });

  registerBilibiliAdminRoutes(app, {
    ...getDefaultBilibiliAdminRouteServiceDeps(),
    settings,
    checkApiKey,
    parseAdminBoolean,
    parseAdminLimit,
    parseAdminOffset,
    getBilibiliStatus,
    listBilibiliVideos,
    addBilibiliVideo,
    normalizeBilibiliStatusPayload,
    normalizeBilibiliVideoRecord,
  });

  registerCompanionRoutes(app, {
    settings,
    checkApiKey,
    getCompanionState,
    getCompanionStateV2: getCompanionStateV2Compat,
    recordCompanionAction,
  });

  registerAdminStaticRoutes(app);

  return app;
}

export const __mainTesting = {
  addBlocker,
  buildAdminJobStatusWhere,
  buildCompanionInteraction,
  buildDefaultReadinessSummary,
  buildDegradedCompanionState,
  buildDefaultSettings,
  buildDeliveryCapabilityMatrix,
  buildReplyHash,
  checkApiKey,
  checkCommentIngressAuth,
  createDeliveryCapability,
  csvEscape,
  defaultBilibiliDiagnostics,
  defaultCreateTraceId,
  defaultNormalizePublishFailureReason,
  defaultPublishGatewayReply,
  defaultPublishPlatformReply,
  defaultVerifyPayloadSignature,
  extractRiskFlagLabels,
  gatewaySignaturePayload,
  getAuditLogDetail,
  getGroupCount,
  getHeaderValue,
  hasText,
  isMissingReservationKeyColumnError,
  isNonEmptyString,
  isProductionRuntime,
  normalizeAdminAuditSummaryPayload,
  normalizeAdminJobListItem,
  normalizeAdminJobStatus,
  normalizeAdminOverviewPayload,
  normalizeBilibiliStatusPayload,
  normalizeBilibiliVideoRecord,
  normalizeCompanionInteractionKind,
  normalizeIsoTimestamp,
  normalizeNullableIsoTimestamp,
  normalizeRoleCardInputValue,
  normalizeRoleCardRecord,
  normalizeRoleProfilePayload,
  normalizeStyleProfilePayload,
  parseAdminBoolean,
  parseAdminLimit,
  parseAdminOffset,
  parseAdminString,
  parseBoolean,
  parseInteger,
  parseJsonRecord,
  parsePublishPayload,
  parseRoleCardValue,
  serializeRoleCardValue,
  stableStringify,
  startCase,
  writeAuditLog,
};
