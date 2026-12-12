import type { AttendanceMemberRange, AttendanceMembers } from './adminAttendance.ts'

export type AttendanceMemberFilters = { q: string; includeExpired: boolean; productIds?: string[] }

export const DEFAULT_ATTENDANCE_PAGE_MEMBER_FILTERS = {
  q: '',
  includeExpired: false,
} as const satisfies AttendanceMemberFilters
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

/** 회원권 상품 ID 조회 조건을 응답 URL과 업무 API에서 같은 규칙으로 검증한다. */
export function parseAttendanceProductIds(value: string | null): string[] {
  if (!value) return []
  const ids = value.split(',')
  if (ids.some((id) => !/^[A-Za-z0-9_-]{1,100}$/.test(id)))
    throw new RangeError('회원권 상품 조회 조건을 확인해주세요.')
  return [...new Set(ids)]
}

export const ATTENDANCE_PRODUCT_FILTER_ERROR = '이 지점의 회원권 상품 조회 조건을 확인해주세요.'
