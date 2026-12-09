import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Palette, Search, type LucideIcon } from 'lucide-react'
import { useTheme } from '@/components/providers/theme-provider'
import { cn } from '@/lib/utils'

export interface CommandNavItem {
  to: string
  label: string
  keywords?: string
  icon: LucideIcon
}

interface CommandPaletteProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  navItems: readonly CommandNavItem[]
}

/**
 * 轻量级全局快捷键跳转面板（Ctrl/Cmd + K），支持路由检索、键盘上下导航与主题切换。
 */
export function CommandPalette({ open, onOpenChange, navItems }: CommandPaletteProps) {
  const navigate = useNavigate()
  const { theme, cycleTheme } = useTheme()
  const [query, setQuery] = useState('')
  const [activeIndex, setActiveIndex] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)

  const items = useMemo(() => {
    const q = query.trim().toLowerCase()
    const navEntries = navItems.map((item) => ({
      id: `nav:${item.to}`,
      label: item.label,
      hint: item.to,
      keywords: `${item.label} ${item.to} ${item.keywords ?? ''}`.toLowerCase(),
      icon: item.icon,
      run: () => navigate(item.to),
    }))
    const actionEntries = [
      {
        id: 'action:theme',
        label: `切换外观主题（当前：${theme === 'light' ? '浅色' : theme === 'dark' ? '暗色' : '护眼'}）`,
        hint: '外观',
        keywords: 'theme dark light sepia 主题 暗色 浅色 护眼',
        icon: Palette,
        run: () => cycleTheme(),
      },
    ]
    const all = [...navEntries, ...actionEntries]
    if (!q) return all
    return all.filter((entry) => entry.keywords.includes(q))
  }, [navItems, query, theme, navigate, cycleTheme])

  useEffect(() => {
    if (!open) return
    setQuery('')
    setActiveIndex(0)
    const id = requestAnimationFrame(() => inputRef.current?.focus())
    return () => cancelAnimationFrame(id)
  }, [open])

  if (!open) return null

  const boundedIndex = items.length ? Math.min(activeIndex, items.length - 1) : 0

  function handleKeyDown(e: React.KeyboardEvent) {
    if (e.key === 'Escape') {
      e.preventDefault()
      onOpenChange(false)
      return
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      if (items.length) setActiveIndex((prev) => (prev + 1) % items.length)
      return
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault()
      if (items.length) setActiveIndex((prev) => (prev - 1 + items.length) % items.length)
      return
    }
    if (e.key === 'Enter') {
      e.preventDefault()
      const chosen = items[boundedIndex]
      if (chosen) {
        chosen.run()
        onOpenChange(false)
      }
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/50 px-4 pt-[12vh] animate-in fade-in duration-(--duration-fast)"
      role="presentation"
      onClick={() => onOpenChange(false)}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="快速跳转命令面板"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={handleKeyDown}
        className="w-full max-w-lg overflow-hidden rounded-xl border border-border bg-popover text-popover-foreground shadow-xl animate-in zoom-in-95 duration-(--duration-fast)"
      >
        <div className="flex items-center gap-2.5 border-b border-border px-3.5">
          <Search className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value)
              setActiveIndex(0)
            }}
            placeholder="搜索页面或操作（如：任务、B站、角色卡、主题）..."
            aria-label="搜索页面或操作"
            className="h-12 w-full bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground"
          />
          <kbd className="hidden rounded border border-border bg-muted px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground sm:inline-block">
            Esc
          </kbd>
        </div>

        <ul role="listbox" aria-label="快捷选项" className="max-h-80 overflow-y-auto p-1.5">
          {items.length === 0 ? (
            <li className="px-3 py-8 text-center text-sm text-muted-foreground">未找到匹配的页面或操作</li>
          ) : (
            items.map((item, idx) => {
              const Icon = item.icon
              const isSelected = idx === boundedIndex
              return (
                <li key={item.id} role="option" aria-selected={isSelected}>
                  <button
                    type="button"
                    onMouseEnter={() => setActiveIndex(idx)}
                    onClick={() => {
                      item.run()
                      onOpenChange(false)
                    }}
                    className={cn(
                      'flex min-h-11 w-full items-center justify-between gap-3 rounded-lg px-3 py-2 text-left text-sm transition-colors',
                      isSelected ? 'bg-accent text-accent-foreground' : 'text-foreground hover:bg-accent/60',
                    )}
                  >
                    <span className="flex items-center gap-2.5">
                      <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                      <span className="font-medium">{item.label}</span>
                    </span>
                    <span className="font-mono text-xs text-muted-foreground">{item.hint}</span>
                  </button>
                </li>
              )
            })
          )}
        </ul>
      </div>
    </div>
  )
}
