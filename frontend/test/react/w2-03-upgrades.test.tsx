import React, { useState } from 'react'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { LayoutDashboard, ListTodo } from 'lucide-react'
import { CommandPalette } from '@/components/layout/command-palette'
import { ThemeProvider, THEME_META_COLORS, useTheme } from '@/components/providers/theme-provider'
import { ErrorBoundary } from '@/components/error-boundary'
import { CopyableId } from '@/components/copyable-id'
import { Checkbox } from '@/components/ui/checkbox'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Toaster } from '@/components/ui/sonner'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { humanizeErrorCode } from '@/lib/feedback'
import { createAdminApi } from '@/lib/admin-api'

const sonnerSpy = vi.hoisted(() => vi.fn())

vi.mock('sonner', () => ({
  Toaster: (props: Record<string, unknown>) => {
    sonnerSpy(props)
    const icons = (props.icons ?? {}) as Record<string, React.ReactNode>
    return (
      <div
        data-testid="mock-sonner"
        data-theme={String(props.theme ?? '')}
        data-rich-colors={String(props.richColors ?? '')}
        className={String(props.className ?? '')}
        style={props.style as React.CSSProperties}
      >
        {Object.entries(icons).map(([k, icon]) => (
          <span key={k} data-icon-slot={k}>
            {icon}
          </span>
        ))}
      </div>
    )
  },
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
  },
}))

const NAV_ITEMS = [
  { to: '/', label: '系统概览', keywords: 'dashboard', icon: LayoutDashboard },
  { to: '/jobs', label: '任务管理', keywords: 'jobs', icon: ListTodo },
] as const

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
  document.documentElement.classList.remove('dark', 'sepia')
  delete document.documentElement.dataset.theme
  document.body.classList.remove('dark', 'sepia')
  try {
    localStorage.clear()
  } catch {
    // ignore
  }
})

describe('W2-03 — CommandPalette WCAG 2.1 focus trap, restoration & combobox/listbox ARIA', () => {
  it('renders valid combobox + listbox + <li role="option"> without nested buttons, traps Tab, and restores focus', () => {
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      cb(0)
      return 1
    })

    function Harness() {
      const [open, setOpen] = useState(false)
      return (
        <ThemeProvider>
          <MemoryRouter>
            <button type="button" onClick={() => setOpen(true)}>
              打开命令面板
            </button>
            <CommandPalette open={open} onOpenChange={setOpen} navItems={NAV_ITEMS} />
          </MemoryRouter>
        </ThemeProvider>
      )
    }

    render(<Harness />)
    const trigger = screen.getByRole('button', { name: '打开命令面板' })
    trigger.focus()
    expect(document.activeElement).toBe(trigger)

    fireEvent.click(trigger)

    const dialog = screen.getByRole('dialog', { name: '快速跳转命令面板' })
    const combobox = screen.getByRole('combobox', { name: '搜索页面或操作' })
    const listbox = screen.getByRole('listbox', { name: '快捷选项' })
    const options = screen.getAllByRole('option')

    expect(document.activeElement).toBe(combobox)
    expect(combobox.getAttribute('aria-expanded')).toBe('true')
    expect(combobox.getAttribute('aria-controls')).toBe(listbox.id)
    expect(combobox.getAttribute('aria-activedescendant')).toBe(options[0].id)
    expect(options[0].getAttribute('aria-selected')).toBe('true')

    // 禁止在 <li role="option"> 内嵌套 <button>
    for (const option of options) {
      expect(option.tagName).toBe('LI')
      expect(option.querySelector('button')).toBeNull()
    }

    // 键盘上下导航更新 aria-activedescendant
    fireEvent.keyDown(combobox, { key: 'ArrowDown' })
    expect(combobox.getAttribute('aria-activedescendant')).toBe(options[1].id)
    expect(options[1].getAttribute('aria-selected')).toBe('true')

    // Tab / Shift+Tab 焦点陷阱：焦点保持在 dialog 内部
    fireEvent.keyDown(combobox, { key: 'Tab' })
    expect(dialog.contains(document.activeElement)).toBe(true)
    fireEvent.keyDown(combobox, { key: 'Tab', shiftKey: true })
    expect(dialog.contains(document.activeElement)).toBe(true)

    // Esc 关闭并恢复焦点到触发按钮
    fireEvent.keyDown(combobox, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(trigger)
  })
})

