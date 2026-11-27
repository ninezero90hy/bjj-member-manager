import { useEffect, useSyncExternalStore, type ReactNode } from 'react'
import { AuthContext } from '../hooks/useAdminAuth'
import { adminSession } from '../services/adminSession'
import { adminLogoutBarrier } from '../services/adminLogoutBarrier'

const MAX_TIMER_DELAY_MS = 2_147_483_647

/** loader와 같은 인증 상태를 구독하고 알려진 세션 만료를 처리한다. */
export function AdminAuthProvider({ children }: { children: ReactNode }) {
  const state = useSyncExternalStore(adminSession.subscribe, adminSession.getSnapshot)
  const { refreshSession, loginGoogle, logout } = adminSession

  useEffect(() => {
    adminSession.synchronizeLogoutBarrier()
    const synchronize = adminSession.synchronizeLogoutBarrier
    const unsubscribe = adminLogoutBarrier.subscribe(synchronize)
    window.addEventListener('pageshow', synchronize)
    window.addEventListener('focus', synchronize)
    document.addEventListener('visibilitychange', synchronize)
    return () => {
      unsubscribe()
      window.removeEventListener('pageshow', synchronize)
      window.removeEventListener('focus', synchronize)
      document.removeEventListener('visibilitychange', synchronize)
    }
  }, [])

  useEffect(() => {
    if (!state.session) return
    const expiresAt = Date.parse(state.session.expiresAt)
    let timeout: ReturnType<typeof setTimeout> | undefined
    function scheduleExpiry() {
      const remaining = expiresAt - Date.now()
      if (remaining <= 0) {
        adminSession.endSession(state.epoch)
        return
      }
      timeout = setTimeout(scheduleExpiry, Math.min(remaining, MAX_TIMER_DELAY_MS))
    }
    scheduleExpiry()
    return () => clearTimeout(timeout)
  }, [state.epoch, state.session])

  useEffect(() => {
    if (!state.session) return
    const expiresAt = Date.parse(state.session.expiresAt)
    function expireIfNeeded() {
      if (Date.now() >= expiresAt) adminSession.endSession(state.epoch)
    }
    window.addEventListener('focus', expireIfNeeded)
    window.addEventListener('pageshow', expireIfNeeded)
    document.addEventListener('visibilitychange', expireIfNeeded)
    return () => {
      window.removeEventListener('focus', expireIfNeeded)
      window.removeEventListener('pageshow', expireIfNeeded)
      document.removeEventListener('visibilitychange', expireIfNeeded)
    }
  }, [state.epoch, state.session])

  return (
    <AuthContext.Provider value={{ ...state, refreshSession, loginGoogle, logout }}>
      {children}
    </AuthContext.Provider>
  )
}
