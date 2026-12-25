import { useState, useEffect, useMemo } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { createAdminApi, type RoleCard } from '@/lib/admin-api'
import { QueryErrorBanner } from '@/components/query-error-banner'
import { Skeleton } from '@/components/ui/skeleton'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select'
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { RefreshCw, Plus, Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { toastMutationError } from '@/lib/feedback'

const api = createAdminApi()

interface CardFormData {
  key: string
  name: string
  description: string
  system_prompt: string
  tone: string
  constraints: string
}

type RoleCardRecord = RoleCard & {
  key?: string
  name?: string
  description?: string
  system_prompt?: string
  tone?: unknown
  constraints?: unknown
  enabled?: boolean
  is_active?: boolean
  active?: boolean
}

const emptyForm: CardFormData = {
  key: '',
  name: '',
  description: '',
  system_prompt: '',
  tone: '',
  constraints: '',
}

type PendingNav = { kind: 'select'; key: string } | { kind: 'new' } | null
type PendingAction = 'save' | 'activate' | 'disable' | null

function serializeTextField(value: unknown): string {
  if (value == null || value === '') return ''
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      try {
        return JSON.stringify(JSON.parse(trimmed), null, 2)
      } catch {
        return value
      }
    }
    return value
  }
  try {
    return JSON.stringify(value, null, 2)
  } catch {
    return String(value)
  }
}

function parseToneInput(raw: string): { ok: true; value: string | Record<string, unknown> } | { ok: false; error: string } {
  const trimmed = raw.trim()
  if (!trimmed) {
    return { ok: true, value: '' }
  }
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const parsed: unknown = JSON.parse(trimmed)
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        return { ok: false, error: 'Tone JSON 必须为对象格式（例如 {"core_traits": ...}）' }
      }
      return { ok: true, value: parsed as Record<string, unknown> }
    } catch {
      return { ok: false, error: 'Tone JSON 格式无效，请检查括号、逗号与引号' }
    }
  }
  return { ok: true, value: trimmed }
}

function isRoleCardActive(card: RoleCardRecord | null): boolean {
  return Boolean(card && (card.is_active ?? card.active))
}

function cardToForm(card: RoleCardRecord | null): CardFormData {
  if (!card) return emptyForm
  return {
    key: card.key || '',
    name: card.name || '',
    description: card.description || '',
    system_prompt: card.system_prompt || '',
    tone: serializeTextField(card.tone),
    constraints: serializeTextField(card.constraints),
  }
}

