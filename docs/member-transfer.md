# 회원 엑셀·Google 시트 가져오기/내보내기

[#35](https://github.com/ninezero90hy/bjj-member-manager/issues/35)는 #18에서 사용자 요청으로 재개한 확장이다. Vite + React + TypeScript SPA와 D1 원본을 유지한다. 인증된 지점 회원 관리의 **회원 가져오기·내보내기**에서 사용한다. 인증 없는 가상 미리보기에는 제공하지 않는다.

## 엑셀 규칙

신규 등록은 회원 기본정보만 처리한다. 기존 회원 수정·회원권·결제·출석·벨트 이력 이관은 포함하지 않는다. XLSX 단일 시트의 열은 `회원 ID / 이름 / 전화번호 / 등록일 / 메모`다. 신규 양식의 회원 ID는 비운다. 등록일은 `YYYY-MM-DD`, 전화번호를 포함한 모든 값은 텍스트로 입력한다. 숫자·날짜 셀을 임의로 추정하거나 선행 0을 복구하지 않는다. 등록 기본값은 기존 API와 동일하다.

파일은 2MB 이하·압축 해제 8MB 이하·100개 내부 파일 이하·회원 최대 500행이다. 원본 파일을 서버로 업로드하지 않고 브라우저에서 읽기 전에 압축 메타데이터를 검사한다. 수식·매크로·외부 연결·여러 시트와 다른 열을 거절한다. 모든 행을 검토하며 오류가 하나라도 있으면 저장을 시작하지 않는다. 이름·전화번호·등록일·메모가 완전히 같은 파일 내 행은 오류로 표시한다. 같은 전화번호의 가족은 다른 이름 등으로 각각 등록할 수 있다. 전화번호로 기존 회원을 찾아 덮어쓰거나 자동 병합하지 않는다.

저장은 기존 회원 등록 API를 순차 호출한다. 행마다 새 회원 ID·감사·24시간 멱등 결과를 원자적으로 저장한다. 파일 전체의 원자 저장은 아니다. 오류가 난 첫 행에서 멈추고 이미 확정된 행은 재등록하지 않으며 미확정 행은 같은 본문·키로 수동 재확인한다. 화면을 닫거나 지점을 바꾸면 메모리 키가 사라지므로 회원 목록에서 결과를 먼저 확인한다. 같은 원본 파일을 새 가져오기로 다시 실행하면 신규 등록이므로 자동 중복 방지로 표시하지 않는다.

내보내기는 검색/페이지와 관계없이 현재 지점의 전체 기본정보(탈퇴 회원 포함)를 읽는다. 최대 500명을 넘으면 부분 파일을 만들지 않고 거절한다. 보존용 파일에는 회원 ID를 넣어 신규 가져오기에 그대로 재등록하지 못하게 한다. 전화번호·수식처럼 보이는 메모도 XLSX 문자열 셀로 쓴다. 회원권/구매/결제/감사 이력을 포함한 백업이나 복원 파일이 아니다.

## Google 시트 규칙

사용자는 D1 → 지정 Google 스프레드시트의 수동 내보내기로 확정했다. 문서 HTTPS 주소 또는 문서 ID를 입력하고 개인정보 반출 안내를 확인한 뒤 별도 Google 권한 동의 버튼을 누른다. 매번 새로운 `MAT 지점 시각 ID` 탭에 전체 기본정보를 기록한다. 기존 탭/다른 지점 파일을 덮어쓰지 않고 시트 편집을 D1에 가져오지 않는다. 예약·정기 동기화·백업은 제공하지 않는다.

Google Identity Services의 OAuth token model을 사용한다. 앱 로그인용 ID token과 시트용 access token은 별개다. 현재 로그인 설정의 공개 client ID를 사용하며 Google Cloud 프로젝트에서 Sheets API 활성화·OAuth 동의 화면·허용 JavaScript 출처·필요 시 테스트 사용자를 준비해야 한다. 지정 기존 문서를 사용하므로 `https://www.googleapis.com/auth/spreadsheets` 범위를 별도로 요청한다. 이 범위의 Google 권한은 현재 지정 문서보다 넓으므로 실제 동의 내용을 확인한다. 사용자는 선택한 Google 계정이 대상 문서를 편집할 수 있어야 한다. 실제 설정 변경·권한 부여·외부 시트 쓰기는 로컬 테스트에서 수행하지 않는다.

권한 동의 후에도 D1 내보내기 API가 현재 앱 세션·지점 권한을 다시 확인한다. access token은 호출의 메모리에서만 사용하고 서버·로그·URL·localStorage/sessionStorage에 저장하지 않는다. 취소·화면 이탈을 전달한다. 동의 대기는 2분, 기록 요청은 15초 제한이다. Google 요청에는 앱 쿠키·CSRF를 보내지 않는다. HTTPS `sheets.googleapis.com`의 지정 문서에만 기록한다.

새 탭 생성과 `userEnteredValue.stringValue` 셀 기록을 하나의 batchUpdate로 보내 전화번호·메모를 문자열로 보존한다. Google 성공 응답의 문서 ID·생성 탭 ID를 검증한 뒤 완료를 표시한다. 오류·불완전 응답·응답 유실이면 기록 결과 미확정으로 안내하고 대상 탭 확인 링크를 유지한다. 자동 재전송이나 새 탭 중복 생성을 하지 않는다. 새 내보내기를 시작하기 전에 링크에서 결과를 확인한다. 받은 시트 사본은 D1 권한 해제 뒤에도 Google에 남으므로 공유 권한·보관·삭제는 운영자가 별도로 관리한다.

공식 기준: [Google OAuth token model](https://developers.google.com/identity/oauth2/web/guides/use-token-model), [Sheets scope](https://developers.google.com/workspace/sheets/api/scopes), [원자 batchUpdate](https://developers.google.com/workspace/sheets/api/reference/rest/v4/spreadsheets/batchUpdate).

## 구조·검증

`GET /api/admin/dojos/:branchId/member-export`는 no-store JSON의 기본정보 스냅샷만 반환한다. 현재 primary 세션·지점·버전·Origin을 검사하고 같은 D1 primary batch에서 권한을 다시 검사하며 지점 조건·행 상한을 적용한다. 신규 스키마·회원 저장 API·기존 업무 규칙은 변경하지 않는다. XLSX 읽기/쓰기는 `read-excel-file`/`write-excel-file`을 동적 import하고 `fflate`로 압축 한도를 검사한다. 이 라이브러리는 실제 XLSX·문자열 타입·파일 검사를 제공하기 위해 추가했으며 Node용 코드를 Worker에 넣지 않는다.

단위·로컬 격리 D1·E2E에서 파일 오류/수식·전화번호·가족/ID, 현재 권한·잘못된 메서드·지점/조건, 부분 확정/같은 키, 파일 다운로드와 Google OAuth/요청/응답 실패 대역을 검사한다. 실제 Google 계정 동의·외부 문서 쓰기·Cloudflare 원격 배포·Free CPU/D1 실측은 별도 미확인이다. #17의 실제 태블릿 검증도 기존 보류 상태를 유지한다.

실제 계정 검증 준비는 [Google 시트 로컬 확인 절차](google-sheets-local-validation.md)를 따른다. 별도 worktree·포트·가상 DB, 읽기 전용 공개 설정 확인과 비식별 결과 양식을 제공하며 실제 Google 동의·외부 문서 기록 성공은 별도로 남긴다.
