import { Fragment, useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { createAdminApi, type AdminAuditLogItem } from '@/lib/admin-api'
import { cn, normalizeBooleanFilter, normalizeFilterValue } from '@/lib/utils'
import { StatCard } from '@/components/stat-card'
import { BoolBadge } from '@/components/status-badge'
import { CopyableId } from '@/components/copyable-id'
import { EmptyState } from '@/components/empty-state'
import { QueryErrorBanner } from '@/components/query-error-banner'
import { CardGridSkeleton, TableSkeleton } from '@/components/table-skeleton'
import { Timestamp } from '@/components/timestamp'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select'
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from '@/components/ui/table'
import {
  ChevronDown, ChevronRight, Download, FileSearch, Loader2, RefreshCw, RotateCcw, Search,
} from 'lucide-react'
import { toast } from 'sonner'
import { toastMutationError } from '@/lib/feedback'

const api = createAdminApi()

const SUMMARY_WINDOWS = [7, 14, 30] as const
const LIMIT_OPTIONS = [50, 100, 200, 500] as const
const PAGE_SIZE = 20

function readFiniteNumber(source: Record<string, unknown> | undefined, key: string): number {
  const raw = source?.[key]
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw
  if (typeof raw === 'string' && raw.trim() !== '') {
    const parsed = Number(raw)
    if (Number.isFinite(parsed)) return parsed
  }
  return 0
}

function extractActor(payload: Record<string, unknown> | undefined): string {
  if (!payload) return 'admin'
  for (const key of ['actor', 'operator', 'admin', 'user_id'] as const) {
    const val = payload[key]
    if (typeof val === 'string' && val.trim()) return val.trim()
  }
  return 'admin'
}

function formatTarget(item: AdminAuditLogItem): string {
  const type = item.target_type?.trim() || '-'
  if (item.target_id != null) return `${type} #${item.target_id}`
  return type
}

function extractTopActions(byAction: Record<string, unknown> | undefined): Array<{ action: string; count: number }> {
  if (!byAction) return []
  return Object.entries(byAction)
    .map(([action, raw]) => ({ action, count: typeof raw === 'number' && Number.isFinite(raw) ? raw : Number(raw ?? 0) }))
    .filter((entry) => entry.action.trim().length > 0 && Number.isFinite(entry.count) && entry.count > 0)
    .sort((a, b) => b.count - a.count)
    .slice(0, 6)
}

export function AuditPage() {
  const [summaryDays, setSummaryDays] = useState<(typeof SUMMARY_WINDOWS)[number]>(7)
  const [traceIdInput, setTraceIdInput] = useState('')
  const [appliedTraceId, setAppliedTraceId] = useState('')
  const [actionInput, setActionInput] = useState('')
  const [appliedAction, setAppliedAction] = useState('')
  const [okFilter, setOkFilter] = useState('')
  const [fetchLimit, setFetchLimit] = useState<number>(100)
  const [pageIndex, setPageIndex] = useState(0)
  const [expandedIds, setExpandedIds] = useState<Set<number>>(new Set())
  const [exporting, setExporting] = useState(false)

  const summaryQuery = useQuery({
    queryKey: ['audit-summary', { days: summaryDays }],
    queryFn: () => api.getAuditSummary({ days: summaryDays }),
  })

  const logsQuery = useQuery({
    queryKey: ['audit-logs', { limit: fetchLimit, action: appliedAction, ok: okFilter, trace_id: appliedTraceId }],
    queryFn: () =>
      api.getAuditLogs({
        limit: fetchLimit,
        action: normalizeFilterValue(appliedAction),
        ok: normalizeBooleanFilter(okFilter),
        trace_id: normalizeFilterValue(appliedTraceId),
      }),
  })

  const summaryData = summaryQuery.data
  const totalSummary =
    typeof summaryData?.total === 'number' && Number.isFinite(summaryData.total)
      ? summaryData.total
      : readFiniteNumber(summaryData?.totals, 'audit_logs')
  const okSummary =
    typeof summaryData?.ok_count === 'number' && Number.isFinite(summaryData.ok_count)
      ? summaryData.ok_count
      : readFiniteNumber(summaryData?.by_result, 'ok')
  const failedSummary =
    typeof summaryData?.failed_count === 'number' && Number.isFinite(summaryData.failed_count)
      ? summaryData.failed_count
      : readFiniteNumber(summaryData?.by_result, 'failed')
  const successRate =
    totalSummary > 0 ? `${((okSummary / totalSummary) * 100).toFixed(1)}%` : '-'

  const topActions = useMemo(
    () => extractTopActions(summaryData?.by_action),
    [summaryData?.by_action],
  )

  const allItems = useMemo(
    () => (Array.isArray(logsQuery.data?.items) ? logsQuery.data.items : []),
    [logsQuery.data?.items],
  )
  const backendTotal = logsQuery.data?.summary?.total ?? allItems.length
  const totalPages = Math.max(1, Math.ceil(allItems.length / PAGE_SIZE))
  const safePageIndex = Math.min(pageIndex, totalPages - 1)
  const pagedItems = allItems.slice(safePageIndex * PAGE_SIZE, (safePageIndex + 1) * PAGE_SIZE)

  const hasActiveFilters = Boolean(appliedTraceId || appliedAction || okFilter)
  const refreshing = summaryQuery.isFetching || logsQuery.isFetching

  function handleSearchSubmit(e: React.FormEvent) {
    e.preventDefault()
    setAppliedTraceId(traceIdInput.trim())
    setAppliedAction(actionInput.trim())
    setPageIndex(0)
    setExpandedIds(new Set())
  }

  function handleResetFilters() {
    setTraceIdInput('')
    setAppliedTraceId('')
    setActionInput('')
    setAppliedAction('')
    setOkFilter('')
    setFetchLimit(100)
    setPageIndex(0)
    setExpandedIds(new Set())
  }

  function handleToggleActionPill(action: string) {
    const next = appliedAction === action ? '' : action
    setActionInput(next)
    setAppliedAction(next)
    setPageIndex(0)
  }

  function toggleExpand(id: number) {
    setExpandedIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  function handleRefresh() {
    void summaryQuery.refetch()
    void logsQuery.refetch()
  }

  async function handleExportCsv() {
    if (exporting) return
    setExporting(true)
    try {
      await api.exportAuditLogsCsv({
        limit: fetchLimit,
        action: normalizeFilterValue(appliedAction),
        ok: normalizeBooleanFilter(okFilter),
        trace_id: normalizeFilterValue(appliedTraceId),
      })
      toast.success('审计日志 CSV 导出成功')
    } catch (err) {
      toastMutationError(`导出失败：${(err as Error).message}。请检查筛选条件后重试`, {
        retry: () => void handleExportCsv(),
      })
    } finally {
      setExporting(false)
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">审计日志</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            追踪管理操作链路、按 Trace ID 精确回溯并导出合规审计记录
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={handleRefresh} disabled={refreshing} aria-busy={refreshing}>
            <RefreshCw
              className={`mr-2 h-4 w-4 ${refreshing ? 'animate-spin' : ''}`}
              aria-hidden="true"
              focusable="false"
            />
            刷新列表
          </Button>
          <Button variant="outline" onClick={() => void handleExportCsv()} disabled={exporting} aria-busy={exporting}>
            {exporting ? (
              <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" focusable="false" />
            ) : (
              <Download className="mr-2 h-4 w-4" aria-hidden="true" focusable="false" />
            )}
            {exporting ? '导出中...' : '导出 CSV'}
          </Button>
        </div>
      </div>

      {/* Summary Window Selector + KPI Cards */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2" role="group" aria-label="审计摘要周期">
          {SUMMARY_WINDOWS.map((days) => {
            const active = summaryDays === days
            return (
              <button
                key={days}
                type="button"
                aria-pressed={active}
                onClick={() => setSummaryDays(days)}
                className={cn(
                  'inline-flex min-h-11 sm:min-h-9 items-center rounded-full border px-3.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring',
                  active
                    ? 'border-primary bg-primary text-primary-foreground'
                    : 'border-border bg-card text-muted-foreground hover:border-input hover:bg-accent hover:text-foreground',
                )}
              >
                近 {days} 天摘要
              </button>
            )
          })}
        </div>
      </div>

      {summaryQuery.isError && (
        <QueryErrorBanner
          title="审计摘要加载失败"
          error={summaryQuery.error}
          onRetry={() => void summaryQuery.refetch()}
          retrying={summaryQuery.isFetching}
        />
      )}

      {summaryQuery.isLoading ? (
        <CardGridSkeleton count={4} className="lg:grid-cols-4" />
      ) : (
        <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
          <StatCard label={`近 ${summaryDays} 天审计总数`} value={totalSummary} hint="窗口内记录总量" />
          <StatCard label="成功操作" value={okSummary} color="text-success" hint={`成功率 ${successRate}`} />
          <StatCard
            label="失败操作"
            value={failedSummary}
            color={failedSummary > 0 ? 'text-destructive' : 'text-muted-foreground'}
            hint={failedSummary > 0 ? '建议结合 Trace ID 排查' : '无异常失败'}
          />
          <StatCard
            label="高频操作类型"
            value={topActions[0]?.action ?? '-'}
            hint={topActions[0] ? `共 ${topActions[0].count} 次` : '暂无操作分布'}
            valueClassName="truncate text-base"
          />
        </div>
      )}

      {/* Top Actions Quick Filter */}
      {topActions.length > 0 && (
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-base"><h2>高频操作分布（点击快速筛选）</h2></CardTitle>
            <CardDescription>近 {summaryDays} 天最活跃的审计动作</CardDescription>
          </CardHeader>
          <CardContent>
            <div className="flex flex-wrap gap-2" role="group" aria-label="高频操作快捷筛选">
              {topActions.map((entry) => {
                const active = appliedAction === entry.action
                return (
                  <button
                    key={entry.action}
                    type="button"
                    aria-pressed={active}
                    onClick={() => handleToggleActionPill(entry.action)}
                    className={cn(
                      'inline-flex min-h-11 sm:min-h-9 items-center gap-2 rounded-full border px-3 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring',
                      active
                        ? 'border-primary bg-primary text-primary-foreground'
                        : 'border-border bg-card text-foreground hover:border-input hover:bg-accent',
                    )}
                  >
                    <span className="font-mono">{entry.action}</span>
                    <span className="tabular-nums opacity-80">{entry.count}</span>
                  </button>
                )
              })}
            </div>
          </CardContent>
        </Card>
      )}

      {/* Filter Bar */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base"><h2>筛选与检索</h2></CardTitle>
          <CardDescription>支持按 Trace ID 精确追踪、操作类型及执行状态组合过滤</CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleSearchSubmit} className="grid gap-4 md:grid-cols-2 lg:grid-cols-5" noValidate>
            <div className="space-y-1.5 lg:col-span-2">
              <Label htmlFor="audit-trace-id">Trace ID</Label>
              <Input
                id="audit-trace-id"
                placeholder="输入完整 trace_id 精确查询"
                value={traceIdInput}
                onChange={(e) => setTraceIdInput(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="audit-action">操作类型</Label>
              <Input
                id="audit-action"
                list="audit-action-options"
                placeholder="如 job_approve"
                value={actionInput}
                onChange={(e) => setActionInput(e.target.value)}
              />
              <datalist id="audit-action-options">
                {topActions.map((entry) => (
                  <option key={entry.action} value={entry.action} />
                ))}
              </datalist>
            </div>
            <div className="space-y-1.5">
              <Label id="audit-ok-filter-label" htmlFor="audit-ok-filter">执行结果</Label>
              <Select
                value={okFilter || '__all__'}
                onValueChange={(val) => {
                  setOkFilter(val === '__all__' ? '' : val)
                  setPageIndex(0)
                }}
              >
                <SelectTrigger id="audit-ok-filter" aria-labelledby="audit-ok-filter-label" className="w-full">
                  <SelectValue placeholder="全部结果" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="__all__">全部结果</SelectItem>
                  <SelectItem value="true">仅成功</SelectItem>
                  <SelectItem value="false">仅失败</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label id="audit-limit-label" htmlFor="audit-limit">拉取条数</Label>
              <Select
                value={String(fetchLimit)}
                onValueChange={(val) => {
                  setFetchLimit(Number(val))
                  setPageIndex(0)
                }}
              >
                <SelectTrigger id="audit-limit" aria-labelledby="audit-limit-label" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {LIMIT_OPTIONS.map((opt) => (
                    <SelectItem key={opt} value={String(opt)}>
                      最近 {opt} 条
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="flex flex-wrap items-center gap-2 md:col-span-2 lg:col-span-5">
              <Button type="submit" aria-busy={logsQuery.isFetching}>
                <Search className="mr-1.5 h-4 w-4" aria-hidden="true" focusable="false" />
                应用筛选
              </Button>
              {hasActiveFilters && (
                <Button type="button" variant="outline" onClick={handleResetFilters}>
                  <RotateCcw className="mr-1.5 h-4 w-4" aria-hidden="true" focusable="false" />
                  重置筛选
                </Button>
              )}
            </div>
          </form>
        </CardContent>
      </Card>

      {logsQuery.isError && (
        <QueryErrorBanner
          title="审计日志列表加载失败"
          error={logsQuery.error}
          onRetry={() => void logsQuery.refetch()}
          retrying={logsQuery.isFetching}
        />
      )}

      {/* Audit Table */}
      {logsQuery.isLoading ? (
        <TableSkeleton rows={6} columns={8} />
      ) : allItems.length === 0 ? (
        <EmptyState
          icon={FileSearch}
          title={hasActiveFilters ? '当前筛选条件下暂无审计日志' : '暂无审计日志'}
          description={
            hasActiveFilters
              ? '未检索到匹配的审计记录，请核对 Trace ID 是否完整一致或放宽筛选条件。'
              : '管理面板执行审批、配置变更、凭证管理等关键操作后，将自动记录审计日志。'
          }
          action={
            hasActiveFilters ? (
              <Button variant="outline" size="sm" onClick={handleResetFilters}>
                重置筛选条件
              </Button>
            ) : undefined
          }
        />
      ) : (
        <div className="space-y-3">
          <div className="rounded-xl border bg-card shadow-(--shadow-card)">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-10"><span className="sr-only">展开详情</span></TableHead>
                  <TableHead className="whitespace-nowrap">ID</TableHead>
                  <TableHead className="whitespace-nowrap">时间</TableHead>
                  <TableHead className="whitespace-nowrap">操作</TableHead>
                  <TableHead className="whitespace-nowrap">结果</TableHead>
                  <TableHead className="whitespace-nowrap">执行者</TableHead>
                  <TableHead>目标</TableHead>
                  <TableHead className="whitespace-nowrap">Trace ID</TableHead>
                  <TableHead>详情摘要</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {pagedItems.map((item) => {
                  const expanded = expandedIds.has(item.id)
                  const actor = extractActor(item.payload)
                  const target = formatTarget(item)
                  const preview = item.detail || item.status || '-'
                  return (
                    <Fragment key={item.id}>
                      <TableRow>
                        <TableCell>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-sm"
                            onClick={() => toggleExpand(item.id)}
                            aria-expanded={expanded}
                            aria-label={expanded ? `收起审计日志 ${item.id} 详情` : `展开审计日志 ${item.id} 详情`}
                          >
                            {expanded ? (
                              <ChevronDown className="size-4" aria-hidden="true" focusable="false" />
                            ) : (
                              <ChevronRight className="size-4" aria-hidden="true" focusable="false" />
                            )}
                          </Button>
                        </TableCell>
                        <TableCell className="whitespace-nowrap">
                          <CopyableId value={String(item.id)} label={`日志 ID ${item.id}`} />
                        </TableCell>
                        <TableCell className="whitespace-nowrap">
                          <Timestamp value={item.created_at} />
                        </TableCell>
                        <TableCell className="whitespace-nowrap">
                          <Badge variant="outline" className="font-mono text-xs">
                            {item.action}
                          </Badge>
                        </TableCell>
                        <TableCell className="whitespace-nowrap">
                          <BoolBadge value={item.ok} trueLabel="成功" falseLabel="失败" />
                        </TableCell>
                        <TableCell className="max-w-[120px] truncate text-xs text-muted-foreground" title={actor}>
                          {actor}
                        </TableCell>
                        <TableCell className="max-w-[160px] truncate font-mono text-xs" title={target}>
                          {target}
                        </TableCell>
                        <TableCell className="whitespace-nowrap">
                          {item.trace_id ? (
                            <CopyableId
                              value={item.trace_id}
                              display={item.trace_id.length > 14 ? `${item.trace_id.slice(0, 14)}...` : item.trace_id}
                              label={`Trace ID ${item.trace_id}`}
                            />
                          ) : (
                            <span className="text-muted-foreground">-</span>
                          )}
                        </TableCell>
                        <TableCell className="max-w-[220px] truncate text-xs" title={preview}>
                          {preview}
                        </TableCell>
                      </TableRow>
                      {expanded && (
                        <TableRow className="bg-muted/30 hover:bg-muted/30">
                          <TableCell colSpan={9} className="whitespace-normal px-6 py-4">
                            <div className="grid gap-4 text-sm md:grid-cols-2">
                              <div className="space-y-2">
                                <div className="text-xs font-medium text-muted-foreground">操作元信息</div>
                                <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 rounded-lg border bg-card p-3 text-xs">
                                  <dt className="text-muted-foreground">状态</dt>
                                  <dd className="font-mono">{item.status || '-'}</dd>
                                  <dt className="text-muted-foreground">目标对象</dt>
                                  <dd className="font-mono">{target}</dd>
                                  <dt className="text-muted-foreground">执行者</dt>
                                  <dd className="font-mono">{actor}</dd>
                                  <dt className="text-muted-foreground">完整说明</dt>
                                  <dd className="break-words">{item.detail || '（无附加说明）'}</dd>
                                </dl>
                              </div>
                              <div className="space-y-2">
                                <div className="text-xs font-medium text-muted-foreground">Payload 载荷</div>
                                <pre className="max-h-56 overflow-auto rounded-lg border bg-card p-3 font-mono text-xs leading-relaxed text-foreground">
                                  {JSON.stringify(item.payload ?? {}, null, 2)}
                                </pre>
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

          <div className="flex flex-wrap items-center justify-between gap-3 text-xs text-muted-foreground">
            <span className="tabular-nums">
              第 {safePageIndex + 1} / {totalPages} 页 · 显示 {safePageIndex * PAGE_SIZE + 1}–
              {Math.min((safePageIndex + 1) * PAGE_SIZE, allItems.length)} 条，已加载 {allItems.length} 条（总计 {backendTotal} 条）
            </span>
            <div className="flex items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={() => setPageIndex((p) => Math.max(0, p - 1))}
                disabled={safePageIndex === 0}
              >
                上一页
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={() => setPageIndex((p) => Math.min(totalPages - 1, p + 1))}
                disabled={safePageIndex >= totalPages - 1}
              >
                下一页
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
