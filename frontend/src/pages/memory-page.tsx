import { useState, useCallback } from 'react'
import { createAdminApi } from '@/lib/admin-api'
import type { MemorySpace, MemoryItem, MemoryGrant, MemoryIdentityLink } from '@/lib/admin-api'
import { normalizeFilterValue } from '@/lib/utils'
import { Badge } from '@/components/ui/badge'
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
import { humanizeErrorCode, toastMutationError } from '@/lib/feedback'
import { Database, FolderOpen, KeyRound, Link2, Loader2, RefreshCw, ShieldCheck } from 'lucide-react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'

const api = createAdminApi()

const SPACE_TYPES = ['operator', 'project', 'archive', 'system']
const ITEM_TYPES = ['note', 'fact', 'preference', 'event', 'companion_signal']
const ITEM_SOURCES = ['operator', 'auto', 'user', 'system']
const SUBJECT_TYPES = ['operator', 'user', 'agent', 'service'] as const
const ACCESS_LEVEL_OPTIONS = [
  { value: 'read', label: '只读 (read)' },
  { value: 'write', label: '读写 (write)' },
  { value: 'admin', label: '管理 (admin)' },
] as const
const PLATFORM_OPTIONS = [
  { value: 'bilibili', label: 'B 站 (bilibili)' },
  { value: 'qq', label: 'QQ (qq)' },
  { value: 'douyin', label: '抖音 (douyin)' },
  { value: 'kuaishou', label: '快手 (kuaishou)' },
] as const

type LinkMemoryIdentityInput = Parameters<typeof api.linkMemoryIdentity>[0] & {
  allow_reassign?: boolean
}

