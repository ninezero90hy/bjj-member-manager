-- 선택 토큰은 해시만 저장한다. 기기당 최신 조회 최대 10개 행만 유지한다.
CREATE TABLE kiosk_selection_tokens (
  token_hash TEXT PRIMARY KEY NOT NULL,
  device_id TEXT NOT NULL,
  dojo_id TEXT NOT NULL,
  device_version INTEGER NOT NULL CHECK(device_version>0),
  lookup_id TEXT NOT NULL,
  member_id TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  FOREIGN KEY(dojo_id,device_id) REFERENCES kiosk_devices(dojo_id,id),
  FOREIGN KEY(dojo_id,member_id) REFERENCES members(dojo_id,id)
) STRICT;
CREATE INDEX kiosk_selection_tokens_device ON kiosk_selection_tokens(device_id,lookup_id);
