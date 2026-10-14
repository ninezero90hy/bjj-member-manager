import { useEffect, useState } from 'react'
import type { AttendanceRangeSelection } from '../domain/adminAttendance'
import { requiresAdminSessionRefresh } from '../services/adminAuth'
import { useAdminAuth } from './useAdminAuth'

type AttendancePeriodLoader<Result> = (
  branchId: string,
  selection: AttendanceRangeSelection,
  version: number,
  signal?: AbortSignal,
) => Promise<Result>

/** 전체·요약·회원 기간 조회의 취소와 권한 갱신을 같은 경계에서 처리한다. */
export function useAttendancePeriodQuery<Result extends { today: string }>(
  branchId: string,
  selection: AttendanceRangeSelection,
  revision: number,
  enabled: boolean,
  load: AttendancePeriodLoader<Result>,
  memberId: string | null = null,
) {
  const { session, refreshSession } = useAdminAuth()
  const version = session?.admin.version
  const period = 'period' in selection ? selection.period : undefined
  const startDate = 'startDate' in selection ? selection.startDate : ''
  const endDate = 'endDate' in selection ? selection.endDate : ''
  const scope = JSON.stringify([
    branchId,
    memberId,
    period,
    startDate,
    endDate,
    revision,
    version,
    enabled,
  ])
  const [state, setState] = useState<{
    scope: string
    branchId: string
    loading: boolean
    today?: string
    result?: Result
    error?: string
  }>()
  if (state && state.scope !== scope)
    setState({
      scope,
      branchId,
      loading: true,
      today: state.branchId === branchId ? state.today : undefined,
    })
  useEffect(() => {
    if (!enabled || version === undefined) return
    const controller = new AbortController()
    const requested: AttendanceRangeSelection = period ? { period } : { startDate, endDate }
    void load(branchId, requested, version, controller.signal)
      .then((result) => {
        if (!controller.signal.aborted)
          setState({ scope, branchId, loading: false, today: result.today, result })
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
          loading: false,
          today: previous?.branchId === branchId ? previous.today : undefined,
          error: '출석 기록을 불러오지 못했습니다. 조회를 다시 눌러주세요.',
        }))
      })
    return () => controller.abort()
  }, [branchId, period, startDate, endDate, version, enabled, scope, load, refreshSession])
  const today = state?.branchId === branchId ? state.today : undefined
  if (!enabled) return { loading: false, today }
  if (state?.scope !== scope || state.loading) return { loading: true, today }
  return { loading: false, result: state.result, error: state.error, today }
}
