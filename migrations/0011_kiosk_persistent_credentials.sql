-- 스키마 적용만으로 기존 자격의 만료 정책을 변경하지 않는다.
ALTER TABLE kiosk_devices ADD COLUMN credential_no_expiry INTEGER NOT NULL DEFAULT 0
  CHECK(credential_no_expiry IN (0, 1));
ALTER TABLE kiosk_devices ADD COLUMN credential_confirmed_version INTEGER
  CHECK(credential_confirmed_version IS NULL OR credential_confirmed_version > 0);

-- 단일 행 삽입과 기존 자격 전환은 한 SQLite 문에서 원자적으로 수행된다.
CREATE TABLE kiosk_credential_activation (
  id INTEGER PRIMARY KEY CHECK(id = 1),
  activated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TRIGGER validate_kiosk_credential_activation BEFORE INSERT ON kiosk_credential_activation
WHEN NEW.activated_at <> strftime('%Y-%m-%dT%H:%M:%fZ','now')
BEGIN
  SELECT RAISE(ABORT, 'activation timestamp must be current');
END;
CREATE TRIGGER activate_kiosk_credentials AFTER INSERT ON kiosk_credential_activation
BEGIN
  UPDATE kiosk_devices SET credential_no_expiry=1
  WHERE revoked_at IS NULL AND credential_expires_at > NEW.activated_at;
END;
