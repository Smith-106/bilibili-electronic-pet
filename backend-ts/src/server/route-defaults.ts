/**
 * Composition-root service bindings for route DI (ISS-002).
 *
 * Centralizes default service/platform bindings inside `server/` so that every
 * route module in `src/routes/**` remains pure DI with zero direct imports from
 * `services/`, `platforms/`, or `lib/prisma`, while keeping partial-deps route
 * unit tests 100% compatible.
 */

import { listPublishingPlatforms } from '../platforms/registry.js';
import { pollAllVideos, pollVideoById } from '../services/bilibili-poller.js';
import { isCompliancePassive } from '../services/compliance-mode.js';
import { encrypt } from '../services/credential-crypto.js';
import {
  activateBilibiliCredential,
  countAuditLogs,
  countAuditLogsSince,
  countBilibiliCredentials,
  countComments,
  countCommentsByVideoId,
  countObservabilityEventsBySubclass,
  countReplyJobs,
  countReplyJobsByStatus,
  createBilibiliCredential,
  deleteBilibiliCredential,
  deleteBilibiliVideo,
  getBilibiliCredentialById,
  getBilibiliVideoById,
  listAuditLogs,
  listBilibiliCredentials,
  listCommentDatesSince,
  listComments,
  listJobDatesStatusSince,
  listPublishLogs,
  listReplyJobs,
  updateBilibiliVideoPollEnabled,
} from '../services/db-queries.js';
import { ensureTraceId, recordObservabilityEvent } from '../services/observability.js';

export type CommentRouteServiceDeps = {
  listComments: typeof listComments;
};

export function getDefaultCommentRouteServiceDeps(): CommentRouteServiceDeps {
  return { listComments };
}

export type JobRouteServiceDeps = {
  listReplyJobs: typeof listReplyJobs;
};

export function getDefaultJobRouteServiceDeps(): JobRouteServiceDeps {
  return { listReplyJobs };
}

export type GatewayPublishRouteServiceDeps = {
  listPublishLogs: typeof listPublishLogs;
  listPublishingPlatforms: typeof listPublishingPlatforms;
  ensureTraceId: typeof ensureTraceId;
  recordObservabilityEvent: typeof recordObservabilityEvent;
};

export function getDefaultGatewayPublishRouteServiceDeps(): GatewayPublishRouteServiceDeps {
  return {
    listPublishLogs,
    listPublishingPlatforms,
    ensureTraceId,
    recordObservabilityEvent,
  };
}

export type AdminReportingRouteServiceDeps = {
  countAuditLogs: typeof countAuditLogs;
  countAuditLogsSince: typeof countAuditLogsSince;
  countComments: typeof countComments;
  countObservabilityEventsBySubclass: typeof countObservabilityEventsBySubclass;
  countReplyJobs: typeof countReplyJobs;
  countReplyJobsByStatus: typeof countReplyJobsByStatus;
  listAuditLogs: typeof listAuditLogs;
  listCommentDatesSince: typeof listCommentDatesSince;
  listJobDatesStatusSince: typeof listJobDatesStatusSince;
};

export function getDefaultAdminReportingRouteServiceDeps(): AdminReportingRouteServiceDeps {
  return {
    countAuditLogs,
    countAuditLogsSince,
    countComments,
    countObservabilityEventsBySubclass,
    countReplyJobs,
    countReplyJobsByStatus,
    listAuditLogs,
    listCommentDatesSince,
    listJobDatesStatusSince,
  };
}

export type BilibiliAdminRouteServiceDeps = {
  activateBilibiliCredential: typeof activateBilibiliCredential;
  countBilibiliCredentials: typeof countBilibiliCredentials;
  countCommentsByVideoId: typeof countCommentsByVideoId;
  createBilibiliCredential: typeof createBilibiliCredential;
  deleteBilibiliCredential: typeof deleteBilibiliCredential;
  deleteBilibiliVideo: typeof deleteBilibiliVideo;
  getBilibiliCredentialById: typeof getBilibiliCredentialById;
  getBilibiliVideoById: typeof getBilibiliVideoById;
  listBilibiliCredentials: typeof listBilibiliCredentials;
  updateBilibiliVideoPollEnabled: typeof updateBilibiliVideoPollEnabled;
  pollAllVideos: typeof pollAllVideos;
  pollVideoById: typeof pollVideoById;
  encrypt: typeof encrypt;
};

export function getDefaultBilibiliAdminRouteServiceDeps(): BilibiliAdminRouteServiceDeps {
  return {
    activateBilibiliCredential,
    countBilibiliCredentials,
    countCommentsByVideoId,
    createBilibiliCredential,
    deleteBilibiliCredential,
    deleteBilibiliVideo,
    getBilibiliCredentialById,
    getBilibiliVideoById,
    listBilibiliCredentials,
    updateBilibiliVideoPollEnabled,
    pollAllVideos,
    pollVideoById,
    encrypt,
  };
}

export type ReadinessRouteServiceDeps = {
  isCompliancePassive: typeof isCompliancePassive;
  ensureTraceId: typeof ensureTraceId;
  recordObservabilityEvent: typeof recordObservabilityEvent;
};

export function getDefaultReadinessRouteServiceDeps(): ReadinessRouteServiceDeps {
  return {
    isCompliancePassive,
    ensureTraceId,
    recordObservabilityEvent,
  };
}