export function RoleCardsPage() {
  const queryClient = useQueryClient()
  const [selectedKey, setSelectedKey] = useState('')
  const [form, setForm] = useState<CardFormData>(emptyForm)
  const [originalData, setOriginalData] = useState<RoleCardRecord | null>(null)
  const [pendingNav, setPendingNav] = useState<PendingNav>(null)
  const [pendingAction, setPendingAction] = useState<PendingAction>(null)
  const [dirty, setDirty] = useState(false)

  const { data, isLoading, isError, error, isFetching, refetch } = useQuery({
    queryKey: ['role-cards'],
    queryFn: () => api.getRoleCards({ limit: 100 }),
  })

  const cards = useMemo(
    () => (Array.isArray(data?.items) ? (data.items as RoleCardRecord[]) : []),
    [data],
  )

  // 查询刷新后（如激活/禁用/保存），若当前没有未保存修改，同步最新服务器状态到编辑器基线
  useEffect(() => {
    if (!selectedKey) return
    const latest = cards.find((c) => c.key === selectedKey) ?? null
    if (!latest) return
    setOriginalData(latest)
    if (!dirty) {
      setForm(cardToForm(latest))
    }
  }, [cards, selectedKey, dirty])

  // 未保存离开页面的浏览器级保护
  useEffect(() => {
    if (!dirty) return
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', handleBeforeUnload)
    return () => window.removeEventListener('beforeunload', handleBeforeUnload)
  }, [dirty])

  function fillEditor(card: RoleCardRecord | null) {
    setOriginalData(card)
    setForm(cardToForm(card))
    setDirty(false)
  }

  function proceedNav(nav: PendingNav) {
    if (!nav) return
    if (nav.kind === 'select') {
      setSelectedKey(nav.key)
      fillEditor(cards.find((c) => c.key === nav.key) || null)
    } else {
      setSelectedKey('')
      fillEditor(null)
    }
  }

  function guardedNav(nav: Exclude<PendingNav, null>) {
    if (!dirty) {
      proceedNav(nav)
      return
    }
    setPendingNav(nav)
  }

  function handleSelectChange(nextValue: string) {
    if (nextValue === '__new__') {
      guardedNav({ kind: 'new' })
      return
    }
    if (nextValue === selectedKey) return
    guardedNav({ kind: 'select', key: nextValue })
  }

  function handleNew() {
    guardedNav({ kind: 'new' })
  }

  function updateField(field: keyof CardFormData, value: string) {
    setDirty(true)
    setForm((prev) => ({ ...prev, [field]: value }))
  }

  const toneValidation = useMemo(() => parseToneInput(form.tone), [form.tone])
  const toneError = toneValidation.ok ? '' : toneValidation.error
  const currentCardActive = isRoleCardActive(originalData)

  async function handleSave() {
    const trimmedKey = form.key.trim()
    if (!trimmedKey) {
      toast.warning('Key 不能为空')
      return
    }

    const parsedTone = parseToneInput(form.tone)
    if (!parsedTone.ok) {
      toast.warning(parsedTone.error)
      return
    }

    const payload: Record<string, unknown> = {
      key: trimmedKey,
      name: form.name.trim(),
      description: form.description.trim(),
      system_prompt: form.system_prompt.trim(),
      tone: parsedTone.value,
    }
    const rawConstraints = form.constraints.trim()
    if (!rawConstraints) {
      payload.constraints = ''
    } else {
      try {
        payload.constraints = JSON.parse(rawConstraints)
      } catch {
        payload.constraints = rawConstraints
      }
    }

    setPendingAction('save')
    try {
      if (originalData?.key) {
        await api.updateRoleCard(originalData.key, payload)
        toast.success('保存成功')
      } else {
        await api.createRoleCard(payload)
        toast.success('创建成功')
      }
      setDirty(false)
      setSelectedKey(trimmedKey)
      await queryClient.invalidateQueries({ queryKey: ['role-cards'] })
    } catch (err) {
      toastMutationError(`操作失败: ${(err as Error).message}`)
    } finally {
      setPendingAction(null)
    }
  }

  async function handleActivate() {
    if (!originalData?.key) return
    setPendingAction('activate')
    try {
      await api.activateRoleCard(originalData.key)
      toast.success('已激活')
      await queryClient.invalidateQueries({ queryKey: ['role-cards'] })
    } catch (err) {
      toastMutationError(`激活失败: ${(err as Error).message}`, { retry: handleActivate })
    } finally {
      setPendingAction(null)
    }
  }

  async function handleDisable() {
    if (!originalData?.key) return
    setPendingAction('disable')
    try {
      await api.disableRoleCard(originalData.key)
      toast.success('已禁用')
      await queryClient.invalidateQueries({ queryKey: ['role-cards'] })
    } catch (err) {
      toastMutationError(`禁用失败: ${(err as Error).message}`, { retry: handleDisable })
    } finally {
      setPendingAction(null)
    }
  }

  const busy = pendingAction !== null

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold tracking-tight">角色卡管理</h1>
        <Button
          variant="outline"
          onClick={() => void refetch()}
          disabled={isFetching}
          aria-busy={isFetching}
        >
          <RefreshCw className={`mr-2 h-4 w-4 ${isFetching ? 'animate-spin' : ''}`} aria-hidden="true" />
          刷新
        </Button>
      </div>

      {isError && (
        <QueryErrorBanner
          title="角色卡列表加载失败"
          error={error}
          onRetry={() => void refetch()}
          retrying={isFetching}
        />
      )}

      {/* Selector */}
      <div className="flex flex-wrap items-end gap-3">
        <div className="w-full space-y-1 sm:w-auto">
          <Label id="role-card-select-label" htmlFor="role-card-select">选择角色卡</Label>
          <Select value={selectedKey || '__new__'} onValueChange={handleSelectChange}>
            <SelectTrigger
              id="role-card-select"
              aria-labelledby="role-card-select-label"
              className="w-full sm:w-64"
            >
              <SelectValue placeholder="-- 新建 --" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="__new__">-- 新建 --</SelectItem>
              {cards.map((c) => (
                <SelectItem key={c.key} value={String(c.key)}>
                  {c.name || c.key}{isRoleCardActive(c) ? ' (当前生效)' : ''}{c.enabled === false ? ' (禁用)' : ''}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <Button variant="outline" onClick={handleNew} disabled={busy}>
          <Plus className="mr-2 h-4 w-4" aria-hidden="true" /> 新建
        </Button>
      </div>

      {/* Editor */}
      {isLoading ? (
        <div aria-busy="true" role="status" className="space-y-4 rounded-xl border bg-card p-6 shadow-(--shadow-card)">
          <span className="sr-only">加载角色卡中</span>
          <Skeleton className="h-6 w-40" />
          <div className="grid gap-4 sm:grid-cols-2">
            <Skeleton className="h-11 w-full" />
            <Skeleton className="h-11 w-full" />
          </div>
          <Skeleton className="h-11 w-full" />
          <Skeleton className="h-28 w-full" />
          <Skeleton className="h-11 w-full" />
        </div>
      ) : (
        <div className="space-y-4 rounded-xl border bg-card p-6 shadow-(--shadow-card)">
          <h2 className="flex flex-wrap items-center gap-2 text-lg font-semibold">
            <span>{originalData ? `编辑: ${originalData.name || originalData.key}` : '新建角色卡'}</span>
            {currentCardActive && (
              <span className="rounded-full bg-badge-success-bg px-2 py-0.5 text-xs font-medium text-badge-success-fg">
                当前生效
              </span>
            )}
            {originalData?.enabled === false && (
              <span className="rounded-full bg-badge-muted-bg px-2 py-0.5 text-xs font-medium text-badge-muted-fg">
                已禁用
              </span>
            )}
            {dirty && (
              <span className="text-sm font-normal text-warning" role="status">· 未保存</span>
            )}
          </h2>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1">
              <Label htmlFor="rc-key">Key</Label>
              <Input
                id="rc-key"
                placeholder="唯一标识 (英文)"
                value={form.key}
                onChange={(e) => updateField('key', e.target.value)}
                disabled={!!originalData}
                required
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="rc-name">名称</Label>
              <Input
                id="rc-name"
                placeholder="角色名称"
                value={form.name}
                onChange={(e) => updateField('name', e.target.value)}
              />
            </div>
          </div>
          <div className="space-y-1">
            <Label htmlFor="rc-desc">描述</Label>
            <Input
              id="rc-desc"
              placeholder="简短描述"
              value={form.description}
              onChange={(e) => updateField('description', e.target.value)}
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="rc-prompt">System Prompt</Label>
            <Textarea
              id="rc-prompt"
              rows={4}
              placeholder="系统提示词"
              value={form.system_prompt}
              onChange={(e) => updateField('system_prompt', e.target.value)}
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="rc-tone">语气 / 三层人格配置 (Tone)</Label>
            <Textarea
              id="rc-tone"
              rows={4}
              placeholder='语气描述（如 friendly, witty）或 JSON 对象（如 {"core_traits": ...}）'
              value={form.tone}
              onChange={(e) => updateField('tone', e.target.value)}
              aria-invalid={Boolean(toneError)}
              aria-describedby={toneError ? 'rc-tone-error' : undefined}
              className="font-mono text-sm"
            />
            {toneError && (
              <p id="rc-tone-error" role="alert" className="text-xs text-destructive">
                {toneError}
              </p>
            )}
          </div>
          <div className="space-y-1">
            <Label htmlFor="rc-constraints">约束 (Constraints)</Label>
            <Textarea
              id="rc-constraints"
              rows={2}
              placeholder="行为约束，JSON 或文本"
              value={form.constraints}
              onChange={(e) => updateField('constraints', e.target.value)}
            />
          </div>
          <div className="flex flex-wrap gap-2">
            <Button onClick={handleSave} disabled={busy} aria-busy={pendingAction === 'save'}>
              {pendingAction === 'save' && <Loader2 className="animate-spin" aria-hidden="true" />}
              {pendingAction === 'save' ? '保存中...' : '保存角色卡'}
            </Button>
            {originalData && !currentCardActive && (
              <Button variant="secondary" onClick={handleActivate} disabled={busy} aria-busy={pendingAction === 'activate'}>
                {pendingAction === 'activate' && <Loader2 className="animate-spin" aria-hidden="true" />}
                {pendingAction === 'activate' ? '激活中...' : '激活'}
              </Button>
            )}
            {originalData && originalData.enabled !== false && (
              <Button variant="destructive" onClick={handleDisable} disabled={busy} aria-busy={pendingAction === 'disable'}>
                {pendingAction === 'disable' && <Loader2 className="animate-spin" aria-hidden="true" />}
                {pendingAction === 'disable' ? '禁用中...' : '禁用'}
              </Button>
            )}
          </div>
        </div>
      )}

      {/* Dirty-form navigation guard */}
      <AlertDialog open={pendingNav !== null} onOpenChange={(open) => { if (!open) setPendingNav(null) }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>放弃未保存的修改？</AlertDialogTitle>
            <AlertDialogDescription>
              当前角色卡有未保存的修改，切换后这些修改将丢失。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>继续编辑</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={() => { proceedNav(pendingNav); setPendingNav(null) }}
            >
              放弃修改
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
