-- 승인된 Google subject와 표시 정보를 분리하며 이메일만으로 계정을 연결하지 않는다.
ALTER TABLE admins ADD COLUMN email TEXT NOT NULL DEFAULT '';
ALTER TABLE admins ADD COLUMN display_name TEXT NOT NULL DEFAULT '';
ALTER TABLE admins ADD COLUMN version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0);

-- Google 검증을 통과한 요청만 보관한다. 승인 전에는 admins 및 세션을 만들지 않는다.
CREATE TABLE admin_login_requests (
  id TEXT PRIMARY KEY NOT NULL CHECK (length(trim(id)) > 0),
  google_sub TEXT NOT NULL UNIQUE CHECK (length(trim(google_sub)) > 0),
  email TEXT NOT NULL CHECK (length(trim(email)) > 0),
  display_name TEXT NOT NULL CHECK (length(trim(display_name)) > 0),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  requested_at TEXT NOT NULL CHECK (requested_at GLOB '????-??-??T??:??:??*Z'),
  expires_at TEXT NOT NULL CHECK (expires_at GLOB '????-??-??T??:??:??*Z'),
  approved_admin_id TEXT REFERENCES admins(id),
  CHECK (requested_at < expires_at),
  CHECK ((status = 'approved') = (approved_admin_id IS NOT NULL))
) STRICT;

CREATE INDEX admin_login_requests_expiry ON admin_login_requests(status, expires_at, id);

-- 브라우저의 일회용 challenge와 Google nonce는 원문 대신 해시만 보관한다.
CREATE TABLE admin_login_challenges (
  credential_hash TEXT PRIMARY KEY NOT NULL CHECK (length(trim(credential_hash)) > 0),
  nonce_hash TEXT NOT NULL CHECK (length(trim(nonce_hash)) > 0),
  expires_at TEXT NOT NULL CHECK (expires_at GLOB '????-??-??T??:??:??*Z')
) STRICT;

CREATE INDEX admin_login_challenges_expiry ON admin_login_challenges(expires_at);
