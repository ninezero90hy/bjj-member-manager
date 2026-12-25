import { requestApi } from './apiRequest'
import {
  KIOSK_ATTENDANCE_DAY_HEADER,
  KIOSK_ATTENDANCE_RETRY_HEADER,
  KIOSK_CLOSED_MESSAGE,
  KIOSK_FULL_NAME_FORMAT,
  KIOSK_RECEIPT_NAME_HEADER,
  KIOSK_RECEIPT_TERMS_HEADER,
  KIOSK_RECEIPT_WEEKLY_HEADER,
  parseKioskAttendance,
  type KioskAttendance,
} from '../domain/kioskAttendance'
import { parseKioskSelection, type KioskSelection } from '../domain/kioskLookup'
import { AdminAuthError } from './adminAuth'
import { readKioskClockSample, type KioskClockSample } from './kioskClock'
export type KioskAttendanceView = Omit<KioskAttendance, 'displayName'> & {
  displayName?: string
}

const REJECTION_MESSAGES: Readonly<Record<string, string>> = {
  MEMBERSHIP_REFUNDED: '환불로 이용이 중지됐습니다.',
  MEMBERSHIP_WEEKLY_LIMIT: '이번 주(월~일) 출석 한도에 도달했습니다.',
  MEMBERSHIP_SESSIONS_EXHAUSTED: '남은 횟수가 없어 출석할 수 없습니다.',
  MEMBERSHIP_PAUSED: '휴회 중에는 출석할 수 없습니다.',
  MEMBERSHIP_EXPIRED: '회원권이 만료되어 출석할 수 없습니다.',
  MEMBERSHIP_NOT_STARTED: '회원권 시작일 전에는 출석할 수 없습니다.',
  SELECTION_EXPIRED: '선택이 만료됐거나 회원 정보가 변경됐습니다. 다시 입력해주세요.',
  ATTENDANCE_CHANGED: '저장 전에 이용 상태가 변경됐습니다. 다시 확인해주세요.',
  IDEMPOTENCY_CONFLICT: '요청 정보를 확인할 수 없습니다.',
}
const CONFIRMED_REJECTION_STATUSES = [400, 403, 404, 409]

export function isConfirmedAttendanceRejection(error: unknown): error is AdminAuthError {
  return error instanceof AdminAuthError && CONFIRMED_REJECTION_STATUSES.includes(error.status)
}
export class KioskAttendanceRejectionError extends AdminAuthError {
  readonly member: KioskSelection

  constructor(code: string, message: string, status: number, member: KioskSelection) {
    super(code, message, status)
    this.member = member
  }
}

export class KioskClosedError extends AdminAuthError {
  readonly clock: KioskClockSample | undefined

  constructor(response: Response, requestedAt: number) {
    super('KIOSK_ATTENDANCE_CLOSED', KIOSK_CLOSED_MESSAGE, response.status)
    this.clock = readKioskClockSample(response, requestedAt)
  }
}

function verifiedRejectionMember(value: unknown) {
  if (!value || typeof value !== 'object' || !('member' in value)) return undefined
  try {
    return parseKioskSelection(value.member)
  } catch {
    return undefined
  }
}

/** 원문 토큰은 POST 본문에만 보내고 동일 키로 저장 결과를 확인한다. 서버 메시지를 그대로 노출하지 않는다. */
export async function saveKioskAttendance(
  branchId: string,
  selectionToken: string,
  key: string,
  signal: AbortSignal,
  selection: { today: string; retry: boolean },
): Promise<KioskAttendanceView> {
  const requestedAt = performance.now()
  const { response, body: decoded } = await requestApi(
    `/api/kiosk/check-ins?branchId=${encodeURIComponent(branchId)}`,
    {
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      signal,
      headers: {
        'Content-Type': 'application/json',
        'X-Bjj-Request': '1',
        'Idempotency-Key': key,
        [KIOSK_ATTENDANCE_DAY_HEADER]: selection.today,
        ...(selection.retry ? { [KIOSK_ATTENDANCE_RETRY_HEADER]: '1' } : {}),
        [KIOSK_RECEIPT_TERMS_HEADER]: '1',
        [KIOSK_RECEIPT_WEEKLY_HEADER]: '1',
      },
      body: JSON.stringify({ selectionToken }),
    },
  )
  if (!response.ok) {
    const code =
      decoded &&
      typeof decoded === 'object' &&
      'code' in decoded &&
      typeof decoded.code === 'string'
        ? decoded.code
        : 'ATTENDANCE_FAILED'
    if (response.status === 409 && code === 'KIOSK_ATTENDANCE_CLOSED')
      throw new KioskClosedError(response, requestedAt)
    const message = (() => {
      if (response.status === 401)
        return '기기 연결이 해제됐거나 만료됐습니다. 관리자에게 확인해주세요.'
      if (response.status === 429)
        return '요청이 너무 잦습니다. 잠시 후 같은 요청으로 확인해주세요.'
      const reason = REJECTION_MESSAGES[code]
      if (reason) return reason
      if (CONFIRMED_REJECTION_STATUSES.includes(response.status))
        return '출석이 저장되지 않았습니다.'
      return '출석 저장 결과를 확인하지 못했습니다. 같은 요청으로 다시 확인해주세요.'
    })()
    const member = verifiedRejectionMember(decoded)
    if (member && response.status === 409)
      throw new KioskAttendanceRejectionError(code, message, response.status, member)
    throw new AdminAuthError(code, message, response.status)
  }
  const { displayName, ...receipt } = parseKioskAttendance(decoded)
  if (response.headers.get(KIOSK_RECEIPT_NAME_HEADER) !== KIOSK_FULL_NAME_FORMAT) return receipt
  return { ...receipt, displayName }
}
