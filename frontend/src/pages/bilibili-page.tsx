import { useState, useRef } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { createAdminApi, type BilibiliVideo, type BilibiliCredential } from '@/lib/admin-api'
import { normalizeBooleanFilter, normalizeFilterValue } from '@/lib/utils'
import { StatCard } from '@/components/stat-card'
import { TableSkeleton } from '@/components/table-skeleton'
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

function fmtToggle(val: unknown, on: string, off: string): string {
  return val ? on : off
}

function fmtDuration(sec: unknown): string {
  if (sec == null) return '-'
  const n = Number(sec)
  if (isNaN(n)) return String(sec)
  if (n < 60) return `${n}秒`
  if (n < 3600) return `${Math.floor(n / 60)}分钟`
  return `${(n / 3600).toFixed(1)}小时`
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
  const bvidInputRef = useRef<HTMLInputElement>(null)
  const credNameInputRef = useRef<HTMLInputElement>(null)

  const invalidateAll = () =>
    Promise.all(
      (['bili-status', 'bili-videos', 'bili-creds'] as const).map((key) =>
        queryClient.invalidateQueries({ queryKey: [key] }),
      ),
    )

  const { data: statusData, isLoading: statusLoading } = useQuery({
    queryKey: ['bili-status'],
    queryFn: () => api.getBilibiliStatus(),
  })
  const { data: videosData, isLoading: videosLoading } = useQuery({
    queryKey: ['bili-videos', { offset: videoOffset, pollFilter }],
    queryFn: () => api.getBilibiliVideos({
      limit: PAGE_SIZE,
      offset: videoOffset,
      poll_enabled: normalizeBooleanFilter(pollFilter),
    }),
  })
  const { data: credsData, isLoading: credsLoading } = useQuery({
    queryKey: ['bili-creds'],
    queryFn: () => api.getBilibiliCredentials(),
  })

  const addVideoMutation = useMutation({
    mutationFn: () => api.addBilibiliVideo(bvid),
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
    onSuccess: () => { toast.success('已删除'); invalidateAll() },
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
      name: credName, sessdata, bili_jct: biliJct, buvid3, buvid4,
      expires_at: credExpires || undefined,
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
  const config = (sd.config as Record<string, unknown>) || {}
  const totalVideos = Number(sd.video_count ?? 0)
  const pollEnabledCount = Number((sd.videos as Record<string, unknown>)?.poll_enabled_count ?? 0)
  const videos = (videosData?.items ?? []) as BilibiliVideo[]
  const videosTotal = Number(videosData?.total ?? videos.length)
  const allCreds = (credsData?.items ?? []) as BilibiliCredential[]

  const filteredCreds = allCreds.filter(c => {
    const activeFilter = normalizeFilterValue(credActiveFilter)
    const expiryFilter = normalizeFilterValue(credExpiryFilter)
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

  function handleAddVideo() {
    if (!bvid.trim()) { toast.warning('请输入 BVID'); return }
    addVideoMutation.mutate()
  }
  function handleAddCred() {
    if (!credName.trim()) { toast.warning('名称不能为空'); return }
    addCredMutation.mutate()
  }
  function confirmDelete() {
    if (!deleteTarget) return
    if (deleteTarget.kind === 'video') deleteVideoMutation.mutate(deleteTarget.id)
    else deleteCredMutation.mutate(deleteTarget.id)
    setDeleteTarget(null)
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-bold tracking-tight">B站集成</h1>
        <Button variant="outline" onClick={() => invalidateAll()}>
          <RefreshCw className="mr-2 h-4 w-4" aria-hidden="true" /> 刷新状态
        </Button>
      </div>

      {statusLoading ? (
        <TableSkeleton rows={2} columns={6} />
      ) : (
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4 md:gap-4 lg:grid-cols-6">
          <StatCard label="启用" value={sd.enabled ? '是' : '否'} color={sd.enabled ? 'text-success' : 'text-muted-foreground'} hint={fmtToggle(sd.enabled, '已启用', '已停用')} />
          <StatCard label="轮询" value={sd.polling_enabled ? '是' : '否'} color={sd.polling_enabled ? 'text-success' : 'text-muted-foreground'} hint={fmtToggle(sd.polling_enabled, '自动抓取', '仅手动')} />
          <StatCard label="发布" value={sd.publish_enabled ? '是' : '否'} color={sd.publish_enabled ? 'text-success' : 'text-muted-foreground'} hint={fmtToggle(sd.publish_enabled, '已启用', '已停用')} />
          <StatCard
            label="视频数"
            value={String(totalVideos)}
            hint={`轮询中 ${pollEnabledCount}`}
            className="col-span-2 lg:col-span-2"
            valueClassName="text-3xl"
          />
          <StatCard label="轮询间隔" value={fmtDuration(config.poll_interval_seconds)} />
          <StatCard label="诊断" value={diag.ready ? '就绪' : '阻塞'} color={diag.ready ? 'text-success' : 'text-destructive'} />
        </div>
      )}

      <div className="rounded-xl border p-4">
        <h3 className="font-semibold mb-2">手动操作</h3>
        <Button onClick={() => triggerPollMutation.mutate()} disabled={triggerPollMutation.isPending} aria-busy={triggerPollMutation.isPending}>
          {triggerPollMutation.isPending && <Loader2 className="animate-spin" aria-hidden="true" />}
          {triggerPollMutation.isPending ? '轮询中...' : '触发轮询'}
        </Button>
      </div>

      <BilibiliVideosCard
        bvid={bvid}
        onBvidChange={setBvid}
        bvidInputRef={bvidInputRef}
        onAddVideo={handleAddVideo}
        addPending={addVideoMutation.isPending}
        pollFilter={pollFilter}
        onPollFilterChange={(v) => { setPollFilter(v); setVideoOffset(0) }}
        videoOffset={videoOffset}
        pageSize={PAGE_SIZE}
        videosTotal={videosTotal}
        onPageChange={setVideoOffset}
        videos={videos}
        videosLoading={videosLoading}
        togglePendingId={togglePollMutation.isPending ? togglePollMutation.variables ?? null : null}
        syncPendingId={syncVideoMutation.isPending ? syncVideoMutation.variables ?? null : null}
        deletePendingId={deleteVideoMutation.isPending ? deleteVideoMutation.variables ?? null : null}
        onTogglePoll={(vid) => togglePollMutation.mutate(vid)}
        onSyncVideo={(vid) => syncVideoMutation.mutate(vid)}
        onRequestDelete={(vid) => setDeleteTarget({ kind: 'video', id: vid })}
      />

      <BilibiliCredentialsCard
        credName={credName}
        onCredNameChange={setCredName}
        sessdata={sessdata}
        onSessdataChange={setSessdata}
        biliJct={biliJct}
        onBiliJctChange={setBiliJct}
        buvid3={buvid3}
        onBuvid3Change={setBuvid3}
        buvid4={buvid4}
        onBuvid4Change={setBuvid4}
        credExpires={credExpires}
        onCredExpiresChange={setCredExpires}
        showCredValues={showCredValues}
        onToggleShowCredValues={() => setShowCredValues(v => !v)}
        credNameInputRef={credNameInputRef}
        onAddCred={handleAddCred}
        addPending={addCredMutation.isPending}
        credActiveFilter={credActiveFilter}
        onCredActiveFilterChange={setCredActiveFilter}
        credExpiryFilter={credExpiryFilter}
        onCredExpiryFilterChange={setCredExpiryFilter}
        credsLoading={credsLoading}
        filteredCreds={filteredCreds}
        activatePendingId={activateCredMutation.isPending ? activateCredMutation.variables ?? null : null}
        deletePendingId={deleteCredMutation.isPending ? deleteCredMutation.variables ?? null : null}
        onActivateCred={(cid) => activateCredMutation.mutate(cid)}
        onRequestDelete={(cid) => setDeleteTarget({ kind: 'credential', id: cid })}
      />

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
