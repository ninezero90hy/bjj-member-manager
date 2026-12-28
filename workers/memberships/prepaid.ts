import { AuthError } from '../auth/http.ts'

/** 운영 조회와 저장은 각각의 한국 날짜를 이 조건에 전달한다. */
export function effectivePeriodId(today: string) {
  return `(CASE WHEN m.reserved_start_date<=${today} THEN m.reserved_period_id ELSE m.current_period_id END)`
}

export function hasPendingReservation(today: string) {
  return `(m.reserved_start_date IS NOT NULL AND m.reserved_start_date>${today})`
}

export function requireNoPendingReservation(pending: boolean) {
  if (pending)
    throw new AuthError('MEMBERSHIP_RESERVATION_PENDING', '예약 회원권을 먼저 환불해주세요.', 409)
}
