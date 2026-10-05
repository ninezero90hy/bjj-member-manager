-- 지점별 업무 원본을 저장한다. 현재 회원 화면은 개발·테스트 가상 자료를 조회하며 운영 인증·업무 쓰기는 후속 구현이다.
-- 날짜는 한국 날짜 YYYY-MM-DD, 사건 시각은 UTC ISO 8601이다. 개월 계산은 도메인에서 수행한다.
-- FK를 끄거나 기존 테이블을 삭제하지 않는다. 적용 이력과 재실행은 Wrangler 마이그레이션으로 관리한다.

CREATE TABLE dojos (
  id TEXT PRIMARY KEY NOT NULL CHECK (length(trim(id)) > 0),
  slug TEXT NOT NULL UNIQUE CHECK (
    length(slug) > 0 AND slug NOT GLOB '*[^a-z0-9-]*'
    AND substr(slug, 1, 1) <> '-' AND substr(slug, -1) <> '-' AND instr(slug, '--') = 0
  ),
  name TEXT NOT NULL CHECK (length(trim(name)) > 0),
  timezone TEXT NOT NULL DEFAULT 'Asia/Seoul' CHECK (timezone = 'Asia/Seoul'),
  created_at TEXT NOT NULL CHECK (created_at GLOB '????-??-??T??:??:??*Z'),
  updated_at TEXT NOT NULL CHECK (updated_at GLOB '????-??-??T??:??:??*Z')
) STRICT;

CREATE TABLE admins (
  id TEXT PRIMARY KEY NOT NULL CHECK (length(trim(id)) > 0),
  google_sub TEXT NOT NULL UNIQUE CHECK (length(trim(google_sub)) > 0),
  role TEXT NOT NULL CHECK (role IN ('super_admin', 'branch_admin')),
  disabled_at TEXT CHECK (disabled_at IS NULL OR disabled_at GLOB '????-??-??T??:??:??*Z'),
  created_at TEXT NOT NULL CHECK (created_at GLOB '????-??-??T??:??:??*Z'),
  updated_at TEXT NOT NULL CHECK (updated_at GLOB '????-??-??T??:??:??*Z')
) STRICT;

CREATE TABLE admin_dojo_permissions (
  admin_id TEXT NOT NULL REFERENCES admins(id),
  dojo_id TEXT NOT NULL REFERENCES dojos(id),
  created_at TEXT NOT NULL CHECK (created_at GLOB '????-??-??T??:??:??*Z'),
  PRIMARY KEY (admin_id, dojo_id)
) STRICT;

CREATE INDEX admin_dojo_permissions_dojo ON admin_dojo_permissions(dojo_id, admin_id);

-- 자격 증명 원문을 위한 컬럼을 두지 않는다. 권한·해시 생성과 검증은 인증 API의 책임이다.
CREATE TABLE admin_sessions (
  id TEXT PRIMARY KEY NOT NULL CHECK (length(trim(id)) > 0),
  admin_id TEXT NOT NULL REFERENCES admins(id),
  credential_hash TEXT NOT NULL UNIQUE CHECK (length(trim(credential_hash)) > 0),
  expires_at TEXT NOT NULL CHECK (expires_at GLOB '????-??-??T??:??:??*Z'),
  revoked_at TEXT CHECK (revoked_at IS NULL OR revoked_at GLOB '????-??-??T??:??:??*Z'),
  created_at TEXT NOT NULL CHECK (created_at GLOB '????-??-??T??:??:??*Z'),
  last_used_at TEXT CHECK (last_used_at IS NULL OR last_used_at GLOB '????-??-??T??:??:??*Z')
) STRICT;

CREATE INDEX admin_sessions_admin ON admin_sessions(admin_id, expires_at);
CREATE INDEX admin_sessions_expiry ON admin_sessions(expires_at);

