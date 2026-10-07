-- 기존 상품과 구매 스냅샷·확정 기간은 유지하고 새 편집의 버전·별도 혜택만 추가한다.
ALTER TABLE membership_products ADD COLUMN version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1);
ALTER TABLE membership_products ADD COLUMN sales_terms TEXT NOT NULL DEFAULT '';
