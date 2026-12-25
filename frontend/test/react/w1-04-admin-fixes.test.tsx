import React from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { ThemeProvider } from '@/components/providers/theme-provider'
import { AUTH_EXPIRED_EVENT, AuthProvider } from '@/components/providers/auth-provider'
import { downloadFile, requestJson, type ApiRequestError } from '@/lib/api-client'
import { createAppQueryClient } from '@/main'

function makeApiError(message: string, status: number): ApiRequestError {
  const err: ApiRequestError = new Error(message)
  err.status = status
  return err
}

const mockApi = vi.hoisted(() => ({
  getRoleCards: vi.fn(),
  createRoleCard: vi.fn(),
  updateRoleCard: vi.fn(),
  activateRoleCard: vi.fn(),
  disableRoleCard: vi.fn(),
  getJobs: vi.fn(),
  approveJob: vi.fn(),
  retryJob: vi.fn(),
  batchApprove: vi.fn(),
  batchRetry: vi.fn(),
  exportJobsCsv: vi.fn(),
  getBilibiliStatus: vi.fn(),
  getBilibiliVideos: vi.fn(),
  getBilibiliCredentials: vi.fn(),
  addBilibiliVideo: vi.fn(),
  toggleBilibiliVideoPoll: vi.fn(),
  syncBilibiliVideo: vi.fn(),
  deleteBilibiliVideo: vi.fn(),
  triggerBilibiliPoll: vi.fn(),
  addBilibiliCredential: vi.fn(),
  activateBilibiliCredential: vi.fn(),
  deleteBilibiliCredential: vi.fn(),
  getPlatformConnections: vi.fn(),
  setPlatformConnectionControl: vi.fn(),
  getOverview: vi.fn(),
  getAuditSummary: vi.fn(),
  getObservabilitySummary: vi.fn(),
  getReadinessStatus: vi.fn(),
  getGatewayLogs: vi.fn(),
  getPetOverview: vi.fn(),
  recordPetAction: vi.fn(),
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

import { RoleCardsPage } from '@/pages/role-cards-page'
import { JobsPage } from '@/pages/jobs-page'
import { BilibiliPage } from '@/pages/bilibili-page'
import { ConnectionsPage } from '@/pages/connections-page'
import { DashboardPage } from '@/pages/dashboard-page'
import { PetCorePage } from '@/pages/pet-core-page'

function renderPage(ui: React.ReactElement, initialEntries: string[] = ['/']) {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  })
  return {
    queryClient,
    ...render(
      <QueryClientProvider client={queryClient}>
        <ThemeProvider>
          <AuthProvider>
            <MemoryRouter initialEntries={initialEntries}>{ui}</MemoryRouter>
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
  Element.prototype.scrollIntoView = vi.fn()
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  Element.prototype.scrollIntoView = originalScrollIntoView
})

describe('W1-04 — api-client timeout, signal composition & main.tsx 401 cache handling', () => {
  it('enforces request timeout and supports caller AbortSignal in requestJson', async () => {
    const fetchMock = vi.fn(
      (_url: string, init?: RequestInit) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('Aborted', 'AbortError'))
          })
        }),
    )
    vi.stubGlobal('fetch', fetchMock)

    await expect(requestJson('/api/admin/overview', { timeoutMs: 25 })).rejects.toThrow('request_timeout')

    const externalController = new AbortController()
    const pending = requestJson('/api/admin/overview', {
      timeoutMs: 10_000,
      signal: externalController.signal,
    })
    externalController.abort()
    await expect(pending).rejects.toThrow()
  })

  it('triggers AUTH_EXPIRED_EVENT on 401 in downloadFile', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: false, status: 401 })
    vi.stubGlobal('fetch', fetchMock)
    const expiredSpy = vi.fn()
    window.addEventListener(AUTH_EXPIRED_EVENT, expiredSpy)

    await expect(downloadFile('/export/jobs.csv', 'jobs.csv')).rejects.toThrow('download_failed')
    expect(expiredSpy).toHaveBeenCalledTimes(1)

    window.removeEventListener(AUTH_EXPIRED_EVENT, expiredSpy)
  })

  it('handles 401 in both QueryCache and MutationCache and skips 4xx query retries', async () => {
    const client = createAppQueryClient()
    const expiredSpy = vi.fn()
    window.addEventListener(AUTH_EXPIRED_EVENT, expiredSpy)

    client.setQueryData(['cached-item'], { ok: true })
    const clearSpy = vi.spyOn(client, 'clear')

    // Trigger QueryCache 401
    await expect(
      client.fetchQuery({
        queryKey: ['q-401'],
        queryFn: async () => {
          throw makeApiError('unauthorized', 401)
        },
        retry: false,
      }),
    ).rejects.toThrow('unauthorized')

    expect(expiredSpy).toHaveBeenCalledTimes(1)
    expect(clearSpy).toHaveBeenCalledTimes(1)
    expect(mockToast.error).toHaveBeenCalledWith('登录状态已失效，请重新登录', { id: 'auth-expired' })

    // Trigger MutationCache 401
    const mutation = client.getMutationCache().build(client, {
      mutationFn: async () => {
        throw makeApiError('unauthorized', 401)
      },
    })
    await expect(mutation.execute(undefined)).rejects.toThrow('unauthorized')

    expect(expiredSpy).toHaveBeenCalledTimes(2)
    expect(clearSpy).toHaveBeenCalledTimes(2)

    // Verify retry skips 4xx and allows 1 retry on 5xx
    const retryFn = client.getDefaultOptions().queries?.retry
    expect(typeof retryFn).toBe('function')
    if (typeof retryFn === 'function') {
      expect(retryFn(0, makeApiError('bad_request', 400))).toBe(false)
      expect(retryFn(0, makeApiError('unauthorized', 401))).toBe(false)
      expect(retryFn(0, makeApiError('server_error', 500))).toBe(true)
      expect(retryFn(1, makeApiError('server_error', 500))).toBe(false)
    }

    window.removeEventListener(AUTH_EXPIRED_EVENT, expiredSpy)
  })
})