-- 현재 기간은 회원의 포인터 한 개로 결정한다. 별도 is_current 플래그와 예정 계약은 저장하지 않는다.
CREATE TABLE members (
  id TEXT PRIMARY KEY NOT NULL CHECK (length(trim(id)) > 0),
  dojo_id TEXT NOT NULL REFERENCES dojos(id),
  name TEXT NOT NULL CHECK (length(trim(name)) > 0),
  phone TEXT NOT NULL CHECK (length(phone) >= 4 AND phone NOT GLOB '*[^0-9]*'),
  phone_last4 TEXT NOT NULL CHECK (
    phone_last4 GLOB '[0-9][0-9][0-9][0-9]' AND phone_last4 = substr(phone, -4)
  ),
  registered_date TEXT NOT NULL CHECK (
    registered_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
    AND registered_date >= '0001-01-01' AND date(registered_date, '+0 days') IS registered_date
  ),
  belt TEXT NOT NULL DEFAULT 'white' CHECK (belt IN ('white', 'blue', 'purple', 'brown', 'black')),
  stripes INTEGER NOT NULL DEFAULT 0 CHECK (stripes BETWEEN 0 AND 4),
  notes TEXT NOT NULL DEFAULT '',
  withdrawn_at TEXT CHECK (withdrawn_at IS NULL OR withdrawn_at GLOB '????-??-??T??:??:??*Z'),
  current_period_id TEXT,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TEXT NOT NULL CHECK (created_at GLOB '????-??-??T??:??:??*Z'),
  updated_at TEXT NOT NULL CHECK (updated_at GLOB '????-??-??T??:??:??*Z'),
  UNIQUE (dojo_id, id),
  FOREIGN KEY (dojo_id, id, current_period_id)
    REFERENCES membership_periods(dojo_id, member_id, id) DEFERRABLE INITIALLY DEFERRED
) STRICT;

-- 전화번호와 뒤 4자리는 고유 값이 아니다. 같은 연락처를 쓰는 가족을 별도 ID로 관리한다.
CREATE INDEX members_phone_last4 ON members(dojo_id, phone_last4, id);
CREATE INDEX members_name ON members(dojo_id, name, id);
CREATE INDEX members_phone ON members(dojo_id, phone, id);
CREATE INDEX members_current_period ON members(dojo_id, current_period_id);

CREATE TABLE membership_products (
  id TEXT PRIMARY KEY NOT NULL CHECK (length(trim(id)) > 0),
  dojo_id TEXT NOT NULL REFERENCES dojos(id),
  name TEXT NOT NULL CHECK (length(trim(name)) > 0),
  duration_months INTEGER NOT NULL CHECK (duration_months > 0),
  price_krw INTEGER NOT NULL CHECK (price_krw >= 0),
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  created_at TEXT NOT NULL CHECK (created_at GLOB '????-??-??T??:??:??*Z'),
  updated_at TEXT NOT NULL CHECK (updated_at GLOB '????-??-??T??:??:??*Z'),
  UNIQUE (dojo_id, id)
) STRICT;

CREATE INDEX membership_products_available ON membership_products(dojo_id, is_active, id);

CREATE TABLE membership_periods (
  id TEXT PRIMARY KEY NOT NULL CHECK (length(trim(id)) > 0),
  dojo_id TEXT NOT NULL,
  member_id TEXT NOT NULL,
  start_date TEXT NOT NULL CHECK (
    start_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
    AND start_date >= '0001-01-01' AND date(start_date, '+0 days') IS start_date
  ),
  end_date TEXT NOT NULL CHECK (
    end_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
    AND end_date >= '0001-01-01' AND date(end_date, '+0 days') IS end_date
  ),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'refunded')),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TEXT NOT NULL CHECK (created_at GLOB '????-??-??T??:??:??*Z'),
  updated_at TEXT NOT NULL CHECK (updated_at GLOB '????-??-??T??:??:??*Z'),
  CHECK (start_date <= end_date),
  UNIQUE (dojo_id, id),
  UNIQUE (dojo_id, member_id, id),
  FOREIGN KEY (dojo_id, member_id) REFERENCES members(dojo_id, id)
) STRICT;

CREATE INDEX membership_periods_member ON membership_periods(dojo_id, member_id, created_at DESC, id);
CREATE INDEX membership_periods_expiry ON membership_periods(dojo_id, end_date, member_id);

