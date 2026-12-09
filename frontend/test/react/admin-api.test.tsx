import React from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, renderHook } from '@testing-library/react'
import { createAdminApi } from '@/lib/admin-api'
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
    expect(revokeObjectUrlSpy).toHaveBeenCalledWith('blob:jobs-csv')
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

  it('handles session login, legacy fallback, and logout in AuthProvider', async () => {
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <AuthProvider>{children}</AuthProvider>
    )
    const { result } = renderHook(() => useAuth(), { wrapper })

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

    act(() => {
      result.current.logout()
    })
    expect(result.current.isAuthenticated).toBe(false)
    expect(getSessionToken()).toBe('')
  })
})
