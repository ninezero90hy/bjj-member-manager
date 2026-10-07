-- 조회 이후 이름·전화번호 등 후보 식별 정보가 바뀌면 다시 검색하도록 한다.
-- 이전 형식의 토큰은 0으로 두어 선택 시 활성화하지 않는다.
ALTER TABLE kiosk_selection_tokens ADD COLUMN member_version INTEGER NOT NULL DEFAULT 0 CHECK(member_version>=0);
