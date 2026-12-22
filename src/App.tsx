import {
  createBrowserRouter,
  createRoutesFromElements,
  matchPath,
  Navigate,
  type ShouldRevalidateFunctionArgs,
  Outlet,
  Route,
  useLocation,
} from 'react-router'
import { RouterProvider } from 'react-router/dom'
import { AdminLandingPage, AdminLayout } from './components/AdminLayout'
import { ADMIN_BRANCH_ROUTE_ID } from './config/adminNavigation'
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
import { beginAdminNavigation, navigationAuthActivity } from './services/adminNavigationCheck'
import { connectProtectedNavigationGate } from './services/apiRequest'
import { consumeAdminLandingRedirect } from './services/adminLandingRedirect'
import { observeAdminNavigation } from './services/adminNavigationLifecycle'
import { configureAdminRouteNavigation } from './services/adminRouteNavigation'
import { isMemberFilterNavigation } from './services/adminInPageNavigation'
import { loadMembersRoute } from './services/memberRoutes'
import { loadDashboardRoute } from './services/dashboardRoutes'
import { loadAttendanceRoute } from './services/attendanceRoutes'
import { loadSettingsRoute } from './services/settingsRoutes'
import { loadAccountsRoute } from './services/accountsRoutes'
import { useAdminAuth } from './hooks/useAdminAuth'
import { PagePlaceholder } from './components/PagePlaceholder'
import './App.css'
import './styles/admin-workspace.css'
import './styles/admin-rhea.css'

function Root() {
  return (
    <>
      <PwaManifest />
      <PageLoadingBar />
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
        <PageLoadingBar />
        <AdminLayout pendingBranchSlug={branchSlug}>
          <PagePlaceholder label={loadingLabel} />
        </AdminLayout>
      </>
    )
  return (
    <>
      <PwaManifest />
      <PageLoadingBar />
      <SessionLoadingPage />
    </>
  )
}

connectProtectedNavigationGate(
  (signal) =>
    navigationAuthActivity.getSnapshot() ||
    (adminSession.hasUncommittedNavigation() && !adminSession.isApprovedRouteSignal(signal)),
)

function isSortOnly({ currentUrl, nextUrl, formMethod }: ShouldRevalidateFunctionArgs) {
  if (
    formMethod ||
    currentUrl.pathname !== nextUrl.pathname ||
    currentUrl.search === nextUrl.search
  )
    return false
  const route =
    matchPath('/admin/:branchSlug', currentUrl.pathname) ??
    matchPath('/admin/:branchSlug/members', currentUrl.pathname) ??
    matchPath('/admin/:branchSlug/attendance', currentUrl.pathname)
  if (!route || route.params.branchSlug === 'accounts') return false
  const current = new URLSearchParams(currentUrl.search)
  const next = new URLSearchParams(nextUrl.search)
  current.delete('sort')
  next.delete('sort')
  return current.toString() === next.toString()
}

function revalidateUnlessSortOnly(args: ShouldRevalidateFunctionArgs) {
  if (isSortOnly(args)) return false
  return args.defaultShouldRevalidate
}

const routerHolder: { current?: ReturnType<typeof createBrowserRouter> } = {}

function getApplicationRouter() {
  if (routerHolder.current) return routerHolder.current
  const router = createBrowserRouter(
    createRoutesFromElements(
      <Route element={<Root />} HydrateFallback={InitialPage} errorElement={<RouteErrorPage />}>
        <Route path="/" element={<Navigate to="/admin" replace />} />
        <Route path="/login" element={<LoginPage />} />
        <Route
          id="admin-auth"
          loader={async ({ request, context }) => {
            const navigating =
              !routerHolder.current || routerHolder.current.state.navigation.state !== 'idle'
            const location = routerHolder.current?.state.navigation.location
            const snapshot = adminSession.getSnapshot()
            const internalRedirect =
              snapshot.mode === 'authenticated' &&
              consumeAdminLandingRedirect(
                new URL(request.url).pathname,
                snapshot.epoch,
                location?.state,
              )
            const filterChange = isMemberFilterNavigation(
              routerHolder.current?.state.location.pathname ?? '',
              location,
            )
            const state = await (navigating && !internalRedirect && !filterChange
              ? beginAdminNavigation(request, context)
              : adminSession.ready(request.signal))
            return { epoch: state.epoch }
          }}
          shouldRevalidate={(args) => {
            if (isSortOnly(args)) return false
            return (
              args.currentUrl.pathname !== args.nextUrl.pathname ||
              args.currentUrl.search !== args.nextUrl.search ||
              args.defaultShouldRevalidate
            )
          }}
          element={<AdminAuthGate />}
        >
          <Route
            path="/admin/accounts"
            loader={loadAccountsRoute}
            element={<AdminAccountsPage />}
          />
          <Route path="/admin" element={<AdminLandingPage />} />
          <Route id={ADMIN_BRANCH_ROUTE_ID} path="/admin/:branchSlug" element={<AdminLayout />}>
            <Route errorElement={<RouteErrorPage admin />}>
              <Route
                index
                loader={loadDashboardRoute}
                shouldRevalidate={revalidateUnlessSortOnly}
                element={<DashboardPage />}
              />
              <Route
                path="members"
                loader={loadMembersRoute}
                shouldRevalidate={revalidateUnlessSortOnly}
                element={<MembersPage />}
              />
              <Route
                path="members/:memberId"
                loader={loadMembersRoute}
                element={<MemberDetailPage />}
              />
              <Route
                path="attendance"
                loader={loadAttendanceRoute}
                shouldRevalidate={revalidateUnlessSortOnly}
                element={<AttendancePage />}
              />
              <Route path="settings" loader={loadSettingsRoute} element={<SettingsPage />} />
              <Route path="development" element={<DevelopmentPage />} />
            </Route>
          </Route>
        </Route>
        <Route path="/kiosk" element={<KioskBranchesPage />} />
        <Route path="/kiosk/:branchSlug" element={<KioskPage />} />
        <Route path="*" element={<NotFoundPage admin />} />
      </Route>,
    ),
  )

  routerHolder.current = router
  configureAdminRouteNavigation(router.routes)
  const unsubscribeNavigation = observeAdminNavigation(router)
  let confirmedEpoch = adminSession.getSnapshot().epoch
  const unsubscribe = adminSession.subscribe(() => {
    const state = adminSession.getSnapshot()
    if (state.mode === 'loading' || state.epoch === confirmedEpoch) return
    confirmedEpoch = state.epoch
    if (adminSession.isPublishingNavigation()) return
    void router.revalidate()
  })
  if (import.meta.hot)
    import.meta.hot.dispose(() => {
      unsubscribe()
      unsubscribeNavigation()
      router.dispose()
    })

  return router
}

export default function App() {
  return (
    <AdminAuthProvider>
      <RouterProvider router={getApplicationRouter()} />
    </AdminAuthProvider>
  )
}
