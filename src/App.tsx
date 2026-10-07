import { BrowserRouter, Navigate, Route, Routes } from 'react-router'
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
import './App.css'

export default function App() {
  return (
    <BrowserRouter>
      <PwaManifest />
      <AdminAuthProvider>
        <PageLoadingBar />
        <Routes>
          <Route path="/" element={<Navigate to="/admin" replace />} />
          <Route path="/login" element={<LoginPage />} />
          <Route element={<AdminAuthGate />}>
            <Route path="/admin/accounts" element={<AdminAccountsPage />} />
            <Route path="/admin" element={<AdminLandingPage />} />
            <Route path="/admin/:branchSlug" element={<AdminLayout />}>
              <Route index element={<DashboardPage />} />
              <Route path="members" element={<MembersPage />} />
              <Route path="members/:memberId" element={<MemberDetailPage />} />
              <Route path="attendance" element={<AttendancePage />} />
              <Route path="settings" element={<SettingsPage />} />
              <Route path="development" element={<DevelopmentPage />} />
            </Route>
          </Route>
          <Route path="/kiosk" element={<KioskBranchesPage />} />
          <Route path="/kiosk/:branchSlug" element={<KioskPage />} />
          <Route path="*" element={<NotFoundPage />} />
        </Routes>
      </AdminAuthProvider>
    </BrowserRouter>
  )
}
