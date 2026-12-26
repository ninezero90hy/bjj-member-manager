# 개발 로드맵

개발 작업·선행 작업·완료 기준·진행 상태는 [GitHub 대표 로드맵 이슈 #1](https://github.com/ninezero90hy/bjj-member-manager/issues/1)과 연결된 하위 이슈에서 관리한다. 이 문서는 현재 구현 범위와 이슈 관리 방법을 안내한다.

## 현재 구현 범위

- Vite + React + TypeScript SPA, 관리자·키오스크 화면과 가상 데이터 미리보기.
- 설정 파일의 지점 목록·고유 ID·영문 URL 이름과 유효성 검사.
- 관리자 지점 선택, 지점별 가상 회원 목록·상세·현황 집계.
- `/kiosk/:branchSlug`의 지점별 조회와 잘못된 지점 안내.
- 앱 설정과 D1의 지점 등록으로 구분하는 지점별 조회. 빈 지점은 빈 회원·상품 목록 표시.
- 실제 로컬 Workers/D1의 가상 회원·개월 단위 상품·현재 이용기간·구매/결제/환불/휴회/변경 이력 읽기 전용 조회.
- 인증 관리자 기기 등록·조회·해제, 연결 코드 발급·교체·지속 연결, 지점 확인과 매 요청 primary 인증. 등록 기기 후보 조회·선택·하루 한 건 출석 저장·동일 키 재확인을 구현했다. [출석 저장 안내](kiosk-attendance.md)를 따른다.
- 인증 관리자 실제 오늘 출석·이용 중 회원 수·지점별 만료 예정 기간의 목록과 상세/연장 이동.
- 인증 관리자 날짜별·회원별 출석 조회·시각 정정·변경 전후/처리자 감사와 서버 수동 출석 API. [관리자 출석 안내](admin-attendance.md)의 로컬 검증 범위를 따른다.
- 인증된 회원 기본 정보 등록·감사/멱등 저장·서버 검색/상태/페이지·직접 상세·보존 이력 조회. [회원 관리 안내](member-management.md)의 검증 범위를 따른다.
- 회원 검색·상태 필터, 키오스크 회원 선택·회원권 조회·자동 초기화. 다음 요청에서 최신 D1 값을 조회.
- 별도 Workers·로컬 D1 개발 환경과 연결 확인 API, 환경 분리·API와 SPA 경계의 로컬 통합 검증.
- Free 플랜 확인 후 별도 원격 개발 D1·health Worker 배포와 상수 health CPU·가상 SQL 소비 확인.
- D1 업무 SQL 마이그레이션·로컬 개발/테스트 가상 seed·제약 및 재시드 보존 검증. 별도 원격 개발 DB에는 용량 검증용 가상 회원 4지점·각 100명을 준비.
- Google 승인 계정 연결·서버 세션·총관리자 계정 관리·현재 지점 권한 검사를 구현. 실제 Google 계정의 로컬 로그인·최초 총관리자 등록·감사 기록과 전체 지점 권한·가상 자료 조회를 확인. 별도 가상 세션의 원격 CPU·D1 계측과 실제 Google 인증의 원격 실측은 구분.
- 인증 검증용 별도 원격 개발 Worker·D1의 동일 HTTPS 출처 SPA·API, 실제 Google 계정 연결과 관리자 접근 기능 검증. 배포·기능 검증 기록은 [원격 인증 개발 안내](google-auth-remote-development.md)와 [관리자 접근 검증](admin-access-validation.md)을 참고한다.

인증 없는 회원 화면은 개발·테스트 D1의 가상 데이터 미리보기다. 운영된 배포 회차는 [운영 배포 실행서](production-deployment.md)에서 별도로 확인한다. Google 관리자 인증·지점 권한과 회원 등록·수정·탈퇴, 상품 관리, 달력 개월 계산·회원권 구매/연장·수기 결제·직접 기간 조정·보상 연장·환불 기록과 이용 중지·휴회 등록/취소/조기 복귀를 구현했다. 기기 인증·등록 기기 출석 저장과 관리자 조회·시각 정정과 수동 출석 API도 구현했다. 실제 회원·출석 기반 홈 집계도 구현했으며 [홈 집계 계약](admin-dashboard.md)의 로컬 검증 범위를 따른다. 구현 API와 가상 미리보기, 로컬 검증과 운영 배포를 구분하며 [회원 관리](member-management.md)·[상품 관리](product-management.md)·[구매/기간 조정](membership-purchases.md) 안내를 따른다. 운영 규칙은 [요구사항](requirements.md), 구현 경계와 API 계약은 [아키텍처](architecture.md)를 따른다.

## 작업 순서와 착수 관리

[운영 규칙·Workers·D1 저장·API 계약 이슈 #2](https://github.com/ninezero90hy/bjj-member-manager/issues/2)의 첫 버전 운영 규칙은 환불·출석까지 확정했다. 현행 API와 저장 경계는 [아키텍처](architecture.md), 전체 운영 확인은 [운영 검증 안내](operational-validation.md)를 따른다.

사용자 요청으로 [무료 환경 검증·D1 스키마·가상 데이터 조회 전환 이슈 #20](https://github.com/ninezero90hy/bjj-member-manager/issues/20)의 구현과 검증을 완료했다. 로컬 연결·환경 분리와 Free 플랜 확인 후 원격 개발 health·CPU·가상 SQL을 검증했고 첫 요청의 원인 미확정 500도 보존했다. 업무 스키마·로컬 가상 seed와 화면의 D1 읽기 전용 조회까지 연결했다. 별도 원격 가상 조회와 계정 부분 일자 사용량을 확인했고 일일 예상 요청·읽기 예산에는 여유가 있다. 조회 CPU 개선 후 로그·root span 수집과 대조를 보완해 동일 조건의 새 280회가 모두 정상 응답했고 CPU 280/280건·최대 6ms로 전체 대조를 통과했다. 이전 회차의 CPU 미확인 2건은 별도로 보존한다. 오류 처리·합성 서명과 Google 공개키 CPU 진단의 범위는 [원격 검증](remote-validation.md)을 따른다. [구현 PR #21](https://github.com/ninezero90hy/bjj-member-manager/pull/21)에 완료 기준과 검증을 연결하고 독립 diff 검토를 마쳤다. PR #21은 main에 병합됐고 #20은 자동 종료됐다. 실제 인증·출석 부하·계정 전체 운영 사용량의 증거 범위는 [인증 실측](google-auth-measurement.md)·[등록 기기 출석 안내](kiosk-attendance.md)·[운영 검증 #17](https://github.com/ninezero90hy/bjj-member-manager/issues/17)을 각각 따른다. [D1 개발 안내](database-development.md)와 [Workers 개발 안내](workers-development.md)를 따른다.

[Google 관리자 로그인·D1 계정·지점 권한 이슈 #4](https://github.com/ninezero90hy/bjj-member-manager/issues/4)의 설정은 [인증 안내](admin-auth.md), 최신 성능·전체 대조 근거는 [Google 인증 CPU 개선·재측정](google-auth-cpu-improvement.md)을 따른다. 이전 가상 세션·실제 Google 측정은 날짜별 회차로 보존한다. 남은 완료 기준·착수 여부·진행 상태는 이슈 #4와 [구현 PR #22](https://github.com/ninezero90hy/bjj-member-manager/pull/22)를 기준으로 한다. [회원 등록·검색·상세 이슈 #5](https://github.com/ninezero90hy/bjj-member-manager/issues/5)의 선행 조건과 착수 여부도 해당 이슈에서 관리한다.

작업의 선행 조건·우선순위·착수·보류·담당자·일정은 GitHub 이슈에서 관리한다. 작업을 재개하는 절차와 완료 기준은 [프로젝트 작업 지침](../AGENTS.md)과 [검증 기준](validation.md)을 따른다.

대표 이슈에서 아래 분류의 작업과 선행 이슈를 확인한다. 기존 단계는 분류이며 확정된 일정이나 착수 순서를 의미하지 않는다.

| 분류  | 작업 범위                                                                         |
| ----- | --------------------------------------------------------------------------------- |
| 1단계 | 운영 규칙·Workers·D1 계약, 무료 환경·조회 전환, 관리자 인증·지점 권한             |
| 2단계 | 회원 등록·수정·탈퇴, 상품, 단일 이용기간 등록·연장, 구매·수기 결제·환불·변경 이력 |
| 3단계 | 기기 등록·인증, 제한된 회원 조회, 출석 저장·중복·재시도, 기록 조회·정정           |
| 4단계 | 휴회·보상 연장, 실제 홈 집계, 백업·복구, 장애·실제 태블릿 검증                    |

## 이후 후보

운영에서 반복되는 요구가 확인된 뒤 검토할 기능은 [개발 후보 이슈 #18](https://github.com/ninezero90hy/bjj-member-manager/issues/18)에서 관리한다. 후보를 구현 대상으로 확정하면 별도 작업 이슈로 나누고 운영 규칙·권한·기존 계약 영향을 정의한다.

2026-10-12 사용자 결정으로 회원 XLSX 가져오기·내보내기와 Google Sheets 내보내기는 현재 제공 범위와 개발 후보에서 제외한다. [제거 작업 #57](https://github.com/ninezero90hy/bjj-member-manager/issues/57)과 [PR #58](https://github.com/ninezero90hy/bjj-member-manager/pull/58)에서 전용 화면·API·의존성과 안내를 정리했으며, 기존 구현 기록은 당시 이력으로 보존한다. 향후 필요하면 새로운 요구사항과 별도 이슈로 정의한다. Google 관리자 로그인·D1 원본·SQL 백업과 복구는 유지한다.

[출석 기록 기간 조회 개선 #56](https://github.com/ninezero90hy/bjj-member-manager/issues/56)은 사용자 선택에 따라 선택박스·시작/종료일·조회 버튼과 페이징 없는 전체 목록, 전체 기록 기본 탭·회원별 횟수와 선택 회원의 기간 상세를 구현한다. 계약과 사용 방법은 [관리자 출석 안내](admin-attendance.md), 진행·검증 상태는 이슈를 따른다.

## 이슈 관리 방법

- 대표 로드맵에 하위 작업 이슈를 연결한다. 각 작업에는 목표·범위·완료 기준·선행 이슈·구현 PR을 기록한다.
- `status:paused`는 재개 요청 전 보류, `status:candidate`는 확정되지 않은 아이디어다. 재개한 작업은 보류 라벨을 제거하고 담당자와 진행 내용을 갱신한다.
- 작업의 착수·검증·완료 절차는 [프로젝트 작업 지침](../AGENTS.md)을 따른다.
- 새 작업은 GitHub의 **로드맵 작업** 이슈 양식으로 등록한다. 양식의 기본 라벨은 `enhancement`, `status:paused`다.
- [요구사항](requirements.md)은 운영 규칙, [아키텍처](architecture.md)는 구조·서버 설계, `src/config/features.ts`는 화면용 기능 설명이다. 이 문서나 화면 목록에 작업별 진행 상태를 중복 기록하지 않는다.

## 운영 투입 전 확인 흐름

회원 등록 → 구매·연장 → 태블릿 조회·출석 → 관리자 기록 조회의 실제 업무 흐름을 통합 검증한다. 회원권 기간·휴회·보상·관리자 날짜 조정·환불·출석의 판정과 검증 예시는 [요구사항](requirements.md), 저장·권한·중복·재시도 계약은 [아키텍처](architecture.md)를 기준으로 한다.

작업별 완료 기준은 연결된 이슈·PR에 보존하고 검사와 증거의 구분은 [검증 기준](validation.md)을 따른다. 가상 화면 확인만으로 실제 저장·권한·운영 안정성이 검증되었다고 판단하지 않는다.

백업·복구 #16은 [백업·복구 안내](database-backup-recovery.md)의 운영 정책과 가상 자료의 격리 SQL 복원 검증 범위다. 로컬 SQL 복원을 원격 Time Travel·실제 운영 복구 증거로 취급하지 않는다. 완료 여부와 다음 순서는 GitHub 로드맵 #1에서 관리한다.
