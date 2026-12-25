import type { PlatformName, RuntimeSettings } from './contracts.js';
import type { PublishLogStore, ServerDependencies } from './dependencies-types.js';

export type DefaultServerDependenciesInput = {
  buildSettings: () => RuntimeSettings;
  createLogStore: () => PublishLogStore;
  checkDatabaseConnection: ServerDependencies['checkDatabaseConnection'];
  checkRedisConnection: ServerDependencies['checkRedisConnection'];
  probeBilibiliAuth: ServerDependencies['probeBilibiliAuth'];
  buildBilibiliDiagnostics: (
    settings: RuntimeSettings,
    probeBilibiliAuth: ServerDependencies['probeBilibiliAuth'],
  ) => ReturnType<ServerDependencies['buildBilibiliDiagnostics']>;
  verifyPayloadSignature: ServerDependencies['verifyPayloadSignature'];
  normalizePublishFailureReason: ServerDependencies['normalizePublishFailureReason'];
  isPlatformEnabled: ServerDependencies['isPlatformEnabled'];
  getPlatformPublishSource: ServerDependencies['getPlatformPublishSource'];
  createTraceId: ServerDependencies['createTraceId'];
  getAdminOverview: ServerDependencies['getAdminOverview'];
  listAdminJobs: ServerDependencies['listAdminJobs'];
  listAdminGatewayLogs: ServerDependencies['listAdminGatewayLogs'];
  summarizeAdminAuditLogs: ServerDependencies['summarizeAdminAuditLogs'];
  listKnowledgeEntries: ServerDependencies['listKnowledgeEntries'];
  createKnowledgeEntry: ServerDependencies['createKnowledgeEntry'];
  disableKnowledgeEntry: ServerDependencies['disableKnowledgeEntry'];
  listMemorySpaces: ServerDependencies['listMemorySpaces'];
  createMemorySpace: ServerDependencies['createMemorySpace'];
  listMemoryItems: ServerDependencies['listMemoryItems'];
  upsertMemoryItem: ServerDependencies['upsertMemoryItem'];
  deleteMemoryItem?: ServerDependencies['deleteMemoryItem'];
  listMemoryGrants: ServerDependencies['listMemoryGrants'];
  grantMemorySpaceAccess: ServerDependencies['grantMemorySpaceAccess'];
  listMemoryIdentityLinks: ServerDependencies['listMemoryIdentityLinks'];
  linkMemoryIdentity: ServerDependencies['linkMemoryIdentity'];
  getStyleProfile: ServerDependencies['getStyleProfile'];
  setStyleProfile: ServerDependencies['setStyleProfile'];
  getRoleProfile: ServerDependencies['getRoleProfile'];
  setRoleProfile: ServerDependencies['setRoleProfile'];
  listRoleCards: ServerDependencies['listRoleCards'];
  createRoleCard: ServerDependencies['createRoleCard'];
  updateRoleCard: ServerDependencies['updateRoleCard'];
  disableRoleCard: ServerDependencies['disableRoleCard'];
  activateRoleCard: ServerDependencies['activateRoleCard'];
  getObservabilitySummary: ServerDependencies['getObservabilitySummary'];
  ingestCommentEvent: ServerDependencies['ingestCommentEvent'];
  retryJob: ServerDependencies['retryJob'];
  approveJob: ServerDependencies['approveJob'];
  approveJobsBatch: ServerDependencies['approveJobsBatch'];
  retryJobsBatch: ServerDependencies['retryJobsBatch'];
  getComment: ServerDependencies['getComment'];
  getJob: ServerDependencies['getJob'];
  listJobs: ServerDependencies['listJobs'];
  exportJobsCsv: ServerDependencies['exportJobsCsv'];
  getBilibiliStatus: (input: {
    settings: RuntimeSettings;
    buildBilibiliDiagnostics: ServerDependencies['buildBilibiliDiagnostics'];
  }) => ReturnType<ServerDependencies['getBilibiliStatus']>;
  listBilibiliVideos: ServerDependencies['listBilibiliVideos'];
  addBilibiliVideo: ServerDependencies['addBilibiliVideo'];
  getCompanionState: ServerDependencies['getCompanionState'];
  getCompanionStateV2: ServerDependencies['getCompanionStateV2'];
  recordCompanionAction: ServerDependencies['recordCompanionAction'];
  listPlatformConnections: (settings: RuntimeSettings) => ReturnType<ServerDependencies['listPlatformConnections']>;
  updatePlatformConnectionControl: (
    settings: RuntimeSettings,
    input: { platform: PlatformName; enabled: boolean },
  ) => ReturnType<ServerDependencies['updatePlatformConnectionControl']>;
};

