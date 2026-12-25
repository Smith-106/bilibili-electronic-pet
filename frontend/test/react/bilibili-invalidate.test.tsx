import React from 'react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { ThemeProvider } from '../../src/components/providers/theme-provider'
import { AuthProvider } from '../../src/components/providers/auth-provider'

const mockApi = vi.hoisted(() => ({
  getBilibiliStatus: vi.fn(),
  getBilibiliVideos: vi.fn(),
  getBilibiliCredentials: vi.fn(),
  addBilibiliVideo: vi.fn(),
}))

vi.mock('@/lib/admin-api', () => ({
  createAdminApi: () => mockApi,
  logoutAdminSession: vi.fn().mockResolvedValue({ ok: true }),
}))

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() },
}))

import { BilibiliPage } from '../../src/pages/bilibili-page'

describe('IMP-H06 — BilibiliPage invalidateAll', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockApi.getBilibiliStatus.mockResolvedValue({ enabled: true, configured: true })
    mockApi.getBilibiliVideos.mockResolvedValue({ items: [], total: 0 })
    mockApi.getBilibiliCredentials.mockResolvedValue({ items: [] })
    mockApi.addBilibiliVideo.mockResolvedValue({ ok: true })
    Element.prototype.scrollIntoView = vi.fn()
  })

  it('invalidates bili-status, bili-videos, and bili-creds individually instead of a 3-element tuple', async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    })
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries')

    render(
      <QueryClientProvider client={queryClient}>
        <ThemeProvider>
          <AuthProvider>
            <MemoryRouter>
              <BilibiliPage />
            </MemoryRouter>
          </AuthProvider>
        </ThemeProvider>
      </QueryClientProvider>,
    )

    const refreshButton = await screen.findByRole('button', { name: /刷新状态/ })
    fireEvent.click(refreshButton)

    await waitFor(() => {
      expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['bili-status'] })
      expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['bili-videos'] })
      expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['bili-creds'] })
    })
  })
})
