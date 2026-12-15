import { PURCHASE_CANCELLED, PURCHASE_CANCELLATION_AUDIT_PREFIX } from './purchase-cancellations.ts'

/** 구매가 있으며 모든 구매의 취소 감사와 기간 원문이 일치해야 한다. */
export function isCancelledPurchasePeriod(period: 'previous') {
  return `EXISTS (
    SELECT 1 FROM membership_purchases purchase
    LEFT JOIN audit_logs cancellation
      ON cancellation.id='${PURCHASE_CANCELLATION_AUDIT_PREFIX}' || purchase.id
      AND (cancellation.dojo_id=purchase.dojo_id AND cancellation.member_id=purchase.member_id)
      AND (cancellation.operation='${PURCHASE_CANCELLED}' AND cancellation.target_type='membership_purchase'
        AND cancellation.target_id=purchase.id)
      AND (purchase.calculated_start_date=${period}.start_date AND purchase.calculated_end_date=${period}.end_date)
      AND CASE WHEN json_valid(cancellation.before_json) AND json_valid(cancellation.after_json) THEN
        json_array(
          json_extract(cancellation.before_json,'$.periodId'),
          json_type(cancellation.before_json,'$.periodVersion'),
          json_extract(cancellation.before_json,'$.periodVersion'),
          json_extract(cancellation.before_json,'$.startDate'),
          json_extract(cancellation.before_json,'$.endDate'),
          json_type(cancellation.before_json,'$.remainingSessions'),
          json_extract(cancellation.before_json,'$.remainingSessions'),
          json_type(cancellation.after_json,'$.periodId'),
          json_extract(cancellation.after_json,'$.cancelledPeriodId')
        )=json_array(
          ${period}.id,'integer',${period}.version,${period}.start_date,${period}.end_date,
          typeof(${period}.remaining_sessions),${period}.remaining_sessions,'null',${period}.id
        )
      END
    WHERE purchase.dojo_id=${period}.dojo_id AND purchase.member_id=${period}.member_id
      AND purchase.period_id=${period}.id
    GROUP BY purchase.period_id
    HAVING count(cancellation.id)=count(*)
  )`
}
