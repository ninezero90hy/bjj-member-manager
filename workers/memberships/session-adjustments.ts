import type { D1Database } from '@cloudflare/workers-types'
import { parseMembershipSessionAdjustment } from '../../src/domain/membershipSessionAdjustment.ts'
import { commitBusinessMutation, OWN_MUTATION } from '../business/mutation.ts'
import type { MemberActor } from '../members/registration.ts'
import { CURRENT_PERIOD_SESSION_TOTAL } from './session-total.ts'

export const SESSION_ADJUSTMENT = 'membership_session_adjustment'

/** 현재 횟수권의 잔여와 감사 행을 같은 버전의 변경으로 확정한다. */
export function createMembershipSessionAdjustmentStore(database: D1Database) {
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
            ON p.dojo_id = m.dojo_id AND p.member_id = m.id AND p.id = m.current_period_id
            WHERE m.dojo_id = ? AND m.id = ? AND m.version = ? AND p.id = ? AND p.version = ?
              AND m.withdrawn_at IS NULL AND p.membership_type = 'sessions'
              AND ? <= ${CURRENT_PERIOD_SESSION_TOTAL}
          )`,
          bindings: [dojoId, memberId, memberVersion, periodId, periodVersion, remainingSessions],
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
              `UPDATE membership_periods SET remaining_sessions = ?, version = version + 1, updated_at = ?
              WHERE dojo_id = ? AND member_id = ? AND id = ? AND ${OWN_MUTATION}`,
            )
            .bind(remainingSessions, now, dojoId, memberId, periodId, operationId),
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
