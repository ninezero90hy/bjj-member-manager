import { useLoaderData } from 'react-router'
import type { AttendanceRange, AttendanceRangeSelection } from '../domain/adminAttendance'
import type { AttendanceRouteData } from '../services/attendanceRoutes'
import { useAttendancePeriodQuery } from './useAttendancePeriodQuery'

/** 적용 기간의 전체 기록은 활성 탭에서만 요청한다. */
export function useAttendanceRange(
  branchId: string,
  selection: AttendanceRangeSelection,
  revision: number,
  enabled = true,
) {
  const loaded = useLoaderData<AttendanceRouteData>()
  const initial =
    loaded.resource === 'full' &&
    loaded.revision === 0 &&
    'period' in loaded.selection &&
    loaded.selection.period === 'today'
      ? loaded
      : undefined
  return useAttendancePeriodQuery<AttendanceRange>(
    branchId,
    selection,
    revision,
    enabled,
    'full',
    undefined,
    initial,
  )
}