-- 상품을 수정한 뒤에도 판매 당시 조건을 읽을 수 있도록 구매 행에 스냅샷을 저장한다.
-- 이력 변경 금지·환불 상태 재활성화 금지와 업무 전체의 원자성은 후속 쓰기 API에서 검증한다.
CREATE TABLE membership_purchases (
  id TEXT PRIMARY KEY NOT NULL CHECK (length(trim(id)) > 0),
  dojo_id TEXT NOT NULL,
  member_id TEXT NOT NULL,
  period_id TEXT NOT NULL,
  product_id TEXT NOT NULL,
  product_name_snapshot TEXT NOT NULL CHECK (length(trim(product_name_snapshot)) > 0),
  duration_months_snapshot INTEGER NOT NULL CHECK (duration_months_snapshot > 0),
  amount_krw INTEGER NOT NULL CHECK (amount_krw >= 0),
  sales_terms_snapshot_json TEXT NOT NULL CHECK (json_valid(sales_terms_snapshot_json)),
  calculated_start_date TEXT NOT NULL CHECK (
    calculated_start_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
    AND calculated_start_date >= '0001-01-01' AND date(calculated_start_date, '+0 days') IS calculated_start_date
  ),
  calculated_end_date TEXT NOT NULL CHECK (
    calculated_end_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
    AND calculated_end_date >= '0001-01-01' AND date(calculated_end_date, '+0 days') IS calculated_end_date
  ),
  created_by_admin_id TEXT NOT NULL REFERENCES admins(id),
  purchased_at TEXT NOT NULL CHECK (purchased_at GLOB '????-??-??T??:??:??*Z'),
  created_at TEXT NOT NULL CHECK (created_at GLOB '????-??-??T??:??:??*Z'),
  CHECK (calculated_start_date <= calculated_end_date),
  UNIQUE (dojo_id, id),
  UNIQUE (dojo_id, member_id, period_id, id),
  FOREIGN KEY (dojo_id, member_id, period_id) REFERENCES membership_periods(dojo_id, member_id, id),
  FOREIGN KEY (dojo_id, product_id) REFERENCES membership_products(dojo_id, id)
) STRICT;

CREATE INDEX membership_purchases_history
  ON membership_purchases(dojo_id, member_id, period_id, purchased_at DESC, id);
CREATE INDEX membership_purchases_product ON membership_purchases(dojo_id, product_id);

CREATE TABLE payments (
  id TEXT PRIMARY KEY NOT NULL CHECK (length(trim(id)) > 0),
  dojo_id TEXT NOT NULL,
  member_id TEXT NOT NULL,
  period_id TEXT NOT NULL,
  purchase_id TEXT NOT NULL,
  amount_krw INTEGER NOT NULL CHECK (amount_krw >= 0),
  method TEXT NOT NULL CHECK (method IN ('cash', 'card', 'bank_transfer', 'other')),
  paid_at TEXT NOT NULL CHECK (paid_at GLOB '????-??-??T??:??:??*Z'),
  notes TEXT NOT NULL DEFAULT '',
  created_by_admin_id TEXT NOT NULL REFERENCES admins(id),
  created_at TEXT NOT NULL CHECK (created_at GLOB '????-??-??T??:??:??*Z'),
  UNIQUE (dojo_id, id),
  FOREIGN KEY (dojo_id, member_id, period_id, purchase_id)
    REFERENCES membership_purchases(dojo_id, member_id, period_id, id)
) STRICT;

CREATE INDEX payments_purchase ON payments(dojo_id, purchase_id, paid_at DESC, id);
CREATE INDEX payments_date ON payments(dojo_id, paid_at DESC, id);

CREATE TABLE membership_refunds (
  id TEXT PRIMARY KEY NOT NULL CHECK (length(trim(id)) > 0),
  dojo_id TEXT NOT NULL,
  member_id TEXT NOT NULL,
  period_id TEXT NOT NULL,
  amount_krw INTEGER NOT NULL CHECK (amount_krw >= 0),
  refund_date TEXT NOT NULL CHECK (
    refund_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
    AND refund_date >= '0001-01-01' AND date(refund_date, '+0 days') IS refund_date
  ),
  reason TEXT NOT NULL CHECK (length(trim(reason)) > 0),
  created_by_admin_id TEXT NOT NULL REFERENCES admins(id),
  created_at TEXT NOT NULL CHECK (created_at GLOB '????-??-??T??:??:??*Z'),
  UNIQUE (dojo_id, id),
  UNIQUE (dojo_id, member_id, period_id, id),
  UNIQUE (dojo_id, period_id),
  FOREIGN KEY (dojo_id, member_id, period_id) REFERENCES membership_periods(dojo_id, member_id, id)
) STRICT;

