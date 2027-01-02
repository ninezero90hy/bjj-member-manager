import { noOpenPause } from '../memberships/current.ts'
import { exhaustedPauseStatements } from '../memberships/exhausted-pauses.ts'
import type { D1DatabaseSession } from '@cloudflare/workers-types'
import { membershipAttendanceWeek } from '../../src/domain/membership.ts'
import { UNLIMITED_WEEKLY_ATTENDANCE_DAYS } from '../../src/domain/membershipProductTerms.ts'
import { AuthError } from '../auth/http.ts'
import { HAS_SCHEDULES, scheduleAt, scheduleWeeklyDays } from '../memberships/schedules.ts'

export const WEEK_COUNT = `(SELECT count(*) FROM attendances weekly
  WHERE weekly.dojo_id = p.dojo_id AND weekly.member_id = p.member_id
    AND weekly.attendance_date BETWEEN ? AND ?
    AND (p.weekly_attendance_floor IS NULL OR weekly.attendance_date >= p.weekly_attendance_floor))`
const FINAL_ATTENDANCE_REASON = '마지막 출석으로 남은 횟수를 모두 사용했습니다.'
export const SAME_DAY_ATTENDANCE = `EXISTS(SELECT 1 FROM attendances daily
  WHERE daily.dojo_id = p.dojo_id AND daily.member_id = p.member_id AND daily.attendance_date = ?)`
const ATTENDANCE_DAY = 'observed.attendanceDay'
const ATTENDANCE_WEEKLY_DAYS = scheduleWeeklyDays(ATTENDANCE_DAY)
export const ATTENDANCE_CONTRACT_ALLOWED = `EXISTS(SELECT 1 FROM (SELECT ? AS attendanceDay) observed
  WHERE (NOT ${HAS_SCHEDULES} OR ${scheduleAt(ATTENDANCE_DAY, 'id')} IS NOT NULL)
  AND (
    ${SAME_DAY_ATTENDANCE}
    OR (p.membership_type = 'sessions' AND p.sessions_ended_on IS NULL AND p.remaining_sessions > 0)
    OR (p.membership_type = 'months' AND (${ATTENDANCE_WEEKLY_DAYS} = ${UNLIMITED_WEEKLY_ATTENDANCE_DAYS}
      OR ${WEEK_COUNT} < ${ATTENDANCE_WEEKLY_DAYS}))
  ))`

const PERIOD_PURCHASES = `FROM membership_purchases candidate
  WHERE candidate.dojo_id = p.dojo_id AND candidate.member_id = p.member_id AND candidate.period_id = p.id`
export const ATTENDANCE_CONTRACT_PRODUCT = `LEFT JOIN membership_purchases purchase ON purchase.id = CASE
  WHEN ${HAS_SCHEDULES} THEN ${scheduleAt(ATTENDANCE_DAY, 'purchase_id')}
  ELSE
  (SELECT candidate.id ${PERIOD_PURCHASES} AND (candidate.calculated_start_date <= observed.attendanceDay
    OR json_type(candidate.sales_terms_snapshot_json,'$.reservationTerm')='object')
    ORDER BY candidate.calculated_start_date DESC,candidate.purchased_at DESC,candidate.id LIMIT 1)
  END`
export const ATTENDANCE_CONTRACT_COLUMNS =
  'contract_period_id,contract_product_id,contract_type,weekly_attendance_days,attended_week_days,remaining_sessions_after,contract_receipt_json'
const ATTENDANCE_RECEIPT_END_DATE = `CASE WHEN p.membership_type = 'sessions' AND p.remaining_sessions = 1
  THEN observed.attendanceDay ELSE coalesce(${scheduleAt(ATTENDANCE_DAY, 'end_date')}, p.end_date) END`
