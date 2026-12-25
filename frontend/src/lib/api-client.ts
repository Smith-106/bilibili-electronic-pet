import { getSessionToken, getApiKey, notifySessionExpired } from '@/components/providers/auth-provider'

export const DEFAULT_REQUEST_TIMEOUT_MS = 15_000
export const DEFAULT_DOWNLOAD_TIMEOUT_MS = 60_000

export interface ApiRequestError extends Error {
  status?: number
  traceId?: string
}

export interface RequestJsonOptions extends RequestInit {
  timeoutMs?: number
}

export interface DownloadFileOptions {
  signal?: AbortSignal
  timeoutMs?: number
}

function createClientTraceId(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID()
  }
  return `ui-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

function createLinkedTimeoutSignal(
  timeoutMs: number,
  externalSignal?: AbortSignal | null,
): { signal: AbortSignal; cleanup: () => void; didTimeout: () => boolean } {
  const controller = new AbortController()
  let timedOut = false

  const onExternalAbort = () => {
    controller.abort(externalSignal?.reason)
  }

  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort(externalSignal.reason)
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true })
    }
  }

  const timer =
    Number.isFinite(timeoutMs) && timeoutMs > 0
      ? setTimeout(() => {
          timedOut = true
          controller.abort(new Error('request_timeout'))
        }, timeoutMs)
      : null

  const cleanup = () => {
    if (timer !== null) {
      clearTimeout(timer)
    }
    if (externalSignal) {
      externalSignal.removeEventListener('abort', onExternalAbort)
    }
  }

  return {
    signal: controller.signal,
    cleanup,
    didTimeout: () => timedOut,
  }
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
  options: RequestJsonOptions = {},
): Promise<T> {
  const sessionToken = getSessionToken()
  const apiKeyVal = getApiKey()
  const { timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS, signal: externalSignal, ...fetchOptions } = options
  const headers = new Headers(fetchOptions.headers)
  if (sessionToken) {
    headers.set('x-admin-session', sessionToken)
  }
  if (apiKeyVal) {
    headers.set('x-api-key', apiKeyVal)
  }
  const traceId = headers.get('x-trace-id')?.trim() || createClientTraceId()
  headers.set('x-trace-id', traceId)

  const { signal, cleanup, didTimeout } = createLinkedTimeoutSignal(timeoutMs, externalSignal)

  try {
    const response = await fetch(path, {
      ...fetchOptions,
      headers,
      signal,
      credentials: fetchOptions.credentials ?? 'same-origin',
    })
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
      if (response.status === 401 && path !== '/api/admin/session/login') {
        notifySessionExpired()
      }
      const detail =
        (payload as Record<string, unknown>)?.detail ||
        (payload as Record<string, unknown>)?.error
      const err: ApiRequestError = new Error(sanitizeErrorDetail(detail, response.status, response.statusText))
      err.status = response.status
      err.traceId = responseTraceId
      throw err
    }
    return payload as T
  } catch (error) {
    if (didTimeout()) {
      const err: ApiRequestError = new Error('request_timeout')
      err.traceId = traceId
      throw err
    }
    throw error
  } finally {
    cleanup()
  }
}

export async function downloadFile(
  path: string,
  filename: string,
  options: DownloadFileOptions = {},
) {
  const sessionToken = getSessionToken()
  const apiKeyVal = getApiKey()
  const { timeoutMs = DEFAULT_DOWNLOAD_TIMEOUT_MS, signal: externalSignal } = options
  const headers = new Headers()
  if (sessionToken) {
    headers.set('x-admin-session', sessionToken)
  }
  if (apiKeyVal) {
    headers.set('x-api-key', apiKeyVal)
  }
  const traceId = createClientTraceId()
  headers.set('x-trace-id', traceId)

  const { signal, cleanup, didTimeout } = createLinkedTimeoutSignal(timeoutMs, externalSignal)

  try {
    const response = await fetch(path, {
      headers,
      signal,
      credentials: 'same-origin',
    })
    if (!response.ok) {
      if (response.status === 401) {
        notifySessionExpired()
      }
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
    // 延迟释放 ObjectURL，避免浏览器在下载启动前中止读取 Blob
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  } catch (error) {
    if (didTimeout()) {
      const err: ApiRequestError = new Error('request_timeout')
      err.traceId = traceId
      throw err
    }
    throw error
  } finally {
    cleanup()
  }
}
