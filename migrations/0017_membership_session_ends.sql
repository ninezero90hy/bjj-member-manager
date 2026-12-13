-- 적용 전에 이미 잔여가 0인 계약에는 종료일과 근거 이력을 추정해 채우지 않는다.
ALTER TABLE membership_periods ADD COLUMN sessions_ended_on TEXT
  CHECK (sessions_ended_on IS NULL OR (
    membership_type = 'sessions' AND remaining_sessions IS 0 AND sessions_ended_on = end_date
  ));

CREATE TABLE membership_session_ends (
  id TEXT PRIMARY KEY NOT NULL,
  dojo_id TEXT NOT NULL,
  member_id TEXT NOT NULL,
  period_id TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('attendance', 'adjustment')),
  attendance_id TEXT UNIQUE,
  adjustment_id TEXT UNIQUE REFERENCES audit_logs(id),
  admin_id TEXT REFERENCES admins(id),
  before_end_date TEXT NOT NULL CHECK (
    before_end_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
    AND before_end_date >= '0001-01-01' AND date(before_end_date, '+0 days') IS before_end_date
  ),
  ended_on TEXT NOT NULL CHECK (
    ended_on GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
    AND ended_on >= '0001-01-01' AND date(ended_on, '+0 days') IS ended_on
  ),
  before_remaining_sessions INTEGER NOT NULL CHECK (before_remaining_sessions > 0),
  reason TEXT NOT NULL CHECK (length(trim(reason)) > 0),
  created_at TEXT NOT NULL CHECK (created_at GLOB '????-??-??T??:??:??*Z'),
  CHECK (id = period_id AND ended_on <= before_end_date),
  CHECK (
    (source = 'attendance' AND attendance_id IS NOT NULL AND adjustment_id IS NULL
      AND admin_id IS NULL AND before_remaining_sessions = 1)
    OR (source = 'adjustment' AND attendance_id IS NULL AND adjustment_id IS NOT NULL
      AND admin_id IS NOT NULL)
  ),
  FOREIGN KEY (dojo_id, member_id, period_id) REFERENCES membership_periods(dojo_id, member_id, id),
  FOREIGN KEY (dojo_id, attendance_id) REFERENCES attendances(dojo_id, id)
) STRICT;

CREATE INDEX membership_session_ends_history
  ON membership_session_ends(dojo_id, member_id, created_at DESC, id);
