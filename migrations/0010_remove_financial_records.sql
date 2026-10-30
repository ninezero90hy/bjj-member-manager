-- 금액만 삭제하고 기존 결제 수단·메모·처리자·시각·구매 연결은 보존한다.
-- 이용기간·구매·환불·감사·멱등 결과를 재계산하거나 삭제하지 않는다.
UPDATE membership_purchases
SET sales_terms_snapshot_json = json_remove(sales_terms_snapshot_json, '$.priceKrw')
WHERE json_type(sales_terms_snapshot_json, '$.priceKrw') IS NOT NULL;

UPDATE audit_logs
SET before_json = json_remove(before_json, '$.price', '$.amount')
WHERE json_type(before_json, '$.price') IS NOT NULL
   OR json_type(before_json, '$.amount') IS NOT NULL;

UPDATE audit_logs
SET after_json = json_remove(after_json, '$.price', '$.amount')
WHERE json_type(after_json, '$.price') IS NOT NULL
   OR json_type(after_json, '$.amount') IS NOT NULL;

ALTER TABLE membership_products DROP COLUMN price_krw;
ALTER TABLE membership_purchases DROP COLUMN amount_krw;
ALTER TABLE payments DROP COLUMN amount_krw;
ALTER TABLE membership_refunds DROP COLUMN amount_krw;
