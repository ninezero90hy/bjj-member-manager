import { effectivePeriodId, hasPendingReservation, requireNoPendingReservation } from './prepaid.ts'
import { activeSchedule, readSchedules, scheduleChanges, shiftSchedule } from './schedules.ts'
import { addDays } from '../../src/domain/membership.ts'
import type { D1Database } from '@cloudflare/workers-types'
import { evaluatePauseRequest, seoulDateAt } from '../../src/domain/membership.ts'
import {
  parseMembershipPause,
  type MembershipPauseInput,
} from '../../src/domain/membershipPause.ts'
import { AuthError } from '../auth/http.ts'
import { commitBusinessMutation, OWN_MUTATION } from '../business/mutation.ts'
import type { MemberActor } from '../members/registration.ts'
import {
  ADJUSTMENT_OUTSIDE_OTHER_PERIODS,
  ATTENDANCE_WITHIN_UPDATED_SCHEDULES,
  explainOpenPauseConflict,
  NO_OPEN_PAUSE,
} from './boundaries.ts'
import {
  MEMBERSHIP_GENERAL_EDITABLE,
  readMembershipForMutation,
  reservationDay,
  type TestReservationClock,
} from './current.ts'
/** 휴회·전체 보상 일수·감사·현재 버전을 함께 저장하고 구매 조건과 원문은 보존한다. */
export function createMembershipPauseStore(database: D1Database, clock?: TestReservationClock) {
  return {
    async register(
      actor: MemberActor,
      dojoId: string,
      memberId: string,
      input: MembershipPauseInput,
      key: string,
      now: string,
    ) {
      const validated = parseMembershipPause(input)
      const receipt = { branchId: dojoId, targetId: memberId, version: validated.memberVersion + 1 }
      const payload = { memberId, ...validated }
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
            'membership_pause',
            payload,
            receipt,
            { sql: '0', bindings: [] },
            () => [],
          )
        requireNoPendingReservation(snapshot.pendingReservation)
        const period = snapshot.period
        if (
          snapshot.memberVersion !== validated.memberVersion ||
          period.id !== validated.periodId ||
          period.version !== validated.periodVersion
        )
          throw new AuthError('CONFLICT', '현재 이용기간이 변경됐습니다.', 409)
        const today = seoulDateAt(new Date(now))
        if (period.type !== 'months')
          throw new AuthError('CONFLICT', '개월권만 휴회를 등록할 수 있습니다.', 409)
        if (!snapshot.generalEditable) {
          await explainOpenPauseConflict(
            database,
            actor,
            dojoId,
            memberId,
            key,
            now,
            period.id,
            validated.memberVersion,
            period.version,
            today,
            clock,
          )
          throw new AuthError('CONFLICT', '현재 이용기간의 변경 자격을 확인해주세요.', 409)
        }
        if (validated.expectedToday !== today)
          throw new AuthError(
            'CONFLICT',
            '한국 날짜가 바뀌었습니다. 최신 정보를 확인해주세요.',
            409,
          )
        const session = database.withSession('first-primary')
        const schedules = await readSchedules(session, dojoId, memberId, period.id)
        const current = activeSchedule(schedules, today)
        if (schedules.length && !current)
          throw new AuthError('CONFLICT', '현재 이용 중인 개월권에서 휴회를 신청해주세요.', 409)
        const currentlyUsable = current
          ? { ...period, startDate: current.startDate, endDate: current.endDate }
          : period
        const pauses = await session
          .prepare(
            'SELECT actual_start_date AS startDate, actual_end_date AS endDate FROM membership_pauses WHERE dojo_id = ? AND member_id = ? AND period_id = ? AND actual_start_date IS NOT NULL',
          )
          .bind(dojoId, memberId, period.id)
          .all<{ startDate: string; endDate: string }>()
        const count = await session
          .prepare(
            'SELECT count(*) AS total FROM membership_purchases WHERE dojo_id = ? AND member_id = ? AND period_id = ?',
          )
          .bind(dojoId, memberId, period.id)
          .first<{ total: number }>()
        if (!count || !pauses.success) throw new Error('휴회 신청 상태를 읽지 못했습니다.')
        const plan = evaluatePauseRequest(
          { ...currentlyUsable, productName: '', pauses: pauses.results },
          { startDate: validated.startDate, endDate: validated.endDate },
          today,
        )
        if (!plan.allowed) {
          if (plan.reason === 'past_start')
            throw new AuthError('CONFLICT', '지난 날짜부터 휴회를 등록할 수 없습니다.', 409)
          if (plan.reason === 'outside_period')
            throw new AuthError(
              'CONFLICT',
              '휴회 시작일과 종료일은 현재 이용기간 안에 있어야 합니다.',
              409,
            )
          await explainOpenPauseConflict(
            database,
            actor,
            dojoId,
            memberId,
            key,
            now,
            period.id,
            validated.memberVersion,
            period.version,
            today,
            clock,
          )
          throw new AuthError(
            'CONFLICT',
            '휴회 신청 자격·현재 기간·겹치는 휴회를 확인해주세요.',
            409,
          )
        }
        const pauseId = crypto.randomUUID()
        const dateChanges = (() => {
          try {
            return {
              afterEndDate: addDays(period.endDate, plan.grantedDays),
              moved: schedules
                .filter((schedule) => schedule.startDate > today)
                .map((schedule) => ({
                  schedule,
                  after: shiftSchedule(schedule, plan.grantedDays),
                })),
            }
          } catch (error) {
            if (!(error instanceof RangeError)) throw error
            throw new AuthError(
              'INVALID_INPUT',
              '다음 회원권을 옮길 수 있는 날짜 범위를 벗어납니다.',
            )
          }
        })()
        const { afterEndDate, moved } = dateChanges
        const context = {
          operation: 'pause' as const,
          pauseId,
          reason: validated.reason,
          adminId: actor.adminId,
          now,
        }

        try {
          return await commitBusinessMutation(
            database,
            actor,
            dojoId,
            key,
            now,
            'membership_pause',
            payload,
            receipt,
            {
              sql: `EXISTS (SELECT 1 FROM members m JOIN membership_periods p ON p.dojo_id = m.dojo_id AND p.member_id = m.id AND p.id = ${effectivePeriodId('?')}
          WHERE m.dojo_id = ? AND m.id = ? AND m.version = ? AND p.id = ? AND p.version = ? AND p.status = 'active' AND m.withdrawn_at IS NULL
          AND ${MEMBERSHIP_GENERAL_EDITABLE}
          AND p.membership_type='months' AND ? BETWEEN p.start_date AND p.end_date
          AND ? >= ? AND ? >= p.start_date AND ? <= p.end_date
          AND NOT EXISTS(SELECT 1 FROM attendances a WHERE a.dojo_id=p.dojo_id AND a.member_id=p.member_id
            AND a.attendance_date BETWEEN ? AND ?)
          AND NOT EXISTS(SELECT 1 FROM membership_pauses h WHERE h.dojo_id=p.dojo_id AND h.member_id=p.member_id AND h.period_id=p.id AND h.actual_start_date IS NOT NULL AND h.actual_start_date <= ? AND h.actual_end_date >= ?)
          AND ${NO_OPEN_PAUSE} AND NOT ${hasPendingReservation('?')}
          AND ${ATTENDANCE_WITHIN_UPDATED_SCHEDULES}
          AND ${ADJUSTMENT_OUTSIDE_OTHER_PERIODS}
          AND (SELECT count(*) FROM membership_purchases purchase WHERE purchase.dojo_id=p.dojo_id AND purchase.member_id=p.member_id AND purchase.period_id=p.id) = ?)`,
              ...reservationDay(today, clock),
              bindings: [
                today,
                dojoId,
                memberId,
                validated.memberVersion,
                period.id,
                period.version,
                today,
                today,
                today,
                today,
                validated.startDate,
                today,
                validated.startDate,
                validated.endDate,
                validated.startDate,
                validated.endDate,
                validated.endDate,
                validated.startDate,
                today,
                today,
                JSON.stringify(moved),
                afterEndDate,
                period.startDate,
                period.startDate,
                count.total,
              ],
            },
            (operationId) => [
              database
                .prepare(
                  `INSERT INTO membership_pauses (id,dojo_id,member_id,period_id,requested_start_date,requested_end_date,actual_start_date,actual_end_date,granted_days,reason,created_by_admin_id,created_at,registered_purchase_count)
          SELECT ?,dojo_id,member_id,id,?,?,?,?,?,?,?,?,? FROM membership_periods WHERE dojo_id=? AND member_id=? AND id=? AND version=? AND ${OWN_MUTATION}`,
                )
                .bind(
                  pauseId,
                  validated.startDate,
                  validated.endDate,
                  validated.startDate,
                  validated.endDate,
                  plan.grantedDays,
                  validated.reason,
                  actor.adminId,
                  now,
                  count.total,
                  dojoId,
                  memberId,
                  period.id,
                  period.version,
                  operationId,
                ),
              database
                .prepare(
                  `INSERT INTO membership_period_changes (id, dojo_id, member_id, period_id, pause_id, kind, before_start_date, before_end_date, after_start_date, after_end_date,
          before_status, after_status, days_delta, reason, created_by_admin_id, created_at)
          SELECT ?, dojo_id, member_id, id, ?, 'pause', start_date, end_date, start_date, ?, status, status, ?, ?, ?, ?
          FROM membership_periods WHERE dojo_id = ? AND member_id = ? AND id = ? AND version = ? AND ${OWN_MUTATION}`,
                )
                .bind(
                  operationId,
                  pauseId,
                  afterEndDate,
                  plan.grantedDays,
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
                  `INSERT INTO audit_logs (id, dojo_id, member_id, actor_admin_id, operation, target_type, target_id, before_json, after_json, reason, created_at)
          SELECT ?, dojo_id, member_id, ?, 'membership_pause', 'membership_period', id,
          json_object('startDate', start_date, 'endDate', end_date, 'status', status, 'version', version),
          json_object('startDate', start_date, 'endDate', ?, 'status', status, 'version', version + 1, 'grantedDays', ?, 'pauseId', ?, 'pauseStartDate', ?, 'pauseEndDate', ?), ?, ?
          FROM membership_periods WHERE dojo_id = ? AND member_id = ? AND id = ? AND version = ? AND ${OWN_MUTATION}`,
                )
                .bind(
                  crypto.randomUUID(),
                  actor.adminId,
                  afterEndDate,
                  plan.grantedDays,
                  pauseId,
                  validated.startDate,
                  validated.endDate,
                  validated.reason,
                  now,
                  dojoId,
                  memberId,
                  period.id,
                  period.version,
                  operationId,
                ),
              ...(current
                ? scheduleChanges(
                    database,
                    operationId,
                    current,
                    { ...current, endDate: plan.afterEndDate },
                    context,
                  )
                : []),
              ...moved.flatMap(({ schedule, after }) =>
                scheduleChanges(database, operationId, schedule, after, context),
              ),
              database
                .prepare(
                  `UPDATE membership_periods SET end_date = ?, version = version + 1, updated_at = ? WHERE dojo_id = ? AND member_id = ? AND id = ? AND version = ? AND ${OWN_MUTATION}`,
                )
                .bind(afterEndDate, now, dojoId, memberId, period.id, period.version, operationId),
              database
                .prepare(
                  `UPDATE members SET version = version + 1, updated_at = ? WHERE dojo_id = ? AND id = ? AND version = ? AND ${OWN_MUTATION}`,
                )
                .bind(now, dojoId, memberId, validated.memberVersion, operationId),
            ],
          )
        } catch (error) {
          if (error instanceof AuthError && error.code === 'CONFLICT')
            await explainOpenPauseConflict(
              database,
              actor,
              dojoId,
              memberId,
              key,
              now,
              period.id,
              validated.memberVersion,
              period.version,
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
              'membership_pause',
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
