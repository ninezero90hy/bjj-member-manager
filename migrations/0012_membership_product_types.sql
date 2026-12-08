-- 자식 행을 보존한 뒤 참조를 해소해 상품의 기존 NOT NULL 제약을 바꾼다.
-- 이 마이그레이션은 한 트랜잭션에서 적용되어야 한다.
CREATE TABLE migration_0012_period_changes AS SELECT * FROM membership_period_changes;
CREATE TABLE migration_0012_payments AS SELECT * FROM payments;
CREATE TABLE migration_0012_purchases AS SELECT * FROM membership_purchases;
DELETE FROM membership_period_changes;
DELETE FROM payments;
DELETE FROM membership_purchases;

CREATE TABLE membership_products_0012 (
  id TEXT PRIMARY KEY NOT NULL CHECK (length(trim(id)) > 0),
  dojo_id TEXT NOT NULL REFERENCES dojos(id),
  name TEXT NOT NULL CHECK (length(trim(name)) > 0),
  duration_months INTEGER CHECK (duration_months IS NULL OR duration_months > 0),
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  created_at TEXT NOT NULL CHECK (created_at GLOB '????-??-??T??:??:??*Z'),
  updated_at TEXT NOT NULL CHECK (updated_at GLOB '????-??-??T??:??:??*Z'),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  sales_terms TEXT NOT NULL DEFAULT '',
  membership_type TEXT NOT NULL DEFAULT 'months' CHECK (membership_type IN ('months', 'sessions')),
  weekly_attendance_days INTEGER DEFAULT 7,
  total_sessions INTEGER,
  CHECK (
    (membership_type = 'months' AND duration_months IS NOT NULL
      AND weekly_attendance_days IS NOT NULL AND weekly_attendance_days BETWEEN 1 AND 7
      AND total_sessions IS NULL)
    OR
    (membership_type = 'sessions' AND duration_months IS NULL
      AND weekly_attendance_days IS NULL AND total_sessions IS NOT NULL AND total_sessions >= 1)
  ),
  UNIQUE (dojo_id, id)
) STRICT;
INSERT INTO membership_products_0012
  (id, dojo_id, name, duration_months, is_active, created_at, updated_at, version, sales_terms)
SELECT id, dojo_id, name, duration_months, is_active, created_at, updated_at, version, sales_terms
FROM membership_products;
DROP TABLE membership_products;
ALTER TABLE membership_products_0012 RENAME TO membership_products;
CREATE INDEX membership_products_available ON membership_products(dojo_id, is_active, id);

INSERT INTO membership_purchases SELECT * FROM migration_0012_purchases;
INSERT INTO payments SELECT * FROM migration_0012_payments;
INSERT INTO membership_period_changes SELECT * FROM migration_0012_period_changes;
DROP TABLE migration_0012_period_changes;
DROP TABLE migration_0012_payments;
DROP TABLE migration_0012_purchases;

-- E1: 기존 계약은 예외 없이 개월권의 주 7일로 읽는다.
ALTER TABLE membership_periods ADD COLUMN membership_type TEXT NOT NULL DEFAULT 'months'
  CHECK (membership_type IN ('months', 'sessions'));
ALTER TABLE membership_periods ADD COLUMN weekly_attendance_days INTEGER DEFAULT 7
  CHECK (weekly_attendance_days IS NULL OR weekly_attendance_days BETWEEN 1 AND 7);
