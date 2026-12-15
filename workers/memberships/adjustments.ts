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
  DIRECT_ADJUSTMENT_ELIGIBLE,
  END_OUTSIDE_RESERVED_PAUSE,
  explainBoundaryConflict,
} from './boundaries.ts'
import { AuthError } from '../auth/http.ts'
import { readMembershipForMutation, reservationDay, type TestReservationClock } from './current.ts'

/** 현재 포인터의 기간만 사유와 함께 조정하고 구매·결제·휴회·환불 상태·보관 기간은 보존한다. */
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
      const today = seoulDateAt(new Date(now))
      try {
        try {
          return await commitBusinessMutation(
            database,
            actor,
            dojoId,
            key,
            now,
            'membership_adjustment',
            { memberId, ...validated },
            { branchId: dojoId, targetId: memberId, version: validated.memberVersion + 1 },
            {
              sql: `EXISTS (SELECT 1 FROM members m JOIN membership_periods p ON p.dojo_id = m.dojo_id AND p.member_id = m.id AND p.id = m.current_period_id
            WHERE m.dojo_id = ? AND m.id = ? AND m.version = ? AND m.withdrawn_at IS NULL AND p.id = ? AND p.version = ?
              AND ${DIRECT_ADJUSTMENT_ELIGIBLE}
              AND ${ATTENDANCE_WITHIN_DATES} AND ${END_OUTSIDE_RESERVED_PAUSE}
              AND ${ADJUSTMENT_OUTSIDE_OTHER_PERIODS})`,
              ...reservationDay(today, clock),
              bindings: [
                dojoId,
                memberId,
                validated.memberVersion,
                validated.periodId,
                validated.periodVersion,
                today,
                today,
                today,
                validated.startDate,
                validated.startDate,
                validated.endDate,
                today,
                validated.endDate,
                validated.endDate,
                validated.startDate,
                validated.startDate,
              ],
            },
            (operationId) => [
              database
                .prepare(
                  `INSERT INTO membership_period_changes (id, dojo_id, member_id, period_id, kind, before_start_date, before_end_date,
            after_start_date, after_end_date, before_status, after_status, days_delta, reason, created_by_admin_id, created_at)
            SELECT ?, dojo_id, member_id, id, 'adjustment', start_date, end_date, ?, ?, status, status,
              CAST((julianday(?) - julianday(?)) - (julianday(end_date) - julianday(start_date)) AS INTEGER), ?, ?, ?
            FROM membership_periods WHERE dojo_id = ? AND member_id = ? AND id = ? AND version = ? AND ${OWN_MUTATION}`,
                )
                .bind(
                  operationId,
                  validated.startDate,
                  validated.endDate,
                  validated.endDate,
                  validated.startDate,
                  validated.reason,
                  actor.adminId,
                  now,
                  dojoId,
                  memberId,
                  validated.periodId,
                  validated.periodVersion,
                  operationId,
                ),
              database
                .prepare(
                  `INSERT INTO audit_logs (id, dojo_id, member_id, actor_admin_id, operation, target_type, target_id, before_json, after_json, reason, created_at)
            SELECT ?, dojo_id, member_id, ?, 'membership_adjustment', 'membership_period', id,
              json_object('startDate', start_date, 'endDate', end_date, 'status', status, 'version', version),
              json_object('startDate', ?, 'endDate', ?, 'status', status, 'version', version + 1), ?, ?
            FROM membership_periods WHERE dojo_id = ? AND member_id = ? AND id = ? AND version = ? AND ${OWN_MUTATION}`,
                )
                .bind(
                  crypto.randomUUID(),
                  actor.adminId,
                  validated.startDate,
                  validated.endDate,
                  validated.reason,
                  now,
                  dojoId,
                  memberId,
                  validated.periodId,
                  validated.periodVersion,
                  operationId,
                ),
              database
                .prepare(
                  `UPDATE membership_periods SET start_date = ?, end_date = ?, version = version + 1, updated_at = ?
            WHERE dojo_id = ? AND member_id = ? AND id = ? AND version = ? AND ${OWN_MUTATION}`,
                )
                .bind(
                  validated.startDate,
                  validated.endDate,
                  now,
                  dojoId,
                  memberId,
                  validated.periodId,
                  validated.periodVersion,
                  operationId,
                ),
              database
                .prepare(
                  `UPDATE members SET version = version + 1, updated_at = ? WHERE dojo_id = ? AND id = ? AND version = ? AND ${OWN_MUTATION}`,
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
              validated.periodId,
              validated.memberVersion,
              validated.periodVersion,
              validated.startDate,
              validated.endDate,
              today,
              true,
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
              'membership_adjustment',
              { memberId, ...validated },
              { branchId: dojoId, targetId: memberId, version: validated.memberVersion + 1 },
              { sql: '0', bindings: [] },
              () => [],
            )
        }
        throw error
      }
    },
  }
}
