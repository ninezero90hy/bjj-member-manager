import type { D1Database } from '@cloudflare/workers-types'
import { seoulDateAt } from '../../src/domain/membership.ts'
import {
  parsePaymentDateCorrection,
  PAYMENT_REFUND_DATE_MESSAGE,
} from '../../src/domain/paymentDate.ts'
import { AuthError, credentialHash } from '../auth/http.ts'
import {
  BusinessReservationConflict,
  commitBusinessMutation,
  OWN_MUTATION,
} from '../business/mutation.ts'
import { CURRENT_MEMBER_ACTOR, type MemberActor } from '../members/registration.ts'
import { PURCHASE_CANCELLED } from './purchase-cancellations.ts'

const OPERATION = 'payment_date_correction'
export const PAYMENT_DATE_HEAD = `FROM payment_date_corrections c
  WHERE c.dojo_id=h.dojo_id AND c.payment_id=h.id ORDER BY c.sequence DESC LIMIT 1`
export const PAYMENT_NOT_CANCELLED = `NOT EXISTS (SELECT 1 FROM audit_logs cancelled
  WHERE cancelled.dojo_id=h.dojo_id AND cancelled.member_id=h.member_id
    AND cancelled.operation='${PURCHASE_CANCELLED}' AND cancelled.target_type='membership_purchase'
    AND cancelled.target_id=h.purchase_id)`

export const CURRENT_ACTUAL_PAYMENT_DATE = `COALESCE((SELECT c.after_date ${PAYMENT_DATE_HEAD}),h.actual_paid_date)`
const SEQUENCE = `COALESCE((SELECT c.sequence ${PAYMENT_DATE_HEAD}),0)`
const REFUND_DATE = `(SELECT r.refund_date FROM membership_refunds r WHERE r.dojo_id=h.dojo_id
  AND r.member_id=h.member_id AND r.period_id=h.period_id)`
const TARGET = `FROM payments h JOIN members m ON m.dojo_id=h.dojo_id AND m.id=h.member_id
  WHERE h.dojo_id=? AND h.member_id=? AND h.id=? AND m.withdrawn_at IS NULL AND ${PAYMENT_NOT_CANCELLED}`

/** 결제 이력의 마지막 정정 순번과 환불일을 저장 예약에도 묶어 원본을 보존한다. */
export async function correctPaymentDate(
  database: D1Database,
  actor: MemberActor,
  dojoId: string,
  memberId: string,
  paymentId: string,
  input: unknown,
  key: string,
  now: string,
) {
  const { date, sequence, reason } = parsePaymentDateCorrection(input)
  const authority = [
    dojoId,
    actor.adminId,
    actor.version,
    await credentialHash(actor.credential),
    now,
  ]
  const target = [dojoId, memberId, paymentId]
  const payload = { paymentId, memberId, date, sequence, reason }
  const receipt = { branchId: dojoId, targetId: paymentId, version: sequence + 1 }
  const session = database.withSession('first-primary')
  const rows = await session.batch<{
    allowed?: number
    replay?: string
    date?: string | null
    refundDate?: string | null
    sequence?: number
  }>([
    session.prepare(`SELECT ${CURRENT_MEMBER_ACTOR} AS allowed`).bind(...authority),
    session
      .prepare(
        `SELECT id AS replay FROM idempotency_requests
      WHERE requester_admin_id=? AND idempotency_key=? AND ${CURRENT_MEMBER_ACTOR}`,
      )
      .bind(actor.adminId, key, ...authority),
    session
      .prepare(
        `SELECT ${CURRENT_ACTUAL_PAYMENT_DATE} AS date,${SEQUENCE} AS sequence,${REFUND_DATE} AS refundDate
      ${TARGET} AND ${CURRENT_MEMBER_ACTOR}`,
      )
      .bind(...target, ...authority),
  ])
  if (rows.some((row) => !row.success)) throw new Error('결제일을 조회하지 못했습니다.')
  if (rows[0].results[0]?.allowed !== 1)
    throw new AuthError('FORBIDDEN', '이 지점의 구매 관리 권한이 없습니다.', 403)
  if (rows[1].results[0]?.replay)
    return commitBusinessMutation(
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
  const current = rows[2].results[0]
  if (!current) throw new AuthError('NOT_FOUND', '정정할 수 있는 결제 건을 찾을 수 없습니다.', 404)
  if (current.refundDate && date > current.refundDate)
    throw new AuthError('PAYMENT_AFTER_REFUND', PAYMENT_REFUND_DATE_MESSAGE)
  if (date > seoulDateAt(new Date(now)) || current.date === date)
    throw new AuthError('INVALID_INPUT', '변경할 실제 결제일을 확인해주세요.')
  if (current.sequence !== sequence)
    throw new AuthError('CONFLICT', '결제일이 변경됐습니다. 최신 결제 이력을 확인해주세요.', 409)
  try {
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
        sql: `EXISTS(SELECT 1 ${TARGET} AND ${SEQUENCE}=? AND
        (${REFUND_DATE} IS NULL OR ${REFUND_DATE}>=?))`,
        bindings: [...target, sequence, date],
      },
      (operationId) => [
        database
          .prepare(
            `INSERT INTO payment_date_corrections
        (id,dojo_id,payment_id,sequence,before_date,after_date,reason,created_by_admin_id,created_at)
        SELECT ?,?,?,?,?,?,?,?,? WHERE ${OWN_MUTATION}`,
          )
          .bind(
            operationId,
            dojoId,
            paymentId,
            sequence + 1,
            current.date ?? null,
            date,
            reason,
            actor.adminId,
            now,
            operationId,
          ),
      ],
    )
  } catch (error) {
    if (!(error instanceof BusinessReservationConflict)) throw error
    const latestRefund = await database
      .withSession('first-primary')
      .prepare(`SELECT ${REFUND_DATE} AS refundDate ${TARGET} AND ${CURRENT_MEMBER_ACTOR}`)
      .bind(...target, ...authority)
      .first<string>('refundDate')
    if (latestRefund && date > latestRefund)
      throw new AuthError('PAYMENT_AFTER_REFUND', PAYMENT_REFUND_DATE_MESSAGE)
    throw error
  }
}
