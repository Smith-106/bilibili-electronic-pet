import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { createAdminApi } from '@/lib/admin-api'
import { cn } from '@/lib/utils'
import { StatCard } from '@/components/stat-card'
import { QueryErrorBanner } from '@/components/query-error-banner'
import { CardGridSkeleton } from '@/components/table-skeleton'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { Check, Loader2, RefreshCw, RotateCcw, Shield, Sparkles, UserCog } from 'lucide-react'
import { toast } from 'sonner'
import { toastMutationError } from '@/lib/feedback'

const api = createAdminApi()

const DEFAULT_STYLE_PRESETS = ['auto', 'empathy', 'meme', 'normal'] as const
const DEFAULT_ROLE_PRESETS = ['auto', 'default', 'comfort', 'playful'] as const

const STYLE_META: Record<string, { label: string; description: string }> = {
  auto: {
    label: '自动适配',
    description: '根据评论语境、情绪极性与话题类型自动匹配回复风格',
  },
  empathy: {
    label: '共情陪伴',
    description: '强调理解、温暖鼓励与情绪安抚，适合倾诉类评论',
  },
  meme: {
    label: '玩梗互动',
    description: '轻松俏皮、贴近 B 站社区语境与热梗节奏的互动风格',
  },
  normal: {
    label: '日常自然',
    description: '克制平实、自然交流的通用回复风格，降低过度修饰',
  },
}

const ROLE_META: Record<string, { label: string; description: string }> = {
  auto: {
    label: '自动调度',
    description: '按互动场景与情绪线索动态选择最合适的角色档案',
  },
  default: {
    label: '标准伴宠',
    description: '平衡陪伴感、亲和力与克制边界的默认人设',
  },
  comfort: {
    label: '治愈安抚',
    description: '更侧重温柔倾听、减压安慰与正向情绪陪伴',
  },
  playful: {
    label: '活泼元气',
    description: '更具活力、趣味互动与轻快语气的元气人设',
  },
}

function mergePresets(serverPresets: string[] | undefined, fallback: readonly string[]): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  const source = Array.isArray(serverPresets) && serverPresets.length > 0 ? serverPresets : fallback
  for (const item of source) {
    const normalized = item.trim().toLowerCase()
    if (normalized && !seen.has(normalized)) {
      seen.add(normalized)
      result.push(normalized)
    }
  }
  return result.length > 0 ? result : [...fallback]
}

