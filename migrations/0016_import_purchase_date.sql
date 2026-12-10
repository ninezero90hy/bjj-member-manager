-- 실제 구매일을 확인하지 못한 이관 기록만 내부 정렬용 시각과 구분한다.
ALTER TABLE membership_purchases ADD COLUMN purchase_date_unknown INTEGER NOT NULL DEFAULT 0
  CHECK (purchase_date_unknown IN (0, 1));

-- 회차와 원계약 연결은 영구 중복 방지와 무구매 계약의 상품 대조에 사용한다.
CREATE TABLE gwangju_import_runs (
  id TEXT PRIMARY KEY NOT NULL CHECK (length(trim(id)) > 0),
  dojo_id TEXT NOT NULL CHECK (dojo_id = 'rouge-gwangju') REFERENCES dojos(id),
  input_hash TEXT NOT NULL CHECK (length(input_hash) = 64),
  actor_admin_id TEXT NOT NULL REFERENCES admins(id),
  excluded_source_id TEXT NOT NULL CHECK (length(trim(excluded_source_id)) > 0),
  created_at TEXT NOT NULL CHECK (created_at GLOB '????-??-??T??:??:??*Z'),
  UNIQUE (dojo_id)
) STRICT;

CREATE TABLE gwangju_import_contracts (
  run_id TEXT NOT NULL REFERENCES gwangju_import_runs(id),
  source_id TEXT NOT NULL CHECK (length(trim(source_id)) > 0),
  dojo_id TEXT NOT NULL CHECK (dojo_id = 'rouge-gwangju'),
  member_id TEXT NOT NULL,
  period_id TEXT NOT NULL,
  product_id TEXT NOT NULL,
  purchase_id TEXT,
  PRIMARY KEY (run_id, source_id),
  UNIQUE (dojo_id, member_id, period_id),
  FOREIGN KEY (dojo_id, member_id, period_id) REFERENCES membership_periods(dojo_id, member_id, id),
  FOREIGN KEY (dojo_id, product_id) REFERENCES membership_products(dojo_id, id),
  FOREIGN KEY (dojo_id, member_id, period_id, purchase_id)
    REFERENCES membership_purchases(dojo_id, member_id, period_id, id)
) STRICT;

CREATE INDEX gwangju_import_contracts_product ON gwangju_import_contracts(dojo_id, product_id);
