import {
  parseAttendancePage,
  parseAttendanceCorrection,
  parseManualAttendance,
  parseAttendanceReceipt,
  parseAttendanceChanges,
} from '../domain/adminAttendance'
import { AdminAuthError } from './adminAuth'

function attendanceErrorCode(body: unknown) {
  if (body && typeof body === 'object' && 'code' in body && typeof body.code === 'string')
    return body.code
  return 'ATTENDANCE_REQUEST_FAILED'
}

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
      attendanceErrorCode(body),
      '출석 기록을 불러오지 못했습니다.',
      response.status,
    )
  return parseAttendancePage(body, branchId, memberId, date, page)
}

/** 사유 필수 출석·정정을 같은 키로 재확인하며 확인된 저장 결과만 반환한다. */
export async function saveAdminAttendance(
  branchId: string,
  memberId: string,
  input:
    | import('../domain/adminAttendance').ManualAttendance
    | import('../domain/adminAttendance').AttendanceCorrection,
  attendanceId: string | null,
  key: string,
  csrf: string,
  version: number,
  signal?: AbortSignal,
) {
  const validated = attendanceId ? parseAttendanceCorrection(input) : parseManualAttendance(input)
  const response = await fetch(
    `/api/admin/dojos/${encodeURIComponent(branchId)}/members/${encodeURIComponent(memberId)}/attendances${attendanceId ? `/${encodeURIComponent(attendanceId)}` : ''}`,
    {
      method: attendanceId ? 'PATCH' : 'POST',
      signal,
      credentials: 'same-origin',
      cache: 'no-store',
      headers: {
        'Content-Type': 'application/json',
        'X-Bjj-Request': '1',
        'X-Bjj-Admin-Version': String(version),
        'X-CSRF-Token': csrf,
        'Idempotency-Key': key,
      },
      body: JSON.stringify(validated),
    },
  )
  const body: unknown = await response.json().catch(() => undefined)
  if (!response.ok)
    throw new AdminAuthError(
      attendanceErrorCode(body),
      '출석 요청을 처리하지 못했습니다.',
      response.status,
    )
  const receipt = confirmedAttendance(body, branchId)
  if (
    attendanceId &&
    (receipt.attendanceId !== attendanceId ||
      receipt.outcome !== 'corrected' ||
      !('version' in validated) ||
      typeof validated.version !== 'number' ||
      receipt.version !== validated.version + 1)
  )
    throw new Error('출석 정정 결과를 확인하지 못했습니다.')
  return receipt
}

/** 처리 관리자·사유·변경 전후를 현재 회원 범위로 조회한다. */
export async function loadAttendanceChanges(
  branchId: string,
  memberId: string,
  page: number,
  version: number,
  signal?: AbortSignal,
) {
  const response = await fetch(
    `/api/admin/dojos/${encodeURIComponent(branchId)}/members/${encodeURIComponent(memberId)}/attendances/changes?page=${page}`,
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
      attendanceErrorCode(body),
      '출석 변경 이력을 불러오지 못했습니다.',
      response.status,
    )
  return parseAttendanceChanges(body, branchId, memberId, page)
}

function confirmedAttendance(body: unknown, branchId: string) {
  try {
    return parseAttendanceReceipt(body, branchId)
  } catch {
    throw new Error('출석 저장 결과가 불명확합니다.')
  }
}
