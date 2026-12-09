import { useState } from 'react'
import { createAdminApi, type PlatformConnection } from '@/lib/admin-api'
import { Button } from '@/components/ui/button'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { BoolBadge } from '@/components/status-badge'
import { EmptyState } from '@/components/empty-state'
import { QueryErrorBanner } from '@/components/query-error-banner'
import { TableSkeleton } from '@/components/table-skeleton'
import { toast } from 'sonner'
import { toastMutationError } from '@/lib/feedback'
import { Loader2, Plug, RefreshCw } from 'lucide-react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'

const api = createAdminApi()

export function ConnectionsPage() {
  const queryClient = useQueryClient()
  const [disableTarget, setDisableTarget] = useState<PlatformConnection | null>(null)

  const { data: platforms, isLoading, isError, error, isFetching, refetch } = useQuery({
    queryKey: ['platforms'],
    queryFn: () => api.getPlatformConnections(),
  })

  const toggleMutation = useMutation({
    mutationFn: ({ platform, enabled }: { platform: string; enabled: boolean }) =>
      api.setPlatformConnectionControl(platform, enabled),
    onSuccess: () => {
      toast.success('平台连接状态已更新')
      queryClient.invalidateQueries({ queryKey: ['platforms'] })
    },
    onError: (err, vars) =>
      toastMutationError(`操作失败：${err.message}`, {
        retry: () => toggleMutation.mutate(vars),
      }),
  })

  const platformList = Array.isArray(platforms?.items) ? platforms.items : []

  if (isLoading) {
    return (
      <div className="space-y-6">
        <h1 className="text-2xl font-bold tracking-tight">平台连接</h1>
        <TableSkeleton rows={3} columns={3} />
      </div>
    )
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold tracking-tight">平台连接</h1>
        <Button variant="outline" onClick={() => void refetch()} disabled={isFetching} aria-busy={isFetching}>
          <RefreshCw className={`mr-2 h-4 w-4 ${isFetching ? 'animate-spin' : ''}`} aria-hidden="true" />
          刷新状态
        </Button>
      </div>

      {isError && (
        <QueryErrorBanner
          title="平台连接状态加载失败"
          error={error}
          onRetry={() => void refetch()}
          retrying={isFetching}
        />
      )}

      <Card>
        <CardHeader>
          <CardTitle><h2>平台状态</h2></CardTitle>
          <CardDescription>直接在对应平台行上开启或关闭连接</CardDescription>
        </CardHeader>
        <CardContent>
          {platformList.length === 0 ? (
            <EmptyState
              icon={Plug}
              title="暂无已配置平台连接"
              description="当前后端尚未注册可管理的平台连接，配置对应 Sidecar 或适配器后会显示在此处。"
            />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>平台</TableHead>
                  <TableHead className="whitespace-nowrap">状态</TableHead>
                  <TableHead className="whitespace-nowrap text-right">操作</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {platformList.map((p) => {
                  const rowPending = toggleMutation.isPending && toggleMutation.variables?.platform === p.platform
                  return (
                    <TableRow key={p.platform}>
                      <TableCell className="font-medium">{p.platform}</TableCell>
                      <TableCell className="whitespace-nowrap">
                        <BoolBadge value={p.enabled} trueLabel="开启" falseLabel="关闭" />
                      </TableCell>
                      <TableCell className="whitespace-nowrap text-right">
                        <Button
                          size="sm"
                          variant={p.enabled ? 'outline' : 'default'}
                          disabled={toggleMutation.isPending}
                          aria-label={`${p.enabled ? '关闭' : '开启'}平台 ${p.platform} 连接`}
                          aria-busy={rowPending}
                          onClick={() => {
                            if (p.enabled) {
                              setDisableTarget(p)
                            } else {
                              toggleMutation.mutate({ platform: p.platform, enabled: true })
                            }
                          }}
                        >
                          {rowPending && <Loader2 className="animate-spin" aria-hidden="true" />}
                          {rowPending ? '处理中...' : p.enabled ? '关闭' : '开启'}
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

      <AlertDialog open={!!disableTarget} onOpenChange={(open) => { if (!open) setDisableTarget(null) }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>关闭平台连接？</AlertDialogTitle>
            <AlertDialogDescription>
              关闭后「{disableTarget?.platform}」相关的采集与发布将暂停，可随时重新开启。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={() => {
                if (disableTarget) toggleMutation.mutate({ platform: disableTarget.platform, enabled: false })
                setDisableTarget(null)
              }}
            >
              确认关闭
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
