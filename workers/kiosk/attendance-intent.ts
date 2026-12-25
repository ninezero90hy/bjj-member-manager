import { credentialHash } from '../auth/http.ts'
import { KIOSK_IDLE_MS } from '../../src/domain/kioskLookup.ts'

const RESPONSE_LIMIT_MS = 15_000
export const ATTENDANCE_RETRY_WINDOW_MS = KIOSK_IDLE_MS + 2 * RESPONSE_LIMIT_MS
export const ATTENDANCE_INTENT_LIFETIME_MS = KIOSK_IDLE_MS + ATTENDANCE_RETRY_WINDOW_MS
export const ATTENDANCE_LOOKUP_SUFFIX = ':attendance'

/** 실제 회원 선택에서 발급한 표시 대상·업무일·저장 키만 재확인에 쓸 수 있다. */
export function kioskAttendanceIntentHash(token: string, key: string, day: string) {
  return credentialHash(JSON.stringify(['kiosk.attendance.intent', token, key, day]))
}
