// p는 현재 기간이다. 이관 원문과 같은 기간의 구매 스냅샷만 합산한다.
export const CURRENT_PERIOD_SESSION_TOTAL = `(COALESCE(p.import_total_sessions, 0) +
  (SELECT COALESCE(sum(purchase.total_sessions), 0) FROM membership_purchases purchase
    WHERE purchase.dojo_id = p.dojo_id AND purchase.member_id = p.member_id AND purchase.period_id = p.id))`
