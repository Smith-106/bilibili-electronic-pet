/**
 * Barrel re-export for server normalizers (W2-02 decomposition).
 * Preserves 100% of existing symbol exports for callers and `__mainTesting`.
 */

export {
  getGroupCount,
  hasText,
  isNonEmptyString,
  isProductionRuntime,
  normalizeIsoTimestamp,
  normalizeNullableIsoTimestamp,
  parseAdminBoolean,
  parseAdminLimit,
  parseAdminOffset,
  parseAdminString,
  parseBoolean,
  parseInteger,
  parseJsonRecord,
  stableStringify,
  startCase,
} from './normalizers-primitives.js';

export {
  REVIEWABLE_JOB_STATUSES,
  buildAdminJobStatusWhere,
  buildCompanionInteraction,
  extractRiskFlagLabels,
  maskBilibiliBuvid3,
  normalizeAdminAuditSummaryPayload,
  normalizeAdminJobListItem,
  normalizeAdminJobStatus,
  normalizeAdminOverviewPayload,
  normalizeBilibiliStatusPayload,
  normalizeBilibiliVideoRecord,
  normalizeCompanionInteractionKind,
  normalizeRoleCardInputValue,
  normalizeRoleCardRecord,
  normalizeRoleProfilePayload,
  normalizeStyleProfilePayload,
  parseRoleCardValue,
  serializeRoleCardValue,
} from './normalizers-domain.js';
