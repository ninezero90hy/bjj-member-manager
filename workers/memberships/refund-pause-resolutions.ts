import type { D1Database } from '@cloudflare/workers-types'
import { OWN_MUTATION } from '../business/mutation.ts'

const REFUND_PAUSE_AUDIT_PREFIX = 'membership-pause-refund:'
const REFUND_PAUSE_CANCELLED = 'membership_pause_refund_cancelled'
const REFUND_PAUSE_ENDED = 'membership_pause_refund_ended'

export const REFUND_PAUSE_HISTORY = `(
  SELECT CASE resolution.operation WHEN '${REFUND_PAUSE_CANCELLED}' THEN 'cancelled' ELSE 'ended' END
  FROM audit_logs resolution
  WHERE resolution.dojo_id=h.dojo_id AND resolution.member_id=h.member_id
    AND resolution.target_type='membership_pause' AND resolution.target_id=h.id
    AND resolution.created_at=h.resolved_at AND resolution.actor_admin_id=h.resolved_by_admin_id
    AND resolution.operation IN ('${REFUND_PAUSE_CANCELLED}', '${REFUND_PAUSE_ENDED}')
  ORDER BY resolution.id LIMIT 1
)`

/** 저장 시점으로 정한 실제 휴회 범위를 감사에 남기고 같은 범위를 휴회 원장에 반영한다. */
export function refundPauseStatements(
  database: D1Database,
  refund: {
    id: string
    dojoId: string
    memberId: string
    periodId: string
    adminId: string
    operationId: string
  },
) {
  const { id, dojoId, memberId, periodId, adminId, operationId } = refund
  const auditIdPrefix = `${REFUND_PAUSE_AUDIT_PREFIX}${id}:`
  const auditMatchesPause = `resolution.id=? || pause.id AND resolution.dojo_id=pause.dojo_id
    AND resolution.member_id=pause.member_id AND resolution.target_type='membership_pause'
    AND resolution.target_id=pause.id`
  const refundClock = `SELECT json_extract(after_json,'$.effectiveAt') AS resolved_at,
    json_extract(after_json,'$.effectiveToday') AS today
    FROM audit_logs WHERE id=? AND operation='membership_refund'`
  return [
    database
      .prepare(
        `WITH clock AS (
           ${refundClock}
         ), unresolved AS (
           SELECT pause.*, clock.resolved_at AS recorded_at, clock.today,
             CASE WHEN pause.actual_start_date<clock.today THEN pause.actual_start_date END AS new_start,
             CASE WHEN pause.actual_start_date<clock.today THEN date(clock.today,'-1 day') END AS new_end
           FROM membership_pauses pause CROSS JOIN clock
           WHERE pause.dojo_id=? AND pause.member_id=? AND pause.period_id=?
             AND pause.status='registered' AND pause.resolved_at IS NULL AND pause.actual_end_date>=clock.today
             AND ${OWN_MUTATION}
         )
         INSERT INTO audit_logs
           (id,dojo_id,member_id,actor_admin_id,operation,target_type,target_id,before_json,after_json,reason,created_at)
         SELECT ? || id,dojo_id,member_id,?,
           CASE WHEN actual_start_date>today THEN '${REFUND_PAUSE_CANCELLED}' ELSE '${REFUND_PAUSE_ENDED}' END,
           'membership_pause',id,
           json_object('status',status,'actualStartDate',actual_start_date,'actualEndDate',actual_end_date),
           json_object('status',CASE WHEN new_start IS NULL THEN 'cancelled' ELSE status END,
             'actualStartDate',new_start,'actualEndDate',new_end,'refundId',?,'resolvedOn',today),
           CASE WHEN actual_start_date>today THEN '회원권 환불로 자동 취소' ELSE '회원권 환불로 휴회 종료' END,
           recorded_at
         FROM unresolved`,
      )
      .bind(operationId, dojoId, memberId, periodId, operationId, auditIdPrefix, adminId, id),
    database
      .prepare(
        `UPDATE membership_pauses AS pause
         SET status=json_extract(resolution.after_json,'$.status'),
           actual_start_date=json_extract(resolution.after_json,'$.actualStartDate'),
           actual_end_date=json_extract(resolution.after_json,'$.actualEndDate'),
           resolved_by_admin_id=resolution.actor_admin_id,resolved_at=resolution.created_at
         FROM audit_logs resolution
         WHERE pause.dojo_id=? AND pause.member_id=? AND pause.period_id=?
           AND pause.status='registered' AND pause.resolved_at IS NULL AND ${auditMatchesPause}
           AND ${OWN_MUTATION}`,
      )
      .bind(dojoId, memberId, periodId, auditIdPrefix, operationId),
    // 시작 때 확정한 한국 날짜와 감사가 모두 휴회 이력에 반영돼야 환불이 확정된다.
    database
      .prepare(
        `UPDATE idempotency_requests SET response_status=CASE WHEN EXISTS (${refundClock}) AND NOT EXISTS (
          SELECT 1 FROM membership_pauses pause CROSS JOIN (${refundClock}) clock
          LEFT JOIN audit_logs resolution ON ${auditMatchesPause}
          WHERE pause.dojo_id=? AND pause.member_id=? AND pause.period_id=?
            AND ((pause.status='registered' AND pause.resolved_at IS NULL AND pause.actual_end_date>=clock.today)
              OR (resolution.id IS NOT NULL AND (pause.resolved_at IS NOT resolution.created_at
                OR pause.resolved_by_admin_id IS NOT resolution.actor_admin_id
                OR pause.status IS NOT json_extract(resolution.after_json,'$.status')
                OR pause.actual_start_date IS NOT json_extract(resolution.after_json,'$.actualStartDate')
                OR pause.actual_end_date IS NOT json_extract(resolution.after_json,'$.actualEndDate')))))
          THEN response_status END WHERE id=?`,
      )
      .bind(operationId, operationId, auditIdPrefix, dojoId, memberId, periodId, operationId),
  ]
}
