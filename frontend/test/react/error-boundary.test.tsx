import React from 'react'
import { render, screen, fireEvent } from '@testing-library/react'
import { describe, it, expect, vi, afterEach } from 'vitest'
import { ErrorBoundary } from '@/components/error-boundary'
import { requestJson, type ApiRequestError } from '@/lib/api-client'

let shouldThrow = true
function FlakyChild() {
  if (shouldThrow) {
    throw new Error('boom_render_error')
  }
  return <div>recovered_view</div>
}

describe('IMP-M05 — frontend ErrorBoundary and x-trace-id correlation', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    shouldThrow = true
  })

  it('catches uncaught render errors and recovers on retry', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    render(
      <ErrorBoundary>
        <FlakyChild />
      </ErrorBoundary>,
    )

    expect(screen.getByRole('alert')).toBeTruthy()
    expect(screen.getByText('boom_render_error')).toBeTruthy()

    shouldThrow = false
    fireEvent.click(screen.getByRole('button', { name: '重试当前视图' }))
    expect(screen.getByText('recovered_view')).toBeTruthy()
  })

  it('sends x-trace-id header and attaches response x-trace-id onto thrown errors', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce({
      ok: false,
      status: 503,
      statusText: 'Service Unavailable',
      headers: new Headers({ 'x-trace-id': 'server-trace-999' }),
      json: async () => ({ detail: 'upstream_down' }),
    })
    vi.stubGlobal('fetch', fetchMock)

    let caught: ApiRequestError | null = null
    try {
      await requestJson('/api/admin/overview')
    } catch (err) {
      caught = err as ApiRequestError
    }

    expect(caught).not.toBeNull()
    expect(caught?.message).toBe('upstream_down')
    expect(caught?.status).toBe(503)
    expect(caught?.traceId).toBe('server-trace-999')
    const sentHeaders = fetchMock.mock.calls[0]?.[1]?.headers as Headers
    expect(sentHeaders.get('x-trace-id')).toBeTruthy()
  })
})
