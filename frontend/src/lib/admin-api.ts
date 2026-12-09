import { downloadFile, requestJson } from './api-client'
import type {
  Job,
  MemorySpaceView as MemorySpace,
  MemoryItemView as MemoryItem,
  BilibiliVideoView as BilibiliVideo,
  BilibiliCredentialView as BilibiliCredential,
  RoleCardView as RoleCard,
  PlatformConnection,
} from './contracts.generated'

// 单一真源: 业务实体类型来自 contracts.generated.ts (由后端 contracts.ts 生成)。
// 保留原导出名以兼容现有页面/组件的 import。
export type {
  Job,
  BilibiliVideo,
  BilibiliCredential,
  RoleCard,
  MemorySpace,
  MemoryItem,
  PlatformConnection,
}

function qs(params: Record<string, unknown>): string {
  const sp = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) {
    if (v != null && v !== '') sp.set(k, String(v))
  }
  const s = sp.toString()
  return s ? `?${s}` : ''
}

export function createAdminApi() {
  return {
    getOverview() {
      return requestJson<Record<string, unknown>>('/api/admin/overview')
    },
    getMetricsOverview() {
      return requestJson('/api/admin/metrics/overview')
    },
    getPetOverview() {
      return requestJson('/api/admin/pet/overview')
    },
    recordPetAction(action: string, note: string) {
      return requestJson('/api/admin/pet/actions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, note }),
      })
    },
    getPlatformConnections() {
      return requestJson<{ ok?: boolean; items: PlatformConnection[] }>('/api/admin/platforms')
    },
    setPlatformConnectionControl(platform: string, enabled: boolean) {
      return requestJson(`/api/admin/platforms/${encodeURIComponent(platform)}/control`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled }),
      })
    },
    getObservabilitySummary({ windowMinutes, window_minutes }: { windowMinutes?: number; window_minutes?: number } = {}) {
      return requestJson<Record<string, unknown>>(`/api/admin/observability/summary${qs({ window_minutes: windowMinutes ?? window_minutes })}`)
    },
    getJobs({ status, limit }: { status?: string; limit?: number } = {}) {
      return requestJson<{ items: Job[] }>(`/api/admin/jobs${qs({ status, limit })}`)
    },
    getJob(jobId: string) {
      return requestJson(`/api/jobs/${encodeURIComponent(jobId)}`)
    },
    approveJob(jobId: string) {
      return requestJson(`/api/jobs/${encodeURIComponent(jobId)}/approve`, { method: 'POST' })
    },
    retryJob(jobId: string, body = {}) {
      return requestJson(`/api/jobs/${encodeURIComponent(jobId)}/retry`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
    },
    getGatewayLogs({ limit }: { limit?: number } = {}) {
      return requestJson<{ items?: unknown[]; total?: number }>(`/api/admin/gateway/logs${qs({ limit })}`)
    },
    getAuditSummary({ days }: { days?: number } = {}) {
      return requestJson<Record<string, unknown>>(`/api/admin/audit/summary${qs({ days })}`)
    },
    getMemorySpaces() {
      return requestJson<{ items: MemorySpace[] }>('/api/admin/memory/spaces')
    },
    getMemorySpaceItems(spaceId: number) {
      return requestJson<{ items: MemoryItem[] }>(`/api/admin/memory/items${qs({ space_id: spaceId })}`)
    },
    createMemorySpace(data: { space_key: string; space_type: string; title: string; summary?: string }) {
      return requestJson('/api/admin/memory/spaces', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
      })
    },
    upsertMemoryItem(data: { space_id: number; item_key: string; content: string; content_type: string; source: string }) {
      return requestJson('/api/admin/memory/items', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
      })
    },
    deleteMemoryItem(spaceId: number, itemId: number) {
      return requestJson(`/api/admin/memory/items/${encodeURIComponent(itemId)}${qs({ space_id: spaceId })}`, {
        method: 'DELETE',
      })
    },
    // Bilibili APIs
    getBilibiliStatus() {
      return requestJson('/api/admin/bilibili/status')
    },
    getBilibiliVideos(params?: { limit?: number; offset?: number; poll_enabled?: boolean }) {
      return requestJson<{ items: BilibiliVideo[]; total: number }>(`/api/admin/bilibili/videos${qs(params ?? {})}`)
    },
    getBilibiliCredentials() {
      return requestJson<{ items: BilibiliCredential[] }>('/api/admin/bilibili/credentials')
    },
    addBilibiliVideo(data: { bvid: string; title?: string } | string) {
      const body = typeof data === 'string' ? { bvid: data } : data
      return requestJson('/api/admin/bilibili/videos', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
    },
    toggleBilibiliVideoPoll(videoId: number | string, enabled?: boolean) {
      const body = enabled === undefined ? {} : { poll_enabled: enabled }
      return requestJson(`/api/admin/bilibili/videos/${encodeURIComponent(videoId)}/toggle-poll`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
    },
    syncBilibiliVideo(videoId: number | string) {
      return requestJson(`/api/admin/bilibili/videos/${encodeURIComponent(videoId)}/sync`, { method: 'POST' })
    },
    deleteBilibiliVideo(videoId: number | string) {
      return requestJson(`/api/admin/bilibili/videos/${encodeURIComponent(videoId)}`, { method: 'DELETE' })
    },
    triggerBilibiliPoll() {
      return requestJson('/api/admin/bilibili/poll', { method: 'POST' })
    },
    addBilibiliCredential(data: { name: string; cookie?: string; sessdata?: string; bili_jct?: string; buvid3?: string; buvid4?: string; expires_at?: string }) {
      return requestJson('/api/admin/bilibili/credentials', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
      })
    },
    activateBilibiliCredential(credentialId: number | string) {
      return requestJson(`/api/admin/bilibili/credentials/${encodeURIComponent(credentialId)}/activate`, { method: 'POST' })
    },
    deleteBilibiliCredential(credentialId: number | string) {
      return requestJson(`/api/admin/bilibili/credentials/${encodeURIComponent(credentialId)}`, { method: 'DELETE' })
    },
    // Role Cards APIs
    getRoleCards(params?: { limit?: number }) {
      return requestJson<{ items: RoleCard[] }>(`/api/admin/role-cards${qs(params ?? {})}`)
    },
    createRoleCard(data: Record<string, unknown>) {
      return requestJson('/api/admin/role-cards', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
      })
    },
    updateRoleCard(cardKey: number | string, data: Record<string, unknown>) {
      return requestJson(`/api/admin/role-cards/${encodeURIComponent(cardKey)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
      })
    },
    activateRoleCard(cardKey: number | string) {
      return requestJson(`/api/admin/role-cards/${encodeURIComponent(cardKey)}/activate`, { method: 'POST' })
    },
    disableRoleCard(cardKey: number | string) {
      return requestJson(`/api/admin/role-cards/${encodeURIComponent(cardKey)}/disable`, { method: 'POST' })
    },
    // Jobs batch operations
    batchApprove(jobIds: string[]) {
      return requestJson('/api/jobs/approve-batch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ job_ids: jobIds }),
      })
    },
    batchRetry(jobIds: string[]) {
      return requestJson('/api/jobs/retry-batch', {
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
      return requestJson('/readiness')
    },
  }
}
