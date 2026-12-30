import type { D1Database } from '@cloudflare/workers-types'
import { seoulDateAt } from '../../src/domain/membership.ts'
import { parseMembershipSessionAdjustment } from '../../src/domain/membershipSessionAdjustment.ts'
import { commitBusinessMutation, OWN_MUTATION } from '../business/mutation.ts'
import type { MemberActor } from '../members/registration.ts'
import {
  MEMBERSHIP_GENERAL_EDITABLE,
  NO_OPEN_PAUSE,
  reservationDay,
  type TestReservationClock,
} from './current.ts'

import { effectivePeriodId, hasPendingReservation } from './prepaid.ts'

export const SESSION_ADJUSTMENT = 'membership_session_adjustment'

/** 현재 횟수권의 잔여 변경과 해당 변경으로 발생한 이용 종료를 함께 확정한다. */
export function createMembershipSessionAdjustmentStore(
  database: D1Database,
  clock?: TestReservationClock,
) {
  return {
    adjust(
      actor: MemberActor,
      dojoId: string,
      memberId: string,
      input: unknown,
      key: string,
      now: string,
    ) {
      const validated = parseMembershipSessionAdjustment(input)
      const { periodId, periodVersion, memberVersion, remainingSessions, reason } = validated
      const today = seoulDateAt(new Date(now))
      return commitBusinessMutation(
        database,
        actor,
        dojoId,
        key,
        now,
        SESSION_ADJUSTMENT,
        { memberId, ...validated },
        { branchId: dojoId, targetId: memberId, version: memberVersion + 1 },
        {
          sql: `EXISTS (
            SELECT 1 FROM members m JOIN membership_periods p
            ON p.dojo_id = m.dojo_id AND p.member_id = m.id AND p.id = ${effectivePeriodId('?')}
            WHERE m.dojo_id = ? AND m.id = ? AND m.version = ? AND p.id = ? AND p.version = ?
              AND m.withdrawn_at IS NULL AND p.membership_type = 'sessions' AND ${MEMBERSHIP_GENERAL_EDITABLE} AND ${NO_OPEN_PAUSE}
              AND NOT ${hasPendingReservation('?')}
              AND (? > 0 OR ? BETWEEN p.start_date AND p.end_date)
          )`,
          ...reservationDay(today, clock),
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
            today,
            today,
            remainingSessions,
            today,
          ],
        },
        (operationId) => [
          database
            .prepare(
              `INSERT INTO audit_logs
            (id, dojo_id, member_id, actor_admin_id, operation, target_type, target_id, before_json, after_json, reason, created_at)
            SELECT ?, dojo_id, member_id, ?, ?, 'membership_period', id,
              json_object('remainingSessions', remaining_sessions), json_object('remainingSessions', ?), ?, ?
            FROM membership_periods WHERE dojo_id = ? AND member_id = ? AND id = ? AND ${OWN_MUTATION}`,
            )
            .bind(
              operationId,
              actor.adminId,
              SESSION_ADJUSTMENT,
              remainingSessions,
              reason,
              now,
              dojoId,
              memberId,
              periodId,
              operationId,
            ),
          database
            .prepare(
              `INSERT INTO membership_session_ends
            (id, dojo_id, member_id, period_id, source, adjustment_id, admin_id, before_end_date, ended_on, before_remaining_sessions, reason, created_at)
            SELECT id, dojo_id, member_id, id, 'adjustment', ?, ?, end_date, ?, remaining_sessions, ?, ?
            FROM membership_periods WHERE dojo_id = ? AND member_id = ? AND id = ? AND ? = 0
              AND remaining_sessions > 0 AND ${OWN_MUTATION}`,
            )
            .bind(
              operationId,
              actor.adminId,
              today,
              reason,
              now,
              dojoId,
              memberId,
              periodId,
              remainingSessions,
              operationId,
            ),
          database
            .prepare(
              `UPDATE membership_periods SET remaining_sessions = ?,
              end_date = COALESCE((SELECT ended_on FROM membership_session_ends WHERE adjustment_id = ?), end_date),
              sessions_ended_on = (SELECT ended_on FROM membership_session_ends WHERE adjustment_id = ?),
              version = version + 1, updated_at = ?
              WHERE dojo_id = ? AND member_id = ? AND id = ? AND ${OWN_MUTATION}`,
            )
            .bind(
              remainingSessions,
              operationId,
              operationId,
              now,
              dojoId,
              memberId,
              periodId,
              operationId,
            ),
          database
            .prepare(
              `UPDATE members SET version = version + 1, updated_at = ?
              WHERE dojo_id = ? AND id = ? AND ${OWN_MUTATION}`,
            )
            .bind(now, dojoId, memberId, operationId),
        ],
      )
    },
  }
}
