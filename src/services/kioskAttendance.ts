import { parseKioskAttendance } from '../domain/kioskAttendance'
import { AdminAuthError } from './adminAuth'
const SAVE_RESPONSE_TIMEOUT_MS = 15_000
const REJECTION_MESSAGES: Readonly<Record<string, string>> = {
  MEMBERSHIP_REFUNDED: '환불로 이용이 중지됐습니다. 안내 데스크에 확인해주세요.',
  MEMBERSHIP_PAUSED: '휴회 중에는 출석할 수 없습니다.',
  MEMBERSHIP_EXPIRED: '회원권이 만료되어 출석할 수 없습니다.',
  MEMBERSHIP_NOT_STARTED: '회원권 시작일 전에는 출석할 수 없습니다.',
  SELECTION_EXPIRED: '선택이 만료됐거나 회원 정보가 변경됐습니다. 다시 입력해주세요.',
  ATTENDANCE_CHANGED: '저장 전에 이용 상태가 변경됐습니다. 다시 확인해주세요.',
  IDEMPOTENCY_CONFLICT: '요청 정보를 확인할 수 없습니다. 안내 데스크에 확인해주세요.',
}
/** 원문 토큰은 POST 본문에만 보내고 동일 키로 저장 결과를 확인한다. 서버 메시지를 그대로 노출하지 않는다. */
export async function saveKioskAttendance(
  branchId: string,
  selectionToken: string,
  key: string,
  signal: AbortSignal,
) {
  const requestController = new AbortController()
  const cancel = () => requestController.abort()
  if (signal.aborted) cancel()
  signal.addEventListener('abort', cancel, { once: true })
  const timeout = setTimeout(cancel, SAVE_RESPONSE_TIMEOUT_MS)
  try {
    const response = await fetch(`/api/kiosk/check-ins?branchId=${encodeURIComponent(branchId)}`, {
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      signal: requestController.signal,
      headers: { 'Content-Type': 'application/json', 'X-Bjj-Request': '1', 'Idempotency-Key': key },
      body: JSON.stringify({ selectionToken }),
    })
    const decoded: unknown = await response.json().catch(() => undefined)
    if (!response.ok) {
      const code =
        decoded &&
        typeof decoded === 'object' &&
        'code' in decoded &&
        typeof decoded.code === 'string'
          ? decoded.code
          : 'ATTENDANCE_FAILED'
      const message = (() => {
        if (response.status === 401)
          return '기기 연결이 해제됐거나 만료됐습니다. 관리자에게 확인해주세요.'
        if (response.status === 429)
          return '요청이 너무 잦습니다. 잠시 후 같은 요청으로 확인해주세요.'
        return (
          REJECTION_MESSAGES[code] ??
          '출석 저장 결과를 확인하지 못했습니다. 같은 요청으로 다시 확인해주세요.'
        )
      })()
      throw new AdminAuthError(code, message, response.status)
    }
    return parseKioskAttendance(decoded)
  } finally {
    clearTimeout(timeout)
    signal.removeEventListener('abort', cancel)
  }
}
