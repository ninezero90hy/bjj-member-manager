import { useSyncExternalStore } from 'react'
import { useLocation } from 'react-router'
import { useAdminAuth } from '../hooks/useAdminAuth'
import { useDelayedPending } from '../hooks/useDelayedPending'
import { requestActivity } from '../services/requestActivity'

export function PageLoadingBar() {
  const pending = useSyncExternalStore(requestActivity.subscribe, requestActivity.getSnapshot)
  const { mode } = useAdminAuth()
  const { pathname } = useLocation()
  const adminSurface = /^\/(?:admin|login)(?:\/|$)/u.test(pathname)
  const checkingAdmin = adminSurface && mode === 'loading'
  const visible = useDelayedPending(pending || checkingAdmin)
  if (!visible) return null
  return (
    <div
      className="page-loading-bar"
      data-admin-loading={adminSurface ? '' : undefined}
      role="progressbar"
      aria-label="페이지 로딩"
      aria-valuetext="처리 중"
    >
      <span aria-hidden="true" />
    </div>
  )
}
