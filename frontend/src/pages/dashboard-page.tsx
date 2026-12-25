import { useState } from 'react'
import { Link } from 'react-router-dom'
import { createAdminApi, type Job } from '@/lib/admin-api'
import { safeCount } from '@/lib/utils'
import { StatusBadge } from '@/components/status-badge'
import { StatCard } from '@/components/stat-card'
import { CopyableId } from '@/components/copyable-id'
import { Timestamp } from '@/components/timestamp'
import { CardGridSkeleton, TableSkeleton } from '@/components/table-skeleton'
import { Skeleton } from '@/components/ui/skeleton'
import { Button } from '@/components/ui/button'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from '@/components/ui/table'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Loader2, RefreshCw } from 'lucide-react'

const api = createAdminApi()
const GATEWAY_LOGS_PAGE_LIMIT = 20
const DASHBOARD_QUERY_KEYS = new Set([
  'overview',
  'jobs',
  'auditSummary',
  'observabilitySummary',
  'readinessStatus',
  'gatewayLogs',
])

type SignalFormat = 'configured' | 'enabled' | 'ready' | 'count'

interface SignalSpec {
  id: string
  label: string
  path: readonly string[]
  format?: SignalFormat
}

interface SignalEntry {
  id: string
  label: string
  value: string
}

interface ReadinessSignalSource extends Record<string, unknown> {
  bilibili_diagnostics?: { effective_publish_mode?: unknown } | null
  delivery_signals?: { effective_publish_mode?: unknown } | null
  effective_publish_mode?: unknown
}

// 单一命名真源: 全部读取 /readiness 实际返回的 snake_case 嵌套路径
const RUNTIME_SIGNAL_SPECS: readonly SignalSpec[] = [
  { id: 'runtime:llm_provider', label: 'LLM 提供方', path: ['config', 'llm_provider'] },
  { id: 'runtime:search_provider', label: '搜索提供方', path: ['config', 'search_provider'] },
  { id: 'runtime:publish_mode', label: '配置发布模式', path: ['publish', 'mode'] },
  { id: 'runtime:llm_key', label: 'LLM Key', path: ['config', 'llm_api_key_configured'], format: 'configured' },
  { id: 'runtime:search_key', label: '搜索 Key', path: ['config', 'search_api_key_configured'], format: 'configured' },
  { id: 'runtime:webhook', label: 'Webhook', path: ['publish', 'webhook_url_configured'], format: 'configured' },
  { id: 'runtime:bili_enabled', label: 'B 站采集', path: ['publish', 'bilibili_enabled'], format: 'enabled' },
  { id: 'runtime:bili_publish', label: 'B 站发布', path: ['publish', 'bilibili_publish_enabled'], format: 'enabled' },
  { id: 'runtime:kill_switch', label: 'Kill Switch', path: ['kill_switch'], format: 'enabled' },
]

const READINESS_SIGNAL_SPECS: readonly SignalSpec[] = [
  { id: 'readiness:foundation_ready', label: '基础就绪', path: ['foundation_ready'], format: 'ready' },
  { id: 'readiness:delivery_ready', label: '交付就绪', path: ['delivery_ready'], format: 'ready' },
  { id: 'readiness:foundation_blockers', label: '基础阻塞', path: ['foundation_blockers'], format: 'count' },
  { id: 'readiness:delivery_blockers', label: '交付阻塞', path: ['delivery_blockers'], format: 'count' },
  { id: 'readiness:capability_blockers', label: '能力阻塞', path: ['delivery_capability_blockers'], format: 'count' },
]

function getPathValue(record: unknown, path: readonly string[]): unknown {
  let current: unknown = record
  for (const key of path) {
    if (current == null || typeof current !== 'object') return undefined
    current = (current as Record<string, unknown>)[key]
  }
  return current === null || current === '' ? undefined : current
}

function formatSignalValue(value: unknown, format?: SignalFormat): string {
  if (format === 'configured') return value ? '已配置' : '未配置'
  if (format === 'enabled') return value ? '开启' : '关闭'
  if (format === 'ready') return value ? '就绪' : '阻塞'
  if (format === 'count') return Array.isArray(value) ? `${value.length} 项` : String(value ?? '0')
  if (typeof value === 'boolean') return value ? '是' : '否'
  return String(value)
}

