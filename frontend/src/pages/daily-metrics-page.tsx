import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { createAdminApi, type DailyMetricPoint } from '@/lib/admin-api'
import { cn } from '@/lib/utils'
import { StatCard } from '@/components/stat-card'
import { EmptyState } from '@/components/empty-state'
import { QueryErrorBanner } from '@/components/query-error-banner'
import { CardGridSkeleton, TableSkeleton } from '@/components/table-skeleton'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import {
  Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow,
} from '@/components/ui/table'
import { ArrowUpDown, BarChart3, RefreshCw } from 'lucide-react'

const api = createAdminApi()

const WINDOW_OPTIONS = [
  { days: 7, label: '近 7 天' },
  { days: 14, label: '近 14 天' },
  { days: 30, label: '近 30 天' },
] as const

interface NormalizedDayMetric {
  date: string
  comments: number
  jobs: number
  published: number
  failed: number
  pending: number
  skipped: number
  publishRate: number | null
}

function normalizeDayPoint(point: DailyMetricPoint): NormalizedDayMetric {
  const comments = point.comments ?? point.comment_count ?? 0
  const jobs = point.jobs ?? point.job_count ?? point.total ?? 0
  const published = point.published ?? point.published_count ?? 0
  const failed = point.failed ?? point.failed_count ?? 0
  const pending = (point.queued ?? 0) + (point.manual_queue ?? 0)
  const skipped = (point.skipped ?? point.skipped_count ?? 0) + (point.dedupe_skipped ?? 0) + (point.blocked ?? 0)
  const publishRate = jobs > 0 ? (published / jobs) * 100 : null
  return {
    date: point.date,
    comments,
    jobs,
    published,
    failed,
    pending,
    skipped,
    publishRate,
  }
}

