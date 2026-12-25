import { Fragment, useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { createAdminApi, type AdminGatewayLogItem } from '@/lib/admin-api'
import { normalizeFilterValue } from '@/lib/utils'
import { humanizeErrorCode } from '@/lib/feedback'
import { StatCard } from '@/components/stat-card'
import { StatusBadge } from '@/components/status-badge'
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
  ChevronDown, ChevronRight, Network, RefreshCw, RotateCcw, Search,
} from 'lucide-react'

const api = createAdminApi()

const PLATFORM_OPTIONS = [
  { value: '__all__', label: '全部平台' },
  { value: 'bilibili', label: 'B 站 (bilibili)' },
  { value: 'qq', label: 'QQ (qq)' },
  { value: 'douyin', label: '抖音 (douyin)' },
  { value: 'kuaishou', label: '快手 (kuaishou)' },
] as const

const STATUS_OPTIONS = [
  { value: '__all__', label: '全部状态' },
  { value: 'published', label: '已发布 (published)' },
  { value: 'failed', label: '失败 (failed)' },
  { value: 'pending', label: '待处理 (pending)' },
  { value: 'shadowbanned', label: '隐身屏蔽 (shadowbanned)' },
] as const

const LIMIT_OPTIONS = [50, 100, 200] as const
const PAGE_SIZE = 20

const PLATFORM_LABELS: Record<string, string> = {
  bilibili: 'B 站',
  qq: 'QQ',
  douyin: '抖音',
  kuaishou: '快手',
}

function GatewayStatusBadge({ status }: { status: string }) {
  if (status === 'shadowbanned') {
    return (
      <Badge variant="secondary" className="bg-badge-warning-bg text-badge-warning-fg" title="shadowbanned">
        隐身屏蔽
      </Badge>
    )
  }
  return <StatusBadge status={status} />
}

function PlatformBadge({ platform }: { platform: string | null | undefined }) {
  const normalized = (platform ?? '').trim().toLowerCase()
  const label = PLATFORM_LABELS[normalized] ?? (normalized || '未指定')
  return (
    <Badge variant="outline" className="bg-badge-info-bg text-badge-info-fg" title={normalized || 'unknown'}>
      {label}
    </Badge>
  )
}

function matchesSearch(item: AdminGatewayLogItem, keyword: string): boolean {
  if (!keyword) return true
  const q = keyword.toLowerCase()
  const fields = [
    String(item.id),
    item.comment_id,
    item.canonical_comment_id ?? '',
    item.reply_hash,
    item.source,
    item.failure_reason ?? '',
    item.reply_text ?? '',
  ]
  return fields.some((field) => field.toLowerCase().includes(q))
}

