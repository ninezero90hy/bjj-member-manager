import type { D1Database } from '@cloudflare/workers-types'
import { calculateMembershipEndDate, daysUntil, seoulDateAt } from '../../src/domain/membership.ts'
import {
  parseMembershipAdjustment,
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
import { activeSchedule, readSchedules, scheduleChanges } from './schedules.ts'

const OPERATION = 'membership_adjustment'
const VERSION_CONFLICT = '이용기간이 변경됐습니다. 최신 정보를 다시 불러와주세요.'
const OUTSIDE_ATTENDANCE = `SELECT a.attendance_date FROM attendances a
  WHERE a.dojo_id=p.dojo_id AND a.member_id=p.member_id AND a.contract_period_id=p.id
    AND a.attendance_date BETWEEN ? AND ?
    AND (a.attendance_date < ? OR a.attendance_date > ?)
  ORDER BY a.attendance_date LIMIT 1`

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
          : activeSchedule(schedules, today)
        if ((schedules.length || validated.scheduleId) && !selected)
          throw new AuthError('CONFLICT', '변경할 회원권을 다시 선택해주세요.', 409)
        const before = selected ?? period
        const pending = before.startDate > today
        const startDate = validated.startDate ?? before.startDate
        const moveStart = startDate !== before.startDate
        if (
          before.endDate < today ||
          (pending && (!selected?.isAdvance || !selected.durationMonths))
        )
          throw new AuthError('CONFLICT', '이 회원권은 이용이 시작된 뒤 변경할 수 있습니다.', 409)
        if (!pending && moveStart)
          throw new AuthError('CONFLICT', '이용 중인 회원권의 시작일은 변경할 수 없습니다.', 409)
        if (endDate < today || endDate < startDate || (pending && startDate < today))
          throw new AuthError('INVALID_INPUT', '오늘과 시작일을 기준으로 이용기간을 확인해주세요.')
        if (!moveStart && endDate === before.endDate)
          throw new AuthError('INVALID_INPUT', '변경할 이용기간을 입력해주세요.')
        if (period.type === 'sessions' && endDate < before.endDate)
          throw new AuthError('INVALID_INPUT', '횟수권은 마지막 이용일을 늦출 수만 있습니다.')
        const protectedEndDate =
          pending && moveStart && selected?.durationMonths
            ? calculateMembershipEndDate(startDate, selected.durationMonths)
            : (selected?.protectedEndDate ?? endDate)
        if (pending && endDate < protectedEndDate)
          throw new AuthError(
            'INVALID_INPUT',
            `마지막 이용일은 ${protectedEndDate} 이후로 선택해주세요.`,
          )
        const otherSchedules = schedules.filter((schedule) => schedule.id !== selected?.id)
        if (
          otherSchedules.some(
            (schedule) => schedule.startDate <= endDate && schedule.endDate >= startDate,
          )
        )
          throw new AuthError('CONFLICT', '변경할 이용기간이 다른 회원권과 겹칩니다.', 409)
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
        const databasePeriod = await session
          .prepare(
            `SELECT ${ADJUSTMENT_OUTSIDE_OTHER_PERIODS} AS allowed, (${OUTSIDE_ATTENDANCE}) AS attendanceDate
            FROM members m JOIN membership_periods p
              ON p.dojo_id=m.dojo_id AND p.member_id=m.id AND p.id=m.current_period_id
            WHERE m.dojo_id=? AND m.id=? AND m.version=? AND m.withdrawn_at IS NULL
              AND p.id=? AND p.version=? AND ${CURRENT_MEMBER_ACTOR} AND ${dateCondition.sql}`,
          )
          .bind(
            ...overlapBindings,
            ...attendanceBindings,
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
          .first<{ allowed: number; attendanceDate: string | null }>()
        if (databasePeriod?.allowed === 0)
          throw new AuthError('CONFLICT', '변경할 이용기간이 다른 회원권과 겹칩니다.', 409)
        if (databasePeriod?.attendanceDate)
          throw new AuthError(
            'CONFLICT',
            `기존 출석일 ${databasePeriod.attendanceDate}이 이용기간을 벗어납니다.`,
            409,
          )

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
              ON p.dojo_id=m.dojo_id AND p.member_id=m.id AND p.id=m.current_period_id
              WHERE m.dojo_id=? AND m.id=? AND m.version=? AND m.withdrawn_at IS NULL
                AND p.id=? AND p.version=? AND p.status='active' AND p.end_date>=?
                AND ${MEMBERSHIP_PERIOD_DATES_EDITABLE} AND ${NO_OPEN_PAUSE}
                AND NOT EXISTS (${OUTSIDE_ATTENDANCE}) AND ${ADJUSTMENT_OUTSIDE_OTHER_PERIODS})`,
            bindings: [
              dojoId,
              memberId,
              memberVersion,
              periodId,
              periodVersion,
              today,
              today,
              ...attendanceBindings,
              ...overlapBindings,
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
                `UPDATE membership_periods SET start_date=?,end_date=?,version=version+1,updated_at=?
                WHERE dojo_id=? AND member_id=? AND id=? AND version=? AND ${OWN_MUTATION}`,
              )
              .bind(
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
