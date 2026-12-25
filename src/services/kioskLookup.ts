import { requestApi } from './apiRequest'
import { parseKioskLookup, parseKioskSelection } from '../domain/kioskLookup'
import { AdminAuthError } from './adminAuth'
import { KioskClosedError } from './kioskAttendance'
async function kioskRequest(
  path: string,
  branchId: string,
  body: unknown,
  signal?: AbortSignal,
  attendanceKey?: string,
): Promise<unknown> {
  const requestedAt = performance.now()
  const { response, body: result } = await requestApi(
    `/api/kiosk/${path}?branchId=${encodeURIComponent(branchId)}`,
    {
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      signal,
      headers: {
        'Content-Type': 'application/json',
        'X-Bjj-Request': '1',
        ...(attendanceKey ? { 'Idempotency-Key': attendanceKey } : {}),
      },
      body: JSON.stringify(body),
    },
  )

  if (!response.ok) {
    if (
      response.status === 409 &&
      result !== null &&
      typeof result === 'object' &&
      'code' in result &&
      result.code === 'KIOSK_ATTENDANCE_CLOSED'
    )
      throw new KioskClosedError(response, requestedAt)
    const message = (() => {
      if (response.status === 401)
        return '기기 연결이 해제됐거나 만료됐습니다. 관리자에게 확인해주세요.'
      if (response.status === 429) return '조회가 너무 잦습니다. 잠시 후 다시 입력해주세요.'
      if (response.status === 409)
        return '선택이 만료됐거나 회원 정보가 변경됐습니다. 다시 입력해주세요.'
      return '회원 정보를 확인하지 못했습니다. 다시 시도해주세요.'
    })()
    throw new AdminAuthError('KIOSK_REQUEST_FAILED', message, response.status)
  }
  return result
}
/** 뒤 네 자리를 URL·브라우저 저장소에 남기지 않고 기기 전용 API로 조회한다. */
export async function lookupRegisteredKiosk(
  branchId: string,
  lastFour: string,
  signal?: AbortSignal,
) {
  return parseKioskLookup(await kioskRequest('member-lookups', branchId, { lastFour }, signal))
}
/** 후보의 불투명 토큰만 전송하고 현재 회원권의 최소 응답을 검증한다. */
export async function selectRegisteredKiosk(
  branchId: string,
  selectionToken: string,
  signal?: AbortSignal,
  attendanceKey?: string,
) {
  return parseKioskSelection(
    await kioskRequest('member-selections', branchId, { selectionToken }, signal, attendanceKey),
  )
}
