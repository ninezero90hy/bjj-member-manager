-- 명시적 관리자 정정은 기존 출석 ID·날짜를 보존하며 낙관적 버전으로 덮어쓰기를 막는다.
ALTER TABLE attendances ADD COLUMN version INTEGER NOT NULL DEFAULT 1 CHECK(version>=1);