describe('W1-04 — RoleCardsPage activation & multi-line JSON tone editor', () => {
  it('allows activating an enabled inactive card and validates multi-line JSON tone', async () => {
    mockApi.getRoleCards.mockResolvedValue({
      items: [
        {
          key: 'doro',
          name: 'Doro',
          description: '活跃角色',
          system_prompt: 'be helpful',
          tone: { core_traits: ['warm'] },
          enabled: true,
          is_active: false,
        },
      ],
    })
    mockApi.activateRoleCard.mockResolvedValue({ ok: true })
    mockApi.updateRoleCard.mockResolvedValue({ ok: true })

    const { container } = renderPage(<RoleCardsPage />)

    // Tone editor is a multi-line Textarea (not Input)
    const toneField = (await screen.findByLabelText(/Tone/)) as HTMLTextAreaElement
    expect(toneField.tagName).toBe('TEXTAREA')

    // Select the enabled inactive card
    const trigger = container.querySelector('#role-card-select')
    expect(trigger).toBeTruthy()
    fireEvent.click(trigger!)
    const option = await screen.findByRole('option', { name: /Doro/ })
    fireEvent.click(option)

    // Activate button must be visible even though enabled === true (because is_active === false)
    const activateBtn = await screen.findByRole('button', { name: '激活' })
    fireEvent.click(activateBtn)
    await waitFor(() => {
      expect(mockApi.activateRoleCard).toHaveBeenCalledWith('doro')
    })

    // Malformed JSON tone blocks save with inline alert + warning toast
    fireEvent.change(toneField, { target: { value: '{"core_traits": [' } })
    expect(screen.getByRole('alert').textContent).toContain('JSON 格式无效')

    fireEvent.click(screen.getByRole('button', { name: '保存角色卡' }))
    expect(mockApi.updateRoleCard).not.toHaveBeenCalled()
    expect(mockToast.warning).toHaveBeenCalled()

    // Valid JSON tone submits parsed object
    fireEvent.change(toneField, { target: { value: '{\n  "core_traits": ["calm", "witty"]\n}' } })
    fireEvent.click(screen.getByRole('button', { name: '保存角色卡' }))
    await waitFor(() => {
      expect(mockApi.updateRoleCard).toHaveBeenCalledWith(
        'doro',
        expect.objectContaining({
          tone: { core_traits: ['calm', 'witty'] },
        }),
      )
    })
  })
})

