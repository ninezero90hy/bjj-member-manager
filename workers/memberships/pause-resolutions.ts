import { effectivePeriodId } from './prepaid.ts'
import { readSchedules, scheduleChanges, shiftSchedule } from './schedules.ts'
import { addDays } from '../../src/domain/membership.ts'
import type { D1Database } from '@cloudflare/workers-types'
import {
  planPauseResolution,
  seoulDateAt,
  type PauseResolutionState,
} from '../../src/domain/membership.ts'
import {
  parseMembershipPauseResolution,
  type MembershipPauseResolutionInput,
} from '../../src/domain/membershipPauseResolution.ts'
import { AuthError } from '../auth/http.ts'
import { commitBusinessMutation, OWN_MUTATION } from '../business/mutation.ts'
import type { MemberActor } from '../members/registration.ts'
import {
  ADJUSTMENT_OUTSIDE_OTHER_PERIODS,
  ATTENDANCE_WITHIN_DATES,
  ATTENDANCE_WITHIN_UPDATED_SCHEDULES,
  explainBoundaryConflict,
} from './boundaries.ts'
import {
  MEMBERSHIP_RETURN_ELIGIBLE,
  MEMBERSHIP_GENERAL_EDITABLE,
  readMembershipForMutation,
  reservationDay,
  type TestReservationClock,
} from './current.ts'
/** 원신청·구매 표식을 보존하고 휴회 해결·일수 회수·전후/감사를 같은 현재 버전으로 확정한다. */
export function createMembershipPauseResolutionStore(
  database: D1Database,
  clock?: TestReservationClock,
) {
  return {
    async resolve(
      actor: MemberActor,
      dojoId: string,
      memberId: string,
      pauseId: string,
      action: 'cancel' | 'return',
      input: MembershipPauseResolutionInput,
      key: string,
      now: string,
    ) {
      if (!/^[A-Za-z0-9_-]{1,100}$/.test(pauseId)) throw new RangeError('휴회 ID를 확인해주세요.')
      const validated = parseMembershipPauseResolution(input)
      const receipt = { branchId: dojoId, targetId: memberId, version: validated.memberVersion + 1 }
      const operation = `membership_pause_${action}`
      const payload = { memberId, pauseId, ...validated }
      try {
        const snapshot = await readMembershipForMutation(
          database,
          actor,
          dojoId,
          memberId,
          key,
          now,
        )
        if (snapshot.replay)
          return commitBusinessMutation(
            database,
            actor,
            dojoId,
            key,
            now,
            operation,
            payload,
            receipt,
            { sql: '0', bindings: [] },
            () => [],
          )
        const period = snapshot.period
        if (
          snapshot.memberVersion !== validated.memberVersion ||
          period.id !== validated.periodId ||
          period.version !== validated.periodVersion
        )
          throw new AuthError('CONFLICT', '현재 이용기간이 변경됐습니다.', 409)
        if (action === 'return' ? !snapshot.returnEligible : !snapshot.generalEditable)
          throw new AuthError('CONFLICT', '현재 이용기간의 변경 자격을 확인해주세요.', 409)
        const today = seoulDateAt(new Date(now))
        if (today !== validated.expectedToday)
          throw new AuthError(
            'CONFLICT',
            '한국 날짜가 바뀌었습니다. 최신 정보를 확인해주세요.',
            409,
          )
        const pause = await database
          .withSession('first-primary')
          .prepare(
            `SELECT requested_start_date AS requestedStartDate,requested_end_date AS requestedEndDate,actual_start_date AS actualStartDate,actual_end_date AS actualEndDate,granted_days AS grantedDays,recovered_days AS recoveredDays,status,registered_purchase_count AS registeredPurchaseCount,
    (SELECT count(*) FROM membership_purchases purchase WHERE purchase.dojo_id=h.dojo_id AND purchase.member_id=h.member_id AND purchase.period_id=h.period_id) AS currentPurchaseCount
    FROM membership_pauses h WHERE dojo_id=? AND member_id=? AND period_id=? AND id=?`,
          )
          .bind(dojoId, memberId, period.id, pauseId)
          .first<PauseResolutionState>()
        if (!pause)
          throw new AuthError('NOT_FOUND', '현재 회원·기간의 휴회를 찾을 수 없습니다.', 404)
        const plan = (() => {
          try {
            return planPauseResolution(period, pause, today, action)
          } catch (error) {
            if (error instanceof RangeError) throw new AuthError('CONFLICT', error.message, 409)
            throw error
          }
        })()
        const session = database.withSession('first-primary')
        const schedules = await readSchedules(session, dojoId, memberId, period.id)
        const registrations = await session
          .prepare(
            `SELECT schedule_id AS id, before_start_date AS previousStart, after_start_date AS registeredStart
          FROM membership_schedule_changes WHERE pause_id=? AND operation='pause'`,
          )
          .bind(pauseId)
          .all<{ id: string; previousStart: string; registeredStart: string }>()
        if (!registrations.success) throw new Error('휴회 일정 이력을 확인할 수 없습니다.')
        const changed = schedules.flatMap((schedule) => {
          const registered = registrations.results.find((item) => item.id === schedule.id)
          if (!registered && (registrations.results.length || schedule.endDate !== period.endDate))
            return []
          if (registered && registered.previousStart !== registered.registeredStart) {
            if (schedule.startDate <= today)
              throw new AuthError(
                'CONFLICT',
                '이미 시작한 다음 회원권의 일정은 되돌릴 수 없습니다.',
                409,
              )
            return [{ schedule, after: shiftSchedule(schedule, -plan.recoveredDays) }]
          }
          const endDate = addDays(schedule.endDate, -plan.recoveredDays)
          if (!registered && schedule.startDate > today && endDate < schedule.protectedEndDate)
            throw new AuthError(
              'CONFLICT',
              '다음 회원권의 구매 기간이 줄어들어 휴회를 처리할 수 없습니다.',
              409,
            )
          return [{ schedule, after: { ...schedule, endDate } }]
        })
        const revised = schedules.map(
          (schedule) => changed.find((item) => item.schedule.id === schedule.id)?.after ?? schedule,
        )
        if (
          revised.some((range, index) => index > 0 && range.startDate <= revised[index - 1].endDate)
        )
          throw new AuthError('CONFLICT', '되돌린 일정이 다른 회원권과 겹칩니다.', 409)
        const context = {
          operation: action === 'cancel' ? ('pause_cancel' as const) : ('pause_return' as const),
          pauseId,
          reason: validated.reason,
          adminId: actor.adminId,
          now,
        }
        const before = JSON.stringify({
          startDate: period.startDate,
          endDate: period.endDate,
          status: period.status,
          version: period.version,
          pauseStatus: pause.status,
          actualStartDate: pause.actualStartDate,
          actualEndDate: pause.actualEndDate,
          recoveredDays: pause.recoveredDays,
        })
        try {
          return await commitBusinessMutation(
            database,
            actor,
            dojoId,
            key,
            now,
            operation,
            payload,
            receipt,
            {
              sql: `EXISTS(SELECT 1 FROM members m JOIN membership_periods p ON p.dojo_id=m.dojo_id AND p.member_id=m.id AND p.id=${effectivePeriodId('?')} JOIN membership_pauses h ON h.dojo_id=p.dojo_id AND h.member_id=p.member_id AND h.period_id=p.id
     WHERE m.dojo_id=? AND m.id=? AND m.version=? AND m.withdrawn_at IS NULL AND p.id=? AND p.version=? AND p.status=? AND h.id=? AND h.status='registered' AND h.recovered_days=0 AND h.actual_start_date=h.requested_start_date AND h.actual_end_date=h.requested_end_date
     AND ${action === 'return' ? MEMBERSHIP_RETURN_ELIGIBLE : MEMBERSHIP_GENERAL_EDITABLE}
     AND h.requested_start_date=? AND h.requested_end_date=? AND h.granted_days=?
     AND ${ATTENDANCE_WITHIN_DATES}
     AND ${ATTENDANCE_WITHIN_UPDATED_SCHEDULES}
     AND ${ADJUSTMENT_OUTSIDE_OTHER_PERIODS}
     AND h.registered_purchase_count IS NOT NULL AND h.registered_purchase_count=(SELECT count(*) FROM membership_purchases purchase WHERE purchase.dojo_id=p.dojo_id AND purchase.member_id=p.member_id AND purchase.period_id=p.id))`,
              ...reservationDay(today, clock),
              bindings: [
                today,
                dojoId,
                memberId,
                validated.memberVersion,
                period.id,
                period.version,
                period.status,
                pauseId,
                ...(action === 'return' ? [today] : [today, today, today]),
                pause.requestedStartDate,
                pause.requestedEndDate,
                pause.grantedDays,
                period.startDate,
                plan.afterEndDate,
                JSON.stringify(changed),
                plan.afterEndDate,
                period.startDate,
                period.startDate,
              ],
            },
            (operationId) => [
              database
                .prepare(
                  `UPDATE membership_pauses SET status=?,recovered_days=?,actual_start_date=?,actual_end_date=?,resolved_by_admin_id=?,resolved_at=? WHERE dojo_id=? AND member_id=? AND period_id=? AND id=? AND status='registered' AND ${OWN_MUTATION}`,
                )
                .bind(
                  plan.status,
                  plan.recoveredDays,
                  plan.actualStartDate,
                  plan.actualEndDate,
                  actor.adminId,
                  now,
                  dojoId,
                  memberId,
                  period.id,
                  pauseId,
                  operationId,
                ),
              database
                .prepare(
                  `INSERT INTO membership_period_changes(id,dojo_id,member_id,period_id,pause_id,kind,before_start_date,before_end_date,after_start_date,after_end_date,before_status,after_status,days_delta,reason,created_by_admin_id,created_at)
    SELECT ?,dojo_id,member_id,id,?,?,start_date,end_date,start_date,?,status,status,?,?,?,? FROM membership_periods WHERE dojo_id=? AND member_id=? AND id=? AND version=? AND ${OWN_MUTATION}`,
                )
                .bind(
                  operationId,
                  pauseId,
                  `pause_${action}`,
                  plan.afterEndDate,
                  plan.daysDelta,
                  validated.reason,
                  actor.adminId,
                  now,
                  dojoId,
                  memberId,
                  period.id,
                  period.version,
                  operationId,
                ),
              database
                .prepare(
                  `INSERT INTO audit_logs(id,dojo_id,member_id,actor_admin_id,operation,target_type,target_id,before_json,after_json,reason,created_at)
    SELECT ?,dojo_id,member_id,?,?,'membership_pause',?,?,json_object('startDate',start_date,'endDate',?,'status',status,'version',version+1,'pauseStatus',?,'actualStartDate',?,'actualEndDate',?,'recoveredDays',?),?,? FROM membership_periods WHERE dojo_id=? AND member_id=? AND id=? AND version=? AND ${OWN_MUTATION}`,
                )
                .bind(
                  crypto.randomUUID(),
                  actor.adminId,
                  operation,
                  pauseId,
                  before,
                  plan.afterEndDate,
                  plan.status,
                  plan.actualStartDate,
                  plan.actualEndDate,
                  plan.recoveredDays,
                  validated.reason,
                  now,
                  dojoId,
                  memberId,
                  period.id,
                  period.version,
                  operationId,
                ),
              ...changed.flatMap(({ schedule, after }) =>
                scheduleChanges(database, operationId, schedule, after, context),
              ),
              database
                .prepare(
                  `UPDATE membership_periods SET end_date=?,version=version+1,updated_at=? WHERE dojo_id=? AND member_id=? AND id=? AND version=? AND ${OWN_MUTATION}`,
                )
                .bind(
                  plan.afterEndDate,
                  now,
                  dojoId,
                  memberId,
                  period.id,
                  period.version,
                  operationId,
                ),
              database
                .prepare(
                  `UPDATE members SET version=version+1,updated_at=? WHERE dojo_id=? AND id=? AND version=? AND ${OWN_MUTATION}`,
                )
                .bind(now, dojoId, memberId, validated.memberVersion, operationId),
            ],
          )
        } catch (error) {
          if (error instanceof AuthError && error.code === 'CONFLICT')
            await explainBoundaryConflict(
              database,
              actor,
              dojoId,
              memberId,
              key,
              now,
              period.id,
              validated.memberVersion,
              period.version,
              period.startDate,
              plan.afterEndDate,
              today,
              clock,
            )
          throw error
        }
      } catch (error) {
        if (error instanceof AuthError && error.code === 'CONFLICT') {
          const latest = await readMembershipForMutation(
            database,
            actor,
            dojoId,
            memberId,
            key,
            now,
          )
          if (latest.replay)
            return commitBusinessMutation(
              database,
              actor,
              dojoId,
              key,
              now,
              operation,
              payload,
              receipt,
              { sql: '0', bindings: [] },
              () => [],
            )
        }
        throw error
      }
    },
  }
}
