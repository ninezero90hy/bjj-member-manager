# Cloudflare Workers·D1 운영 구조와 전환 명세

## 결정과 현재 상태

운영 API는 **Cloudflare Workers Free**, 영구 데이터 원본은 **Cloudflare D1 Free**로 확정한다. Vite + React + TypeScript SPA와 React Router를 유지한다. 월 서비스 비용 0원과 직접 운영하는 상시 서버가 없는 구성을 목표로 한다.

**현재 회원 조회는 Node.js·Octokit 기반 가상 데이터 미리보기다.** Workers·로컬 D1 개발 환경과 별도 원격 개발 D1·health 전용 Worker를 마련했다. 사용자 대시보드의 Free 플랜 확인 뒤 상수 health의 원격 CPU와 가상 SQL 소비를 검증했다. D1 업무 마이그레이션·로컬 가상 seed를 마련했으며 원격 개발 DB에는 빈 업무 테이블을 적용했다. 회원 조회 전환·운영 인증·업무 쓰기는 미구현이다. 실행·측정 결과와 남은 검증 범위는 [Workers 개발 안내](workers-development.md)를 따른다.

GitHub JSON 원본·서버 시작 스냅샷·00:10 배치·파일 쓰기·브라우저 변경 큐는 운영 구조에서 제외한다. GitHub는 소스·SQL 마이그레이션·가상 fixture·이슈를 관리한다. 현재 가상 데이터 저장소는 전환 완료 전 미리보기 실행에만 사용하고 운영 개인정보 저장소로 확대하지 않는다.

```mermaid
flowchart LR
    A[관리자 PC·휴대폰] --> C[Vite React SPA]
    B[별도 키오스크 태블릿] --> C
    C --> D[같은 출처의 Workers API]
    D --> E[Google·관리자·기기 권한 검증]
    D --> F[D1 영구 데이터]
    D --> G[한국 날짜·회원권·출석 규칙]
```

## 데이터 저장·조회·성공 기준

