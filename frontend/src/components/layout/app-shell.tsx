import { Outlet, NavLink } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import {
  LayoutDashboard,
  ListTodo,
  Clock,
  BookOpen,
  Brain,
  Shield,
  Settings,
  Heart,
  Plug,
  Network,
  Search,
  Play,
  Filter,
  Moon,
  Sun,
  Palette,
  LogOut,
  PanelLeftClose,
  PanelLeft,
  Menu,
  X,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTheme } from '@/components/providers/theme-provider'
import { useAuth } from '@/components/providers/auth-provider'
import { CommandPalette } from '@/components/layout/command-palette'
import { createAdminApi } from '@/lib/admin-api'
import { useEffect, useRef, useState } from 'react'
import { cn, safeCount } from '@/lib/utils'

const api = createAdminApi()

const NAV_ITEMS = [
  { to: '/', label: '仪表盘', keywords: 'dashboard overview 概览', icon: LayoutDashboard },
  { to: '/jobs', label: '任务管理', keywords: 'jobs queue 审批 队列', icon: ListTodo },
  { to: '/daily-metrics', label: '每日指标', keywords: 'metrics stats 趋势', icon: Clock },
  { to: '/knowledge', label: '知识库', keywords: 'knowledge kb 文档', icon: BookOpen },
  { to: '/memory', label: 'Memory 管理', keywords: 'memory 记忆 空间', icon: Brain },
  { to: '/role-cards', label: '角色卡', keywords: 'role card persona 人设', icon: Shield },
  { to: '/profiles', label: '风格配置', keywords: 'style profile 风格', icon: Settings },
  { to: '/pet-core', label: '宠物核心', keywords: 'pet companion 伴宠', icon: Heart },
  { to: '/connections', label: '平台连接', keywords: 'platform connection qq douyin', icon: Plug },
  { to: '/gateway', label: '网关', keywords: 'gateway publish 发布', icon: Network },
  { to: '/audit', label: '审计日志', keywords: 'audit log 追踪', icon: Search },
  { to: '/bilibili', label: 'B站集成', keywords: 'bilibili bvid 视频 凭证', icon: Play },
  { to: '/query', label: '查询', keywords: 'query search 检索', icon: Filter },
] as const

const THEME_ICONS = { light: Sun, dark: Moon, sepia: Palette } as const
const THEME_LABELS = { light: '浅色', dark: '暗色', sepia: '护眼' } as const

function useIsMobileViewport(): boolean {
  const [isMobile, setIsMobile] = useState(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(max-width: 767px)').matches
      : false,
  )

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return
    const mq = window.matchMedia('(max-width: 767px)')
    const onChange = (e: MediaQueryListEvent) => setIsMobile(e.matches)
    setIsMobile(mq.matches)
    mq.addEventListener?.('change', onChange)
    return () => mq.removeEventListener?.('change', onChange)
  }, [])

  return isMobile
}

