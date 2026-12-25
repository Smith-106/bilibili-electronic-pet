import { downloadFile, requestJson } from './api-client'
import type {
  AdminAuditLogItem,
  AdminAuditLogsResponse,
  AdminAuditSummaryResponse,
  AdminBatchActionItemResult,
  AdminBatchActionResponse,
  AdminBilibiliCredential,
  AdminBilibiliCredentialsResponse,
  AdminBilibiliStatusResponse,
  AdminBilibiliVideosResponse,
  AdminCommentDetailResponse,
  AdminCommentRecord,
  AdminCommentsListResponse,
  AdminDailyMetricsResponse,
  AdminGatewayLogItem,
  AdminGatewayLogsListResponse,
  AdminJobDetailResponse,
  AdminJobItem,
  AdminJobsListResponse,
  AdminKnowledgeItemResponse,
  AdminKnowledgeListResponse,
  AdminMemoryGrantItemResponse,
  AdminMemoryGrantsResponse,
  AdminMemoryIdentityLinkItemResponse,
  AdminMemoryIdentityLinksResponse,
  AdminMemoryItemResponse,
  AdminMemoryItemsResponse,
  AdminMemorySpaceItemResponse,
  AdminMemorySpacesResponse,
  AdminMetricsOverviewResponse,
  AdminObservabilitySummary,
  AdminObservabilitySummaryResponse,
  AdminOverviewResponse,
  AdminPetActionResponse,
  AdminPetOverviewResponse,
  AdminPlatformControlResponse,
  AdminPlatformsResponse,
  AdminRoleCardItemResponse,
  AdminRoleCardsResponse,
  AuditLog,
  AuditLogSummary,
  BilibiliCredentialView as BilibiliCredential,
  BilibiliDiagnostics,
  BilibiliVideoView as BilibiliVideo,
  CompanionActionEnvelope,
  CompanionInteraction,
  CompanionInteractionKind,
  CompanionState,
  CompanionStateV2,
  DailyMetricPoint,
  GatewayPublishLog,
  IdentityLink,
  Job,
  KnowledgeDocument,
  KnowledgeEntry,
  MemoryGrant,
  MemoryIdentityLink,
  MemoryItemView as MemoryItem,
  MemorySpaceView as MemorySpace,
  PetActionName,
  PetCoreStateSnapshot,
  PetNeedSnapshot,
  PetOverview,
  PetProactiveSignal,
  PetProfile,
  PetProgressState,
  PetRelationshipState,
  PlatformCapabilityDescriptor,
  PlatformCapabilityStatus,
  PlatformConnection,
  PlatformName,
  ReadinessStatusResponse,
  ReplyJob,
  RoleCardValue,
  RoleCardView as RoleCard,
  RoleProfileResponse,
  StyleProfileResponse,
} from './contracts.generated'

// 单一真源: 业务实体类型来自 contracts.generated.ts (由后端 domain/contracts + server/contracts.ts 生成)。
// 保留原导出名以兼容现有页面/组件的 import，同时导出全部 14 类 Admin 契约供新页面消费。
export type {
  AdminAuditLogItem,
  AdminAuditLogsResponse,
  AdminAuditSummaryResponse,
  AdminBatchActionItemResult,
  AdminBatchActionResponse,
  AdminBilibiliCredential,
  AdminBilibiliCredentialsResponse,
  AdminBilibiliStatusResponse,
  AdminBilibiliVideosResponse,
  AdminCommentDetailResponse,
  AdminCommentRecord,
  AdminCommentsListResponse,
  AdminDailyMetricsResponse,
  AdminGatewayLogItem,
  AdminGatewayLogsListResponse,
  AdminJobDetailResponse,
  AdminJobItem,
  AdminJobsListResponse,
  AdminKnowledgeItemResponse,
  AdminKnowledgeListResponse,
  AdminMemoryGrantItemResponse,
  AdminMemoryGrantsResponse,
  AdminMemoryIdentityLinkItemResponse,
  AdminMemoryIdentityLinksResponse,
  AdminMemoryItemResponse,
  AdminMemoryItemsResponse,
  AdminMemorySpaceItemResponse,
  AdminMemorySpacesResponse,
  AdminMetricsOverviewResponse,
  AdminObservabilitySummary,
  AdminObservabilitySummaryResponse,
  AdminOverviewResponse,
  AdminPetActionResponse,
  AdminPetOverviewResponse,
  AdminPlatformControlResponse,
  AdminPlatformsResponse,
  AdminRoleCardItemResponse,
  AdminRoleCardsResponse,
  AuditLog,
  AuditLogSummary,
  BilibiliCredential,
  BilibiliDiagnostics,
  BilibiliVideo,
  CompanionActionEnvelope,
  CompanionInteraction,
  CompanionInteractionKind,
  CompanionState,
  CompanionStateV2,
  DailyMetricPoint,
  GatewayPublishLog,
  IdentityLink,
  Job,
  KnowledgeDocument,
  KnowledgeEntry,
  MemoryGrant,
  MemoryIdentityLink,
  MemoryItem,
  MemorySpace,
  PetActionName,
  PetCoreStateSnapshot,
  PetNeedSnapshot,
  PetOverview,
  PetProactiveSignal,
  PetProfile,
  PetProgressState,
  PetRelationshipState,
  PlatformCapabilityDescriptor,
  PlatformCapabilityStatus,
  PlatformConnection,
  PlatformName,
  ReadinessStatusResponse,
  ReplyJob,
  RoleCard,
  RoleCardValue,
  RoleProfileResponse,
  StyleProfileResponse,
}

