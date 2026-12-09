import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryCache, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { toast } from 'sonner'
import type { ApiRequestError } from '@/lib/api-client'
import { ThemeProvider } from '@/components/providers/theme-provider'
import { AuthProvider } from '@/components/providers/auth-provider'
import { App } from '@/app'
import './index.css'

const queryClient = new QueryClient({
  queryCache: new QueryCache({
    onError(error, query) {
      const apiError = error as ApiRequestError
      if (apiError?.status === 401 || apiError?.message === 'unauthorized') {
        return
      }
      console.error('[QueryCache] Query failed:', {
        queryKey: query.queryKey,
        message: apiError?.message ?? String(error),
        status: apiError?.status ?? null,
        traceId: apiError?.traceId ?? null,
      })
      const traceSuffix = apiError?.traceId ? ` (${apiError.traceId.slice(0, 8)})` : ''
      toast.error(`数据加载失败：${apiError?.message || 'request_failed'}${traceSuffix}`, {
        id: `query-error:${JSON.stringify(query.queryKey)}`,
      })
    },
  }),
  defaultOptions: {
    queries: {
      retry: 1,
      refetchOnWindowFocus: false,
      staleTime: 30_000,
    },
  },
})

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <AuthProvider>
          <App />
        </AuthProvider>
      </ThemeProvider>
    </QueryClientProvider>
  </StrictMode>,
)
