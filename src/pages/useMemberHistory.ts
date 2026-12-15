import { useEffect, useState } from 'react'
import type { MemberHistory } from '../domain/types'
import { useAdminAuth } from '../hooks/useAdminAuth'
import { requiresAdminSessionRefresh } from '../services/adminAuth'
import { memberManagement } from '../services/memberManagement'
import { memberRepository } from '../services/memberRepository'

type HistoryRequest = {
  branchId: string
  memberId: string
  adminVersion?: number
  authenticated: boolean
  revision: number
}
type HistoryState = HistoryRequest &
  ({ status: 'ready'; history: MemberHistory } | { status: 'error' })
/** 조회 범위가 바뀌면 이전 요청을 취소하고 지점·회원이 일치하는 이력만 반영한다. */
export function useMemberHistory(
  branchId: string,
  memberId: string,
  revision: number,
  enabled = true,
) {
  const { mode, session, refreshSession } = useAdminAuth()
  const authenticated = mode === 'authenticated'
  const adminVersion = session?.admin.version
  const [state, setState] = useState<HistoryState>()

  useEffect(() => {
    const controller = new AbortController()
    const scope = { branchId, memberId, adminVersion, authenticated, revision }
    if (!enabled || (authenticated && adminVersion === undefined)) return

    const operation =
      authenticated && adminVersion !== undefined
        ? memberManagement.history(branchId, memberId, adminVersion, controller.signal)
        : memberRepository.history(branchId, memberId, controller.signal, adminVersion)
    operation
      .then((history) => {
        if (controller.signal.aborted) return
        if (history.branchId !== branchId || history.memberId !== memberId) {
          setState({ ...scope, status: 'error' })
          return
        }
        setState({ ...scope, status: 'ready', history })
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return
        if (requiresAdminSessionRefresh(error)) {
          controller.abort()
          setState(undefined)
          void refreshSession()
          return
        }
        setState({ ...scope, status: 'error' })
      })

    return () => controller.abort()
  }, [branchId, memberId, adminVersion, authenticated, enabled, refreshSession, revision])

  if (
    !enabled ||
    state?.branchId !== branchId ||
    state.memberId !== memberId ||
    state.adminVersion !== adminVersion ||
    state.authenticated !== authenticated ||
    state.revision !== revision
  ) {
    return undefined
  }
  return state
}
