/**
 * Database query services barrel using Prisma Client.
 * Split by domain responsibility into core, admin, and bilibili modules (ISS-008)
 * while preserving the public module contract for callers and test mocks.
 */

export {
  getCommentByCanonicalId,
  createReplyJob,
  getRoleCardByKey,
  getActiveRoleCard,
  searchKnowledge,
  getUserState,
  updateUserState,
  getPublishLogByCanonicalId,
  createPublishLog,
  createComment,
  getReplyJobsByStatus,
  updateReplyJobStatus,
  getReplyJobById,
} from './db-queries-core.js';

export {
  listComments,
  listReplyJobs,
  listPublishLogs,
  countAuditLogs,
  listAuditLogs,
  countComments,
  countReplyJobs,
  listCommentDatesSince,
  listJobDatesStatusSince,
  countReplyJobsByStatus,
  countObservabilityEventsBySubclass,
  countAuditLogsSince,
} from './db-queries-admin.js';

export {
  getBilibiliVideoById,
  updateBilibiliVideoPollEnabled,
  deleteBilibiliVideo,
  countCommentsByVideoId,
  listBilibiliCredentials,
  countBilibiliCredentials,
  getBilibiliCredentialById,
  createBilibiliCredential,
  activateBilibiliCredential,
  deleteBilibiliCredential,
} from './db-queries-bilibili.js';

// Export Prisma client for direct access if needed
export { getPrisma as prisma } from '../lib/prisma.js';
