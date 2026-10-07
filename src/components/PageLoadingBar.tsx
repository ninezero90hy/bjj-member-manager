import { useSyncExternalStore } from 'react'
import { useAdminAuth } from '../hooks/useAdminAuth'
import { requestActivity } from '../services/requestActivity'

export function PageLoadingBar() {
  const pending = useSyncExternalStore(requestActivity.subscribe, requestActivity.getSnapshot)
  const { mode } = useAdminAuth()
  if (!pending && mode !== 'loading') return null
  return (
    <div
      className="page-loading-bar"
      role="progressbar"
      aria-label="페이지 로딩"
      aria-valuetext="처리 중"
    >
      <span aria-hidden="true" />
    </div>
  )
}
