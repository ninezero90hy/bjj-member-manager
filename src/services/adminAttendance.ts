import { parseAttendancePage } from '../domain/adminAttendance'
import { AdminAuthError } from './adminAuth'

/** 출석 응답을 가상 자료로 보충하지 않고 요청한 지점·회원·날짜와 대조한다. */
export async function loadAdminAttendance(
  branchId: string,
  memberId: string | null,
  date: string | null,
  page: number,
  version: number,
  signal?: AbortSignal,
) {
  const scope = memberId ? `members/${encodeURIComponent(memberId)}/` : ''
  const query = new URLSearchParams({ page: String(page) })
  if (date) query.set('date', date)
  const response = await fetch(
    `/api/admin/dojos/${encodeURIComponent(branchId)}/${scope}attendances?${query}`,
    {
      signal,
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { 'X-Bjj-Request': '1', 'X-Bjj-Admin-Version': String(version) },
    },
  )
  const body: unknown = await response.json().catch(() => undefined)
  if (!response.ok)
    throw new AdminAuthError(
      'ATTENDANCE_REQUEST_FAILED',
      '출석 기록을 불러오지 못했습니다.',
      response.status,
    )
  return parseAttendancePage(body, branchId, memberId, date, page)
}