export function DailyMetricsPage() {
  const [days, setDays] = useState<(typeof WINDOW_OPTIONS)[number]['days']>(7)
  const [tableDesc, setTableDesc] = useState(true)

  const metricsQuery = useQuery({
    queryKey: ['daily-metrics', { days }],
    queryFn: () => api.getDailyMetrics({ days }),
  })

  const normalizedDays = useMemo(() => {
    const raw = Array.isArray(metricsQuery.data?.items) ? metricsQuery.data.items : []
    return raw.map(normalizeDayPoint).sort((a, b) => a.date.localeCompare(b.date))
  }, [metricsQuery.data?.items])

  const tableRows = useMemo(
    () => (tableDesc ? [...normalizedDays].reverse() : normalizedDays),
    [normalizedDays, tableDesc],
  )

  const aggregates = useMemo(() => {
    let comments = 0
    let jobs = 0
    let published = 0
    let failed = 0
    let pending = 0
    let skipped = 0
    for (const row of normalizedDays) {
      comments += row.comments
      jobs += row.jobs
      published += row.published
      failed += row.failed
      pending += row.pending
      skipped += row.skipped
    }
    const publishRateLabel = jobs > 0 ? `${((published / jobs) * 100).toFixed(1)}%` : '0.0%'
    const maxVolume = Math.max(
      1,
      ...normalizedDays.map((row) => Math.max(row.comments, row.jobs)),
    )
    return { comments, jobs, published, failed, pending, skipped, publishRateLabel, maxVolume }
  }, [normalizedDays])

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">每日指标趋势</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            按日汇总评论接入量、任务吞吐与发布转化表现
          </p>
        </div>
        <Button
          variant="outline"
          onClick={() => void metricsQuery.refetch()}
          disabled={metricsQuery.isFetching}
          aria-busy={metricsQuery.isFetching}
        >
          <RefreshCw
            className={`mr-2 h-4 w-4 ${metricsQuery.isFetching ? 'animate-spin' : ''}`}
            aria-hidden="true"
            focusable="false"
          />
          刷新指标
        </Button>
      </div>

      {/* Date Window Selector */}
      <div className="flex flex-wrap items-center gap-2" role="group" aria-label="统计周期选择">
        {WINDOW_OPTIONS.map((opt) => {
          const active = days === opt.days
          return (
            <button
              key={opt.days}
              type="button"
              aria-pressed={active}
              onClick={() => setDays(opt.days)}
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

      {metricsQuery.isError && (
        <QueryErrorBanner
          title="每日指标数据加载失败"
          error={metricsQuery.error}
          onRetry={() => void metricsQuery.refetch()}
          retrying={metricsQuery.isFetching}
        />
      )}

      {/* Aggregate KPI Cards */}
      {metricsQuery.isLoading ? (
        <CardGridSkeleton count={6} />
      ) : (
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-6">
          <StatCard label="评论总数" value={aggregates.comments} hint={`近 ${days} 天累计`} />
          <StatCard label="任务总数" value={aggregates.jobs} hint="生成回复任务" />
          <StatCard label="已发布数" value={aggregates.published} color="text-success" hint="成功外发回复" />
          <StatCard label="发布成功率" value={aggregates.publishRateLabel} color="text-primary" hint="已发布 / 任务总数" />
          <StatCard
            label="失败数"
            value={aggregates.failed}
            color={aggregates.failed > 0 ? 'text-destructive' : 'text-muted-foreground'}
            hint={aggregates.failed > 0 ? '建议检查任务与网关日志' : '窗口内零失败'}
          />
          <StatCard
            label="跳过 / 拦截"
            value={aggregates.skipped}
            hint={`排队/待审 ${aggregates.pending}`}
          />
        </div>
      )}

      {metricsQuery.isLoading ? (
        <TableSkeleton rows={6} columns={7} />
      ) : normalizedDays.length === 0 ? (
        <EmptyState
          icon={BarChart3}
          title={`近 ${days} 天暂无按日指标记录`}
          description="所选统计周期内还没有采集到评论或生成任务，可切换更长时间窗口查看历史趋势。"
          action={
            days !== 30 ? (
              <Button variant="outline" size="sm" onClick={() => setDays(30)}>
                切换到近 30 天
              </Button>
            ) : undefined
          }
        />
      ) : (
        <>
          {/* Visual Trend Breakdown */}
          <Card>
            <CardHeader>
              <CardTitle><h2>近 {days} 天吞吐与状态分布</h2></CardTitle>
              <CardDescription>对比每日评论入站量与回复任务的发布 / 待审 / 失败 / 跳过结构</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="flex flex-wrap items-center gap-4 text-xs text-muted-foreground">
                <span className="inline-flex items-center gap-1.5">
                  <span className="size-2.5 rounded-sm bg-info" aria-hidden="true" />
                  评论数
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="size-2.5 rounded-sm bg-success" aria-hidden="true" />
                  已发布
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="size-2.5 rounded-sm bg-warning" aria-hidden="true" />
                  排队 / 待审
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="size-2.5 rounded-sm bg-error" aria-hidden="true" />
                  失败
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="size-2.5 rounded-sm bg-muted-foreground/45" aria-hidden="true" />
                  跳过 / 拦截
                </span>
              </div>

              <div className="space-y-3">
                {normalizedDays.map((row) => {
                  const commentPct = Math.round((row.comments / aggregates.maxVolume) * 100)
                  const jobScale = row.jobs / aggregates.maxVolume
                  const publishedPct = row.jobs > 0 ? (row.published / row.jobs) * jobScale * 100 : 0
                  const pendingPct = row.jobs > 0 ? (row.pending / row.jobs) * jobScale * 100 : 0
                  const failedPct = row.jobs > 0 ? (row.failed / row.jobs) * jobScale * 100 : 0
                  const skippedPct = row.jobs > 0 ? (row.skipped / row.jobs) * jobScale * 100 : 0

                  return (
                    <div key={row.date} className="space-y-1.5 rounded-lg border bg-background/50 p-3">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <span className="font-mono font-medium text-foreground">{row.date}</span>
                        <span className="tabular-nums text-muted-foreground">
                          评论 {row.comments} · 任务 {row.jobs} · 发布 {row.published} · 失败 {row.failed} · 跳过 {row.skipped}
                        </span>
                      </div>
                      <div className="space-y-1" aria-hidden="true">
                        <div className="h-2 w-full overflow-hidden rounded-full bg-muted">
                          <div
                            className="h-full rounded-full bg-info transition-[width]"
                            style={{ width: `${commentPct}%` }}
                          />
                        </div>
                        <div className="flex h-2.5 w-full overflow-hidden rounded-full bg-muted">
                          {publishedPct > 0 && (
                            <div className="h-full bg-success" style={{ width: `${publishedPct}%` }} />
                          )}
                          {pendingPct > 0 && (
                            <div className="h-full bg-warning" style={{ width: `${pendingPct}%` }} />
                          )}
                          {failedPct > 0 && (
                            <div className="h-full bg-error" style={{ width: `${failedPct}%` }} />
                          )}
                          {skippedPct > 0 && (
                            <div className="h-full bg-muted-foreground/45" style={{ width: `${skippedPct}%` }} />
                          )}
                        </div>
                      </div>
                    </div>
                  )
                })}
              </div>
            </CardContent>
          </Card>

          {/* Accessible Daily Metrics Table */}
          <Card>
            <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3">
              <div>
                <CardTitle><h2>按日明细表</h2></CardTitle>
                <CardDescription>共 {normalizedDays.length} 天存在活动记录</CardDescription>
              </div>
              <Button
                variant="outline"
                size="sm"
                onClick={() => setTableDesc((prev) => !prev)}
              >
                <ArrowUpDown className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" focusable="false" />
                {tableDesc ? '最新日期优先' : '最早日期优先'}
              </Button>
            </CardHeader>
            <CardContent>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="whitespace-nowrap">日期</TableHead>
                    <TableHead className="whitespace-nowrap text-right">评论数</TableHead>
                    <TableHead className="whitespace-nowrap text-right">任务数</TableHead>
                    <TableHead className="whitespace-nowrap text-right">已发布</TableHead>
                    <TableHead className="whitespace-nowrap text-right">失败</TableHead>
                    <TableHead className="whitespace-nowrap text-right">排队 / 待审</TableHead>
                    <TableHead className="whitespace-nowrap text-right">跳过 / 拦截</TableHead>
                    <TableHead className="whitespace-nowrap text-right">发布率</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {tableRows.map((row) => (
                    <TableRow key={row.date}>
                      <TableCell className="whitespace-nowrap font-mono text-xs">{row.date}</TableCell>
                      <TableCell className="whitespace-nowrap text-right tabular-nums">{row.comments}</TableCell>
                      <TableCell className="whitespace-nowrap text-right tabular-nums">{row.jobs}</TableCell>
                      <TableCell className="whitespace-nowrap text-right tabular-nums text-success">{row.published}</TableCell>
                      <TableCell
                        className={cn(
                          'whitespace-nowrap text-right tabular-nums',
                          row.failed > 0 ? 'font-medium text-destructive' : 'text-muted-foreground',
                        )}
                      >
                        {row.failed}
                      </TableCell>
                      <TableCell className="whitespace-nowrap text-right tabular-nums">{row.pending}</TableCell>
                      <TableCell className="whitespace-nowrap text-right tabular-nums text-muted-foreground">
                        {row.skipped}
                      </TableCell>
                      <TableCell className="whitespace-nowrap text-right tabular-nums">
                        {row.publishRate != null ? `${row.publishRate.toFixed(1)}%` : '-'}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
                <TableFooter>
                  <TableRow>
                    <TableCell className="font-semibold">周期合计</TableCell>
                    <TableCell className="text-right font-semibold tabular-nums">{aggregates.comments}</TableCell>
                    <TableCell className="text-right font-semibold tabular-nums">{aggregates.jobs}</TableCell>
                    <TableCell className="text-right font-semibold tabular-nums text-success">{aggregates.published}</TableCell>
                    <TableCell className="text-right font-semibold tabular-nums text-destructive">{aggregates.failed}</TableCell>
                    <TableCell className="text-right font-semibold tabular-nums">{aggregates.pending}</TableCell>
                    <TableCell className="text-right font-semibold tabular-nums">{aggregates.skipped}</TableCell>
                    <TableCell className="text-right font-semibold tabular-nums">{aggregates.publishRateLabel}</TableCell>
                  </TableRow>
                </TableFooter>
              </Table>
            </CardContent>
          </Card>
        </>
      )}
    </div>
  )
}
