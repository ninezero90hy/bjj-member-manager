/** 출석 당시 이용기간과 같은 회원의 확정 환불이 있는지 확인한다. */
export function hasAttendanceRefund(attendance: 'a' | 'matched') {
  return `EXISTS (
    SELECT 1 FROM membership_refunds refund
    WHERE refund.dojo_id=${attendance}.dojo_id AND refund.member_id=${attendance}.member_id
      AND refund.period_id=${attendance}.contract_period_id
  )`
}
