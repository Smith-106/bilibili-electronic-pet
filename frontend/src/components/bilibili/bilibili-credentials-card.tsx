import type { ClipboardEvent, RefObject } from 'react'
import type { BilibiliCredential } from '@/lib/admin-api'
import { BoolBadge } from '@/components/status-badge'
import { EmptyState } from '@/components/empty-state'
import { QueryErrorBanner } from '@/components/query-error-banner'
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
import { Trash2, Loader2, Eye, EyeOff, KeyRound, CalendarPlus } from 'lucide-react'

export function resolveCredentialExpiry(expiresAt?: string | null): { label: string; color: string } {
  if (!expiresAt) return { label: '未设置', color: 'text-muted-foreground' }
  const d = new Date(expiresAt)
  if (!Number.isFinite(d.getTime())) return { label: '无效', color: 'text-destructive' }
  const diff = d.getTime() - Date.now()
  if (diff < 0) return { label: '已过期', color: 'text-destructive' }
  if (diff < 7 * 86400000) return { label: '即将过期', color: 'text-warning' }
  return { label: '有效期内', color: 'text-success' }
}

function fingerprint(cred: BilibiliCredential): string {
  const id = cred.credential_id || cred.id || '-'
  return String(id).substring(0, 12)
}

interface BilibiliCredentialsCardProps {
  credName: string
  onCredNameChange: (value: string) => void
  sessdata: string
  onSessdataChange: (value: string) => void
  biliJct: string
  onBiliJctChange: (value: string) => void
  buvid3: string
  onBuvid3Change: (value: string) => void
  buvid4: string
  onBuvid4Change: (value: string) => void
  credExpires: string
  onCredExpiresChange: (value: string) => void
  onApply30DayExpiry: () => void
  onPasteCookieString: (raw: string) => boolean
  showCredValues: boolean
  onToggleShowCredValues: () => void
  credNameInputRef: RefObject<HTMLInputElement | null>
  onAddCred: () => void
  addPending: boolean
  credActiveFilter: string
  onCredActiveFilterChange: (value: string) => void
  credExpiryFilter: string
  onCredExpiryFilterChange: (value: string) => void
  hasActiveFilter: boolean
  onResetFilters: () => void
  credsLoading: boolean
  credsError: boolean
  credsErrorObj?: unknown
  credsFetching: boolean
  onRetryCreds: () => void
  filteredCreds: BilibiliCredential[]
  activatePendingId: string | null
  deletePendingId: string | null
  onActivateCred: (id: string) => void
  onRequestDelete: (id: string) => void
}

