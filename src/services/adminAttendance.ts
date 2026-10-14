import { requestApi } from './apiRequest'
import {
  parseAttendancePage,
  parseAttendanceCorrection,
  parseManualAttendance,
  parseAttendanceReceipt,
  parseAttendanceChanges,
  parseAttendanceRange,
  parseAttendanceSummary,
  parseAttendanceMemberRange,
  type AttendanceRangeSelection,
} from '../domain/adminAttendance'
import { AdminAuthError } from './adminAuth'

function attendanceErrorCode(body: unknown) {
  if (body && typeof body === 'object' && 'code' in body && typeof body.code === 'string')
    return body.code
  return 'ATTENDANCE_REQUEST_FAILED'
}

/** 선택한 기간을 서버 날짜로 확정하고 페이지 제한 없이 검증된 전체 출석을 반환한다. */
export async function loadAttendanceRange(
  branchId: string,
  selection: AttendanceRangeSelection,
  version: number,
  signal?: AbortSignal,
) {
  const query = new URLSearchParams(selection)
  const { response, body } = await requestApi(
    `/api/admin/dojos/${encodeURIComponent(branchId)}/attendances?${query}`,
    {
      signal,
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { 'X-Bjj-Request': '1', 'X-Bjj-Admin-Version': String(version) },
    },
  )
  if (!response.ok)
    throw new AdminAuthError(
      attendanceErrorCode(body),
      '출석 기록을 불러오지 못했습니다.',
      response.status,
    )
  return parseAttendanceRange(body, branchId, selection)
}

/** 전체 출석 행을 받지 않고 선택 기간의 회원별 출석 횟수를 검증한다. */
export async function loadAttendanceSummary(
  branchId: string,
  selection: AttendanceRangeSelection,
  version: number,
  signal?: AbortSignal,
) {
  const query = new URLSearchParams(selection)
  const { response, body } = await requestApi(
    `/api/admin/dojos/${encodeURIComponent(branchId)}/attendances/summary?${query}`,
    {
      signal,
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { 'X-Bjj-Request': '1', 'X-Bjj-Admin-Version': String(version) },
    },
  )
  if (!response.ok)
    throw new AdminAuthError(
      attendanceErrorCode(body),
      '회원별 출석을 불러오지 못했습니다.',
      response.status,
    )
  return parseAttendanceSummary(body, branchId, selection)
}

/** 회원별 상세는 선택한 회원과 적용 기간이 일치하는 전체 기록만 반환한다. */
export async function loadMemberAttendanceRange(
  branchId: string,
  memberId: string,
  selection: AttendanceRangeSelection,
  version: number,
  signal?: AbortSignal,
) {
  const query = new URLSearchParams(selection)
  const { response, body } = await requestApi(
    `/api/admin/dojos/${encodeURIComponent(branchId)}/members/${encodeURIComponent(memberId)}/attendances/range?${query}`,
    {
      signal,
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { 'X-Bjj-Request': '1', 'X-Bjj-Admin-Version': String(version) },
    },
  )
  if (!response.ok)
    throw new AdminAuthError(
      attendanceErrorCode(body),
      '회원 출석 기록을 불러오지 못했습니다.',
      response.status,
    )
  return parseAttendanceMemberRange(body, branchId, memberId, selection)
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
  const { response, body } = await requestApi(
    `/api/admin/dojos/${encodeURIComponent(branchId)}/${scope}attendances?${query}`,
    {
      signal,
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { 'X-Bjj-Request': '1', 'X-Bjj-Admin-Version': String(version) },
    },
  )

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
  const { response, body } = await requestApi(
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
  const { response, body } = await requestApi(
    `/api/admin/dojos/${encodeURIComponent(branchId)}/members/${encodeURIComponent(memberId)}/attendances/changes?page=${page}`,
    {
      signal,
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { 'X-Bjj-Request': '1', 'X-Bjj-Admin-Version': String(version) },
    },
  )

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