describe('W2-03 — UI decorative SVG attributes, Table sticky container & Sonner eyecare', () => {
  it('adds aria-hidden="true" and focusable="false" on Checkbox, Select and Sonner icons', () => {
    const { container } = render(
      <ThemeProvider>
        <Checkbox checked={true} aria-label="选中" />
        <Checkbox checked="indeterminate" aria-label="半选" />
        <Select defaultValue="a">
          <SelectTrigger aria-label="选择项">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="a">选项 A</SelectItem>
          </SelectContent>
        </Select>
        <Toaster richColors />
      </ThemeProvider>,
    )

    const svgs = Array.from(container.querySelectorAll('svg'))
    expect(svgs.length).toBeGreaterThanOrEqual(8)
    for (const svg of svgs) {
      expect(svg.getAttribute('aria-hidden')).toBe('true')
      expect(svg.getAttribute('focusable')).toBe('false')
    }
  })

  it('disables conflicting richColors and applies sepia semantic tokens in eyecare mode', () => {
    localStorage.setItem('admin_theme', 'sepia')
    sonnerSpy.mockClear()

    render(
      <ThemeProvider>
        <Toaster richColors />
      </ThemeProvider>,
    )

    const mockSonner = screen.getByTestId('mock-sonner')
    expect(mockSonner.getAttribute('data-rich-colors')).toBe('false')
    expect(mockSonner.className).toContain('toaster-eyecare')
    const lastProps = sonnerSpy.mock.calls.at(-1)?.[0] as { style?: Record<string, string> }
    expect(lastProps?.style?.['--success-bg']).toBe('var(--badge-success-bg)')
    expect(lastProps?.style?.['--error-bg']).toBe('var(--badge-danger-bg)')
  })

  it('gives Table container bounded overflow-auto so TableHeader sticky top-0 is active', () => {
    const { container } = render(
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>列</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          <TableRow>
            <TableCell>值</TableCell>
          </TableRow>
        </TableBody>
      </Table>,
    )

    const wrapper = container.querySelector('[data-slot="table-container"]')
    const header = container.querySelector('[data-slot="table-header"]')
    expect(wrapper?.className).toContain('overflow-auto')
    expect(wrapper?.className).toContain('max-h-')
    expect(wrapper?.className).not.toContain('overflow-x-auto')
    expect(header?.className).toContain('sticky top-0')
  })
})

describe('W2-03 — ThemeProvider safeStorage, dynamic theme-color meta & self-hosted index.html', () => {
  it('survives throwing localStorage (private browsing) and syncs meta[name="theme-color"]', () => {
    const throwingStorage = {
      getItem: () => {
        throw new DOMException('SecurityError', 'SecurityError')
      },
      setItem: () => {
        throw new DOMException('QuotaExceededError', 'QuotaExceededError')
      },
      removeItem: () => {
        throw new DOMException('SecurityError', 'SecurityError')
      },
      clear: () => {},
      key: () => null,
      length: 0,
    }
    vi.spyOn(window, 'localStorage', 'get').mockReturnValue(throwingStorage as Storage)

    function ThemeSwitcher() {
      const { theme, setTheme } = useTheme()
      return (
        <div>
          <span data-testid="current-theme">{theme}</span>
          <button type="button" onClick={() => setTheme('dark')}>
            切换暗色
          </button>
          <button type="button" onClick={() => setTheme('sepia')}>
            切换护眼
          </button>
        </div>
      )
    }

    render(
      <ThemeProvider>
        <ThemeSwitcher />
      </ThemeProvider>,
    )

    expect(screen.getByTestId('current-theme').textContent).toBe('light')
    const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')
    expect(meta?.getAttribute('content')).toBe(THEME_META_COLORS.light)

    fireEvent.click(screen.getByRole('button', { name: '切换暗色' }))
    expect(document.documentElement.classList.contains('dark')).toBe(true)
    expect(meta?.getAttribute('content')).toBe(THEME_META_COLORS.dark)

    fireEvent.click(screen.getByRole('button', { name: '切换护眼' }))
    expect(document.documentElement.classList.contains('sepia')).toBe(true)
    expect(document.documentElement.dataset.theme).toBe('sepia')
    expect(meta?.getAttribute('content')).toBe(THEME_META_COLORS.sepia)
  })

  it('removes Google Fonts CDN from index.html and includes CSP-safe external anti-FOUC bootstrap + theme-color meta', () => {
    const html = readFileSync(resolve(process.cwd(), 'index.html'), 'utf8')
    const themeInitScript = readFileSync(resolve(process.cwd(), 'public/theme-init.js'), 'utf8')
    expect(html).not.toContain('fonts.googleapis.com')
    expect(html).not.toContain('fonts.gstatic.com')
    expect(html).toContain('meta name="theme-color"')
    expect(html).toContain('<script src="/theme-init.js"></script>')
    expect(html).not.toMatch(/<script(?![^>]*\bsrc=)[^>]*>/i)
    expect(themeInitScript).toContain("localStorage.getItem('admin_theme')")
    expect(themeInitScript).toContain('data-theme')
  })
})

