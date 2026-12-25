import React from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { ThemeProvider } from '@/components/providers/theme-provider'
import { AuthProvider } from '@/components/providers/auth-provider'

vi.mock('@/pages/login-page', () => ({
  LoginPage: () => {
    throw new Error('login_render_crash')
  },
}))

import { App } from '@/app'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  sessionStorage.clear()
})

describe('W2-03 — App wraps LoginPage in ErrorBoundary', () => {
  it('catches LoginPage render errors with ErrorBoundary fallback instead of white-screening', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    render(
      <ThemeProvider>
        <AuthProvider>
          <App />
        </AuthProvider>
      </ThemeProvider>,
    )

    const alert = screen.getByRole('alert')
    expect(alert.textContent).toContain('页面渲染出现异常')
    expect(alert.textContent).toContain('login_render_crash')
  })
})
