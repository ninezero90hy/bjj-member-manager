import type { D1Database } from '@cloudflare/workers-types'
import { seoulDateAt } from '../../src/domain/membership.ts'
import {
  parseMembershipRefund,
  parseReservedMembershipRefund,
  type MembershipRefund,
  type ReservedMembershipRefund,
} from '../../src/domain/membershipRefund.ts'
import { AuthError, credentialHash } from '../auth/http.ts'
import { commitBusinessMutation, OWN_MUTATION } from '../business/mutation.ts'
import { CURRENT_MEMBER_ACTOR, type MemberActor } from '../members/registration.ts'
import { readMembershipForMutation, reservationDay, type TestReservationClock } from './current.ts'
import { CURRENT_ACTUAL_PAYMENT_DATE } from './payment-dates.ts'
import { PAYMENT_REFUND_DATE_MESSAGE } from '../../src/domain/paymentDate.ts'
import { effectivePeriodId, hasPendingReservation, requireNoPendingReservation } from './prepaid.ts'
import { refundPauseStatements } from './refund-pause-resolutions.ts'
/** 기간별 한 환불과 이용 중지·변경·감사를 함께 저장하고 원구매·결제·날짜·회원 상태는 보존한다. */
export function createMembershipRefundStore(database: D1Database, clock?: TestReservationClock) {
  return {
    async refund(
      actor: MemberActor,
      dojoId: string,
      memberId: string,
      input: MembershipRefund | ReservedMembershipRefund,
      key: string,
      now: string,
      reserved = false,
    ) {
      const validated = reserved
        ? parseReservedMembershipRefund(input)
        : parseMembershipRefund(input)
      const operation = reserved ? 'membership_reserved_refund' : 'membership_refund'
      const today = seoulDateAt(new Date(now))
      const uncollected = 'uncollected' in validated && validated.uncollected === true
      const paymentMode = uncollected ? 'uncollected' : 'collected'
      const reservationPayment = reserved ? paymentMode : null
      const receipt = { branchId: dojoId, targetId: memberId, version: validated.memberVersion + 1 }
      const snapshot = await readMembershipForMutation(
        database,
        actor,
        dojoId,
        memberId,
        key,
        now,
        reserved,
      )
      const payload = { memberId, ...validated }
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
      if (!reserved) requireNoPendingReservation(snapshot.pendingReservation)
      if (reserved && validated.refundDate > today)
        throw new AuthError('INVALID_INPUT', '환불일은 오늘보다 늦을 수 없습니다.')
      const period = snapshot.period
      if (
        snapshot.memberVersion !== validated.memberVersion ||
        period.id !== validated.periodId ||
        period.version !== validated.periodVersion ||
        period.status === 'refunded'
      )
        throw new AuthError('CONFLICT', '기간이 변경됐거나 이미 환불된 기간입니다.', 409)
      const invalidSequence = await database
        .withSession('first-primary')
        .prepare(
          `SELECT 1 AS invalid FROM payments h WHERE h.dojo_id=? AND h.member_id=? AND h.period_id=?
          AND ${CURRENT_MEMBER_ACTOR} AND ${CURRENT_ACTUAL_PAYMENT_DATE}>? LIMIT 1`,
        )
        .bind(
          dojoId,
          memberId,
          period.id,
          dojoId,
          actor.adminId,
          actor.version,
          await credentialHash(actor.credential),
          now,
          validated.refundDate,
        )
        .first()
      if (!uncollected && invalidSequence)
        throw new AuthError('PAYMENT_AFTER_REFUND', PAYMENT_REFUND_DATE_MESSAGE)
      const refundId = crypto.randomUUID()
      const testClock = clock
        ? { now, today: clock === 'request' ? seoulDateAt(new Date(now)) : clock.today }
        : null
      return commitBusinessMutation(
        database,
        actor,
        dojoId,
        key,
        now,
        operation,
        payload,
        receipt,
        {
          ...(reserved ? reservationDay(today, clock) : {}),
          sql: `EXISTS (SELECT 1 FROM members m JOIN membership_periods p ON p.dojo_id = m.dojo_id AND p.member_id = m.id AND p.id = ${reserved ? 'm.reserved_period_id' : effectivePeriodId('?')}
          WHERE m.dojo_id = ? AND m.id = ? AND m.version = ? AND m.withdrawn_at IS NULL AND p.id = ? AND p.version = ? AND p.status = 'active'
          AND ${reserved ? '' : 'NOT '} ${hasPendingReservation('?')}
          AND NOT EXISTS (SELECT 1 FROM membership_refunds refund WHERE refund.dojo_id = p.dojo_id AND refund.period_id = p.id)
          AND (? = 1 OR NOT EXISTS (SELECT 1 FROM payments h WHERE h.dojo_id=p.dojo_id AND h.member_id=p.member_id
            AND h.period_id=p.id AND ${CURRENT_ACTUAL_PAYMENT_DATE}>?)))`,
          bindings: [
            ...(reserved ? [] : [today]),
            dojoId,
            memberId,
            validated.memberVersion,
            period.id,
            period.version,
            today,
            Number(uncollected),
            validated.refundDate,
          ],
        },
        (operationId) => [
          database
            .prepare(
              `INSERT INTO membership_refunds (id, dojo_id, member_id, period_id, refund_date, reason, created_by_admin_id, created_at, reservation_payment)
          SELECT ?, dojo_id, member_id, id, ?, ?, ?, ?, ? FROM membership_periods WHERE dojo_id = ? AND member_id = ? AND id = ? AND version = ? AND ${OWN_MUTATION}`,
            )
            .bind(
              refundId,
              validated.refundDate,
              validated.reason,
              actor.adminId,
              now,
              reservationPayment,
              dojoId,
              memberId,
              period.id,
              period.version,
              operationId,
            ),
          database
            .prepare(
              `INSERT INTO membership_period_changes (id, dojo_id, member_id, period_id, refund_id, kind, before_start_date, before_end_date, after_start_date, after_end_date,
          before_status, after_status, days_delta, reason, created_by_admin_id, created_at)
          SELECT ?, dojo_id, member_id, id, ?, 'refund', start_date, end_date, start_date, end_date, status, 'refunded', 0, ?, ?, ?
          FROM membership_periods WHERE dojo_id = ? AND member_id = ? AND id = ? AND version = ? AND ${OWN_MUTATION}`,
            )
            .bind(
              operationId,
              refundId,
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
          SELECT ?, dojo_id, member_id, ?, ?, 'membership_period', id,
          json_object('startDate', start_date, 'endDate', end_date, 'status', status, 'version', version),
          json_object('startDate', start_date, 'endDate', end_date, 'status', 'refunded', 'version', version + 1, 'refundId', ?, 'refundDate', ?,
            'effectiveToday', COALESCE(?,date('now','+9 hours')),
            'effectiveAt', COALESCE(?,strftime('%Y-%m-%dT%H:%M:%fZ','now')),
            'uncollected', CASE WHEN ? THEN json('true') ELSE NULL END), ?, ?
          FROM membership_periods WHERE dojo_id = ? AND member_id = ? AND id = ? AND version = ? AND ${OWN_MUTATION}`,
            )
            .bind(
              operationId,
              actor.adminId,
              operation,
              refundId,
              validated.refundDate,
              testClock?.today ?? null,
              testClock?.now ?? null,
              Number(uncollected),
              validated.reason,
              now,
              dojoId,
              memberId,
              period.id,
              period.version,
              operationId,
            ),
          ...(reserved
            ? []
            : refundPauseStatements(database, {
                id: refundId,
                dojoId,
                memberId,
                periodId: period.id,
                adminId: actor.adminId,
                operationId,
              })),
          database
            .prepare(
              `UPDATE membership_periods SET status = 'refunded', version = version + 1, updated_at = ? WHERE dojo_id = ? AND member_id = ? AND id = ? AND version = ? AND ${OWN_MUTATION}`,
            )
            .bind(now, dojoId, memberId, period.id, period.version, operationId),
          database
            .prepare(
              `UPDATE members SET ${reserved ? 'reserved_period_id=NULL, reserved_start_date=NULL,' : ''} version = version + 1, updated_at = ? WHERE dojo_id = ? AND id = ? AND version = ? AND ${OWN_MUTATION}`,
            )
            .bind(now, dojoId, memberId, validated.memberVersion, operationId),
          database
            .prepare(
              `UPDATE idempotency_requests SET response_status=CASE WHEN
            EXISTS (SELECT 1 FROM membership_refunds WHERE id=?)
            AND EXISTS (SELECT 1 FROM membership_period_changes WHERE id=? AND refund_id=?)
            AND EXISTS (SELECT 1 FROM audit_logs WHERE id=? AND target_id=?)
            AND EXISTS (SELECT 1 FROM membership_periods WHERE dojo_id=? AND member_id=? AND id=? AND version=? AND status='refunded')
            AND EXISTS (SELECT 1 FROM members m WHERE dojo_id=? AND id=?
              AND ${reserved ? 'm.reserved_period_id IS NULL' : `${effectivePeriodId('?')}=?`} AND version=?)
            THEN response_status END WHERE id=?`,
            )
            .bind(
              refundId,
              operationId,
              refundId,
              operationId,
              period.id,
              dojoId,
              memberId,
              period.id,
              period.version + 1,
              dojoId,
              memberId,
              ...(reserved ? [] : [today, period.id]),
              receipt.version,
              operationId,
            ),
        ],
      )
    },
  }
}
