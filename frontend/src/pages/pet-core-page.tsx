import { useState } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import {
  createAdminApi,
  type CompanionInteraction,
  type PetActionName,
  type PetNeedSnapshot,
  type PetProactiveSignal,
} from '@/lib/admin-api'
import { cn } from '@/lib/utils'
import { StatCard } from '@/components/stat-card'
import { QueryErrorBanner } from '@/components/query-error-banner'
import { CardGridSkeleton } from '@/components/table-skeleton'
import { Timestamp } from '@/components/timestamp'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { RefreshCw, Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { toastMutationError } from '@/lib/feedback'

const api = createAdminApi()

const PET_ACTIONS: ReadonlyArray<{ key: PetActionName; label: string; variant: 'default' | 'secondary' | 'outline' }> = [
  { key: 'pat', label: '摸摸', variant: 'default' },
  { key: 'feed', label: '喂食', variant: 'secondary' },
  { key: 'wake', label: '唤醒', variant: 'outline' },
]

export function PetCorePage() {
  const queryClient = useQueryClient()
  const [note, setNote] = useState('')

  const { data, isLoading, isError, error, isFetching, refetch } = useQuery({
    queryKey: ['pet-overview'],
    queryFn: () => api.getPetOverview(),
  })

  const actionMutation = useMutation({
    mutationFn: ({ action, note }: { action: PetActionName; note: string }) =>
      api.recordPetAction(action, note || ''),
    retry: false,
    onSuccess: (_, vars) => {
      const label = PET_ACTIONS.find((a) => a.key === vars.action)?.label || vars.action
      toast.success(`${label} 已记录`)
      setNote('')
      queryClient.invalidateQueries({ queryKey: ['pet-overview'] })
    },
    onError: (err: Error) => {
      // 宠物动作属于非幂等追加写入，不提供自动重试，保留备注供人工确认后再提交
      toastMutationError(`宠物动作失败：${err.message}。备注已保留，请确认状态后再手动触发`)
    },
  })

  const item = data?.item
  const snapshot = item?.snapshot
  const companion = item?.companion
  const relationship = snapshot?.relationship
  const progress = snapshot?.progress
  const needs: readonly PetNeedSnapshot[] = Array.isArray(snapshot?.needs) ? snapshot.needs : []
  const signals: readonly PetProactiveSignal[] = Array.isArray(snapshot?.proactiveSignals)
    ? snapshot.proactiveSignals
    : []
  const recentInteractions: readonly CompanionInteraction[] = Array.isArray(companion?.recentInteractions)
    ? companion.recentInteractions
    : []

  const isActionPending = actionMutation.isPending
  const pendingActionKey: PetActionName | '' = isActionPending ? (actionMutation.variables?.action ?? '') : ''

  function handleAction(actionKey: PetActionName) {
    if (actionMutation.isPending) return
    const trimmedNote = note.trim().slice(0, 160)
    actionMutation.mutate({ action: actionKey, note: trimmedNote })
  }

  if (isLoading) {
    return (
      <div className="space-y-6">
        <h1 className="text-2xl font-bold tracking-tight">宠物核心</h1>
        <CardGridSkeleton count={6} className="grid-cols-1 md:grid-cols-2 lg:grid-cols-3" />
      </div>
    )
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold tracking-tight">宠物核心</h1>
        <Button variant="outline" onClick={() => void refetch()} disabled={isFetching} aria-busy={isFetching}>
          <RefreshCw className={`mr-2 h-4 w-4 ${isFetching ? 'animate-spin' : ''}`} aria-hidden="true" focusable="false" />
          刷新
        </Button>
      </div>

      {isError && (
        <QueryErrorBanner
          title="宠物核心状态加载失败"
          error={error}
          onRetry={() => void refetch()}
          retrying={isFetching}
        />
      )}

      <div className="grid gap-6 md:grid-cols-2 lg:grid-cols-3">
        {/* Relationship */}
        <section className="space-y-4 rounded-xl border bg-card p-6 shadow-(--shadow-card)">
          <h2 className="text-base font-semibold">关系与阶段</h2>
          <div className="grid grid-cols-2 gap-3">
            <StatCard label="关系等级" value={relationship?.level || '-'} className="border-0 bg-muted/40 shadow-none" />
            <StatCard label="当前阶段" value={progress?.progressLabel || '-'} className="border-0 bg-muted/40 shadow-none" />
          </div>
          {Boolean(relationship?.note) && (
            <p className="break-words text-sm text-muted-foreground">{relationship?.note}</p>
          )}
          <p className="break-words text-sm text-muted-foreground">{progress?.nextMilestone || '暂无下一阶段里程碑'}</p>
        </section>

        {/* Needs */}
        <section className="space-y-4 rounded-xl border bg-card p-6 shadow-(--shadow-card)">
          <h2 className="text-base font-semibold">需求状态</h2>
          {needs.length === 0 ? (
            <div className="text-sm text-muted-foreground">暂无需求数据</div>
          ) : (
            <div className="grid grid-cols-2 gap-3">
              {needs.map((n, i) => (
                <StatCard key={n.key || i} label={n.label || n.key || '需求'} value={n.value || '-'} className="border-0 bg-muted/40 shadow-none" />
              ))}
            </div>
          )}
        </section>

        {/* Proactive Signals */}
        <section className="space-y-4 rounded-xl border bg-card p-6 shadow-(--shadow-card)">
          <h2 className="text-base font-semibold">主动信号</h2>
          {signals.length === 0 ? (
            <div className="text-sm text-muted-foreground">暂无主动信号</div>
          ) : (
            <ul className="space-y-2 text-sm">
              {signals.map((s, i) => (
                <li key={s.key || i} className="break-words">
                  <strong>{s.label || s.key || '信号'}</strong>: {s.detail || '-'}
                </li>
              ))}
            </ul>
          )}
        </section>

        {/* Companion Summary — 避免三列卡片内部再三列导致文本溢出 */}
        <section className="space-y-4 rounded-xl border bg-card p-6 shadow-(--shadow-card)">
          <h2 className="text-base font-semibold">伙伴摘要</h2>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <StatCard
              label="宠物名"
              value={companion?.petName || '-'}
              className="border-0 bg-muted/40 shadow-none"
              valueClassName="text-base font-semibold break-words"
            />
            <StatCard
              label="循环模式"
              value={companion?.loopMode || '-'}
              className="border-0 bg-muted/40 shadow-none"
              valueClassName="text-base font-semibold break-words"
            />
            <StatCard
              label="状态来源"
              value={companion?.adapterLabel || '-'}
              className="border-0 bg-muted/40 shadow-none sm:col-span-2"
              valueClassName="text-base font-semibold break-words"
            />
          </div>
          {Boolean(companion?.statusLine) && (
            <p className="break-words text-sm text-muted-foreground">{companion?.statusLine}</p>
          )}
        </section>

        {/* Loop Actions */}
        <section className="space-y-4 rounded-xl border bg-card p-6 shadow-(--shadow-card)">
          <h2 className="text-base font-semibold">循环动作</h2>
          <p className="text-sm text-muted-foreground">直接记录摸摸 / 喂食 / 唤醒，验证宠物循环是否仍能持续推进。</p>
          <div className="space-y-1">
            <Label htmlFor="pet-action-note">动作备注</Label>
            <Textarea
              id="pet-action-note"
              rows={3}
              maxLength={160}
              placeholder="可选备注，会写入 pet-core 交互历史。"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              disabled={isActionPending}
              aria-describedby="note-counter"
            />
            <p
              id="note-counter"
              className={cn(
                'text-right text-xs tabular-nums text-muted-foreground',
                note.length >= 140 && 'font-medium text-warning',
              )}
            >
              {note.length}/160
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            {PET_ACTIONS.map((a) => (
              <Button
                key={a.key}
                size="sm"
                variant={a.variant}
                onClick={() => handleAction(a.key)}
                disabled={isActionPending}
                aria-busy={pendingActionKey === a.key}
              >
                {pendingActionKey === a.key && <Loader2 className="animate-spin" aria-hidden="true" focusable="false" />}
                {pendingActionKey === a.key ? `${a.label}...` : a.label}
              </Button>
            ))}
          </div>
          <p className="text-sm text-muted-foreground" role="status">
            {isActionPending ? '正在记录宠物动作...' : '准备记录下一次宠物动作。'}
          </p>
        </section>

        {/* Recent Interactions */}
        <section className="space-y-4 rounded-xl border bg-card p-6 shadow-(--shadow-card)">
          <h2 className="text-base font-semibold">最近交互</h2>
          {recentInteractions.length === 0 ? (
            <div className="text-sm text-muted-foreground">暂无最近交互</div>
          ) : (
            <div className="space-y-3">
              {recentInteractions.map((entry, i) => (
                <div key={`${entry.kind}-${entry.timestamp}-${i}`} className="rounded-lg border bg-background/50 p-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="text-sm font-medium">{entry.title || entry.kind || '互动'}</div>
                      <div className="mt-1 break-words text-sm text-muted-foreground">{entry.detail || '-'}</div>
                    </div>
                    <div className="shrink-0 text-right text-xs text-muted-foreground">
                      <div>{entry.source || 'pet-core'}</div>
                      <div className="mt-1">
                        <Timestamp value={entry.timestamp || null} />
                      </div>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  )
}