function qs(params: Record<string, unknown>): string {
  const sp = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) {
    if (v != null && v !== '') sp.set(k, String(v))
  }
  const s = sp.toString()
  return s ? `?${s}` : ''
}

function emptyJsonPostOptions(): RequestInit {
  return {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  }
}

export function logoutAdminSession() {
  return requestJson<{ ok?: boolean; revoked?: boolean }>(
    '/api/admin/session/logout',
    emptyJsonPostOptions(),
  )
}

export function createAdminApi() {
  return {
    logoutAdminSession() {
      return logoutAdminSession()
    },
    getOverview() {
      return requestJson<AdminOverviewResponse>('/api/admin/overview')
    },
    getMetricsOverview() {
      return requestJson<AdminMetricsOverviewResponse>('/api/admin/metrics/overview')
    },
    getDailyMetrics({ days }: { days?: number } = {}) {
      return requestJson<AdminDailyMetricsResponse>(`/api/metrics/daily${qs({ days })}`)
    },
    getPetOverview() {
      return requestJson<AdminPetOverviewResponse>('/api/admin/pet/overview')
    },
    recordPetAction(action: PetActionName | string, note: string) {
      return requestJson<AdminPetActionResponse>('/api/admin/pet/actions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, note }),
      })
    },
    getPlatformConnections() {
      return requestJson<AdminPlatformsResponse>('/api/admin/platforms')
    },
    setPlatformConnectionControl(platform: PlatformName | string, enabled: boolean) {
      return requestJson<AdminPlatformControlResponse>(
        `/api/admin/platforms/${encodeURIComponent(platform)}/control`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ enabled }),
        },
      )
    },
    getObservabilitySummary({ windowMinutes, window_minutes }: { windowMinutes?: number; window_minutes?: number } = {}) {
      return requestJson<AdminObservabilitySummaryResponse>(
        `/api/admin/observability/summary${qs({ window_minutes: windowMinutes ?? window_minutes })}`,
      )
    },
    getJobs({ status, limit, offset }: { status?: string; limit?: number; offset?: number } = {}) {
      return requestJson<AdminJobsListResponse>(`/api/admin/jobs${qs({ status, limit, offset })}`)
    },
    getJob(jobId: string | number) {
      return requestJson<AdminJobDetailResponse>(`/api/jobs/${encodeURIComponent(String(jobId))}`)
    },
    approveJob(jobId: string | number) {
      return requestJson<Record<string, unknown>>(
        `/api/jobs/${encodeURIComponent(String(jobId))}/approve`,
        emptyJsonPostOptions(),
      )
    },
    retryJob(jobId: string | number, body: Record<string, unknown> = {}) {
      return requestJson<Record<string, unknown>>(`/api/jobs/${encodeURIComponent(String(jobId))}/retry`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
    },
    getGatewayLogs({ limit, status, source }: { limit?: number; status?: string; source?: string } = {}) {
      return requestJson<AdminGatewayLogsListResponse>(
        `/api/admin/gateway/logs${qs({ limit, status, source })}`,
      )
    },
    getAuditSummary({ days }: { days?: number } = {}) {
      return requestJson<AdminAuditSummaryResponse>(`/api/admin/audit/summary${qs({ days })}`)
    },
    getAuditLogs({
      limit,
      action,
      ok,
      trace_id,
    }: { limit?: number; action?: string; ok?: boolean; trace_id?: string } = {}) {
      return requestJson<AdminAuditLogsResponse>(
        `/api/audit-logs${qs({ limit, action, ok, trace_id })}`,
      )
    },
    exportAuditLogsCsv(filters: { limit?: number; action?: string; ok?: boolean; trace_id?: string } = {}) {
      return downloadFile(`/export/audit-logs.csv${qs(filters)}`, 'audit-logs.csv')
    },
    // Knowledge Base APIs
    getKnowledgeEntries({ includeDisabled }: { includeDisabled?: boolean } = {}) {
      return requestJson<AdminKnowledgeListResponse>(
        `/api/admin/knowledge${qs({ include_disabled: includeDisabled })}`,
      )
    },
    createKnowledgeEntry(data: { category: string; title: string; content: string; enabled?: boolean }) {
      return requestJson<AdminKnowledgeItemResponse>('/api/admin/knowledge', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
      })
    },
    disableKnowledgeEntry(entryId: number | string) {
      return requestJson<AdminKnowledgeItemResponse>(
        `/api/admin/knowledge/${encodeURIComponent(String(entryId))}/disable`,
        emptyJsonPostOptions(),
      )
    },
    // Style & Role Profiles APIs
    getStyleProfile() {
      return requestJson<StyleProfileResponse>('/api/admin/style-profile')
    },
    setStyleProfile(styleProfile: string) {
      return requestJson<StyleProfileResponse>('/api/admin/style-profile', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ style_profile: styleProfile }),
      })
    },
    getRoleProfile() {
      return requestJson<RoleProfileResponse>('/api/admin/role-profile')
    },
    setRoleProfile(roleProfile: string) {
      return requestJson<RoleProfileResponse>('/api/admin/role-profile', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ role_profile: roleProfile }),
      })
    },
    // Memory APIs
    getMemorySpaces() {
      return requestJson<AdminMemorySpacesResponse>('/api/admin/memory/spaces')
    },
    getMemorySpaceItems(spaceId: number) {
      return requestJson<AdminMemoryItemsResponse>(`/api/admin/memory/items${qs({ space_id: spaceId })}`)
    },
    createMemorySpace(data: { space_key: string; space_type: string; title: string; summary?: string }) {
      return requestJson<AdminMemorySpaceItemResponse>('/api/admin/memory/spaces', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
      })
    },
    upsertMemoryItem(data: { space_id: number; item_key: string; content: string; content_type: string; source: string }) {
      return requestJson<AdminMemoryItemResponse>('/api/admin/memory/items', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
      })
    },
    deleteMemoryItem(spaceId: number, itemId: number) {
      return requestJson<{ ok: boolean; deleted?: boolean }>(
        `/api/admin/memory/items/${encodeURIComponent(itemId)}${qs({ space_id: spaceId })}`,
        { method: 'DELETE' },
      )
    },
    getMemoryGrants(params: { space_id?: number; subject_type?: string; subject_id?: string } = {}) {
      return requestJson<AdminMemoryGrantsResponse>(`/api/admin/memory/grants${qs(params)}`)
    },
    grantMemorySpaceAccess(data: {
      space_id: number
      subject_type: string
      subject_id: string
      access_level: string
    }) {
      return requestJson<AdminMemoryGrantItemResponse>('/api/admin/memory/grants', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
      })
    },
    revokeMemoryGrant(grantId: number | string, spaceId?: number) {
      const path =
        spaceId != null
          ? `/api/admin/memory/spaces/${encodeURIComponent(String(spaceId))}/grants/${encodeURIComponent(String(grantId))}`
          : `/api/admin/memory/grants/${encodeURIComponent(String(grantId))}`
      return requestJson<{ ok: boolean; deleted?: boolean }>(path, { method: 'DELETE' })
    },
    getMemoryIdentityLinks(params: {
      subject_type?: string
      subject_id?: string
      platform?: string
      external_id?: string
    } = {}) {
      return requestJson<AdminMemoryIdentityLinksResponse>(`/api/admin/memory/identity-links${qs(params)}`)
    },
    linkMemoryIdentity(data: {
      subject_type: string
      subject_id: string
      platform: string
      external_id: string
      display_name?: string
    }) {
      return requestJson<AdminMemoryIdentityLinkItemResponse>('/api/admin/memory/identity-links', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
      })
    },
    // Comments Query APIs
    getComments(params: {
      limit?: number
      offset?: number
      platform?: string
      video_id?: string
      user_id?: string
      q?: string
    } = {}) {
      return requestJson<AdminCommentsListResponse>(`/comments${qs(params)}`)
    },
    getComment(commentId: string | number) {
      return requestJson<AdminCommentDetailResponse>(`/api/comments/${encodeURIComponent(String(commentId))}`)
    },
    // Bilibili APIs
    getBilibiliStatus() {
      return requestJson<AdminBilibiliStatusResponse>('/api/admin/bilibili/status')
    },
    getBilibiliVideos(params?: { limit?: number; offset?: number; poll_enabled?: boolean }) {
      return requestJson<{ ok?: boolean; items: BilibiliVideo[]; total: number }>(
        `/api/admin/bilibili/videos${qs(params ?? {})}`,
      )
    },
    getBilibiliCredentials() {
      return requestJson<{ ok?: boolean; items: BilibiliCredential[] }>('/api/admin/bilibili/credentials')
    },
    addBilibiliVideo(data: { bvid: string; title?: string } | string) {
      const body = typeof data === 'string' ? { bvid: data } : data
      return requestJson<{ ok: boolean; item?: BilibiliVideo }>('/api/admin/bilibili/videos', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
    },
    toggleBilibiliVideoPoll(videoId: number | string, enabled?: boolean) {
      const body = enabled === undefined ? {} : { poll_enabled: enabled }
      return requestJson<{ ok: boolean; item?: BilibiliVideo }>(
        `/api/admin/bilibili/videos/${encodeURIComponent(videoId)}/toggle-poll`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        },
      )
    },
    syncBilibiliVideo(videoId: number | string) {
      return requestJson<Record<string, unknown>>(
        `/api/admin/bilibili/videos/${encodeURIComponent(videoId)}/sync`,
        emptyJsonPostOptions(),
      )
    },
    deleteBilibiliVideo(videoId: number | string) {
      return requestJson<{ ok: boolean }>(`/api/admin/bilibili/videos/${encodeURIComponent(videoId)}`, {
        method: 'DELETE',
      })
    },
    triggerBilibiliPoll() {
      return requestJson<Record<string, unknown>>('/api/admin/bilibili/poll', emptyJsonPostOptions())
    },
    addBilibiliCredential(data: {
      name: string
      cookie?: string
      sessdata?: string
      bili_jct?: string
      buvid3?: string
      buvid4?: string
      expires_at?: string
    }) {
      return requestJson<{ ok: boolean; item?: BilibiliCredential }>('/api/admin/bilibili/credentials', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
      })
    },
    activateBilibiliCredential(credentialId: number | string) {
      return requestJson<{ ok: boolean; item?: BilibiliCredential }>(
        `/api/admin/bilibili/credentials/${encodeURIComponent(credentialId)}/activate`,
        emptyJsonPostOptions(),
      )
    },
    deleteBilibiliCredential(credentialId: number | string) {
      return requestJson<{ ok: boolean }>(
        `/api/admin/bilibili/credentials/${encodeURIComponent(credentialId)}`,
        { method: 'DELETE' },
      )
    },
    // Role Cards APIs
    getRoleCards(params?: { limit?: number }) {
      return requestJson<{ ok?: boolean; active_role_card_key?: string | null; items: RoleCard[] }>(
        `/api/admin/role-cards${qs(params ?? {})}`,
      )
    },
    createRoleCard(data: Record<string, unknown>) {
      return requestJson<AdminRoleCardItemResponse>('/api/admin/role-cards', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
      })
    },
    updateRoleCard(cardKey: number | string, data: Record<string, unknown>) {
      return requestJson<AdminRoleCardItemResponse>(`/api/admin/role-cards/${encodeURIComponent(cardKey)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
      })
    },
    activateRoleCard(cardKey: number | string) {
      return requestJson<AdminRoleCardItemResponse>(
        `/api/admin/role-cards/${encodeURIComponent(cardKey)}/activate`,
        emptyJsonPostOptions(),
      )
    },
    disableRoleCard(cardKey: number | string) {
      return requestJson<AdminRoleCardItemResponse>(
        `/api/admin/role-cards/${encodeURIComponent(cardKey)}/disable`,
        emptyJsonPostOptions(),
      )
    },
    // Jobs batch operations
    batchApprove(jobIds: Array<string | number>) {
      return requestJson<AdminBatchActionResponse>('/api/jobs/approve-batch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ job_ids: jobIds }),
      })
    },
    batchRetry(jobIds: Array<string | number>) {
      return requestJson<AdminBatchActionResponse>('/api/jobs/retry-batch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ job_ids: jobIds }),
      })
    },
    exportJobsCsv(filters: { status?: string; limit?: number } = {}) {
      return downloadFile(`/export/jobs.csv${qs(filters)}`, 'jobs.csv')
    },
    // Readiness
    getReadinessStatus() {
      return requestJson<ReadinessStatusResponse>('/readiness')
    },
  }
}