CREATE INDEX membership_refunds_member ON membership_refunds(dojo_id, member_id, created_at DESC, id);

CREATE TABLE membership_pauses (
  id TEXT PRIMARY KEY NOT NULL CHECK (length(trim(id)) > 0),
  dojo_id TEXT NOT NULL,
  member_id TEXT NOT NULL,
  period_id TEXT NOT NULL,
  requested_start_date TEXT NOT NULL CHECK (
    requested_start_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
    AND requested_start_date >= '0001-01-01' AND date(requested_start_date, '+0 days') IS requested_start_date
  ),
  requested_end_date TEXT NOT NULL CHECK (
    requested_end_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
    AND requested_end_date >= '0001-01-01' AND date(requested_end_date, '+0 days') IS requested_end_date
  ),
  actual_start_date TEXT CHECK (
    actual_start_date IS NULL OR (
      actual_start_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
      AND actual_start_date >= '0001-01-01' AND date(actual_start_date, '+0 days') IS actual_start_date
    )
  ),
  actual_end_date TEXT CHECK (
    actual_end_date IS NULL OR (
      actual_end_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
      AND actual_end_date >= '0001-01-01' AND date(actual_end_date, '+0 days') IS actual_end_date
    )
  ),
  granted_days INTEGER NOT NULL CHECK (granted_days > 0),
  recovered_days INTEGER NOT NULL DEFAULT 0 CHECK (recovered_days >= 0 AND recovered_days <= granted_days),
  reason TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'registered' CHECK (status IN ('registered', 'cancelled', 'returned')),
  created_by_admin_id TEXT NOT NULL REFERENCES admins(id),
  created_at TEXT NOT NULL CHECK (created_at GLOB '????-??-??T??:??:??*Z'),
  resolved_by_admin_id TEXT REFERENCES admins(id),
  resolved_at TEXT CHECK (resolved_at IS NULL OR resolved_at GLOB '????-??-??T??:??:??*Z'),
  CHECK (requested_start_date <= requested_end_date),
  CHECK ((actual_start_date IS NULL) = (actual_end_date IS NULL)),
  CHECK (actual_start_date IS NULL OR (
    actual_start_date >= requested_start_date
    AND actual_end_date <= requested_end_date AND actual_start_date <= actual_end_date
  )),
  CHECK (status <> 'cancelled' OR actual_start_date IS NULL),
  CHECK (status <> 'registered' OR (actual_start_date IS NOT NULL AND actual_end_date IS NOT NULL)),
  CHECK ((resolved_by_admin_id IS NULL) = (resolved_at IS NULL)),
  UNIQUE (dojo_id, id),
  UNIQUE (dojo_id, member_id, period_id, id),
  FOREIGN KEY (dojo_id, member_id, period_id) REFERENCES membership_periods(dojo_id, member_id, id)
) STRICT;

CREATE INDEX membership_pauses_dates
  ON membership_pauses(dojo_id, member_id, actual_start_date, actual_end_date);
CREATE INDEX membership_pauses_history
  ON membership_pauses(dojo_id, member_id, period_id, created_at DESC, id);

