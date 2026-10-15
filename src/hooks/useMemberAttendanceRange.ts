import type { AttendanceMemberRange, AttendanceRangeSelection } from '../domain/adminAttendance'
import { useAttendancePeriodQuery } from './useAttendancePeriodQuery'

/** 선택이 없으면 조회하지 않고 회원 ID와 적용 기간이 일치하는 기록만 표시한다. */
export function useMemberAttendanceRange(
  branchId: string,
  memberId: string | null,
  selection: AttendanceRangeSelection,
  revision: number,
  enabled = true,
) {
  return useAttendancePeriodQuery<AttendanceMemberRange>(
    branchId,
    selection,
    revision,
    enabled && Boolean(memberId),
    'member',
    memberId ?? undefined,
  )
}
