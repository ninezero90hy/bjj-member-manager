-- 과거 출석은 현재 계약으로 소급 연결하지 않는다.
ALTER TABLE attendances ADD COLUMN contract_period_id TEXT REFERENCES membership_periods(id);
ALTER TABLE attendances ADD COLUMN contract_product_id TEXT REFERENCES membership_products(id);
ALTER TABLE attendances ADD COLUMN contract_type TEXT
  CHECK (contract_type IS NULL OR contract_type IN ('months', 'sessions'));
ALTER TABLE attendances ADD COLUMN weekly_attendance_days INTEGER;
ALTER TABLE attendances ADD COLUMN attended_week_days INTEGER;
ALTER TABLE attendances ADD COLUMN remaining_sessions_after INTEGER
  CHECK (
    (contract_type IS NULL AND contract_period_id IS NULL AND contract_product_id IS NULL
      AND weekly_attendance_days IS NULL AND attended_week_days IS NULL AND remaining_sessions_after IS NULL)
    OR (contract_type IS 'months' AND contract_period_id IS NOT NULL AND weekly_attendance_days IS NOT NULL
      AND weekly_attendance_days BETWEEN 1 AND 7 AND attended_week_days IS NOT NULL
      AND attended_week_days BETWEEN 1 AND 7 AND remaining_sessions_after IS NULL)
    OR (contract_type IS 'sessions' AND contract_period_id IS NOT NULL
      AND weekly_attendance_days IS NULL AND attended_week_days IS NULL
      AND remaining_sessions_after IS NOT NULL AND remaining_sessions_after >= 0)
  );

ALTER TABLE attendances ADD COLUMN contract_receipt_json TEXT
  CHECK (contract_receipt_json IS NULL OR json_valid(contract_receipt_json));

CREATE INDEX attendances_contract_product_date
  ON attendances(dojo_id, contract_product_id, attendance_date, member_id)
  WHERE contract_product_id IS NOT NULL;
