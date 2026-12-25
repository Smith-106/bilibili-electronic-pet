import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { createAdminApi, type AdminCommentRecord, type ReplyJob } from '@/lib/admin-api'
import { formatRouteContextLabel, normalizeFilterValue } from '@/lib/utils'
import { StatusBadge } from '@/components/status-badge'
import { CopyableId } from '@/components/copyable-id'
import { EmptyState } from '@/components/empty-state'
import { QueryErrorBanner } from '@/components/query-error-banner'
import { TableSkeleton } from '@/components/table-skeleton'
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
  Eye, Filter, MessageSquareText, RefreshCw, RotateCcw, Search, X,
} from 'lucide-react'

const api = createAdminApi()

const PLATFORM_OPTIONS = [
  { value: '__all__', label: '全部平台' },
  { value: 'bilibili', label: 'B 站 (bilibili)' },
  { value: 'qq', label: 'QQ (qq)' },
  { value: 'douyin', label: '抖音 (douyin)' },
  { value: 'kuaishou', label: '快手 (kuaishou)' },
] as const

const PAGE_LIMIT_OPTIONS = [20, 50, 100] as const

function matchesCommentFilters(
  item: AdminCommentRecord,
  filters: { platform: string; videoId: string; userId: string; keyword: string },
): boolean {
  if (filters.platform) {
    const p = (item.platform ?? '').trim().toLowerCase()
    if (p !== filters.platform) return false
  }
  if (filters.videoId) {
    const vid = (item.video_id ?? '').toLowerCase()
    if (!vid.includes(filters.videoId.toLowerCase())) return false
  }
  if (filters.userId) {
    const uid = (item.user_id ?? '').toLowerCase()
    if (!uid.includes(filters.userId.toLowerCase())) return false
  }
  if (filters.keyword) {
    const q = filters.keyword.toLowerCase()
    const fields = [
      item.comment_id,
      item.canonical_comment_id ?? '',
      item.content,
      item.video_id ?? '',
      item.user_id ?? '',
    ]
    if (!fields.some((f) => f.toLowerCase().includes(q))) return false
  }
  return true
}

