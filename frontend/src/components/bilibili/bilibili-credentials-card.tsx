import type { RefObject } from 'react'
import type { BilibiliCredential } from '@/lib/admin-api'
import { BoolBadge } from '@/components/status-badge'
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
import { Trash2, Loader2, Eye, EyeOff } from 'lucide-react'

export function resolveCredentialExpiry(expiresAt?: string | null): { label: string; color: string } {
  if (!expiresAt) return { label: '未设置', color: 'text-muted-foreground' }
  const d = new Date(expiresAt)
  if (isNaN(d.getTime())) return { label: '无效', color: 'text-destructive' }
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
  showCredValues: boolean
  onToggleShowCredValues: () => void
  credNameInputRef: RefObject<HTMLInputElement | null>
  onAddCred: () => void
  addPending: boolean
  credActiveFilter: string
  onCredActiveFilterChange: (value: string) => void
  credExpiryFilter: string
  onCredExpiryFilterChange: (value: string) => void
  credsLoading: boolean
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
  showCredValues,
  onToggleShowCredValues,
  credNameInputRef,
  onAddCred,
  addPending,
  credActiveFilter,
  onCredActiveFilterChange,
  credExpiryFilter,
  onCredExpiryFilterChange,
  credsLoading,
  filteredCreds,
  activatePendingId,
  deletePendingId,
  onActivateCred,
  onRequestDelete,
}: BilibiliCredentialsCardProps) {
  const credInputType = showCredValues ? 'text' : 'password'

  return (
    <div className="rounded-xl border space-y-4">
      <div className="border-b px-6 py-4 flex items-center justify-between">
        <span className="font-semibold">凭证管理</span>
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

      <div className="p-6 space-y-4">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div className="space-y-1"><Label htmlFor="cred-name">名称</Label><Input id="cred-name" ref={credNameInputRef} value={credName} onChange={(e) => onCredNameChange(e.target.value)} /></div>
          <div className="space-y-1"><Label htmlFor="cred-sessdata">SESSDATA</Label><Input id="cred-sessdata" type={credInputType} autoComplete="off" value={sessdata} onChange={(e) => onSessdataChange(e.target.value)} /></div>
        </div>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <div className="space-y-1"><Label htmlFor="cred-bili-jct">bili_jct</Label><Input id="cred-bili-jct" type={credInputType} autoComplete="off" value={biliJct} onChange={(e) => onBiliJctChange(e.target.value)} /></div>
          <div className="space-y-1"><Label htmlFor="cred-buvid3">buvid3</Label><Input id="cred-buvid3" type={credInputType} autoComplete="off" value={buvid3} onChange={(e) => onBuvid3Change(e.target.value)} /></div>
          <div className="space-y-1"><Label htmlFor="cred-buvid4">buvid4</Label><Input id="cred-buvid4" type={credInputType} autoComplete="off" value={buvid4} onChange={(e) => onBuvid4Change(e.target.value)} /></div>
        </div>
        <div className="flex flex-wrap items-end gap-4">
          <div className="space-y-1"><Label htmlFor="cred-expires">过期时间</Label><Input id="cred-expires" type="datetime-local" value={credExpires} onChange={(e) => onCredExpiresChange(e.target.value)} /></div>
          <Button variant="secondary" onClick={onAddCred} disabled={addPending} aria-busy={addPending}>
            {addPending && <Loader2 className="animate-spin" aria-hidden="true" />}
            {addPending ? '添加中...' : '添加凭证'}
          </Button>
        </div>
      </div>

      <div className="px-6 flex flex-wrap items-center gap-4">
        <div className="flex items-center gap-2">
          <Label htmlFor="cred-active-filter" className="text-sm">激活状态</Label>
          <Select value={credActiveFilter} onValueChange={onCredActiveFilterChange}>
            <SelectTrigger id="cred-active-filter" className="w-28"><SelectValue placeholder="全部" /></SelectTrigger>
            <SelectContent>
              <SelectItem value="__all__">全部</SelectItem>
              <SelectItem value="active">仅激活</SelectItem>
              <SelectItem value="inactive">仅未激活</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div className="flex items-center gap-2">
          <Label htmlFor="cred-expiry-filter" className="text-sm">过期状态</Label>
          <Select value={credExpiryFilter} onValueChange={onCredExpiryFilterChange}>
            <SelectTrigger id="cred-expiry-filter" className="w-28"><SelectValue placeholder="全部" /></SelectTrigger>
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

      <div className="p-6">
        {credsLoading ? (
          <TableSkeleton rows={3} columns={5} />
        ) : filteredCreds.length === 0 ? (
          <div className="flex flex-col items-center gap-3 py-4 text-muted-foreground">
            <p>暂无凭证。添加一组 B 站凭证（SESSDATA 等）后即可启用发布。</p>
            <Button variant="outline" size="sm" onClick={() => credNameInputRef.current?.focus()}>
              添加第一组凭证
            </Button>
          </div>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>名称</TableHead>
                <TableHead>凭证摘要</TableHead>
                <TableHead>激活</TableHead>
                <TableHead>过期状态</TableHead>
                <TableHead>操作</TableHead>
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
                    <TableCell>{c.name || '-'}</TableCell>
                    <TableCell className="font-mono text-sm md:text-xs">{fingerprint(c)}</TableCell>
                    <TableCell>
                      <BoolBadge value={!!(c.is_active || c.active)} trueLabel="已激活" falseLabel="未激活" />
                    </TableCell>
                    <TableCell className={exp.color}>{exp.label}</TableCell>
                    <TableCell>
                      <div className="flex gap-1">
                        {!(c.is_active || c.active) && (
                          <Button size="sm" variant="outline" onClick={() => onActivateCred(cid)} disabled={activatePending} aria-busy={activatePending}>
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
