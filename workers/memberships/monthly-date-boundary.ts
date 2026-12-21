import { isCancelledPurchasePeriod } from './cancelled-period.ts'

// 공통 기준으로 실제 이용을 마친 이전 계약의 날짜를 확인한다.
export function monthlyHistoryClear(previousRefundPeriod = '?') {
  return `NOT EXISTS (
  SELECT 1 FROM membership_periods previous
  WHERE previous.dojo_id=m.dojo_id AND previous.member_id=m.id AND previous.id IS NOT ?
    AND (
      (previous.status='active' AND previous.end_date >= ? AND NOT (${isCancelledPurchasePeriod('previous')})
        AND NOT (previous.sessions_ended_on IS ? AND previous.sessions_ended_on IS NOT NULL AND previous.id IS ?))
      OR (previous.status='refunded' AND previous.id IS ${previousRefundPeriod} AND NOT (${isCancelledPurchasePeriod('previous')}) AND (
        EXISTS (SELECT 1 FROM attendances a
          WHERE a.dojo_id=previous.dojo_id AND a.member_id=previous.member_id
            AND (a.contract_period_id=previous.id OR (a.contract_period_id IS NULL
              AND a.attendance_date BETWEEN previous.start_date AND previous.end_date))
            AND a.attendance_date >= ?)
        OR (previous.start_date > ? AND NOT EXISTS (SELECT 1 FROM attendances a
          WHERE a.dojo_id=previous.dojo_id AND a.member_id=previous.member_id
            AND (a.contract_period_id=previous.id OR (a.contract_period_id IS NULL
              AND a.attendance_date BETWEEN previous.start_date AND previous.end_date))))
      ))
    )
)`
}

// 현재 기간의 원래 구매가 하나이며 실제 수납이 확인돼야 시작일을 변경할 수 있다.
export const CORRECTABLE_MONTHLY_START = `p.membership_type='months' AND p.status='active'
  AND (SELECT count(*) FROM membership_purchases q WHERE q.dojo_id=p.dojo_id
    AND q.member_id=p.member_id AND q.period_id=p.id)=1
  AND EXISTS (SELECT 1 FROM payments paid WHERE paid.dojo_id=p.dojo_id AND paid.member_id=p.member_id
    AND paid.period_id=p.id AND (paid.actual_paid_date IS NOT NULL OR EXISTS (
      SELECT 1 FROM payment_date_corrections c WHERE c.dojo_id=paid.dojo_id AND c.payment_id=paid.id)))
  AND NOT EXISTS (SELECT 1 FROM attendances a WHERE a.dojo_id=p.dojo_id AND a.member_id=p.member_id
    AND (a.contract_period_id=p.id OR (a.contract_period_id IS NULL AND a.attendance_date BETWEEN p.start_date AND p.end_date)))
  AND NOT EXISTS (SELECT 1 FROM membership_pauses pause
    WHERE pause.dojo_id=p.dojo_id AND pause.member_id=p.member_id AND pause.period_id=p.id)
  AND NOT EXISTS (SELECT 1 FROM membership_period_changes changed
    WHERE changed.dojo_id=p.dojo_id AND changed.member_id=p.member_id AND changed.period_id=p.id
      AND changed.kind IN ('compensation','compensation_correction'))
  AND NOT EXISTS (SELECT 1 FROM membership_refunds refund
    WHERE refund.dojo_id=p.dojo_id AND refund.member_id=p.member_id AND refund.period_id=p.id)`

export const PREVIOUS_MONTHLY_PURCHASE_PERIOD = `CASE WHEN EXISTS (SELECT 1 FROM audit_logs recorded
    WHERE recorded.dojo_id=p.dojo_id AND recorded.member_id=p.member_id AND recorded.target_id=p.id
      AND recorded.operation='membership_purchase' AND recorded.target_type='membership_period')
  THEN (SELECT json_extract(recorded.before_json,'$.periodId') FROM audit_logs recorded
    WHERE recorded.dojo_id=p.dojo_id AND recorded.member_id=p.member_id AND recorded.target_id=p.id
      AND recorded.operation='membership_purchase' AND recorded.target_type='membership_period'
    ORDER BY recorded.created_at,recorded.id LIMIT 1)
  ELSE (SELECT previous.id FROM membership_periods previous
    WHERE previous.dojo_id=p.dojo_id AND previous.member_id=p.member_id AND previous.id<>p.id
      AND NOT (${isCancelledPurchasePeriod('previous')})
    ORDER BY previous.created_at DESC,previous.end_date DESC,previous.id DESC LIMIT 1)
  END`
