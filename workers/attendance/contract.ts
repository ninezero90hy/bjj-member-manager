import type { D1DatabaseSession } from '@cloudflare/workers-types'
import { membershipAttendanceWeek } from '../../src/domain/membership.ts'
import { UNLIMITED_WEEKLY_ATTENDANCE_DAYS } from '../../src/domain/membershipProductTerms.ts'
import { AuthError } from '../auth/http.ts'

const WEEK_COUNT = `(SELECT count(*) FROM attendances weekly
  WHERE weekly.dojo_id = p.dojo_id AND weekly.member_id = p.member_id
    AND weekly.attendance_date BETWEEN ? AND ?)`
export const SAME_DAY_ATTENDANCE = `EXISTS(SELECT 1 FROM attendances daily
  WHERE daily.dojo_id = p.dojo_id AND daily.member_id = p.member_id AND daily.attendance_date = ?)`
export const ATTENDANCE_CONTRACT_ALLOWED = `(
  ${SAME_DAY_ATTENDANCE}
  OR (p.membership_type = 'sessions' AND p.remaining_sessions > 0)
  OR (p.membership_type = 'months' AND (p.weekly_attendance_days = ${UNLIMITED_WEEKLY_ATTENDANCE_DAYS}
    OR ${WEEK_COUNT} < p.weekly_attendance_days))
)`

const PERIOD_PURCHASES = `FROM membership_purchases candidate
  WHERE candidate.dojo_id = p.dojo_id AND candidate.member_id = p.member_id AND candidate.period_id = p.id`
export const ATTENDANCE_CONTRACT_PRODUCT = `LEFT JOIN membership_purchases purchase ON purchase.id = (
  SELECT candidate.id ${PERIOD_PURCHASES} AND candidate.calculated_start_date <= observed.attendanceDay
    ORDER BY candidate.calculated_start_date DESC,candidate.purchased_at DESC,candidate.id LIMIT 1
)`
export const ATTENDANCE_CONTRACT_COLUMNS =
  'contract_period_id,contract_product_id,contract_type,weekly_attendance_days,attended_week_days,remaining_sessions_after,contract_receipt_json'
export const ATTENDANCE_CONTRACT_VALUES = `p.id,purchase.product_id,
  p.membership_type,p.weekly_attendance_days,
  CASE WHEN p.membership_type = 'months' THEN ${WEEK_COUNT} + 1 END,
  CASE WHEN p.membership_type = 'sessions' THEN p.remaining_sessions - 1 END,
  json_object('productName',purchase.product_name_snapshot,
    'startDate',p.start_date,'endDate',p.end_date,
    'remainingDays',CAST(julianday(p.end_date) - julianday(observed.attendanceDay) AS INTEGER) + 1)`

/** 차감은 예약에 연결된 신규 출석 ID가 있을 때만 같은 batch에서 수행한다. */
export function debitAttendanceSession(
  session: D1DatabaseSession,
  dojoId: string,
  memberId: string,
  attendanceId: string,
  now: string,
) {
  return session
    .prepare(
      `UPDATE membership_periods SET remaining_sessions = remaining_sessions - 1,
    version = version + 1, updated_at = ?
    WHERE dojo_id = ? AND member_id = ? AND membership_type = 'sessions' AND id = (
      SELECT contract_period_id FROM attendances WHERE id = ? AND dojo_id = ? AND member_id = ?
    )`,
    )
    .bind(now, dojoId, memberId, attendanceId, dojoId, memberId)
}

/** 기존 자격 조건을 통과한 회원의 당일 중복·주 한도·잔여를 동일 SQL 기준으로 확인한다. */
export async function requireAttendanceContract(
  session: D1DatabaseSession,
  dojoId: string,
  memberId: string,
  periodId: string,
  today: string,
) {
  const { startDate, endDate } = membershipAttendanceWeek(today)
  const row = await session
    .prepare(
      `SELECT p.membership_type AS type, ${ATTENDANCE_CONTRACT_ALLOWED} AS allowed
    FROM membership_periods p WHERE p.dojo_id = ? AND p.member_id = ? AND p.id = ?`,
    )
    .bind(today, startDate, endDate, dojoId, memberId, periodId)
    .first<{ type: string; allowed: number }>()
  if (!row || (row.type !== 'months' && row.type !== 'sessions'))
    throw new Error('출석 약정 조회에 실패했습니다.')
  if (row.allowed === 1) return
  if (row.type === 'sessions')
    throw new AuthError(
      'MEMBERSHIP_SESSIONS_EXHAUSTED',
      '남은 횟수가 없어 출석할 수 없습니다.',
      409,
    )
  throw new AuthError('MEMBERSHIP_WEEKLY_LIMIT', '이번 주(월~일) 출석 한도에 도달했습니다.', 409)
}