describe('W2-03 — ErrorBoundary resetKey, CopyableId fallback/cleanup & feedback error codes', () => {
  it('clears ErrorBoundary automatically when resetKey changes', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})

    function MaybeCrash({ crash }: { crash: boolean }) {
      if (crash) throw new Error('boom_route_error')
      return <div>页面恢复正常</div>
    }

    const { rerender } = render(
      <ErrorBoundary resetKey="/broken">
        <MaybeCrash crash={true} />
      </ErrorBoundary>,
    )
    expect(screen.getByRole('alert').textContent).toContain('boom_route_error')

    rerender(
      <ErrorBoundary resetKey="/healthy">
        <MaybeCrash crash={false} />
      </ErrorBoundary>,
    )
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByText('页面恢复正常')).toBeTruthy()
  })

  it('uses execCommand("copy") fallback when navigator.clipboard is unavailable and clears timer on unmount', async () => {
    vi.useFakeTimers()
    const clearTimeoutSpy = vi.spyOn(globalThis, 'clearTimeout')
    Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true })
    const execCommandMock = vi.fn().mockReturnValue(true)
    Object.defineProperty(document, 'execCommand', { value: execCommandMock, configurable: true })

    const { unmount } = render(<CopyableId value="BV1xx411c7mD" label="视频 BV1xx411c7mD" />)
    const btn = screen.getByRole('button', { name: '复制 视频 BV1xx411c7mD' })

    await act(async () => {
      fireEvent.click(btn)
    })

    expect(execCommandMock).toHaveBeenCalledWith('copy')
    expect(btn.getAttribute('aria-label')).toBe('已复制 视频 BV1xx411c7mD')
    // 临时 textarea 已清理
    expect(document.querySelector('textarea')).toBeNull()

    unmount()
    expect(clearTimeoutSpy).toHaveBeenCalled()
  })

  it('maps new backend error codes and prevents duplicate "操作失败：操作失败" phrasing', () => {
    expect(humanizeErrorCode('发布失败：compliance_mode_passive')).toContain('被动合规模式')
    expect(humanizeErrorCode('启用失败：platform_not_configured')).toContain('尚未完成凭据或接入配置')
    expect(humanizeErrorCode('提交失败：payload_too_large')).toContain('体积超出限制')
    expect(humanizeErrorCode('绑定失败：identity_link_conflict')).toContain('已绑定到其他主体')
    expect(humanizeErrorCode('授权失败：access_level_invalid')).toContain('访问权限级别无效')
    expect(humanizeErrorCode('请求失败：rate_limited')).toContain('请求过于频繁')
    expect(humanizeErrorCode('鉴权失败：admin_session_revoked')).toContain('注销或被吊销')
    expect(humanizeErrorCode('提交失败：invalid_csrf_origin')).toContain('请求来源校验未通过')

    const unmapped = humanizeErrorCode('操作失败：brand_new_unknown_code')
    expect(unmapped).not.toContain('操作失败：操作失败')
    expect(unmapped).not.toContain('brand_new_unknown_code')

    expect(humanizeErrorCode('操作失败：操作失败')).toBe('操作失败')
    expect(humanizeErrorCode('操作失败: 操作失败')).toBe('操作失败')
  })
})

describe('W2-03 — Typed Wave 3 Admin API endpoints', () => {
  const fetchMock = vi.fn()

  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock)
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      statusText: 'OK',
      json: async () => ({ ok: true, items: [] }),
    })
  })

  it('exposes strongly typed methods for audit, daily metrics, knowledge, profiles, memory grants/links & comments', async () => {
    const api = createAdminApi()

    await api.getAuditLogs({ limit: 50, action: 'job_approve', ok: true })
    expect(fetchMock).toHaveBeenLastCalledWith('/api/audit-logs?limit=50&action=job_approve&ok=true', expect.any(Object))

    await api.getDailyMetrics({ days: 14 })
    expect(fetchMock).toHaveBeenLastCalledWith('/api/metrics/daily?days=14', expect.any(Object))

    await api.getKnowledgeEntries({ includeDisabled: true })
    expect(fetchMock).toHaveBeenLastCalledWith('/api/admin/knowledge?include_disabled=true', expect.any(Object))

    await api.disableKnowledgeEntry(5)
    expect(fetchMock).toHaveBeenLastCalledWith('/api/admin/knowledge/5/disable', expect.objectContaining({ method: 'POST', body: '{}' }))

    await api.setStyleProfile('warm_brief')
    expect(fetchMock).toHaveBeenLastCalledWith('/api/admin/style-profile', expect.objectContaining({ method: 'POST', body: JSON.stringify({ style_profile: 'warm_brief' }) }))

    await api.setRoleProfile('mentor')
    expect(fetchMock).toHaveBeenLastCalledWith('/api/admin/role-profile', expect.objectContaining({ method: 'POST', body: JSON.stringify({ role_profile: 'mentor' }) }))

    await api.getMemoryGrants({ space_id: 2 })
    expect(fetchMock).toHaveBeenLastCalledWith('/api/admin/memory/grants?space_id=2', expect.any(Object))

    await api.revokeMemoryGrant(9, 2)
    expect(fetchMock).toHaveBeenLastCalledWith('/api/admin/memory/spaces/2/grants/9', expect.objectContaining({ method: 'DELETE' }))

    await api.getMemoryIdentityLinks({ platform: 'bilibili' })
    expect(fetchMock).toHaveBeenLastCalledWith('/api/admin/memory/identity-links?platform=bilibili', expect.any(Object))

    await api.getComments({ limit: 20, platform: 'bilibili' })
    expect(fetchMock).toHaveBeenLastCalledWith('/comments?limit=20&platform=bilibili', expect.any(Object))

    await api.getComment('c-100')
    expect(fetchMock).toHaveBeenLastCalledWith('/api/comments/c-100', expect.any(Object))
  })
})