export function GatewayPage() {
  const [platformFilter, setPlatformFilter] = useState('')
  const [statusFilter, setStatusFilter] = useState('')
  const [sourceInput, setSourceInput] = useState('')
  const [appliedSource, setAppliedSource] = useState('')
  const [keywordInput, setKeywordInput] = useState('')
  const [appliedKeyword, setAppliedKeyword] = useState('')
  const [fetchLimit, setFetchLimit] = useState<number>(100)
  const [pageIndex, setPageIndex] = useState(0)
  const [expandedIds, setExpandedIds] = useState<Set<number>>(new Set())

  const logsQuery = useQuery({
    queryKey: ['gateway-logs', { limit: fetchLimit, status: statusFilter, source: appliedSource }],
    queryFn: () =>
      api.getGatewayLogs({
        limit: fetchLimit,
        status: normalizeFilterValue(statusFilter),
        source: normalizeFilterValue(appliedSource),
      }),
  })

  const rawItems = useMemo(
    () => (Array.isArray(logsQuery.data?.items) ? logsQuery.data.items : []),
    [logsQuery.data?.items],
  )

  const filteredItems = useMemo(() => {
    return rawItems.filter((item) => {
      if (platformFilter) {
        const p = (item.platform ?? '').trim().toLowerCase()
        if (p !== platformFilter) return false
      }
      if (statusFilter && item.status !== statusFilter) {
        return false
      }
      if (appliedSource && !item.source.toLowerCase().includes(appliedSource.toLowerCase())) {
        return false
      }
      return matchesSearch(item, appliedKeyword)
    })
  }, [rawItems, platformFilter, statusFilter, appliedSource, appliedKeyword])

  const backendTotal = logsQuery.data?.total ?? logsQuery.data?.count ?? rawItems.length
  const publishedCount = filteredItems.filter((i) => i.status === 'published').length
  const failedCount = filteredItems.filter((i) => i.status === 'failed').length
  const shadowbannedCount = filteredItems.filter((i) => i.status === 'shadowbanned').length
  const pendingCount = filteredItems.filter((i) => i.status === 'pending').length

  const totalPages = Math.max(1, Math.ceil(filteredItems.length / PAGE_SIZE))
  const safePageIndex = Math.min(pageIndex, totalPages - 1)
  const pagedItems = filteredItems.slice(safePageIndex * PAGE_SIZE, (safePageIndex + 1) * PAGE_SIZE)

  const hasActiveFilters = Boolean(platformFilter || statusFilter || appliedSource || appliedKeyword)

  function handleSearchSubmit(e: React.FormEvent) {
    e.preventDefault()
    setAppliedKeyword(keywordInput.trim())
    setAppliedSource(sourceInput.trim())
    setPageIndex(0)
    setExpandedIds(new Set())
  }

  function handleResetFilters() {
    setPlatformFilter('')
    setStatusFilter('')
    setSourceInput('')
    setAppliedSource('')
    setKeywordInput('')
    setAppliedKeyword('')
    setFetchLimit(100)
    setPageIndex(0)
    setExpandedIds(new Set())
  }

  function toggleExpand(id: number) {
    setExpandedIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">网关发布日志</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            排查多平台发布流水、隐身屏蔽与失败重放状态
          </p>
        </div>
        <Button
          variant="outline"
          onClick={() => void logsQuery.refetch()}
          disabled={logsQuery.isFetching}
          aria-busy={logsQuery.isFetching}
        >
          <RefreshCw
            className={`mr-2 h-4 w-4 ${logsQuery.isFetching ? 'animate-spin' : ''}`}
            aria-hidden="true"
            focusable="false"
          />
          刷新日志
        </Button>
      </div>

      {logsQuery.isError && (
        <QueryErrorBanner
          title="网关发布日志加载失败"
          error={logsQuery.error}
          onRetry={() => void logsQuery.refetch()}
          retrying={logsQuery.isFetching}
        />
      )}

      {/* Summary KPI Strip */}
      {logsQuery.isLoading ? (
        <CardGridSkeleton count={4} className="lg:grid-cols-4" />
      ) : (
        <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
          <StatCard
            label="日志总计"
            value={backendTotal}
            hint={`当前筛选命中 ${filteredItems.length} 条`}
          />
          <StatCard
            label="已发布"
            value={publishedCount}
            color="text-success"
            hint={
              filteredItems.length > 0
                ? `占比 ${((publishedCount / filteredItems.length) * 100).toFixed(1)}%`
                : '当前视图无记录'
            }
          />
          <StatCard
            label="发布失败"
            value={failedCount}
            color={failedCount > 0 ? 'text-destructive' : 'text-muted-foreground'}
            hint={failedCount > 0 ? '展开行可查看失败原因与内容' : '当前无失败记录'}
          />
          <StatCard
            label="隐身 / 待处理"
            value={shadowbannedCount + pendingCount}
            color={shadowbannedCount > 0 ? 'text-warning' : 'text-muted-foreground'}
            hint={`隐身 ${shadowbannedCount} · 待处理 ${pendingCount}`}
          />
        </div>
      )}

      {/* Filter Bar */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base"><h2>筛选条件</h2></CardTitle>
          <CardDescription>按平台、发布状态、来源或评论 ID / 哈希过滤发布记录</CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleSearchSubmit} className="grid gap-4 md:grid-cols-2 lg:grid-cols-5" noValidate>
            <div className="space-y-1.5">
              <Label id="gateway-platform-label" htmlFor="gateway-platform-filter">平台</Label>
              <Select
                value={platformFilter || '__all__'}
                onValueChange={(val) => {
                  setPlatformFilter(val === '__all__' ? '' : val)
                  setPageIndex(0)
                }}
              >
                <SelectTrigger id="gateway-platform-filter" aria-labelledby="gateway-platform-label" className="w-full">
                  <SelectValue placeholder="全部平台" />
                </SelectTrigger>
                <SelectContent>
                  {PLATFORM_OPTIONS.map((opt) => (
                    <SelectItem key={opt.value} value={opt.value}>{opt.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label id="gateway-status-label" htmlFor="gateway-status-filter">状态</Label>
              <Select
                value={statusFilter || '__all__'}
                onValueChange={(val) => {
                  setStatusFilter(val === '__all__' ? '' : val)
                  setPageIndex(0)
                }}
              >
                <SelectTrigger id="gateway-status-filter" aria-labelledby="gateway-status-label" className="w-full">
                  <SelectValue placeholder="全部状态" />
                </SelectTrigger>
                <SelectContent>
                  {STATUS_OPTIONS.map((opt) => (
                    <SelectItem key={opt.value} value={opt.value}>{opt.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="gateway-keyword">评论 ID / 哈希检索</Label>
              <Input
                id="gateway-keyword"
                placeholder="comment_id / reply_hash / 原因"
                value={keywordInput}
                onChange={(e) => setKeywordInput(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="gateway-source">来源 (source)</Label>
              <Input
                id="gateway-source"
                placeholder="如 bilibili_native / webhook"
                value={sourceInput}
                onChange={(e) => setSourceInput(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label id="gateway-limit-label" htmlFor="gateway-limit">拉取条数</Label>
              <Select
                value={String(fetchLimit)}
                onValueChange={(val) => {
                  setFetchLimit(Number(val))
                  setPageIndex(0)
                }}
              >
                <SelectTrigger id="gateway-limit" aria-labelledby="gateway-limit-label" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {LIMIT_OPTIONS.map((opt) => (
                    <SelectItem key={opt} value={String(opt)}>最近 {opt} 条</SelectItem>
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

      {/* Gateway Logs Table */}
      {logsQuery.isLoading ? (
        <TableSkeleton rows={6} columns={8} />
      ) : filteredItems.length === 0 ? (
        <EmptyState
          icon={Network}
          title={hasActiveFilters ? '当前筛选条件下暂无网关日志' : '暂无网关发布日志'}
          description={
            hasActiveFilters
              ? '未找到符合筛选条件的发布日志，可尝试切换平台、状态或清除关键词。'
              : '当任务或外部网关调用发布通道时，发布结果、回执与失败原因会实时记录在此。'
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
                  <TableHead className="whitespace-nowrap">平台</TableHead>
                  <TableHead className="whitespace-nowrap">评论 ID</TableHead>
                  <TableHead className="whitespace-nowrap">状态</TableHead>
                  <TableHead>失败原因 / 来源</TableHead>
                  <TableHead className="whitespace-nowrap">回复哈希</TableHead>
                  <TableHead className="whitespace-nowrap">发布 / 创建时间</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {pagedItems.map((item) => {
                  const expanded = expandedIds.has(item.id)
                  const shortHash = item.reply_hash
                    ? item.reply_hash.length > 12
                      ? `${item.reply_hash.slice(0, 12)}...`
                      : item.reply_hash
                    : '-'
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
                            aria-label={expanded ? `收起网关日志 ${item.id} 详情` : `展开网关日志 ${item.id} 详情`}
                          >
                            {expanded ? (
                              <ChevronDown className="size-4" aria-hidden="true" focusable="false" />
                            ) : (
                              <ChevronRight className="size-4" aria-hidden="true" focusable="false" />
                            )}
                          </Button>
                        </TableCell>
                        <TableCell className="whitespace-nowrap">
                          <CopyableId value={String(item.id)} label={`网关日志 ID ${item.id}`} />
                        </TableCell>
                        <TableCell className="whitespace-nowrap">
                          <PlatformBadge platform={item.platform} />
                        </TableCell>
                        <TableCell className="whitespace-nowrap">
                          <CopyableId
                            value={item.comment_id}
                            display={item.comment_id.length > 16 ? `${item.comment_id.slice(0, 16)}...` : item.comment_id}
                            label={`评论 ID ${item.comment_id}`}
                          />
                        </TableCell>
                        <TableCell className="whitespace-nowrap">
                          <GatewayStatusBadge status={item.status} />
                        </TableCell>
                        <TableCell className="max-w-[240px]">
                          {item.failure_reason ? (
                            <div className="space-y-0.5">
                              <div
                                className="truncate font-mono text-xs text-destructive"
                                title={item.failure_reason}
                              >
                                {item.failure_reason}
                              </div>
                              <div className="truncate text-xs text-muted-foreground" title={item.source}>
                                来源：{item.source || '-'}
                              </div>
                            </div>
                          ) : (
                            <span className="block truncate font-mono text-xs text-muted-foreground" title={item.source}>
                              {item.source || '-'}
                            </span>
                          )}
                        </TableCell>
                        <TableCell className="whitespace-nowrap">
                          {item.reply_hash ? (
                            <CopyableId
                              value={item.reply_hash}
                              display={shortHash}
                              label={`回复哈希 ${item.reply_hash}`}
                            />
                          ) : (
                            '-'
                          )}
                        </TableCell>
                        <TableCell className="whitespace-nowrap">
                          <Timestamp value={item.published_at ?? item.created_at} />
                        </TableCell>
                      </TableRow>
                      {expanded && (
                        <TableRow className="bg-muted/30 hover:bg-muted/30">
                          <TableCell colSpan={8} className="whitespace-normal px-6 py-4">
                            <div className="grid gap-4 text-sm md:grid-cols-2">
                              <div className="space-y-2">
                                <div className="text-xs font-medium text-muted-foreground">发布诊断与重放元数据</div>
                                <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 rounded-lg border bg-card p-3 text-xs">
                                  <dt className="text-muted-foreground">规范评论 ID</dt>
                                  <dd className="break-all font-mono">{item.canonical_comment_id || '-'}</dd>
                                  <dt className="text-muted-foreground">来源通道</dt>
                                  <dd className="font-mono">{item.source || '-'}</dd>
                                  <dt className="text-muted-foreground">Reply Hash</dt>
                                  <dd className="break-all font-mono">{item.reply_hash || '-'}</dd>
                                  <dt className="text-muted-foreground">创建时间</dt>
                                  <dd><Timestamp value={item.created_at} /></dd>
                                  <dt className="text-muted-foreground">发布时间</dt>
                                  <dd><Timestamp value={item.published_at} /></dd>
                                  <dt className="text-muted-foreground">失败原因</dt>
                                  <dd className={item.failure_reason ? 'break-words text-destructive' : 'text-muted-foreground'}>
                                    {item.failure_reason
                                      ? `${humanizeErrorCode(item.failure_reason)} (${item.failure_reason})`
                                      : '无失败记录'}
                                  </dd>
                                </dl>
                              </div>
                              <div className="space-y-2">
                                <div className="text-xs font-medium text-muted-foreground">关联回复内容</div>
                                <p className="whitespace-pre-wrap break-words rounded-lg border bg-card p-3 text-xs leading-relaxed text-foreground">
                                  {item.reply_text || '（无关联回复文本）'}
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

          <div className="flex flex-wrap items-center justify-between gap-3 text-xs text-muted-foreground">
            <span className="tabular-nums">
              第 {safePageIndex + 1} / {totalPages} 页 · 显示 {safePageIndex * PAGE_SIZE + 1}–
              {Math.min((safePageIndex + 1) * PAGE_SIZE, filteredItems.length)} 条，筛选结果 {filteredItems.length} 条（总计 {backendTotal} 条）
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
