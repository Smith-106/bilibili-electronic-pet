import { useState, useCallback } from 'react'
import { createAdminApi } from '@/lib/admin-api'
import type { MemorySpace, MemoryItem } from '@/lib/admin-api'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { CopyableId } from '@/components/copyable-id'
import { EmptyState } from '@/components/empty-state'
import { QueryErrorBanner } from '@/components/query-error-banner'
import { TableSkeleton } from '@/components/table-skeleton'
import { Timestamp } from '@/components/timestamp'
import { toast } from 'sonner'
import { toastMutationError } from '@/lib/feedback'
import { Database, FolderOpen, Loader2, RefreshCw } from 'lucide-react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'

const api = createAdminApi()

const SPACE_TYPES = ['operator', 'project', 'archive', 'system']
const ITEM_TYPES = ['note', 'fact', 'preference', 'event', 'companion_signal']
const ITEM_SOURCES = ['operator', 'auto', 'user', 'system']

export function MemoryPage() {
  const queryClient = useQueryClient()
  const [spaceKey, setSpaceKey] = useState('')
  const [spaceType, setSpaceType] = useState('operator')
  const [spaceTitle, setSpaceTitle] = useState('')
  const [spaceSummary, setSpaceSummary] = useState('')
  const [spaceFormError, setSpaceFormError] = useState('')

  const [selectedSpaceId, setSelectedSpaceId] = useState<string>('')
  const [itemKey, setItemKey] = useState('')
  const [itemType, setItemType] = useState('note')
  const [itemSource, setItemSource] = useState('operator')
  const [itemContent, setItemContent] = useState('')
  const [itemFormError, setItemFormError] = useState('')

  const [deleteTarget, setDeleteTarget] = useState<MemoryItem | null>(null)

  const { data: spaces, isLoading, isError: spacesError, error: spacesErrorObj, isFetching: spacesFetching, refetch } = useQuery<{ items: MemorySpace[] }>({
    queryKey: ['memory-spaces'],
    queryFn: () => api.getMemorySpaces(),
  })

  const { data: items, isLoading: loadingItems, isError: itemsError, error: itemsErrorObj, isFetching: itemsFetching, refetch: refetchItems } = useQuery<{ items: MemoryItem[] }>({
    queryKey: ['memory-items', selectedSpaceId],
    queryFn: () => (selectedSpaceId ? api.getMemorySpaceItems(Number(selectedSpaceId)) : Promise.resolve({ items: [] })),
    enabled: !!selectedSpaceId,
  })

  const spaceList = Array.isArray(spaces?.items) ? spaces.items : []
  const itemList = Array.isArray(items?.items) ? items.items : []

  const createSpaceMutation = useMutation({
    mutationFn: (payload: { space_key: string; space_type: string; title: string; summary?: string }) =>
      api.createMemorySpace(payload),
    onSuccess: () => {
      toast.success('记忆空间创建成功')
      queryClient.invalidateQueries({ queryKey: ['memory-spaces'] })
      setSpaceKey('')
      setSpaceType('operator')
      setSpaceTitle('')
      setSpaceSummary('')
      setSpaceFormError('')
    },
    onError: (err) => {
      toastMutationError(`创建失败：${err.message}。请检查 Space Key 是否已被占用或格式是否正确`)
    },
  })

  const upsertItemMutation = useMutation({
    mutationFn: (payload: { space_id: number; item_key: string; content_type: string; source: string; content: string }) =>
      api.upsertMemoryItem(payload),
    onSuccess: () => {
      toast.success('记忆条目保存成功')
      if (selectedSpaceId) {
        queryClient.invalidateQueries({ queryKey: ['memory-items', selectedSpaceId] })
      }
      setItemKey('')
      setItemType('note')
      setItemSource('operator')
      setItemContent('')
      setItemFormError('')
    },
    onError: (err) => {
      toastMutationError(`保存失败：${err.message}。请确认所属空间与 Item Key 填写正确后重试`)
    },
  })

  const deleteItemMutation = useMutation({
    mutationFn: (params: { spaceId: number; itemId: number }) => api.deleteMemoryItem(params.spaceId, params.itemId),
    onSuccess: () => {
      toast.success('记忆条目删除成功')
      if (selectedSpaceId) {
        queryClient.invalidateQueries({ queryKey: ['memory-items', selectedSpaceId] })
      }
    },
    onError: (err) => {
      toastMutationError(`删除失败：${err.message}。请稍后重试`)
    },
  })

  const handleRefresh = useCallback(() => {
    void refetch()
    if (selectedSpaceId) {
      queryClient.invalidateQueries({ queryKey: ['memory-items', selectedSpaceId] })
    }
  }, [refetch, queryClient, selectedSpaceId])

  const handleCreateSpace = (e: React.FormEvent) => {
    e.preventDefault()
    const key = spaceKey.trim()
    const title = spaceTitle.trim()
    if (!key || !title) {
      setSpaceFormError('请填写 Space Key 和标题后再提交')
      return
    }
    setSpaceFormError('')
    createSpaceMutation.mutate({
      space_key: key,
      space_type: spaceType.trim() || 'operator',
      title,
      summary: spaceSummary.trim() || undefined,
    })
  }

  const handleSaveItem = (e: React.FormEvent) => {
    e.preventDefault()
    const key = itemKey.trim()
    const content = itemContent.trim()
    if (!selectedSpaceId || !key || !content) {
      setItemFormError('请先选择所属空间，并填写 Item Key 与内容')
      return
    }
    setItemFormError('')
    upsertItemMutation.mutate({
      space_id: Number(selectedSpaceId),
      item_key: key,
      content_type: itemType.trim() || 'note',
      source: itemSource.trim() || 'operator',
      content,
    })
  }

  if (isLoading) {
    return (
      <div className="space-y-6">
        <div className="flex items-center justify-between">
          <h1 className="text-2xl font-bold tracking-tight">Memory 管理</h1>
        </div>
        <TableSkeleton rows={4} columns={5} />
      </div>
    )
  }

  const refreshing = spacesFetching || itemsFetching

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold tracking-tight">Memory 管理</h1>
        <Button onClick={handleRefresh} variant="outline" disabled={refreshing} aria-busy={refreshing}>
          <RefreshCw className={`mr-2 h-4 w-4 ${refreshing ? 'animate-spin' : ''}`} aria-hidden="true" />
          刷新列表
        </Button>
      </div>

      {spacesError && (
        <QueryErrorBanner
          title="记忆空间列表加载失败"
          error={spacesErrorObj}
          onRetry={() => void refetch()}
          retrying={spacesFetching}
        />
      )}

      {/* Create Space Form */}
      <Card>
        <CardHeader>
          <CardTitle><h2>新增记忆空间</h2></CardTitle>
          <CardDescription>Space Key 用于唯一标识空间，创建后不可修改</CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleCreateSpace} className="grid gap-4 md:grid-cols-2" noValidate>
            <div className="space-y-2">
              <Label htmlFor="space-key">Space Key</Label>
              <Input
                id="space-key"
                placeholder="operator:alpha"
                value={spaceKey}
                onChange={(e) => { setSpaceKey(e.target.value); if (spaceFormError) setSpaceFormError('') }}
                aria-invalid={!!spaceFormError && !spaceKey.trim()}
                required
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="space-type">类型</Label>
              <Input id="space-type" list="space-type-options" value={spaceType} onChange={(e) => setSpaceType(e.target.value)} />
              <datalist id="space-type-options">
                {SPACE_TYPES.map((t) => <option key={t} value={t} />)}
              </datalist>
            </div>
            <div className="space-y-2">
              <Label htmlFor="space-title">标题</Label>
              <Input
                id="space-title"
                placeholder="Alpha Operator"
                value={spaceTitle}
                onChange={(e) => { setSpaceTitle(e.target.value); if (spaceFormError) setSpaceFormError('') }}
                aria-invalid={!!spaceFormError && !spaceTitle.trim()}
                required
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="space-summary">摘要</Label>
              <Input id="space-summary" placeholder="简短描述" value={spaceSummary} onChange={(e) => setSpaceSummary(e.target.value)} />
            </div>
            {spaceFormError && (
              <p role="alert" className="text-sm text-destructive md:col-span-2">{spaceFormError}</p>
            )}
            <div className="md:col-span-2">
              <Button type="submit" disabled={createSpaceMutation.isPending} aria-busy={createSpaceMutation.isPending}>
                {createSpaceMutation.isPending && <Loader2 className="animate-spin" aria-hidden="true" />}
                {createSpaceMutation.isPending ? '创建中...' : '创建记忆空间'}
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>

      {/* Upsert Item Form */}
      <Card>
        <CardHeader>
          <CardTitle><h2>新增 / 更新记忆条目</h2></CardTitle>
          <CardDescription>在选定的空间中保存或更新一条记忆条目</CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleSaveItem} className="grid gap-4 md:grid-cols-3" noValidate>
            <div className="space-y-2">
              <Label id="item-space-label" htmlFor="item-space">所属空间</Label>
              <Select
                value={selectedSpaceId}
                onValueChange={(val) => { setSelectedSpaceId(val); if (itemFormError) setItemFormError('') }}
              >
                <SelectTrigger id="item-space" aria-labelledby="item-space-label" className="w-full">
                  <SelectValue placeholder="选择空间" />
                </SelectTrigger>
                <SelectContent>
                  {spaceList.map((s) => (
                    <SelectItem key={s.id} value={String(s.id)}>
                      {s.title} ({s.space_key})
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label htmlFor="item-key">Item Key</Label>
              <Input
                id="item-key"
                placeholder="status:latest"
                value={itemKey}
                onChange={(e) => { setItemKey(e.target.value); if (itemFormError) setItemFormError('') }}
                aria-invalid={!!itemFormError && !itemKey.trim()}
                required
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="item-type">类型</Label>
              <Input id="item-type" list="item-type-options" value={itemType} onChange={(e) => setItemType(e.target.value)} />
              <datalist id="item-type-options">
                {ITEM_TYPES.map((t) => <option key={t} value={t} />)}
              </datalist>
            </div>
            <div className="space-y-2">
              <Label htmlFor="item-source">来源</Label>
              <Input id="item-source" list="item-source-options" value={itemSource} onChange={(e) => setItemSource(e.target.value)} />
              <datalist id="item-source-options">
                {ITEM_SOURCES.map((t) => <option key={t} value={t} />)}
              </datalist>
            </div>
            <div className="space-y-2 md:col-span-2">
              <Label htmlFor="item-content">内容</Label>
              <Textarea
                id="item-content"
                rows={3}
                placeholder="记忆内容"
                value={itemContent}
                onChange={(e) => { setItemContent(e.target.value); if (itemFormError) setItemFormError('') }}
                aria-invalid={!!itemFormError && !itemContent.trim()}
                required
              />
            </div>
            {itemFormError && (
              <p role="alert" className="text-sm text-destructive md:col-span-3">{itemFormError}</p>
            )}
            <div className="md:col-span-3">
              <Button
                type="submit"
                disabled={upsertItemMutation.isPending || !selectedSpaceId || !itemKey.trim() || !itemContent.trim()}
                aria-busy={upsertItemMutation.isPending}
              >
                {upsertItemMutation.isPending && <Loader2 className="animate-spin" aria-hidden="true" />}
                {upsertItemMutation.isPending ? '保存中...' : '保存条目'}
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>

      {/* Spaces Table */}
      <Card>
        <CardHeader>
          <CardTitle><h2>记忆空间列表</h2></CardTitle>
          <CardDescription>共 {spaceList.length} 个空间，创建成功后即时生效</CardDescription>
        </CardHeader>
        <CardContent>
          {spaceList.length === 0 ? (
            <EmptyState icon={Database} title="暂无记忆空间" description="请先通过上方表单创建第一个记忆空间，创建成功后即时生效。" />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="whitespace-nowrap">ID</TableHead>
                  <TableHead>Space Key</TableHead>
                  <TableHead className="whitespace-nowrap">类型</TableHead>
                  <TableHead>标题</TableHead>
                  <TableHead>摘要</TableHead>
                  <TableHead className="whitespace-nowrap">更新时间</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {spaceList.map((space) => (
                  <TableRow key={space.id} data-state={selectedSpaceId === String(space.id) ? 'selected' : undefined}>
                    <TableCell className="whitespace-nowrap">
                      <CopyableId value={String(space.id)} display={String(space.id).substring(0, 8)} label={`空间 ID ${space.id}`} />
                    </TableCell>
                    <TableCell className="max-w-[180px] truncate font-mono text-xs" title={String(space.space_key)}>{String(space.space_key)}</TableCell>
                    <TableCell className="whitespace-nowrap">{String(space.space_type)}</TableCell>
                    <TableCell className="max-w-[180px] truncate" title={String(space.title)}>{String(space.title)}</TableCell>
                    <TableCell className="max-w-xs truncate" title={String(space.summary ?? '')}>{String(space.summary ?? '') || '-'}</TableCell>
                    <TableCell className="whitespace-nowrap"><Timestamp value={space.updated_at} /></TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      {/* Items Table — 互斥空态：未选空间 / 错误 / 加载中 / 空间为空 / 条目表格 */}
      <Card>
        <CardHeader>
          <CardTitle><h2>记忆条目</h2></CardTitle>
          <CardDescription>相同 Item Key 的条目会被覆盖更新（upsert）</CardDescription>
        </CardHeader>
        <CardContent>
          {!selectedSpaceId ? (
            <EmptyState
              icon={FolderOpen}
              title="请先选择一个记忆空间"
              description="在上方「所属空间」下拉框中选择一个空间后，即可查看并管理该空间内的所有记忆条目。"
            />
          ) : itemsError ? (
            <QueryErrorBanner
              title="记忆条目加载失败"
              error={itemsErrorObj}
              onRetry={() => void refetchItems()}
              retrying={itemsFetching}
            />
          ) : loadingItems ? (
            <TableSkeleton rows={4} columns={7} />
          ) : itemList.length === 0 ? (
            <EmptyState
              icon={Database}
              title="该空间暂无记忆条目"
              description="可通过上方「新增 / 更新记忆条目」表单向此空间写入第一条记录。"
            />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="whitespace-nowrap">ID</TableHead>
                  <TableHead className="whitespace-nowrap">Space ID</TableHead>
                  <TableHead>Item Key</TableHead>
                  <TableHead className="whitespace-nowrap">类型</TableHead>
                  <TableHead className="whitespace-nowrap">来源</TableHead>
                  <TableHead>内容</TableHead>
                  <TableHead className="whitespace-nowrap">更新时间</TableHead>
                  <TableHead className="whitespace-nowrap">操作</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {itemList.map((item) => {
                  const rowPending = deleteItemMutation.isPending && deleteItemMutation.variables?.itemId === Number(item.id)
                  return (
                    <TableRow key={item.id}>
                      <TableCell className="whitespace-nowrap">
                        <CopyableId value={String(item.id)} display={String(item.id).substring(0, 8)} label={`条目 ID ${item.id}`} />
                      </TableCell>
                      <TableCell className="whitespace-nowrap font-mono text-xs">{String(item.space_id).substring(0, 8)}</TableCell>
                      <TableCell className="max-w-[180px] truncate font-mono text-xs" title={String(item.item_key)}>
                        {String(item.item_key)}
                      </TableCell>
                      <TableCell className="whitespace-nowrap">{String(item.content_type)}</TableCell>
                      <TableCell className="whitespace-nowrap">{String(item.source)}</TableCell>
                      <TableCell className="max-w-lg truncate" title={String(item.content ?? '')}>
                        {String(item.content ?? '')}
                      </TableCell>
                      <TableCell className="whitespace-nowrap">
                        <Timestamp value={item.updated_at} />
                      </TableCell>
                      <TableCell className="whitespace-nowrap">
                        <Button
                          size="sm"
                          variant="destructive"
                          onClick={() => setDeleteTarget(item)}
                          disabled={deleteItemMutation.isPending}
                          aria-label={`删除条目 ${item.item_key}`}
                          aria-busy={rowPending}
                        >
                          {rowPending && <Loader2 className="animate-spin" aria-hidden="true" />}
                          {rowPending ? '删除中...' : '删除'}
                        </Button>
                      </TableCell>
                    </TableRow>
                  )
                })}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <AlertDialog open={!!deleteTarget} onOpenChange={(open) => { if (!open) setDeleteTarget(null) }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>删除记忆条目？</AlertDialogTitle>
            <AlertDialogDescription>
              将删除条目「{deleteTarget?.item_key}」，此操作无法撤销。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={() => {
                if (deleteTarget) {
                  deleteItemMutation.mutate({
                    spaceId: Number(deleteTarget.space_id),
                    itemId: Number(deleteTarget.id),
                  })
                }
                setDeleteTarget(null)
              }}
            >
              确认删除
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
