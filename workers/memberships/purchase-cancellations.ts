import { effectivePeriodId } from './prepaid.ts'
import type { D1Database } from '@cloudflare/workers-types'
import type {
  PurchaseCancellation,
  PurchaseCancellationBlock,
  PurchaseCancellationEligibility,
} from '../../src/domain/purchaseCancellation.ts'
import { AuthError, credentialHash } from '../auth/http.ts'
import {
  commitBusinessMutation,
  IDEMPOTENCY_KEY_PATTERN,
  OWN_MUTATION,
} from '../business/mutation.ts'
import { CURRENT_MEMBER_ACTOR, type MemberActor } from '../members/registration.ts'
import { SESSION_ADJUSTMENT } from './session-adjustments.ts'

export const PURCHASE_CANCELLED = 'membership_purchase_cancelled'
export const PURCHASE_CANCELLATION_AUDIT_PREFIX = 'membership-purchase-cancelled:'

const DETAIL_LABELS: Partial<Record<PurchaseCancellationBlock, string>> = {
  ATTENDANCE_EXISTS: '구매 후 출석',
  MONTH_EXTENSION: '종료일 변경',
  SESSION_EXTENSION: '남은 횟수 변경',
  PREVIOUS_MEMBERSHIP: '이전 회원권',
  UNVERIFIABLE_PURCHASE: '구매일',
  PAUSE_EXISTS: '구매 후 변경',
  COMPENSATION_EXISTS: '구매 후 변경',
  PERIOD_ADJUSTMENT_EXISTS: '구매 후 변경',
  SESSION_ADJUSTMENT_EXISTS: '구매 후 변경',
  REFUND_EXISTS: '구매 후 변경',
  LATER_PURCHASE: '구매 후 변경',
}

type CancellationCandidate = {
  purchaseId: string
  periodId: string
  memberVersion: number
  periodVersion: number
  startDate: string
  endDate: string
  remainingSessions: number | null
  paymentId: string | null
  block: PurchaseCancellationBlock | null
  detailValue?: string | null
}
type CancellationReadRow = Partial<CancellationCandidate> & {
  allowed?: number
  requestId?: string
  durableDojoId?: string
  durableMemberId?: string
  durablePurchaseId?: string
  payloadHash?: string
  receiptVersion?: number
}

