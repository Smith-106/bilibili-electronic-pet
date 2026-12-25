import { createContext, useCallback, useContext, useEffect, useState } from 'react'
import { QueryClientContext } from '@tanstack/react-query'
import { logoutAdminSession } from '@/lib/admin-api'
import { requestJson, type ApiRequestError } from '@/lib/api-client'

export const AUTH_EXPIRED_EVENT = 'bili-pet:auth-expired'

function safeStorageGet(key: string): string {
  try {
    return sessionStorage.getItem(key)?.trim() || ''
  } catch {
    return ''
  }
}

function safeStorageSet(key: string, value: string): void {
  try {
    sessionStorage.setItem(key, value)
  } catch {
    // 隐私模式或受限环境降级为仅内存保存
  }
}

function safeStorageRemove(key: string): void {
  try {
    sessionStorage.removeItem(key)
  } catch {
    // 忽略受限存储异常
  }
}

export function notifySessionExpired() {
  clearCredentials()
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(AUTH_EXPIRED_EVENT))
  }
}

interface AuthContextValue {
  isAuthenticated: boolean
  login: (apiKey: string) => Promise<void>
  logout: () => void
}

const AuthContext = createContext<AuthContextValue | null>(null)

const SESSION_KEY = 'admin_session_token'
const API_KEY_STORAGE = 'admin_api_key'

let sessionToken = safeStorageGet(SESSION_KEY)
let apiKey = safeStorageGet(API_KEY_STORAGE)

export function getSessionToken() {
  return sessionToken
}

export function getApiKey() {
  return apiKey
}

function setCredentials({ session = '', key = '' }) {
  sessionToken = session.trim()
  apiKey = key.trim()

  if (sessionToken) {
    safeStorageSet(SESSION_KEY, sessionToken)
  } else {
    safeStorageRemove(SESSION_KEY)
  }

  if (apiKey) {
    safeStorageSet(API_KEY_STORAGE, apiKey)
  } else {
    safeStorageRemove(API_KEY_STORAGE)
  }
}

function clearCredentials() {
  sessionToken = ''
  apiKey = ''
  safeStorageRemove(SESSION_KEY)
  safeStorageRemove(API_KEY_STORAGE)
}

function hasStoredAuth(): boolean {
  return !!(sessionToken || apiKey)
}

function createAuthError(message: string, status?: number, traceId?: string): ApiRequestError {
  const err: ApiRequestError = new Error(message)
  if (status !== undefined) err.status = status
  if (traceId !== undefined) err.traceId = traceId
  return err
}

export function AuthProvider({
  children,
  onLogout,
}: {
  children: React.ReactNode
  onLogout?: () => void
}) {
  const queryClient = useContext(QueryClientContext)
  const [isAuthenticated, setIsAuthenticated] = useState(hasStoredAuth)

  const login = useCallback(async (inputApiKey: string) => {
    clearCredentials()

    // 优先使用服务端会话登录；仅在 404/405（未暴露会话端点）时兼容旧版 API Key 模式
    try {
      const payload = await requestJson<{ session_token?: string }>(
        '/api/admin/session/login',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ api_key: inputApiKey }),
        },
      )
      const token = String(payload?.session_token || '').trim()
      if (!token) throw createAuthError('session_token_missing')
      setCredentials({ session: token })
      setIsAuthenticated(true)
      return
    } catch (err) {
      const apiErr = err as ApiRequestError
      const status = apiErr?.status
      if (status !== 404 && status !== 405) {
        if (status === 401) {
          throw createAuthError('API Key 无效或未授权', 401, apiErr.traceId)
        }
        if (status === 429) {
          throw createAuthError('登录尝试过于频繁，请稍后重试', 429, apiErr.traceId)
        }
        if (status === 503) {
          throw createAuthError('登录服务暂不可用，请检查服务端配置', 503, apiErr.traceId)
        }
        throw err
      }
    }

    // 仅在 404/405 兼容旧服务端时回退到 API Key 模式
    setCredentials({ key: inputApiKey })
    try {
      await requestJson('/api/admin/overview')
      setIsAuthenticated(true)
    } catch {
      clearCredentials()
      throw new Error('API Key 无效或服务不可用')
    }
  }, [])

  const logout = useCallback(() => {
    // 同步触发服务端会话吊销（以便捕获当前 session header），网络异常不阻塞本地退出
    try {
      if (typeof logoutAdminSession === 'function') {
        void Promise.resolve(logoutAdminSession()).catch(() => undefined)
      }
    } catch {
      // 忽略离线或测试环境异常
    }
    clearCredentials()
    queryClient?.clear()
    onLogout?.()
    setIsAuthenticated(false)
  }, [onLogout, queryClient])

  useEffect(() => {
    const onExpired = () => {
      clearCredentials()
      queryClient?.clear()
      onLogout?.()
      setIsAuthenticated(false)
    }
    window.addEventListener(AUTH_EXPIRED_EVENT, onExpired)
    return () => window.removeEventListener(AUTH_EXPIRED_EVENT, onExpired)
  }, [onLogout, queryClient])

  return (
    <AuthContext.Provider value={{ isAuthenticated, login, logout }}>
      {children}
    </AuthContext.Provider>
  )
}

export function useAuth() {
  const ctx = useContext(AuthContext)
  if (!ctx) throw new Error('useAuth must be used within AuthProvider')
  return ctx
}