export function buildDefaultServerDependencies(input: DefaultServerDependenciesInput): ServerDependencies {
  const settings = input.buildSettings();
  const logStore = input.createLogStore();
  const buildBilibiliDiagnostics = () => input.buildBilibiliDiagnostics(settings, input.probeBilibiliAuth);

  return {
    settings,
    checkDatabaseConnection: () => input.checkDatabaseConnection(),
    checkRedisConnection: () => input.checkRedisConnection(),
    probeBilibiliAuth: (config) => input.probeBilibiliAuth(config),
    buildBilibiliDiagnostics,
    verifyPayloadSignature: input.verifyPayloadSignature,
    reservePublishLog: (reservationInput) => logStore.reserve(reservationInput),
    finalizePublishLog: (finalizeInput) => logStore.finalize(finalizeInput),
    publishGatewayReply: () => ({ published: false, reason: 'not_configured' }),
    publishPlatformReply: () => ({ published: false, reason: 'not_configured' }),
    normalizePublishFailureReason: input.normalizePublishFailureReason,
    isPlatformEnabled: input.isPlatformEnabled,
    getPlatformPublishSource: input.getPlatformPublishSource,
    createTraceId: input.createTraceId,
    getAdminOverview: input.getAdminOverview,
    listAdminJobs: (jobsInput) => input.listAdminJobs(jobsInput),
    listAdminGatewayLogs: (gatewayLogsInput) => input.listAdminGatewayLogs(gatewayLogsInput),
    summarizeAdminAuditLogs: (auditSummaryInput) => input.summarizeAdminAuditLogs(auditSummaryInput),
    listKnowledgeEntries: (knowledgeListInput) => input.listKnowledgeEntries(knowledgeListInput),
    createKnowledgeEntry: (knowledgeCreateInput) => input.createKnowledgeEntry(knowledgeCreateInput),
    disableKnowledgeEntry: (knowledgeDisableInput) => input.disableKnowledgeEntry(knowledgeDisableInput),
    listMemorySpaces: (memorySpaceListInput) => input.listMemorySpaces(memorySpaceListInput),
    createMemorySpace: (memorySpaceCreateInput) => input.createMemorySpace(memorySpaceCreateInput),
    listMemoryItems: (memoryItemListInput) => input.listMemoryItems(memoryItemListInput),
    upsertMemoryItem: (memoryItemInput) => input.upsertMemoryItem(memoryItemInput),
    ...(input.deleteMemoryItem
      ? { deleteMemoryItem: (memoryItemDeleteInput) => input.deleteMemoryItem!(memoryItemDeleteInput) }
      : {}),
    listMemoryGrants: (memoryGrantListInput) => input.listMemoryGrants(memoryGrantListInput),
    grantMemorySpaceAccess: (memoryGrantInput) => input.grantMemorySpaceAccess(memoryGrantInput),
    listMemoryIdentityLinks: (memoryIdentityListInput) => input.listMemoryIdentityLinks(memoryIdentityListInput),
    linkMemoryIdentity: (memoryIdentityInput) => input.linkMemoryIdentity(memoryIdentityInput),
    getStyleProfile: input.getStyleProfile,
    setStyleProfile: (styleProfileInput) => input.setStyleProfile(styleProfileInput),
    getRoleProfile: input.getRoleProfile,
    setRoleProfile: (roleProfileInput) => input.setRoleProfile(roleProfileInput),
    listRoleCards: (roleCardsInput) => input.listRoleCards(roleCardsInput),
    createRoleCard: (roleCardCreateInput) => input.createRoleCard(roleCardCreateInput),
    updateRoleCard: (roleCardUpdateInput) => input.updateRoleCard(roleCardUpdateInput),
    disableRoleCard: (roleCardDisableInput) => input.disableRoleCard(roleCardDisableInput),
    activateRoleCard: (roleCardActivateInput) => input.activateRoleCard(roleCardActivateInput),
    getObservabilitySummary: (observabilityInput) => input.getObservabilitySummary(observabilityInput),
    ingestCommentEvent: (commentEventInput) => input.ingestCommentEvent(commentEventInput),
    retryJob: (retryJobInput) => input.retryJob(retryJobInput),
    approveJob: (approveJobInput) => input.approveJob(approveJobInput),
    approveJobsBatch: (approveJobsBatchInput) => input.approveJobsBatch(approveJobsBatchInput),
    retryJobsBatch: (retryJobsBatchInput) => input.retryJobsBatch(retryJobsBatchInput),
    getComment: (commentInput) => input.getComment(commentInput),
    getJob: (jobInput) => input.getJob(jobInput),
    listJobs: (jobsListInput) => input.listJobs(jobsListInput),
    exportJobsCsv: (exportJobsInput) => input.exportJobsCsv(exportJobsInput),
    getBilibiliStatus: () =>
      input.getBilibiliStatus({
        settings,
        buildBilibiliDiagnostics,
      }),
    listBilibiliVideos: (videosInput) => input.listBilibiliVideos(videosInput),
    addBilibiliVideo: (addVideoInput) => input.addBilibiliVideo(addVideoInput),
    getCompanionState: input.getCompanionState,
    getCompanionStateV2: input.getCompanionStateV2,
    recordCompanionAction: (actionInput) => input.recordCompanionAction(actionInput),
    listPlatformConnections: () => input.listPlatformConnections(settings),
    updatePlatformConnectionControl: (controlInput) => input.updatePlatformConnectionControl(settings, controlInput),
  };
}