- D1은 회원·상품·단일 이용기간·구매·결제·환불·휴회·기간 변경·출석·감사 기록과 관리자·기기·세션·멱등 결과의 원본이다. 브라우저 상태와 Workers 메모리는 영구 저장을 대신하지 않는다.
- 첫 운영 DB는 하나로 두고 업무 데이터에 지점 ID를 넣는다. 개발·테스트·운영 DB를 분리하고 환경별 binding을 명시한다. 회원은 고유 ID로 식별하고 전화번호·뒤 4자리 중복을 허용한다.
- Workers가 현재 활성 관리자·허용 지점 또는 등록 기기·연결 지점을 검증한 뒤 D1을 읽고 쓴다. 브라우저에 DB 접근 자격 증명과 Cloudflare 배포 토큰을 전달하지 않는다.
- 업무에 필요한 모든 기록을 원자적으로 확정한 뒤 성공 응답을 반환한다. 등록·연장의 이용기간·구매·결제·변경 이력·감사·멱등 결과, 출석·감사·멱등 결과가 일부만 저장되지 않도록 한다.
- 성공 응답 후 관리자 화면은 반환된 확정 값으로 갱신한다. 해당 지점 태블릿의 다음 회원 조회·출석 판정은 D1 최신 상태를 사용한다. 기기 간 로컬 저장소 공유와 야간 배치는 필요하지 않다.
- 첫 버전은 D1 기본 binding의 primary 조회를 사용한다. 읽기 복제본·Sessions API를 도입하지 않아 별도 태블릿의 오래된 bookmark로 조회하지 않는다. 향후 복제본을 도입하면 권한·회원권·출석 판정의 최신 읽기 계약을 다시 검증한다. [D1 읽기 일관성](https://developers.cloudflare.com/d1/best-practices/read-replication/)
- 업무 응답은 `Cache-Control: no-store`로 제공한다. 이미 열린 키오스크 결과에 자동 푸시하거나 상시 폴링하는 기능은 첫 버전에서 제외한다. 저장 완료 이후 시작된 다음 조회의 최신성을 기준으로 한다.
- 브라우저에는 화면 입력과 허용된 최소 응답을 유지한다. 전체 운영 회원 데이터를 정적 번들·localStorage·서비스 워커 캐시에 저장하지 않는다. 오프라인 쓰기 큐는 첫 버전에서 제외한다.
- D1 오류·무료 한도·통신 실패 시 저장 여부를 확인하기 전 완료로 표시하지 않는다. 불명확한 쓰기 결과는 같은 멱등 키로 재조회·재시도하며 검증을 우회하거나 샘플 데이터로 대체하지 않는다.

## 계층과 지점 경계

| 계층                | 책임                                                        |
| ------------------- | ----------------------------------------------------------- |
| React 화면·훅       | 입력, 조회 상태, 지점 전환, 확정 응답 반영, 키오스크 초기화 |
| 브라우저 repository | API 요청·응답 검증, 오류 변환, 요청 취소                    |
| Workers API·서비스  | Google·세션·기기·지점 권한, 입력 검증, 업무 명령과 조회     |
| 순수 도메인         | `src/domain/membership.ts`의 한국 날짜·포함 기간·연장 계산  |
| D1 repository·SQL   | 영구 저장, 지점 조건, 유일·참조 제약, 버전·멱등·원자성      |

`src/config/branches.ts`의 안정적인 ID·영문 slug와 `/admin/:branchSlug`, `/kiosk/:branchSlug`를 유지한다. URL·화면 필터는 접근 권한을 대신하지 않는다. 운영 지점 메타데이터는 D1 `dojos`에 등록하고 앱 설정과 ID·slug가 일치하도록 배포 과정에서 검증한다. 지점 추가 시 앱 설정·D1 등록·재빌드를 수행하며 GitHub manifest와 지점 JSON 추가는 전환 후 필요하지 않다.

관리자 API는 `:dojoId`를 현재 관리자의 허용 지점과 비교한다. 키오스크 API는 기기 자격 증명에서 지점을 얻고 화면 URL 지점과 일치해야 한다. 본문에 임의의 기기·지점을 넣어 권한을 늘리지 못한다. 모든 관련 회원·상품·이용기간·구매·결제·환불·휴회·기간 변경·출석·감사 기록은 같은 지점 범위를 검사한다.

## D1 데이터 모델·마이그레이션

D1의 SQLite 모델을 사용한다. 아래 16개 업무 테이블을 `migrations/0001_initial_schema.sql`의 STRICT 테이블·복합 참조·유일 제약으로 구현했다. 로컬 개발·테스트 전용 가상 seed를 마련했고 별도 원격 개발 DB에는 같은 스키마만 적용하여 회원은 0명이다. 적용·재실행·환경 분리와 DB 제약 검증은 [D1 개발 안내](database-development.md)를 따른다. 현재 화면과 Worker health는 이 업무 테이블을 조회하지 않는다. [D1 마이그레이션](https://developers.cloudflare.com/d1/reference/migrations/)

| 테이블                      | 핵심 데이터                                                                                     | 제약·규칙                                          |
| --------------------------- | ----------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| `dojos`                     | `id`, `slug`, `name`, `timezone`                                                                | ID·slug 고유, `Asia/Seoul`                         |
| `admins`                    | `id`, `google_sub`, `role`, `disabled_at`                                                       | 검증된 Google `sub` 고유, 사전 승인 계정           |
| `admin_dojo_permissions`    | `admin_id`, `dojo_id`                                                                           | 관리자에게 하나 또는 여러 지점 배정                |
| `admin_sessions`            | `id`, `admin_id`, `credential_hash`, `expires_at`, `revoked_at`                                 | 세션 원문 저장 금지, 현재 권한은 요청마다 조회     |
| `members`                   | `id`, `dojo_id`, 이름·연락처·등록일·메모·탈퇴 상태, `current_period_id`, `version`              | 전화번호 중복 허용, 버전으로 동시 변경 검사        |
| `membership_products`       | `id`, `dojo_id`, 상품명·`durationMonths`·기본 금액·판매 여부                                    | 양수 정수 개월 수, 기본 1·3개월, 정수 원           |
| `membership_periods`        | 회원 참조, 시작일·마지막 이용일·현재/과거 구분·이용 중지 상태·버전                              | 관리 대상 기간 하나, 환불 후 날짜로 중지 해제 불가 |
| `membership_purchases`      | 회원·이용기간·상품 참조, 상품명·개월 수·금액·판매 조건·당시 산정 날짜                           | 구매 시점의 조건 보존, 별도 이용 일정 아님         |
| `payments`                  | 구매 참조, 실제 금액·수단·시각·메모·처리 관리자                                                 | 수기 기록, 외부 결제 승인 없음                     |
| `membership_refunds`        | 회원·이용기간 참조, 실제 환불금액·환불일·필수 사유·처리 관리자·기록 시각                        | 기간별 환불 한 건, 원결제 보존·부분 환불 없음      |
| `membership_pauses`         | 회원·이용기간 참조, 신청/실제 적용 날짜·부여/회수 일수·선택 사유·상태·처리 관리자               | 원래 신청 보존, 취소·복귀 후 실제 날짜로 차단      |
| `membership_period_changes` | 회원·기간·관련 구매/휴회/환불 참조, 업무 종류·변경 전후 날짜/상태·개월 수/일수·사유·처리자·시각 | 등록·연장·휴회·보상·정정·환불 이력 보존            |
| `attendances`               | `id`, `dojo_id`, `member_id`, 한국 업무 날짜·시각·출처·처리자                                   | `UNIQUE (dojo_id, member_id, attendance_date)`     |
| `kiosk_devices`             | `id`, `dojo_id`, 이름·자격 증명 해시·사용·해제 시각                                             | 관리자 권한과 분리, 해제 이후 요청 거절            |
| `audit_logs`                | 지점·처리자·업무·대상·변경 전후·사유·시각                                                       | 민감 정보 최소화, 업무 쓰기와 함께 저장            |
| `idempotency_requests`      | 지점·요청자·키·본문 해시·결과·시각                                                              | 요청자 범위 키 고유, 같은 키·다른 본문 거절        |

기간은 SQLite `TEXT`의 `YYYY-MM-DD`, 사건 시각은 UTC ISO 8601 `TEXT`, 금액은 정수 원으로 저장한다. Workers가 형식·유효 날짜·한국 업무 날짜를 검증한다. PostgreSQL 전용 `date`, `timestamptz`, `SELECT FOR UPDATE`에 의존하지 않는다.

운영 상품은 달력 기준 개월 수(`durationMonths`, 양의 정수)를 사용하고 1·3·6개월 등 개월 단위 상품을 지원한다. 기본 계산은 고정 30일·90일·180일로 환산하거나 최소 일수·부족 일수를 보충하지 않는다. 별도 혜택으로 약정한 보장은 계약 조건과 별도 혜택 명세를 따른다. 날짜 계산은 `src/domain/membership.ts`에서 관리하고 시작일·종료일을 포함한다.

시작일에서 전체 개월 수만큼 지난 연·월을 한 번에 구한다. 그 월에 시작일과 같은 일자가 있으면 그 전날, 없으면 그 달의 마지막 날을 종료일로 한다. 월말 예외에 하루를 추가로 빼지 않으며 윤년 2월은 29일까지다. 상세 계약과 9개 검증 예시는 `docs/requirements.md`의 확정 이용기간 명세를 따른다. 한국 날짜 기준 종료일 다음 날부터 만료되며 종료일까지 시설 운영시간 내 이용한다.

회원별 현재 연속 이용기간 하나를 출석 판정·관리자 조회의 원본으로 관리한다. 구매마다 실제 현재·예정 이용 일정을 추가하지 않는다. 회원은 현재 기간을 참조하고 종료된 이전 기간과 구매·결제·기간 변경 이력은 별도로 보존한다. 같은 회원의 관리 대상 기간이 둘 이상 생성되지 않도록 전환 SQL의 참조·유일 조건과 원자적 쓰기로 검증한다.

신규 등록·만료 후 재등록은 새 기간을 만들고 한국 날짜 오늘을 기본 시작일로 한다. 아직 끝나지 않고 이용 중지되지 않은 기간의 추가 구매는 기존 마지막 이용일 다음 날부터 달력 개월로 계산하여 현재 기간의 시작일을 유지하고 마지막 이용일을 갱신한다. 종료된 이전 기간의 날짜를 새 규칙이나 새 구매로 바꾸지 않는다. 환불된 기간은 날짜가 남아 있어도 유효한 연장 대상으로 취급하지 않는다.

구매마다 상품·개월 수·가격·판매 조건·당시 계산 시작일·산정 종료일을 `membership_purchases`에 남기고 실제 수기 결제를 연결한다. 이 날짜는 판매 시점 계산 기록이며 휴회 때문에 이동하는 예정 계약 일정이 아니다. 기간 변경은 `membership_period_changes`에 업무 종류·변경 전후 날짜·개월 수/일수·사유·처리자·시각을 추가한다. 현재 상태를 빠르게 읽고 별도 이력을 페이지네이션하여 조회하며, 매 요청에 전체 이력 재생을 전제하지 않는다.

휴회는 회원과 기간을 한 번 입력하여 현재 이용기간의 마지막 이용일에 시작일·종료일을 포함한 전체 일수를 한 번 더한다. 미래 휴회도 사전에 기록할 수 있고 실제 휴회 날짜에만 키오스크·관리자 수동 출석을 차단한다. 사유는 선택이며 횟수·개별/누적 기간에 운영상 제한을 두지 않는다. 같은 요청 재시도와 겹치는 휴회 일수의 중복 보상을 검사한다. 등록 시 서버 오늘과 휴회 시작일이 모두 현재 이용기간 안이어야 한다. 기간 없음·시작 전·만료·기간 밖 휴회 시작일은 거절하고 관리자가 먼저 기간을 등록·연장·조정한 뒤 신청한다. 휴회 종료일이 기존 마지막 이용일을 넘는 것은 기존 전체 일수 연장 규칙을 따르며 별도 최대 기간을 두지 않는다. 현재 휴회 상태를 회원권 만료로 간주하지 않고 기간 유효성과 겹침을 따로 검사한다.

휴회 시작 전 취소는 원래 부여한 전체 일수를 현재 마지막 이용일에서 차감한다. 진행 중 조기 복귀는 서버 한국 날짜 오늘을 복귀일로 삼아 어제까지 실제 휴회일수만 유지하고 오늘부터 기존 휴회 종료일까지의 미사용 일수만 회수한다. 복귀일은 휴회 날짜에서 제외하고 다른 출석 조건은 그대로 검사한다. 미래 날짜 변경은 허용되는 시작 전 취소 후 새 등록으로 처리하며 종료일 다음 날 이후의 휴회 취소·수정은 막는다. 해당 휴회 등록 뒤 같은 이용기간에 완료된 추가 구매가 있어도 취소·수정을 막고 등록 전 구매만으로는 막지 않는다. 구매 시작일이나 변경 전 종료일이 아닌 업무 발생 순서로 검사한다. 원래 휴회 신청 날짜·부여한 일수와 취소/복귀 적용 날짜·회수 일수는 이력으로 보존한다.

허용 지점의 관리자는 필수 사유를 남기고 현재 관리 대상 이용기간의 시작일·마지막 이용일을 직접 원하는 날짜로 변경할 수 있다. 연장·단축을 허용하며 유효한 날짜·`시작일 ≤ 마지막 이용일`·권한을 검사한다. 상품 개월 수·구매·결제·기존 휴회 기록을 다시 쓰거나 후속 날짜를 재계산하지 않는다. 수정이 금지된 휴회의 보상·오류 조정도 이 별도 업무로 처리하고 현재 휴회 날짜의 출석 차단은 유지한다. 변경 전후 날짜·증감·사유·관리자·시각을 남기며 종료된 이전 이용기간은 보존한다.

과거 기간 보상은 현재 이용기간의 마지막 이용일에 보상 일수를 더하고 일수·사유를 필수로 기록하는 별도 업무다. 종료된 이전 이용기간이나 구매·결제 조건은 변경하지 않는다. 기간·구매·결제·휴회/보상·변경 이력·감사·멱등 결과 중 해당 업무에 필요한 기록을 함께 확정한다. 관리자 확인 뒤 최신 상태가 바뀌면 충돌로 재조회·재확인을 요구한다. 휴회 취소·조기 복귀·직접 기간 변경도 같은 원자성·버전·멱등 계약을 따른다. 시설 휴관 등 추가 보상도 사유를 남기는 직접 날짜 변경으로 처리하며 자동 보상 산식은 포함하지 않는다.

환불은 단일 업무로 실제 지급 금액·환불일·필수 사유를 `membership_refunds`에 기록하고 현재 기간을 `refunded` 이용 중지 상태로 저장한다. 부분 취소·부분 환불·분할 환불·금액 자동 산정·결제사 환불 실행은 하지 않는다. 회원 삭제·탈퇴와 구분하며 원래 구매·결제·날짜와 과거 출석·휴회는 그대로 보존한다. 환불 기록·기간 중지·상태 변경 이력·감사·멱등 결과를 원자적으로 확정하고 기간별 환불 유일 조건으로 반복 기록을 막는다. 날짜가 유효해 보여도 출석과 휴회 등록을 차단하며 직접 기간 변경·보상으로 이용 중지를 해제하지 않는다. 별도 환불 취소·중지 해제 기능은 첫 버전에 추가하지 않는다.

화면은 현재 시작일·마지막 이용일과 “YYYY-MM-DD까지 이용 가능”을 안내하며 상품명은 최근 구매 상품 정보로 구분한다. 조회·출석은 현재 기간과 실제 휴회 날짜를 함께 판단하고 구매 이력의 계산 날짜로 현재 이용 가능 여부를 대신하지 않는다. 단일 기간·이력 테이블은 마련했으나 관련 업무 저장·달력 개월 계산 API는 미구현이고 현재 `durationDays` 가상 미리보기는 유지한다. 현재 기간의 상태는 `active`·`refunded`만 저장하고 만료·예정·휴회는 날짜로 파생한다. 권한·업무 상태·과거 이력 불변성은 후속 쓰기 API에서 검증한다.

[민법 근거와 적용 조건](reference-membership-period-law.md)을 함께 따른다. 시작일 포함과 토요일·공휴일 자동 연장 제외는 회원 계약의 명시 조건이며 같은 조건이 없는 기존 계약에 일괄 적용하지 않는다. 계약의 판매 당시 기간 산정·주말 처리·별도 약정 혜택과 확정 종료일을 보존하고 조회·출석은 보존된 판매 조건을 바탕으로 확정한 현재 이용기간의 마지막 이용일을 기준으로 판단한다. 시설 휴관 보상은 별도 운영 규칙이다. 이 문서 반영은 개별 약관의 유효성을 확인한 법률 검토나 공휴일 기능 구현이 아니다.

지점과 ID의 복합 유일·참조 제약으로 교차 지점 연결을 차단한다. 이름·전화번호 검색과 `(dojo_id, phone_last4)`, 회원의 현재 이용기간, 구매·기간 변경 이력, 날짜별·회원별 출석, 세션·멱등 조회에 맞는 인덱스를 설계한다. 전체 이력을 매번 스캔하지 않고 페이지네이션한다. 읽기·쓰기 행 소비는 인덱스와 실제 SQL로 측정한다.

로컬·원격 개발·운영 환경에 같은 마이그레이션을 반복 가능한 절차로 적용한다. 가상 seed는 개발·테스트만 허용하고 운영 DB에 자동 주입하지 않는다. 운영 데이터의 내보내기·복구 파일과 자격 증명은 Git에서 제외한다.

## 관리자 Google 로그인·기기 인증

관리자 로그인은 Google로 하고 사전 승인된 활성 계정만 허용한다. 최초 총관리자는 신뢰할 수 있는 사전 계정 검증·운영자 등록으로 Google `sub`를 확보해 Workers 초기 설정과 연결한다. 공개 첫 로그인이나 이메일 일치만으로 총관리자를 만들지 않는다. 계정 연결·초대·승인 화면의 절차는 관리자 인증 이슈에서 구체화하며 승인 전에는 업무 세션을 부여하지 않는다.

Workers는 Google 자격 증명의 서명·발급자·대상 `aud`·만료를 검증하고 `sub`로 D1 관리자를 식별한다. 클라이언트가 보낸 이메일·역할·지점만으로 권한을 부여하지 않는다. 총관리자는 관리자 승인·비활성화·역할·복수 지점 배정을 관리하고 지점 관리자는 자신의 권한을 늘릴 수 없다. [Google ID 토큰 검증](https://developers.google.com/identity/gsi/web/guides/verify-google-id-token)

세션은 D1에 해시·만료·해제 상태를 저장하고 브라우저에는 `HttpOnly`, `Secure`, 적절한 `SameSite` 쿠키로 전달한다. 로그인·상태 변경 요청의 출처와 CSRF를 검증한다. 매 요청마다 현재 관리자·역할·허용 지점을 primary에서 확인해 권한 변경·해제 완료 이후 요청에 적용한다.

키오스크는 Google 관리자 세션과 별개의 등록 기기 자격 증명을 사용한다. 기기 지점·활성 상태를 매 요청 확인하며 자격 증명 원문은 서버 로그·D1에 저장하지 않는다. 세션·기기의 실제 토큰 전달·회전·만료 구현은 인증·기기 이슈에서 확정한다.

| 요청                               | 목적                       | 권한               |
| ---------------------------------- | -------------------------- | ------------------ |
| `POST /api/admin/auth/google`      | Google 검증·앱 세션 발급   | 승인된 활성 관리자 |
| `GET /api/admin/me`                | 현재 관리자·허용 지점      | 활성 관리자        |
| `POST /api/admin/auth/logout`      | 현재 세션 폐기             | 로그인한 관리자    |
| `GET /api/admin/admins`            | 관리자·역할·지점·상태 조회 | 총관리자           |
| `POST /api/admin/admins`           | 등록·승인                  | 총관리자           |
| `PATCH /api/admin/admins/:adminId` | 역할·지점·활성 상태 변경   | 총관리자           |

현재 `/api/preview`는 인증 없는 가상 데이터 API다. 위 경로와 아래 운영 경로는 설계 계약이며 구현된 API가 아니다. `/me`와 업무 응답에는 Google 토큰·세션 원문·Cloudflare 자격 증명을 반환하지 않는다.

## 운영 API 데이터 계약

아래는 Workers 구현의 계약이다. 현재 starter의 구현 타입이나 제공 API가 아니며 각 업무 이슈에서 입력 검증·페이지네이션·버전·멱등 필드를 구체화한다.

```ts
type LocalDate = string // YYYY-MM-DD, 서버에서 형식과 유효 날짜 검사
type IsoInstant = string // ISO 8601 timestamp
type MemberId = string

interface MembershipPeriodSummary {
  id: string
  latestPurchaseProductName: string | null
  startsOn: LocalDate
  endsOn: LocalDate
  remainingDays: number
  status: 'scheduled' | 'active' | 'paused' | 'expired' | 'cancelled' | 'refunded'
}

interface AdminMember {
  id: MemberId
  name: string
  phone: string
  joinedOn: LocalDate
  note: string
  status: 'active' | 'expired' | 'paused' | 'withdrawn' | 'refunded'
  currentPeriod: MembershipPeriodSummary | null
}

// 태블릿에는 관리자용 회원 객체를 반환하지 않는다.
interface KioskCandidate {
  selectionToken: string // 기기·조회·짧은 유효 시간에 묶인 선택 토큰
  displayName: string // 일부 가린 이름
  hint?: string // 구분용 승인된 최소 정보
}

interface KioskCheckInResult {
  attendanceId: string
  outcome: 'created' | 'already_checked_in'
  displayName: string
  checkedInAt: IsoInstant
  period: Pick<MembershipPeriodSummary, 'latestPurchaseProductName' | 'endsOn' | 'remainingDays'>
}

interface ApiError {
  code: string
  message: string
  requestId: string
  fields?: Record<string, string>
}
```

공통 오류 코드는 `UNAUTHENTICATED`, `FORBIDDEN`, `DEVICE_REVOKED`, `MEMBER_NOT_FOUND`, `MEMBERSHIP_NOT_STARTED`, `MEMBERSHIP_EXPIRED`, `MEMBERSHIP_PAUSED`, `MEMBERSHIP_REFUNDED`, `MEMBER_WITHDRAWN`, `INVALID_INPUT`, `CONFLICT`, `RATE_LIMITED`를 기본으로 한다. 새 출석 요청은 현재 상태가 이용 가능할 때만 당일 기존 기록과 `already_checked_in`을 반환한다.

## 운영 REST 경로

| 요청                                                               | 목적                                 | 권한        |
| ------------------------------------------------------------------ | ------------------------------------ | ----------- |
| `GET /api/admin/dojos/:dojoId/dashboard?date=2026-10-04`           | 관리자 지표                          | 관리자      |
| `GET /api/admin/dojos/:dojoId/members?q=김&status=active`          | 회원 검색                            | 관리자      |
| `POST /api/admin/dojos/:dojoId/members`                            | 회원 등록                            | 관리자      |
| `GET /api/admin/dojos/:dojoId/members/:id`                         | 회원 상세·현재 이용기간              | 관리자      |
| `PATCH /api/admin/dojos/:dojoId/members/:id`                       | 회원 수정·탈퇴                       | 관리자      |
| `GET /api/admin/dojos/:dojoId/members/:id/history`                 | 이용기간·구매·결제·이력              | 관리자      |
| `POST /api/admin/dojos/:dojoId/members/:id/memberships`            | 새 이용기간·구매 등록                | 관리자      |
| `POST /api/admin/dojos/:dojoId/members/:id/extensions`             | 달력 개월 추가 구매·연장             | 관리자      |
| `POST /api/admin/dojos/:dojoId/members/:id/pauses`                 | 휴회·마지막 이용일 조정              | 관리자      |
| `POST /api/admin/dojos/:dojoId/members/:id/pauses/:pauseId/cancel` | 시작 전 휴회 취소·일수 회수          | 관리자      |
| `POST /api/admin/dojos/:dojoId/members/:id/pauses/:pauseId/return` | 오늘부터 조기 복귀·미사용 일수 회수  | 관리자      |
| `PATCH /api/admin/dojos/:dojoId/members/:id/membership-period`     | 사유를 남기는 직접 기간 변경         | 관리자      |
| `POST /api/admin/dojos/:dojoId/members/:id/refunds`                | 단일 환불 기록·현재 회원권 이용 중지 | 관리자      |
| `GET /api/admin/dojos/:dojoId/attendances?date=2026-10-04`         | 날짜별 출석                          | 관리자      |
| `GET /api/admin/dojos/:dojoId/members/:id/attendances`             | 회원별 출석                          | 관리자      |
| `POST /api/admin/dojos/:dojoId/attendances`                        | 사유를 남기는 수동 출석              | 관리자      |
| `PATCH /api/admin/dojos/:dojoId/attendances/:id`                   | 사유를 남기는 정정                   | 관리자      |
| `GET /api/admin/dojos/:dojoId/products`                            | 회원권 상품 목록                     | 관리자      |
| `POST /api/admin/dojos/:dojoId/products`                           | 상품 추가                            | 관리자      |
| `PATCH /api/admin/dojos/:dojoId/products/:id`                      | 상품 수정·판매 중지                  | 관리자      |
| `POST /api/admin/dojos/:dojoId/kiosk-devices`                      | 기기 등록                            | 관리자      |
| `DELETE /api/admin/dojos/:dojoId/kiosk-devices/:id`                | 기기 권한 해제                       | 관리자      |
| `POST /api/kiosk/member-lookups`                                   | 뒤 4자리 후보 조회                   | 등록된 기기 |
| `POST /api/kiosk/check-ins`                                        | 본인 선택·출석 저장                  | 등록된 기기 |

태블릿 조회의 요청 본문은 `{ "phoneLast4": "1234" }`, 출석 본문은 `{ "selectionToken": "..." }`처럼 최소화한다. 출석에는 `Idempotency-Key` 헤더를 보낸다. 기기 자격 증명에서 도장과 기기를 결정하며 본문에서 임의의 `dojoId`나 `deviceId`를 받지 않는다.

등록·추가 구매 요청에는 상품 ID, 필요한 시작일 조정, 결제 기록, 변경 사유를 보낸다. Workers가 최신 현재 이용기간과 달력 개월 규칙으로 계산하고 확정된 이용기간·구매·결제·변경 이력을 응답한다. 휴회 요청은 회원과 시작일·종료일·선택 사유를 받고 서버 오늘·휴회 시작일이 현재 이용기간 안인지 검증한 뒤 현재 마지막 이용일과 변경 이력을 함께 확정한다.

휴회 취소·복귀 요청은 기존 휴회 ID로 처리한다. Workers가 최신 휴회 상태·서버 한국 날짜·휴회 등록 이후의 추가 구매를 검사하고 현재 마지막 이용일에서 회수할 일수를 산정한다. 조기 복귀일은 서버의 오늘이며 지난 날짜를 입력받아 휴회 일수를 다시 배분하지 않는다. 직접 기간 변경 요청은 새 시작일·마지막 이용일·필수 사유·예상 버전을 전달하고 서버가 권한·유효 날짜·날짜 순서를 검증한다. 각 응답은 확정한 현재 기간과 변경 이력을 반환하며 해당 기록·감사·멱등 결과를 함께 저장한다.

환불 요청은 현재 이용기간·실제 지급한 원화 정수 금액·환불일·필수 사유·예상 버전을 전달한다. Workers가 지점 권한·기간·중복 환불·입력을 검증하고 환불 기록과 확정한 이용 중지 상태를 응답한다. 실제 환불 지급은 프로그램 밖에서 처리하며 화면의 기록 성공을 결제사의 환불 승인으로 표시하지 않는다.

관리자 API의 `:dojoId`는 요청 지점이며 서버가 허용 지점 권한을 확인한다. URL에서 다른 지점을 선택해도 권한 검증을 통과하지 못하면 접근을 거절한다.

## 원자성·동시 변경·재시도

D1 prepared statement와 원자적인 `DB.batch()`를 사용해 관련 변경을 함께 확정한다. SQL이 실패하면 batch 전체가 롤백된다. 일반 Node DB 연결의 대화형 트랜잭션이나 JavaScript 메모리 잠금을 전제로 하지 않는다. [D1 batch 계약](https://developers.cloudflare.com/d1/worker-api/d1-database/#batch)

회원권 등록·연장·휴회·보상 연장·정정·환불은 서버가 최신 상태를 읽고 도메인 규칙으로 계산한 뒤 회원 버전 등 예상 상태와 조건부로 저장한다. 다른 요청이 상태를 바꿨으면 `409 CONFLICT`를 반환하고 재조회 후 다시 확인하도록 한다. 버전 조건의 UPDATE가 0행인 것은 SQL 오류가 아니므로 구매·결제·환불·휴회·기간 변경·감사·멱등 쓰기를 무조건 실행하지 않는다. batch 내부의 조건·제약으로 관련 변경 전체가 적용되거나 적용되지 않도록 보장하고 실제 동시 요청 테스트로 검증한다.

쓰기 요청에는 요청자 범위의 `Idempotency-Key`를 사용한다. 현재 요청자의 권한과 본문 해시를 확인한 뒤 기존 결과를 먼저 찾는다. 같은 키·같은 본문은 최초 확정 결과를 재사용하고 같은 키·다른 본문은 거절한다. 기존 성공 결과의 확인은 선택 토큰 만료 등 새 업무 검증 때문에 막지 않으며 신규 실행일 때만 현재 업무 조건을 검증한다. 회원권 기간 변경 등 중복되면 문제가 생기는 업무도 출석과 같은 재시도 계약을 따른다.

출석은 기기·선택 토큰·회원권·휴회·탈퇴·환불 중지 상태·한국 날짜를 검증하고 지점·회원·날짜 유일 제약으로 저장한다. 만료·휴회·환불 중지는 관리자 수동 출석도 차단하며 예외 승인하지 않는다. 같은 날 두 번 이상 체크해도 정상 출석 기록은 최초 한 건과 최초 시각을 유지한다. 새 요청은 현재 이용 가능 상태를 먼저 검사한 뒤 당일 기존 기록을 반환한다. 저장 직전 상태가 바뀌는 경우에도 오래된 조회로 승인하지 않도록 상태·버전 검증과 출석 INSERT를 원자적 SQL 조건으로 연결하고 충돌 시 재검증한다. 이미 성공한 동일 멱등 키 확인은 현재 권한·본문 확인 뒤 최초 결과를 반환하는 앞선 재시도 계약을 유지하며 과거 저장 확인을 현재 이용 가능 상태의 재승인으로 취급하지 않는다.

신규 `created`에만 출석 생성 감사 기록을 한 건 남기고 출석·감사·멱등 결과를 원자적으로 확정한다. `already_checked_in`과 같은 키 재시도는 출석·업무 감사 기록을 추가하지 않는다. 새 키의 멱등 결과에 기존 출석을 연결하는 것은 허용한다. 응답이 끊기면 같은 키로 재시도해 결과를 확인하며 첫 버전에서 오프라인 출석을 성공으로 처리하지 않는다.

오류는 `401 UNAUTHENTICATED`, `403 FORBIDDEN` 또는 `DEVICE_REVOKED`, `409 CONFLICT`, `429 RATE_LIMITED`, `503 SERVICE_UNAVAILABLE`과 업무 오류로 구분한다. 무료 한도·D1 장애는 검증을 우회하는 성공 응답으로 바꾸지 않는다. 일시 오류만 횟수·지연을 제한해 재시도하고 개인정보·SQL·자격 증명 원문을 응답·로그에 노출하지 않는다.

## 무료 한도와 운영 투입 검증

2026-10-04 확인한 요청·D1 일일 한도와 저장 합계는 계정 전체 기준이다. Workers API 요청 100,000회/일, HTTP·예약 실행 CPU 10ms/실행, D1 읽기 5,000,000행/일·쓰기 100,000행/일·계정 총 5GB·DB 하나 500MB다. D1 Free는 계정당 DB 10개·Worker 호출당 쿼리 50개이며 개발·테스트와 다른 앱도 합산한다. 네트워크·DB 응답 대기는 Worker CPU에 포함되지 않는다. Free 초과는 추가 과금 대신 요청·쿼리 실패가 될 수 있고 일 한도는 UTC 00:00, 한국 시간 오전 9시에 초기화된다. [Workers 한도](https://developers.cloudflare.com/workers/platform/limits/), [D1 요금](https://developers.cloudflare.com/d1/platform/pricing/), [D1 저장 한도](https://developers.cloudflare.com/d1/platform/limits/)

D1은 2026-09-01부터 Free 일일 읽기·쓰기 한도를 넘으면 초기화까지 쿼리를 거절한다. 로컬 D1 연결·메타데이터·통합 검증은 원격 계정 한도의 실측이 아니다. 2026-10-05에는 Free 개발 환경의 health 20건을 CF-Ray·GET 경로·배포 버전으로 대응한 CPU 로그와 별도 가상 SQL 소비를 확인했다. health CPU의 최대 정수 표시값은 2ms이며 0ms를 실제 CPU 0으로 해석하지 않는다. Worker 전체 22요청 GraphQL 집계와 정확한 health 20건 로그는 구분한다. 첫 배포 요청의 원인 미확정 500·측정값·Google 검증과 후속 운영 부하 절차는 [Workers 개발 안내](workers-development.md)에 기록한다. [D1 한도 적용](https://developers.cloudflare.com/changelog/post/2026-09-01-d1-free-tier-limit-enforcement/)

지점 4개·회원 각 100명·하루 정상 출석 1회이면 출석 기록은 최대 400건/일이다. 조회·재시도를 포함한 출석당 API 10회, 관리자 1,000회, 동기화가 아닌 운영 요청 여유 100회를 잡으면 5,100회/일(5.1%)이다. 출석당 감사·멱등·인덱스 쓰기 20행과 기타 2,000행을 잡으면 10,000행/일(10%)이다. 이 값은 실측이나 보장 상한이 아닌 설계 예산이다.

운영 투입 전 다음을 측정한다.

- Google 로그인·세션·기기·지점 권한과 조회·쓰기 경로의 CPU 10ms 충족 여부.
- 지점당 50건/5분 출석, 지점 4개 동시 사용, 중복 터치·응답 유실·재시도에서의 확정 결과와 SQL 행 소비.
- `meta.rows_read`, `meta.rows_written`, 저장 크기, 실패·요청량과 계정의 다른 앱 사용량을 포함한 한도 여유.
- 0원 구성을 유지하며 한도·통신 장애를 처리하고 자동 유료 전환 없이 복구하는 절차.

로그인 CPU를 포함해 Free 제한에 맞지 않는 경로가 있으면 업무 단위를 줄이거나 같은 무료 범위의 구성 변경을 검토한다. 제품 선택은 확정했지만 무료 운영 성능 검증은 미완료이며 유료 업그레이드를 해결책으로 전제하지 않는다.

## 배포·설정·백업

Vite 정적 빌드와 `/api/*` Workers API를 같은 출처로 제공한다. SPA fallback은 화면 경로에 적용하고 API 오류를 `index.html`로 대체하지 않는다. 정적 자산과 업무 API의 라우팅을 구분한다. [Workers SPA 배포](https://developers.cloudflare.com/workers/static-assets/routing/single-page-application/)

현재 `wrangler.jsonc`는 `dist` assets·SPA fallback과 `run_worker_first: ['/api', '/api/*']`를 설정한다. 개발·테스트의 `DB`는 이름·로컬 UUID가 서로 다르고 `remote: false`이며, 개발 명령의 `--local`로 원격 접근을 끈다. 기본 미설정·`production` 환경에는 DB binding이 없고 인증 없는 health 요청을 거절한다. `workers_dev`·`preview_urls`를 끄고 빌드는 dry-run만 제공한다. 원격 리소스·운영 인증 없이 실제 운영 조회가 열리지 않으며 현재 Vite 회원 조회는 이 Worker에 연결하지 않았다.

별도 원격 개발 Worker는 `wrangler.remote.example.jsonc`에서 준비한 Git 제외 실제 설정으로 배포한다. 별도 개발 D1과 `APP_ENV: development`를 연결하고 화면 assets·업무 API·운영 DB·비밀을 포함하지 않는다. 로컬 설정의 `remote: false`는 배포된 Worker의 원격 DB 접근을 막지 않으므로 실제 개발 DB ID와 binding의 일치를 검증한다. 사용자 대시보드에서 Free · $0 · Current plan을 확인한 뒤 배포했으며 계정·DB ID와 개별 측정 원문은 `.wrangler/remote/`에만 보관한다.

D1은 `DB` binding으로 연결한다. 환경별 DB ID·마이그레이션 위치와 공개 Google 앱 설정은 배포 설정으로 관리하고 세션·기기 서명용 비밀은 Workers secrets로 관리한다. 관리용 Cloudflare API 토큰은 로컬 또는 CI의 비밀 설정에만 둔다. `VITE_`는 공개 설정만 사용한다. GitHub 데이터 읽기 토큰은 전환 완료 후 실행 요건에서 제거한다.

운영 복구는 D1 Free의 최근 7일 Time Travel과 별도 SQL 내보내기·복원 절차를 기준으로 한다. 스키마 변경 전 내보내기와 격리 DB 복원 테스트를 수행하고 백업 파일은 운영자가 관리하는 별도 보관 위치에 둔다. 보관 주기·담당·복구 목표는 백업 이슈에서 정한다. 실제 운영 DB나 백업 파일을 GitHub에 커밋하지 않는다. [D1 복구](https://developers.cloudflare.com/d1/reference/time-travel/), [SQL 내보내기](https://developers.cloudflare.com/d1/best-practices/import-export-data/)

## 기존 조회 구현에서 전환

현재 `server/githubSnapshot.ts`는 Octokit으로 ref를 한 커밋에 고정해 manifest·지점 JSON을 읽고, `server/database.ts`는 가상 스키마 검증과 일회성 메모리 캐시를 제공한다. Vite와 독립 Node API가 `/api/preview`를 연결하며 `DATABASE_GITHUB_TOKEN` 등 설정이 필요하다. 현재 브라우저 repository와 E2E는 이 API를 사용한다.

전환 작업의 첫 범위로 Workers·로컬 D1 연결 확인·환경 분리·dry-run과 별도 원격 개발 health 배포·CPU·가상 SQL 검증을 마련했다. 이어 D1 업무 마이그레이션·로컬 가상 seed를 작성하고 별도 원격 개발 DB에는 빈 스키마를 적용했다. 다음 범위에서 Workers 회원 조회 API·repository 연결을 구현한다. 개발·테스트 가상 DB만 사용하고 인증·기기·업무 쓰기는 해당 후속 이슈에서 구현한다. 인증 없는 preview가 운영 DB binding을 사용할 수 없도록 환경을 분리한다.

D1 기반 조회와 관련 테스트가 통과한 뒤 Octokit·GitHub 로더·manifest 의존·메모리 스냅샷·독립 Node API와 관련 `DATABASE_*` 실행 설정을 제거하고 README·환경 예시·테스트를 새 실행 방식으로 바꾼다. 날짜 도메인·지점 ID·URL·키오스크 최소 응답을 보존한다. 실제 운영 데이터 이전은 가상 seed와 별개의 절차이며 실제 데이터가 없는 현재 단계에서는 기존 가상 데이터만 로컬 테스트 자료로 재사용한다.

현재 로컬·원격 개발 연결 확인 API는 업무 API·D1 회원 조회 전환을 대신하지 않는다. 운영 투입은 전환·인증·업무 쓰기·복구·계정 사용량과 실제 업무의 원격 무료 한도 검증 완료 기준을 모두 충족한 뒤 진행한다.
