import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { MutationCache, QueryCache, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { toast } from 'sonner'
import type { ApiRequestError } from '@/lib/api-client'
import { ThemeProvider } from '@/components/providers/theme-provider'
import { AuthProvider, notifySessionExpired } from '@/components/providers/auth-provider'
import { humanizeErrorCode } from '@/lib/feedback'
import { App } from '@/app'
import './index.css'

export function createAppQueryClient(): QueryClient {
  const clientRef: { current: QueryClient | null } = { current: null }

  const handleUnauthorized = (error: unknown): boolean => {
    const apiError = error as ApiRequestError
    if (apiError?.status === 401 || apiError?.message === 'unauthorized') {
      notifySessionExpired()
      clientRef.current?.clear()
      toast.error('登录状态已失效，请重新登录', { id: 'auth-expired' })
      return true
    }
    return false
  }

  const client = new QueryClient({
    queryCache: new QueryCache({
      onError(error, query) {
        if (handleUnauthorized(error)) {
          return
        }
        const apiError = error as ApiRequestError
        console.error('[QueryCache] Query failed:', {
          queryKey: query.queryKey,
          message: apiError?.message ?? String(error),
          status: apiError?.status ?? null,
          traceId: apiError?.traceId ?? null,
        })
        const traceSuffix = apiError?.traceId ? ` (${apiError.traceId.slice(0, 8)})` : ''
        const humanDetail = humanizeErrorCode(apiError?.message || 'request_failed')
        toast.error(`数据加载失败：${humanDetail}${traceSuffix}`, {
          id: `query-error:${JSON.stringify(query.queryKey)}`,
        })
      },
    }),
    mutationCache: new MutationCache({
      onError(error) {
        handleUnauthorized(error)
      },
    }),
    defaultOptions: {
      queries: {
        retry(failureCount, error) {
          if (failureCount >= 1) return false
          const status = (error as ApiRequestError)?.status
          if (typeof status === 'number' && status >= 400 && status < 500) {
            return false
          }
          return true
        },
        refetchOnWindowFocus: false,
        staleTime: 30_000,
      },
    },
  })

  clientRef.current = client
  return client
}

const rootElement = typeof document !== 'undefined' ? document.getElementById('root') : null
if (rootElement) {
  const queryClient = createAppQueryClient()
  createRoot(rootElement).render(
    <StrictMode>
      <QueryClientProvider client={queryClient}>
        <ThemeProvider>
          <AuthProvider onLogout={() => queryClient.clear()}>
            <App />
          </AuthProvider>
        </ThemeProvider>
      </QueryClientProvider>
    </StrictMode>,
  )
}
