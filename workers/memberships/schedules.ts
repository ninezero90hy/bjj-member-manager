import type { D1Database, D1DatabaseSession } from '@cloudflare/workers-types'
import { addDays } from '../../src/domain/membership.ts'
import { OWN_MUTATION } from '../business/mutation.ts'
import { AuthError } from '../auth/http.ts'

const SCHEDULE_SCOPE = 's.dojo_id=p.dojo_id AND s.member_id=p.member_id AND s.period_id=p.id'
export const HAS_SCHEDULES = `EXISTS (SELECT 1 FROM membership_schedules s WHERE ${SCHEDULE_SCOPE})`

/** Binds the actual attendance day independently of the period's overall range. */
export function scheduleAt(day: string, column: 'id' | 'purchase_id' | 'start_date' | 'end_date') {
  return `(SELECT s.${column} FROM membership_schedules s WHERE ${SCHEDULE_SCOPE}
    AND ${day} BETWEEN s.start_date AND s.end_date ORDER BY s.start_date DESC, s.id LIMIT 1)`
}

export function scheduleWeeklyDays(day: string) {
  return `coalesce((SELECT q.weekly_attendance_days FROM membership_purchases q
    WHERE q.id=${scheduleAt(day, 'purchase_id')} AND q.dojo_id=p.dojo_id
      AND q.member_id=p.member_id AND q.period_id=p.id), p.weekly_attendance_days)`
}

export type MembershipSchedule = {
  id: string
  purchaseId: string | null
  productName: string | null
  durationMonths: number | null
  startDate: string
  endDate: string
  protectedEndDate: string
  isAdvance: number
}

export async function readSchedules(
  session: D1DatabaseSession,
  dojoId: string,
  memberId: string,
  periodId: string,
) {
  const result = await session
    .prepare(
      `SELECT s.id, s.purchase_id AS purchaseId, q.product_name_snapshot AS productName,
        q.duration_months_snapshot AS durationMonths, s.start_date AS startDate,
        s.end_date AS endDate, s.protected_end_date AS protectedEndDate, s.is_advance AS isAdvance
      FROM membership_schedules s LEFT JOIN membership_purchases q ON q.id=s.purchase_id
      WHERE s.dojo_id=? AND s.member_id=? AND s.period_id=? ORDER BY s.start_date, s.id`,
    )
    .bind(dojoId, memberId, periodId)
    .all<MembershipSchedule>()
  if (!result.success) throw new Error('실제 회원권 일정을 읽지 못했습니다.')
  return result.results
}

export function activeSchedule(schedules: readonly MembershipSchedule[], today: string) {
  return schedules.find((schedule) => schedule.startDate <= today && today <= schedule.endDate)
}

/** Existing periods without a purchase schedule retain their recorded coverage. */
export function materializeLegacySchedule(
  database: D1Database,
  dojoId: string,
  memberId: string,
  periodId: string,
  startDate: string,
  endDate: string,
  operationId: string,
) {
  return database
    .prepare(
      `INSERT INTO membership_schedules
        (id, dojo_id, member_id, period_id, start_date, end_date, protected_end_date, is_advance)
      SELECT ?, ?, ?, ?, ?, ?, ?, 0 WHERE ${OWN_MUTATION}
        AND NOT EXISTS (SELECT 1 FROM membership_schedules WHERE dojo_id=? AND member_id=? AND period_id=?)`,
    )
    .bind(
      periodId,
      dojoId,
      memberId,
      periodId,
      startDate,
      endDate,
      endDate,
      operationId,
      dojoId,
      memberId,
      periodId,
    )
}

type ScheduleDates = Pick<MembershipSchedule, 'startDate' | 'endDate' | 'protectedEndDate'>

export function shiftSchedule(schedule: ScheduleDates, days: number): ScheduleDates {
  return {
    startDate: addDays(schedule.startDate, days),
    endDate: addDays(schedule.endDate, days),
    protectedEndDate: addDays(schedule.protectedEndDate, days),
  }
}

export function scheduleChanges(
  database: D1Database,
  operationId: string,
  before: MembershipSchedule,
  after: ScheduleDates,
  context: {
    operation: 'direct' | 'pause' | 'pause_cancel' | 'pause_return'
    pauseId: string | null
    reason: string
    adminId: string
    now: string
  },
) {
  if (after.startDate > after.endDate || after.startDate > after.protectedEndDate)
    throw new AuthError(
      'MEMBERSHIP_OPERATION_BLOCKED',
      '구매한 이용기간을 유지할 수 없습니다.',
      409,
    )
  return [
    database
      .prepare(
        `INSERT INTO membership_schedule_changes
      (id, schedule_id, change_id, pause_id, operation, before_start_date, before_end_date, before_protected_end_date,
        after_start_date, after_end_date, after_protected_end_date, reason, created_by_admin_id, created_at)
      SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,? WHERE ${OWN_MUTATION}`,
      )
      .bind(
        crypto.randomUUID(),
        before.id,
        operationId,
        context.pauseId,
        context.operation,
        before.startDate,
        before.endDate,
        before.protectedEndDate,
        after.startDate,
        after.endDate,
        after.protectedEndDate,
        context.reason,
        context.adminId,
        context.now,
        operationId,
      ),
    database
      .prepare(
        `UPDATE membership_schedules SET start_date=?,end_date=?,protected_end_date=?
        WHERE id=? AND ${OWN_MUTATION}`,
      )
      .bind(after.startDate, after.endDate, after.protectedEndDate, before.id, operationId),
  ]
}

/** First current or future schedule, suitable for an upcoming date in gaps. */
export function nextSchedule(day: string, column: 'purchase_id' | 'start_date' | 'end_date') {
  return `(SELECT s.${column} FROM membership_schedules s WHERE ${SCHEDULE_SCOPE}
    AND s.end_date>=${day} ORDER BY s.start_date, s.id LIMIT 1)`
}
