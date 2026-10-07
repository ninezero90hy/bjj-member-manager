-- 기기별 한 행의 공유 제한을 primary D1에서 원자적으로 갱신한다. 조회값·전화번호를 저장하지 않는다.
CREATE TABLE kiosk_request_limits (
  device_id TEXT PRIMARY KEY NOT NULL REFERENCES kiosk_devices(id),
  window_started_at TEXT NOT NULL,
  request_count INTEGER NOT NULL CHECK(request_count BETWEEN 1 AND 20),
  operation_id TEXT NOT NULL
) STRICT;