const CANCELLATION_CANDIDATE = `WITH candidate AS (
  SELECT observed.today, b.id AS purchaseId, b.dojo_id AS dojoId, b.member_id AS memberId, b.period_id AS periodId,
    b.created_at AS boughtAt, b.purchase_date_unknown AS unknownDate,
    b.calculated_start_date AS boughtStart, b.calculated_end_date AS boughtEnd,
    b.initial_remaining_sessions AS initialSessions, p.membership_type AS periodType,
    p.version AS periodVersion, p.status AS periodStatus, p.start_date AS startDate,
    p.end_date AS endDate, p.remaining_sessions AS remainingSessions,
    m.version AS memberVersion, ${effectivePeriodId('observed.today')} AS currentPeriodId, m.withdrawn_at AS withdrawnAt,
    (SELECT min(id) FROM payments pay WHERE pay.dojo_id=b.dojo_id AND pay.member_id=b.member_id
      AND pay.period_id=b.period_id AND pay.purchase_id=b.id) AS paymentId,
    (SELECT count(*) FROM payments pay WHERE pay.dojo_id=b.dojo_id AND pay.member_id=b.member_id
      AND pay.period_id=b.period_id AND pay.purchase_id=b.id) AS paymentCount
  FROM (SELECT ? AS today) observed CROSS JOIN membership_purchases b
  JOIN members m ON m.id=b.member_id AND m.dojo_id=b.dojo_id
  JOIN membership_periods p ON p.id=b.period_id AND p.dojo_id=b.dojo_id AND p.member_id=b.member_id
  WHERE b.dojo_id=? AND b.member_id=? AND b.id=?
),
purchase_audit AS (
  SELECT a.* FROM audit_logs a JOIN candidate t ON t.dojoId=a.dojo_id AND t.memberId=a.member_id
  WHERE a.operation='membership_purchase' AND a.target_type='membership_period'
    AND a.target_id=t.periodId AND json_extract(a.after_json,'$.purchaseId')=t.purchaseId
),
period_history AS (
  SELECT h.* FROM membership_period_changes h JOIN candidate t
    ON t.dojoId=h.dojo_id AND t.memberId=h.member_id AND t.periodId=h.period_id
),
attendance_hits AS (
  SELECT a.id FROM attendances a JOIN candidate t ON t.dojoId=a.dojo_id AND t.memberId=a.member_id
  WHERE a.contract_period_id=t.periodId OR (a.contract_period_id IS NULL
    AND (a.created_at >= t.boughtAt OR a.attendance_date >= t.startDate))
),
classified AS (
SELECT t.*, CASE
  WHEN EXISTS (SELECT 1 FROM audit_logs a WHERE a.id='${PURCHASE_CANCELLATION_AUDIT_PREFIX}' || t.purchaseId
    AND a.dojo_id=t.dojoId AND a.member_id=t.memberId AND a.operation='${PURCHASE_CANCELLED}'
    AND a.target_type='membership_purchase' AND a.target_id=t.purchaseId) THEN 'ALREADY_CANCELLED'
  WHEN t.currentPeriodId IS NOT t.periodId OR t.withdrawnAt IS NOT NULL OR t.endDate < t.today
    THEN 'HISTORICAL_PURCHASE'
  WHEN EXISTS (SELECT 1 FROM membership_refunds r WHERE r.dojo_id=t.dojoId AND r.member_id=t.memberId
    AND r.period_id=t.periodId) OR t.periodStatus='refunded' THEN 'REFUND_EXISTS'
  WHEN EXISTS (SELECT 1 FROM attendance_hits) THEN 'ATTENDANCE_EXISTS'
  WHEN EXISTS (SELECT 1 FROM membership_pauses h WHERE h.dojo_id=t.dojoId AND h.member_id=t.memberId AND h.period_id=t.periodId)
    THEN 'PAUSE_EXISTS'
  WHEN EXISTS (SELECT 1 FROM period_history WHERE kind='compensation') THEN 'COMPENSATION_EXISTS'
  WHEN EXISTS (SELECT 1 FROM period_history WHERE kind='adjustment') THEN 'PERIOD_ADJUSTMENT_EXISTS'
  WHEN EXISTS (SELECT 1 FROM audit_logs a WHERE a.dojo_id=t.dojoId AND a.member_id=t.memberId
    AND a.target_id=t.periodId AND a.target_type='membership_period' AND a.operation='${SESSION_ADJUSTMENT}')
    THEN 'SESSION_ADJUSTMENT_EXISTS'
  WHEN EXISTS (SELECT 1 FROM period_history WHERE purchase_id=t.purchaseId AND kind='extension')
    AND t.periodType='months' THEN 'MONTH_EXTENSION'
  WHEN EXISTS (SELECT 1 FROM period_history WHERE purchase_id=t.purchaseId AND kind='extension') THEN 'SESSION_EXTENSION'
  WHEN EXISTS (SELECT 1 FROM membership_purchases b WHERE b.dojo_id=t.dojoId AND b.member_id=t.memberId
    AND b.period_id=t.periodId AND b.id<>t.purchaseId) THEN 'LATER_PURCHASE'
  WHEN EXISTS (SELECT 1 FROM membership_periods p WHERE p.dojo_id=t.dojoId AND p.member_id=t.memberId
    AND p.id<>t.periodId) THEN 'PREVIOUS_MEMBERSHIP'
  WHEN t.unknownDate<>0 OR t.periodVersion<>1 OR t.paymentCount>1
    OR t.boughtStart<>t.startDate OR t.boughtEnd<>t.endDate
    OR t.initialSessions IS NOT t.remainingSessions
    OR EXISTS (SELECT 1 FROM gwangju_import_contracts g WHERE g.dojo_id=t.dojoId AND g.member_id=t.memberId)
    OR (SELECT count(*) FROM purchase_audit)<>1
    OR NOT EXISTS (SELECT 1 FROM purchase_audit a
      WHERE json_type(a.before_json,'$.periodId')='null'
        AND json_extract(a.after_json,'$.periodId')=t.periodId
        AND json_type(a.after_json,'$.extending')='false'
        AND json_extract(a.after_json,'$.periodStartDate')=t.startDate
        AND json_extract(a.after_json,'$.periodEndDate')=t.endDate
        AND json_extract(a.after_json,'$.membershipType')=t.periodType
        AND json_type(a.after_json,'$.remainingSessions') IS NOT NULL
        AND json_extract(a.after_json,'$.remainingSessions') IS t.remainingSessions
        AND json_type(a.after_json,'$.paymentId') IS NOT NULL
        AND json_extract(a.after_json,'$.paymentId') IS t.paymentId
        AND a.created_at=t.boughtAt)
    OR (SELECT count(*) FROM period_history)<>1
    OR NOT EXISTS (SELECT 1 FROM period_history h WHERE h.kind='registration' AND h.purchase_id=t.purchaseId
      AND h.before_status IS NULL AND h.after_status='active'
      AND h.after_start_date=t.startDate AND h.after_end_date=t.endDate AND h.created_at=t.boughtAt)
    THEN 'UNVERIFIABLE_PURCHASE'
  ELSE NULL
END AS block FROM candidate t
)
SELECT t.*, CASE t.block
  WHEN 'ATTENDANCE_EXISTS' THEN (SELECT CAST(count(*) AS TEXT) || '회' FROM attendance_hits)
  WHEN 'MONTH_EXTENSION' THEN (SELECT h.before_end_date || ' → ' || h.after_end_date FROM period_history h
    WHERE h.kind='extension' AND h.purchase_id=t.purchaseId ORDER BY h.created_at DESC,h.id LIMIT 1)
  WHEN 'SESSION_EXTENSION' THEN (SELECT json_extract(a.before_json,'$.remainingSessions') || '회 → ' ||
    json_extract(a.after_json,'$.remainingSessions') || '회' FROM purchase_audit a
    ORDER BY a.created_at DESC,a.id LIMIT 1)
  WHEN 'PREVIOUS_MEMBERSHIP' THEN (
    SELECT COALESCE((SELECT previous.product_name_snapshot FROM membership_purchases previous
      WHERE previous.dojo_id=t.dojoId AND previous.member_id=t.memberId AND previous.period_id=p.id
      ORDER BY previous.purchased_at DESC,previous.id LIMIT 1), '이전 이용기간') ||
        CASE WHEN p.status='refunded' THEN ' · 환불'
          WHEN p.end_date<t.today THEN ' · 만료'
          WHEN p.start_date>t.today THEN ' · 시작 전' ELSE '' END
    FROM membership_periods p WHERE p.dojo_id=t.dojoId AND p.member_id=t.memberId AND p.id<>t.periodId
    ORDER BY p.created_at DESC,p.id LIMIT 1)
  WHEN 'UNVERIFIABLE_PURCHASE' THEN CASE WHEN t.unknownDate=1 THEN '미확인' END
  WHEN 'PAUSE_EXISTS' THEN '휴회 등록'
  WHEN 'COMPENSATION_EXISTS' THEN '보상 일수 연장'
  WHEN 'PERIOD_ADJUSTMENT_EXISTS' THEN '이용기간 직접 조정'
  WHEN 'SESSION_ADJUSTMENT_EXISTS' THEN '남은 횟수 변경'
  WHEN 'REFUND_EXISTS' THEN '환불 처리'
  WHEN 'LATER_PURCHASE' THEN '회원권 추가 구매'
END AS detailValue FROM classified t`

