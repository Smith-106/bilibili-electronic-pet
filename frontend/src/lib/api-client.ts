import { getSessionToken, getApiKey } from '@/components/providers/auth-provider'

export interface ApiRequestError extends Error {
  status?: number
  traceId?: string
}

function createClientTraceId(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID()
  }
  return `ui-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

function sanitizeErrorDetail(
  detail: unknown,
  status: number,
  statusText: string,
): string {
  if (typeof detail === 'string' && /^[a-z0-9_:-]+$/i.test(detail)) {
    return detail
  }
  if (status >= 500) {
    return 'request_failed'
  }
  if (typeof statusText === 'string' && statusText.trim()) {
    return statusText.trim().toLowerCase().replace(/\s+/g, '_')
  }
  return 'request_failed'
}

export async function requestJson<T = unknown>(
  path: string,
  options: RequestInit = {},
): Promise<T> {
  const sessionToken = getSessionToken()
  const apiKeyVal = getApiKey()
  const headers = new Headers(options.headers)
  if (sessionToken) {
    headers.set('x-admin-session', sessionToken)
  }
  if (apiKeyVal) {
    headers.set('x-api-key', apiKeyVal)
  }
  const traceId = headers.get('x-trace-id')?.trim() || createClientTraceId()
  headers.set('x-trace-id', traceId)

  const response = await fetch(path, { ...options, headers })
  const responseTraceId = response.headers?.get?.('x-trace-id')?.trim() || traceId
  const contentType = response.headers?.get?.('content-type')?.toLowerCase() ?? ''
  if (response.ok && contentType && contentType.includes('text/html')) {
    const err: ApiRequestError = new Error('unexpected_html_response')
    err.status = response.status
    err.traceId = responseTraceId
    throw err
  }
  const payload = await response.json().catch(() => ({}))
  if (!response.ok) {
    const detail =
      (payload as Record<string, unknown>)?.detail ||
      (payload as Record<string, unknown>)?.error
    const err: ApiRequestError = new Error(sanitizeErrorDetail(detail, response.status, response.statusText))
    err.status = response.status
    err.traceId = responseTraceId
    throw err
  }
  return payload as T
}

export async function downloadFile(path: string, filename: string) {
  const sessionToken = getSessionToken()
  const apiKeyVal = getApiKey()
  const headers = new Headers()
  if (sessionToken) {
    headers.set('x-admin-session', sessionToken)
  }
  if (apiKeyVal) {
    headers.set('x-api-key', apiKeyVal)
  }
  const traceId = createClientTraceId()
  headers.set('x-trace-id', traceId)
  const response = await fetch(path, { headers })
  if (!response.ok) {
    const err: ApiRequestError = new Error('download_failed')
    err.status = response.status
    err.traceId = response.headers?.get?.('x-trace-id')?.trim() || traceId
    throw err
  }
  const blob = await response.blob()
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  URL.revokeObjectURL(url)
}