export function BilibiliCredentialsCard({
  credName,
  onCredNameChange,
  sessdata,
  onSessdataChange,
  biliJct,
  onBiliJctChange,
  buvid3,
  onBuvid3Change,
  buvid4,
  onBuvid4Change,
  credExpires,
  onCredExpiresChange,
  onApply30DayExpiry,
  onPasteCookieString,
  showCredValues,
  onToggleShowCredValues,
  credNameInputRef,
  onAddCred,
  addPending,
  credActiveFilter,
  onCredActiveFilterChange,
  credExpiryFilter,
  onCredExpiryFilterChange,
  hasActiveFilter,
  onResetFilters,
  credsLoading,
  credsError,
  credsErrorObj,
  credsFetching,
  onRetryCreds,
  filteredCreds,
  activatePendingId,
  deletePendingId,
  onActivateCred,
  onRequestDelete,
}: BilibiliCredentialsCardProps) {
  const credInputType = showCredValues ? 'text' : 'password'

  function handleSessdataPaste(event: ClipboardEvent<HTMLInputElement>) {
    const pasted = event.clipboardData.getData('text')
    if (pasted && pasted.includes(';') && onPasteCookieString(pasted)) {
      event.preventDefault()
    }
  }

  return (
    <div className="space-y-4 rounded-xl border bg-card shadow-(--shadow-card)">
      <div className="flex items-center justify-between border-b px-6 py-4">
        <h2 className="text-base font-semibold">凭证管理</h2>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          onClick={onToggleShowCredValues}
          aria-label={showCredValues ? '隐藏凭证值' : '显示凭证值'}
          aria-pressed={showCredValues}
        >
          {showCredValues ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
        </Button>
      </div>

      <div className="space-y-4 px-6">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div className="space-y-1">
            <Label htmlFor="cred-name">名称</Label>
            <Input id="cred-name" ref={credNameInputRef} value={credName} onChange={(e) => onCredNameChange(e.target.value)} />
          </div>
          <div className="space-y-1">
            <Label htmlFor="cred-sessdata">SESSDATA</Label>
            <Input
              id="cred-sessdata"
              type={credInputType}
              autoComplete="off"
              value={sessdata}
              onPaste={handleSessdataPaste}
              onChange={(e) => onSessdataChange(e.target.value)}
            />
            <p className="text-xs text-muted-foreground">提示：在此框直接粘贴完整 Cookie 字符串可自动拆分四项字段。</p>
          </div>
        </div>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <div className="space-y-1">
            <Label htmlFor="cred-bili-jct">bili_jct</Label>
            <Input id="cred-bili-jct" type={credInputType} autoComplete="off" value={biliJct} onChange={(e) => onBiliJctChange(e.target.value)} />
          </div>
          <div className="space-y-1">
            <Label htmlFor="cred-buvid3">buvid3</Label>
            <Input id="cred-buvid3" type={credInputType} autoComplete="off" value={buvid3} onChange={(e) => onBuvid3Change(e.target.value)} />
          </div>
          <div className="space-y-1">
            <Label htmlFor="cred-buvid4">buvid4</Label>
            <Input id="cred-buvid4" type={credInputType} autoComplete="off" value={buvid4} onChange={(e) => onBuvid4Change(e.target.value)} />
          </div>
        </div>
        <div className="flex flex-wrap items-end gap-3">
          <div className="space-y-1">
            <Label htmlFor="cred-expires">过期时间</Label>
            <Input id="cred-expires" type="datetime-local" value={credExpires} onChange={(e) => onCredExpiresChange(e.target.value)} />
          </div>
          <Button type="button" variant="outline" size="sm" onClick={onApply30DayExpiry}>
            <CalendarPlus className="mr-1.5 size-3.5" aria-hidden="true" />
            +30 天
          </Button>
          <Button variant="secondary" onClick={onAddCred} disabled={addPending} aria-busy={addPending}>
            {addPending && <Loader2 className="animate-spin" aria-hidden="true" />}
            {addPending ? '添加中...' : '添加凭证'}
          </Button>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-4 px-6">
        <div className="flex items-center gap-2">
          <Label id="cred-active-filter-label" htmlFor="cred-active-filter" className="text-sm">激活状态</Label>
          <Select value={credActiveFilter || '__all__'} onValueChange={onCredActiveFilterChange}>
            <SelectTrigger id="cred-active-filter" aria-labelledby="cred-active-filter-label" className="w-28">
              <SelectValue placeholder="全部" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="__all__">全部</SelectItem>
              <SelectItem value="active">仅激活</SelectItem>
              <SelectItem value="inactive">仅未激活</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div className="flex items-center gap-2">
          <Label id="cred-expiry-filter-label" htmlFor="cred-expiry-filter" className="text-sm">过期状态</Label>
          <Select value={credExpiryFilter || '__all__'} onValueChange={onCredExpiryFilterChange}>
            <SelectTrigger id="cred-expiry-filter" aria-labelledby="cred-expiry-filter-label" className="w-28">
              <SelectValue placeholder="全部" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="__all__">全部</SelectItem>
              <SelectItem value="expired">已过期</SelectItem>
              <SelectItem value="expiring">即将过期</SelectItem>
              <SelectItem value="valid">有效期内</SelectItem>
              <SelectItem value="unset">未设置</SelectItem>
            </SelectContent>
          </Select>
        </div>
      </div>

      <div className="px-6 pb-6">
        {credsError && (
          <div className="mb-4">
            <QueryErrorBanner
              title="凭证列表加载失败"
              error={credsErrorObj}
              onRetry={onRetryCreds}
              retrying={credsFetching}
            />
          </div>
        )}

        {credsLoading ? (
          <TableSkeleton rows={3} columns={5} />
        ) : filteredCreds.length === 0 ? (
          hasActiveFilter ? (
            <EmptyState
              icon={KeyRound}
              title="当前筛选条件下暂无凭证"
              description="没有匹配所选激活或过期状态的凭证，可重置筛选查看全部凭证。"
              action={
                <Button variant="outline" size="sm" onClick={onResetFilters}>
                  重置筛选条件
                </Button>
              }
            />
          ) : (
            <EmptyState
              icon={KeyRound}
              title="暂无凭证"
              description="添加一组 B 站凭证（SESSDATA 等）后即可启用评论发布能力。"
              action={
                <Button variant="outline" size="sm" onClick={() => credNameInputRef.current?.focus()}>
                  添加第一组凭证
                </Button>
              }
            />
          )
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>名称</TableHead>
                <TableHead className="whitespace-nowrap">凭证摘要</TableHead>
                <TableHead className="whitespace-nowrap">激活</TableHead>
                <TableHead className="whitespace-nowrap">过期状态</TableHead>
                <TableHead className="whitespace-nowrap">操作</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filteredCreds.map((c: BilibiliCredential) => {
                const cid = String(c.id || c.credential_id || '')
                const exp = resolveCredentialExpiry(c.expires_at)
                const activatePending = activatePendingId === cid
                const credDeletePending = deletePendingId === cid
                return (
                  <TableRow key={cid}>
                    <TableCell className="max-w-[180px] truncate" title={c.name || undefined}>{c.name || '-'}</TableCell>
                    <TableCell className="whitespace-nowrap font-mono text-xs">{fingerprint(c)}</TableCell>
                    <TableCell className="whitespace-nowrap">
                      <BoolBadge value={!!(c.is_active || c.active)} trueLabel="已激活" falseLabel="未激活" />
                    </TableCell>
                    <TableCell className={`whitespace-nowrap ${exp.color}`}>{exp.label}</TableCell>
                    <TableCell className="whitespace-nowrap">
                      <div className="flex gap-1.5">
                        {!(c.is_active || c.active) && (
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => onActivateCred(cid)}
                            disabled={activatePending}
                            aria-label={`激活凭证 ${c.name || cid}`}
                            aria-busy={activatePending}
                          >
                            {activatePending && <Loader2 className="animate-spin" aria-hidden="true" />}
                            {activatePending ? '激活中...' : '激活'}
                          </Button>
                        )}
                        <Button
                          size="sm"
                          variant="destructive"
                          onClick={() => onRequestDelete(cid)}
                          disabled={credDeletePending}
                          aria-label={`删除凭证 ${c.name || cid}`}
                          aria-busy={credDeletePending}
                        >
                          {credDeletePending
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
