-- A schedule describes current access. Purchase and attendance snapshots remain historical.
CREATE TABLE membership_schedules (
  id TEXT PRIMARY KEY NOT NULL,
  dojo_id TEXT NOT NULL,
  member_id TEXT NOT NULL,
  period_id TEXT NOT NULL,
  purchase_id TEXT UNIQUE,
  start_date TEXT NOT NULL,
  end_date TEXT NOT NULL CHECK (end_date >= start_date),
  protected_end_date TEXT NOT NULL CHECK (protected_end_date >= start_date),
  is_advance INTEGER NOT NULL CHECK (is_advance IN (0, 1)),
  FOREIGN KEY (dojo_id, member_id, period_id) REFERENCES membership_periods(dojo_id, member_id, id),
  FOREIGN KEY (dojo_id, member_id, period_id, purchase_id) REFERENCES membership_purchases(dojo_id, member_id, period_id, id)
) STRICT;
CREATE INDEX membership_schedules_period_dates
  ON membership_schedules(dojo_id, member_id, period_id, start_date, end_date);

CREATE TABLE membership_schedule_changes (
  id TEXT PRIMARY KEY NOT NULL,
  schedule_id TEXT NOT NULL REFERENCES membership_schedules(id),
  change_id TEXT NOT NULL REFERENCES membership_period_changes(id),
  pause_id TEXT REFERENCES membership_pauses(id),
  operation TEXT NOT NULL CHECK (operation IN ('direct', 'pause', 'pause_cancel', 'pause_return')),
  before_start_date TEXT NOT NULL,
  before_end_date TEXT NOT NULL,
  before_protected_end_date TEXT NOT NULL,
  after_start_date TEXT NOT NULL,
  after_end_date TEXT NOT NULL,
  after_protected_end_date TEXT NOT NULL,
  reason TEXT NOT NULL,
  created_by_admin_id TEXT NOT NULL REFERENCES admins(id),
  created_at TEXT NOT NULL
) STRICT;
CREATE INDEX membership_schedule_changes_change ON membership_schedule_changes(change_id);
CREATE INDEX membership_schedule_changes_pause ON membership_schedule_changes(pause_id, operation);

-- Retain the effective continuous legacy period and its recorded paid transition dates.
-- Legacy weekly terms come from the stored contract, never the live product catalog.
WITH paid AS (
  SELECT p.dojo_id, p.member_id, p.id AS period_id, p.start_date AS period_start,
    p.end_date AS period_end, q.id, q.calculated_start_date, q.calculated_end_date,
    change.kind = 'extension' AS is_advance,
    row_number() OVER (
      PARTITION BY p.id, max(p.start_date, q.calculated_start_date)
      ORDER BY q.calculated_start_date DESC, q.purchased_at DESC, q.id DESC
    ) AS choice
  FROM members m
  JOIN membership_periods p ON p.id=m.current_period_id
    AND p.dojo_id=m.dojo_id AND p.member_id=m.id
  JOIN membership_purchases q ON q.period_id=p.id AND q.dojo_id=p.dojo_id AND q.member_id=p.member_id
  LEFT JOIN membership_period_changes change ON change.id=(
    SELECT matching.id FROM membership_period_changes matching
    WHERE matching.purchase_id=q.id AND matching.period_id=p.id
      AND matching.kind IN ('registration', 'extension')
    ORDER BY matching.created_at, matching.id LIMIT 1
  )
  WHERE p.membership_type='months' AND p.status='active' AND m.withdrawn_at IS NULL
    AND q.membership_type='months' AND q.calculated_start_date<=p.end_date
    AND EXISTS (SELECT 1 FROM payments payment
      WHERE payment.purchase_id=q.id AND payment.period_id=p.id
        AND payment.dojo_id=p.dojo_id AND payment.member_id=p.member_id)
), ordered AS (
  SELECT *, lead(calculated_start_date) OVER (PARTITION BY period_id ORDER BY calculated_start_date) AS next_start,
    row_number() OVER (PARTITION BY period_id ORDER BY calculated_start_date) AS position
  FROM paid WHERE choice=1
), ranges AS (
  SELECT *,
    CASE WHEN position=1 AND coalesce(is_advance, 0)=0 THEN period_start
      ELSE max(period_start, calculated_start_date) END AS actual_start
  FROM ordered
)
INSERT INTO membership_schedules
  (id, dojo_id, member_id, period_id, purchase_id, start_date, end_date, protected_end_date, is_advance)
SELECT id, dojo_id, member_id, period_id, id, actual_start,
  coalesce(date(next_start, '-1 day'), period_end),
  max(actual_start, calculated_end_date), coalesce(is_advance, 0)
FROM ranges
UNION ALL
SELECT period_id, dojo_id, member_id, period_id, NULL, period_start, date(actual_start, '-1 day'),
  date(actual_start, '-1 day'), 0
FROM ranges
WHERE position=1 AND period_start<actual_start;