describe('W1-04 — JobsPage ghost status removal & batch partial-failure handling', () => {
  it('omits ghost approved status and warns on batch partial failure', async () => {
    mockApi.getJobs.mockResolvedValue({
      items: [
        { id: 'job-0001', status: 'pending_review', comment_text: 'c1', reply_text: 'r1' },
        { id: 'job-0002', status: 'pending_review', comment_text: 'c2', reply_text: 'r2' },
      ],
    })
    mockApi.batchApprove.mockResolvedValue({
      ok: false,
      summary: { total: 2, success: 1, failed: 1 },
      results: [
        { job_id: 'job-0001', ok: true },
        { job_id: 'job-0002', ok: false, error: 'already_published' },
      ],
    })
    mockApi.batchRetry.mockResolvedValue({
      ok: false,
      summary: { total: 1, success: 0, failed: 1 },
      results: [{ job_id: 'job-0002', ok: false, error: 'upstream_down' }],
    })

    renderPage(<JobsPage />)

    await screen.findByText('c1')
    expect(screen.queryByRole('button', { name: '已审批' })).toBeNull()

    // Select all 2 items
    fireEvent.click(screen.getByRole('checkbox', { name: '全选当前页任务' }))
    fireEvent.click(screen.getByRole('button', { name: /批量审批/ }))

    await waitFor(() => {
      expect(mockToast.warning).toHaveBeenCalledWith(expect.stringContaining('部分失败'))
    })
    expect(mockToast.success).not.toHaveBeenCalled()
    // Failed item job-0002 remains selected
    expect(screen.getByText('已选 1 项')).toBeTruthy()

    // Retry remaining failed item -> 100% failed surfaces toast.error
    fireEvent.click(screen.getByRole('button', { name: /批量重试/ }))
    await waitFor(() => {
      expect(mockToast.error).toHaveBeenCalledWith(expect.stringContaining('全部失败'))
    })
  })
})

describe('W1-04 — BilibiliPage timezone, cookie prefix, diagnostics & last-page delete pagination', () => {
  it('renders blocking_reasons, last_poll_error, masked buvid3, strips Cookie: prefix & sends ISO UTC expires_at', async () => {
    mockApi.getBilibiliStatus.mockResolvedValue({
      enabled: true,
      polling_enabled: false,
      publish_enabled: false,
      video_count: 1,
      diagnostics: {
        ready: false,
        blocking_reasons: ['credential_missing', 'polling_disabled'],
        checks: { credential_active: { passed: false, reason: 'no active credential' } },
      },
    })
    mockApi.getBilibiliVideos.mockResolvedValue({
      total: 1,
      items: [
        {
          id: 'v1',
          bvid: 'BV1xx411c7mD',
          title: '测试视频',
          poll_enabled: true,
          last_poll_status: 'error',
          last_poll_error: 'upstream_rate_limited',
        },
      ],
    })
    mockApi.getBilibiliCredentials.mockResolvedValue({
      items: [
        {
          id: 'c1',
          name: '主账号',
          is_active: true,
          buvid3: 'ABCDEF1234567890XYZ',
          has_sessdata: true,
          has_bili_jct: true,
        },
      ],
    })
    mockApi.addBilibiliCredential.mockResolvedValue({ ok: true })

    renderPage(<BilibiliPage />)

    await screen.findByText('credential_missing')
    expect(screen.getByText('polling_disabled')).toBeTruthy()
    expect(screen.getByText(/upstream_rate_limited/)).toBeTruthy()
    expect(screen.getByText(/buvid3: ABCDEF12\.\.\./)).toBeTruthy()

    // Paste full browser Cookie: header into SESSDATA field
    const sessdataInput = screen.getByLabelText('SESSDATA') as HTMLInputElement
    fireEvent.paste(sessdataInput, {
      clipboardData: {
        getData: () => 'Cookie: SESSDATA=sess_val_1; bili_jct=jct_val_2; buvid3=buvid_val_3',
      },
    })
    expect(sessdataInput.value).toBe('sess_val_1')
    expect((screen.getByLabelText('bili_jct') as HTMLInputElement).value).toBe('jct_val_2')
    expect((screen.getByLabelText('buvid3') as HTMLInputElement).value).toBe('buvid_val_3')

    // Fill name & local datetime expires_at -> submits strict ISO UTC string
    const localDateTime = '2026-06-15T12:30'
    fireEvent.change(screen.getByLabelText('名称'), { target: { value: '测试凭证' } })
    fireEvent.change(screen.getByLabelText('过期时间'), { target: { value: localDateTime } })
    fireEvent.click(screen.getByRole('button', { name: '添加凭证' }))

    await waitFor(() => {
      expect(mockApi.addBilibiliCredential).toHaveBeenCalledWith(
        expect.objectContaining({
          name: '测试凭证',
          sessdata: 'sess_val_1',
          bili_jct: 'jct_val_2',
          buvid3: 'buvid_val_3',
          expires_at: new Date(localDateTime).toISOString(),
        }),
      )
    })
  })

  it('decrements video page offset when deleting the only item on page 2', async () => {
    const page1Items = Array.from({ length: 10 }, (_, idx) => ({
      id: `v${idx + 1}`,
      bvid: `BV1xx411c7m${idx}`,
      title: `视频 ${idx + 1}`,
      poll_enabled: true,
    }))
    let deletedV11 = false

    mockApi.getBilibiliStatus.mockResolvedValue({ enabled: true, diagnostics: { ready: true } })
    mockApi.getBilibiliCredentials.mockResolvedValue({ items: [] })
    mockApi.deleteBilibiliVideo.mockImplementation(async () => {
      deletedV11 = true
      return { ok: true }
    })
    mockApi.getBilibiliVideos.mockImplementation(async ({ offset = 0 }: { offset?: number }) => {
      if (offset === 10) {
        return deletedV11
          ? { total: 10, items: [] }
          : { total: 11, items: [{ id: 'v11', bvid: 'BV1LASTPAGE1', title: '末页唯一视频', poll_enabled: true }] }
      }
      return { total: deletedV11 ? 10 : 11, items: page1Items }
    })

    renderPage(<BilibiliPage />)

    await screen.findByText('视频 1')
    fireEvent.click(screen.getByRole('button', { name: '下一页' }))
    await screen.findByText('末页唯一视频')

    // Click delete on the sole item on page 2
    fireEvent.click(screen.getByRole('button', { name: /删除视频 BV1LASTPAGE1/ }))
    fireEvent.click(await screen.findByRole('button', { name: '确认删除' }))

    await waitFor(() => {
      expect(mockApi.deleteBilibiliVideo).toHaveBeenCalledWith('v11')
    })
    // Should step back to page 1 (offset: 0) instead of staying stuck on an empty page 2
    await screen.findByText('视频 1')
    expect(mockApi.getBilibiliVideos).toHaveBeenLastCalledWith(
      expect.objectContaining({ offset: 0 }),
    )
  })
})

