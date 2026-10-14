import { useEffect, useState } from 'react'
import { useAdminAuth } from './useAdminAuth'
import type { AttendanceRange, AttendanceRangeSelection } from '../domain/adminAttendance'
import { loadAttendanceRange } from '../services/adminAttendance'
import { requiresAdminSessionRefresh } from '../services/adminAuth'

/** 적용한 기간·지점·권한이 바뀌면 이전 요청을 취소하고 같은 범위의 전체 결과만 표시한다. */
export function useAttendanceRange(
  branchId: string,
  selection: AttendanceRangeSelection,
  revision: number,
) {
  const { session, refreshSession } = useAdminAuth()
  const version = session?.admin.version
  const period = 'period' in selection ? selection.period : undefined
  const startDate = 'startDate' in selection ? selection.startDate : ''
  const endDate = 'endDate' in selection ? selection.endDate : ''
  const scope = JSON.stringify([branchId, period, startDate, endDate, revision, version])
  const [state, setState] = useState<{
    scope: string
    branchId: string
    today?: string
    result?: AttendanceRange
    error?: string
  }>()
  useEffect(() => {
    if (version === undefined) return
    const controller = new AbortController()
    const requested: AttendanceRangeSelection = period ? { period } : { startDate, endDate }
    void loadAttendanceRange(branchId, requested, version, controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) setState({ scope, branchId, today: result.today, result })
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return
        if (requiresAdminSessionRefresh(error)) {
          setState(undefined)
          void refreshSession()
          return
        }
        setState((previous) => ({
          scope,
          branchId,
          today: previous?.branchId === branchId ? previous.today : undefined,
          error: '출석 기록을 불러오지 못했습니다. 조회를 다시 눌러주세요.',
        }))
      })
    return () => controller.abort()
  }, [branchId, period, startDate, endDate, revision, version, scope, refreshSession])
  const today = state?.branchId === branchId ? state.today : undefined
  if (state?.scope !== scope) return { loading: true, today }
  return { loading: false, result: state.result, error: state.error, today }
}
