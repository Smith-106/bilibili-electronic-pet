import React from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, renderHook } from '@testing-library/react'
import { createAdminApi, logoutAdminSession } from '@/lib/admin-api'
import { downloadFile, requestJson } from '@/lib/api-client'
import { AuthProvider, getApiKey, getSessionToken, useAuth } from '@/components/providers/auth-provider'

describe('IMP-C01 — admin-api route contract & api-client / auth-provider coverage', () => {
  const fetchMock = vi.fn()

  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock)
    fetchMock.mockReset()
    sessionStorage.clear()
  })

  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('aligns all 6 active admin-api routes with backend-ts routes', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      statusText: 'OK',
      json: async () => ({ ok: true, items: [] }),
    })

    const api = createAdminApi()

    // 1. toggleBilibiliVideoPoll: POST /api/admin/bilibili/videos/:videoId/toggle-poll
    await api.toggleBilibiliVideoPoll(42)
    expect(fetchMock).toHaveBeenLastCalledWith(
      '/api/admin/bilibili/videos/42/toggle-poll',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({}),
      }),
    )

    await api.toggleBilibiliVideoPoll(42, false)
    expect(fetchMock).toHaveBeenLastCalledWith(
      '/api/admin/bilibili/videos/42/toggle-poll',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ poll_enabled: false }),
      }),
    )

    // 2. updateRoleCard: POST /api/admin/role-cards/:card_key
    await api.updateRoleCard('doro', { name: 'Doro' })
    expect(fetchMock).toHaveBeenLastCalledWith(
      '/api/admin/role-cards/doro',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ name: 'Doro' }),
      }),
    )

    // 3. batchApprove & batchRetry: POST /api/jobs/approve-batch & /api/jobs/retry-batch
    await api.batchApprove(['1', '2'])
    expect(fetchMock).toHaveBeenLastCalledWith(
      '/api/jobs/approve-batch',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ job_ids: ['1', '2'] }),
      }),
    )

    await api.batchRetry(['3'])
    expect(fetchMock).toHaveBeenLastCalledWith(
      '/api/jobs/retry-batch',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ job_ids: ['3'] }),
      }),
    )

    // 4. getMemorySpaceItems: GET /api/admin/memory/items?space_id=...
    await api.getMemorySpaceItems(7)
    expect(fetchMock).toHaveBeenLastCalledWith(
      '/api/admin/memory/items?space_id=7',
      expect.any(Object),
    )

    // 4b. deleteMemoryItem: DELETE /api/admin/memory/items/:itemId?space_id=... (ISS-004)
    await api.deleteMemoryItem(7, 42)
    expect(fetchMock).toHaveBeenLastCalledWith(
      '/api/admin/memory/items/42?space_id=7',
      expect.objectContaining({ method: 'DELETE' }),
    )

    // 5. exportJobsCsv: GET /export/jobs.csv via downloadFile (not JSON POST)
    vi.useFakeTimers()
    const createObjectUrlSpy = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:jobs-csv')
    const revokeObjectUrlSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      blob: async () => new Blob(['id,status\n1,published\n'], { type: 'text/csv' }),
    })

    await api.exportJobsCsv({ status: 'failed', limit: 20 })
    expect(fetchMock).toHaveBeenLastCalledWith(
      '/export/jobs.csv?status=failed&limit=20',
      expect.any(Object),
    )
    expect(createObjectUrlSpy).toHaveBeenCalledTimes(1)
    expect(clickSpy).toHaveBeenCalledTimes(1)
    // Deferred revokeObjectURL so browser does not abort download before starting
    expect(revokeObjectUrlSpy).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1000)
    expect(revokeObjectUrlSpy).toHaveBeenCalledWith('blob:jobs-csv')
    vi.useRealTimers()

    // 6. Empty-body POST routes send '{}' with JSON content-type, plus logoutAdminSession
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      statusText: 'OK',
      json: async () => ({ ok: true }),
    })

    const expectEmptyJsonPost = (expectedUrl: string) => {
      const lastCall = fetchMock.mock.calls.at(-1) as [string, RequestInit] | undefined
      expect(lastCall?.[0]).toBe(expectedUrl)
      expect(lastCall?.[1]?.method).toBe('POST')
      expect(lastCall?.[1]?.body).toBe('{}')
      const headers = new Headers(lastCall?.[1]?.headers)
      expect(headers.get('Content-Type')).toBe('application/json')
    }

    await api.approveJob(9)
    expectEmptyJsonPost('/api/jobs/9/approve')

    await api.activateRoleCard('doro')
    expectEmptyJsonPost('/api/admin/role-cards/doro/activate')

    await api.disableRoleCard('doro')
    expectEmptyJsonPost('/api/admin/role-cards/doro/disable')

    await api.triggerBilibiliPoll()
    expectEmptyJsonPost('/api/admin/bilibili/poll')

    await api.syncBilibiliVideo(12)
    expectEmptyJsonPost('/api/admin/bilibili/videos/12/sync')

    await api.activateBilibiliCredential(3)
    expectEmptyJsonPost('/api/admin/bilibili/credentials/3/activate')

    await logoutAdminSession()
    expectEmptyJsonPost('/api/admin/session/logout')
  })

  it('sanitizes non-2xx errors in requestJson and fails cleanly in downloadFile', async () => {
    fetchMock.mockResolvedValueOnce({
      ok: false,
      status: 500,
      statusText: 'Internal Server Error',
      json: async () => ({ detail: 'Prisma stack: secret table' }),
    })
    await expect(requestJson('/api/admin/overview')).rejects.toThrow('request_failed')

    fetchMock.mockResolvedValueOnce({
      ok: false,
      status: 400,
      statusText: 'Bad Request',
      json: async () => ({ detail: 'invalid_bvid_format' }),
    })
    await expect(requestJson('/api/admin/bilibili/videos')).rejects.toThrow('invalid_bvid_format')

    fetchMock.mockResolvedValueOnce({ ok: false, status: 502 })
    await expect(downloadFile('/export/jobs.csv', 'jobs.csv')).rejects.toThrow('download_failed')
  })

  it('handles session login, strict legacy fallback (404/405 only), and logout in AuthProvider', async () => {
    const onLogout = vi.fn()
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <AuthProvider onLogout={onLogout}>{children}</AuthProvider>
    )
    const { result } = renderHook(() => useAuth(), { wrapper })

    // 1. Throws immediately on 401 / 429 / 503 without falling back to legacy /api/admin/overview
    for (const status of [401, 429, 503]) {
      fetchMock.mockReset()
      fetchMock.mockResolvedValueOnce({
        ok: false,
        status,
        statusText: 'Error',
        json: async () => ({ detail: `err_${status}` }),
      })
      await expect(
        act(async () => {
          await result.current.login('bad-key')
        }),
      ).rejects.toThrow()
      expect(fetchMock).toHaveBeenCalledTimes(1)
      expect(fetchMock).toHaveBeenLastCalledWith('/api/admin/session/login', expect.any(Object))
      expect(result.current.isAuthenticated).toBe(false)
      expect(getApiKey()).toBe('')
    }

    // 2. Falls back to legacy API-key mode ONLY on 404 or 405
    fetchMock.mockReset()
    fetchMock
      .mockResolvedValueOnce({
        ok: false,
        status: 404,
        statusText: 'Not Found',
        json: async () => ({ detail: 'not_found' }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        statusText: 'OK',
        json: async () => ({ ok: true }),
      })

    await act(async () => {
      await result.current.login('legacy-secret')
    })
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(result.current.isAuthenticated).toBe(true)
    expect(getApiKey()).toBe('legacy-secret')

    // Logout calls /api/admin/session/logout (fire-and-forget safe), clears credentials & triggers onLogout
    fetchMock.mockRejectedValueOnce(new Error('offline'))
    act(() => {
      result.current.logout()
    })
    expect(result.current.isAuthenticated).toBe(false)
    expect(getApiKey()).toBe('')
    expect(onLogout).toHaveBeenCalledTimes(1)

    // 3. Normal session login & logout
    fetchMock.mockReset()
    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      statusText: 'OK',
      json: async () => ({ session_token: 'signed.token' }),
    })

    await act(async () => {
      await result.current.login('secret-key')
    })
    expect(result.current.isAuthenticated).toBe(true)
    expect(getSessionToken()).toBe('signed.token')
    expect(getApiKey()).toBe('')

    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      statusText: 'OK',
      json: async () => ({ ok: true }),
    })
    act(() => {
      result.current.logout()
    })
    expect(result.current.isAuthenticated).toBe(false)
    expect(getSessionToken()).toBe('')
    expect(fetchMock).toHaveBeenLastCalledWith(
      '/api/admin/session/logout',
      expect.objectContaining({ method: 'POST', body: '{}' }),
    )
  })
})
