-- 기존 결제 기록의 등록 시각과 실제 수납일을 구분한다.
ALTER TABLE payments ADD COLUMN actual_paid_date TEXT CHECK (
  actual_paid_date IS NULL OR (actual_paid_date >= '0001-01-01'
    AND actual_paid_date GLOB '????-??-??' AND date(actual_paid_date, '+0 days') IS actual_paid_date)
);

ALTER TABLE membership_purchases ADD COLUMN end_date_reason TEXT;
ALTER TABLE membership_periods ADD COLUMN weekly_attendance_floor TEXT;

CREATE TABLE payment_date_corrections (
  id TEXT PRIMARY KEY NOT NULL,
  dojo_id TEXT NOT NULL,
  payment_id TEXT NOT NULL,
  sequence INTEGER NOT NULL CHECK (sequence >= 1),
  before_date TEXT CHECK (
    before_date IS NULL OR (before_date >= '0001-01-01'
      AND before_date GLOB '????-??-??' AND date(before_date, '+0 days') IS before_date)
  ),
  after_date TEXT NOT NULL CHECK (
    after_date >= '0001-01-01' AND after_date GLOB '????-??-??'
      AND date(after_date, '+0 days') IS after_date
  ),
  reason TEXT NOT NULL CHECK (length(trim(reason)) BETWEEN 1 AND 2000),
  created_by_admin_id TEXT NOT NULL REFERENCES admins(id),
  created_at TEXT NOT NULL,
  UNIQUE (dojo_id, payment_id, sequence),
  FOREIGN KEY (dojo_id, payment_id) REFERENCES payments(dojo_id, id),
  CHECK (before_date IS NOT after_date)
) STRICT;