describe('W1-04 — ConnectionsPage status, lastError & unconfigured toggle guard', () => {
  it('renders connection status and lastError, and disables enable toggle when unconfigured', async () => {
    mockApi.getPlatformConnections.mockResolvedValue({
      items: [
        {
          platform: 'bilibili',
          enabled: true,
          status: 'degraded',
          configured: true,
          lastError: 'rate_limit_exceeded',
        },
        {
          platform: 'qq',
          enabled: false,
          status: 'disconnected',
          configured: false,
          lastError: null,
        },
      ],
    })

    renderPage(<ConnectionsPage />)

    await screen.findByText('bilibili')
    expect(screen.getByText('降级')).toBeTruthy()
    expect(screen.getByText('rate_limit_exceeded')).toBeTruthy()
    expect(screen.getByText('未连接')).toBeTruthy()
    expect(screen.getByText('未配置')).toBeTruthy()

    const qqToggle = screen.getByRole('button', { name: '开启平台 qq 连接' }) as HTMLButtonElement
    expect(qqToggle.disabled).toBe(true)

    const biliToggle = screen.getByRole('button', { name: '关闭平台 bilibili 连接' }) as HTMLButtonElement
    expect(biliToggle.disabled).toBe(false)
  })
})

describe('W1-04 — DashboardPage unique keys, scoped invalidation & gatewayLogs total', () => {
  it('avoids duplicate publish-mode keys, scopes invalidation, and renders explicit gatewayLogs.total', async () => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    mockApi.getOverview.mockResolvedValue({ total_comments: 10, total_jobs: 5 })
    mockApi.getJobs.mockResolvedValue({ items: [] })
    mockApi.getAuditSummary.mockResolvedValue({ total: 1 })
    mockApi.getObservabilitySummary.mockResolvedValue({ ok: true, summary: { latency_ms: 42 } })
    mockApi.getReadinessStatus.mockResolvedValue({
      publish: { mode: 'review' },
      effective_publish_mode: 'dry_run',
      foundation_ready: true,
    })
    mockApi.getGatewayLogs.mockResolvedValue({
      items: Array.from({ length: 20 }, (_, i) => ({ id: i + 1 })),
      total: 150,
    })

    const { queryClient } = renderPage(<DashboardPage />)

    await screen.findByRole('group', { name: '网关事件: 150' })

    // Verify scoped invalidation predicate does NOT invalidate unrelated query keys
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries').mockResolvedValue()
    fireEvent.click(screen.getByRole('button', { name: /刷新数据/ }))
    await waitFor(() => {
      expect(invalidateSpy).toHaveBeenCalledTimes(1)
    })
    const filterArg = invalidateSpy.mock.calls[0][0] as {
      predicate?: (query: { queryKey: readonly unknown[] }) => boolean
    }
    expect(typeof filterArg?.predicate).toBe('function')
    expect(filterArg.predicate?.({ queryKey: ['overview'] })).toBe(true)
    expect(filterArg.predicate?.({ queryKey: ['gatewayLogs', { limit: 20 }] })).toBe(true)
    expect(filterArg.predicate?.({ queryKey: ['role-cards'] })).toBe(false)

    // Switch to signals tab -> both publish mode entries render without React duplicate-key warning
    const signalsTab = screen.getByRole('tab', { name: '系统信号' })
    fireEvent.mouseDown(signalsTab, { button: 0 })
    fireEvent.click(signalsTab)
    await screen.findByText('配置发布模式')
    expect(screen.getByText('生效发布模式')).toBeTruthy()
    const duplicateKeyCalls = consoleErrorSpy.mock.calls.filter((args) =>
      args.some((arg) => typeof arg === 'string' && arg.includes('same key')),
    )
    expect(duplicateKeyCalls).toHaveLength(0)
  })

  it('displays 20+ when gatewayLogs omits total at page limit 20', async () => {
    mockApi.getOverview.mockResolvedValue({})
    mockApi.getJobs.mockResolvedValue({ items: [] })
    mockApi.getAuditSummary.mockResolvedValue({})
    mockApi.getObservabilitySummary.mockResolvedValue({})
    mockApi.getReadinessStatus.mockResolvedValue({})
    mockApi.getGatewayLogs.mockResolvedValue({
      items: Array.from({ length: 20 }, (_, i) => ({ id: i + 1 })),
    })

    renderPage(<DashboardPage />)

    await screen.findByRole('group', { name: '网关事件: 20+' })
  })
})

