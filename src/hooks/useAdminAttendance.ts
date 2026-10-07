import { useEffect, useState } from 'react'
import { useAdminAuth } from './useAdminAuth'
import type { AttendancePage } from '../domain/adminAttendance'
import { loadAdminAttendance } from '../services/adminAttendance'
import { requiresAdminSessionRefresh } from '../services/adminAuth'

/** 범위 변경 때 요청을 취소하고 현재 권한·날짜·회원과 일치하는 결과만 표시한다. */
export function useAdminAttendance(
  branchId: string,
  memberId: string | null,
  date: string | null,
  page: number,
  revision: number,
) {
  const { session, refreshSession } = useAdminAuth()
  const version = session?.admin.version
  const scope = JSON.stringify([branchId, memberId, date, page, revision, version])
  const [state, setState] = useState<{ scope: string; result?: AttendancePage; error?: string }>()
  useEffect(() => {
    if (!version) return
    const controller = new AbortController()
    void loadAdminAttendance(branchId, memberId, date, page, version, controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) setState({ scope, result })
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return
        if (requiresAdminSessionRefresh(error)) void refreshSession()
        setState({ scope, error: '출석 기록을 불러오지 못했습니다. 다시 확인해주세요.' })
      })
    return () => controller.abort()
  }, [branchId, memberId, date, page, revision, version, scope, refreshSession])
  if (state?.scope !== scope) return { loading: true }
  return { loading: false, result: state.result, error: state.error }
}