CREATE TABLE membership_period_changes (
  id TEXT PRIMARY KEY NOT NULL CHECK (length(trim(id)) > 0),
  dojo_id TEXT NOT NULL,
  member_id TEXT NOT NULL,
  period_id TEXT NOT NULL,
  purchase_id TEXT,
  pause_id TEXT,
  refund_id TEXT,
  kind TEXT NOT NULL CHECK (
    kind IN ('registration', 'extension', 'pause', 'pause_cancel', 'pause_return', 'compensation', 'adjustment', 'refund')
  ),
  before_start_date TEXT CHECK (
    before_start_date IS NULL OR (
      before_start_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
      AND before_start_date >= '0001-01-01' AND date(before_start_date, '+0 days') IS before_start_date
    )
  ),
  before_end_date TEXT CHECK (
    before_end_date IS NULL OR (
      before_end_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
      AND before_end_date >= '0001-01-01' AND date(before_end_date, '+0 days') IS before_end_date
    )
  ),
  after_start_date TEXT NOT NULL CHECK (
    after_start_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
    AND after_start_date >= '0001-01-01' AND date(after_start_date, '+0 days') IS after_start_date
  ),
  after_end_date TEXT NOT NULL CHECK (
    after_end_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
    AND after_end_date >= '0001-01-01' AND date(after_end_date, '+0 days') IS after_end_date
  ),
  before_status TEXT CHECK (before_status IS NULL OR before_status IN ('active', 'refunded')),
  after_status TEXT NOT NULL CHECK (after_status IN ('active', 'refunded')),
  duration_months INTEGER CHECK (duration_months IS NULL OR duration_months > 0),
  days_delta INTEGER,
  reason TEXT NOT NULL DEFAULT '',
  created_by_admin_id TEXT NOT NULL REFERENCES admins(id),
  created_at TEXT NOT NULL CHECK (created_at GLOB '????-??-??T??:??:??*Z'),
  CHECK ((before_start_date IS NULL) = (before_end_date IS NULL)),
  CHECK ((before_start_date IS NULL) = (before_status IS NULL)),
  CHECK (before_start_date IS NULL OR before_start_date <= before_end_date),
  CHECK (after_start_date <= after_end_date),
  CHECK (kind NOT IN ('compensation', 'adjustment', 'refund') OR length(trim(reason)) > 0),
  UNIQUE (dojo_id, id),
  FOREIGN KEY (dojo_id, member_id, period_id) REFERENCES membership_periods(dojo_id, member_id, id),
  FOREIGN KEY (dojo_id, member_id, period_id, purchase_id)
    REFERENCES membership_purchases(dojo_id, member_id, period_id, id),
  FOREIGN KEY (dojo_id, member_id, period_id, pause_id)
    REFERENCES membership_pauses(dojo_id, member_id, period_id, id),
  FOREIGN KEY (dojo_id, member_id, period_id, refund_id)
    REFERENCES membership_refunds(dojo_id, member_id, period_id, id)
) STRICT;

CREATE INDEX membership_period_changes_history
  ON membership_period_changes(dojo_id, member_id, created_at DESC, id);
CREATE INDEX membership_period_changes_period
  ON membership_period_changes(dojo_id, member_id, period_id, created_at DESC, id);

CREATE TABLE kiosk_devices (
  id TEXT PRIMARY KEY NOT NULL CHECK (length(trim(id)) > 0),
  dojo_id TEXT NOT NULL REFERENCES dojos(id),
  name TEXT NOT NULL CHECK (length(trim(name)) > 0),
  credential_hash TEXT NOT NULL UNIQUE CHECK (length(trim(credential_hash)) > 0),
  created_by_admin_id TEXT NOT NULL REFERENCES admins(id),
  created_at TEXT NOT NULL CHECK (created_at GLOB '????-??-??T??:??:??*Z'),
  last_used_at TEXT CHECK (last_used_at IS NULL OR last_used_at GLOB '????-??-??T??:??:??*Z'),
  revoked_at TEXT CHECK (revoked_at IS NULL OR revoked_at GLOB '????-??-??T??:??:??*Z'),
  UNIQUE (dojo_id, id)
) STRICT;

CREATE INDEX kiosk_devices_dojo ON kiosk_devices(dojo_id, revoked_at, id);

CREATE TABLE attendances (
  id TEXT PRIMARY KEY NOT NULL CHECK (length(trim(id)) > 0),
  dojo_id TEXT NOT NULL,
  member_id TEXT NOT NULL,
  attendance_date TEXT NOT NULL CHECK (
    attendance_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
    AND attendance_date >= '0001-01-01' AND date(attendance_date, '+0 days') IS attendance_date
  ),
  checked_in_at TEXT NOT NULL CHECK (checked_in_at GLOB '????-??-??T??:??:??*Z'),
  source TEXT NOT NULL CHECK (source IN ('kiosk', 'admin')),
  kiosk_device_id TEXT,
  created_by_admin_id TEXT REFERENCES admins(id),
  reason TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL CHECK (created_at GLOB '????-??-??T??:??:??*Z'),
  CHECK (
    (source = 'kiosk' AND kiosk_device_id IS NOT NULL AND created_by_admin_id IS NULL)
    OR (source = 'admin' AND created_by_admin_id IS NOT NULL AND kiosk_device_id IS NULL AND length(trim(reason)) > 0)
  ),
  UNIQUE (dojo_id, id),
  UNIQUE (dojo_id, member_id, attendance_date),
  FOREIGN KEY (dojo_id, member_id) REFERENCES members(dojo_id, id),
  FOREIGN KEY (dojo_id, kiosk_device_id) REFERENCES kiosk_devices(dojo_id, id)
) STRICT;