function buildSignals(record: unknown, specs: readonly SignalSpec[]): SignalEntry[] {
  const result: SignalEntry[] = []
  for (const spec of specs) {
    const value = getPathValue(record, spec.path)
    if (value === undefined) continue
    result.push({ id: spec.id, label: spec.label, value: formatSignalValue(value, spec.format) })
  }
  return result
}

function resolveEffectivePublishMode(readiness: ReadinessSignalSource): string {
  const mode = readiness?.bilibili_diagnostics?.effective_publish_mode
    ?? readiness?.delivery_signals?.effective_publish_mode
    ?? readiness?.effective_publish_mode
  return typeof mode === 'string' && mode.trim() ? mode.trim() : ''
}

function buildReadinessSignals(readiness: unknown): SignalEntry[] {
  if (!readiness || typeof readiness !== 'object' || Array.isArray(readiness)) return []
  const readinessObj = readiness as ReadinessSignalSource
  const entries = buildSignals(readinessObj, READINESS_SIGNAL_SPECS)
  const effectivePublishMode = resolveEffectivePublishMode(readinessObj)
  if (effectivePublishMode) {
    entries.unshift({ id: 'readiness:effective_publish_mode', label: '生效发布模式', value: effectivePublishMode })
  }
  return entries
}

function humanizeKey(key: string): string {
  return String(key)
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[._]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function flattenObservabilityEntries(value: unknown, prefix = ''): SignalEntry[] {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return []
  const entries: SignalEntry[] = []
  for (const [key, raw] of Object.entries(value)) {
    const nextKey = prefix ? `${prefix}.${key}` : key
    if (raw == null || raw === '') continue
    if (typeof raw === 'object' && !Array.isArray(raw)) {
      entries.push(...flattenObservabilityEntries(raw, nextKey))
      continue
    }
    if (Array.isArray(raw)) {
      if (raw.length > 0) entries.push({ id: `obs:${nextKey}`, label: humanizeKey(nextKey), value: `${raw.length} 项` })
      continue
    }
    entries.push({ id: `obs:${nextKey}`, label: humanizeKey(nextKey), value: String(raw) })
  }
  return entries
}

export function DashboardPage() {
  const [refreshing, setRefreshing] = useState(false)
  const queryClient = useQueryClient()

  const { data: overview, isLoading: loadingOverview, isError: errorOverview } = useQuery({
    queryKey: ['overview'],
    queryFn: () => api.getOverview(),
  })

  const { data: jobs, isLoading: loadingJobs, isError: errorJobs } = useQuery({
    queryKey: ['jobs', { limit: 5 }],
    queryFn: () => api.getJobs({ limit: 5 }),
  })

  const { data: auditSummary, isLoading: loadingAudit, isError: errorAudit } = useQuery({
    queryKey: ['auditSummary', { days: 7 }],
    queryFn: () => api.getAuditSummary({ days: 7 }),
  })

  const { data: observabilitySummary, isLoading: loadingObs, isError: errorObs } = useQuery({
    queryKey: ['observabilitySummary', { windowMinutes: 120 }],
    queryFn: () => api.getObservabilitySummary({ windowMinutes: 120 }),
  })

  const { data: readinessStatus, isLoading: loadingReady, isError: errorReady } = useQuery({
    queryKey: ['readinessStatus'],
    queryFn: () => api.getReadinessStatus(),
  })

  const { data: gatewayLogs, isLoading: loadingGatewayLogs, isError: errorGatewayLogs } = useQuery({
    queryKey: ['gatewayLogs', { limit: GATEWAY_LOGS_PAGE_LIMIT }],
    queryFn: () => api.getGatewayLogs({ limit: GATEWAY_LOGS_PAGE_LIMIT }),
  })

  const hasQueryError =
    errorOverview || errorJobs || errorAudit || errorObs || errorReady || errorGatewayLogs

  const gwRecord = (gatewayLogs && typeof gatewayLogs === 'object' ? gatewayLogs : {}) as Record<string, unknown>
  const gwItems = Array.isArray(gatewayLogs?.items) ? gatewayLogs.items : []
  const explicitGwTotal =
    typeof gwRecord.total === 'number' && Number.isFinite(gwRecord.total)
      ? gwRecord.total
      : typeof gwRecord.count === 'number' && Number.isFinite(gwRecord.count)
        ? gwRecord.count
        : null
  const gwTruncated = explicitGwTotal === null && gwItems.length >= GATEWAY_LOGS_PAGE_LIMIT
  const gwDisplayValue: number | string =
    explicitGwTotal !== null
      ? safeCount(explicitGwTotal)
      : gwTruncated
        ? `${safeCount(gwItems.length)}+`
        : safeCount(gwItems.length)
  const gwHint = gwTruncated ? `已达单页上限 ${GATEWAY_LOGS_PAGE_LIMIT}` : undefined

  const runtimeSignals = (() => {
    const readiness = readinessStatus || {}
    return [...buildSignals(readiness, RUNTIME_SIGNAL_SPECS), ...buildReadinessSignals(readiness)]
  })()

  const observabilitySignals = flattenObservabilityEntries(
    observabilitySummary?.summary || observabilitySummary || {},
  ).slice(0, 6)
  const observabilityEmptyText = observabilitySummary?.ok ? '当前窗口暂无可观测数据' : '未返回可观测性摘要'

  async function handleRefresh() {
    setRefreshing(true)
    try {
      await queryClient.invalidateQueries({
        predicate: (query) => DASHBOARD_QUERY_KEYS.has(String(query.queryKey[0])),
      })
    } finally {
      setRefreshing(false)
    }
  }

  const ov = overview || {}
  const jobItems: Job[] = Array.isArray(jobs?.items) ? jobs.items : []
  const pendingReview = safeCount(ov.pending_review)
  const totalFailed = safeCount(ov.total_failed)

  // 仅等待顶部核心 KPI 卡片就绪，下方各 Tab 面板独立渐进加载
  if (loadingOverview || loadingGatewayLogs) {
    return (
      <div className="space-y-6">
        <div className="flex items-center justify-between">
          <Skeleton className="h-8 w-32" />
          <Skeleton className="h-10 w-28" />
        </div>
        <CardGridSkeleton count={6} />
        <TableSkeleton rows={5} columns={4} />
      </div>
    )
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold tracking-tight">系统概览</h1>
        <Button onClick={handleRefresh} disabled={refreshing} aria-busy={refreshing}>
          {refreshing
            ? <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />
            : <RefreshCw className="mr-2 h-4 w-4" aria-hidden="true" />}
          {refreshing ? '刷新中...' : '刷新数据'}
        </Button>
      </div>

      {hasQueryError && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive"
        >
          <span>部分概览数据加载失败，当前展示可能不完整。</span>
          <Button variant="outline" size="sm" onClick={handleRefresh} disabled={refreshing}>
            重试加载
          </Button>
        </div>
      )}

      {/* 均衡 6 卡统计栅格 — 消除 6 列中占 7 格导致的孤儿换行 */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <StatCard label="评论总数" value={safeCount(ov.total_comments)} />
        <StatCard label="任务总数" value={safeCount(ov.total_jobs)} to="/jobs" />
        <StatCard label="已发布" value={safeCount(ov.total_published)} color="text-success" to="/jobs?status=published" />
        <StatCard
          label="人工队列"
          value={pendingReview}
          color={pendingReview > 0 ? 'text-warning' : undefined}
          hint={pendingReview > 0 ? '点击前往审批' : '队列清空'}
          to="/jobs?status=pending_review"
        />
        <StatCard
          label="失败数"
          value={totalFailed}
          color={totalFailed > 0 ? 'text-destructive' : undefined}
          hint={totalFailed > 0 ? '点击排查重试' : undefined}
          to="/jobs?status=failed"
        />
        <StatCard label="网关事件" value={gwDisplayValue} hint={gwHint} to="/gateway" />
      </div>

      <Tabs defaultValue="jobs">
        <TabsList>
          <TabsTrigger value="jobs">最近任务</TabsTrigger>
          <TabsTrigger value="audit">审计摘要</TabsTrigger>
          <TabsTrigger value="signals">系统信号</TabsTrigger>
        </TabsList>

        <TabsContent value="jobs">
          <div className="rounded-xl border bg-card shadow-(--shadow-card)">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b px-6 py-4">
              <h2 className="font-semibold">最近任务</h2>
              <Link to="/jobs" className="text-sm font-medium text-primary hover:underline">
                查看全部
              </Link>
            </div>
            {loadingJobs ? (
              <div className="p-4">
                <TableSkeleton rows={4} columns={4} />
              </div>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="whitespace-nowrap">ID</TableHead>
                    <TableHead className="whitespace-nowrap">状态</TableHead>
                    <TableHead>评论摘要</TableHead>
                    <TableHead className="hidden whitespace-nowrap sm:table-cell">时间</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {jobItems.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={4} className="px-4 py-8 text-center text-sm text-muted-foreground">
                        暂无任务。新评论进入流水线后会显示在这里。
                      </TableCell>
                    </TableRow>
                  ) : (
                    jobItems.map((j) => (
                      <TableRow key={j.id}>
                        <TableCell className="whitespace-nowrap">
                          <CopyableId
                            value={String(j.id)}
                            display={String(j.id).substring(0, 8)}
                            label={`任务 ${String(j.id).substring(0, 8)}`}
                          />
                        </TableCell>
                        <TableCell className="whitespace-nowrap">
                          <StatusBadge status={j.status} />
                        </TableCell>
                        <TableCell className="max-w-[140px] truncate text-sm sm:max-w-xs" title={j.comment_text ?? undefined}>
                          {j.comment_text || '-'}
                        </TableCell>
                        <TableCell className="hidden whitespace-nowrap sm:table-cell">
                          <Timestamp value={j.created_at} />
                        </TableCell>
                      </TableRow>
                    ))
                  )}
                </TableBody>
              </Table>
            )}
          </div>
        </TabsContent>

        <TabsContent value="audit">
          <div className="rounded-xl border bg-card shadow-(--shadow-card)">
            <div className="border-b px-6 py-4">
              <h2 className="font-semibold">审计摘要 (7 天)</h2>
            </div>
            <div className="p-6">
              {loadingAudit ? (
                <CardGridSkeleton count={3} className="grid-cols-1 sm:grid-cols-3 lg:grid-cols-3" />
              ) : (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <div className="rounded-lg bg-muted/50 p-4 text-center">
                    <div className="text-sm text-muted-foreground">总操作</div>
                    <div className="mt-2 text-2xl font-semibold tabular-nums">{safeCount(auditSummary?.total)}</div>
                  </div>
                  <div className="rounded-lg bg-muted/50 p-4 text-center">
                    <div className="text-sm text-muted-foreground">成功</div>
                    <div className="mt-2 text-2xl font-semibold tabular-nums text-success">{safeCount(auditSummary?.ok_count)}</div>
                  </div>
                  <div className="rounded-lg bg-muted/50 p-4 text-center">
                    <div className="text-sm text-muted-foreground">失败</div>
                    <div className="mt-2 text-2xl font-semibold tabular-nums text-destructive">{safeCount(auditSummary?.failed_count)}</div>
                  </div>
                </div>
              )}
            </div>
          </div>
        </TabsContent>

        <TabsContent value="signals">
          <div className="rounded-xl border bg-card shadow-(--shadow-card)">
            <div className="border-b px-6 py-4">
              <h2 className="font-semibold">运行时能力</h2>
            </div>
            <div className="p-6">
              {loadingReady ? (
                <CardGridSkeleton count={4} className="grid-cols-1 sm:grid-cols-2 lg:grid-cols-2" />
              ) : runtimeSignals.length === 0 ? (
                <div className="text-sm text-muted-foreground">未返回运行时配置摘要</div>
              ) : (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  {runtimeSignals.map((signal) => (
                    <div key={signal.id} className="rounded-lg bg-muted/50 p-4">
                      <div className="text-sm text-muted-foreground">{signal.label}</div>
                      <div className="mt-1 text-base font-medium">{signal.value}</div>
                    </div>
                  ))}
                </div>
              )}
            </div>
            <div className="border-t border-b px-6 py-4">
              <h2 className="font-semibold">可观测性摘要 (120 分钟)</h2>
            </div>
            <div className="p-6">
              {loadingObs ? (
                <CardGridSkeleton count={4} className="grid-cols-1 sm:grid-cols-2 lg:grid-cols-2" />
              ) : observabilitySignals.length === 0 ? (
                <div className="text-sm text-muted-foreground">{observabilityEmptyText}</div>
              ) : (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  {observabilitySignals.map((signal) => (
                    <div key={signal.id} className="rounded-lg bg-muted/50 p-4">
                      <div className="text-sm text-muted-foreground">{signal.label}</div>
                      <div className="mt-1 text-base font-medium tabular-nums">{signal.value}</div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </TabsContent>
      </Tabs>
    </div>
  )
}
