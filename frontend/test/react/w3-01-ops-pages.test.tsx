import React from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { ThemeProvider } from '@/components/providers/theme-provider'
import { AuthProvider } from '@/components/providers/auth-provider'

const mockApi = vi.hoisted(() => ({
  getAuditSummary: vi.fn(),
  getAuditLogs: vi.fn(),
  exportAuditLogsCsv: vi.fn(),
  getGatewayLogs: vi.fn(),
  getDailyMetrics: vi.fn(),
}))

const mockToast = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  warning: vi.fn(),
}))

vi.mock('@/lib/admin-api', () => ({
  createAdminApi: () => mockApi,
  logoutAdminSession: vi.fn().mockResolvedValue({ ok: true }),
}))

vi.mock('sonner', () => ({
  toast: mockToast,
}))

import { AuditPage } from '@/pages/audit-page'
import { GatewayPage } from '@/pages/gateway-page'
import { DailyMetricsPage } from '@/pages/daily-metrics-page'

function renderPage(ui: React.ReactElement) {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  })
  return render(
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <AuthProvider>
          <MemoryRouter>{ui}</MemoryRouter>
        </AuthProvider>
      </ThemeProvider>
    </QueryClientProvider>,
  )
}

const originalScrollIntoView = Element.prototype.scrollIntoView

beforeEach(() => {
  vi.clearAllMocks()
  Element.prototype.scrollIntoView = vi.fn()
})

afterEach(() => {
  cleanup()
  Element.prototype.scrollIntoView = originalScrollIntoView
})

describe('W3-01 — AuditPage (审计日志)', () => {
  it('renders summary cards, top actions, filters by trace_id/action/ok, expands payload, and exports CSV', async () => {
    mockApi.getAuditSummary.mockResolvedValue({
      ok: true,
      days: 7,
      total: 42,
      ok_count: 39,
      failed_count: 3,
      totals: { audit_logs: 42 },
      by_action: { job_approve: 25, bilibili_poll: 17 },
      by_result: { ok: 39, failed: 3 },
    })
    mockApi.getAuditLogs.mockResolvedValue({
      ok: true,
      summary: { total: 2, returned: 2, limit: 100 },
      items: [
        {
          id: 101,
          action: 'job_approve',
          target_type: 'reply_job',
          target_id: 88,
          ok: true,
          status: 'published',
          trace_id: 'trace-alpha-001',
          detail: '审批发布成功',
          payload: { actor: 'ops-alice', trace_id: 'trace-alpha-001', note: 'manual-ok' },
          created_at: '2026-12-25T10:00:00.000Z',
        },
        {
          id: 102,
          action: 'bilibili_poll',
          target_type: 'bilibili_video',
          target_id: 9,
          ok: false,
          status: 'failed',
          trace_id: 'trace-beta-002',
          detail: 'upstream_timeout',
          payload: { operator: 'scheduler', trace_id: 'trace-beta-002' },
          created_at: '2026-12-25T11:00:00.000Z',
        },
      ],
    })
    mockApi.exportAuditLogsCsv.mockResolvedValue(undefined)

    const { container } = renderPage(<AuditPage />)

    // Summary KPI cards & top actions
    expect(await screen.findByRole('group', { name: '近 7 天审计总数: 42' })).toBeTruthy()
    expect(screen.getByRole('group', { name: '成功操作: 39' })).toBeTruthy()
    expect(screen.getByRole('group', { name: '失败操作: 3' })).toBeTruthy()
    expect(screen.getByText('ops-alice')).toBeTruthy()
    expect(screen.getByText('reply_job #88')).toBeTruthy()

    // Switch summary window -> calls getAuditSummary({ days: 14 })
    fireEvent.click(screen.getByRole('button', { name: '近 14 天摘要' }))
    await waitFor(() => {
      expect(mockApi.getAuditSummary).toHaveBeenCalledWith({ days: 14 })
    })

    // Expand row 101 to inspect JSON payload
    fireEvent.click(screen.getByRole('button', { name: '展开审计日志 101 详情' }))
    expect(await screen.findByText(/manual-ok/)).toBeTruthy()

    // Filter by trace_id + ok=false + action
    fireEvent.change(screen.getByLabelText('Trace ID'), { target: { value: 'trace-beta-002' } })
    fireEvent.change(screen.getByLabelText('操作类型'), { target: { value: 'bilibili_poll' } })
    const okTrigger = container.querySelector('#audit-ok-filter')
    expect(okTrigger).toBeTruthy()
    fireEvent.click(okTrigger!)
    fireEvent.click(await screen.findByRole('option', { name: '仅失败' }))
    fireEvent.click(screen.getByRole('button', { name: /应用筛选/ }))

    await waitFor(() => {
      expect(mockApi.getAuditLogs).toHaveBeenLastCalledWith({
        limit: 100,
        action: 'bilibili_poll',
        ok: false,
        trace_id: 'trace-beta-002',
      })
    })

    // Export CSV uses active filter params
    fireEvent.click(screen.getByRole('button', { name: /导出 CSV/ }))
    await waitFor(() => {
      expect(mockApi.exportAuditLogsCsv).toHaveBeenCalledWith({
        limit: 100,
        action: 'bilibili_poll',
        ok: false,
        trace_id: 'trace-beta-002',
      })
    })
    expect(mockToast.success).toHaveBeenCalledWith('审计日志 CSV 导出成功')
  })

  it('shows error banner with retry and humanized toast when CSV export fails', async () => {
    mockApi.getAuditSummary.mockResolvedValue({
      ok: true,
      days: 7,
      total: 0,
      ok_count: 0,
      failed_count: 0,
      totals: {},
      by_action: {},
      by_result: {},
    })
    mockApi.getAuditLogs.mockRejectedValueOnce(new Error('request_failed')).mockResolvedValueOnce({
      ok: true,
      summary: { total: 0, returned: 0, limit: 100 },
      items: [],
    })
    mockApi.exportAuditLogsCsv.mockRejectedValue(new Error('download_failed'))

    renderPage(<AuditPage />)

    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('审计日志列表加载失败')

    fireEvent.click(screen.getByRole('button', { name: '重试加载' }))
    expect(await screen.findByText('暂无审计日志')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: /导出 CSV/ }))
    await waitFor(() => {
      expect(mockToast.error).toHaveBeenCalledWith(
        expect.stringContaining('文件下载失败'),
        expect.objectContaining({ action: expect.objectContaining({ label: '重试' }) }),
      )
    })
  })
})