export function AppShell() {
  const { theme, cycleTheme } = useTheme()
  const { logout } = useAuth()
  const [collapsed, setCollapsed] = useState(false)
  const [mobileOpen, setMobileOpen] = useState(false)
  const [paletteOpen, setPaletteOpen] = useState(false)
  const isMobile = useIsMobileViewport()
  const ThemeIcon = THEME_ICONS[theme]
  const menuButtonRef = useRef<HTMLButtonElement>(null)
  const drawerRef = useRef<HTMLElement>(null)

  const overviewQuery = useQuery({
    queryKey: ['overview'],
    queryFn: () => api.getOverview(),
    staleTime: 60_000,
    retry: false,
  })
  const pendingReviewCount = safeCount((overviewQuery.data as Record<string, unknown> | undefined)?.pending_review)

  // 全局快捷键 Ctrl/Cmd + K 打开命令面板
  useEffect(() => {
    function handleShortcut(e: KeyboardEvent) {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setPaletteOpen((prev) => !prev)
      }
    }
    document.addEventListener('keydown', handleShortcut)
    return () => document.removeEventListener('keydown', handleShortcut)
  }, [])

  // 移动端抽屉聚焦陷阱与关闭焦点回归
  useEffect(() => {
    if (!mobileOpen) return
    const drawer = drawerRef.current
    const trigger = menuButtonRef.current
    drawer?.querySelector<HTMLElement>('button, a[href]')?.focus()

    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        setMobileOpen(false)
        trigger?.focus()
        return
      }
      if (e.key !== 'Tab' || !drawer) return
      const focusables = drawer.querySelectorAll<HTMLElement>('a[href], button:not([disabled])')
      if (focusables.length === 0) return
      const first = focusables[0]
      const last = focusables[focusables.length - 1]
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault()
        last.focus()
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault()
        first.focus()
      }
    }

    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('keydown', handleKeyDown)
      if (drawer?.contains(document.activeElement)) trigger?.focus()
    }
  }, [mobileOpen])

  const drawerHiddenOnMobile = isMobile && !mobileOpen

  return (
    <div className="flex h-dvh flex-col overflow-hidden">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-2 focus:z-50 focus:rounded-md focus:bg-primary focus:px-4 focus:py-2 focus:text-sm focus:font-medium focus:text-primary-foreground"
      >
        跳到主要内容
      </a>

      {/* Top Bar */}
      <header className="flex h-14 shrink-0 items-center justify-between border-b border-border bg-background/85 px-3 backdrop-blur-md sm:px-4">
        <div className="flex items-center gap-2 sm:gap-3">
          <Button
            ref={menuButtonRef}
            variant="ghost"
            size="icon"
            className="size-11 md:hidden"
            onClick={() => setMobileOpen(true)}
            aria-label="打开导航菜单"
            aria-expanded={mobileOpen}
            aria-controls="mobile-drawer"
          >
            <Menu className="size-4" aria-hidden="true" />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className="hidden size-11 md:inline-flex"
            onClick={() => setCollapsed(!collapsed)}
            aria-label={collapsed ? '展开侧栏' : '收起侧栏'}
          >
            {collapsed ? (
              <PanelLeft className="size-4" aria-hidden="true" />
            ) : (
              <PanelLeftClose className="size-4" aria-hidden="true" />
            )}
          </Button>
          <span className="text-base font-semibold tracking-tight text-primary">Bili Pet</span>
        </div>

        <div className="flex items-center gap-1">
          <Button
            variant="outline"
            size="sm"
            onClick={() => setPaletteOpen(true)}
            aria-label="快速跳转菜单"
            className="hidden h-9 gap-2 px-3 text-xs text-muted-foreground sm:inline-flex"
          >
            <Search className="size-3.5" aria-hidden="true" />
            <span>快速跳转</span>
            <kbd className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground">
              Ctrl K
            </kbd>
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className="size-11 sm:hidden"
            onClick={() => setPaletteOpen(true)}
            aria-label="快速跳转菜单"
          >
            <Search className="size-4" aria-hidden="true" />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className="size-11"
            onClick={cycleTheme}
            aria-label="切换主题"
            title={`当前外观：${THEME_LABELS[theme]}`}
          >
            <ThemeIcon className="size-4" aria-hidden="true" />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className="size-11"
            onClick={logout}
            aria-label="退出登录"
          >
            <LogOut className="size-4" aria-hidden="true" />
          </Button>
        </div>
      </header>

      <div className="flex flex-1 overflow-hidden">
        {/* Mobile drawer backdrop with smooth enter/exit opacity transition */}
        <div
          className={cn(
            'fixed inset-0 z-30 bg-black/45 transition-opacity duration-(--duration-normal) md:hidden',
            mobileOpen ? 'pointer-events-auto opacity-100' : 'pointer-events-none opacity-0',
          )}
          onClick={() => setMobileOpen(false)}
          role="presentation"
          aria-hidden={!mobileOpen}
        />

        {/* Sidebar / Mobile Drawer */}
        <aside
          ref={drawerRef}
          id="mobile-drawer"
          role={isMobile && mobileOpen ? 'dialog' : undefined}
          aria-modal={isMobile && mobileOpen ? true : undefined}
          aria-hidden={drawerHiddenOnMobile ? true : undefined}
          aria-label="侧边导航"
          className={cn(
            'flex flex-col border-r border-sidebar-border bg-sidebar',
            'fixed inset-y-0 left-0 z-40 w-[236px] transition-[transform,visibility] duration-(--duration-normal) ease-[var(--ease-out-quart)]',
            mobileOpen ? 'visible translate-x-0' : 'invisible -translate-x-full',
            'md:visible md:static md:inset-auto md:z-auto md:translate-x-0 md:transition-none',
            collapsed ? 'md:w-[56px]' : 'md:w-[224px]',
          )}
        >
          <div
            className={cn(
              'flex h-12 items-center justify-between px-4 text-xs font-semibold uppercase tracking-wider text-muted-foreground',
              collapsed && 'md:hidden',
            )}
          >
            <span>管理面板</span>
            <Button
              variant="ghost"
              size="icon"
              className="size-11 md:hidden"
              onClick={() => {
                setMobileOpen(false)
                menuButtonRef.current?.focus()
              }}
              aria-label="关闭导航菜单"
            >
              <X className="size-4" aria-hidden="true" />
            </Button>
          </div>

          <nav className="flex-1 space-y-0.5 overflow-y-auto px-2 py-1.5">
            {NAV_ITEMS.map(({ to, label, icon: Icon }) => (
              <NavLink
                key={to}
                to={to}
                end={to === '/'}
                tabIndex={drawerHiddenOnMobile ? -1 : undefined}
                onClick={() => setMobileOpen(false)}
                className={({ isActive }) =>
                  cn(
                    'relative flex min-h-11 items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium transition-colors md:min-h-9 md:py-2',
                    'focus-visible:bg-sidebar-accent focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring',
                    collapsed && 'md:justify-center md:px-2',
                    isActive
                      ? 'bg-sidebar-accent text-sidebar-primary before:absolute before:inset-y-1.5 before:left-0.5 before:w-1 before:rounded-full before:bg-sidebar-primary'
                      : 'text-sidebar-foreground/80 hover:bg-sidebar-accent/55 hover:text-sidebar-foreground',
                  )
                }
                title={collapsed ? label : undefined}
              >
                <Icon className="size-4 shrink-0" aria-hidden="true" />
                <span className={cn('truncate', collapsed && 'md:sr-only')}>{label}</span>
                {to === '/jobs' && pendingReviewCount > 0 && !collapsed && (
                  <span
                    className="ml-auto inline-flex min-w-5 items-center justify-center rounded-full bg-badge-warning-bg px-1.5 py-0.5 text-[11px] font-semibold tabular-nums text-badge-warning-fg"
                    aria-label={`${pendingReviewCount} 条待审任务`}
                  >
                    {pendingReviewCount > 99 ? '99+' : pendingReviewCount}
                  </span>
                )}
              </NavLink>
            ))}
          </nav>
        </aside>

        {/* Main Content */}
        <main id="main-content" tabIndex={-1} className="flex-1 overflow-y-auto focus:outline-none">
          <div className="mx-auto max-w-6xl p-4 sm:p-6">
            <Outlet />
          </div>
        </main>
      </div>

      <CommandPalette open={paletteOpen} onOpenChange={setPaletteOpen} navItems={NAV_ITEMS} />
    </div>
  )
}
