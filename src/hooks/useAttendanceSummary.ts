import type { AttendanceRangeSelection } from '../domain/adminAttendance'
import { loadAttendanceSummary } from '../services/adminAttendance'
import { useAttendancePeriodQuery } from './useAttendancePeriodQuery'

/** 회원별 횟수는 활성 요약 탭에서만 서버 집계로 조회한다. */
export function useAttendanceSummary(
  branchId: string,
  selection: AttendanceRangeSelection,
  revision: number,
  enabled = true,
) {
  return useAttendancePeriodQuery(branchId, selection, revision, enabled, loadAttendanceSummary)
}
