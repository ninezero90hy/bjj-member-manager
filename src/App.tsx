import {
  createBrowserRouter,
  createRoutesFromElements,
  matchPath,
  Navigate,
  Outlet,
  Route,
  useLocation,
} from 'react-router'
import { RouterProvider } from 'react-router/dom'
import { AdminLandingPage, AdminLayout } from './components/AdminLayout'
import { DashboardPage } from './pages/DashboardPage'
import { MembersPage, MemberDetailPage } from './pages/MembersPage'
import { AttendancePage, DevelopmentPage, SettingsPage, NotFoundPage } from './pages/ProjectPages'
import { KioskPage, KioskBranchesPage } from './pages/KioskPage'
import { AdminAuthProvider } from './components/AdminAuthProvider'
import { AdminAuthGate, LoginPage } from './pages/LoginPage'
import { AdminAccountsPage } from './pages/AdminAccountsPage'
import { PwaManifest } from './components/PwaManifest'
import { PageLoadingBar } from './components/PageLoadingBar'
import { RouterActivity } from './components/RouterActivity'
import { SessionLoadingPage } from './components/SessionLoadingPage'
import { RouteErrorPage } from './components/RouteErrorPage'
import { adminSession } from './services/adminSession'
import { confirmAdminReturn, connectAdminReturn } from './services/adminReturnNavigation'
import { loadMembersRoute } from './services/memberRoutes'
import { loadDashboardRoute } from './services/dashboardRoutes'
import { loadAttendanceRoute } from './services/attendanceRoutes'
import { loadSettingsRoute } from './services/settingsRoutes'
import { loadAccountsRoute } from './services/accountsRoutes'
import { useAdminAuth } from './hooks/useAdminAuth'
import { PagePlaceholder } from './components/PagePlaceholder'
import './App.css'

function Root() {
  return (
    <>
      <PwaManifest />
      <RouterActivity />
      <Outlet />
    </>
  )
}

function initialLoadingLabel(pathname: string) {
  if (matchPath('/admin/:branchSlug/members/*', pathname)) return '회원 정보를 불러오는 중입니다.'
  if (matchPath('/admin/:branchSlug', pathname)) return '도장 현황을 불러오는 중입니다.'
  if (matchPath('/admin/:branchSlug/attendance', pathname)) return '출석 기록을 불러오는 중입니다.'
  return '화면을 불러오는 중입니다.'
}

function InitialPage() {
  const { mode } = useAdminAuth()
  const location = useLocation()
  const branchSlug = matchPath('/admin/:branchSlug/*', location.pathname)?.params.branchSlug
  const canShowBranch = mode === 'authenticated' || mode === 'preview'
  const loadingLabel = initialLoadingLabel(location.pathname)
  if (canShowBranch && branchSlug && branchSlug !== 'accounts')
    return (
      <>
        <PwaManifest />
        <AdminLayout pendingBranchSlug={branchSlug}>
          <PagePlaceholder label={loadingLabel} />
        </AdminLayout>
      </>
    )
  return (
    <>
      <PwaManifest />
      <SessionLoadingPage />
    </>
  )
}

const router = createBrowserRouter(
  createRoutesFromElements(
    <Route element={<Root />} HydrateFallback={InitialPage} errorElement={<RouteErrorPage />}>
      <Route path="/" element={<Navigate to="/admin" replace />} />
      <Route path="/login" element={<LoginPage />} />
      <Route
        id="admin-auth"
        loader={async ({ request }) => {
          const state = await adminSession.ready(request.signal)
          return { epoch: state.epoch }
        }}
        element={<AdminAuthGate />}
      >
        <Route path="/admin/accounts" loader={loadAccountsRoute} element={<AdminAccountsPage />} />
        <Route path="/admin" element={<AdminLandingPage />} />
        <Route path="/admin/:branchSlug" element={<AdminLayout />}>
          <Route errorElement={<RouteErrorPage />}>
            <Route index loader={loadDashboardRoute} element={<DashboardPage />} />
            <Route path="members" loader={loadMembersRoute} element={<MembersPage />} />
            <Route
              path="members/:memberId"
              loader={loadMembersRoute}
              element={<MemberDetailPage />}
            />
            <Route path="attendance" loader={loadAttendanceRoute} element={<AttendancePage />} />
            <Route path="settings" loader={loadSettingsRoute} element={<SettingsPage />} />
            <Route path="development" element={<DevelopmentPage />} />
          </Route>
        </Route>
      </Route>
      <Route path="/kiosk" element={<KioskBranchesPage />} />
      <Route path="/kiosk/:branchSlug" element={<KioskPage />} />
      <Route path="*" element={<NotFoundPage />} />
    </Route>,
  ),
)

const disconnectAdminReturn = connectAdminReturn(router)
let confirmedEpoch = adminSession.getSnapshot().epoch
const unsubscribe = adminSession.subscribe(() => {
  const state = adminSession.getSnapshot()
  if (state.mode === 'loading' || state.epoch === confirmedEpoch) return
  confirmedEpoch = state.epoch
  confirmAdminReturn(state)
  void router.revalidate()
})
if (import.meta.hot)
  import.meta.hot.dispose(() => {
    unsubscribe()
    disconnectAdminReturn()
    router.dispose()
  })

export default function App() {
  return (
    <AdminAuthProvider>
      <PageLoadingBar />
      <RouterProvider router={router} />
    </AdminAuthProvider>
  )
}
