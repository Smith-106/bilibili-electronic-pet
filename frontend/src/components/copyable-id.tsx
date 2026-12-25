import { useEffect, useRef, useState } from 'react'
import { Check, Copy } from 'lucide-react'
import { cn } from '@/lib/utils'

interface CopyableIdProps {
  value: string
  display?: string
  label?: string
  className?: string
}

function fallbackCopyWithTextarea(text: string): boolean {
  if (typeof document === 'undefined' || !document.body) return false
  const textarea = document.createElement('textarea')
  textarea.value = text
  textarea.setAttribute('readonly', '')
  textarea.style.position = 'fixed'
  textarea.style.top = '-9999px'
  textarea.style.left = '-9999px'
  textarea.style.opacity = '0'
  document.body.appendChild(textarea)
  try {
    textarea.focus()
    textarea.select()
    return typeof document.execCommand === 'function' ? document.execCommand('copy') : false
  } catch {
    return false
  } finally {
    document.body.removeChild(textarea)
  }
}

/**
 * 可点击复制的等宽标识符（Job ID / BVID / Space Key 等），复制后提供 1.6s 视觉与屏幕阅读器反馈。
 * 在非 HTTPS 或禁用 Clipboard API 环境下自动降级为临时 textarea + execCommand('copy')，卸载时清理定时器。
 */
export function CopyableId({ value, display, label, className }: CopyableIdProps) {
  const [copied, setCopied] = useState(false)
  const resetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    return () => {
      if (resetTimerRef.current !== null) {
        clearTimeout(resetTimerRef.current)
        resetTimerRef.current = null
      }
    }
  }, [])

  async function handleCopy() {
    let copiedOk = false
    if (typeof navigator !== 'undefined' && typeof navigator.clipboard?.writeText === 'function') {
      try {
        await navigator.clipboard.writeText(value)
        copiedOk = true
      } catch {
        copiedOk = fallbackCopyWithTextarea(value)
      }
    } else {
      copiedOk = fallbackCopyWithTextarea(value)
    }

    if (!copiedOk) return

    setCopied(true)
    if (resetTimerRef.current !== null) {
      clearTimeout(resetTimerRef.current)
    }
    resetTimerRef.current = setTimeout(() => {
      resetTimerRef.current = null
      setCopied(false)
    }, 1600)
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
        <Check className="size-3.5 shrink-0 text-success" aria-hidden="true" focusable="false" />
      ) : (
        <Copy className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" focusable="false" />
      )}
    </button>
  )
}
