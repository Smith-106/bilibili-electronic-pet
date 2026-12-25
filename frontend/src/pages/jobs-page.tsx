import { Fragment, useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { createAdminApi, type Job } from '@/lib/admin-api'
import { cn, formatRouteContextLabel, normalizeFilterValue } from '@/lib/utils'
import { StatusBadge } from '@/components/status-badge'
import { Timestamp } from '@/components/timestamp'
import { EmptyState } from '@/components/empty-state'
import { CopyableId } from '@/components/copyable-id'
import { QueryErrorBanner } from '@/components/query-error-banner'
import { TableSkeleton } from '@/components/table-skeleton'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select'
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from '@/components/ui/table'
import {
  RefreshCw, Download, CheckSquare, RotateCcw, Loader2, ListTodo, CheckCircle2, ChevronDown, ChevronRight,
} from 'lucide-react'
import { toast } from 'sonner'
import { toastMutationError } from '@/lib/feedback'

const api = createAdminApi()

const STATUS_OPTIONS = [
  { value: '', label: '全部' },
  { value: 'pending_review', label: '待审核' },
  { value: 'failed', label: '失败' },
  { value: 'published', label: '已发布' },
  { value: 'queued', label: '排队中' },
  { value: 'skipped', label: '已跳过' },
] as const

const VALID_STATUS_SET = new Set<string>(STATUS_OPTIONS.map((o) => o.value).filter(Boolean))

interface BatchActionItemResult {
  job_id?: string | number
  ok?: boolean
  error?: string
}

interface BatchActionPayload {
  ok?: boolean
  summary?: {
    total?: number
    success?: number
    failed?: number
  }
  results?: BatchActionItemResult[]
}

function summarizeBatchAction(result: unknown, requestedCount: number) {
  const payload = (result && typeof result === 'object' ? result : {}) as BatchActionPayload
  const items = Array.isArray(payload.results) ? payload.results : []
  const failedItems = items.filter((entry) => entry && entry.ok === false)
  const failed =
    typeof payload.summary?.failed === 'number' && Number.isFinite(payload.summary.failed)
      ? payload.summary.failed
      : failedItems.length
  const total =
    typeof payload.summary?.total === 'number' && Number.isFinite(payload.summary.total)
      ? payload.summary.total
      : requestedCount
  const success =
    typeof payload.summary?.success === 'number' && Number.isFinite(payload.summary.success)
      ? payload.summary.success
      : items.length > 0
        ? items.filter((entry) => entry && entry.ok !== false).length
        : Math.max(0, total - failed)
  const failedIds = failedItems
    .map((entry) => (entry.job_id == null ? '' : String(entry.job_id)))
    .filter(Boolean)

  return { total, success, failed, failedIds }
}

function clampLimit(raw: string): number {
  const parsed = Number.parseInt(raw, 10)
  if (!Number.isFinite(parsed) || parsed < 1) return 20
  return Math.min(200, parsed)
}

export function JobsPage() {
  const queryClient = useQueryClient()
  const [searchParams, setSearchParams] = useSearchParams()
  const urlStatus = searchParams.get('status') ?? ''
  const initialStatus = VALID_STATUS_SET.has(urlStatus) ? urlStatus : ''

  const [status, setStatus] = useState(initialStatus)
  const [limit, setLimit] = useState(20)
  const [limitInput, setLimitInput] = useState('20')
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set())
  const [exporting, setExporting] = useState(false)

  // 从仪表盘快捷入口跳转 ?status=... 时同步筛选条件
  useEffect(() => {
    const next = VALID_STATUS_SET.has(urlStatus) ? urlStatus : ''
    setStatus(next)
    setSelectedIds(new Set())
  }, [urlStatus])

  function applyStatus(nextRaw: string) {
    const normalized = nextRaw === '__all__' ? '' : nextRaw
    setStatus(normalized)
    setSelectedIds(new Set())
    const nextParams = new URLSearchParams(searchParams)
    if (normalized) nextParams.set('status', normalized)
    else nextParams.delete('status')
    setSearchParams(nextParams, { replace: true })
  }

  function commitLimit(raw: string) {
    const clamped = clampLimit(raw)
    setLimit(clamped)
    setLimitInput(String(clamped))
    setSelectedIds(new Set())
  }

  const { data, isLoading, isError, error, isFetching, refetch } = useQuery({
    queryKey: ['jobs', { status, limit }],
    queryFn: () => api.getJobs({
      status: normalizeFilterValue(status),
      limit,
    }),
  })

  const approveMutation = useMutation({
    mutationFn: (jobId: string) => api.approveJob(jobId),
    onSuccess: () => {
      toast.success('审批成功')
      queryClient.invalidateQueries({ queryKey: ['jobs'] })
      queryClient.invalidateQueries({ queryKey: ['overview'] })
    },
    onError: (err: Error, jobId: string) =>
      toastMutationError(`审批失败：${err.message}。请确认任务仍处于待审核状态后重试`, {
        retry: () => approveMutation.mutate(jobId),
      }),
  })

  const retryMutation = useMutation({
    mutationFn: (jobId: string) => api.retryJob(jobId),
    onSuccess: () => {
      toast.success('重试已提交')
      queryClient.invalidateQueries({ queryKey: ['jobs'] })
    },
    onError: (err: Error, jobId: string) =>
      toastMutationError(`重试失败：${err.message}。请稍后再次重试，或检查上游服务状态`, {
        retry: () => retryMutation.mutate(jobId),
      }),
  })

  const batchApproveMutation = useMutation({
    mutationFn: (ids: string[]) => api.batchApprove(ids),
    onSuccess: (result, ids) => {
      const { total, success, failed, failedIds } = summarizeBatchAction(result, ids.length)
      if (failed > 0) {
        if (success === 0) {
          toast.error(`批量审批失败：共 ${total} 项全部失败，请刷新列表检查任务状态`)
        } else {
          toast.warning(`批量审批部分失败：成功 ${success} 项，失败 ${failed} 项，请检查失败任务状态`)
        }
        setSelectedIds(failedIds.length > 0 ? new Set(failedIds) : new Set())
      } else {
        toast.success(`批量审批 ${success || ids.length} 项成功`)
        setSelectedIds(new Set())
      }
      queryClient.invalidateQueries({ queryKey: ['jobs'] })
      queryClient.invalidateQueries({ queryKey: ['overview'] })
    },
    onError: (err: Error, ids: string[]) =>
      toastMutationError(`批量审批失败：${err.message}。请刷新列表确认任务状态后重试`, {
        retry: () => batchApproveMutation.mutate(ids),
      }),
  })

  const batchRetryMutation = useMutation({
    mutationFn: (ids: string[]) => api.batchRetry(ids),
    onSuccess: (result, ids) => {
      const { total, success, failed, failedIds } = summarizeBatchAction(result, ids.length)
      if (failed > 0) {
        if (success === 0) {
          toast.error(`批量重试失败：共 ${total} 项全部失败，请稍后排查上游状态`)
        } else {
          toast.warning(`批量重试部分失败：成功 ${success} 项，失败 ${failed} 项，请检查失败任务状态`)
        }
        setSelectedIds(failedIds.length > 0 ? new Set(failedIds) : new Set())
      } else {
        toast.success(`批量重试 ${success || ids.length} 项成功`)
        setSelectedIds(new Set())
      }
      queryClient.invalidateQueries({ queryKey: ['jobs'] })
    },
    onError: (err: Error, ids: string[]) =>
      toastMutationError(`批量重试失败：${err.message}。请稍后再次重试`, {
        retry: () => batchRetryMutation.mutate(ids),
      }),
  })

  const items = (Array.isArray(data?.items) ? data.items : []) as Job[]
  const batchBusy = batchApproveMutation.isPending || batchRetryMutation.isPending

  function toggleSelect(id: string) {
    setSelectedIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  function toggleExpand(id: string) {
    setExpandedIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  async function handleExport() {
    if (exporting) return
    setExporting(true)
    try {
      await api.exportJobsCsv({
        status: normalizeFilterValue(status),
        limit,
      })
      toast.success('导出成功')
    } catch (err) {
      toastMutationError(`导出失败：${(err as Error).message}。请检查筛选条件后重试`, {
        retry: handleExport,
      })
    } finally {
      setExporting(false)
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold tracking-tight">任务管理</h1>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={() => void refetch()} disabled={isFetching} aria-busy={isFetching}>
            <RefreshCw className={`mr-2 h-4 w-4 ${isFetching ? 'animate-spin' : ''}`} aria-hidden="true" />
            刷新列表
          </Button>
          <Button variant="outline" onClick={handleExport} disabled={exporting} aria-busy={exporting}>
            {exporting
              ? <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />
              : <Download className="mr-2 h-4 w-4" aria-hidden="true" />}
            {exporting ? '导出中...' : '导出 CSV'}
          </Button>
        </div>
      </div>

      {isError && (
        <QueryErrorBanner
          title="任务列表加载失败"
          error={error}
          onRetry={() => void refetch()}
          retrying={isFetching}
        />
      )}

      {/* Quick Status Pills */}
      <div className="flex flex-wrap items-center gap-2" role="group" aria-label="快捷状态筛选">
        {STATUS_OPTIONS.map((opt) => {
          const active = status === opt.value
          return (
            <button
              key={opt.value || 'all'}
              type="button"
              aria-pressed={active}
              onClick={() => applyStatus(opt.value)}
              className={cn(
                'inline-flex min-h-11 sm:min-h-9 items-center rounded-full border px-3.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring',
                active
                  ? 'border-primary bg-primary text-primary-foreground'
                  : 'border-border bg-card text-muted-foreground hover:border-input hover:bg-accent hover:text-foreground',
              )}
            >
              {opt.label}
            </button>
          )
        })}
      </div>

      {/* Filters */}
      <div className="flex flex-wrap items-end gap-4">
        <div className="space-y-1">
          <Label id="job-status-filter-label" htmlFor="job-status-filter">状态</Label>
          <Select value={status || '__all__'} onValueChange={applyStatus}>
            <SelectTrigger id="job-status-filter" aria-labelledby="job-status-filter-label" className="w-40">
              <SelectValue placeholder="全部" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="__all__">全部</SelectItem>
              <SelectItem value="queued">排队中</SelectItem>
              <SelectItem value="pending_review">待审核</SelectItem>
              <SelectItem value="published">已发布</SelectItem>
              <SelectItem value="failed">失败</SelectItem>
              <SelectItem value="skipped">已跳过</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1">
          <Label htmlFor="job-limit">数量 (1-200)</Label>
          <Input
            id="job-limit"
            type="number"
            inputMode="numeric"
            value={limitInput}
            onChange={(e) => {
              const raw = e.target.value
              setLimitInput(raw)
              const parsed = Number.parseInt(raw, 10)
              if (Number.isFinite(parsed) && parsed >= 1 && parsed <= 200) {
                setLimit(parsed)
                setSelectedIds(new Set())
              }
            }}
            onBlur={() => commitLimit(limitInput)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') commitLimit(limitInput)
            }}
            className="w-24 tabular-nums"
            min={1}
            max={200}
          />
        </div>
      </div>

      {/* Batch bar */}
      {selectedIds.size > 0 && (
        <div className="flex flex-wrap items-center gap-3 rounded-xl border bg-muted/50 px-4 py-2.5">
          <span className="text-sm font-medium tabular-nums" role="status">已选 {selectedIds.size} 项</span>
          <Button
            size="sm"
            variant="secondary"
            onClick={() => batchApproveMutation.mutate([...selectedIds])}
            disabled={batchBusy}
            aria-busy={batchApproveMutation.isPending}
          >
            {batchApproveMutation.isPending
              ? <Loader2 className="mr-1 h-3 w-3 animate-spin" aria-hidden="true" />
              : <CheckSquare className="mr-1 h-3 w-3" aria-hidden="true" />}
            {batchApproveMutation.isPending ? '审批中...' : '批量审批'}
          </Button>
          <Button
            size="sm"
            variant="secondary"
            onClick={() => batchRetryMutation.mutate([...selectedIds])}
            disabled={batchBusy}
            aria-busy={batchRetryMutation.isPending}
          >
            {batchRetryMutation.isPending
              ? <Loader2 className="mr-1 h-3 w-3 animate-spin" aria-hidden="true" />
              : <RotateCcw className="mr-1 h-3 w-3" aria-hidden="true" />}
            {batchRetryMutation.isPending ? '重试中...' : '批量重试'}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setSelectedIds(new Set())} disabled={batchBusy}>
            清除选择
          </Button>
        </div>
      )}

      {/* Table */}
      {isLoading ? (
        <TableSkeleton rows={5} columns={8} />
      ) : items.length === 0 ? (
        status === 'pending_review' ? (
          <EmptyState
            icon={CheckCircle2}
            title="待审核队列已清空"
            description="当前没有等待人工审核的任务，评论流水线处于畅通状态。"
            action={
              <Button variant="outline" size="sm" onClick={() => applyStatus('')}>
                查看全部任务
              </Button>
            }
          />
        ) : (
          <EmptyState
            icon={ListTodo}
            title={status ? '当前筛选条件下暂无任务' : '暂无任务'}
            description={
              status
                ? '可以切换状态筛选或重置为全部状态查看历史任务。'
                : '任务由评论流水线自动生成。确认 B 站视频已启用轮询，新评论进入后将自动创建任务。'
            }
            action={
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  applyStatus('')
                  setLimit(20)
                  setLimitInput('20')
                }}
              >
                重置筛选条件
              </Button>
            }
          />
        )
      ) : (
        <div className="rounded-xl border bg-card shadow-(--shadow-card)">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-12">
                  <div className="flex size-11 items-center justify-center">
                    <Checkbox
                      aria-label="全选当前页任务"
                      checked={selectedIds.size === items.length && items.length > 0 ? true : selectedIds.size > 0 ? 'indeterminate' : false}
                      onCheckedChange={(checked) => {
                        if (checked === false) setSelectedIds(new Set())
                        else setSelectedIds(new Set(items.map((j) => j.id)))
                      }}
                    />
                  </div>
                </TableHead>
                <TableHead className="w-10"><span className="sr-only">详情</span></TableHead>
                <TableHead className="whitespace-nowrap">ID</TableHead>
                <TableHead className="whitespace-nowrap">状态</TableHead>
                <TableHead>评论内容</TableHead>
                <TableHead>路由</TableHead>
                <TableHead>回复</TableHead>
                <TableHead>风险</TableHead>
                <TableHead className="whitespace-nowrap">时间</TableHead>
                <TableHead className="whitespace-nowrap">操作</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {items.map((j: Job) => {
                const shortId = String(j.id).substring(0, 8)
                const selected = selectedIds.has(j.id)
                const expanded = expandedIds.has(j.id)
                const routeLabel = formatRouteContextLabel(j.route_context)
                return (
                  <Fragment key={j.id}>
                    <TableRow data-state={selected ? 'selected' : undefined}>
                      <TableCell>
                        <div className="flex size-11 items-center justify-center">
                          <Checkbox
                            aria-label={`选择任务 ${shortId}`}
                            checked={selected}
                            onCheckedChange={() => toggleSelect(j.id)}
                          />
                        </div>
                      </TableCell>
                      <TableCell>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          onClick={() => toggleExpand(j.id)}
                          aria-expanded={expanded}
                          aria-label={expanded ? `收起任务 ${shortId} 详情` : `展开任务 ${shortId} 详情`}
                        >
                          {expanded
                            ? <ChevronDown className="size-4" aria-hidden="true" />
                            : <ChevronRight className="size-4" aria-hidden="true" />}
                        </Button>
                      </TableCell>
                      <TableCell className="whitespace-nowrap">
                        <CopyableId value={String(j.id)} display={shortId} label={`任务 ${shortId}`} />
                      </TableCell>
                      <TableCell className="whitespace-nowrap"><StatusBadge status={j.status} /></TableCell>
                      <TableCell className="max-w-[200px] truncate" title={j.comment_text ?? undefined}>
                        {j.comment_text || '-'}
                      </TableCell>
                      <TableCell className="max-w-[150px] truncate" title={routeLabel}>
                        {routeLabel}
                      </TableCell>
                      <TableCell className="max-w-[150px] truncate" title={j.reply_text ?? undefined}>
                        {j.reply_text || '-'}
                      </TableCell>
                      <TableCell>
                        {j.risk_flags?.length ? (
                          <div className="flex flex-wrap gap-1">
                            {j.risk_flags.map((f, i) => (
                              <span key={i} className="inline-block rounded bg-risk-flag-bg px-1.5 py-0.5 text-xs text-risk-flag-fg">{f}</span>
                            ))}
                          </div>
                        ) : '-'}
                      </TableCell>
                      <TableCell className="whitespace-nowrap"><Timestamp value={j.created_at} /></TableCell>
                      <TableCell className="whitespace-nowrap">
                        <div className="flex gap-1.5">
                          {j.status === 'pending_review' && (
                            <Button
                              size="sm"
                              onClick={() => approveMutation.mutate(j.id)}
                              disabled={approveMutation.isPending}
                              aria-label={`审批任务 ${shortId}`}
                              aria-busy={approveMutation.isPending && approveMutation.variables === j.id}
                            >
                              {approveMutation.isPending && approveMutation.variables === j.id && <Loader2 className="animate-spin" aria-hidden="true" />}
                              {approveMutation.isPending && approveMutation.variables === j.id ? '审批中...' : '审批任务'}
                            </Button>
                          )}
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => retryMutation.mutate(j.id)}
                            disabled={retryMutation.isPending}
                            aria-label={`重试任务 ${shortId}`}
                            aria-busy={retryMutation.isPending && retryMutation.variables === j.id}
                          >
                            {retryMutation.isPending && retryMutation.variables === j.id && <Loader2 className="animate-spin" aria-hidden="true" />}
                            {retryMutation.isPending && retryMutation.variables === j.id ? '重试中...' : '重试任务'}
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                    {expanded && (
                      <TableRow className="bg-muted/30 hover:bg-muted/30">
                        <TableCell colSpan={10} className="whitespace-normal px-6 py-4">
                          <div className="grid gap-4 text-sm md:grid-cols-2">
                            <div className="space-y-1">
                              <div className="text-xs font-medium text-muted-foreground">完整评论内容</div>
                              <p className="whitespace-pre-wrap break-words rounded-lg border bg-card p-3 text-foreground">
                                {j.comment_text || '（无评论内容）'}
                              </p>
                            </div>
                            <div className="space-y-1">
                              <div className="text-xs font-medium text-muted-foreground">完整回复内容</div>
                              <p className="whitespace-pre-wrap break-words rounded-lg border bg-card p-3 text-foreground">
                                {j.reply_text || '（尚未生成回复）'}
                              </p>
                            </div>
                          </div>
                        </TableCell>
                      </TableRow>
                    )}
                  </Fragment>
                )
              })}
            </TableBody>
          </Table>
        </div>
      )}
    </div>
  )
}
