import { useCallback } from 'react'
import type { AttendanceRangeSelection } from '../domain/adminAttendance'
import { loadMemberAttendanceRange } from '../services/adminAttendance'
import { useAttendancePeriodQuery } from './useAttendancePeriodQuery'

/** 선택 회원이 없거나 상세가 비활성이면 요청하지 않고 이전 회원의 기록을 숨긴다. */
export function useMemberAttendanceRange(
  branchId: string,
  memberId: string | null,
  selection: AttendanceRangeSelection,
  revision: number,
  enabled = true,
) {
  const load = useCallback(
    (
      requestedBranchId: string,
      requestedSelection: AttendanceRangeSelection,
      version: number,
      signal?: AbortSignal,
    ) => {
      if (!memberId) throw new Error('출석 조회 회원이 필요합니다.')
      return loadMemberAttendanceRange(
        requestedBranchId,
        memberId,
        requestedSelection,
        version,
        signal,
      )
    },
    [memberId],
  )
  return useAttendancePeriodQuery(
    branchId,
    selection,
    revision,
    enabled && Boolean(memberId),
    load,
    memberId,
  )
}