function AccessLevelBadge({ level }: { level: string }) {
  const normalized = level.trim().toLowerCase()
  if (normalized === 'admin') {
    return (
      <Badge variant="destructive" className="bg-badge-danger-bg text-badge-danger-fg">
        管理 (admin)
      </Badge>
    )
  }
  if (normalized === 'write') {
    return (
      <Badge variant="secondary" className="bg-badge-warning-bg text-badge-warning-fg">
        读写 (write)
      </Badge>
    )
  }
  return (
    <Badge variant="secondary" className="bg-badge-info-bg text-badge-info-fg">
      {normalized === 'read' ? '只读 (read)' : level}
    </Badge>
  )
}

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

  // Grants state
  const [grantSubjectType, setGrantSubjectType] = useState('operator')
  const [grantSubjectId, setGrantSubjectId] = useState('')
  const [grantAccessLevel, setGrantAccessLevel] = useState<'read' | 'write' | 'admin'>('read')
  const [grantFormError, setGrantFormError] = useState('')
  const [revokeTarget, setRevokeTarget] = useState<MemoryGrant | null>(null)

  // Identity Links state
  const [linkPlatformFilter, setLinkPlatformFilter] = useState('')
  const [linkPlatform, setLinkPlatform] = useState('bilibili')
  const [linkExternalId, setLinkExternalId] = useState('')
  const [linkSubjectType, setLinkSubjectType] = useState('user')
  const [linkSubjectId, setLinkSubjectId] = useState('')
  const [linkDisplayName, setLinkDisplayName] = useState('')
  const [allowReassign, setAllowReassign] = useState(false)
  const [linkFormError, setLinkFormError] = useState('')
  const [linkConflictNotice, setLinkConflictNotice] = useState('')

  const { data: spaces, isLoading, isError: spacesError, error: spacesErrorObj, isFetching: spacesFetching, refetch } = useQuery<{ items: MemorySpace[] }>({
    queryKey: ['memory-spaces'],
    queryFn: () => api.getMemorySpaces(),
  })

  const { data: items, isLoading: loadingItems, isError: itemsError, error: itemsErrorObj, isFetching: itemsFetching, refetch: refetchItems } = useQuery<{ items: MemoryItem[] }>({
    queryKey: ['memory-items', selectedSpaceId],
    queryFn: () => (selectedSpaceId ? api.getMemorySpaceItems(Number(selectedSpaceId)) : Promise.resolve({ items: [] })),
    enabled: !!selectedSpaceId,
  })

  const {
    data: grantsData,
    isLoading: loadingGrants,
    isError: grantsError,
    error: grantsErrorObj,
    isFetching: grantsFetching,
    refetch: refetchGrants,
  } = useQuery<{ items: MemoryGrant[] }>({
    queryKey: ['memory-grants', selectedSpaceId],
    queryFn: () =>
      selectedSpaceId
        ? api.getMemoryGrants({ space_id: Number(selectedSpaceId) })
        : Promise.resolve({ items: [] }),
    enabled: !!selectedSpaceId,
  })

  const {
    data: linksData,
    isLoading: loadingLinks,
    isError: linksError,
    error: linksErrorObj,
    isFetching: linksFetching,
    refetch: refetchLinks,
  } = useQuery<{ items: MemoryIdentityLink[] }>({
    queryKey: ['memory-identity-links', { platform: linkPlatformFilter }],
    queryFn: () =>
      api.getMemoryIdentityLinks({
        platform: normalizeFilterValue(linkPlatformFilter),
      }),
  })

  const spaceList = Array.isArray(spaces?.items) ? spaces.items : []
  const itemList = Array.isArray(items?.items) ? items.items : []
  const grantList = Array.isArray(grantsData?.items) ? grantsData.items : []
  const identityLinkList = Array.isArray(linksData?.items) ? linksData.items : []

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

  const grantAccessMutation = useMutation({
    mutationFn: (payload: { space_id: number; subject_type: string; subject_id: string; access_level: string }) =>
      api.grantMemorySpaceAccess(payload),
    onSuccess: () => {
      toast.success('空间授权已生效')
      if (selectedSpaceId) {
        queryClient.invalidateQueries({ queryKey: ['memory-grants', selectedSpaceId] })
      }
      setGrantSubjectId('')
      setGrantAccessLevel('read')
      setGrantFormError('')
    },
    onError: (err: Error) => {
      toastMutationError(`授权失败：${err.message}。请检查主体标识与权限级别后重试`)
    },
  })

  const revokeGrantMutation = useMutation({
    mutationFn: (params: { grantId: number; spaceId: number }) =>
      api.revokeMemoryGrant(params.grantId, params.spaceId),
    onSuccess: () => {
      toast.success('空间授权已撤销')
      if (selectedSpaceId) {
        queryClient.invalidateQueries({ queryKey: ['memory-grants', selectedSpaceId] })
      }
    },
    onError: (err: Error) => {
      toastMutationError(`撤销失败：${err.message}。请刷新授权列表后重试`)
    },
  })

  const linkIdentityMutation = useMutation({
    mutationFn: (payload: LinkMemoryIdentityInput) => api.linkMemoryIdentity(payload),
    onSuccess: () => {
      toast.success('跨平台身份绑定成功')
      queryClient.invalidateQueries({ queryKey: ['memory-identity-links'] })
      setLinkExternalId('')
      setLinkSubjectId('')
      setLinkDisplayName('')
      setAllowReassign(false)
      setLinkFormError('')
      setLinkConflictNotice('')
    },
    onError: (err: Error) => {
      if (err.message.includes('identity_link_conflict')) {
        setLinkConflictNotice(
          `${humanizeErrorCode('identity_link_conflict')}。如确认迁移归属，请勾选「允许覆盖已有绑定」后重新提交。`,
        )
      } else {
        setLinkConflictNotice('')
      }
      toastMutationError(`绑定失败：${err.message}`)
    },
  })

  const handleRefresh = useCallback(() => {
    void refetch()
    void refetchLinks()
    if (selectedSpaceId) {
      queryClient.invalidateQueries({ queryKey: ['memory-items', selectedSpaceId] })
      queryClient.invalidateQueries({ queryKey: ['memory-grants', selectedSpaceId] })
    }
  }, [refetch, refetchLinks, queryClient, selectedSpaceId])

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

  const handleGrantSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    const st = grantSubjectType.trim()
    const sid = grantSubjectId.trim()
    if (!selectedSpaceId || !st || !sid) {
      setGrantFormError('请先选择记忆空间，并填写主体类型与主体标识')
      return
    }
    setGrantFormError('')
    grantAccessMutation.mutate({
      space_id: Number(selectedSpaceId),
      subject_type: st,
      subject_id: sid,
      access_level: grantAccessLevel,
    })
  }

  const handleLinkSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    const st = linkSubjectType.trim()
    const sid = linkSubjectId.trim()
    const ext = linkExternalId.trim()
    const plat = linkPlatform.trim()
    if (!plat || !ext || !st || !sid) {
      setLinkFormError('请完整填写平台、外部账号 ID、主体类型和主体标识')
      return
    }
    setLinkFormError('')
    setLinkConflictNotice('')
    const payload: LinkMemoryIdentityInput = {
      platform: plat,
      external_id: ext,
      subject_type: st,
      subject_id: sid,
      ...(linkDisplayName.trim() ? { display_name: linkDisplayName.trim() } : {}),
      ...(allowReassign ? { allow_reassign: true } : {}),
    }
    linkIdentityMutation.mutate(payload)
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

  const refreshing = spacesFetching || itemsFetching || grantsFetching || linksFetching

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold tracking-tight">Memory 管理</h1>
        <Button onClick={handleRefresh} variant="outline" disabled={refreshing} aria-busy={refreshing}>
          <RefreshCw
            className={`mr-2 h-4 w-4 ${refreshing ? 'animate-spin' : ''}`}
            aria-hidden="true"
            focusable="false"
          />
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
                {createSpaceMutation.isPending && <Loader2 className="animate-spin" aria-hidden="true" focusable="false" />}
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
                {upsertItemMutation.isPending && <Loader2 className="animate-spin" aria-hidden="true" focusable="false" />}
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

      {/* Items Table */}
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
                          {rowPending && <Loader2 className="animate-spin" aria-hidden="true" focusable="false" />}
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

      {/* Memory Space Grants Management */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <ShieldCheck className="size-4 text-primary" aria-hidden="true" focusable="false" />
            <h2>记忆空间授权（Grants）</h2>
          </CardTitle>
          <CardDescription>
            管理当前所选记忆空间的访问主体与权限级别（read / write / admin）
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          {!selectedSpaceId ? (
            <EmptyState
              icon={KeyRound}
              title="请先选择一个记忆空间以管理授权"
              description="在上方「所属空间」下拉框中选择目标空间后，即可查看、新增或撤销该空间的访问授权。"
            />
          ) : (
            <>
              <form onSubmit={handleGrantSubmit} className="grid gap-4 md:grid-cols-4" noValidate>
                <div className="space-y-1.5">
                  <Label htmlFor="grant-subject-type">主体类型 (subject_type)</Label>
                  <Input
                    id="grant-subject-type"
                    list="grant-subject-types"
                    value={grantSubjectType}
                    onChange={(e) => {
                      setGrantSubjectType(e.target.value)
                      if (grantFormError) setGrantFormError('')
                    }}
                    aria-invalid={!!grantFormError && !grantSubjectType.trim()}
                    required
                  />
                  <datalist id="grant-subject-types">
                    {SUBJECT_TYPES.map((t) => <option key={t} value={t} />)}
                  </datalist>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="grant-subject-id">主体标识 (subject_id)</Label>
                  <Input
                    id="grant-subject-id"
                    placeholder="如 operator:alice / uid:1001"
                    value={grantSubjectId}
                    onChange={(e) => {
                      setGrantSubjectId(e.target.value)
                      if (grantFormError) setGrantFormError('')
                    }}
                    aria-invalid={!!grantFormError && !grantSubjectId.trim()}
                    required
                  />
                </div>
                <div className="space-y-1.5">
                  <Label id="grant-access-level-label" htmlFor="grant-access-level">访问级别</Label>
                  <Select
                    value={grantAccessLevel}
                    onValueChange={(val) => {
                      if (val === 'read' || val === 'write' || val === 'admin') {
                        setGrantAccessLevel(val)
                      }
                    }}
                  >
                    <SelectTrigger id="grant-access-level" aria-labelledby="grant-access-level-label" className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {ACCESS_LEVEL_OPTIONS.map((opt) => (
                        <SelectItem key={opt.value} value={opt.value}>{opt.label}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="flex items-end">
                  <Button
                    type="submit"
                    className="w-full md:w-auto"
                    disabled={grantAccessMutation.isPending}
                    aria-busy={grantAccessMutation.isPending}
                  >
                    {grantAccessMutation.isPending && (
                      <Loader2 className="mr-1.5 h-4 w-4 animate-spin" aria-hidden="true" focusable="false" />
                    )}
                    {grantAccessMutation.isPending ? '授权中...' : '添加授权'}
                  </Button>
                </div>
                {grantFormError && (
                  <p role="alert" className="text-sm text-destructive md:col-span-4">{grantFormError}</p>
                )}
              </form>

              {grantsError ? (
                <QueryErrorBanner
                  title="空间授权列表加载失败"
                  error={grantsErrorObj}
                  onRetry={() => void refetchGrants()}
                  retrying={grantsFetching}
                />
              ) : loadingGrants ? (
                <TableSkeleton rows={3} columns={6} />
              ) : grantList.length === 0 ? (
                <EmptyState
                  icon={KeyRound}
                  title="当前空间暂无授权记录"
                  description="可通过上方表单为运营主体、用户或服务添加 read / write / admin 访问权限。"
                />
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="whitespace-nowrap">ID</TableHead>
                      <TableHead className="whitespace-nowrap">主体类型</TableHead>
                      <TableHead>主体标识</TableHead>
                      <TableHead className="whitespace-nowrap">权限级别</TableHead>
                      <TableHead className="whitespace-nowrap">更新时间</TableHead>
                      <TableHead className="whitespace-nowrap">操作</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {grantList.map((grant) => {
                      const rowPending =
                        revokeGrantMutation.isPending && revokeGrantMutation.variables?.grantId === grant.id
                      return (
                        <TableRow key={grant.id}>
                          <TableCell className="whitespace-nowrap">
                            <CopyableId value={String(grant.id)} label={`授权 ID ${grant.id}`} />
                          </TableCell>
                          <TableCell className="whitespace-nowrap font-mono text-xs">{grant.subject_type}</TableCell>
                          <TableCell className="max-w-[200px] truncate" title={grant.subject_id}>
                            <CopyableId value={grant.subject_id} label={`主体 ${grant.subject_id}`} />
                          </TableCell>
                          <TableCell className="whitespace-nowrap">
                            <AccessLevelBadge level={grant.access_level} />
                          </TableCell>
                          <TableCell className="whitespace-nowrap">
                            <Timestamp value={grant.updated_at ?? grant.created_at} />
                          </TableCell>
                          <TableCell className="whitespace-nowrap">
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={() => setRevokeTarget(grant)}
                              disabled={revokeGrantMutation.isPending}
                              aria-label={`撤销授权 ${grant.subject_type}:${grant.subject_id}`}
                              aria-busy={rowPending}
                            >
                              {rowPending && (
                                <Loader2 className="mr-1 h-3 w-3 animate-spin" aria-hidden="true" focusable="false" />
                              )}
                              {rowPending ? '撤销中...' : '撤销'}
                            </Button>
                          </TableCell>
                        </TableRow>
                      )
                    })}
                  </TableBody>
                </Table>
              )}
            </>
          )}
        </CardContent>
      </Card>

      {/* Cross-Platform Identity Links */}
      <Card>
        <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3">
          <div>
            <CardTitle className="flex items-center gap-2">
              <Link2 className="size-4 text-primary" aria-hidden="true" focusable="false" />
              <h2>跨平台身份绑定（Identity Links）</h2>
            </CardTitle>
            <CardDescription>
              将 B 站、QQ、抖音、快手外部账号关联到统一内部记忆主体，防止归属冲突
            </CardDescription>
          </div>
          <div className="w-44">
            <Label id="link-platform-filter-label" htmlFor="link-platform-filter" className="sr-only">
              按平台筛选身份绑定
            </Label>
            <Select
              value={linkPlatformFilter || '__all__'}
              onValueChange={(val) => setLinkPlatformFilter(val === '__all__' ? '' : val)}
            >
              <SelectTrigger id="link-platform-filter" aria-labelledby="link-platform-filter-label" className="w-full">
                <SelectValue placeholder="全部平台" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="__all__">全部平台</SelectItem>
                {PLATFORM_OPTIONS.map((opt) => (
                  <SelectItem key={opt.value} value={opt.value}>{opt.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </CardHeader>
        <CardContent className="space-y-5">
          <form onSubmit={handleLinkSubmit} className="grid gap-4 md:grid-cols-3" noValidate>
            <div className="space-y-1.5">
              <Label id="link-platform-label" htmlFor="link-platform">外部平台</Label>
              <Select value={linkPlatform} onValueChange={setLinkPlatform}>
                <SelectTrigger id="link-platform" aria-labelledby="link-platform-label" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {PLATFORM_OPTIONS.map((opt) => (
                    <SelectItem key={opt.value} value={opt.value}>{opt.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="link-external-id">外部账号 ID (external_id)</Label>
              <Input
                id="link-external-id"
                placeholder="如 12345678"
                value={linkExternalId}
                onChange={(e) => {
                  setLinkExternalId(e.target.value)
                  if (linkFormError) setLinkFormError('')
                  if (linkConflictNotice) setLinkConflictNotice('')
                }}
                aria-invalid={!!linkFormError && !linkExternalId.trim()}
                required
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="link-display-name">展示名称（可选）</Label>
              <Input
                id="link-display-name"
                placeholder="昵称或备注"
                value={linkDisplayName}
                onChange={(e) => setLinkDisplayName(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="link-subject-type">主体类型 (subject_type)</Label>
              <Input
                id="link-subject-type"
                list="link-subject-types"
                value={linkSubjectType}
                onChange={(e) => {
                  setLinkSubjectType(e.target.value)
                  if (linkFormError) setLinkFormError('')
                }}
                aria-invalid={!!linkFormError && !linkSubjectType.trim()}
                required
              />
              <datalist id="link-subject-types">
                {SUBJECT_TYPES.map((t) => <option key={t} value={t} />)}
              </datalist>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="link-subject-id">主体标识 (subject_id)</Label>
              <Input
                id="link-subject-id"
                placeholder="如 user:main-01"
                value={linkSubjectId}
                onChange={(e) => {
                  setLinkSubjectId(e.target.value)
                  if (linkFormError) setLinkFormError('')
                  if (linkConflictNotice) setLinkConflictNotice('')
                }}
                aria-invalid={!!linkFormError && !linkSubjectId.trim()}
                required
              />
            </div>
            <div className="flex items-end">
              <div className="flex min-h-11 items-center gap-2.5">
                <input
                  id="link-allow-reassign"
                  type="checkbox"
                  checked={allowReassign}
                  onChange={(e) => setAllowReassign(e.target.checked)}
                  className="size-4 shrink-0 rounded border border-input accent-primary focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring"
                />
                <Label htmlFor="link-allow-reassign" className="cursor-pointer text-xs leading-snug">
                  允许覆盖已有绑定（allow_reassign）
                </Label>
              </div>
            </div>
            {linkFormError && (
              <p role="alert" className="text-sm text-destructive md:col-span-3">{linkFormError}</p>
            )}
            {linkConflictNotice && (
              <div
                role="alert"
                className="rounded-lg border border-destructive/40 bg-destructive/10 px-3.5 py-2.5 text-xs text-destructive md:col-span-3"
              >
                {linkConflictNotice}
              </div>
            )}
            <div className="md:col-span-3">
              <Button
                type="submit"
                disabled={linkIdentityMutation.isPending}
                aria-busy={linkIdentityMutation.isPending}
              >
                {linkIdentityMutation.isPending && (
                  <Loader2 className="mr-1.5 h-4 w-4 animate-spin" aria-hidden="true" focusable="false" />
                )}
                {linkIdentityMutation.isPending ? '绑定中...' : '绑定身份'}
              </Button>
            </div>
          </form>

          {linksError ? (
            <QueryErrorBanner
              title="跨平台身份绑定列表加载失败"
              error={linksErrorObj}
              onRetry={() => void refetchLinks()}
              retrying={linksFetching}
            />
          ) : loadingLinks ? (
            <TableSkeleton rows={3} columns={7} />
          ) : identityLinkList.length === 0 ? (
            <EmptyState
              icon={Link2}
              title="暂无跨平台身份绑定"
              description="绑定外部平台账号与内部主体后，宠物可跨平台识别同一用户的历史记忆上下文。"
            />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="whitespace-nowrap">ID</TableHead>
                  <TableHead className="whitespace-nowrap">平台</TableHead>
                  <TableHead>外部账号 ID</TableHead>
                  <TableHead className="whitespace-nowrap">主体类型</TableHead>
                  <TableHead>主体标识</TableHead>
                  <TableHead>展示名称</TableHead>
                  <TableHead className="whitespace-nowrap">更新时间</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {identityLinkList.map((link) => (
                  <TableRow key={link.id}>
                    <TableCell className="whitespace-nowrap">
                      <CopyableId value={String(link.id)} label={`绑定 ID ${link.id}`} />
                    </TableCell>
                    <TableCell className="whitespace-nowrap">
                      <Badge variant="outline" className="bg-badge-info-bg text-badge-info-fg">
                        {link.platform}
                      </Badge>
                    </TableCell>
                    <TableCell className="max-w-[180px] truncate" title={link.external_id}>
                      <CopyableId value={link.external_id} label={`外部 ID ${link.external_id}`} />
                    </TableCell>
                    <TableCell className="whitespace-nowrap font-mono text-xs">{link.subject_type}</TableCell>
                    <TableCell className="max-w-[180px] truncate" title={link.subject_id}>
                      <CopyableId value={link.subject_id} label={`主体 ${link.subject_id}`} />
                    </TableCell>
                    <TableCell className="max-w-[160px] truncate" title={link.display_name ?? undefined}>
                      {link.display_name || '-'}
                    </TableCell>
                    <TableCell className="whitespace-nowrap">
                      <Timestamp value={link.updated_at ?? link.created_at} />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      {/* Delete Memory Item Confirmation */}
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

      {/* Revoke Grant Confirmation */}
      <AlertDialog open={!!revokeTarget} onOpenChange={(open) => { if (!open) setRevokeTarget(null) }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>撤销空间授权？</AlertDialogTitle>
            <AlertDialogDescription>
              将撤销「{revokeTarget?.subject_type}:{revokeTarget?.subject_id}」的 {revokeTarget?.access_level} 访问权限，撤销后立即失效。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={() => {
                if (revokeTarget) {
                  revokeGrantMutation.mutate({
                    grantId: revokeTarget.id,
                    spaceId: Number(revokeTarget.space_id || selectedSpaceId),
                  })
                }
                setRevokeTarget(null)
              }}
            >
              确认撤销
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
