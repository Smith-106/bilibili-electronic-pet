import { useState } from 'react'
import { Link } from 'react-router-dom'
import { createAdminApi, type Job } from '@/lib/admin-api'
import { safeCount, formatIsoDateTime, cn } from '@/lib/utils'
import { StatusBadge } from '@/components/status-badge'
import { Skeleton } from '@/components/ui/skeleton'
import { Button } from '@/components/ui/button'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Loader2 } from 'lucide-react'

const api = createAdminApi()

type SignalFormat = 'configured' | 'enabled' | 'ready' | 'count'

interface SignalSpec {
  label: string
  path: readonly string[]
  format?: SignalFormat
}

interface SignalEntry {
  label: string
  value: string
}

interface ReadinessSignalSource extends Record<string, unknown> {
  bilibili_diagnostics?: { effective_publish_mode?: unknown } | null
  delivery_signals?: { effective_publish_mode?: unknown } | null
  effective_publish_mode?: unknown
}

// 单一命名真源: 全部读取 /readiness 实际返回的 snake_case 嵌套路径, 不再做 camelCase 双拼兜底。
const RUNTIME_SIGNAL_SPECS: readonly SignalSpec[] = [
  { label: 'LLM 提供方', path: ['config', 'llm_provider'] },
  { label: '搜索提供方', path: ['config', 'search_provider'] },
  { label: '发布模式', path: ['publish', 'mode'] },
  { label: 'LLM Key', path: ['config', 'llm_api_key_configured'], format: 'configured' },
  { label: '搜索 Key', path: ['config', 'search_api_key_configured'], format: 'configured' },
  { label: 'Webhook', path: ['publish', 'webhook_url_configured'], format: 'configured' },
  { label: 'B 站采集', path: ['publish', 'bilibili_enabled'], format: 'enabled' },
  { label: 'B 站发布', path: ['publish', 'bilibili_publish_enabled'], format: 'enabled' },
  { label: 'Kill Switch', path: ['kill_switch'], format: 'enabled' },
]

const READINESS_SIGNAL_SPECS: readonly SignalSpec[] = [
  { label: '基础就绪', path: ['foundation_ready'], format: 'ready' },
  { label: '交付就绪', path: ['delivery_ready'], format: 'ready' },
  { label: '基础阻塞', path: ['foundation_blockers'], format: 'count' },
  { label: '交付阻塞', path: ['delivery_blockers'], format: 'count' },
  { label: '能力阻塞', path: ['delivery_capability_blockers'], format: 'count' },
]

// 单一路径读取 (替代原 getFirstValue 多 key 兼容)
function getPathValue(record: unknown, path: readonly string[]): unknown {
  let current: unknown = record
  for (const key of path) {
    if (current == null || typeof current !== 'object') return undefined
    current = (current as Record<string, unknown>)[key]
  }
  return current === null || current === '' ? undefined : current
}

function formatSignalValue(value: unknown, format?: SignalFormat): string {
  if (format === 'configured') {
    return value ? '已配置' : '未配置'
  }
  if (format === 'enabled') {
    return value ? '开启' : '关闭'
  }
  if (format === 'ready') {
    return value ? '就绪' : '阻塞'
  }
  if (format === 'count') {
    return Array.isArray(value) ? `${value.length}项` : String(value ?? '0')
  }
  if (typeof value === 'boolean') {
    return value ? '是' : '否'
  }
  return String(value)
}