describe('W3-01 — GatewayPage (网关发布日志)', () => {
  it('renders KPI strip, filters by platform/status/keyword, and inspects expandable failure detail', async () => {
    mockApi.getGatewayLogs.mockResolvedValue({
      ok: true,
      total: 120,
      items: [
        {
          id: 1,
          platform: 'bilibili',
          canonical_comment_id: 'bilibili:c-pub-1',
          comment_id: 'c-pub-1',
          reply_hash: 'hash-pub-11112222',
          source: 'bilibili_native',
          status: 'published',
          published_at: '2026-12-25T10:00:00.000Z',
          failure_reason: null,
          created_at: '2026-12-25T09:59:50.000Z',
          reply_text: '你好呀，欢迎打卡！',
        },
        {
          id: 2,
          platform: 'qq',
          canonical_comment_id: 'qq:c-fail-2',
          comment_id: 'c-fail-2',
          reply_hash: 'hash-fail-33334444',
          source: 'qq_sidecar',
          status: 'failed',
          published_at: null,
          failure_reason: 'rate_limited',
          created_at: '2026-12-25T10:05:00.000Z',
          reply_text: '稍后再回复你~',
        },
        {
          id: 3,
          platform: 'bilibili',
          canonical_comment_id: 'bilibili:c-shadow-3',
          comment_id: 'c-shadow-3',
          reply_hash: 'hash-shadow-5555',
          source: 'bilibili_native',
          status: 'shadowbanned',
          published_at: '2026-12-25T10:10:00.000Z',
          failure_reason: 'shadowban_detected',
          created_at: '2026-12-25T10:09:50.000Z',
          reply_text: '隐身测试回复',
        },
      ],
    })

    const { container } = renderPage(<GatewayPage />)

    expect(await screen.findByRole('group', { name: '日志总计: 120' })).toBeTruthy()
    expect(screen.getByRole('group', { name: '已发布: 1' })).toBeTruthy()
    expect(screen.getByRole('group', { name: '发布失败: 1' })).toBeTruthy()
    expect(screen.getByRole('group', { name: '隐身 / 待处理: 1' })).toBeTruthy()
    expect(screen.getByText('隐身屏蔽')).toBeTruthy()

    // Expand failed row 2 to inspect reply_text and humanized failure reason
    fireEvent.click(screen.getByRole('button', { name: '展开网关日志 2 详情' }))
    expect(await screen.findByText('稍后再回复你~')).toBeTruthy()
    expect(screen.getByText(/请求过于频繁/)).toBeTruthy()

    // Filter by platform=qq
    const platformTrigger = container.querySelector('#gateway-platform-filter')
    fireEvent.click(platformTrigger!)
    fireEvent.click(await screen.findByRole('option', { name: /QQ/ }))

    await waitFor(() => {
      expect(screen.queryByText('c-pub-1')).toBeNull()
      expect(screen.getByText('c-fail-2')).toBeTruthy()
    })

    // Filter by keyword that matches nothing -> empty state + reset
    fireEvent.change(screen.getByLabelText('评论 ID / 哈希检索'), { target: { value: 'nonexistent-xyz' } })
    fireEvent.click(screen.getByRole('button', { name: /应用筛选/ }))
    expect(await screen.findByText('当前筛选条件下暂无网关日志')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: '重置筛选条件' }))
    expect(await screen.findByText('c-pub-1')).toBeTruthy()
  })
})