function candidateFrom(
  row: CancellationReadRow | undefined,
  selectedPurchaseId: string,
): CancellationCandidate {
  if (!row || row.purchaseId !== selectedPurchaseId)
    throw new AuthError('NOT_FOUND', '구매 기록을 찾을 수 없습니다.', 404)
  const {
    purchaseId,
    periodId,
    memberVersion,
    periodVersion,
    startDate,
    endDate,
    remainingSessions,
    paymentId,
    block,
    detailValue,
  } = row
  if (
    typeof periodId !== 'string' ||
    typeof memberVersion !== 'number' ||
    typeof periodVersion !== 'number' ||
    typeof startDate !== 'string' ||
    typeof endDate !== 'string' ||
    remainingSessions === undefined ||
    paymentId === undefined ||
    block === undefined
  )
    throw new Error('구매 기록의 취소 조건을 확인하지 못했습니다.')
  return {
    purchaseId,
    periodId,
    memberVersion,
    periodVersion,
    startDate,
    endDate,
    remainingSessions,
    paymentId,
    block,
    detailValue,
  }
}

const DURABLE_KEY_MATCH = `actor_admin_id=? AND operation='${PURCHASE_CANCELLED}'
  AND target_type='membership_purchase' AND json_extract(after_json,'$.keyHash')=?`