function buildSignals(record: unknown, specs: readonly SignalSpec[]): SignalEntry[] {
  const result: SignalEntry[] = []
  for (const spec of specs) {
    const value = getPathValue(record, spec.path)
    if (value === undefined) {
      continue
    }
    result.push({
      label: spec.label,
      value: formatSignalValue(value, spec.format),
    })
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
  if (!readiness || typeof readiness !== 'object' || Array.isArray(readiness)) {
    return []
  }

  const readinessObj = readiness as ReadinessSignalSource
  const entries = buildSignals(readinessObj, READINESS_SIGNAL_SPECS)

  const effectivePublishMode = resolveEffectivePublishMode(readinessObj)
  if (effectivePublishMode) {
    entries.unshift({
      label: '发布模式',
      value: effectivePublishMode,
    })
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
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return []
  }
  const entries: SignalEntry[] = []
  for (const [key, raw] of Object.entries(value)) {
    const nextKey = prefix ? `${prefix}.${key}` : key
    if (raw == null || raw === '') {
      continue
    }
    if (typeof raw === 'object' && !Array.isArray(raw)) {
      entries.push(...flattenObservabilityEntries(raw, nextKey))
      continue
    }
    if (Array.isArray(raw)) {
      if (raw.length > 0) {
        entries.push({ label: humanizeKey(nextKey), value: `${raw.length}项` })
      }
      continue
    }
    entries.push({ label: humanizeKey(nextKey), value: String(raw) })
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
    queryKey: ['gatewayLogs', { limit: 20 }],
    queryFn: () => api.getGatewayLogs({ limit: 20 }),
  })

  const hasQueryError =
    errorOverview || errorJobs || errorAudit || errorObs || errorReady || errorGatewayLogs

  const gwItems = Array.isArray(gatewayLogs?.items) ? gatewayLogs.items : []
  const gwCount = typeof gatewayLogs?.total === 'number' ? gatewayLogs.total : gwItems.length

  const runtimeSignals = (() => {
    const readiness = readinessStatus || {}
    // 运行时配置信号 (LLM/搜索/发布/B站/kill_switch) 与就绪信号同源自 /readiness。
    return [...buildSignals(readiness, RUNTIME_SIGNAL_SPECS), ...buildReadinessSignals(readiness)]
  })()

  const observabilitySignals = flattenObservabilityEntries(observabilitySummary?.summary || observabilitySummary || {}).slice(0, 6)
  const observabilityEmptyText = observabilitySummary?.ok ? '当前窗口暂无可观测数据' : '未返回可观测性摘要'

  async function handleRefresh() {
    setRefreshing(true)
    // INT-001: refresh 期间 disabled 防重复点击
    try {
      // H-01: 全站缓存失效 → 6 个 useQuery 自动 refetch（替代 6 个裸 api.* 假刷新）
      await queryClient.invalidateQueries()
    } finally {
      setRefreshing(false)
    }
  }

  const ov = overview || {}
  const jobItems: Job[] = Array.isArray(jobs?.items) ? jobs.items : []

  const stats = [
    { label: '评论总数', value: safeCount(ov.total_comments) },
    { label: '任务总数', value: safeCount(ov.total_jobs) },
    { label: '已发布', value: safeCount(ov.total_published) },
    { label: '人工队列', value: safeCount(ov.pending_review) },
    { label: '失败数', value: safeCount(ov.total_failed) },
    { label: '网关事件', value: safeCount(gwCount) },
  ]

  if (loadingOverview || loadingJobs || loadingAudit || loadingObs || loadingReady || loadingGatewayLogs) {
    return (
      <div className="space-y-6">
        <Skeleton className="h-[48px] w-full" />
        <div className="@container/stat-grid">
          <div className="grid grid-cols-2 gap-3 @3xl/stat-grid:grid-cols-3 @5xl/stat-grid:grid-cols-6">
            {[...Array(6)].map((_, i) => (
              <Skeleton key={i} className="h-[100px]" />
            ))}
          </div>
        </div>
        <Skeleton className="h-[200px] w-full" />
      </div>
    )
  }

  return (
    <div className="space-y-6">
      {/* Page Header */}
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-bold tracking-tight">系统概览</h1>
        <Button onClick={handleRefresh} disabled={refreshing} aria-busy={refreshing}>
          {refreshing && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
          {refreshing ? '刷新中...' : '刷新数据'}
        </Button>
      </div>

      {hasQueryError && (
        <div
          role="alert"
          className="flex items-center justify-between rounded-xl border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive"
        >
          <span>部分概览数据加载失败，当前展示可能不完整。</span>
          <Button variant="outline" size="sm" onClick={handleRefresh} disabled={refreshing}>
            重试加载
          </Button>
        </div>
      )}

      {/* Stats Grid — featured first tile breaks the equal-weight grid.
          Container-query columns: component-level responsive (Round-2 RC-8). */}
      <div className="@container/stat-grid">
        <div className="grid grid-cols-2 gap-3 @3xl/stat-grid:grid-cols-3 @5xl/stat-grid:grid-cols-6">
          {stats.map((stat, i) => (
            <div
              key={stat.label}
              role="group"
              aria-label={`${stat.label}: ${stat.value}`}
              className={cn(
                'rounded-xl border bg-card p-4 shadow-none',
                i === 0 && 'col-span-2',
              )}
            >
              <div className="text-sm font-medium text-muted-foreground">{stat.label}</div>
              <div className={cn('mt-2 font-semibold', i === 0 ? 'text-3xl' : 'text-xl')}>{stat.value}</div>
            </div>
          ))}
        </div>
      </div>

      {/* Sections as tabs — progressive disclosure (Round-2 RC-4): the ~20
          data points live behind 3 tabs instead of 4 equal-weight cards
          competing for attention. Jobs (the primary workflow) is default. */}
      <Tabs defaultValue="jobs">
        <TabsList>
          <TabsTrigger value="jobs">最近任务</TabsTrigger>
          <TabsTrigger value="audit">审计摘要</TabsTrigger>
          <TabsTrigger value="signals">系统信号</TabsTrigger>
        </TabsList>

        <TabsContent value="jobs">
          <div className="rounded-xl border bg-card shadow-none">
            <div className="border-b px-6 py-4 flex items-center justify-between">
              <span className="font-semibold">最近任务</span>
              <Link to="/jobs" className="text-sm text-primary hover:underline">
                查看全部
              </Link>
            </div>
            <div className="overflow-x-auto">
              <table className="min-w-full divide-y divide-border">
                <thead className="bg-muted/50">
                  <tr>
                    <th className="px-4 py-2 text-left text-sm font-medium uppercase text-muted-foreground md:text-xs">ID</th>
                    <th className="px-4 py-2 text-left text-sm font-medium uppercase text-muted-foreground md:text-xs">状态</th>
                    <th className="px-4 py-2 text-left text-sm font-medium uppercase text-muted-foreground md:text-xs">评论摘要</th>
                    <th className="px-4 py-2 text-left text-sm font-medium uppercase text-muted-foreground md:text-xs">时间</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border bg-card">
                  {jobItems.length === 0 ? (
                    <tr>
                      <td colSpan={4} className="px-4 py-6 text-center text-sm text-muted-foreground">
                        暂无任务。新评论进入流水线后会显示在这里。
                      </td>
                    </tr>
                  ) : (
                    jobItems.map((j) => (
                      <tr key={j.id} className="hover:bg-accent/50">
                        <td className="px-4 py-3 text-sm" title={String(j.id)}>
                          {String(j.id).substring(0, 8)}
                        </td>
                        <td className="px-4 py-3">
                          <StatusBadge status={j.status} />
                        </td>
                        <td className="px-4 py-3 text-sm max-w-xs truncate" title={j.comment_text ?? undefined}>
                          {j.comment_text?.substring(0, 60)}
                        </td>
                        <td className="px-4 py-3 text-sm text-muted-foreground">{formatIsoDateTime(j.created_at)}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </TabsContent>

        <TabsContent value="audit">
          <div className="rounded-xl border bg-card shadow-none">
            <div className="border-b px-6 py-4 font-semibold">审计摘要 (7 天)</div>
            <div className="p-6">
              <div className="grid grid-cols-3 gap-3">
                <div className="text-center rounded-md bg-muted/50 p-4">
                  <div className="text-sm text-muted-foreground">总操作</div>
                  <div className="mt-2 text-xl font-semibold">{safeCount(auditSummary?.total)}</div>
                </div>
                <div className="text-center rounded-md bg-muted/50 p-4">
                  <div className="text-sm text-muted-foreground">成功</div>
                  <div className="mt-2 text-xl font-semibold text-success">{safeCount(auditSummary?.ok_count)}</div>
                </div>
                <div className="text-center rounded-md bg-muted/50 p-4">
                  <div className="text-sm text-muted-foreground">失败</div>
                  <div className="mt-2 text-xl font-semibold text-destructive">{safeCount(auditSummary?.failed_count)}</div>
                </div>
              </div>
            </div>
          </div>
        </TabsContent>

        <TabsContent value="signals">
          {/* Runtime + observability signals merged into one disclosed panel */}
          <div className="rounded-xl border bg-card shadow-none">
            <div className="border-b px-6 py-4 font-semibold">运行时能力</div>
            <div className="p-6">
              {runtimeSignals.length === 0 ? (
                <div className="text-sm text-muted-foreground">未返回运行时配置摘要</div>
              ) : (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  {runtimeSignals.map((signal) => (
                    <div key={signal.label} className="rounded-md bg-muted/50 p-4">
                      <div className="text-sm text-muted-foreground">{signal.label}</div>
                      <div className="mt-1 text-base font-medium">{signal.value}</div>
                    </div>
                  ))}
                </div>
              )}
            </div>
            <div className="border-b px-6 py-4 font-semibold">可观测性摘要 (120 分钟)</div>
            <div className="p-6">
              {observabilitySignals.length === 0 ? (
                <div className="text-sm text-muted-foreground">{observabilityEmptyText}</div>
              ) : (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  {observabilitySignals.map((signal, idx) => (
                    <div key={idx} className="rounded-md bg-muted/50 p-4">
                      <div className="text-sm text-muted-foreground">{signal.label}</div>
                      <div className="mt-1 text-base font-medium">{signal.value}</div>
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
