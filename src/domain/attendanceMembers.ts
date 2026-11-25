import type { AttendanceMemberRange, AttendanceMembers } from './adminAttendance.ts'

export type AttendanceMemberFilters = { q: string; includeExpired: boolean }
export type AttendanceMember = AttendanceMembers['members'][number]
export type AttendanceMembersResult = AttendanceMembers
/** 브라우저 loader가 같은 조건으로 확인한 선택 상세이며 목록 API의 DTO와 구분한다. */
export type AttendanceMembersQueryResult = AttendanceMembers & {
  selectedAttendance?: AttendanceMemberRange
}

/** 같은 조회로 표시할 목록과 상세의 대상·기간·기준일·횟수가 모두 일치하는지 확인한다. */
export function matchesAttendanceMemberRange(
  member: AttendanceMember,
  summary: AttendanceMembersResult,
  details: AttendanceMemberRange,
) {
  return (
    details.branchId === summary.branchId &&
    details.memberId === member.memberId &&
    details.startDate === summary.startDate &&
    details.endDate === summary.endDate &&
    details.today === summary.today &&
    details.entries.length === member.count
  )
}