describe('W3-01 — DailyMetricsPage (每日指标趋势)', () => {
  it('renders aggregate KPIs, trend bars, daily table, switches window days, and toggles sort order', async () => {
    mockApi.getDailyMetrics.mockResolvedValue({
      ok: true,
      days: 7,
      totals: { published: 15, failed: 3 },
      items: [
        {
          date: '2026-12-23',
          comments: 10,
          comment_count: 10,
          jobs: 8,
          job_count: 8,
          queued: 0,
          published: 6,
          published_count: 6,
          manual_queue: 1,
          blocked: 0,
          failed: 1,
          failed_count: 1,
          dedupe_skipped: 0,
          skipped: 0,
          skipped_count: 0,
          status_breakdown: { published: 6, manual_queue: 1, failed: 1 },
          total: 8,
        },
        {
          date: '2026-12-24',
          comments: 20,
          comment_count: 20,
          jobs: 12,
          job_count: 12,
          queued: 0,
          published: 9,
          published_count: 9,
          manual_queue: 0,
          blocked: 1,
          failed: 2,
          failed_count: 2,
          dedupe_skipped: 0,
          skipped: 0,
          skipped_count: 0,
          status_breakdown: { published: 9, blocked: 1, failed: 2 },
          total: 12,
        },
      ],
    })

    renderPage(<DailyMetricsPage />)

    // Aggregates: comments=30, jobs=20, published=15 (75.0%), failed=3, skipped=1
    expect(await screen.findByRole('group', { name: '评论总数: 30' })).toBeTruthy()
    expect(screen.getByRole('group', { name: '任务总数: 20' })).toBeTruthy()
    expect(screen.getByRole('group', { name: '已发布数: 15' })).toBeTruthy()
    expect(screen.getByRole('group', { name: '发布成功率: 75.0%' })).toBeTruthy()
    expect(screen.getByRole('group', { name: '失败数: 3' })).toBeTruthy()
    expect(screen.getByText('周期合计')).toBeTruthy()

    // Switch window to 30 days
    fireEvent.click(screen.getByRole('button', { name: '近 30 天' }))
    await waitFor(() => {
      expect(mockApi.getDailyMetrics).toHaveBeenCalledWith({ days: 30 })
    })

    // Toggle table sort order
    const sortBtn = await screen.findByRole('button', { name: /最新日期优先/ })
    fireEvent.click(sortBtn)
    expect(screen.getByRole('button', { name: /最早日期优先/ })).toBeTruthy()
  })

  it('renders empty state with 30-day switch CTA when window has no records', async () => {
    mockApi.getDailyMetrics.mockResolvedValue({ ok: true, days: 7, totals: {}, items: [] })
    renderPage(<DailyMetricsPage />)

    expect(await screen.findByText('近 7 天暂无按日指标记录')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '切换到近 30 天' }))
    await waitFor(() => {
      expect(mockApi.getDailyMetrics).toHaveBeenCalledWith({ days: 30 })
    })
  })
})
