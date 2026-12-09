import type { RefObject } from 'react'
import type { BilibiliVideo } from '@/lib/admin-api'
import { BoolBadge } from '@/components/status-badge'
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
import { Plus, Trash2, RotateCw, Loader2 } from 'lucide-react'

interface BilibiliVideosCardProps {
  bvid: string
  onBvidChange: (value: string) => void
  bvidInputRef: RefObject<HTMLInputElement | null>
  onAddVideo: () => void
  addPending: boolean
  pollFilter: string
  onPollFilterChange: (value: string) => void
  videoOffset: number
  pageSize: number
  videosTotal: number
  onPageChange: (nextOffset: number) => void
  videos: BilibiliVideo[]
  videosLoading: boolean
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
  onPollFilterChange,
  videoOffset,
  pageSize,
  videosTotal,
  onPageChange,
  videos,
  videosLoading,
  togglePendingId,
  syncPendingId,
  deletePendingId,
  onTogglePoll,
  onSyncVideo,
  onRequestDelete,
}: BilibiliVideosCardProps) {
  return (
    <div className="rounded-xl border space-y-4">
      <div className="border-b px-6 py-4 flex flex-wrap items-end justify-between gap-3">
        <h3 className="font-semibold">视频监控</h3>
        <div className="flex items-end gap-2">
          <div className="space-y-1">
            <Label htmlFor="bvid-input" className="text-xs text-muted-foreground">BVID</Label>
            <Input
              id="bvid-input"
              ref={bvidInputRef}
              placeholder="输入 BVID"
              value={bvid}
              onChange={(e) => onBvidChange(e.target.value)}
              className="w-40"
              onKeyDown={(e) => e.key === 'Enter' && onAddVideo()}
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

      <div className="px-6 flex flex-wrap items-center gap-4">
        <div className="flex items-center gap-2">
          <Label htmlFor="poll-filter" className="text-sm">轮询状态</Label>
          <Select value={pollFilter} onValueChange={onPollFilterChange}>
            <SelectTrigger id="poll-filter" className="w-32"><SelectValue placeholder="全部" /></SelectTrigger>
            <SelectContent>
              <SelectItem value="__all__">全部状态</SelectItem>
              <SelectItem value="true">仅轮询中</SelectItem>
              <SelectItem value="false">仅已停用</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <Button size="sm" variant="outline" disabled={videoOffset <= 0} onClick={() => onPageChange(Math.max(0, videoOffset - pageSize))}>上一页</Button>
        <Button size="sm" variant="outline" disabled={videoOffset + videos.length >= videosTotal} onClick={() => onPageChange(videoOffset + pageSize)}>下一页</Button>
        <span className="text-sm text-muted-foreground">
          第 {videosTotal === 0 ? 0 : videoOffset + 1}–{Math.min(videoOffset + pageSize, videosTotal)} 条，共 {videosTotal} 条
        </span>
      </div>

      <div className="p-6">
        {videosLoading ? (
          <TableSkeleton rows={5} columns={6} />
        ) : videos.length === 0 ? (
          <div className="flex flex-col items-center gap-3 py-4 text-muted-foreground">
            <p>暂无视频。输入 BVID 添加第一个监控视频，系统将自动轮询其评论。</p>
            <Button variant="outline" size="sm" onClick={() => bvidInputRef.current?.focus()}>
              添加第一个视频
            </Button>
          </div>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>BVID</TableHead>
                <TableHead>标题</TableHead>
                <TableHead>轮询</TableHead>
                <TableHead>评论数</TableHead>
                <TableHead>最后轮询</TableHead>
                <TableHead>操作</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {videos.map((v: BilibiliVideo) => {
                const vid = String(v.id || v.video_id || '')
                const togglePending = togglePendingId === vid
                const syncPending = syncPendingId === vid
                const deletePending = deletePendingId === vid
                return (
                  <TableRow key={vid}>
                    <TableCell className="font-mono text-sm md:text-xs" title={v.bvid}>{v.bvid || '-'}</TableCell>
                    <TableCell className="max-w-[200px] truncate">{v.title || '-'}</TableCell>
                    <TableCell>
                      <BoolBadge value={!!v.poll_enabled} trueLabel="轮询中" falseLabel="已停用" />
                    </TableCell>
                    <TableCell>{v.comment_count ?? 0}</TableCell>
                    <TableCell><Timestamp value={v.last_polled_at} /></TableCell>
                    <TableCell>
                      <div className="flex gap-1">
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => onTogglePoll(vid)}
                          disabled={togglePending}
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
