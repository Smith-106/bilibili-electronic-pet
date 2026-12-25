import { Fragment, useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { createAdminApi, type KnowledgeEntry } from '@/lib/admin-api'
import { BoolBadge } from '@/components/status-badge'
import { CopyableId } from '@/components/copyable-id'
import { EmptyState } from '@/components/empty-state'
import { QueryErrorBanner } from '@/components/query-error-banner'
import { TableSkeleton } from '@/components/table-skeleton'
import { Timestamp } from '@/components/timestamp'
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog'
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
import { Textarea } from '@/components/ui/textarea'
import {
  BookOpen, ChevronDown, ChevronRight, Loader2, Plus, RefreshCw, RotateCcw,
} from 'lucide-react'
import { toast } from 'sonner'
import { toastMutationError } from '@/lib/feedback'

const api = createAdminApi()

const PRESET_CATEGORIES = ['faq', 'persona', 'product', 'policy', 'general'] as const
const PAGE_SIZE = 20

export function KnowledgePage() {
  const queryClient = useQueryClient()

  // Create form state
  const [category, setCategory] = useState('faq')
  const [title, setTitle] = useState('')
  const [content, setContent] = useState('')
  const [formError, setFormError] = useState('')

  // Filter & pagination state
  const [statusFilter, setStatusFilter] = useState('')
  const [categoryFilter, setCategoryFilter] = useState('')
  const [keyword, setKeyword] = useState('')
  const [pageIndex, setPageIndex] = useState(0)
  const [expandedIds, setExpandedIds] = useState<Set<number>>(new Set())
  const [disableTarget, setDisableTarget] = useState<KnowledgeEntry | null>(null)

  const includeDisabled = statusFilter !== 'enabled'

  const entriesQuery = useQuery({
    queryKey: ['knowledge-entries', { includeDisabled }],
    queryFn: () => api.getKnowledgeEntries({ includeDisabled }),
  })

  const createMutation = useMutation({
    mutationFn: (payload: { category: string; title: string; content: string; enabled?: boolean }) =>
      api.createKnowledgeEntry(payload),
    onSuccess: () => {
      toast.success('知识条目创建成功')
      queryClient.invalidateQueries({ queryKey: ['knowledge-entries'] })
      setTitle('')
      setContent('')
      setFormError('')
    },
    onError: (err: Error) => {
      toastMutationError(`创建失败：${err.message}。请检查分类、标题与内容后重试`)
    },
  })

  const disableMutation = useMutation({
    mutationFn: (entryId: number) => api.disableKnowledgeEntry(entryId),
    onSuccess: () => {
      toast.success('知识条目已停用')
      queryClient.invalidateQueries({ queryKey: ['knowledge-entries'] })
    },
    onError: (err: Error, entryId: number) => {
      toastMutationError(`停用失败：${err.message}。请确认条目状态后重试`, {
        retry: () => disableMutation.mutate(entryId),
      })
    },
  })

  const rawItems = useMemo(
    () => (Array.isArray(entriesQuery.data?.items) ? entriesQuery.data.items : []),
    [entriesQuery.data?.items],
  )

  const availableCategories = useMemo(() => {
    const set = new Set<string>()
    for (const item of rawItems) {
      if (item.category?.trim()) set.add(item.category.trim())
    }
    return [...set].sort()
  }, [rawItems])

  const filteredItems = useMemo(() => {
    const q = keyword.trim().toLowerCase()
    return rawItems.filter((item) => {
      if (statusFilter === 'enabled' && !item.enabled) return false
      if (statusFilter === 'disabled' && item.enabled) return false
      if (categoryFilter && item.category !== categoryFilter) return false
      if (q) {
        const matched =
          String(item.id).includes(q) ||
          item.category.toLowerCase().includes(q) ||
          item.title.toLowerCase().includes(q) ||
          item.content.toLowerCase().includes(q)
        if (!matched) return false
      }
      return true
    })
  }, [rawItems, statusFilter, categoryFilter, keyword])

  const totalPages = Math.max(1, Math.ceil(filteredItems.length / PAGE_SIZE))
  const safePageIndex = Math.min(pageIndex, totalPages - 1)
  const pagedItems = filteredItems.slice(safePageIndex * PAGE_SIZE, (safePageIndex + 1) * PAGE_SIZE)
  const hasActiveFilters = Boolean(statusFilter || categoryFilter || keyword.trim())

  function handleCreateSubmit(e: React.FormEvent) {
    e.preventDefault()
    const trimmedCategory = category.trim()
    const trimmedTitle = title.trim()
    const trimmedContent = content.trim()
    if (!trimmedCategory || !trimmedTitle || !trimmedContent) {
      setFormError('请完整填写分类、标题和知识内容后再提交')
      return
    }
    setFormError('')
    createMutation.mutate({
      category: trimmedCategory,
      title: trimmedTitle,
      content: trimmedContent,
      enabled: true,
    })
  }

  function handleResetFilters() {
    setStatusFilter('')
    setCategoryFilter('')
    setKeyword('')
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

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">知识库管理</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            维护宠物回复召回使用的领域知识条目，支持按分类检索与停用管控
          </p>
        </div>
        <Button
          variant="outline"
          onClick={() => void entriesQuery.refetch()}
          disabled={entriesQuery.isFetching}
          aria-busy={entriesQuery.isFetching}
        >
          <RefreshCw
            className={`mr-2 h-4 w-4 ${entriesQuery.isFetching ? 'animate-spin' : ''}`}
            aria-hidden="true"
            focusable="false"
          />
          刷新列表
        </Button>
      </div>

      {/* Create Knowledge Entry Form */}
      <Card>
        <CardHeader>
          <CardTitle><h2>新增知识条目</h2></CardTitle>
          <CardDescription>新条目创建后默认启用，供回复生成链路检索参考</CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleCreateSubmit} className="grid gap-4 md:grid-cols-2" noValidate>
            <div className="space-y-1.5">
              <Label htmlFor="kb-category">分类 (category)</Label>
              <Input
                id="kb-category"
                list="kb-category-presets"
                maxLength={64}
                placeholder="如 faq / persona / product"
                value={category}
                onChange={(e) => {
                  setCategory(e.target.value)
                  if (formError) setFormError('')
                }}
                aria-invalid={!!formError && !category.trim()}
                required
              />
              <datalist id="kb-category-presets">
                {PRESET_CATEGORIES.map((cat) => (
                  <option key={cat} value={cat} />
                ))}
              </datalist>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="kb-title">标题</Label>
              <Input
                id="kb-title"
                maxLength={128}
                placeholder="简洁概括该知识条目的主题"
                value={title}
                onChange={(e) => {
                  setTitle(e.target.value)
                  if (formError) setFormError('')
                }}
                aria-invalid={!!formError && !title.trim()}
                required
              />
            </div>
            <div className="space-y-1.5 md:col-span-2">
              <Label htmlFor="kb-content">知识内容</Label>
              <Textarea
                id="kb-content"
                rows={4}
                placeholder="填写准确、可复用的知识正文..."
                value={content}
                onChange={(e) => {
                  setContent(e.target.value)
                  if (formError) setFormError('')
                }}
                aria-invalid={!!formError && !content.trim()}
                required
              />
            </div>
            {formError && (
              <p role="alert" className="text-sm text-destructive md:col-span-2">
                {formError}
              </p>
            )}
            <div className="md:col-span-2">
              <Button type="submit" disabled={createMutation.isPending} aria-busy={createMutation.isPending}>
                {createMutation.isPending ? (
                  <Loader2 className="mr-1.5 h-4 w-4 animate-spin" aria-hidden="true" focusable="false" />
                ) : (
                  <Plus className="mr-1.5 h-4 w-4" aria-hidden="true" focusable="false" />
                )}
                {createMutation.isPending ? '创建中...' : '创建知识条目'}
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>

      {/* Filter Bar */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base"><h2>筛选与检索</h2></CardTitle>
          <CardDescription>共加载 {rawItems.length} 条记录，当前命中 {filteredItems.length} 条</CardDescription>
        </CardHeader>
        <CardContent>
          <div className="grid gap-4 md:grid-cols-3 lg:grid-cols-4">
            <div className="space-y-1.5">
              <Label id="kb-status-filter-label" htmlFor="kb-status-filter">启用状态</Label>
              <Select
                value={statusFilter || '__all__'}
                onValueChange={(val) => {
                  setStatusFilter(val === '__all__' ? '' : val)
                  setPageIndex(0)
                }}
              >
                <SelectTrigger id="kb-status-filter" aria-labelledby="kb-status-filter-label" className="w-full">
                  <SelectValue placeholder="全部状态" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="__all__">全部（含已停用）</SelectItem>
                  <SelectItem value="enabled">仅启用</SelectItem>
                  <SelectItem value="disabled">仅已停用</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label id="kb-category-filter-label" htmlFor="kb-category-filter">分类筛选</Label>
              <Select
                value={categoryFilter || '__all__'}
                onValueChange={(val) => {
                  setCategoryFilter(val === '__all__' ? '' : val)
                  setPageIndex(0)
                }}
              >
                <SelectTrigger id="kb-category-filter" aria-labelledby="kb-category-filter-label" className="w-full">
                  <SelectValue placeholder="全部分类" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="__all__">全部分类</SelectItem>
                  {availableCategories.map((cat) => (
                    <SelectItem key={cat} value={cat}>{cat}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5 lg:col-span-2">
              <Label htmlFor="kb-keyword">关键词搜索</Label>
              <div className="flex gap-2">
                <Input
                  id="kb-keyword"
                  placeholder="搜索标题、正文内容或分类..."
                  value={keyword}
                  onChange={(e) => {
                    setKeyword(e.target.value)
                    setPageIndex(0)
                  }}
                />
                {hasActiveFilters && (
                  <Button type="button" variant="outline" onClick={handleResetFilters}>
                    <RotateCcw className="mr-1.5 h-4 w-4" aria-hidden="true" focusable="false" />
                    重置
                  </Button>
                )}
              </div>
            </div>
          </div>
        </CardContent>
      </Card>

      {entriesQuery.isError && (
        <QueryErrorBanner
          title="知识库条目加载失败"
          error={entriesQuery.error}
          onRetry={() => void entriesQuery.refetch()}
          retrying={entriesQuery.isFetching}
        />
      )}

      {/* Knowledge List Table */}
      {entriesQuery.isLoading ? (
        <TableSkeleton rows={5} columns={7} />
      ) : filteredItems.length === 0 ? (
        <EmptyState
          icon={BookOpen}
          title={hasActiveFilters ? '当前筛选条件下暂无知识条目' : '知识库暂无条目'}
          description={
            hasActiveFilters
              ? '未找到匹配的知识记录，可尝试更换关键词或清除筛选条件。'
              : '通过上方「新增知识条目」表单添加第一条领域知识，创建后即可用于回复检索。'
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
                  <TableHead className="w-10"><span className="sr-only">展开正文</span></TableHead>
                  <TableHead className="whitespace-nowrap">ID</TableHead>
                  <TableHead className="whitespace-nowrap">分类</TableHead>
                  <TableHead>标题</TableHead>
                  <TableHead>内容预览</TableHead>
                  <TableHead className="whitespace-nowrap">状态</TableHead>
                  <TableHead className="whitespace-nowrap">更新时间</TableHead>
                  <TableHead className="whitespace-nowrap">操作</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {pagedItems.map((entry) => {
                  const expanded = expandedIds.has(entry.id)
                  const rowPending = disableMutation.isPending && disableMutation.variables === entry.id
                  return (
                    <Fragment key={entry.id}>
                      <TableRow>
                        <TableCell>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-sm"
                            onClick={() => toggleExpand(entry.id)}
                            aria-expanded={expanded}
                            aria-label={expanded ? `收起知识条目 ${entry.title} 正文` : `展开知识条目 ${entry.title} 正文`}
                          >
                            {expanded ? (
                              <ChevronDown className="size-4" aria-hidden="true" focusable="false" />
                            ) : (
                              <ChevronRight className="size-4" aria-hidden="true" focusable="false" />
                            )}
                          </Button>
                        </TableCell>
                        <TableCell className="whitespace-nowrap">
                          <CopyableId value={String(entry.id)} label={`知识条目 ID ${entry.id}`} />
                        </TableCell>
                        <TableCell className="whitespace-nowrap">
                          <Badge variant="outline" className="font-mono text-xs">
                            {entry.category}
                          </Badge>
                        </TableCell>
                        <TableCell className="max-w-[200px] truncate font-medium" title={entry.title}>
                          {entry.title}
                        </TableCell>
                        <TableCell className="max-w-[300px] truncate text-muted-foreground" title={entry.content}>
                          {entry.content}
                        </TableCell>
                        <TableCell className="whitespace-nowrap">
                          <BoolBadge value={entry.enabled} trueLabel="启用" falseLabel="已停用" />
                        </TableCell>
                        <TableCell className="whitespace-nowrap">
                          <Timestamp value={entry.updated_at ?? entry.created_at} />
                        </TableCell>
                        <TableCell className="whitespace-nowrap">
                          {entry.enabled ? (
                            <Button
                              size="sm"
                              variant="destructive"
                              onClick={() => setDisableTarget(entry)}
                              disabled={disableMutation.isPending}
                              aria-label={`停用知识条目 ${entry.title}`}
                              aria-busy={rowPending}
                            >
                              {rowPending && (
                                <Loader2 className="mr-1 h-3 w-3 animate-spin" aria-hidden="true" focusable="false" />
                              )}
                              {rowPending ? '停用中...' : '停用'}
                            </Button>
                          ) : (
                            <span className="text-xs text-muted-foreground">已停用</span>
                          )}
                        </TableCell>
                      </TableRow>
                      {expanded && (
                        <TableRow className="bg-muted/30 hover:bg-muted/30">
                          <TableCell colSpan={8} className="whitespace-normal px-6 py-4">
                            <div className="space-y-1.5">
                              <div className="text-xs font-medium text-muted-foreground">完整知识正文</div>
                              <p className="whitespace-pre-wrap break-words rounded-lg border bg-card p-3 text-sm leading-relaxed text-foreground">
                                {entry.content}
                              </p>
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

          {filteredItems.length > PAGE_SIZE && (
            <div className="flex flex-wrap items-center justify-between gap-3 text-xs text-muted-foreground">
              <span className="tabular-nums">
                第 {safePageIndex + 1} / {totalPages} 页 · 共 {filteredItems.length} 条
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
          )}
        </div>
      )}

      <AlertDialog open={!!disableTarget} onOpenChange={(open) => { if (!open) setDisableTarget(null) }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>停用知识条目？</AlertDialogTitle>
            <AlertDialogDescription>
              将停用条目「{disableTarget?.title}」，停用后该条目不再参与回复知识召回。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={() => {
                if (disableTarget) {
                  disableMutation.mutate(disableTarget.id)
                }
                setDisableTarget(null)
              }}
            >
              确认停用
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
