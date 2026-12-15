-- 기존 변경 원장에는 보상과 유료 연장이 저장 순서대로 추가됐다. 보상 당시의
-- 유료 연장 건수와 보상 간 순서를 한 번 기록해 이후에는 시각이나 rowid에 의존하지 않는다.
CREATE TABLE membership_compensation_origins (
  sequence INTEGER PRIMARY KEY,
  change_id TEXT NOT NULL UNIQUE REFERENCES membership_period_changes(id),
  prior_extensions INTEGER NOT NULL CHECK (prior_extensions >= 0)
) STRICT;

INSERT INTO membership_compensation_origins(change_id, prior_extensions)
SELECT original.id,
  (SELECT count(*) FROM membership_period_changes extension
    WHERE extension.dojo_id=original.dojo_id AND extension.member_id=original.member_id
      AND extension.period_id=original.period_id AND extension.kind='extension'
      AND extension.rowid<original.rowid)
FROM membership_period_changes original WHERE original.kind='compensation' ORDER BY original.rowid;

CREATE TRIGGER record_membership_compensation_origin AFTER INSERT ON membership_period_changes
WHEN NEW.kind='compensation'
BEGIN
  INSERT INTO membership_compensation_origins(change_id, prior_extensions)
  SELECT NEW.id, count(*) FROM membership_period_changes extension
    WHERE extension.dojo_id=NEW.dojo_id AND extension.member_id=NEW.member_id
      AND extension.period_id=NEW.period_id AND extension.kind='extension';
END;

CREATE TABLE membership_compensation_corrections (
  id TEXT PRIMARY KEY NOT NULL,
  dojo_id TEXT NOT NULL,
  member_id TEXT NOT NULL,
  period_id TEXT NOT NULL,
  original_change_id TEXT NOT NULL REFERENCES membership_compensation_origins(change_id),
  period_version_before INTEGER NOT NULL CHECK (period_version_before>=1),
  before_days INTEGER NOT NULL CHECK (before_days>=0),
  after_days INTEGER NOT NULL CHECK (after_days>=0 AND after_days<>before_days),
  start_date TEXT NOT NULL,
  before_end_date TEXT NOT NULL CHECK (before_end_date>=start_date),
  after_end_date TEXT NOT NULL CHECK (after_end_date>=start_date AND after_end_date<>before_end_date),
  reason TEXT NOT NULL CHECK (length(trim(reason))>0),
  created_by_admin_id TEXT NOT NULL REFERENCES admins(id),
  created_at TEXT NOT NULL,
  FOREIGN KEY (dojo_id, member_id, period_id) REFERENCES membership_periods(dojo_id, member_id, id),
  UNIQUE (dojo_id, member_id, period_id, period_version_before)
) STRICT;
CREATE INDEX membership_compensation_corrections_original
  ON membership_compensation_corrections(original_change_id, period_version_before DESC);
