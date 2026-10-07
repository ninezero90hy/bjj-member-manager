-- 휴회 등록 뒤 추가 구매 제한은 처리 시각이 같은 경우에도 구매 건수로 판정한다.
-- 과거 행의 등록 순서를 추정하지 않으며 NULL은 읽기 전용 보존 이력이다.
ALTER TABLE membership_pauses ADD COLUMN registered_purchase_count INTEGER
  CHECK (registered_purchase_count IS NULL OR registered_purchase_count >= 0);