CREATE INDEX attendances_daily ON attendances(dojo_id, attendance_date, checked_in_at, id);
CREATE INDEX attendances_member ON attendances(dojo_id, member_id, attendance_date DESC, id);

-- 전체 관리자 업무와 개발 seed 마커는 지점을 생략할 수 있다. 회원·기기 참조는 같은 지점을 사용한다.
CREATE TABLE audit_logs (
  id TEXT PRIMARY KEY NOT NULL CHECK (length(trim(id)) > 0),
  dojo_id TEXT REFERENCES dojos(id),
  member_id TEXT,
  actor_admin_id TEXT REFERENCES admins(id),
  actor_kiosk_device_id TEXT,
  operation TEXT NOT NULL CHECK (length(trim(operation)) > 0),
  target_type TEXT NOT NULL CHECK (length(trim(target_type)) > 0),
  target_id TEXT NOT NULL CHECK (length(trim(target_id)) > 0),
  before_json TEXT CHECK (before_json IS NULL OR json_valid(before_json)),
  after_json TEXT CHECK (after_json IS NULL OR json_valid(after_json)),
  reason TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL CHECK (created_at GLOB '????-??-??T??:??:??*Z'),
  CHECK ((actor_admin_id IS NOT NULL) <> (actor_kiosk_device_id IS NOT NULL)),
  CHECK (member_id IS NULL OR dojo_id IS NOT NULL),
  CHECK (actor_kiosk_device_id IS NULL OR dojo_id IS NOT NULL),
  FOREIGN KEY (dojo_id, member_id) REFERENCES members(dojo_id, id),
  FOREIGN KEY (dojo_id, actor_kiosk_device_id) REFERENCES kiosk_devices(dojo_id, id)
) STRICT;

CREATE INDEX audit_logs_dojo ON audit_logs(dojo_id, created_at DESC, id);
CREATE INDEX audit_logs_member ON audit_logs(dojo_id, member_id, created_at DESC, id);
CREATE INDEX audit_logs_admin ON audit_logs(actor_admin_id, created_at DESC, id);

CREATE TABLE idempotency_requests (
  id TEXT PRIMARY KEY NOT NULL CHECK (length(trim(id)) > 0),
  dojo_id TEXT NOT NULL REFERENCES dojos(id),
  requester_admin_id TEXT REFERENCES admins(id),
  requester_kiosk_device_id TEXT,
  idempotency_key TEXT NOT NULL CHECK (length(trim(idempotency_key)) > 0),
  request_hash TEXT NOT NULL CHECK (length(trim(request_hash)) > 0),
  response_status INTEGER NOT NULL CHECK (response_status BETWEEN 200 AND 599),
  response_json TEXT NOT NULL CHECK (json_valid(response_json)),
  created_at TEXT NOT NULL CHECK (created_at GLOB '????-??-??T??:??:??*Z'),
  expires_at TEXT NOT NULL CHECK (expires_at GLOB '????-??-??T??:??:??*Z'),
  CHECK ((requester_admin_id IS NOT NULL) <> (requester_kiosk_device_id IS NOT NULL)),
  FOREIGN KEY (dojo_id, requester_kiosk_device_id) REFERENCES kiosk_devices(dojo_id, id)
) STRICT;

CREATE UNIQUE INDEX idempotency_requests_admin_key
  ON idempotency_requests(requester_admin_id, idempotency_key)
  WHERE requester_admin_id IS NOT NULL;
CREATE UNIQUE INDEX idempotency_requests_kiosk_key
  ON idempotency_requests(requester_kiosk_device_id, idempotency_key)
  WHERE requester_kiosk_device_id IS NOT NULL;
CREATE INDEX idempotency_requests_expiry ON idempotency_requests(expires_at);
