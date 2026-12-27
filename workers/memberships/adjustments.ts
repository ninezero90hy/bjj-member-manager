import { effectivePeriodId, hasPendingReservation, requireNoPendingReservation } from './prepaid.ts'
import type { D1Database } from '@cloudflare/workers-types'
import { calculateMembershipEndDate, daysUntil, seoulDateAt } from '../../src/domain/membership.ts'
import {
  adjustmentNeighbors,
  adjustmentStartIssue,
  adjustmentStartRange,
  parseMembershipAdjustment,
  RESERVATION_STARTED,
  type AdjustmentDateField,
  type MembershipAdjustment,
} from '../../src/domain/membershipAdjustment.ts'
import { commitBusinessMutation, mutationDayCondition, OWN_MUTATION } from '../business/mutation.ts'
import { CURRENT_MEMBER_ACTOR, type MemberActor } from '../members/registration.ts'
import { ADJUSTMENT_OUTSIDE_OTHER_PERIODS, explainOpenPauseConflict } from './boundaries.ts'
import { AuthError, credentialHash } from '../auth/http.ts'
import {
  MEMBERSHIP_PERIOD_DATES_EDITABLE,
  NO_OPEN_PAUSE,
  readMembershipForMutation,
  reservationDay,
  type TestReservationClock,
} from './current.ts'
import {
  CORRECTABLE_MONTHLY_START,
  monthlyHistoryClear,
  PREVIOUS_MONTHLY_PURCHASE_PERIOD,
} from './monthly-date-boundary.ts'
import { activeSchedule, readSchedules, scheduleChanges } from './schedules.ts'

const OPERATION = 'membership_adjustment'
const VERSION_CONFLICT = '이용기간이 변경됐습니다. 최신 정보를 다시 불러와주세요.'
const OUTSIDE_ATTENDANCE = `SELECT a.attendance_date FROM attendances a
  WHERE a.dojo_id=p.dojo_id AND a.member_id=p.member_id AND a.contract_period_id=p.id
    AND a.attendance_date BETWEEN ? AND ?
    AND (a.attendance_date < ? OR a.attendance_date > ?)
  ORDER BY a.attendance_date LIMIT 1`

/** 기간 변경 화면이 거절된 날짜를 최신 기준 아래에 표시할 수 있도록 한다. */
export class ScheduleDateError extends AuthError {
  readonly field: AdjustmentDateField

  constructor(field: AdjustmentDateField, message: string, status = 409) {
    super(status === 409 ? 'CONFLICT' : 'INVALID_INPUT', message, status)
    this.field = field
  }
}

