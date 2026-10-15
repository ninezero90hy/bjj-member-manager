import {
  createBrowserRouter,
  createRoutesFromElements,
  Navigate,
  Outlet,
  Route,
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

function InitialPage() {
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
        <Route path="/admin/accounts" element={<AdminAccountsPage />} />
        <Route path="/admin" element={<AdminLandingPage />} />
        <Route path="/admin/:branchSlug" element={<AdminLayout />}>
          <Route errorElement={<RouteErrorPage />}>
            <Route index element={<DashboardPage />} />
            <Route path="members" element={<MembersPage />} />
            <Route path="members/:memberId" element={<MemberDetailPage />} />
            <Route path="attendance" element={<AttendancePage />} />
            <Route path="settings" element={<SettingsPage />} />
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

let confirmedEpoch = adminSession.getSnapshot().epoch
const unsubscribe = adminSession.subscribe(() => {
  const state = adminSession.getSnapshot()
  if (state.mode === 'loading' || state.epoch === confirmedEpoch) return
  confirmedEpoch = state.epoch
  void router.revalidate()
})
if (import.meta.hot)
  import.meta.hot.dispose(() => {
    unsubscribe()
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
