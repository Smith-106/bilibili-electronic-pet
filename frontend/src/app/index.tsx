import { lazy, Suspense } from 'react'
import { BrowserRouter, Routes, Route, Navigate, useLocation } from 'react-router-dom'
// M-08: 使用项目 Toaster wrapper（主题跟随 useTheme，sepia→light），而非 sonner 原生实例
import { Toaster } from '@/components/ui/sonner'
import { Skeleton } from '@/components/ui/skeleton'
import { useAuth } from '@/components/providers/auth-provider'
import { AppShell } from '@/components/layout/app-shell'
import { ErrorBoundary } from '@/components/error-boundary'
import { LoginPage } from '@/pages/login-page'

const DashboardPage = lazy(() => import('@/pages/dashboard-page').then((m) => ({ default: m.DashboardPage })))
const JobsPage = lazy(() => import('@/pages/jobs-page').then((m) => ({ default: m.JobsPage })))
const DailyMetricsPage = lazy(() => import('@/pages/daily-metrics-page').then((m) => ({ default: m.DailyMetricsPage })))
const KnowledgePage = lazy(() => import('@/pages/knowledge-page').then((m) => ({ default: m.KnowledgePage })))
const MemoryPage = lazy(() => import('@/pages/memory-page').then((m) => ({ default: m.MemoryPage })))
const RoleCardsPage = lazy(() => import('@/pages/role-cards-page').then((m) => ({ default: m.RoleCardsPage })))
const ProfilesPage = lazy(() => import('@/pages/profiles-page').then((m) => ({ default: m.ProfilesPage })))
const PetCorePage = lazy(() => import('@/pages/pet-core-page').then((m) => ({ default: m.PetCorePage })))
const ConnectionsPage = lazy(() => import('@/pages/connections-page').then((m) => ({ default: m.ConnectionsPage })))
const GatewayPage = lazy(() => import('@/pages/gateway-page').then((m) => ({ default: m.GatewayPage })))
const AuditPage = lazy(() => import('@/pages/audit-page').then((m) => ({ default: m.AuditPage })))
const BilibiliPage = lazy(() => import('@/pages/bilibili-page').then((m) => ({ default: m.BilibiliPage })))
const QueryPage = lazy(() => import('@/pages/query-page').then((m) => ({ default: m.QueryPage })))

function PageFallback() {
  return (
    <div className="space-y-4 p-2" role="status" aria-label="页面加载中">
      <Skeleton className="h-8 w-48" />
      <Skeleton className="h-40 w-full" />
    </div>
  )
}

function RoutedAdminApp() {
  const location = useLocation()
  const routeResetKey = `${location.pathname}${location.search}`

  return (
    <ErrorBoundary resetKey={routeResetKey}>
      <Suspense fallback={<PageFallback />}>
        <Routes>
          <Route element={<AppShell />}>
            <Route path="/" element={<DashboardPage />} />
            <Route path="/jobs" element={<JobsPage />} />
            <Route path="/daily-metrics" element={<DailyMetricsPage />} />
            <Route path="/knowledge" element={<KnowledgePage />} />
            <Route path="/memory" element={<MemoryPage />} />
            <Route path="/role-cards" element={<RoleCardsPage />} />
            <Route path="/profiles" element={<ProfilesPage />} />
            <Route path="/pet-core" element={<PetCorePage />} />
            <Route path="/connections" element={<ConnectionsPage />} />
            <Route path="/gateway" element={<GatewayPage />} />
            <Route path="/audit" element={<AuditPage />} />
            <Route path="/bilibili" element={<BilibiliPage />} />
            <Route path="/query" element={<QueryPage />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Route>
        </Routes>
      </Suspense>
    </ErrorBoundary>
  )
}

export function App() {
  const { isAuthenticated } = useAuth()

  if (!isAuthenticated) {
    return (
      <>
        <ErrorBoundary resetKey="login">
          <LoginPage />
        </ErrorBoundary>
        <Toaster position="top-right" richColors />
      </>
    )
  }

  const routerBasename =
    typeof window !== 'undefined' && window.location.pathname.startsWith('/admin')
      ? '/admin'
      : undefined

  return (
    <BrowserRouter basename={routerBasename}>
      <RoutedAdminApp />
      <Toaster position="top-right" richColors />
    </BrowserRouter>
  )
}