/** 이용 중인 기간의 끝 또는 결제된 시작 전 일정 한 건을 직접 변경한다. */
export function createMembershipAdjustmentStore(
  database: D1Database,
  clock?: TestReservationClock,
) {
  return {
    async adjust(
      actor: MemberActor,
      dojoId: string,
      memberId: string,
      input: MembershipAdjustment,
      key: string,
      now: string,
      retired = false,
    ) {
      const validated = parseMembershipAdjustment(input)
      const { memberVersion, periodId, periodVersion, endDate, reason } = validated
      const today = seoulDateAt(new Date(now))
      const payload = { memberId, ...validated }
      const receipt = { branchId: dojoId, targetId: memberId, version: memberVersion + 1 }
      const replay = () =>
        commitBusinessMutation(
          database,
          actor,
          dojoId,
          key,
          now,
          OPERATION,
          payload,
          receipt,
          { sql: '0', bindings: [] },
          () => [],
        )
      try {
        const snapshot = await readMembershipForMutation(
          database,
          actor,
          dojoId,
          memberId,
          key,
          now,
        )
        if (snapshot.replay) return replay()
        if (retired)
          throw new AuthError('CONFLICT', '회원 상세에서 이용기간 변경을 다시 열어주세요.', 409)
        requireNoPendingReservation(snapshot.pendingReservation)
        const period = snapshot.period
        if (
          snapshot.memberVersion !== memberVersion ||
          period.id !== periodId ||
          period.version !== periodVersion
        )
          throw new AuthError('CONFLICT', VERSION_CONFLICT, 409)
        if (snapshot.hasOpenPause)
          await explainOpenPauseConflict(
            database,
            actor,
            dojoId,
            memberId,
            key,
            now,
            periodId,
            memberVersion,
            periodVersion,
            today,
            clock,
          )
        if (!snapshot.generalEditable || snapshot.hasOpenPause)
          throw new AuthError('CONFLICT', '현재 이용기간의 변경 자격을 확인해주세요.', 409)

        const session = database.withSession('first-primary')
        const schedules =
          period.type === 'months' ? await readSchedules(session, dojoId, memberId, periodId) : []
        const selected = validated.scheduleId
          ? schedules.find((schedule) => schedule.id === validated.scheduleId)
          : (activeSchedule(schedules, today) ??
            schedules.find((schedule) => schedule.startDate > today))
        if ((schedules.length || validated.scheduleId) && !selected)
          throw new AuthError('CONFLICT', '변경할 회원권을 다시 선택해주세요.', 409)
        const before = selected ?? period
        const pending = before.startDate > today
        const startDate = validated.startDate ?? before.startDate
        const moveStart = startDate !== before.startDate
        const singleMonthlyPurchase =
          !!selected?.purchaseId && !selected.isAdvance && schedules.length === 1
        const correctStart = singleMonthlyPurchase && (moveStart || pending)
        if (before.endDate < today || (pending && !selected?.isAdvance && !correctStart))
          throw new AuthError('CONFLICT', '현재 이용기간의 변경 자격을 확인해주세요.', 409)
        if (!correctStart && !pending && (moveStart || validated.expectedPending))
          throw new ScheduleDateError('startDate', RESERVATION_STARTED)
        if (!correctStart && moveStart && selected?.durationMonths) {
          const { previous, next } = adjustmentNeighbors(schedules, selected)
          const range = adjustmentStartRange(
            today,
            selected.durationMonths,
            previous?.endDate,
            next?.startDate,
          )
          const startIssue = adjustmentStartIssue(startDate, range)
          if (startIssue) throw new ScheduleDateError('startDate', startIssue)
        }
        if (
          endDate < today ||
          endDate < startDate ||
          (pending && !correctStart && startDate < today)
        )
          throw new ScheduleDateError(
            'endDate',
            '오늘과 시작일을 기준으로 이용기간을 확인해주세요.',
            400,
          )
        if (!moveStart && endDate === before.endDate)
          throw new AuthError('INVALID_INPUT', '변경할 이용기간을 입력해주세요.')
        if (period.type === 'sessions' && endDate < before.endDate)
          throw new ScheduleDateError(
            'endDate',
            '횟수권은 마지막 이용일을 늦출 수만 있습니다.',
            400,
          )
        const scheduledEnd =
          pending && moveStart && selected?.durationMonths
            ? calculateMembershipEndDate(startDate, selected.durationMonths)
            : (selected?.protectedEndDate ?? endDate)
        const protectedEndDate = correctStart && moveStart ? endDate : scheduledEnd
        if (pending && !correctStart && endDate < protectedEndDate)
          throw new ScheduleDateError(
            'endDate',
            `마지막 이용일은 ${protectedEndDate} 이후로 선택해주세요.`,
            400,
          )
        const otherSchedules = schedules.filter((schedule) => schedule.id !== selected?.id)
        if (
          otherSchedules.some(
            (schedule) => schedule.startDate <= endDate && schedule.endDate >= startDate,
          )
        )
          throw new ScheduleDateError('endDate', '변경할 이용기간이 다른 회원권과 겹칩니다.')
        const changedSchedules = [...otherSchedules, { startDate, endDate }]
        const aggregateStart = changedSchedules.reduce(
          (first, row) => (row.startDate < first ? row.startDate : first),
          startDate,
        )
        const aggregateEnd = changedSchedules.reduce(
          (last, row) => (row.endDate > last ? row.endDate : last),
          endDate,
        )
        const overlapBindings = [endDate, startDate, startDate]
        const attendanceBindings = [before.startDate, before.endDate, startDate, endDate]
        const dateCondition = mutationDayCondition(reservationDay(today, clock))
        const monthlyHistory = monthlyHistoryClear(PREVIOUS_MONTHLY_PURCHASE_PERIOD)
        const historyBindings = [periodId, startDate, null, null, startDate, startDate]
        const correctionSelect = correctStart
          ? `(${CORRECTABLE_MONTHLY_START}) AS correctable, (${monthlyHistory}) AS historyClear`
          : '1 AS correctable, 1 AS historyClear'
        const databasePeriod = await session
          .prepare(
            `SELECT ${ADJUSTMENT_OUTSIDE_OTHER_PERIODS} AS allowed, (${OUTSIDE_ATTENDANCE}) AS attendanceDate, ${correctionSelect}
            FROM members m JOIN membership_periods p
              ON p.dojo_id=m.dojo_id AND p.member_id=m.id AND p.id=${effectivePeriodId('?')}
            WHERE m.dojo_id=? AND m.id=? AND m.version=? AND m.withdrawn_at IS NULL
              AND p.id=? AND p.version=? AND ${CURRENT_MEMBER_ACTOR} AND ${dateCondition.sql}`,
          )
          .bind(
            ...overlapBindings,
            ...attendanceBindings,
            ...(correctStart ? historyBindings : []),
            today,
            dojoId,
            memberId,
            memberVersion,
            periodId,
            periodVersion,
            dojoId,
            actor.adminId,
            actor.version,
            await credentialHash(actor.credential),
            now,
            ...dateCondition.bindings,
          )
          .first<{
            allowed: number
            attendanceDate: string | null
            correctable: number
            historyClear: number
          }>()
        if (correctStart && databasePeriod?.correctable !== 1)
          throw new ScheduleDateError(
            'startDate',
            '수납이 확인되고 출석이나 후속 처리가 없는 회원권만 시작일을 변경할 수 있습니다.',
          )
        if (correctStart && databasePeriod?.historyClear !== 1)
          throw new ScheduleDateError(
            'startDate',
            '이전 회원권과 겹치지 않는 시작일을 선택해주세요.',
          )
        if (databasePeriod?.allowed === 0)
          throw new ScheduleDateError('endDate', '변경할 이용기간이 다른 회원권과 겹칩니다.')
        if (databasePeriod?.attendanceDate)
          throw new ScheduleDateError(
            'endDate',
            `기존 출석일 ${databasePeriod.attendanceDate}이 이용기간을 벗어납니다.`,
          )

        // 버전은 모든 일정 쓰기에서 함께 증가한다. 순서 조건도 일괄 쓰기에서 다시 검사한다.
        const orderCondition =
          selected && moveStart
            ? {
                sql: `AND NOT EXISTS (SELECT 1 FROM membership_schedules s
                WHERE s.dojo_id=p.dojo_id AND s.member_id=p.member_id AND s.period_id=p.id
                  AND s.id<>? AND ((s.start_date<=? AND s.end_date>=?) OR
                    (s.start_date>=? AND s.start_date<=?)))`,
                bindings: [selected.id, before.startDate, startDate, before.startDate, endDate],
              }
            : { sql: '', bindings: [] }

        return await commitBusinessMutation(
          database,
          actor,
          dojoId,
          key,
          now,
          OPERATION,
          payload,
          receipt,
          {
            ...reservationDay(today, clock),
            sql: `EXISTS (SELECT 1 FROM members m JOIN membership_periods p
              ON p.dojo_id=m.dojo_id AND p.member_id=m.id AND p.id=${effectivePeriodId('?')}
              WHERE m.dojo_id=? AND m.id=? AND m.version=? AND m.withdrawn_at IS NULL
                AND p.id=? AND p.version=? AND p.status='active' AND p.end_date>=?
                AND ${MEMBERSHIP_PERIOD_DATES_EDITABLE} AND ${NO_OPEN_PAUSE} AND NOT ${hasPendingReservation('?')}
                AND NOT EXISTS (${OUTSIDE_ATTENDANCE}) AND ${ADJUSTMENT_OUTSIDE_OTHER_PERIODS} ${orderCondition.sql}
                ${correctStart ? `AND (${CORRECTABLE_MONTHLY_START}) AND (${monthlyHistory})` : ''})`,
            bindings: [
              today,
              dojoId,
              memberId,
              memberVersion,
              periodId,
              periodVersion,
              today,
              today,
              today,
              ...attendanceBindings,
              ...overlapBindings,
              ...orderCondition.bindings,
              ...(correctStart ? historyBindings : []),
            ],
          },
          (operationId) => [
            database
              .prepare(
                `INSERT INTO membership_period_changes
               (id, dojo_id, member_id, period_id, purchase_id, kind, before_start_date, before_end_date, after_start_date, after_end_date,
                before_status, after_status, days_delta, reason, created_by_admin_id, created_at)
               SELECT ?,?,?,?,?,'adjustment',?,?,?,?,'active','active',?,?,?,? WHERE ${OWN_MUTATION}`,
              )
              .bind(
                operationId,
                dojoId,
                memberId,
                periodId,
                selected?.purchaseId ?? null,
                before.startDate,
                before.endDate,
                startDate,
                endDate,
                daysUntil(endDate, startDate) - daysUntil(before.endDate, before.startDate),
                reason,
                actor.adminId,
                now,
                operationId,
              ),
            ...(selected
              ? scheduleChanges(
                  database,
                  operationId,
                  selected,
                  { startDate, endDate, protectedEndDate },
                  { operation: 'direct', pauseId: null, reason, adminId: actor.adminId, now },
                )
              : []),
            database
              .prepare(
                `INSERT INTO audit_logs
              (id, dojo_id, member_id, actor_admin_id, operation, target_type, target_id, before_json, after_json, reason, created_at)
              SELECT ?,?,?,?,'membership_adjustment','membership_period',?,?,?,?,? WHERE ${OWN_MUTATION}`,
              )
              .bind(
                crypto.randomUUID(),
                dojoId,
                memberId,
                actor.adminId,
                periodId,
                JSON.stringify({
                  scheduleId: selected?.id,
                  startDate: before.startDate,
                  endDate: before.endDate,
                  status: period.status,
                  version: periodVersion,
                }),
                JSON.stringify({
                  scheduleId: selected?.id,
                  startDate,
                  endDate,
                  status: period.status,
                  version: periodVersion + 1,
                }),
                reason,
                now,
                operationId,
              ),
            database
              .prepare(
                `UPDATE membership_periods SET weekly_attendance_floor=CASE WHEN weekly_attendance_floor=start_date THEN ? ELSE weekly_attendance_floor END,
                start_date=?,end_date=?,version=version+1,updated_at=?
                WHERE dojo_id=? AND member_id=? AND id=? AND version=? AND ${OWN_MUTATION}`,
              )
              .bind(
                aggregateStart,
                aggregateStart,
                aggregateEnd,
                now,
                dojoId,
                memberId,
                periodId,
                periodVersion,
                operationId,
              ),
            database
              .prepare(
                `UPDATE members SET version=version+1,updated_at=?
                WHERE dojo_id=? AND id=? AND version=? AND ${OWN_MUTATION}`,
              )
              .bind(now, dojoId, memberId, memberVersion, operationId),
          ],
        )
      } catch (error) {
        if (
          error instanceof AuthError &&
          (error.code === 'CONFLICT' || error.code === 'INVALID_INPUT')
        ) {
          const latest = await readMembershipForMutation(
            database,
            actor,
            dojoId,
            memberId,
            key,
            now,
          )
          if (latest.replay) return replay()
        }
        throw error
      }
    },
  }
}
