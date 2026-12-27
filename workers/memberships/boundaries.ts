import { effectivePeriodId } from './prepaid.ts'
import type { D1Database } from '@cloudflare/workers-types'
import { AuthError, credentialHash } from '../auth/http.ts'
import { mutationDayCondition } from '../business/mutation.ts'
import { isCancelledPurchasePeriod } from './cancelled-period.ts'
import { CURRENT_MEMBER_ACTOR, type MemberActor } from '../members/registration.ts'
import { readMembershipForMutation, reservationDay, type TestReservationClock } from './current.ts'

export { NO_OPEN_PAUSE } from './current.ts'

/** 저장 예약에서도 같은 조건을 사용한다. 출석은 계약에 명시적으로 연결된 기록만 보호한다. */
export const ATTENDANCE_WITHIN_DATES = `NOT EXISTS (SELECT 1 FROM attendances a
  WHERE a.dojo_id=p.dojo_id AND a.member_id=p.member_id AND a.contract_period_id=p.id
    AND (a.attendance_date < ? OR a.attendance_date > ?))`
/** 일정 변경 전의 출석일이 같은 이용권의 변경 후 일정에도 남아 있어야 한다. */
export const ATTENDANCE_WITHIN_UPDATED_SCHEDULES = `NOT EXISTS (
  SELECT 1 FROM attendances a JOIN json_each(?) changed
    ON a.attendance_date BETWEEN json_extract(changed.value, '$.schedule.startDate')
      AND json_extract(changed.value, '$.schedule.endDate')
  WHERE a.dojo_id=p.dojo_id AND a.member_id=p.member_id AND a.contract_period_id=p.id
    AND (a.attendance_date < json_extract(changed.value, '$.after.startDate')
      OR a.attendance_date > json_extract(changed.value, '$.after.endDate')))`
// 기존 소진일 당일 개월권 전환은 시작일을 유지하는 경우에만 한 날짜의 겹침을 보존한다.
export const ADJUSTMENT_OUTSIDE_OTHER_PERIODS = `NOT EXISTS (SELECT 1 FROM membership_periods previous
  WHERE previous.dojo_id=p.dojo_id AND previous.member_id=p.member_id AND previous.id<>p.id
    AND previous.status='active' AND previous.start_date<=? AND previous.end_date>=?
    AND NOT (${isCancelledPurchasePeriod('previous')})
    AND NOT (p.membership_type='months' AND previous.membership_type='sessions'
      AND previous.sessions_ended_on IS NOT NULL AND previous.sessions_ended_on=previous.end_date
      AND p.start_date=previous.sessions_ended_on AND ?=p.start_date))`
/** 충돌 뒤에도 현재 권한·버전·현재 기간을 확인한 경우에만 구체적인 날짜를 반환한다. */
export async function explainBoundaryConflict(
  database: D1Database,
  actor: MemberActor,
  dojoId: string,
  memberId: string,
  key: string,
  now: string,
  periodId: string,
  memberVersion: number,
  periodVersion: number,
  startDate: string,
  endDate: string,
  today: string,
  clock?: TestReservationClock,
): Promise<void> {
  const snapshot = await readMembershipForMutation(database, actor, dojoId, memberId, key, now)
  if (
    snapshot.replay ||
    snapshot.memberVersion !== memberVersion ||
    snapshot.period.id !== periodId ||
    snapshot.period.version !== periodVersion
  )
    return
  const authority = [
    dojoId,
    actor.adminId,
    actor.version,
    await credentialHash(actor.credential),
    now,
  ]
  const dateCondition = mutationDayCondition(reservationDay(today, clock))
  const row = await database
    .withSession('first-primary')
    .prepare(
      `SELECT
    (SELECT a.attendance_date FROM attendances a WHERE a.dojo_id=p.dojo_id AND a.member_id=p.member_id AND a.contract_period_id=p.id AND (a.attendance_date < ? OR a.attendance_date > ?) ORDER BY a.attendance_date LIMIT 1) AS attendanceDate
    FROM members m JOIN membership_periods p ON p.dojo_id=m.dojo_id AND p.member_id=m.id AND p.id=${effectivePeriodId('?')}
    WHERE m.dojo_id=? AND m.id=? AND m.version=? AND m.withdrawn_at IS NULL AND p.id=? AND p.version=?
      AND ${CURRENT_MEMBER_ACTOR} AND ${dateCondition.sql}`,
    )
    .bind(
      startDate,
      endDate,
      today,
      dojoId,
      memberId,
      memberVersion,
      periodId,
      periodVersion,
      ...authority,
      ...dateCondition.bindings,
    )
    .first<{ attendanceDate: string | null }>()
  if (row?.attendanceDate)
    throw new AuthError(
      'CONFLICT',
      `기존 출석일 ${row.attendanceDate}이 이용기간을 벗어납니다.`,
      409,
    )
}

/** 열린 휴회의 범위는 현재 권한과 동일한 기간·버전에서만 안내한다. */
export async function explainOpenPauseConflict(
  database: D1Database,
  actor: MemberActor,
  dojoId: string,
  memberId: string,
  key: string,
  now: string,
  periodId: string,
  memberVersion: number,
  periodVersion: number,
  today: string,
  clock?: TestReservationClock,
): Promise<void> {
  const snapshot = await readMembershipForMutation(database, actor, dojoId, memberId, key, now)
  if (
    snapshot.replay ||
    snapshot.memberVersion !== memberVersion ||
    snapshot.period.id !== periodId ||
    snapshot.period.version !== periodVersion
  )
    return
  const authority = [
    dojoId,
    actor.adminId,
    actor.version,
    await credentialHash(actor.credential),
    now,
  ]
  const dateCondition = mutationDayCondition(reservationDay(today, clock))
  const row = await database
    .withSession('first-primary')
    .prepare(
      `SELECT h.actual_start_date AS startDate, h.actual_end_date AS endDate
    FROM members m JOIN membership_periods p ON p.dojo_id=m.dojo_id AND p.member_id=m.id AND p.id=${effectivePeriodId('?')}
    JOIN membership_pauses h ON h.dojo_id=p.dojo_id AND h.member_id=p.member_id AND h.period_id=p.id
    WHERE m.dojo_id=? AND m.id=? AND m.version=? AND m.withdrawn_at IS NULL AND p.id=? AND p.version=?
      AND h.status='registered' AND h.actual_end_date >= ? AND ${CURRENT_MEMBER_ACTOR} AND ${dateCondition.sql}
    ORDER BY h.actual_start_date LIMIT 1`,
    )
    .bind(
      today,
      dojoId,
      memberId,
      memberVersion,
      periodId,
      periodVersion,
      today,
      ...authority,
      ...dateCondition.bindings,
    )
    .first<{ startDate: string; endDate: string }>()
  if (row)
    throw new AuthError(
      'CONFLICT',
      `이미 등록된 휴회 ${row.startDate}~${row.endDate}가 있습니다.`,
      409,
    )
}
