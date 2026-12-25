import React from 'react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react'
import { MemoryRouter, Routes, Route } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { ThemeProvider } from '../../src/components/providers/theme-provider'
import { AuthProvider } from '../../src/components/providers/auth-provider'
import { normalizeBooleanFilter, normalizeFilterValue } from '../../src/lib/utils'

// --- Mock admin-api (hoisted so static page imports see mockApi immediately) ---
const mockApi = vi.hoisted(() => ({
  getOverview: vi.fn(),
  getJobs: vi.fn(),
  getAuditSummary: vi.fn(),
  getMetricsOverview: vi.fn(),
  getObservabilitySummary: vi.fn(),
  getReadinessStatus: vi.fn(),
  getGatewayLogs: vi.fn(),
  getBilibiliStatus: vi.fn(),
  getBilibiliVideos: vi.fn(),
  getBilibiliCredentials: vi.fn(),
  getMemorySpaces: vi.fn(),
  getMemorySpaceItems: vi.fn(),
  deleteMemoryItem: vi.fn(),
  getMemoryGrants: vi.fn(),
  grantMemorySpaceAccess: vi.fn(),
  revokeMemoryGrant: vi.fn(),
  getMemoryIdentityLinks: vi.fn(),
  linkMemoryIdentity: vi.fn(),
  exportJobsCsv: vi.fn(),
}))

vi.mock('@/lib/admin-api', () => ({
  createAdminApi: () => mockApi,
  logoutAdminSession: vi.fn().mockResolvedValue({ ok: true }),
}))

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}))

import { DashboardPage } from '../../src/pages/dashboard-page'
import { JobsPage } from '../../src/pages/jobs-page'
import { BilibiliPage } from '../../src/pages/bilibili-page'
import { AppShell } from '../../src/components/layout/app-shell'
import { MemoryPage } from '../../src/pages/memory-page'
import { Checkbox } from '../../src/components/ui/checkbox'

function createTestQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  })
}

function renderWithProviders(ui: React.ReactElement) {
  const queryClient = createTestQueryClient()
  return {
    queryClient,
    ...render(
      <QueryClientProvider client={queryClient}>
        <ThemeProvider>
          <AuthProvider>
            <MemoryRouter>{ui}</MemoryRouter>
          </AuthProvider>
        </ThemeProvider>
      </QueryClientProvider>,
    ),
  }
}

const originalScrollIntoView = Element.prototype.scrollIntoView

beforeEach(() => {
  vi.clearAllMocks()
  Object.values(mockApi).forEach((fn) => fn.mockResolvedValue({}))
  // jsdom 缺少 scrollIntoView（Radix Select 依赖）
  Element.prototype.scrollIntoView = vi.fn()
})

afterEach(() => {
  cleanup()
  Element.prototype.scrollIntoView = originalScrollIntoView
})

// ─────────────────────────────────────────────────────────
// W1: Dashboard refresh → invalidateQueries (H-01) & IMP-H07
// ─────────────────────────────────────────────────────────
describe('W1 H-01 — Dashboard refresh 使用 invalidateQueries', () => {
  function renderDashboard() {
    mockApi.getOverview.mockResolvedValue({ total_comments: 5, total_jobs: 3 })
    mockApi.getJobs.mockResolvedValue({ items: [] })
    mockApi.getAuditSummary.mockResolvedValue({ total: 10 })
    mockApi.getMetricsOverview.mockResolvedValue({})
    mockApi.getObservabilitySummary.mockResolvedValue({})
    mockApi.getReadinessStatus.mockResolvedValue({})
    mockApi.getGatewayLogs.mockResolvedValue({ items: [{ id: 1 }, { id: 2 }], total: 2 })

    return renderWithProviders(<DashboardPage />)
  }

  it('刷新按钮点击后调用 queryClient.invalidateQueries（非裸 api 调用）并展示真实网关日志数', async () => {
    const { queryClient } = renderDashboard()

    const refreshBtn = await screen.findByRole('button', { name: /刷新数据/ })
    expect(screen.getByRole('group', { name: '网关事件: 2' })).toBeTruthy()

    const spy = vi.spyOn(queryClient, 'invalidateQueries').mockResolvedValue()
    fireEvent.click(refreshBtn)

    await waitFor(() => {
      expect(spy).toHaveBeenCalledTimes(1)
    })
    await screen.findByRole('button', { name: /刷新数据/ })
    spy.mockRestore()
  })

  it('刷新期间按钮显示 aria-busy 和 spinner 文案', async () => {
    const { queryClient } = renderDashboard()

    const refreshBtn = await screen.findByRole('button', { name: /刷新数据/ })

    let resolve!: () => void
    const spy = vi.spyOn(queryClient, 'invalidateQueries').mockImplementation(
      () => new Promise<void>((r) => { resolve = r }),
    )

    fireEvent.click(refreshBtn)

    const busyBtn = await screen.findByRole('button', { name: /刷新中/ })
    expect(busyBtn.getAttribute('aria-busy')).toBe('true')
    expect(busyBtn.hasAttribute('disabled')).toBe(true)

    resolve()
    await screen.findByRole('button', { name: /刷新数据/ })
    spy.mockRestore()
  })

  it('部分接口异常时渲染非阻塞错误提示条而非静默吞错 (IMP-H07)', async () => {
    mockApi.getOverview.mockRejectedValue(new Error('network error'))
    mockApi.getJobs.mockResolvedValue({ items: [] })
    mockApi.getAuditSummary.mockResolvedValue({ total: 0 })
    mockApi.getObservabilitySummary.mockResolvedValue({})
    mockApi.getReadinessStatus.mockResolvedValue({})
    mockApi.getGatewayLogs.mockResolvedValue({ items: [] })

    renderWithProviders(<DashboardPage />)

    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('部分概览数据加载失败')
    expect(screen.getByRole('button', { name: '重试加载' })).toBeTruthy()
  })
})

