import { type FastifyInstance } from 'fastify';
import { threeLayerFlagsAllOn } from '../lib/three-layer-flags.js';
import { registerAdminCoreRoutes } from '../routes/admin-core.js';
import { registerAdminManagementRoutes } from '../routes/admin-management.js';
import { registerAdminReportingRoutes } from '../routes/admin-reporting.js';
import { registerAdminStaticRoutes } from '../routes/admin-static.js';
import { registerBilibiliAdminRoutes } from '../routes/bilibili-admin.js';
import { registerCommentRoutes } from '../routes/comments.js';
import { registerCompanionRoutes } from '../routes/companion.js';
import { registerGatewayPublishRoutes } from '../routes/gateway-publish.js';
import { registerJobRoutes } from '../routes/jobs.js';
import { registerReadinessRoute } from '../routes/readiness.js';
import { isCompliancePassive } from '../services/compliance-mode.js';
import { isEncryptionAvailable } from '../services/credential-crypto.js';
import { isSharedDropCountThresholdExceeded } from '../services/observability.js';
import { isAuthProbeHealthyShared } from '../services/probe-scheduler.js';
import { issueAdminSession } from './admin-auth.js';
import { csvEscape, getAuditLogDetail } from './audit-log.js';
import { checkApiKey, getHeaderValue, isAdminRequestAuthenticatedAsync } from './auth-prehandler.js';
import { registerCommentIngressRoutes } from './comment-ingress-routes.js';
import {
  buildDefaultReadinessSummary,
  buildDeliveryCapabilityMatrix,
  defaultBilibiliDiagnostics,
  defaultIsBackoffActiveRateExceeded,
  defaultIsBehaviorAnomalyCountZero,
  defaultIsPassiveResponseViolationExceeded,
  defaultIsReplyVisibilityHealthy,
} from './default-dependencies.js';
import { addBlocker, buildReplyHash, gatewaySignaturePayload, parsePublishPayload } from './defaults/gateway-payload-helpers.js';
import {
  normalizeAdminAuditSummaryPayload,
  normalizeAdminJobListItem,
  normalizeAdminOverviewPayload,
  normalizeBilibiliStatusPayload,
  normalizeBilibiliVideoRecord,
  normalizeIsoTimestamp,
  normalizeRoleCardInputValue,
  normalizeRoleProfilePayload,
  normalizeStyleProfilePayload,
  parseAdminBoolean,
  parseAdminLimit,
  parseAdminOffset,
  parseAdminString,
  parseJsonRecord,
} from './normalizers.js';
import {
  getDefaultAdminReportingRouteServiceDeps,
  getDefaultBilibiliAdminRouteServiceDeps,
  getDefaultCommentRouteServiceDeps,
  getDefaultGatewayPublishRouteServiceDeps,
  getDefaultJobRouteServiceDeps,
  getDefaultReadinessRouteServiceDeps,
} from './route-defaults.js';
import { normalizePublishMode } from './runtime-platform.js';
import type { ResolvedServerDependencies } from './server-dependency-resolver.js';

