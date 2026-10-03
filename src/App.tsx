import { BrowserRouter, Navigate, Route, Routes } from 'react-router'
import { AdminLayout } from './components/AdminLayout'
import { DashboardPage } from './pages/DashboardPage'
import { MembersPage, MemberDetailPage } from './pages/MembersPage'
import { AttendancePage, DevelopmentPage, SettingsPage, NotFoundPage } from './pages/ProjectPages'
import { KioskPage } from './pages/KioskPage'
import './App.css'

export default function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/" element={<Navigate to="/admin" replace />} />
        <Route path="/admin" element={<AdminLayout />}>
          <Route index element={<DashboardPage />} />
          <Route path="members" element={<MembersPage />} />
          <Route path="members/:memberId" element={<MemberDetailPage />} />
          <Route path="attendance" element={<AttendancePage />} />
          <Route path="settings" element={<SettingsPage />} />
          <Route path="development" element={<DevelopmentPage />} />
        </Route>
        <Route path="/kiosk" element={<KioskPage />} />
        <Route path="*" element={<NotFoundPage />} />
      </Routes>
    </BrowserRouter>
  )
}
