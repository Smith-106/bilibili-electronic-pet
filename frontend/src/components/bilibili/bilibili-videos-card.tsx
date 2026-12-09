import type { RefObject } from 'react'
import type { BilibiliVideo } from '@/lib/admin-api'
import { BoolBadge } from '@/components/status-badge'
import { CopyableId } from '@/components/copyable-id'
import { EmptyState } from '@/components/empty-state'
import { QueryErrorBanner } from '@/components/query-error-banner'
import { Timestamp } from '@/components/timestamp'
import { TableSkeleton } from '@/components/table-skeleton'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select'
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from '@/components/ui/table'
import { Plus, Trash2, RotateCw, Loader2, Film } from 'lucide-react'

interface BilibiliVideosCardProps {
  bvid: string
  onBvidChange: (value: string) => void
  bvidInputRef: RefObject<HTMLInputElement | null>
  onAddVideo: () => void
  addPending: boolean
  pollFilter: string
  hasActiveFilter: boolean
  onPollFilterChange: (value: string) => void
  onResetFilter: () => void
  videoOffset: number
  pageSize: number
  videosTotal: number
  onPageChange: (nextOffset: number) => void
  videos: BilibiliVideo[]
  videosLoading: boolean
  videosError: boolean
  videosErrorObj?: unknown
  videosFetching: boolean
  onRetryVideos: () => void
  togglePendingId: string | null
  syncPendingId: string | null
  deletePendingId: string | null
  onTogglePoll: (videoId: string) => void
  onSyncVideo: (videoId: string) => void
  onRequestDelete: (videoId: string) => void
}

