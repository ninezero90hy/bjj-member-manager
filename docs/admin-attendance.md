# 관리자 출석 조회·수동 처리

로드맵 [#13](https://github.com/ninezero90hy/bjj-member-manager/issues/13)의 첫 단계로 날짜별·회원별 조회를 연결했다. 인증 없는 미리보기는 조회·저장을 제공하지 않는다. 로컬 가상 D1에서 구현·검증하며 원격 운영 적용 결과는 아니다.

- `GET /api/admin/dojos/:dojoId/attendances?date=YYYY-MM-DD&page=1`
- `GET /api/admin/dojos/:dojoId/members/:memberId/attendances?page=1`

현재 primary 관리자 세션·활성 계정·허용 지점·버전을 확인하고 같은 batch에서 다시 권한을 검사한다. 날짜별 목록과 회원 상세는 같은 attendances 테이블을 읽는다. 탈퇴 회원의 기존 이력도 보존한다. 날짜·시각은 한국 기준이며 날짜/시각 내림차순, 페이지당 20건이다. 서버 오류는 빈 목록으로 대체하지 않고 no-store로 응답한다. 전체 전화번호·기기 자격 증명은 반환하지 않는다.

사유 필수 수동 출석·정정과 감사 기록 표시는 다음 단계다.