export function QueryPage() {
  // Comment list search filters
  const [platformFilter, setPlatformFilter] = useState('')
  const [videoIdInput, setVideoIdInput] = useState('')
  const [userIdInput, setUserIdInput] = useState('')
  const [keywordInput, setKeywordInput] = useState('')

  const [appliedFilters, setAppliedFilters] = useState({
    platform: '',
    videoId: '',
    userId: '',
    keyword: '',
  })
  const [limit, setLimit] = useState<number>(20)
  const [offset, setOffset] = useState<number>(0)

  // Direct single-comment lookup
  const [directIdInput, setDirectIdInput] = useState('')
  const [lookupCommentId, setLookupCommentId] = useState('')
  const [directFormError, setDirectFormError] = useState('')

  const commentsQuery = useQuery({
    queryKey: ['comments-query', { limit, offset, ...appliedFilters }],
    queryFn: () =>
      api.getComments({
        limit,
        offset,
        platform: normalizeFilterValue(appliedFilters.platform),
        video_id: normalizeFilterValue(appliedFilters.videoId),
        user_id: normalizeFilterValue(appliedFilters.userId),
        q: normalizeFilterValue(appliedFilters.keyword),
      }),
  })

  const detailQuery = useQuery({
    queryKey: ['comment-detail', lookupCommentId],
    queryFn: () => api.getComment(lookupCommentId),
    enabled: Boolean(lookupCommentId),
  })

  const rawItems = useMemo(
    () => (Array.isArray(commentsQuery.data?.items) ? commentsQuery.data.items : []),
    [commentsQuery.data?.items],
  )
  const visibleItems = useMemo(
    () => rawItems.filter((item) => matchesCommentFilters(item, appliedFilters)),
    [rawItems, appliedFilters],
  )
  const totalCount = commentsQuery.data?.total ?? visibleItems.length
  const currentPage = Math.floor(offset / limit) + 1
  const totalPages = Math.max(1, Math.ceil(totalCount / limit))
  const hasActiveFilters = Boolean(
    appliedFilters.platform || appliedFilters.videoId || appliedFilters.userId || appliedFilters.keyword,
  )

  const detailComment = detailQuery.data?.comment ?? null
  const detailJobs: ReplyJob[] = Array.isArray(detailQuery.data?.jobs) ? detailQuery.data.jobs : []

  function handleSearchSubmit(e: React.FormEvent) {
    e.preventDefault()
    setAppliedFilters({
      platform: platformFilter,
      videoId: videoIdInput.trim(),
      userId: userIdInput.trim(),
      keyword: keywordInput.trim(),
    })
    setOffset(0)
  }

  function handleResetFilters() {
    setPlatformFilter('')
    setVideoIdInput('')
    setUserIdInput('')
    setKeywordInput('')
    setAppliedFilters({ platform: '', videoId: '', userId: '', keyword: '' })
    setOffset(0)
  }

  function handleDirectLookupSubmit(e: React.FormEvent) {
    e.preventDefault()
    const trimmed = directIdInput.trim()
    if (!trimmed) {
      setDirectFormError('请输入评论 ID 后再查询')
      return
    }
    setDirectFormError('')
    setLookupCommentId(trimmed)
  }

  function handleInspectComment(commentId: string) {
    setDirectIdInput(commentId)
    setDirectFormError('')
    setLookupCommentId(commentId)
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">评论与任务检索</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            多维检索已采集评论，并支持按评论 ID 精确查看关联回复任务与路由上下文
          </p>
        </div>
        <Button
          variant="outline"
          onClick={() => {
            void commentsQuery.refetch()
            if (lookupCommentId) void detailQuery.refetch()
          }}
          disabled={commentsQuery.isFetching || detailQuery.isFetching}
          aria-busy={commentsQuery.isFetching || detailQuery.isFetching}
        >
          <RefreshCw
            className={`mr-2 h-4 w-4 ${commentsQuery.isFetching || detailQuery.isFetching ? 'animate-spin' : ''}`}
            aria-hidden="true"
            focusable="false"
          />
          刷新结果
        </Button>
      </div>

      {/* Direct Single-Comment Lookup */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base"><h2>按评论 ID 精确查询</h2></CardTitle>
          <CardDescription>直接查询单条评论完整元数据及所有关联的回复任务状态</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <form onSubmit={handleDirectLookupSubmit} className="flex flex-wrap items-end gap-3" noValidate>
            <div className="min-w-[240px] flex-1 space-y-1.5">
              <Label htmlFor="direct-comment-id">评论 ID (comment_id)</Label>
              <Input
                id="direct-comment-id"
                placeholder="输入 comment_id 或 canonical_comment_id"
                value={directIdInput}
                onChange={(e) => {
                  setDirectIdInput(e.target.value)
                  if (directFormError) setDirectFormError('')
                }}
                aria-invalid={!!directFormError}
              />
            </div>
            <Button type="submit" aria-busy={detailQuery.isFetching}>
              <Search className="mr-1.5 h-4 w-4" aria-hidden="true" focusable="false" />
              精确查询
            </Button>
            {lookupCommentId && (
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setLookupCommentId('')
                  setDirectIdInput('')
                  setDirectFormError('')
                }}
              >
                <X className="mr-1.5 h-4 w-4" aria-hidden="true" focusable="false" />
                关闭详情
              </Button>
            )}
          </form>

          {directFormError && (
            <p role="alert" className="text-sm text-destructive">{directFormError}</p>
          )}

          {lookupCommentId && detailQuery.isError && (
            <QueryErrorBanner
              title={`未找到或无法加载评论 ${lookupCommentId}`}
              error={detailQuery.error}
              onRetry={() => void detailQuery.refetch()}
              retrying={detailQuery.isFetching}
            />
          )}

          {lookupCommentId && detailQuery.isLoading && (
            <TableSkeleton rows={3} columns={5} />
          )}

          {lookupCommentId && detailComment && (
            <div className="space-y-4 rounded-xl border bg-muted/25 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <MessageSquareText className="size-4 text-primary" aria-hidden="true" focusable="false" />
                  <h3 className="text-sm font-semibold">评论详情</h3>
                  <Badge variant="outline" className="bg-badge-info-bg text-badge-info-fg">
                    {detailComment.platform || 'unknown'}
                  </Badge>
                </div>
                <CopyableId value={detailComment.comment_id} label={`评论 ID ${detailComment.comment_id}`} />
              </div>

              <p className="whitespace-pre-wrap break-words rounded-lg border bg-card p-3 text-sm leading-relaxed text-foreground">
                {detailComment.content || '（空评论内容）'}
              </p>

              <dl className="grid gap-x-6 gap-y-2 rounded-lg border bg-card p-3 text-xs sm:grid-cols-2 lg:grid-cols-3">
                <div>
                  <dt className="text-muted-foreground">规范评论 ID</dt>
                  <dd className="mt-0.5 break-all font-mono">{detailComment.canonical_comment_id || '-'}</dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">视频 / 容器 ID</dt>
                  <dd className="mt-0.5 break-all font-mono">{detailComment.video_id || '-'}</dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">用户 ID</dt>
                  <dd className="mt-0.5 break-all font-mono">{detailComment.user_id || '-'}</dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">父评论 ID</dt>
                  <dd className="mt-0.5 break-all font-mono">{detailComment.parent_id || '-'}</dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">路由上下文</dt>
                  <dd className="mt-0.5">{formatRouteContextLabel(detailComment.route_context)}</dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">采集时间</dt>
                  <dd className="mt-0.5"><Timestamp value={detailComment.created_at} /></dd>
                </div>
              </dl>

              <div className="space-y-2">
                <h4 className="text-xs font-semibold text-muted-foreground">
                  关联回复任务（{detailJobs.length}）
                </h4>
                {detailJobs.length === 0 ? (
                  <p className="rounded-lg border border-dashed bg-card/60 px-4 py-3 text-xs text-muted-foreground">
                    该评论尚未生成关联回复任务。
                  </p>
                ) : (
                  <div className="rounded-lg border bg-card">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead className="whitespace-nowrap">任务 ID</TableHead>
                          <TableHead className="whitespace-nowrap">状态</TableHead>
                          <TableHead className="whitespace-nowrap">风格 / 角色</TableHead>
                          <TableHead>生成回复</TableHead>
                          <TableHead className="whitespace-nowrap">更新时间</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {detailJobs.map((job) => (
                          <TableRow key={job.id}>
                            <TableCell className="whitespace-nowrap">
                              <CopyableId value={String(job.id)} label={`任务 ID ${job.id}`} />
                            </TableCell>
                            <TableCell className="whitespace-nowrap">
                              <StatusBadge status={job.status} />
                            </TableCell>
                            <TableCell className="whitespace-nowrap font-mono text-xs text-muted-foreground">
                              {[job.style_profile, job.role_profile, job.role_card_key].filter(Boolean).join(' / ') || '-'}
                            </TableCell>
                            <TableCell className="max-w-md truncate" title={job.reply_text ?? undefined}>
                              {job.reply_text || '-'}
                            </TableCell>
                            <TableCell className="whitespace-nowrap">
                              <Timestamp value={job.updated_at ?? job.created_at} />
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                )}
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Multi-field Search & Filter Card */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base"><h2>评论列表筛选</h2></CardTitle>
          <CardDescription>组合平台、视频/容器 ID、用户 ID 或正文关键词进行筛选</CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleSearchSubmit} className="grid gap-4 md:grid-cols-2 lg:grid-cols-5" noValidate>
            <div className="space-y-1.5">
              <Label id="query-platform-label" htmlFor="query-platform">平台</Label>
              <Select
                value={platformFilter || '__all__'}
                onValueChange={(val) => setPlatformFilter(val === '__all__' ? '' : val)}
              >
                <SelectTrigger id="query-platform" aria-labelledby="query-platform-label" className="w-full">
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
              <Label htmlFor="query-video-id">视频 / 容器 ID</Label>
              <Input
                id="query-video-id"
                placeholder="如 BV1xx... / 群号"
                value={videoIdInput}
                onChange={(e) => setVideoIdInput(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="query-user-id">用户 ID</Label>
              <Input
                id="query-user-id"
                placeholder="用户 UID"
                value={userIdInput}
                onChange={(e) => setUserIdInput(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="query-keyword">关键词</Label>
              <Input
                id="query-keyword"
                placeholder="评论内容或评论 ID"
                value={keywordInput}
                onChange={(e) => setKeywordInput(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label id="query-limit-label" htmlFor="query-limit">每页条数</Label>
              <Select
                value={String(limit)}
                onValueChange={(val) => {
                  setLimit(Number(val))
                  setOffset(0)
                }}
              >
                <SelectTrigger id="query-limit" aria-labelledby="query-limit-label" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {PAGE_LIMIT_OPTIONS.map((opt) => (
                    <SelectItem key={opt} value={String(opt)}>每页 {opt} 条</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="flex flex-wrap items-center gap-2 md:col-span-2 lg:col-span-5">
              <Button type="submit" aria-busy={commentsQuery.isFetching}>
                <Search className="mr-1.5 h-4 w-4" aria-hidden="true" focusable="false" />
                检索评论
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

      {commentsQuery.isError && (
        <QueryErrorBanner
          title="评论列表加载失败"
          error={commentsQuery.error}
          onRetry={() => void commentsQuery.refetch()}
          retrying={commentsQuery.isFetching}
        />
      )}

      {/* Results Table */}
      {commentsQuery.isLoading ? (
        <TableSkeleton rows={6} columns={7} />
      ) : visibleItems.length === 0 ? (
        <EmptyState
          icon={Filter}
          title={hasActiveFilters ? '当前筛选条件下暂无评论' : '暂无已采集评论'}
          description={
            hasActiveFilters
              ? '未检索到符合条件的评论，可放宽关键词或切换到其他分页查看。'
              : '平台采集到新评论后将自动落库并展示在此处，支持关联任务追踪。'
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
                  <TableHead className="whitespace-nowrap">评论 ID</TableHead>
                  <TableHead className="whitespace-nowrap">平台</TableHead>
                  <TableHead className="whitespace-nowrap">视频 / 容器 ID</TableHead>
                  <TableHead className="whitespace-nowrap">用户 ID</TableHead>
                  <TableHead>评论内容</TableHead>
                  <TableHead className="whitespace-nowrap">时间</TableHead>
                  <TableHead className="whitespace-nowrap">操作</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {visibleItems.map((item) => {
                  const isInspected = lookupCommentId === item.comment_id
                  return (
                    <TableRow key={`${item.id}-${item.comment_id}`} data-state={isInspected ? 'selected' : undefined}>
                      <TableCell className="whitespace-nowrap">
                        <CopyableId
                          value={item.comment_id}
                          display={item.comment_id.length > 16 ? `${item.comment_id.slice(0, 16)}...` : item.comment_id}
                          label={`评论 ID ${item.comment_id}`}
                        />
                      </TableCell>
                      <TableCell className="whitespace-nowrap">
                        <Badge variant="outline" className="bg-badge-info-bg text-badge-info-fg">
                          {item.platform || '未指定'}
                        </Badge>
                      </TableCell>
                      <TableCell className="whitespace-nowrap">
                        {item.video_id ? (
                          <CopyableId
                            value={item.video_id}
                            display={item.video_id.length > 14 ? `${item.video_id.slice(0, 14)}...` : item.video_id}
                            label={`视频 ID ${item.video_id}`}
                          />
                        ) : (
                          <span className="text-muted-foreground">-</span>
                        )}
                      </TableCell>
                      <TableCell className="whitespace-nowrap">
                        {item.user_id ? (
                          <CopyableId
                            value={item.user_id}
                            display={item.user_id.length > 14 ? `${item.user_id.slice(0, 14)}...` : item.user_id}
                            label={`用户 ID ${item.user_id}`}
                          />
                        ) : (
                          <span className="text-muted-foreground">-</span>
                        )}
                      </TableCell>
                      <TableCell className="max-w-[280px] truncate" title={item.content}>
                        {item.content || '-'}
                      </TableCell>
                      <TableCell className="whitespace-nowrap">
                        <Timestamp value={item.created_at} />
                      </TableCell>
                      <TableCell className="whitespace-nowrap">
                        <Button
                          size="sm"
                          variant={isInspected ? 'secondary' : 'outline'}
                          onClick={() => handleInspectComment(item.comment_id)}
                          aria-label={`查看评论 ${item.comment_id} 详情`}
                        >
                          <Eye className="mr-1 h-3.5 w-3.5" aria-hidden="true" focusable="false" />
                          查看详情
                        </Button>
                      </TableCell>
                    </TableRow>
                  )
                })}
              </TableBody>
            </Table>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 text-xs text-muted-foreground">
            <span className="tabular-nums">
              第 {currentPage} / {totalPages} 页 · 本页命中 {visibleItems.length} 条（库内总计 {totalCount} 条）
            </span>
            <div className="flex items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={() => setOffset((prev) => Math.max(0, prev - limit))}
                disabled={offset === 0}
              >
                上一页
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={() => setOffset((prev) => prev + limit)}
                disabled={offset + limit >= totalCount}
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