// ─────────────────────────────────────────────────────────
// W1: Jobs filter normalization (H-02)
// ─────────────────────────────────────────────────────────
describe('W1 H-02 — Jobs 筛选哨兵值归一化', () => {
  it('初始状态（空串）→ getJobs 收到 status: undefined（非空串泄漏）', async () => {
    mockApi.getJobs.mockResolvedValue({ items: [] })
    renderWithProviders(<JobsPage />)

    await waitFor(() => {
      expect(mockApi.getJobs).toHaveBeenCalled()
    })

    const callArgs = mockApi.getJobs.mock.calls[0][0]
    expect(callArgs.status).toBeUndefined()
    expect(callArgs.limit).toBe(20)
  })

  it('queryFn 归一化逻辑：__all__ 和空串均映射为 undefined', () => {
    expect(normalizeFilterValue('')).toBeUndefined()
    expect(normalizeFilterValue('__all__')).toBeUndefined()
    expect(normalizeFilterValue('queued')).toBe('queued')
    expect(normalizeFilterValue('failed')).toBe('failed')
  })
})

// ─────────────────────────────────────────────────────────
// W1: Bilibili filter normalization (H-02)
// ─────────────────────────────────────────────────────────
describe('W1 H-02 — Bilibili 轮询筛选哨兵值归一化', () => {
  it('初始状态（空串）→ getBilibiliVideos 收到 poll_enabled: undefined', async () => {
    mockApi.getBilibiliStatus.mockResolvedValue({})
    mockApi.getBilibiliVideos.mockResolvedValue({ items: [], total: 0 })
    mockApi.getBilibiliCredentials.mockResolvedValue({ items: [] })

    renderWithProviders(<BilibiliPage />)

    await waitFor(() => {
      expect(mockApi.getBilibiliVideos).toHaveBeenCalled()
    })

    const callArgs = mockApi.getBilibiliVideos.mock.calls[0][0]
    // 关键断言：poll_enabled 不得为 false（旧 bug：空串→false 泄漏）
    expect(callArgs.poll_enabled).toBeUndefined()
  })

  it('归一化逻辑：__all__/空串 → undefined；"true" → true；"false" → false', () => {
    expect(normalizeBooleanFilter('')).toBeUndefined()
    expect(normalizeBooleanFilter('__all__')).toBeUndefined()
    expect(normalizeBooleanFilter('true')).toBe(true)
    expect(normalizeBooleanFilter('false')).toBe(false)
  })
})

// ─────────────────────────────────────────────────────────
// W2: App-shell collapsed nav accessible names (H-03)
// ─────────────────────────────────────────────────────────
describe('W2 H-03 — App-shell 折叠导航保留可访问名', () => {
  function renderAppShell() {
    return renderWithProviders(
      <Routes>
        <Route element={<AppShell />}>
          <Route path="/" element={<div data-testid="page-content">内容</div>} />
        </Route>
      </Routes>,
    )
  }

  it('折叠后导航标签使用 md:sr-only（非 md:hidden），可访问性树保留', () => {
    renderAppShell()

    const collapseBtn = screen.getByRole('button', { name: '收起侧栏' })
    fireEvent.click(collapseBtn)

    const navLabels = screen.getAllByText(/仪表盘|任务管理|知识库/)
    for (const label of navLabels) {
      expect(label.className).toContain('md:sr-only')
      expect(label.className).not.toContain('md:hidden')
    }
  })

  it('展开状态导航标签不含 md:sr-only', () => {
    renderAppShell()

    const label = screen.getByText('仪表盘')
    expect(label.className).not.toContain('md:sr-only')
  })

  it('skip-link 存在且指向 #main-content', () => {
    const { container } = renderAppShell()
    const skipLink = container.querySelector('a[href="#main-content"]')
    expect(skipLink).toBeTruthy()
    expect(skipLink?.className).toContain('sr-only')
    expect(skipLink?.className).toContain('focus:not-sr-only')
    expect(skipLink?.textContent).toBe('跳到主要内容')
  })

  it('main 元素有 id="main-content" 和 tabIndex={-1}', () => {
    const { container } = renderAppShell()
    const main = container.querySelector('main#main-content')
    expect(main).toBeTruthy()
    expect(main?.getAttribute('tabindex')).toBe('-1')
  })
})

