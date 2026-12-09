import { useState } from 'react'
import { Check, Copy } from 'lucide-react'
import { cn } from '@/lib/utils'

interface CopyableIdProps {
  value: string
  display?: string
  label?: string
  className?: string
}

/**
 * 可点击复制的等宽标识符（Job ID / BVID / Space Key 等），复制后提供 1.6s 视觉与屏幕阅读器反馈。
 */
export function CopyableId({ value, display, label, className }: CopyableIdProps) {
  const [copied, setCopied] = useState(false)

  async function handleCopy() {
    try {
      await navigator.clipboard?.writeText(value)
    } catch {
      // 忽略受限环境下的剪贴板错误
    }
    setCopied(true)
    setTimeout(() => setCopied(false), 1600)
  }

  return (
    <button
      type="button"
      onClick={() => void handleCopy()}
      title={`点击复制 ${value}`}
      aria-label={copied ? `已复制 ${label || value}` : `复制 ${label || value}`}
      className={cn(
        'inline-flex min-h-8 items-center gap-1.5 rounded-md px-1.5 py-0.5 font-mono text-xs text-foreground transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring',
        className,
      )}
    >
      <span className="truncate">{display ?? value}</span>
      {copied ? (
        <Check className="size-3.5 shrink-0 text-success" aria-hidden="true" />
      ) : (
        <Copy className="size-3 shrink-0 text-muted-foreground" aria-hidden="true" />
      )}
    </button>
  )
}
