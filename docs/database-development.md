# D1 개발·로컬 DB 접속 안내

[전환 작업 #20](https://github.com/ninezero90hy/bjj-member-manager/issues/20)의 저장 구조를 `migrations/0001_initial_schema.sql`에 구현했다. 회원별 현재 이용기간과 구매·결제·변경 이력을 분리한 16개 업무 테이블이다. 회원 화면은 로컬 개발·테스트 D1의 가상 회원·상품·현재 이용기간·구매/결제/환불/휴회/변경 이력을 읽는다. 달력 개월의 신규 계산, 관리자·기기 인증과 업무 쓰기 API는 후속 범위다.

## 로컬 적용

Node.js 24 이상과 프로젝트에 설치한 Wrangler를 사용한다.

```bash
npm run db:migrate:development
npm run db:seed:development

npm run db:migrate:test
npm run db:seed:test
```

마이그레이션은 `--local`·명시적인 환경·`.env.worker.example`을 사용한다. 개발 상태는 `.wrangler/state/development`, 테스트 상태는 `.wrangler/state/test`에 분리한다. `npm run dev`의 Cloudflare Vite 플러그인, `dev:worker`와 개발 마이그레이션은 같은 저장 경로를 사용한다. Wrangler CLI는 경로에 `v3`를 붙이므로 시드의 platform proxy는 해당 하위 경로를 명시한다. 실제 DB 파일은 Git에서 제외한다.

Wrangler가 `d1_migrations`에 적용 파일명을 기록한다. 같은 명령을 다시 실행하면 이미 적용한 파일을 건너뛴다. 적용한 SQL 파일은 수정하지 않고 변경이 필요하면 다음 번호의 마이그레이션을 추가한다. `migrations_dir`는 Wrangler 설정 파일을 기준으로 해석한다. [공식 마이그레이션 안내](https://developers.cloudflare.com/d1/reference/migrations/)

## 로컬 DB 동작과 연결 설정

로컬 D1은 내 컴퓨터에서 실행되는 **SQLite 데이터베이스**다. `npm run dev`가 Vite와 로컬 Workers 런타임을 함께 실행하고, Worker가 D1 binding인 `env.DB`로 접근한다. MariaDB·Oracle처럼 별도 DB 서버를 설치하거나 host·port·사용자·비밀번호를 설정할 필요가 없다. 브라우저는 조회 API를 호출하고 Worker가 SQL을 실행한다. [D1 로컬 개발](https://developers.cloudflare.com/d1/best-practices/local-development/)

| 확인할 내용                  | 프로젝트의 설정                                                     |
| ---------------------------- | ------------------------------------------------------------------- |
| 앱에서 사용하는 DB 연결 이름 | `wrangler.jsonc`의 `env.development.d1_databases`에 선언한 `DB`     |
| 개발 DB 이름                 | `bjj-member-manager-development`                                    |
| Vite 개발 환경·저장 경로     | `vite.config.ts`, 기본 환경은 `development`                         |
| 실제 로컬 저장 위치          | `.wrangler/state/development/v3/d1/miniflare-D1DatabaseObject/`     |
| 테스트 DB                    | 별도 `.wrangler/state/test/v3` 경로, 통합 검증·E2E는 별도 임시 경로 |

`DB`는 코드에서 사용할 연결 이름이며 DB 계정명이 아니다. 로컬 설정의 `database_id`는 개발 DB를 구분하는 예시 식별 값이다. 원격 DB 접속 주소나 비밀번호가 아니다.

처음에는 위 마이그레이션·개발 시드를 실행하고 이후에는 `npm run dev`만 실행한다. 서버를 재시작해도 같은 파일의 데이터가 남아 있다. `npm run dev`는 마이그레이션·시드를 자동 적용하지 않는다. `fixtures/database/development.sql`은 초기 자료를 넣는 SQL이며 DB 파일 자체가 아니다. fixture를 수정하거나 시드를 재실행해도 이미 저장한 자료는 자동 변경되지 않는다.

로컬 DB와 Cloudflare의 원격 D1은 별개다. 로컬 자료를 수정해도 원격 DB에 자동 동기화되지 않으며, 로컬 실행에는 Cloudflare 로그인이 필요하지 않다.

### 브라우저에서 접속: Local Explorer 권장

1. 프로젝트 폴더에서 `npm run dev`를 실행한다.
2. 브라우저에서 [Local Explorer](http://127.0.0.1:5173/cdn-cgi/local/explorer)를 연다. 포트가 달라졌다면 실행 터미널에 표시한 주소 뒤에 `/cdn-cgi/local/explorer`를 붙인다.
3. D1의 `DB`를 선택한다.
4. 테이블 목록에서 `members` 등의 행을 확인하거나 SQL Studio에서 다음 SQL을 실행한다.

```sql
SELECT COUNT(*) AS member_count FROM members;

SELECT id, dojo_id, name
FROM members
ORDER BY dojo_id, name;
```

개발 서버가 실행 중이어야 접속할 수 있다. `npm run build` 후 `npm run dev:worker`를 사용하는 경우 기본 주소는 `http://localhost:8787/cdn-cgi/local/explorer`다. 실행 방식에 관계없이 터미널에 표시한 서버 주소를 사용한다. 현재 프로젝트에 설치한 Cloudflare Vite 플러그인과 Wrangler는 Local Explorer를 지원한다. [공식 접속 안내](https://developers.cloudflare.com/workers/local-development/local-explorer/)

2026-10-05 취소 휴회 사례를 추가하기 전 개발 환경에서 Explorer 페이지와 D1 조회 API 접속을 확인했고, 위 회원 수 조회는 가상 회원 12명·쓰기 0행을 반환했다. Local Explorer는 SQL로 데이터 수정도 가능한 개발 도구다. 직접 수정은 가상 데이터 확인용으로만 사용하며 회원권 계산·권한 검증·업무 변경 이력을 자동 처리하지 않는다. 수정한 값은 앱의 다음 조회 요청에서 읽으며 화면의 다시 조회 또는 새로고침으로 확인한다.

### 터미널에서 SQL 조회

프로젝트 폴더의 다른 터미널에서 다음 명령으로 같은 개발 DB를 조회할 수 있다. 이 명령은 `--local`과 개발 서버와 같은 저장 경로를 지정하며 별도의 개발 서버 실행 없이도 저장된 DB를 읽는다.

```bash
npx wrangler --config wrangler.jsonc d1 execute DB \
  --env development --env-file .env.worker.example \
  --local --persist-to .wrangler/state/development \
  --command "SELECT COUNT(*) AS member_count FROM members"
```

`--persist-to`에는 `v3`를 빼고 상태 루트를 지정한다. Wrangler가 `v3`를 붙인다. `--config wrangler.jsonc`를 유지해 Vite 빌드가 만든 다른 설정으로 자동 전환되는 것을 방지한다. 이 예시의 `SELECT`는 자료를 변경하지 않는다.

### DataGrip·DBeaver에서 SQLite 파일 연결

DB 툴에서는 **SQLite** 연결을 선택하고 다음 디렉터리의 실제 DB 파일을 지정한다. 경로는 프로젝트 폴더 기준이며 파일 선택 창에서는 절대 경로를 사용한다.

```text
.wrangler/state/development/v3/d1/miniflare-D1DatabaseObject/<생성된 식별자>.sqlite
```

아래 명령으로 후보 파일을 확인할 수 있다. `metadata.sqlite`는 런타임 관리용이므로 회원 데이터 조회 대상으로 선택하지 않는다. 실제 DB 파일명은 자동 생성되므로 특정 이름을 고정해서 사용하지 않는다.

```bash
ls .wrangler/state/development/v3/d1/miniflare-D1DatabaseObject/*.sqlite
```

| 도구                                      | 접속 순서                                                                                         |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------- |
| DataGrip 또는 JetBrains IDE의 Database 창 | `+` → `Data Source` → `SQLite` → `File`에 위 DB 파일 지정 → 필요한 드라이버 다운로드 → 연결 확인  |
| DBeaver                                   | 새 데이터베이스 연결 → `SQLite` → `Path`에 위 DB 파일 지정 → 필요한 드라이버 다운로드 → 연결 확인 |

macOS 파일 선택 창에서 `.wrangler`가 보이지 않으면 `Command + Shift + .`로 숨김 파일을 표시하거나 `Command + Shift + G`로 디렉터리 경로를 입력한다. SQLite 파일 연결에는 DB host·port·로그인 정보가 필요하지 않다. [DataGrip SQLite 안내](https://www.jetbrains.com/help/datagrip/sqlite.html), [DBeaver SQLite 안내](https://dbeaver.com/docs/dbeaver/Database-driver-SQLite/)

2026-10-05 이 환경에서 일반 SQLite 읽기 전용 파일 연결은 `SQLITE_CANTOPEN` 오류가 발생했다. 원인은 확정하지 않았으며 DataGrip·DBeaver의 직접 연결 성공은 아직 검증하지 않았다. 파일 열기 오류가 발생하면 검증한 Local Explorer나 위 Wrangler 조회를 사용한다. 실행 중인 DB에 잠금·변경 감지를 생략하는 `immutable=1` 설정을 접속 해결책으로 적용하지 않는다. [SQLite 파일 연결 조건](https://sqlite.org/wal.html#read_only_databases), [immutable의 동작](https://sqlite.org/uri.html#uriimmutable)

## 시드의 범위와 보호

`fixtures/database/development.sql`은 **2026-10-05를 기준으로 작성한 가상 자료**다. 개발 시드에 필요한 예시 지점은 현재 설정의 수원·광주·성남이다. 설정 지점을 바꾸면 fixture도 검토해야 하며 운영 지점을 자동 등록하는 기능은 아니다. 과거 fixture는 취소 휴회 추가 후 총 13명·수원 11명, 조기 복귀 추가 후 총 14명·수원 12명이었다. 직접 기간 조정을 포함한 최신 fixture를 빈 DB에 처음 넣으면 총 15명·수원 13명이다. 앞서 12·13·14명을 넣은 기존 DB에 시드를 다시 실행해도 새 사례를 추가하거나 기존 자료를 변경하지 않는다.

- 시드 명령은 고정된 로컬 설정과 `remoteBindings: false`를 사용하며 `development`·`test`만 받는다. 원격·운영 옵션은 제공하지 않는다.
- 업무 테이블이 모두 비어 있어야 최초 시드를 허용한다. 기존 데이터가 있는데 시드 표식이 없으면 중단하며 삭제·덮어쓰기하지 않는다.
- 모든 fixture와 `audit_logs`의 `fixture-seed-v1` 표식을 같은 D1 batch로 확정한다. 실패한 batch는 롤백한다.
- 같은 시드를 재실행하면 변경 없이 종료한다. 수정한 메모·기간과 이후 추가한 데이터도 보존하며, fixture 파일을 바꿔도 기존 시드를 자동 갱신하지 않는다.
- 관리자 예시는 비활성 상태, 기기 예시는 해제 상태다. 실제 Google 계정·사용 가능한 세션·기기 자격 증명은 넣지 않는다.

새로운 fixture를 처음부터 검증할 때는 통합 검증이 생성하는 임시 DB를 사용한다. 기존 개발 DB를 자동 초기화하는 명령은 제공하지 않는다.

| 가상 사례                   | 저장 내용                                                                                    |
| --------------------------- | -------------------------------------------------------------------------------------------- |
| 정상·만료·시작 전·기간 없음 | 현재 기간 또는 NULL 참조, 날짜별 상태를 파생할 자료                                          |
| 전화 중복                   | 같은 지점 두 회원과 다른 지점 회원이 같은 전체 전화번호·뒤 4자리 사용                        |
| 현재 휴회                   | 10/04~10/06의 3일과 마지막 이용일 11/03, 원구매 계산 날짜 10/01~10/31 보존                   |
| 시작 전 취소 휴회           | 원신청 10/04~10/06·10/03 취소, 실제 휴회 날짜 NULL, 부여·회수 각 3일과 취소 이력 보존        |
| 휴회 중 조기 복귀           | 원신청 10/04~10/06·10/05 복귀, 실제 휴회 10/04 하루, 부여 3일·회수 2일과 복귀 이력 보존      |
| 직접 기간 조정              | 휴관 보상으로 10/01~11/05 연장 후 오류 정정으로 10/02~11/03 단축, 사유·변경 전후와 원문 보존 |
| 추가 구매 후 미래 휴회      | 단일 현재 기간 10/01~12/07, 구매 당시 11/01~11/30과 휴회 10/28~11/03의 7일 분리              |
| 환불                        | 날짜가 남은 `refunded` 기간, 실제 금액·사유를 표현하는 가상 환불 기록과 원결제 보존          |
| 이전 기간                   | 확정된 07/01~07/31과 당시 상품·금액·판매 조건을 별도 보존                                    |
| 월말·윤년                   | 2027-01-31~02-28, 2028-01-31~02-29의 확정 구매 날짜                                          |
| 당일 출석                   | 한국 날짜 2026-10-05의 최초 출석 한 건                                                       |

취소 휴회 사례는 수원의 `fixture-suwon-cancelled-pause` 회원(가상 휴회취소·전화번호 뒤 4자리 `1011`)이다. 1개월 구매·원결제 100,000원과 최초 이용기간 `2026-10-01~10-31`을 보존한다. 기간 변경 이력은 등록 → 휴회 3일 부여로 마지막 이용일 `11/03` → 취소 3일 회수로 `10/31`이며, 현재 이용기간은 `2026-10-01~10-31`이다. 취소 상태와 원신청 날짜는 관리자 이력에서 읽되 실제 휴회 날짜가 없으므로 기준일 `2026-10-05`에는 관리자와 키오스크 모두 이용 중으로 표시한다.

조기 복귀 사례는 수원의 `fixture-suwon-returned-pause` 회원(가상 조기복귀·전화번호 뒤 4자리 `1012`)이다. 1개월 구매·원결제 100,000원과 최초 이용기간 `2026-10-01~10-31`을 보존한다. `10/04~10/06`의 휴회 3일을 부여해 마지막 이용일을 `11/03`으로 늘린 뒤 `10/05`에 복귀하여 미사용 2일을 회수한 기록이다. 실제 휴회는 `10/04~10/04`의 1일만 남고, 현재 이용기간은 `2026-10-01~11-01`이다. 관리자 이력에는 원신청·실제 휴회·복귀 상태·부여/회수 일수와 등록 → 휴회 → 조기 복귀의 기간 변경 전후를 보존해 보여준다. 복귀일인 기준일 `2026-10-05`에는 관리자와 키오스크 모두 이용 중으로 표시한다.

직접 기간 조정 사례는 수원의 `fixture-suwon-adjusted-period` 회원(가상 기간조정·전화번호 뒤 4자리 `1013`)이다. `10/02`의 “가상 시설 휴관 보상” 기록은 `2026-10-01~10-31`을 `2026-10-01~11-05`로 5일 연장한다. `10/03`의 “가상 이용기간 입력 오류 정정” 기록은 시작일을 하루 늦추고 마지막 이용일을 이틀 앞당겨 `2026-10-02~11-03`으로 3일 단축한다. 관리자 이력에서 두 날짜의 변경 전후·사유·처리 시각을 읽으며 기준일 `2026-10-05`에는 관리자와 키오스크 모두 조정된 현재 기간을 이용 중으로 표시한다. 현재 구매·원결제의 `2026-10-01~10-31`·100,000원·달력 개월 판매 조건과 이전 기간·당시 구매·원결제의 `2026-07-01~07-31`·95,000원·기존 판매 조건은 그대로 보존한다. 이는 가상 조정 결과의 조회이며 실제 조정 API·관리자 권한 검증·자동 보상 산식·이력 수정 방지는 미구현이다.

상품은 `duration_months`가 1·3인 예시로 만들었다. 6개월 등 양수 정수도 스키마에서 허용하지만 기본 판매 상품에 자동 추가하지 않는다. 새 구매 snapshot의 계약 조건은 시작일 포함·달력 개월·주말/공휴일 자동 연장 제외·최소 일수 보장 없음이다. 이전 약정은 별도 조건과 확정 날짜로 보존한다. 이전 일수 단위 자료를 나누거나 확정 날짜를 재계산해 이식하지 않았다. 가상 날짜와 취소·복귀·조정 이력의 저장·조회 검증은 개월 계산 함수, 휴회 등록·취소·조기 복귀 API, 관리자 수동 기간 변경 또는 환불 업무 구현을 의미하지 않는다.

## 화면 조회의 범위

최초 마이그레이션·시드 후 `npm run dev`로 같은 개발 D1을 읽는다. 미리보기 Worker는 development/test 환경·활성 플래그·`audit_logs`의 가상 시드 표식을 검사한다. 제품 코드나 브라우저 번들에서 SQL fixture를 직접 읽지 않는다.

현재 이용기간은 `members.current_period_id`로 조회하고 실제 휴회 날짜와 서버의 한국 날짜로 상태를 파생한다. 미래 휴회는 등록됐다는 이유만으로 오늘의 이용을 막지 않으며 환불된 기간은 날짜가 남아 있어도 이용 중지다. 구매 당시 날짜·금액·판매 조건은 별도 이력으로 보존해 보여준다. 이력은 그룹별 20건 페이지로 제한한다.

키오스크에는 ID·가린 이름·현재 이용기간·한국 날짜만 반환한다. 전화번호 전체·메모·금액·관리자 이력은 전달하지 않는다. 응답은 `no-store`이며 다음 요청에서 D1을 다시 읽는다. 출석 테이블의 예시 자료가 있어도 출석 조회·저장은 아직 연결하지 않았다.

## DB 제약과 API의 책임

SQL은 STRICT 테이블·정수 금액·양수 정수 개월 수·유효한 날짜와 순서·지점 및 회원 소유 복합 참조를 검사한다. 회원의 `current_period_id` 하나를 현재 기간 기준으로 사용하며 `is_current`를 중복 저장하지 않는다. 전화번호와 뒤 4자리는 검색 인덱스만 두고 고유 제약을 두지 않는다. 출석은 `(dojo_id, member_id, attendance_date)`, 환불은 기간별, 멱등 키는 관리자 또는 기기 요청자 전체 범위에서 고유하다.

만료·예정·휴회는 저장한 날짜와 서버의 한국 날짜로 파생한다. 기간의 `status`는 `active`·`refunded`이며 `active` 값 자체로 현재 이용 가능하다고 판단하면 안 된다. UTC 사건 시각의 SQL 제약은 문자열 형태를 확인하며 정확한 시각 검증은 Workers에서 수행한다.

권한 확인, 날짜 계산, 출석 가능 여부, 휴회 중복·수정 조건, 환불 상태 재활성화 금지, 과거 이력 변경 금지, 버전 충돌·본문 해시 확인과 관련 기록의 원자적 저장은 후속 업무 API의 책임이다. 이번 SQL에는 이 업무를 대신 수행하는 트리거를 추가하지 않았다.

## 검증과 원격 적용

```bash
npm run test:database
npm run check
npm run test:e2e
```

`test:database`는 임시 로컬 DB에 실제 Wrangler 마이그레이션을 두 번 적용하고 workerd/D1에서 참조·유일·타입·날짜 제약, 실패 batch 롤백, 재시드 보존, 환경 분리를 검증한다. 임시 상태는 검증 후 제거하며 기존 개발 DB나 원격 DB에 테스트를 실행하지 않는다. `check`에 이 검증을 포함했다.

2026-10-05 기존의 별도 원격 개발 DB를 확인하고 적용 전 SQL을 내보낸 뒤 같은 초기 마이그레이션을 적용했다. 업무 테이블 16개, 마이그레이션 이력 한 개, 재실행 시 추가 적용 없음, 외래 키 위반 없음, 회원 0명을 확인했다. 원격에는 가상 회원 seed를 주입하지 않았다. 원격 설정에서는 설정 위치에 맞게 `migrations_dir: ../../migrations`를 사용한다. 실제 설정·내보내기·검증 보고서는 `.wrangler/remote`의 Git 제외 파일에 보관한다.

원격 적용은 로컬 npm 명령에 포함하지 않는다. 운영 DB는 연결하지 않았으며 공개 개발 health API도 업무 테이블을 조회하지 않는다. 이 검증은 실제 회원 API의 원격 CPU·무료 운영 부하 측정을 대신하지 않는다.