export function ProfilesPage() {
  const queryClient = useQueryClient()
  const [draftStyle, setDraftStyle] = useState<string | null>(null)
  const [draftRole, setDraftRole] = useState<string | null>(null)

  const styleQuery = useQuery({
    queryKey: ['style-profile'],
    queryFn: () => api.getStyleProfile(),
  })

  const roleQuery = useQuery({
    queryKey: ['role-profile'],
    queryFn: () => api.getRoleProfile(),
  })

  const currentStyle = (styleQuery.data?.style_profile ?? styleQuery.data?.style ?? 'auto').trim().toLowerCase()
  const currentRole = (roleQuery.data?.role_profile ?? roleQuery.data?.role ?? 'auto').trim().toLowerCase()

  const stylePresets = useMemo(
    () => mergePresets(styleQuery.data?.preset_profiles, DEFAULT_STYLE_PRESETS),
    [styleQuery.data?.preset_profiles],
  )
  const rolePresets = useMemo(
    () => mergePresets(roleQuery.data?.preset_profiles, DEFAULT_ROLE_PRESETS),
    [roleQuery.data?.preset_profiles],
  )

  const selectedStyle = draftStyle ?? currentStyle
  const selectedRole = draftRole ?? currentRole
  const styleDirty = draftStyle !== null && draftStyle !== currentStyle
  const roleDirty = draftRole !== null && draftRole !== currentRole

  const saveStyleMutation = useMutation({
    mutationFn: (value: string) => api.setStyleProfile(value),
    onSuccess: (res) => {
      const updated = (res?.style_profile ?? res?.style ?? selectedStyle).trim().toLowerCase()
      toast.success(`回复风格已切换为「${STYLE_META[updated]?.label ?? updated}」`)
      setDraftStyle(null)
      queryClient.invalidateQueries({ queryKey: ['style-profile'] })
    },
    onError: (err: Error, value: string) => {
      toastMutationError(`风格配置保存失败：${err.message}。请确认所选方案属于有效预设后重试`, {
        retry: () => saveStyleMutation.mutate(value),
      })
    },
  })

  const saveRoleMutation = useMutation({
    mutationFn: (value: string) => api.setRoleProfile(value),
    onSuccess: (res) => {
      const updated = (res?.role_profile ?? res?.role ?? selectedRole).trim().toLowerCase()
      toast.success(`角色档案已切换为「${ROLE_META[updated]?.label ?? updated}」`)
      setDraftRole(null)
      queryClient.invalidateQueries({ queryKey: ['role-profile'] })
    },
    onError: (err: Error, value: string) => {
      toastMutationError(`角色配置保存失败：${err.message}。请确认所选方案属于有效预设后重试`, {
        retry: () => saveRoleMutation.mutate(value),
      })
    },
  })

  const refreshing = styleQuery.isFetching || roleQuery.isFetching

  function handleRefresh() {
    setDraftStyle(null)
    setDraftRole(null)
    void styleQuery.refetch()
    void roleQuery.refetch()
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">风格与角色配置</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            管理运行时默认回复风格（Style Profile）与角色档案（Role Profile），与角色卡规则协同生效
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" asChild>
            <Link to="/role-cards">
              <Shield className="mr-1.5 h-4 w-4" aria-hidden="true" focusable="false" />
              角色卡管理
            </Link>
          </Button>
          <Button variant="outline" onClick={handleRefresh} disabled={refreshing} aria-busy={refreshing}>
            <RefreshCw
              className={`mr-2 h-4 w-4 ${refreshing ? 'animate-spin' : ''}`}
              aria-hidden="true"
              focusable="false"
            />
            刷新配置
          </Button>
        </div>
      </div>

      {/* Active Snapshot KPI Strip */}
      {styleQuery.isLoading && roleQuery.isLoading ? (
        <CardGridSkeleton count={2} className="sm:grid-cols-2 lg:grid-cols-2" />
      ) : (
        <div className="grid gap-4 sm:grid-cols-2">
          <StatCard
            label="当前生效回复风格"
            value={STYLE_META[currentStyle]?.label ?? currentStyle}
            hint={`标识：${currentStyle}`}
            color="text-primary"
          />
          <StatCard
            label="当前生效角色档案"
            value={ROLE_META[currentRole]?.label ?? currentRole}
            hint={`标识：${currentRole}`}
            color="text-primary"
          />
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-2">
        {/* Style Profile Card */}
        <Card>
          <CardHeader>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <CardTitle className="flex items-center gap-2">
                <Sparkles className="size-4 text-primary" aria-hidden="true" focusable="false" />
                <h2>回复风格配置（Style Profile）</h2>
              </CardTitle>
              <div className="flex items-center gap-1.5">
                <Badge variant="outline" className="font-mono text-xs">{currentStyle}</Badge>
                {styleDirty && (
                  <Badge variant="secondary" className="bg-badge-warning-bg text-badge-warning-fg">
                    未保存更改
                  </Badge>
                )}
              </div>
            </div>
            <CardDescription>
              控制默认语气与表达倾向，仅支持服务端校验通过的预设方案
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {styleQuery.isError && (
              <QueryErrorBanner
                title="风格配置加载失败"
                error={styleQuery.error}
                onRetry={() => void styleQuery.refetch()}
                retrying={styleQuery.isFetching}
              />
            )}

            {styleQuery.isLoading ? (
              <div className="space-y-2.5" role="status" aria-busy="true">
                <span className="sr-only">加载风格配置中</span>
                {Array.from({ length: 4 }, (_, i) => (
                  <Skeleton key={i} className="h-16 w-full rounded-lg" />
                ))}
              </div>
            ) : (
              <>
                <div role="radiogroup" aria-label="选择回复风格预设" className="space-y-2.5">
                  {stylePresets.map((preset) => {
                    const checked = selectedStyle === preset
                    const isActiveServer = currentStyle === preset
                    const meta = STYLE_META[preset] ?? {
                      label: preset,
                      description: `预设风格方案 (${preset})`,
                    }
                    return (
                      <button
                        key={preset}
                        type="button"
                        role="radio"
                        aria-checked={checked}
                        disabled={saveStyleMutation.isPending}
                        onClick={() => setDraftStyle(preset)}
                        className={cn(
                          'flex w-full items-start justify-between gap-3 rounded-lg border p-3.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring',
                          checked
                            ? 'border-primary bg-accent/60'
                            : 'border-border bg-card hover:border-input hover:bg-accent/30',
                        )}
                      >
                        <div className="space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-sm font-semibold text-foreground">{meta.label}</span>
                            <span className="font-mono text-xs text-muted-foreground">{preset}</span>
                            {isActiveServer && (
                              <Badge variant="secondary" className="bg-badge-success-bg text-badge-success-fg text-[11px]">
                                当前生效
                              </Badge>
                            )}
                          </div>
                          <p className="text-xs leading-relaxed text-muted-foreground">{meta.description}</p>
                        </div>
                        <span
                          className={cn(
                            'mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full border',
                            checked
                              ? 'border-primary bg-primary text-primary-foreground'
                              : 'border-input bg-background',
                          )}
                          aria-hidden="true"
                        >
                          {checked && <Check className="size-3" aria-hidden="true" focusable="false" />}
                        </span>
                      </button>
                    )
                  })}
                </div>

                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <Button
                    type="button"
                    onClick={() => saveStyleMutation.mutate(selectedStyle)}
                    disabled={!styleDirty || saveStyleMutation.isPending || !selectedStyle}
                    aria-busy={saveStyleMutation.isPending}
                  >
                    {saveStyleMutation.isPending && (
                      <Loader2 className="mr-1.5 h-4 w-4 animate-spin" aria-hidden="true" focusable="false" />
                    )}
                    {saveStyleMutation.isPending ? '保存中...' : '保存风格配置'}
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => setDraftStyle(null)}
                    disabled={!styleDirty || saveStyleMutation.isPending}
                  >
                    <RotateCcw className="mr-1.5 h-4 w-4" aria-hidden="true" focusable="false" />
                    恢复当前值
                  </Button>
                </div>
              </>
            )}
          </CardContent>
        </Card>

        {/* Role Profile Card */}
        <Card>
          <CardHeader>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <CardTitle className="flex items-center gap-2">
                <UserCog className="size-4 text-primary" aria-hidden="true" focusable="false" />
                <h2>角色档案配置（Role Profile）</h2>
              </CardTitle>
              <div className="flex items-center gap-1.5">
                <Badge variant="outline" className="font-mono text-xs">{currentRole}</Badge>
                {roleDirty && (
                  <Badge variant="secondary" className="bg-badge-warning-bg text-badge-warning-fg">
                    未保存更改
                  </Badge>
                )}
              </div>
            </div>
            <CardDescription>
              定义默认角色调度档位，影响人格提示词与情绪响应基线
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {roleQuery.isError && (
              <QueryErrorBanner
                title="角色配置加载失败"
                error={roleQuery.error}
                onRetry={() => void roleQuery.refetch()}
                retrying={roleQuery.isFetching}
              />
            )}

            {roleQuery.isLoading ? (
              <div className="space-y-2.5" role="status" aria-busy="true">
                <span className="sr-only">加载角色配置中</span>
                {Array.from({ length: 4 }, (_, i) => (
                  <Skeleton key={i} className="h-16 w-full rounded-lg" />
                ))}
              </div>
            ) : (
              <>
                <div role="radiogroup" aria-label="选择角色档案预设" className="space-y-2.5">
                  {rolePresets.map((preset) => {
                    const checked = selectedRole === preset
                    const isActiveServer = currentRole === preset
                    const meta = ROLE_META[preset] ?? {
                      label: preset,
                      description: `预设角色档案 (${preset})`,
                    }
                    return (
                      <button
                        key={preset}
                        type="button"
                        role="radio"
                        aria-checked={checked}
                        disabled={saveRoleMutation.isPending}
                        onClick={() => setDraftRole(preset)}
                        className={cn(
                          'flex w-full items-start justify-between gap-3 rounded-lg border p-3.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring',
                          checked
                            ? 'border-primary bg-accent/60'
                            : 'border-border bg-card hover:border-input hover:bg-accent/30',
                        )}
                      >
                        <div className="space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-sm font-semibold text-foreground">{meta.label}</span>
                            <span className="font-mono text-xs text-muted-foreground">{preset}</span>
                            {isActiveServer && (
                              <Badge variant="secondary" className="bg-badge-success-bg text-badge-success-fg text-[11px]">
                                当前生效
                              </Badge>
                            )}
                          </div>
                          <p className="text-xs leading-relaxed text-muted-foreground">{meta.description}</p>
                        </div>
                        <span
                          className={cn(
                            'mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full border',
                            checked
                              ? 'border-primary bg-primary text-primary-foreground'
                              : 'border-input bg-background',
                          )}
                          aria-hidden="true"
                        >
                          {checked && <Check className="size-3" aria-hidden="true" focusable="false" />}
                        </span>
                      </button>
                    )
                  })}
                </div>

                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <Button
                    type="button"
                    onClick={() => saveRoleMutation.mutate(selectedRole)}
                    disabled={!roleDirty || saveRoleMutation.isPending || !selectedRole}
                    aria-busy={saveRoleMutation.isPending}
                  >
                    {saveRoleMutation.isPending && (
                      <Loader2 className="mr-1.5 h-4 w-4 animate-spin" aria-hidden="true" focusable="false" />
                    )}
                    {saveRoleMutation.isPending ? '保存中...' : '保存角色配置'}
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => setDraftRole(null)}
                    disabled={!roleDirty || saveRoleMutation.isPending}
                  >
                    <RotateCcw className="mr-1.5 h-4 w-4" aria-hidden="true" focusable="false" />
                    恢复当前值
                  </Button>
                </div>
              </>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  )
}
