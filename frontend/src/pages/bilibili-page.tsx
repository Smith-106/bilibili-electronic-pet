import { useState, useRef, useEffect } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { createAdminApi, type BilibiliVideo, type BilibiliCredential } from '@/lib/admin-api'
import { normalizeBooleanFilter, normalizeFilterValue } from '@/lib/utils'
import { StatCard } from '@/components/stat-card'
import { QueryErrorBanner } from '@/components/query-error-banner'
import { CardGridSkeleton } from '@/components/table-skeleton'
import { BilibiliVideosCard } from '@/components/bilibili/bilibili-videos-card'
import { BilibiliCredentialsCard, resolveCredentialExpiry } from '@/components/bilibili/bilibili-credentials-card'
import { Button } from '@/components/ui/button'
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { RefreshCw, Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { toastMutationError } from '@/lib/feedback'

const api = createAdminApi()
const PAGE_SIZE = 10
const BVID_RE = /BV[0-9A-Za-z]{10}/

function fmtToggle(val: unknown, on: string, off: string): string {
  return val ? on : off
}

function fmtDuration(sec: unknown): string {
  if (sec == null || sec === '') return '-'
  const n = Number(sec)
  if (!Number.isFinite(n) || n < 0) return '-'
  if (n < 60) return `${n} 秒`
  if (n < 3600) return `${Math.floor(n / 60)} 分钟`
  return `${(n / 3600).toFixed(1)} 小时`
}

function safeFiniteCount(val: unknown): number {
  const n = Number(val ?? 0)
  return Number.isFinite(n) ? n : 0
}

function extractBvid(raw: string): string {
  const match = raw.match(BVID_RE)
  return match ? match[0] : raw.trim()
}

function parseCookieFields(raw: string): Partial<Record<'sessdata' | 'bili_jct' | 'buvid3' | 'buvid4', string>> | null {
  const normalized = raw.trim().replace(/^cookie\s*:\s*/i, '')
  if (!normalized.includes('=')) return null
  const map: Partial<Record<'sessdata' | 'bili_jct' | 'buvid3' | 'buvid4', string>> = {}
  for (const part of normalized.split(';')) {
    const idx = part.indexOf('=')
    if (idx <= 0) continue
    const key = part.slice(0, idx).trim().toLowerCase()
    const val = part.slice(idx + 1).trim()
    if (!val) continue
    if (key === 'sessdata') map.sessdata = val
    else if (key === 'bili_jct') map.bili_jct = val
    else if (key === 'buvid3') map.buvid3 = val
    else if (key === 'buvid4') map.buvid4 = val
  }
  return Object.keys(map).length > 0 ? map : null
}

function toIsoUtcOrUndefined(localDateTime: string): string | undefined {
  const trimmed = localDateTime.trim()
  if (!trimmed) return undefined
  const parsed = new Date(trimmed)
  if (!Number.isFinite(parsed.getTime())) return undefined
  return parsed.toISOString()
}

function formatMaskedBuvid3(buvid3: unknown): string {
  if (typeof buvid3 !== 'string') return '未配置'
  const trimmed = buvid3.trim()
  if (!trimmed) return '未配置'
  if (trimmed.includes('...') || trimmed.includes('***')) return trimmed
  if (trimmed.length <= 8) return '***'
  return `${trimmed.slice(0, 8)}...`
}

function extractFailedDiagnosticChecks(checks: unknown): string[] {
  if (!checks || typeof checks !== 'object') return []
  const failed: string[] = []
  if (Array.isArray(checks)) {
    for (const entry of checks) {
      if (entry && typeof entry === 'object' && (entry as Record<string, unknown>).passed === false) {
        const rec = entry as Record<string, unknown>
        const label = String(rec.name || rec.key || rec.label || 'check')
        const reason = rec.reason || rec.detail || rec.message
        failed.push(reason ? `${label}: ${String(reason)}` : label)
      }
    }
    return failed
  }
  for (const [key, val] of Object.entries(checks as Record<string, unknown>)) {
    if (val === false) {
      failed.push(key)
    } else if (val && typeof val === 'object' && (val as Record<string, unknown>).passed === false) {
      const rec = val as Record<string, unknown>
      const reason = rec.reason || rec.detail || rec.message
      failed.push(reason ? `${key}: ${String(reason)}` : key)
    }
  }
  return failed
}

function formatOffsetDateTimeLocal(daysAhead: number): string {
  const target = new Date(Date.now() + daysAhead * 86400000)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${target.getFullYear()}-${pad(target.getMonth() + 1)}-${pad(target.getDate())}T${pad(target.getHours())}:${pad(target.getMinutes())}`
}

export function BilibiliPage() {
  const queryClient = useQueryClient()
  const [videoOffset, setVideoOffset] = useState(0)
  const [pollFilter, setPollFilter] = useState('')

  const [bvid, setBvid] = useState('')
  const [credName, setCredName] = useState('')
  const [sessdata, setSessdata] = useState('')
  const [biliJct, setBiliJct] = useState('')
  const [buvid3, setBuvid3] = useState('')
  const [buvid4, setBuvid4] = useState('')
  const [credExpires, setCredExpires] = useState('')
  const [showCredValues, setShowCredValues] = useState(false)
  const [credActiveFilter, setCredActiveFilter] = useState('')
  const [credExpiryFilter, setCredExpiryFilter] = useState('')
  const [deleteTarget, setDeleteTarget] = useState<{ kind: 'video' | 'credential'; id: string } | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const bvidInputRef = useRef<HTMLInputElement>(null)
  const credNameInputRef = useRef<HTMLInputElement>(null)

  const invalidateAll = () =>
    Promise.all(
      (['bili-status', 'bili-videos', 'bili-creds'] as const).map((key) =>
        queryClient.invalidateQueries({ queryKey: [key] }),
      ),
    )

  const {
    data: statusData,
    isLoading: statusLoading,
    isError: statusError,
    error: statusErrorObj,
    isFetching: statusFetching,
    refetch: refetchStatus,
  } = useQuery({
    queryKey: ['bili-status'],
    queryFn: () => api.getBilibiliStatus(),
  })
  const {
    data: videosData,
    isLoading: videosLoading,
    isError: videosError,
    error: videosErrorObj,
    isFetching: videosFetching,
    refetch: refetchVideos,
  } = useQuery({
    queryKey: ['bili-videos', { offset: videoOffset, pollFilter }],
    queryFn: () => api.getBilibiliVideos({
      limit: PAGE_SIZE,
      offset: videoOffset,
      poll_enabled: normalizeBooleanFilter(pollFilter),
    }),
  })
  const {
    data: credsData,
    isLoading: credsLoading,
    isError: credsError,
    error: credsErrorObj,
    isFetching: credsFetching,
    refetch: refetchCreds,
  } = useQuery({
    queryKey: ['bili-creds'],
    queryFn: () => api.getBilibiliCredentials(),
  })

  const addVideoMutation = useMutation({
    mutationFn: (normalizedBvid: string) => api.addBilibiliVideo(normalizedBvid),
    onSuccess: () => { toast.success('添加成功'); setBvid(''); invalidateAll() },
    onError: (err: Error) => toastMutationError(`添加失败：${err.message}。请检查 BVID 格式是否正确（例：BV1xx411c7mD）后重试`),
  })
  const togglePollMutation = useMutation({
    mutationFn: (videoId: string) => api.toggleBilibiliVideoPoll(videoId),
    onSuccess: () => { toast.success('操作成功'); invalidateAll() },
    onError: (err: Error, videoId: string) =>
      toastMutationError(`失败: ${err.message}`, {
        retry: () => togglePollMutation.mutate(videoId),
      }),
  })
  const syncVideoMutation = useMutation({
    mutationFn: (videoId: string) => api.syncBilibiliVideo(videoId),
    onSuccess: () => { toast.success('同步成功'); invalidateAll() },
    onError: (err: Error, videoId: string) =>
      toastMutationError(`同步失败: ${err.message}`, {
        retry: () => syncVideoMutation.mutate(videoId),
      }),
  })
  const deleteVideoMutation = useMutation({
    mutationFn: (videoId: string) => api.deleteBilibiliVideo(videoId),
    onSuccess: () => {
      toast.success('已删除')
      if (videoOffset > 0 && videos.length <= 1) {
        setVideoOffset((prev) => Math.max(0, prev - PAGE_SIZE))
      }
      invalidateAll()
    },
    onError: (err: Error) => toastMutationError(`删除失败: ${err.message}`),
  })
  const triggerPollMutation = useMutation({
    mutationFn: () => api.triggerBilibiliPoll(),
    onSuccess: () => { toast.success('轮询已触发'); invalidateAll() },
    onError: (err: Error) =>
      toastMutationError(`轮询失败: ${err.message}`, {
        retry: () => triggerPollMutation.mutate(),
      }),
  })
  const addCredMutation = useMutation({
    mutationFn: () => api.addBilibiliCredential({
      name: credName.trim(),
      sessdata: sessdata.trim(),
      bili_jct: biliJct.trim(),
      buvid3: buvid3.trim(),
      buvid4: buvid4.trim(),
      expires_at: toIsoUtcOrUndefined(credExpires),
    }),
    onSuccess: () => {
      toast.success('凭证添加成功')
      setCredName(''); setSessdata(''); setBiliJct(''); setBuvid3(''); setBuvid4(''); setCredExpires('')
      invalidateAll()
    },
    onError: (err: Error) => toastMutationError(`凭证添加失败：${err.message}。请检查 SESSDATA 等字段是否完整、未过期`),
  })
  const activateCredMutation = useMutation({
    mutationFn: (id: string) => api.activateBilibiliCredential(id),
    onSuccess: () => { toast.success('已激活'); invalidateAll() },
    onError: (err: Error, id: string) =>
      toastMutationError(`激活失败: ${err.message}`, {
        retry: () => activateCredMutation.mutate(id),
      }),
  })
  const deleteCredMutation = useMutation({
    mutationFn: (id: string) => api.deleteBilibiliCredential(id),
    onSuccess: () => { toast.success('已删除'); invalidateAll() },
    onError: (err: Error) => toastMutationError(`删除失败: ${err.message}`),
  })

  const sd = (statusData as Record<string, unknown>) || {}
  const diag = (sd.diagnostics as Record<string, unknown>) || {}
  const blockingReasons = Array.isArray(diag.blocking_reasons)
    ? diag.blocking_reasons.filter((reason): reason is string => typeof reason === 'string' && reason.trim().length > 0)
    : []
  const failedChecks = extractFailedDiagnosticChecks(diag.checks)
  const config = (sd.config as Record<string, unknown>) || {}
  const totalVideos = safeFiniteCount(sd.video_count)
  const pollEnabledCount = safeFiniteCount((sd.videos as Record<string, unknown>)?.poll_enabled_count)
  const videos = (Array.isArray(videosData?.items) ? videosData.items : []) as BilibiliVideo[]
  const videosTotal = safeFiniteCount(videosData?.total ?? videos.length)
  const erroredVideos = videos.filter((v) => Boolean(v.last_poll_error) || v.last_poll_status === 'error')
  const allCreds = (Array.isArray(credsData?.items) ? credsData.items : []) as BilibiliCredential[]

  // 防止末页数据被删空后停留在空分页，自动回退到有效页
  useEffect(() => {
    if (videosLoading || videoOffset <= 0) return
    if (videos.length === 0) {
      const nextOffset = videosTotal > 0 ? Math.max(0, Math.floor((videosTotal - 1) / PAGE_SIZE) * PAGE_SIZE) : 0
      if (nextOffset !== videoOffset) {
        setVideoOffset(nextOffset)
      }
    }
  }, [videosLoading, videoOffset, videos.length, videosTotal])

  const activeFilter = normalizeFilterValue(credActiveFilter)
  const expiryFilter = normalizeFilterValue(credExpiryFilter)
  const hasActiveCredFilter = Boolean(activeFilter || expiryFilter)
  const hasActivePollFilter = Boolean(normalizeFilterValue(pollFilter))

  const filteredCreds = allCreds.filter((c) => {
    if (activeFilter === 'active' && !(c.is_active || c.active)) return false
    if (activeFilter === 'inactive' && (c.is_active || c.active)) return false
    if (expiryFilter) {
      const exp = resolveCredentialExpiry(c.expires_at)
      if (expiryFilter === 'expired' && exp.label !== '已过期') return false
      if (expiryFilter === 'expiring' && exp.label !== '即将过期') return false
      if (expiryFilter === 'valid' && exp.label !== '有效期内') return false
      if (expiryFilter === 'unset' && exp.label !== '未设置') return false
    }
    return true
  })

  function handleBvidChange(raw: string) {
    const match = raw.match(BVID_RE)
    if (match && raw.includes('bilibili.com')) {
      setBvid(match[0])
      toast.success(`已自动提取 BVID：${match[0]}`)
      return
    }
    setBvid(raw)
  }

  function handlePasteCookieString(raw: string): boolean {
    const parsed = parseCookieFields(raw)
    if (!parsed) return false
    if (parsed.sessdata) setSessdata(parsed.sessdata)
    if (parsed.bili_jct) setBiliJct(parsed.bili_jct)
    if (parsed.buvid3) setBuvid3(parsed.buvid3)
    if (parsed.buvid4) setBuvid4(parsed.buvid4)
    toast.success(`已从 Cookie 字符串自动填入 ${Object.keys(parsed).length} 项凭证字段`)
    return true
  }

  function handleSessdataChange(raw: string) {
    if (/^cookie\s*:/i.test(raw.trim())) {
      const parsed = parseCookieFields(raw)
      if (parsed) {
        if (parsed.sessdata) setSessdata(parsed.sessdata)
        if (parsed.bili_jct) setBiliJct(parsed.bili_jct)
        if (parsed.buvid3) setBuvid3(parsed.buvid3)
        if (parsed.buvid4) setBuvid4(parsed.buvid4)
        toast.success(`已从 Cookie 字符串自动填入 ${Object.keys(parsed).length} 项凭证字段`)
        return
      }
    }
    setSessdata(raw)
  }

  function handleAddVideo() {
    if (addVideoMutation.isPending) return
    const normalized = extractBvid(bvid)
    if (!normalized) { toast.warning('请输入 BVID'); return }
    if (normalized !== bvid) setBvid(normalized)
    addVideoMutation.mutate(normalized)
  }

  function handleAddCred() {
    if (addCredMutation.isPending) return
    if (!credName.trim()) { toast.warning('名称不能为空'); return }
    if (credExpires.trim() && !toIsoUtcOrUndefined(credExpires)) {
      toast.warning('过期时间格式无效，请重新选择')
      return
    }
    addCredMutation.mutate()
  }

  function confirmDelete() {
    if (!deleteTarget) return
    if (deleteTarget.kind === 'video') deleteVideoMutation.mutate(deleteTarget.id)
    else deleteCredMutation.mutate(deleteTarget.id)
    setDeleteTarget(null)
  }

  const anyFetching = refreshing || statusFetching || videosFetching || credsFetching

  async function handleRefresh() {
    setRefreshing(true)
    try {
      await invalidateAll()
    } finally {
      setRefreshing(false)
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold tracking-tight">B站集成</h1>
        <Button variant="outline" onClick={() => void handleRefresh()} disabled={refreshing} aria-busy={anyFetching}>
          <RefreshCw className={`mr-2 h-4 w-4 ${anyFetching ? 'animate-spin' : ''}`} aria-hidden="true" />
          刷新状态
        </Button>
      </div>

      {statusError && (
        <QueryErrorBanner
          title="B 站集成状态加载失败"
          error={statusErrorObj}
          onRetry={() => void refetchStatus()}
          retrying={statusFetching}
        />
      )}

      {statusLoading ? (
        <CardGridSkeleton count={6} />
      ) : (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
          <StatCard label="启用" value={sd.enabled ? '是' : '否'} color={sd.enabled ? 'text-success' : 'text-muted-foreground'} hint={fmtToggle(sd.enabled, '已启用', '已停用')} />
          <StatCard label="轮询" value={sd.polling_enabled ? '是' : '否'} color={sd.polling_enabled ? 'text-success' : 'text-muted-foreground'} hint={fmtToggle(sd.polling_enabled, '自动抓取', '仅手动')} />
          <StatCard label="发布" value={sd.publish_enabled ? '是' : '否'} color={sd.publish_enabled ? 'text-success' : 'text-muted-foreground'} hint={fmtToggle(sd.publish_enabled, '已启用', '已停用')} />
          <StatCard label="视频数" value={String(totalVideos)} hint={`轮询中 ${pollEnabledCount}`} />
          <StatCard label="轮询间隔" value={fmtDuration(config.poll_interval_seconds)} />
          <StatCard label="诊断" value={diag.ready ? '就绪' : '阻塞'} color={diag.ready ? 'text-success' : 'text-destructive'} />
        </div>
      )}

      {!statusLoading && (!diag.ready && (blockingReasons.length > 0 || failedChecks.length > 0)) && (
        <div
          role="alert"
          className="space-y-2 rounded-xl border border-destructive/40 bg-destructive/10 p-4 text-sm text-destructive"
        >
          <div className="font-semibold">B 站集成阻塞原因</div>
          {blockingReasons.length > 0 && (
            <ul className="list-disc space-y-1 pl-5">
              {blockingReasons.map((reason, idx) => (
                <li key={`${reason}-${idx}`} className="break-words">{reason}</li>
              ))}
            </ul>
          )}
          {failedChecks.length > 0 && (
            <div className="text-xs opacity-90">
              未通过检查：{failedChecks.join('；')}
            </div>
          )}
        </div>
      )}

      <div className="rounded-xl border bg-card p-5 shadow-(--shadow-card)">
        <h2 className="mb-2 text-base font-semibold">手动操作</h2>
        <Button onClick={() => triggerPollMutation.mutate()} disabled={triggerPollMutation.isPending} aria-busy={triggerPollMutation.isPending}>
          {triggerPollMutation.isPending && <Loader2 className="animate-spin" aria-hidden="true" />}
          {triggerPollMutation.isPending ? '轮询中...' : '触发轮询'}
        </Button>
      </div>

      <BilibiliVideosCard
        bvid={bvid}
        onBvidChange={handleBvidChange}
        bvidInputRef={bvidInputRef}
        onAddVideo={handleAddVideo}
        addPending={addVideoMutation.isPending}
        pollFilter={pollFilter}
        hasActiveFilter={hasActivePollFilter}
        onPollFilterChange={(v) => { setPollFilter(v); setVideoOffset(0) }}
        onResetFilter={() => { setPollFilter(''); setVideoOffset(0) }}
        videoOffset={videoOffset}
        pageSize={PAGE_SIZE}
        videosTotal={videosTotal}
        onPageChange={setVideoOffset}
        videos={videos}
        videosLoading={videosLoading}
        videosError={videosError}
        videosErrorObj={videosErrorObj}
        videosFetching={videosFetching}
        onRetryVideos={() => void refetchVideos()}
        togglePendingId={togglePollMutation.isPending ? togglePollMutation.variables ?? null : null}
        syncPendingId={syncVideoMutation.isPending ? syncVideoMutation.variables ?? null : null}
        deletePendingId={deleteVideoMutation.isPending ? deleteVideoMutation.variables ?? null : null}
        onTogglePoll={(vid) => togglePollMutation.mutate(vid)}
        onSyncVideo={(vid) => syncVideoMutation.mutate(vid)}
        onRequestDelete={(vid) => setDeleteTarget({ kind: 'video', id: vid })}
      />

      {erroredVideos.length > 0 && (
        <div
          role="alert"
          className="space-y-2 rounded-xl border border-destructive/40 bg-destructive/10 p-4 text-sm text-destructive"
        >
          <div className="font-semibold">视频轮询异常诊断 ({erroredVideos.length})</div>
          <ul className="space-y-1">
            {erroredVideos.map((v) => {
              const vid = String(v.id || v.video_id || v.bvid || '')
              return (
                <li key={vid} className="break-words">
                  <span className="font-mono font-medium">{v.bvid || vid}</span>
                  {v.last_poll_status ? ` [${v.last_poll_status}]` : ''}
                  {v.last_poll_error ? `：${v.last_poll_error}` : '：最近一次轮询异常'}
                </li>
              )
            })}
          </ul>
        </div>
      )}

      <BilibiliCredentialsCard
        credName={credName}
        onCredNameChange={setCredName}
        sessdata={sessdata}
        onSessdataChange={handleSessdataChange}
        biliJct={biliJct}
        onBiliJctChange={setBiliJct}
        buvid3={buvid3}
        onBuvid3Change={setBuvid3}
        buvid4={buvid4}
        onBuvid4Change={setBuvid4}
        credExpires={credExpires}
        onCredExpiresChange={setCredExpires}
        onApply30DayExpiry={() => setCredExpires(formatOffsetDateTimeLocal(30))}
        onPasteCookieString={handlePasteCookieString}
        showCredValues={showCredValues}
        onToggleShowCredValues={() => setShowCredValues((v) => !v)}
        credNameInputRef={credNameInputRef}
        onAddCred={handleAddCred}
        addPending={addCredMutation.isPending}
        credActiveFilter={credActiveFilter}
        onCredActiveFilterChange={setCredActiveFilter}
        credExpiryFilter={credExpiryFilter}
        onCredExpiryFilterChange={setCredExpiryFilter}
        hasActiveFilter={hasActiveCredFilter}
        onResetFilters={() => { setCredActiveFilter(''); setCredExpiryFilter('') }}
        credsLoading={credsLoading}
        credsError={credsError}
        credsErrorObj={credsErrorObj}
        credsFetching={credsFetching}
        onRetryCreds={() => void refetchCreds()}
        filteredCreds={filteredCreds}
        activatePendingId={activateCredMutation.isPending ? activateCredMutation.variables ?? null : null}
        deletePendingId={deleteCredMutation.isPending ? deleteCredMutation.variables ?? null : null}
        onActivateCred={(cid) => activateCredMutation.mutate(cid)}
        onRequestDelete={(cid) => setDeleteTarget({ kind: 'credential', id: cid })}
      />

      {!credsLoading && filteredCreds.length > 0 && (
        <div className="space-y-2 rounded-xl border bg-card p-4 shadow-(--shadow-card)">
          <h3 className="text-sm font-semibold">凭证诊断摘要（脱敏 buvid3）</h3>
          <ul className="space-y-1.5 text-xs text-muted-foreground">
            {filteredCreds.map((c) => {
              const cid = String(c.id || c.credential_id || '')
              return (
                <li key={cid} className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <span className="font-medium text-foreground">{c.name || `#${cid}`}</span>
                  <span className="font-mono">buvid3: {formatMaskedBuvid3(c.buvid3)}</span>
                  <span>SESSDATA: {c.has_sessdata === false ? '缺失' : '已配置'}</span>
                  <span>bili_jct: {c.has_bili_jct === false ? '缺失' : '已配置'}</span>
                </li>
              )
            })}
          </ul>
        </div>
      )}

      <AlertDialog open={!!deleteTarget} onOpenChange={(open) => { if (!open) setDeleteTarget(null) }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{deleteTarget?.kind === 'video' ? '删除视频？' : '删除凭证？'}</AlertDialogTitle>
            <AlertDialogDescription>
              {deleteTarget?.kind === 'video'
                ? '删除后该视频将停止轮询，相关历史不会保留。此操作无法撤销。'
                : '删除后该凭证立即失效，依赖它的发布/采集会中断。此操作无法撤销。'}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={confirmDelete}
            >
              确认删除
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
