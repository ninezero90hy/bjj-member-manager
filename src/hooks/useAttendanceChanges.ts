import { useEffect, useState } from 'react'
import { useAdminAuth } from './useAdminAuth'
import type { AttendanceChanges } from '../domain/adminAttendance'
import { loadAttendanceChanges } from '../services/adminAttendance'
import { requiresAdminSessionRefresh } from '../services/adminAuth'

/** 출석 감사 조회를 현재 회원·페이지·권한 버전에 묶고 범위 변경 시 취소한다. */
export function useAttendanceChanges(
  branchId: string,
  memberId: string,
  page: number,
  revision: number,
) {
  const { session, refreshSession } = useAdminAuth()
  const version = session?.admin.version
  const scope = JSON.stringify([branchId, memberId, page, revision, version])
  const [state, setState] = useState<{
    scope: string
    result?: AttendanceChanges
    error?: string
  }>()
  useEffect(() => {
    if (!version) return
    const controller = new AbortController()
    void loadAttendanceChanges(branchId, memberId, page, version, controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) setState({ scope, result })
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return
        if (requiresAdminSessionRefresh(error)) void refreshSession()
        setState({ scope, error: '출석 변경 이력을 불러오지 못했습니다.' })
      })
    return () => controller.abort()
  }, [branchId, memberId, page, revision, version, scope, refreshSession])
  if (state?.scope !== scope) return { loading: true }
  return { loading: false, result: state.result, error: state.error }
}
