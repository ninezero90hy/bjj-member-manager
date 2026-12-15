import type { D1Database } from '@cloudflare/workers-types'
import { seoulDateAt } from '../../src/domain/membership.ts'
import {
  parseMembershipAdjustment,
  type MembershipAdjustment,
} from '../../src/domain/membershipAdjustment.ts'
import { commitBusinessMutation, OWN_MUTATION } from '../business/mutation.ts'
import type { MemberActor } from '../members/registration.ts'
import {
  ADJUSTMENT_OUTSIDE_OTHER_PERIODS,
  ATTENDANCE_WITHIN_DATES,
  explainBoundaryConflict,
  explainOpenPauseConflict,
} from './boundaries.ts'
import { AuthError } from '../auth/http.ts'
import {
  NO_OPEN_PAUSE,
  readMembershipForMutation,
  reservationDay,
  type TestReservationClock,
} from './current.ts'

/** 현재 개월권의 마지막 이용일만 조정하며 원래 시작일과 구매 기록을 보존한다. */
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
          'membership_adjustment',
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
        if (
          snapshot.memberVersion !== memberVersion ||
          snapshot.period.id !== periodId ||
          snapshot.period.version !== periodVersion ||
          (validated.startDate !== undefined && validated.startDate !== snapshot.period.startDate)
        )
          throw new AuthError(
            'CONFLICT',
            '이용기간이 변경됐습니다. 최신 정보를 다시 불러와주세요.',
            409,
          )
        const { startDate } = snapshot.period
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
        if (!snapshot.generalEditable || snapshot.hasOpenPause || snapshot.period.type !== 'months')
          throw new AuthError('CONFLICT', '현재 이용기간의 변경 자격을 확인해주세요.', 409)
        if (endDate < today || endDate < startDate)
          throw new AuthError(
            'INVALID_INPUT',
            '오늘과 시작일을 기준으로 마지막 이용일을 확인해주세요.',
          )
        if (endDate === snapshot.period.endDate)
          throw new AuthError('INVALID_INPUT', '변경할 마지막 이용일을 입력해주세요.')

        const overlapBindings = [endDate, startDate, startDate]
        const databasePeriod = await database
          .withSession('first-primary')
          .prepare(
            `SELECT ${ADJUSTMENT_OUTSIDE_OTHER_PERIODS} AS allowed FROM membership_periods p
            WHERE p.dojo_id=? AND p.member_id=? AND p.id=? AND p.version=?`,
          )
          .bind(...overlapBindings, dojoId, memberId, periodId, periodVersion)
          .first<{ allowed: number }>()
        if (databasePeriod?.allowed === 0)
          throw new AuthError('CONFLICT', '변경할 이용기간이 다른 회원권과 겹칩니다.', 409)

        try {
          return await commitBusinessMutation(
            database,
            actor,
            dojoId,
            key,
            now,
            'membership_adjustment',
            payload,
            receipt,
            {
              sql: `EXISTS (SELECT 1 FROM members m JOIN membership_periods p ON p.dojo_id = m.dojo_id AND p.member_id = m.id AND p.id = m.current_period_id
            WHERE m.dojo_id=? AND m.id=? AND m.version=? AND m.withdrawn_at IS NULL AND p.id=? AND p.version=?
              AND p.membership_type='months' AND p.status='active' AND p.start_date=? AND p.end_date >= ?
              AND ? >= p.start_date AND ? >= ? AND ? <> p.end_date
              AND ${NO_OPEN_PAUSE} AND ${ATTENDANCE_WITHIN_DATES} AND ${ADJUSTMENT_OUTSIDE_OTHER_PERIODS})`,
              ...reservationDay(today, clock),
              bindings: [
                dojoId,
                memberId,
                memberVersion,
                periodId,
                periodVersion,
                startDate,
                today,
                endDate,
                endDate,
                today,
                endDate,
                today,
                startDate,
                endDate,
                ...overlapBindings,
              ],
            },
            (operationId) => [
              database
                .prepare(
                  `INSERT INTO membership_period_changes (id, dojo_id, member_id, period_id, kind, before_start_date, before_end_date,
                after_start_date, after_end_date, before_status, after_status, days_delta, reason, created_by_admin_id, created_at)
                SELECT ?, dojo_id, member_id, id, 'adjustment', start_date, end_date, start_date, ?, status, status,
                  CAST(julianday(?) - julianday(end_date) AS INTEGER), ?, ?, ?
                FROM membership_periods WHERE dojo_id=? AND member_id=? AND id=? AND version=? AND ${OWN_MUTATION}`,
                )
                .bind(
                  operationId,
                  endDate,
                  endDate,
                  reason,
                  actor.adminId,
                  now,
                  dojoId,
                  memberId,
                  periodId,
                  periodVersion,
                  operationId,
                ),
              database
                .prepare(
                  `INSERT INTO audit_logs (id, dojo_id, member_id, actor_admin_id, operation, target_type, target_id, before_json, after_json, reason, created_at)
                SELECT ?, dojo_id, member_id, ?, 'membership_adjustment', 'membership_period', id,
                  json_object('startDate', start_date, 'endDate', end_date, 'status', status, 'version', version),
                  json_object('startDate', start_date, 'endDate', ?, 'status', status, 'version', version + 1), ?, ?
                FROM membership_periods WHERE dojo_id=? AND member_id=? AND id=? AND version=? AND ${OWN_MUTATION}`,
                )
                .bind(
                  crypto.randomUUID(),
                  actor.adminId,
                  endDate,
                  reason,
                  now,
                  dojoId,
                  memberId,
                  periodId,
                  periodVersion,
                  operationId,
                ),
              database
                .prepare(
                  `UPDATE membership_periods SET end_date=?, version=version+1, updated_at=?
                WHERE dojo_id=? AND member_id=? AND id=? AND version=? AND ${OWN_MUTATION}`,
                )
                .bind(endDate, now, dojoId, memberId, periodId, periodVersion, operationId),
              database
                .prepare(
                  `UPDATE members SET version=version+1, updated_at=?
                WHERE dojo_id=? AND id=? AND version=? AND ${OWN_MUTATION}`,
                )
                .bind(now, dojoId, memberId, memberVersion, operationId),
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
              periodId,
              memberVersion,
              periodVersion,
              startDate,
              endDate,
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
          if (latest.replay) return replay()
        }
        throw error
      }
    },
  }
}