/** 취소 사실은 구매별 감사 행 한 건으로 보존하고 현재 기간 연결만 원자적으로 해제한다. */
export function createPurchaseCancellationStore(database: D1Database) {
  async function read(
    actor: MemberActor,
    dojoId: string,
    memberId: string,
    purchaseId: string,
    today: string,
    now: string,
    key = '',
    keyHash: string | null = null,
  ) {
    const session = database.withSession('first-primary')
    const authority = [
      dojoId,
      actor.adminId,
      actor.version,
      await credentialHash(actor.credential),
      now,
    ]
    const results = await session.batch<CancellationReadRow>([
      session.prepare(`SELECT ${CURRENT_MEMBER_ACTOR} AS allowed`).bind(...authority),
      session
        .prepare(
          `SELECT id AS requestId FROM idempotency_requests WHERE requester_admin_id=? AND idempotency_key=?
        AND ${CURRENT_MEMBER_ACTOR}`,
        )
        .bind(actor.adminId, key, ...authority),
      session
        .prepare(`SELECT * FROM (${CANCELLATION_CANDIDATE}) WHERE ${CURRENT_MEMBER_ACTOR}`)
        .bind(today, dojoId, memberId, purchaseId, ...authority),
      session
        .prepare(
          `SELECT dojo_id AS durableDojoId, member_id AS durableMemberId, target_id AS durablePurchaseId,
        json_extract(after_json,'$.payloadHash') AS payloadHash, json_extract(after_json,'$.memberVersion') AS receiptVersion
        FROM audit_logs WHERE ${DURABLE_KEY_MATCH} AND ${CURRENT_MEMBER_ACTOR}
        ORDER BY created_at DESC,id LIMIT 1`,
        )
        .bind(actor.adminId, keyHash, ...authority),
    ])
    if (results.some((result) => !result.success))
      throw new Error('구매 기록을 조회하지 못했습니다.')
    if (results[0].results[0]?.allowed !== 1)
      throw new AuthError('FORBIDDEN', '현재 구매 변경 권한이 없습니다.', 403)
    return {
      replay: Boolean(results[1].results[0]?.requestId),
      candidate: results[2].results[0],
      cancelled: results[3].results[0],
    }
  }

  return {
    async eligibility(
      actor: MemberActor,
      dojoId: string,
      memberId: string,
      purchaseId: string,
      today: string,
      now: string,
    ): Promise<PurchaseCancellationEligibility> {
      const current = candidateFrom(
        (await read(actor, dojoId, memberId, purchaseId, today, now)).candidate,
        purchaseId,
      )
      if (!current.block) return { status: 'eligible', hasPayment: current.paymentId !== null }
      const label = DETAIL_LABELS[current.block]
      return {
        status: 'blocked',
        code: current.block,
        ...(label && current.detailValue ? { detail: { label, value: current.detailValue } } : {}),
      }
    },

    async cancel(
      actor: MemberActor,
      dojoId: string,
      memberId: string,
      purchaseId: string,
      input: PurchaseCancellation,
      key: string,
      today: string,
      now: string,
    ) {
      if (!IDEMPOTENCY_KEY_PATTERN.test(key))
        throw new AuthError('INVALID_INPUT', '저장 재시도 키를 확인해주세요.')
      const keyHash = await credentialHash(key)
      const loaded = await read(actor, dojoId, memberId, purchaseId, today, now, key, keyHash)
      const payload = { memberId, purchaseId, ...input }
      const receipt = { branchId: dojoId, targetId: memberId, version: input.memberVersion + 1 }
      const payloadHash = await credentialHash(JSON.stringify(payload))
      const cancelled = loaded.cancelled
      if (cancelled?.durablePurchaseId) {
        if (
          cancelled.durableDojoId !== dojoId ||
          cancelled.durableMemberId !== memberId ||
          cancelled.durablePurchaseId !== purchaseId ||
          cancelled.payloadHash !== payloadHash ||
          cancelled.receiptVersion !== receipt.version
        )
          throw new AuthError('CONFLICT', '같은 요청 키의 취소 내용이 다릅니다.', 409)
        return receipt
      }
      if (loaded.replay)
        return commitBusinessMutation(
          database,
          actor,
          dojoId,
          key,
          now,
          PURCHASE_CANCELLED,
          payload,
          receipt,
          { sql: '0', bindings: [] },
          () => [],
        )

      const current = candidateFrom(loaded.candidate, purchaseId)
      if (current.block)
        throw new AuthError(current.block, '이 구매 기록을 취소할 수 없습니다.', 409)
      if (
        current.memberVersion !== input.memberVersion ||
        current.periodVersion !== input.periodVersion
      )
        throw new AuthError(
          'CONFLICT',
          '다른 변경이 반영됐습니다. 최신 정보를 다시 불러와주세요.',
          409,
        )
      if (current.paymentId !== null && !input.paymentNotReceived)
        throw new AuthError('INVALID_INPUT', '이 구매로 받은 돈이 없는지 확인해주세요.')

      try {
        return await commitBusinessMutation(
          database,
          actor,
          dojoId,
          key,
          now,
          PURCHASE_CANCELLED,
          payload,
          receipt,
          {
            sql: `EXISTS (SELECT 1 FROM (${CANCELLATION_CANDIDATE}) candidate
              WHERE block IS NULL AND memberVersion=? AND periodVersion=? AND paymentId IS ?
                AND NOT EXISTS (SELECT 1 FROM audit_logs WHERE ${DURABLE_KEY_MATCH}))`,
            bindings: [
              today,
              dojoId,
              memberId,
              purchaseId,
              input.memberVersion,
              input.periodVersion,
              current.paymentId,
              actor.adminId,
              keyHash,
            ],
          },
          (operationId) => [
            database
              .prepare(
                `UPDATE members SET current_period_id=NULL,version=version+1,updated_at=?
              WHERE dojo_id=? AND id=? AND current_period_id=? AND version=? AND ${OWN_MUTATION}`,
              )
              .bind(now, dojoId, memberId, current.periodId, current.memberVersion, operationId),
            // 필수 갱신이 예상 밖의 0행이면 감사 ID의 NOT NULL 제약으로 예약까지 함께 되돌린다.
            database
              .prepare(
                `INSERT INTO audit_logs
              (id,dojo_id,member_id,actor_admin_id,operation,target_type,target_id,before_json,after_json,reason,created_at)
              SELECT CASE WHEN EXISTS (SELECT 1 FROM members WHERE dojo_id=? AND id=? AND version=?
                AND current_period_id IS NULL) THEN ? END,?,?,?,?,'membership_purchase',?,?,?,?,?
              WHERE ${OWN_MUTATION}`,
              )
              .bind(
                dojoId,
                memberId,
                receipt.version,
                `${PURCHASE_CANCELLATION_AUDIT_PREFIX}${purchaseId}`,
                dojoId,
                memberId,
                actor.adminId,
                PURCHASE_CANCELLED,
                purchaseId,
                JSON.stringify({
                  periodId: current.periodId,
                  periodVersion: current.periodVersion,
                  startDate: current.startDate,
                  endDate: current.endDate,
                  remainingSessions: current.remainingSessions,
                  memberVersion: current.memberVersion,
                }),
                JSON.stringify({
                  periodId: null,
                  cancelledPeriodId: current.periodId,
                  paymentId: current.paymentId,
                  paymentNotReceived: input.paymentNotReceived,
                  memberVersion: receipt.version,
                  keyHash,
                  payloadHash,
                }),
                input.reason,
                now,
                operationId,
              ),
          ],
        )
      } catch (error) {
        if (!(error instanceof AuthError) || error.code !== 'CONFLICT') throw error
        const observed = await read(actor, dojoId, memberId, purchaseId, today, now, key, keyHash)
        if (!observed.replay && !observed.cancelled?.durablePurchaseId) {
          const latest = candidateFrom(observed.candidate, purchaseId)
          if (latest.block)
            throw new AuthError(latest.block, '이 구매 기록을 취소할 수 없습니다.', 409)
        }
        throw error
      }
    },
  }
}
