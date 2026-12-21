/** 환불 입력일과 실제 이용 종료일을 구분한다. 예전 기록은 저장 시각의 한국 날짜를 쓴다. */
export function refundEffectiveDateSql(refundAlias: 'h' | 'refund'): string {
  return `COALESCE(
    (SELECT json_extract(refund_audit.after_json, '$.effectiveToday')
     FROM audit_logs refund_audit
     WHERE refund_audit.dojo_id=${refundAlias}.dojo_id
       AND refund_audit.member_id=${refundAlias}.member_id
       AND refund_audit.target_id=${refundAlias}.period_id
       AND refund_audit.operation='membership_refund'
     ORDER BY refund_audit.created_at DESC, refund_audit.id DESC
     LIMIT 1),
    date(${refundAlias}.created_at, '+9 hours')
  )`
}
