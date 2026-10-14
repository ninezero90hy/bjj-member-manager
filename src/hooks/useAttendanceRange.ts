import type { AttendanceRangeSelection } from '../domain/adminAttendance'
import { loadAttendanceRange } from '../services/adminAttendance'
import { useAttendancePeriodQuery } from './useAttendancePeriodQuery'

/** 적용 기간의 전체 기록은 활성 탭에서만 요청한다. */
export function useAttendanceRange(
  branchId: string,
  selection: AttendanceRangeSelection,
  revision: number,
  enabled = true,
) {
  return useAttendancePeriodQuery(branchId, selection, revision, enabled, loadAttendanceRange)
}
