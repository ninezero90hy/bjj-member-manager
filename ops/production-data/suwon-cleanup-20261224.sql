-- 수원점 승인 정리 한 회차. 같은 GitHub 점검 창에서 백업·복원을 먼저 확인한다.
-- 변경과 완료 검사를 트리거의 단일 INSERT 문에 묶어 오류 시 해당 변경을 원복한다.
CREATE TABLE ops_suwon_cleanup_20261224 (id INTEGER PRIMARY KEY CHECK (id = 1)) STRICT;

CREATE TRIGGER apply_ops_suwon_cleanup_20261224
AFTER INSERT ON ops_suwon_cleanup_20261224
BEGIN
  SELECT CASE WHEN
    date('now', '+9 hours') <> '2026-12-24'
    OR NOT EXISTS (SELECT 1 FROM dojos WHERE id = 'rouge-suwon' AND slug = 'suwon')
    OR NOT EXISTS (SELECT 1 FROM production_maintenance WHERE id = 1 AND phase = 'changing')
    OR EXISTS (SELECT 1 FROM production_maintenance_requests)
    OR (SELECT count(*) FROM members WHERE dojo_id = 'rouge-suwon') <> 6
    OR (SELECT count(*) FROM members WHERE dojo_id = 'rouge-suwon' AND withdrawn_at IS NOT NULL) <> 1
    OR (SELECT count(*) FROM membership_periods WHERE dojo_id = 'rouge-suwon') <> 6
    OR (SELECT count(*) FROM membership_purchases WHERE dojo_id = 'rouge-suwon') <> 6
    OR (SELECT count(*) FROM membership_products WHERE dojo_id = 'rouge-suwon') <> 6
    OR (SELECT count(*) FROM attendances WHERE dojo_id = 'rouge-suwon') <> 6
    OR (SELECT count(*) FROM payments WHERE dojo_id = 'rouge-suwon') <> 6
    OR (SELECT count(*) FROM membership_schedules WHERE dojo_id = 'rouge-suwon') <> 5
    OR (SELECT count(*) FROM membership_pauses WHERE dojo_id = 'rouge-suwon') <> 1
    OR (SELECT count(*) FROM membership_refunds WHERE dojo_id = 'rouge-suwon') <> 1
    OR (SELECT count(*) FROM audit_logs WHERE dojo_id = 'rouge-suwon' AND member_id IS NOT NULL) <> 1
    OR EXISTS (SELECT 1 FROM audit_logs WHERE dojo_id = 'rouge-suwon' AND member_id IS NULL AND target_type = 'product')
    OR EXISTS (SELECT 1 FROM idempotency_requests WHERE dojo_id = 'rouge-suwon')
  THEN RAISE(ABORT, 'Suwon cleanup preconditions changed') END;

  DELETE FROM audit_logs WHERE dojo_id = 'rouge-suwon' AND member_id IS NOT NULL;
  DELETE FROM attendances WHERE dojo_id = 'rouge-suwon';
  DELETE FROM membership_schedules WHERE dojo_id = 'rouge-suwon';
  DELETE FROM payments WHERE dojo_id = 'rouge-suwon';
  DELETE FROM membership_refunds WHERE dojo_id = 'rouge-suwon';
  DELETE FROM membership_pauses WHERE dojo_id = 'rouge-suwon';
  DELETE FROM membership_purchases WHERE dojo_id = 'rouge-suwon';
  UPDATE members SET current_period_id = NULL WHERE dojo_id = 'rouge-suwon';
  DELETE FROM membership_periods WHERE dojo_id = 'rouge-suwon';
  DELETE FROM members WHERE dojo_id = 'rouge-suwon';
  DELETE FROM membership_products WHERE dojo_id = 'rouge-suwon';

  SELECT CASE WHEN
    EXISTS (SELECT 1 FROM members WHERE dojo_id = 'rouge-suwon')
    OR EXISTS (SELECT 1 FROM membership_periods WHERE dojo_id = 'rouge-suwon')
    OR EXISTS (SELECT 1 FROM membership_purchases WHERE dojo_id = 'rouge-suwon')
    OR EXISTS (SELECT 1 FROM membership_products WHERE dojo_id = 'rouge-suwon')
    OR EXISTS (SELECT 1 FROM attendances WHERE dojo_id = 'rouge-suwon')
    OR EXISTS (SELECT 1 FROM payments WHERE dojo_id = 'rouge-suwon')
    OR EXISTS (SELECT 1 FROM membership_schedules WHERE dojo_id = 'rouge-suwon')
    OR EXISTS (SELECT 1 FROM membership_pauses WHERE dojo_id = 'rouge-suwon')
    OR EXISTS (SELECT 1 FROM membership_refunds WHERE dojo_id = 'rouge-suwon')
    OR EXISTS (SELECT 1 FROM audit_logs WHERE dojo_id = 'rouge-suwon' AND member_id IS NOT NULL)
  THEN RAISE(ABORT, 'Suwon cleanup did not remove all approved rows') END;
END;

INSERT INTO ops_suwon_cleanup_20261224 (id) VALUES (1);

-- SQLite removes the attached trigger when dropping this control table.
DROP TABLE ops_suwon_cleanup_20261224;
