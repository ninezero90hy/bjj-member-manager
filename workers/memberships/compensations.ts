import type { D1Database } from '@cloudflare/workers-types'
import { planMembershipCompensation, seoulDateAt } from '../../src/domain/membership.ts'
import {
  parseMembershipCompensation,
  type MembershipCompensation,
} from '../../src/domain/membershipCompensation.ts'
import { AuthError } from '../auth/http.ts'
import { commitBusinessMutation, OWN_MUTATION } from '../business/mutation.ts'
import type { MemberActor } from '../members/registration.ts'
import {
  MEMBERSHIP_GENERAL_EDITABLE,
  NO_OPEN_PAUSE,
  readMembershipForMutation,
  reservationDay,
  type TestReservationClock,
} from './current.ts'
/** 보상은 현재 마지막 이용일에 일수를 더하며 원문·환불 중지 상태와 보관 기간을 유지한다. */
export function createMembershipCompensationStore(
  database: D1Database,
  clock?: TestReservationClock,
) {
  return {
    async compensate(
      actor: MemberActor,
      dojoId: string,
      memberId: string,
      input: MembershipCompensation,
      key: string,
      now: string,
    ) {
      const validated = parseMembershipCompensation(input)
      const receipt = { branchId: dojoId, targetId: memberId, version: validated.memberVersion + 1 }
      const snapshot = await readMembershipForMutation(database, actor, dojoId, memberId, key, now)
      const payload = { memberId, ...validated }
      if (snapshot.replay)
        return commitBusinessMutation(
          database,
          actor,
          dojoId,
          key,
          now,
          'membership_compensation',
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
      if (snapshot.hasOpenPause)
        throw new AuthError('CONFLICT', '휴회가 예약돼 있거나 진행 중이면 보상할 수 없습니다.', 409)
      if (!snapshot.generalEditable)
        throw new AuthError('CONFLICT', '현재 이용기간의 변경 자격을 확인해주세요.', 409)
      const today = seoulDateAt(new Date(now))
      const plan = planMembershipCompensation(period, validated.days)
      return commitBusinessMutation(
        database,
        actor,
        dojoId,
        key,
        now,
        'membership_compensation',
        payload,
        receipt,
        {
          sql: `EXISTS (SELECT 1 FROM members m JOIN membership_periods p ON p.dojo_id = m.dojo_id AND p.member_id = m.id AND p.id = m.current_period_id
          WHERE m.dojo_id = ? AND m.id = ? AND m.version = ? AND m.withdrawn_at IS NULL AND p.id = ? AND p.version = ? AND p.status = ?
            AND ${MEMBERSHIP_GENERAL_EDITABLE} AND ${NO_OPEN_PAUSE})`,
          ...reservationDay(today, clock),
          bindings: [
            dojoId,
            memberId,
            validated.memberVersion,
            period.id,
            period.version,
            period.status,
            today,
            today,
            today,
            today,
          ],
        },
        (operationId) => [
          database
            .prepare(
              `INSERT INTO membership_period_changes (id, dojo_id, member_id, period_id, kind, before_start_date, before_end_date, after_start_date, after_end_date,
          before_status, after_status, days_delta, reason, created_by_admin_id, created_at)
          SELECT ?, dojo_id, member_id, id, 'compensation', start_date, end_date, start_date, ?, status, status, ?, ?, ?, ?
          FROM membership_periods WHERE dojo_id = ? AND member_id = ? AND id = ? AND version = ? AND ${OWN_MUTATION}`,
            )
            .bind(
              operationId,
              plan.endDate,
              validated.days,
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
          SELECT ?, dojo_id, member_id, ?, 'membership_compensation', 'membership_period', id,
          json_object('startDate', start_date, 'endDate', end_date, 'status', status, 'version', version),
          json_object('startDate', start_date, 'endDate', ?, 'status', status, 'version', version + 1, 'days', ?), ?, ?
          FROM membership_periods WHERE dojo_id = ? AND member_id = ? AND id = ? AND version = ? AND ${OWN_MUTATION}`,
            )
            .bind(
              crypto.randomUUID(),
              actor.adminId,
              plan.endDate,
              validated.days,
              validated.reason,
              now,
              dojoId,
              memberId,
              period.id,
              period.version,
              operationId,
            ),
          database
            .prepare(
              `UPDATE membership_periods SET end_date = ?, version = version + 1, updated_at = ? WHERE dojo_id = ? AND member_id = ? AND id = ? AND version = ? AND ${OWN_MUTATION}`,
            )
            .bind(plan.endDate, now, dojoId, memberId, period.id, period.version, operationId),
          database
            .prepare(
              `UPDATE members SET version = version + 1, updated_at = ? WHERE dojo_id = ? AND id = ? AND version = ? AND ${OWN_MUTATION}`,
            )
            .bind(now, dojoId, memberId, validated.memberVersion, operationId),
        ],
      )
    },
  }
}
