-- 기존 가상 기기의 자격 증명을 활성화하지 않는다. 발급 전에는 만료 시각이 NULL이다.
ALTER TABLE kiosk_devices ADD COLUMN version INTEGER NOT NULL DEFAULT 1 CHECK(version > 0);
ALTER TABLE kiosk_devices ADD COLUMN credential_expires_at TEXT
  CHECK(credential_expires_at IS NULL OR credential_expires_at GLOB '????-??-??T??:??:??*Z');
