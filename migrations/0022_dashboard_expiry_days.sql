-- 기존 지점과 이전 Worker가 등록하는 지점에도 7일 기본값을 적용한다.
ALTER TABLE dojos ADD COLUMN dashboard_expiry_days INTEGER NOT NULL DEFAULT 7
  CHECK (typeof(dashboard_expiry_days) = 'integer' AND dashboard_expiry_days BETWEEN 1 AND 30);
