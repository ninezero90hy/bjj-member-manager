-- The new period has its own purchase, payment and schedule. Its activation day is
-- immutable even if the member corrects the effective dates after activation.
ALTER TABLE members ADD COLUMN reserved_period_id TEXT REFERENCES membership_periods(id);
ALTER TABLE members ADD COLUMN reserved_start_date TEXT CHECK (
  (reserved_period_id IS NULL AND reserved_start_date IS NULL)
  OR (reserved_period_id IS NOT NULL AND current_period_id IS NOT NULL
    AND reserved_period_id<>current_period_id AND reserved_start_date IS NOT NULL
    AND reserved_start_date >= '0001-01-01'
    AND reserved_start_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
    AND date(reserved_start_date, '+0 days') IS reserved_start_date)
);

CREATE TRIGGER members_reserved_period_owner_insert
BEFORE INSERT ON members
WHEN NEW.reserved_period_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM membership_periods reserved
  WHERE reserved.id=NEW.reserved_period_id AND reserved.dojo_id=NEW.dojo_id
    AND reserved.member_id=NEW.id
)
BEGIN
  SELECT RAISE(ABORT, 'reservation period must belong to the member and dojo');
END;

CREATE TRIGGER members_reserved_period_owner_update
BEFORE UPDATE OF reserved_period_id, dojo_id, id ON members
WHEN NEW.reserved_period_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM membership_periods reserved
  WHERE reserved.id=NEW.reserved_period_id AND reserved.dojo_id=NEW.dojo_id
    AND reserved.member_id=NEW.id
)
BEGIN
  SELECT RAISE(ABORT, 'reservation period must belong to the member and dojo');
END;

CREATE TRIGGER membership_periods_reserved_period_owner_update
BEFORE UPDATE OF dojo_id, member_id ON membership_periods
WHEN EXISTS (
  SELECT 1 FROM members m WHERE m.reserved_period_id=OLD.id
    AND (m.dojo_id<>NEW.dojo_id OR m.id<>NEW.member_id)
)
BEGIN
  SELECT RAISE(ABORT, 'reservation period must belong to the member and dojo');
END;

ALTER TABLE membership_refunds ADD COLUMN reservation_payment TEXT CHECK (
  reservation_payment IN ('collected', 'uncollected')
);
