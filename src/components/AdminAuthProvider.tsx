import { useEffect, useSyncExternalStore, type ReactNode } from 'react'
import { AuthContext } from '../hooks/useAdminAuth'
import { adminSession } from '../services/adminSession'
import { beginAdminReturn } from '../services/adminReturnNavigation'

const MIN_SESSION_RECHECK_MS = 60_000

/** loader와 같은 인증 상태를 구독하며 세션 만료·브라우저 복귀의 재확인을 연결한다. */
export function AdminAuthProvider({ children }: { children: ReactNode }) {
  const state = useSyncExternalStore(adminSession.subscribe, adminSession.getSnapshot)
  const { refreshSession, loginGoogle, logout } = adminSession

  useEffect(() => {
    void adminSession.ready()
  }, [])

  useEffect(() => {
    if (!state.session) return
    const remaining = Math.max(
      MIN_SESSION_RECHECK_MS,
      Date.parse(state.session.expiresAt) - Date.now(),
    )
    const timeout = setTimeout(() => void refreshSession(), remaining)
    return () => clearTimeout(timeout)
  }, [refreshSession, state.session])

  useEffect(() => {
    if (state.mode !== 'authenticated') return
    let refreshing = false
    const recheckAccess = () => {
      if (refreshing || document.visibilityState !== 'visible') return
      refreshing = true
      const active = document.activeElement
      const header = document.querySelector('.admin-shell > .topbar')
      const account = document.querySelector('.admin-shell > .sidebar [data-return-account]')
      beginAdminReturn(
        active instanceof Element && Boolean(active.closest('[data-return-protected]')),
        header
          ? {
              headerHeight: header.getBoundingClientRect().height,
              accountWidth: account?.getBoundingClientRect().width,
              accountHeight: account?.getBoundingClientRect().height,
            }
          : undefined,
      )
      void refreshSession()
    }
    window.addEventListener('focus', recheckAccess)
    document.addEventListener('visibilitychange', recheckAccess)
    return () => {
      window.removeEventListener('focus', recheckAccess)
      document.removeEventListener('visibilitychange', recheckAccess)
    }
  }, [refreshSession, state.mode])

  return (
    <AuthContext.Provider value={{ ...state, refreshSession, loginGoogle, logout }}>
      {children}
    </AuthContext.Provider>
  )
}
