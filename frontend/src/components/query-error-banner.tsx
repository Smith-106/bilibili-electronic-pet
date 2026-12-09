import { AlertTriangle, RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { humanizeErrorCode } from '@/lib/feedback'
import { getErrorText } from '@/lib/utils'

interface QueryErrorBannerProps {
  title?: string
  error?: unknown
  onRetry: () => void
  retrying?: boolean
}

/**
 * 统一的数据加载失败非阻塞恢复条：保留已有视图或上下文，展示人类可读原因与重试按钮。
 */
export function QueryErrorBanner({
  title = '数据加载失败',
  error,
  onRetry,
  retrying = false,
}: QueryErrorBannerProps) {
  const detail = error ? humanizeErrorCode(getErrorText(error, 'request_failed')) : '请检查后端连接或稍后重试'

  return (
    <div
      role="alert"
      className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-destructive/40 bg-destructive/8 px-4 py-3 text-sm"
    >
      <div className="flex items-start gap-2.5">
        <AlertTriangle className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden="true" />
        <div>
          <p className="font-medium text-foreground">{title}</p>
          <p className="text-xs text-muted-foreground">{detail}</p>
        </div>
      </div>
      <Button variant="outline" size="sm" onClick={onRetry} disabled={retrying} aria-busy={retrying}>
        <RefreshCw className={`size-3.5 ${retrying ? 'animate-spin' : ''}`} aria-hidden="true" />
        重试加载
      </Button>
    </div>
  )
}