describe('W1-04 — PetCorePage non-idempotent mutation guard & consistent isPending state', () => {
  it('disables all action buttons while pending and disables auto-retry on failure', async () => {
    mockApi.getPetOverview.mockResolvedValue({
      item: {
        snapshot: { relationship: { level: 'Warm' }, progress: { progressLabel: 'Lv.2' } },
        companion: { petName: 'Mochi', loopMode: 'Live' },
      },
    })

    let rejectAction!: (err: Error) => void
    mockApi.recordPetAction.mockImplementation(
      () =>
        new Promise((_resolve, reject) => {
          rejectAction = reject
        }),
    )

    renderPage(<PetCorePage />)

    const noteInput = (await screen.findByLabelText('动作备注')) as HTMLTextAreaElement
    fireEvent.change(noteInput, { target: { value: 'gentle pat' } })

    const patBtn = screen.getByRole('button', { name: '摸摸' }) as HTMLButtonElement
    const feedBtn = screen.getByRole('button', { name: '喂食' }) as HTMLButtonElement
    const wakeBtn = screen.getByRole('button', { name: '唤醒' }) as HTMLButtonElement

    fireEvent.click(patBtn)

    await waitFor(() => {
      expect(patBtn.disabled).toBe(true)
      expect(feedBtn.disabled).toBe(true)
      expect(wakeBtn.disabled).toBe(true)
      expect(noteInput.disabled).toBe(true)
    })

    // Rapid second click cannot trigger duplicate submission
    fireEvent.click(patBtn)
    expect(mockApi.recordPetAction).toHaveBeenCalledTimes(1)

    // Reject action -> no auto-retry, draft preserved, error toast has no retry action
    rejectAction(new Error('timeout'))

    await waitFor(() => {
      expect(mockToast.error).toHaveBeenCalledTimes(1)
    })
    expect(mockApi.recordPetAction).toHaveBeenCalledTimes(1)
    expect(noteInput.value).toBe('gentle pat')
    const toastOptions = mockToast.error.mock.calls[0][1] as { action?: unknown } | undefined
    expect(toastOptions?.action).toBeUndefined()
  })
})