// ─────────────────────────────────────────────────────────
// W2: Memory delete AlertDialog confirmation (H-04)
// ─────────────────────────────────────────────────────────
describe('W2 H-04 — Memory 删除需 AlertDialog 确认', () => {
  function renderMemoryWithItems() {
    mockApi.getMemorySpaces.mockResolvedValue({
      items: [{ id: 1, space_key: 'op:alpha', space_type: 'operator', title: 'Alpha', updated_at: null }],
    })
    mockApi.getMemorySpaceItems.mockResolvedValue({
      items: [{ id: 101, space_id: 1, item_key: 'test-key', content_type: 'note', source: 'operator', content: '测试内容', updated_at: '2026-01-01T00:00:00Z' }],
    })
    mockApi.deleteMemoryItem.mockResolvedValue({})

    return renderWithProviders(<MemoryPage />)
  }

  it('点击删除按钮弹出 AlertDialog 确认弹窗（非直接删除）', async () => {
    const { container } = renderMemoryWithItems()

    await screen.findByText('op:alpha')

    const spaceTrigger = container.querySelector('#item-space')
    expect(spaceTrigger).toBeTruthy()
    fireEvent.click(spaceTrigger!)

    const option = await screen.findByRole('option', { name: /Alpha/ })
    fireEvent.click(option)

    await screen.findByText('test-key')

    const deleteBtn = screen.getByRole('button', { name: /删除/ })
    fireEvent.click(deleteBtn)

    await screen.findByText('删除记忆条目？')
    expect(screen.getByText(/将删除条目「test-key」/)).toBeTruthy()
    expect(screen.getByRole('button', { name: '确认删除' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '取消' })).toBeTruthy()
  })

  it('确认删除按钮带 destructive 样式类', async () => {
    const { container } = renderMemoryWithItems()

    await screen.findByText('op:alpha')

    const spaceTrigger = container.querySelector('#item-space')
    fireEvent.click(spaceTrigger!)

    const option = await screen.findByRole('option', { name: /Alpha/ })
    fireEvent.click(option)

    await screen.findByText('test-key')

    fireEvent.click(screen.getByRole('button', { name: /删除/ }))

    await screen.findByText('删除记忆条目？')

    const confirmBtn = screen.getByRole('button', { name: '确认删除' })
    expect(confirmBtn.className).toContain('bg-destructive')
    expect(confirmBtn.className).toContain('text-destructive-foreground')
  })
})

// ─────────────────────────────────────────────────────────
// W5: Checkbox with indeterminate support (L-03)
// ─────────────────────────────────────────────────────────
describe('W5 L-03 — Radix Checkbox + indeterminate', () => {
  it('checked 状态渲染 CheckIcon', () => {
    const { container } = render(<Checkbox checked={true} />)
    const root = container.querySelector('[data-slot="checkbox"]')
    expect(root).toBeTruthy()
    expect(root?.getAttribute('data-state')).toBe('checked')
    const svg = root?.querySelector('svg')
    expect(svg).toBeTruthy()
  })

  it('indeterminate 状态渲染 MinusIcon 且 data-state="indeterminate"', () => {
    const { container } = render(<Checkbox checked="indeterminate" />)
    const root = container.querySelector('[data-slot="checkbox"]')
    expect(root).toBeTruthy()
    expect(root?.getAttribute('data-state')).toBe('indeterminate')
    const svg = root?.querySelector('svg')
    expect(svg).toBeTruthy()
  })

  it('unchecked 状态 data-state="unchecked"', () => {
    const { container } = render(<Checkbox checked={false} />)
    const root = container.querySelector('[data-slot="checkbox"]')
    expect(root?.getAttribute('data-state')).toBe('unchecked')
  })

  it('focus-visible ring 样式类存在', () => {
    const { container } = render(<Checkbox />)
    const root = container.querySelector('[data-slot="checkbox"]')
    expect(root?.className).toContain('focus-visible:ring-[3px]')
    expect(root?.className).toContain('focus-visible:ring-ring')
  })

  it('disabled 态设置 disabled 属性', () => {
    const { container } = render(<Checkbox disabled />)
    const root = container.querySelector('[data-slot="checkbox"]')
    expect(root?.hasAttribute('disabled')).toBe(true)
    expect(root?.className).toContain('disabled:cursor-not-allowed')
  })
})
