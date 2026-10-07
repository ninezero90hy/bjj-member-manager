import { useEffect, useState } from 'react'
import { useAdminAuth } from './useAdminAuth'
import type { AdminDashboard } from '../domain/adminDashboard'
import { loadAdminDashboard } from '../services/adminDashboard'
import { requiresAdminSessionRefresh } from '../services/adminAuth'

/** 지점·권한·페이지 변경 시 이전 요청을 취소하고 해당 범위의 최신 결과만 표시한다. */
export function useAdminDashboard(branchId: string, page: number, revision: number) {
  const { session, refreshSession } = useAdminAuth()
  const version = session?.admin.version
  const scope = JSON.stringify([branchId, page, revision, version])
  const [state, setState] = useState<{ scope: string; result?: AdminDashboard; error?: string }>()
  useEffect(() => {
    if (!version) return
    const controller = new AbortController()
    void loadAdminDashboard(branchId, page, version, controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) setState({ scope, result })
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return
        if (requiresAdminSessionRefresh(error)) void refreshSession()
        setState({ scope, error: '도장 현황을 불러오지 못했습니다. 다시 확인해주세요.' })
      })
    return () => controller.abort()
  }, [branchId, page, revision, version, scope, refreshSession])
  if (state?.scope !== scope) return { loading: true }
  return { loading: false, result: state.result, error: state.error }
}
