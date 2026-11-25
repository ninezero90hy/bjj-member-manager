import { parseAttendanceMembers, type AttendanceRangeSelection } from '../domain/adminAttendance'
import {
  type AttendanceMemberFilters,
  type AttendanceMembersQueryResult,
} from '../domain/attendanceMembers'
import { AdminAuthError } from './adminAuth'
import { requestApi } from './apiRequest'

/** 서버가 선별한 대상의 기간 집계만 받으며 별도 회원·요약 조회를 합치지 않는다. */
export async function loadAttendanceMembers(
  branchId: string,
  selection: AttendanceRangeSelection,
  filters: AttendanceMemberFilters,
  version: number,
  signal?: AbortSignal,
  selectedMemberId?: string,
): Promise<AttendanceMembersQueryResult> {
  const query = new URLSearchParams({
    ...selection,
    q: filters.q.trim(),
    includeExpired: String(filters.includeExpired),
  })
  if (selectedMemberId) query.set('selectedMemberId', selectedMemberId)
  const { response, body } = await requestApi(
    `/api/admin/dojos/${encodeURIComponent(branchId)}/attendances/members?${query}`,
    {
      signal,
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { 'X-Bjj-Request': '1', 'X-Bjj-Admin-Version': String(version) },
    },
  )
  signal?.throwIfAborted()
  if (!response.ok) {
    const code =
      body && typeof body === 'object' && 'code' in body && typeof body.code === 'string'
        ? body.code
        : 'ATTENDANCE_REQUEST_FAILED'
    throw new AdminAuthError(code, '회원별 출석을 불러오지 못했습니다.', response.status)
  }
  return parseAttendanceMembers(
    body,
    branchId,
    selection,
    filters.q,
    filters.includeExpired,
    selectedMemberId,
  )
}