export const ATTENDANCE_CONTRACT_VALUES = `p.id,purchase.product_id,
  p.membership_type,${ATTENDANCE_WEEKLY_DAYS},
  CASE WHEN p.membership_type = 'months' THEN ${WEEK_COUNT} + 1 END,
  CASE WHEN p.membership_type = 'sessions' THEN p.remaining_sessions - 1 END,
  json_object('productName',purchase.product_name_snapshot,
    'startDate',coalesce(${scheduleAt(ATTENDANCE_DAY, 'start_date')},p.start_date),'endDate',${ATTENDANCE_RECEIPT_END_DATE},
    'remainingDays',CAST(julianday(${ATTENDANCE_RECEIPT_END_DATE}) - julianday(observed.attendanceDay) AS INTEGER) + 1)`

const NEW_SESSION_ATTENDANCE = `a.id = ? AND a.dojo_id = ? AND a.member_id = ? AND a.contract_type = 'sessions'
  AND p.id = a.contract_period_id AND p.dojo_id = a.dojo_id AND p.member_id = a.member_id
  AND p.membership_type = 'sessions' AND p.sessions_ended_on IS NULL
  AND p.remaining_sessions = a.remaining_sessions_after + 1`

/** 신규 출석 ID로만 차감하고 마지막 출석의 종료일과 이력을 같은 배치에서 확정한다. */
export function recordAttendanceSessionUse(
  session: D1DatabaseSession,
  dojoId: string,
  memberId: string,
  attendanceId: string,
  operationId: string,
  now: string,
) {
  const attendance = [attendanceId, dojoId, memberId]
  return [
    session
      .prepare(
        `INSERT INTO membership_session_ends
      (id, dojo_id, member_id, period_id, source, attendance_id, before_end_date, ended_on, before_remaining_sessions, reason, created_at)
      SELECT p.id, p.dojo_id, p.member_id, p.id, 'attendance', a.id, p.end_date, a.attendance_date, p.remaining_sessions, ?, a.created_at
      FROM membership_periods p JOIN attendances a ON ${NEW_SESSION_ATTENDANCE}
      WHERE a.remaining_sessions_after = 0`,
      )
      .bind(FINAL_ATTENDANCE_REASON, ...attendance),
    ...exhaustedPauseStatements(session, dojoId, memberId, attendanceId),
    session
      .prepare(
        `UPDATE membership_periods AS p SET remaining_sessions = a.remaining_sessions_after,
      end_date = CASE WHEN a.remaining_sessions_after = 0 THEN a.attendance_date ELSE p.end_date END,
      sessions_ended_on = CASE WHEN a.remaining_sessions_after = 0 THEN a.attendance_date END,
      version = p.version + 1, updated_at = ?
      FROM attendances a WHERE ${NEW_SESSION_ATTENDANCE}`,
      )
      .bind(now, ...attendance),
    // 감사가 있어야 휴회가 취소된다. 소진 필수 쓰기가 0행이면 영수증 NOT NULL 제약으로 배치 전체를 되돌린다.
    session
      .prepare(
        `UPDATE idempotency_requests SET response_status=NULL
         WHERE id=? AND dojo_id=? AND EXISTS (
           SELECT 1 FROM attendances a
           WHERE a.id=? AND a.dojo_id=? AND a.member_id=? AND a.contract_type='sessions'
             AND a.remaining_sessions_after=0 AND NOT EXISTS (
               SELECT 1 FROM membership_periods p JOIN membership_session_ends e
                 ON e.dojo_id=p.dojo_id AND e.member_id=p.member_id AND e.period_id=p.id
               WHERE p.id=a.contract_period_id AND p.dojo_id=a.dojo_id AND p.member_id=a.member_id
                 AND e.attendance_id=a.id AND e.ended_on=a.attendance_date
                 AND p.remaining_sessions=0 AND p.sessions_ended_on=a.attendance_date
                 AND p.end_date=a.attendance_date AND ${noOpenPause('a.attendance_date')}))`,
      )
      .bind(operationId, dojoId, ...attendance),
  ]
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
    .bind(today, today, startDate, endDate, dojoId, memberId, periodId)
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
