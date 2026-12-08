-- 기존 기간 포인터를 유지하며 검증된 이관 원문과 가변 잔여를 구분한다.
ALTER TABLE membership_periods ADD COLUMN import_source TEXT
  CHECK (import_source IS NULL OR length(trim(import_source)) > 0);
ALTER TABLE membership_periods ADD COLUMN import_total_sessions INTEGER;
ALTER TABLE membership_periods ADD COLUMN import_initial_remaining_sessions INTEGER;
ALTER TABLE membership_periods ADD COLUMN remaining_sessions INTEGER
  CHECK (
    (membership_type = 'months' AND weekly_attendance_days IS NOT NULL
      AND remaining_sessions IS NULL AND import_total_sessions IS NULL AND import_initial_remaining_sessions IS NULL)
    OR
    (membership_type = 'sessions' AND weekly_attendance_days IS NULL
      AND remaining_sessions IS NOT NULL AND remaining_sessions >= 0
      AND (
        (import_source IS NULL AND import_total_sessions IS NULL AND import_initial_remaining_sessions IS NULL)
        OR
        (import_source IS NOT NULL AND import_total_sessions IS NOT NULL AND import_total_sessions >= 1
          AND import_initial_remaining_sessions IS NOT NULL AND import_initial_remaining_sessions BETWEEN 0 AND import_total_sessions)
      ))
  );

-- 확정 데이터가 있는 기존 DB에서 지급·변경 행을 보존하고 구매의 타입별 제약을 적용한다.
CREATE TABLE migration_0013_period_changes AS SELECT * FROM membership_period_changes;
CREATE TABLE migration_0013_payments AS SELECT * FROM payments;
DELETE FROM membership_period_changes;
DELETE FROM payments;

CREATE TABLE membership_purchases_0013 (
  id TEXT PRIMARY KEY NOT NULL CHECK (length(trim(id)) > 0),
  dojo_id TEXT NOT NULL,
  member_id TEXT NOT NULL,
  period_id TEXT NOT NULL,
  product_id TEXT NOT NULL,
  product_name_snapshot TEXT NOT NULL CHECK (length(trim(product_name_snapshot)) > 0),
  duration_months_snapshot INTEGER CHECK (duration_months_snapshot IS NULL OR duration_months_snapshot > 0),
  sales_terms_snapshot_json TEXT NOT NULL CHECK (json_valid(sales_terms_snapshot_json)),
  calculated_start_date TEXT NOT NULL CHECK (
    calculated_start_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
    AND calculated_start_date >= '0001-01-01' AND date(calculated_start_date, '+0 days') IS calculated_start_date
  ),
  calculated_end_date TEXT NOT NULL CHECK (
    calculated_end_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
    AND calculated_end_date >= '0001-01-01' AND date(calculated_end_date, '+0 days') IS calculated_end_date
  ),
  created_by_admin_id TEXT NOT NULL REFERENCES admins(id),
  purchased_at TEXT NOT NULL CHECK (purchased_at GLOB '????-??-??T??:??:??*Z'),
  created_at TEXT NOT NULL CHECK (created_at GLOB '????-??-??T??:??:??*Z'),
  membership_type TEXT NOT NULL DEFAULT 'months' CHECK (membership_type IN ('months', 'sessions')),
  weekly_attendance_days INTEGER DEFAULT 7,
  total_sessions INTEGER,
  initial_remaining_sessions INTEGER,
  initial_remaining_reason TEXT NOT NULL DEFAULT '',
  CHECK (
    (membership_type = 'months' AND duration_months_snapshot IS NOT NULL
      AND weekly_attendance_days IS NOT NULL AND weekly_attendance_days BETWEEN 1 AND 7
      AND total_sessions IS NULL AND initial_remaining_sessions IS NULL AND initial_remaining_reason = '')
    OR
    (membership_type = 'sessions' AND duration_months_snapshot IS NULL AND weekly_attendance_days IS NULL
      AND total_sessions IS NOT NULL AND total_sessions >= 1
      AND initial_remaining_sessions IS NOT NULL AND initial_remaining_sessions BETWEEN 1 AND total_sessions
      AND (initial_remaining_sessions = total_sessions OR length(trim(initial_remaining_reason)) > 0))
  ),
  CHECK (calculated_start_date <= calculated_end_date),
  UNIQUE (dojo_id, id),
  UNIQUE (dojo_id, member_id, period_id, id),
  FOREIGN KEY (dojo_id, member_id, period_id) REFERENCES membership_periods(dojo_id, member_id, id),
  FOREIGN KEY (dojo_id, product_id) REFERENCES membership_products(dojo_id, id)
) STRICT;

INSERT INTO membership_purchases_0013
  (id, dojo_id, member_id, period_id, product_id, product_name_snapshot, duration_months_snapshot,
   sales_terms_snapshot_json, calculated_start_date, calculated_end_date, created_by_admin_id, purchased_at, created_at)
SELECT id, dojo_id, member_id, period_id, product_id, product_name_snapshot, duration_months_snapshot,
       sales_terms_snapshot_json, calculated_start_date, calculated_end_date, created_by_admin_id, purchased_at, created_at
FROM membership_purchases;
DROP TABLE membership_purchases;
ALTER TABLE membership_purchases_0013 RENAME TO membership_purchases;
CREATE INDEX membership_purchases_history
  ON membership_purchases(dojo_id, member_id, period_id, purchased_at DESC, id);
CREATE INDEX membership_purchases_product ON membership_purchases(dojo_id, product_id);

INSERT INTO payments SELECT * FROM migration_0013_payments;
INSERT INTO membership_period_changes SELECT * FROM migration_0013_period_changes;
DROP TABLE migration_0013_payments;
DROP TABLE migration_0013_period_changes;
