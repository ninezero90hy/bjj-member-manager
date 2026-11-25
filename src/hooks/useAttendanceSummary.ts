import { useLoaderData } from 'react-router'
import type { AttendanceRouteData } from '../services/attendanceRoutes'
import type { AttendanceRangeSelection, AttendanceSummary } from '../domain/adminAttendance'
import { useAttendancePeriodQuery } from './useAttendancePeriodQuery'

/** 회원별 횟수는 활성 요약 탭에서만 서버 집계로 조회한다. */
export function useAttendanceSummary(
  branchId: string,
  selection: AttendanceRangeSelection,
  revision: number,
  enabled = true,
) {
  const loaded = useLoaderData<AttendanceRouteData>()
  const initial =
    loaded.resource === 'summary' &&
    loaded.revision === 0 &&
    'period' in loaded.selection &&
    loaded.selection.period === 'today'
      ? loaded
      : undefined
  return useAttendancePeriodQuery<AttendanceSummary>(
    branchId,
    selection,
    revision,
    enabled,
    'summary',
    undefined,
    initial,
  )
}