export function BilibiliVideosCard({
  bvid,
  onBvidChange,
  bvidInputRef,
  onAddVideo,
  addPending,
  pollFilter,
  hasActiveFilter,
  onPollFilterChange,
  onResetFilter,
  videoOffset,
  pageSize,
  videosTotal,
  onPageChange,
  videos,
  videosLoading,
  videosError,
  videosErrorObj,
  videosFetching,
  onRetryVideos,
  togglePendingId,
  syncPendingId,
  deletePendingId,
  onTogglePoll,
  onSyncVideo,
  onRequestDelete,
}: BilibiliVideosCardProps) {
  return (
    <div className="space-y-4 rounded-xl border bg-card shadow-(--shadow-card)">
      <div className="flex flex-wrap items-end justify-between gap-3 border-b px-6 py-4">
        <h2 className="text-base font-semibold">视频监控</h2>
        <div className="flex flex-wrap items-end gap-2">
          <div className="space-y-1">
            <Label htmlFor="bvid-input" className="text-xs text-muted-foreground">BVID 或 B 站视频链接</Label>
            <Input
              id="bvid-input"
              ref={bvidInputRef}
              placeholder="输入 BVID 或粘贴链接"
              value={bvid}
              onChange={(e) => onBvidChange(e.target.value)}
              className="w-52"
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !addPending) onAddVideo()
              }}
            />
          </div>
          <Button size="sm" onClick={onAddVideo} disabled={addPending} aria-busy={addPending}>
            {addPending
              ? <Loader2 className="mr-1 h-3 w-3 animate-spin" aria-hidden="true" />
              : <Plus className="mr-1 h-3 w-3" aria-hidden="true" />}
            {addPending ? '添加中...' : '添加'}
          </Button>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-3 px-6">
        <div className="flex items-center gap-2">
          <Label id="poll-filter-label" htmlFor="poll-filter" className="text-sm">轮询状态</Label>
          <Select value={pollFilter || '__all__'} onValueChange={onPollFilterChange}>
            <SelectTrigger id="poll-filter" aria-labelledby="poll-filter-label" className="w-32">
              <SelectValue placeholder="全部" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="__all__">全部状态</SelectItem>
              <SelectItem value="true">仅轮询中</SelectItem>
              <SelectItem value="false">仅已停用</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <Button size="sm" variant="outline" disabled={videoOffset <= 0} onClick={() => onPageChange(Math.max(0, videoOffset - pageSize))}>上一页</Button>
        <Button size="sm" variant="outline" disabled={videoOffset + videos.length >= videosTotal} onClick={() => onPageChange(videoOffset + pageSize)}>下一页</Button>
        <span className="text-sm text-muted-foreground tabular-nums">
          第 {videosTotal === 0 ? 0 : videoOffset + 1}–{Math.min(videoOffset + pageSize, videosTotal)} 条，共 {videosTotal} 条
        </span>
      </div>

      <div className="px-6 pb-6">
        {videosError && (
          <div className="mb-4">
            <QueryErrorBanner
              title="监控视频列表加载失败"
              error={videosErrorObj}
              onRetry={onRetryVideos}
              retrying={videosFetching}
            />
          </div>
        )}

        {videosLoading ? (
          <TableSkeleton rows={5} columns={6} />
        ) : videos.length === 0 ? (
          hasActiveFilter ? (
            <EmptyState
              icon={Film}
              title="当前筛选条件下暂无视频"
              description="没有匹配所选轮询状态的视频，可以重置筛选查看全部监控视频。"
              action={
                <Button variant="outline" size="sm" onClick={onResetFilter}>
                  重置筛选条件
                </Button>
              }
            />
          ) : (
            <EmptyState
              icon={Film}
              title="暂无监控视频"
              description="输入 BVID 或直接粘贴 B 站视频链接，系统将自动提取 BVID 并轮询其评论。"
              action={
                <Button variant="outline" size="sm" onClick={() => bvidInputRef.current?.focus()}>
                  添加第一个视频
                </Button>
              }
            />
          )
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="whitespace-nowrap">BVID</TableHead>
                <TableHead>标题</TableHead>
                <TableHead className="whitespace-nowrap">轮询</TableHead>
                <TableHead className="whitespace-nowrap">评论数</TableHead>
                <TableHead className="whitespace-nowrap">最后轮询</TableHead>
                <TableHead className="whitespace-nowrap">操作</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {videos.map((v: BilibiliVideo) => {
                const vid = String(v.id || v.video_id || '')
                const togglePending = togglePendingId === vid
                const syncPending = syncPendingId === vid
                const deletePending = deletePendingId === vid
                const commentCount = Number.isFinite(Number(v.comment_count)) ? Number(v.comment_count) : 0
                return (
                  <TableRow key={vid}>
                    <TableCell className="whitespace-nowrap">
                      {v.bvid ? <CopyableId value={v.bvid} label={`BVID ${v.bvid}`} /> : '-'}
                    </TableCell>
                    <TableCell className="max-w-[220px] truncate" title={v.title || undefined}>
                      {v.title || '-'}
                    </TableCell>
                    <TableCell className="whitespace-nowrap">
                      <BoolBadge value={!!v.poll_enabled} trueLabel="轮询中" falseLabel="已停用" />
                    </TableCell>
                    <TableCell className="whitespace-nowrap tabular-nums">{commentCount}</TableCell>
                    <TableCell className="whitespace-nowrap"><Timestamp value={v.last_polled_at} /></TableCell>
                    <TableCell className="whitespace-nowrap">
                      <div className="flex gap-1.5">
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => onTogglePoll(vid)}
                          disabled={togglePending}
                          aria-label={`${v.poll_enabled ? '禁用' : '启用'}视频 ${v.bvid || vid} 轮询`}
                          aria-busy={togglePending}
                        >
                          {togglePending && <Loader2 className="animate-spin" aria-hidden="true" />}
                          {togglePending ? '处理中...' : v.poll_enabled ? '禁用轮询' : '启用轮询'}
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => onSyncVideo(vid)}
                          disabled={syncPending}
                          aria-label={`同步视频 ${v.bvid || vid}`}
                          aria-busy={syncPending}
                        >
                          {syncPending
                            ? <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                            : <RotateCw className="h-3 w-3" aria-hidden="true" />}
                        </Button>
                        <Button
                          size="sm"
                          variant="destructive"
                          onClick={() => onRequestDelete(vid)}
                          disabled={deletePending}
                          aria-label={`删除视频 ${v.bvid || vid}`}
                          aria-busy={deletePending}
                        >
                          {deletePending
                            ? <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                            : <Trash2 className="h-3 w-3" aria-hidden="true" />}
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
        )}
      </div>
    </div>
  )
}