export function registerServerRoutes(app: FastifyInstance, deps: ResolvedServerDependencies): void {
  const { settings } = deps;

  registerReadinessRoute(app, {
    ...getDefaultReadinessRouteServiceDeps(),
    settings,
    checkDatabaseConnection: deps.checkDatabaseConnection,
    checkRedisConnection: deps.checkRedisConnection,
    buildBilibiliDiagnostics: deps.buildBilibiliDiagnostics,
    getCompanionStateV2: deps.getCompanionStateV2Compat,
    listPlatformConnections: deps.listPlatformConnections,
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
    isReadinessAuthenticated: isAdminRequestAuthenticatedAsync,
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
    createTraceId: deps.createTraceId,
    verifyPayloadSignature: deps.verifyPayloadSignature,
    reservePublishLog: deps.reservePublishLog,
    finalizePublishLog: deps.finalizePublishLog,
    publishGatewayReply: deps.publishGatewayReply,
    publishPlatformReply: deps.publishPlatformReply,
    normalizePublishFailureReason: deps.normalizePublishFailureReason,
    isPlatformEnabled: deps.isPlatformEnabled,
    getPlatformPublishSource: deps.getPlatformPublishSource,
    listAdminGatewayLogs: deps.listAdminGatewayLogs,
    normalizeIsoTimestamp,
  });

  registerAdminCoreRoutes(app, {
    settings,
    checkApiKey,
    getHeaderValue,
    issueAdminSession: () => issueAdminSession(settings),
    getAdminOverview: deps.getAdminOverview,
    getCompanionStateV2: deps.getCompanionStateV2Compat,
    listPlatformConnections: deps.listPlatformConnections,
    updatePlatformConnectionControl: deps.updatePlatformConnectionControl,
    recordCompanionAction: deps.recordCompanionAction,
    normalizeAdminOverviewPayload,
    listAdminJobs: deps.listAdminJobs,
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
    summarizeAdminAuditLogs: deps.summarizeAdminAuditLogs,
    normalizeAdminAuditSummaryPayload,
    getObservabilitySummary: deps.getObservabilitySummary,
  });

  const adminManagementDeps = {
    settings,
    checkApiKey,
    parseAdminLimit,
    parseAdminOffset,
    normalizeStyleProfilePayload,
    normalizeRoleProfilePayload,
    normalizeRoleCardInputValue,
    listKnowledgeEntries: deps.listKnowledgeEntries,
    createKnowledgeEntry: deps.createKnowledgeEntry,
    disableKnowledgeEntry: deps.disableKnowledgeEntry,
    listMemorySpaces: deps.listMemorySpaces,
    createMemorySpace: deps.createMemorySpace,
    listMemoryItems: deps.listMemoryItems,
    upsertMemoryItem: deps.upsertMemoryItem,
    deleteMemoryItem: deps.deleteMemoryItem,
    listMemoryGrants: deps.listMemoryGrants,
    grantMemorySpaceAccess: deps.grantMemorySpaceAccess,
    revokeMemoryGrant: deps.revokeMemoryGrant,
    listMemoryIdentityLinks: deps.listMemoryIdentityLinks,
    findMemoryIdentityLink: deps.findMemoryIdentityLink,
    linkMemoryIdentity: deps.linkMemoryIdentity,
    getStyleProfile: deps.getStyleProfile,
    setStyleProfile: deps.setStyleProfile,
    getRoleProfile: deps.getRoleProfile,
    setRoleProfile: deps.setRoleProfile,
    listRoleCards: deps.listRoleCards,
    createRoleCard: deps.createRoleCard,
    updateRoleCard: deps.updateRoleCard,
    disableRoleCard: deps.disableRoleCard,
    activateRoleCard: deps.activateRoleCard,
  };
  registerAdminManagementRoutes(app, adminManagementDeps);

  registerCommentIngressRoutes(app, {
    settings,
    ingestCommentEvent: deps.ingestCommentEvent,
  });

  registerCommentRoutes(app, {
    ...getDefaultCommentRouteServiceDeps(),
    settings,
    checkApiKey,
    parseAdminLimit,
    parseAdminOffset,
    getComment: deps.getComment,
  });

  registerJobRoutes(app, {
    ...getDefaultJobRouteServiceDeps(),
    settings,
    checkApiKey,
    parseAdminString,
    parseAdminLimit,
    parseAdminOffset,
    retryJob: deps.retryJob,
    approveJob: deps.approveJob,
    approveJobsBatch: deps.approveJobsBatch,
    retryJobsBatch: deps.retryJobsBatch,
    getJob: deps.getJob,
    listJobs: deps.listJobs,
    exportJobsCsv: deps.exportJobsCsv,
  });

  registerBilibiliAdminRoutes(app, {
    ...getDefaultBilibiliAdminRouteServiceDeps(),
    settings,
    checkApiKey,
    parseAdminBoolean,
    parseAdminLimit,
    parseAdminOffset,
    getBilibiliStatus: deps.getBilibiliStatus,
    listBilibiliVideos: deps.listBilibiliVideos,
    addBilibiliVideo: deps.addBilibiliVideo,
    normalizeBilibiliStatusPayload,
    normalizeBilibiliVideoRecord,
  });

  registerCompanionRoutes(app, {
    settings,
    checkApiKey,
    getCompanionState: deps.getCompanionState,
    getCompanionStateV2: deps.getCompanionStateV2Compat,
    recordCompanionAction: deps.recordCompanionAction,
  });

  registerAdminStaticRoutes(app);
}
