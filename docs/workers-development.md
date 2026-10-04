# Workers·D1 개발 환경과 무료 한도 검증

[전환 작업 #20](https://github.com/ninezero90hy/bjj-member-manager/issues/20)의 첫 범위는 기존 Vite 화면을 유지하면서 Workers 런타임·로컬 및 원격 개발 D1 연결을 검증하는 것이다. 현재 Worker는 `GET /api/runtime/health`만 제공한다. 회원 조회·출석·회원권 변경·Google 로그인은 구현하지 않았으며, 화면의 가상 회원 조회는 계속 기존 GitHub JSON 미리보기를 사용한다.

## 현재 확인 범위

| 구분                       | 상태                                                      |
| -------------------------- | --------------------------------------------------------- |
| Workers 설정·타입·번들     | Wrangler 설정·런타임 타입·dry-run과 별도 개발 Worker 배포 |
| 로컬 D1                    | 개발·테스트 binding과 상수 쿼리의 연결 확인               |
| 원격 개발 D1               | 독립 DB의 health·빈 업무 스키마 16개 적용, 회원 0명       |
| 화면 경로·API 경로         | 정적 SPA fallback과 `/api`·`/api/*` Worker 처리 분리      |
| 업무 스키마·로컬 가상 seed | SQL 마이그레이션과 안전한 시드·제약 통합 검증 구현        |
| 가상 회원 조회 전환        | #20의 다음 범위, 미구현                                   |
| 관리자·기기 인증·업무 저장 | 해당 후속 이슈, 미구현                                    |
| Free 플랜·개발 health CPU  | 사용자 대시보드 Free 확인·원격 health 20건 CPU 로그 확인  |
| 운영 소비·인증·출석 부하   | 업무 API 구현 뒤 별도 측정 필요                           |

로컬 D1은 Cloudflare에 생성된 DB가 아니다. 로컬 연결 확인이나 dry-run 성공을 운영 데이터 저장·무료 운영 검증 완료로 표시하지 않는다.

## 실행

Node.js 24 이상을 사용한다. Wrangler는 프로젝트의 개발 의존성으로 설치하며 전역 설치는 필요하지 않다.

```bash
npm install
npm run build
npm run dev:worker
```

`npm run build`는 Worker 런타임 타입, TypeScript 검사, Vite 정적 빌드와 Worker dry-run을 실행한다. `npm run dev:worker`는 기본 `http://localhost:8787`에서 빌드된 SPA와 Worker를 함께 제공한다. 화면 셸은 확인할 수 있지만 이 Worker에는 기존 `/api/preview` 회원 조회가 연결되지 않아 회원 화면의 조회가 완료되지 않는다. 기존 가상 회원 화면을 확인하려면 README의 GitHub 토큰 설정 후 별도로 `npm run dev`를 실행한다.

```bash
curl http://localhost:8787/api/runtime/health
```

연결 확인은 업무 테이블을 만들거나 조회하지 않고 `SELECT 1 AS connected`를 실행한다. 성공 응답에는 환경, 연결 여부, D1 `rows_read`·`rows_written`·쿼리 시간에 대응하는 `rowsRead`·`rowsWritten`·`sqlDurationMs`만 포함한다. 쿼리 시간은 Worker CPU 시간이 아니다. 업무 데이터·토큰·SQL 원문·DB ID는 반환하지 않는다.

`GET` 이외의 메서드는 405, 미구현 API 경로는 JSON 404, 허용되지 않은 환경·DB 설정 누락·D1 연결 실패는 503을 반환한다. 모든 Worker 응답은 `Cache-Control: no-store`를 사용한다. 실패를 빈 목록이나 가상 회원 성공 응답으로 바꾸지 않는다.

## 설정과 환경 분리

`wrangler.jsonc`는 `workers/index.ts`를 진입점으로 사용한다. Vite·React SPA와 현재 `vite.config.ts` 진입점은 유지한다.

| 환경                     | D1 binding                                     | 로컬 상태                                |
| ------------------------ | ---------------------------------------------- | ---------------------------------------- |
| `development`            | `DB`, 개발용 이름·테스트 UUID, `remote: false` | `.wrangler/state/development`            |
| `test`                   | `DB`, 별도 이름·테스트 UUID, `remote: false`   | 통합 검증에서 별도 임시 경로 사용        |
| `production`·기본 미설정 | 없음                                           | health가 503을 반환하며 D1 접근하지 않음 |

테스트 UUID는 로컬 시뮬레이션을 식별하는 값이다. 원격 DB가 생성되거나 연결된 의미가 없으며 원격 배포에 사용하지 않는다. 실제 원격 환경 검증을 할 때는 별도의 가상 DB와 해당 DB ID를 준비하고 Free 플랜을 확인한다.

개발 명령은 `--local`을 명시해 원격 binding 접근을 끄고, `.env.worker.example`을 지정해 기존 GitHub 미리보기의 `.env`를 자동으로 읽지 않는다. 이 예시에는 비밀이 없다. 향후 Cloudflare 관리 자격 증명·앱 비밀은 Git에서 제외된 로컬 설정 또는 CI·Workers secrets로 관리하며 `VITE_`에 넣지 않는다. 로컬 DB 상태·생성 타입·Worker 빌드 산출물은 Git에서 제외한다. [Wrangler 로컬 실행](https://developers.cloudflare.com/workers/wrangler/commands/workers/), [D1 로컬 개발](https://developers.cloudflare.com/d1/best-practices/local-development/)

이 로컬 설정의 `workers_dev`와 `preview_urls`는 꺼져 있고 빌드 명령은 `--dry-run`이다. 별도의 원격 개발 설정으로 health 전용 Worker와 개발 D1을 배포했으며 아래 원격 검증 기록과 구분한다. 운영 환경에는 DB binding이 없고 업무 API를 배포한 상태가 아니다.

정적 assets는 `dist`에서 제공하고 `not_found_handling: single-page-application`으로 화면 경로를 SPA에 연결한다. `run_worker_first: ['/api', '/api/*']`로 API 요청은 항상 Worker에 전달한다. 브라우저 내비게이션 헤더가 있어도 API 오류를 `index.html`로 대체하지 않는다. Worker를 실행하지 않고 제공하는 정적 assets 요청은 무료·무제한이며 Worker를 실행한 API 요청은 Workers 한도에 포함된다. [SPA 라우팅](https://developers.cloudflare.com/workers/static-assets/routing/single-page-application/), [정적 assets 요금](https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/)

## 프로젝트 검증

```bash
npm run worker:types
npm run build
npm run test:worker
npm run check
npm run test:e2e
```

`worker:types`는 Wrangler 설정의 Workers 런타임 타입을 생성한다. `build`는 SPA를 먼저 빌드하고 Worker dry-run을 실행한다. 개별 `build:worker`·`test:worker` 실행에도 앞서 만든 `dist`가 필요하다. `test:worker`는 실제 로컬 Wrangler·workerd·D1을 실행해 연결 확인, 환경별 저장 분리, API·SPA 경계와 설정 누락 거절을 검증한다. 이 검증은 업무 스키마나 회원 데이터 이전 테스트가 아니다. 별도 `test:database`가 실제 Wrangler 마이그레이션·가상 seed·DB 제약·재시드 보존을 확인하며 [D1 개발 안내](database-development.md)를 따른다.

`check`에는 포맷·Oxlint·AST 스타일·타입·단위 테스트·Vite와 Worker 빌드·로컬 Worker 및 D1 스키마 통합 검증이 포함된다. 기존 화면과 GitHub 조회 흐름은 `test:e2e`로 확인한다. 테스트 DB의 읽기·쓰기 확인은 가상 자료를 사용하며 운영 D1에 실행하지 않는다.

## 로컬 검증 기록 — 2026-10-04

- Wrangler 4.147.0, Node.js 24.14.1에서 Vite·Worker dry-run 빌드와 타입·린트 검사를 통과했다.
- 단위 테스트 95개와 기존 화면 E2E 9개가 통과했다.
- 임시 로컬 DB의 검증용 테이블에서 1행 삽입·조회를 실행했고 binding 메타데이터의 읽기 1행·쓰기 1행을 확인했다. 개발 DB의 같은 이름 테이블이 테스트 DB에 존재하지 않는 것도 확인했다. 이 테이블은 업무 마이그레이션이 아니며 검증 후 임시 상태를 제거한다.
- 실제 workerd에서 health 200, 미구현 API JSON 404, 메서드 405, SPA 화면 경로, 운영 환경 health 503을 확인했다.
- health 20회 로컬 왕복 시간의 한 측정값은 중앙값 5.4ms·95백분위 6.4ms였다. 기기와 실행마다 변하는 참고값이며 원격 CPU 10ms 제한과 비교하지 않는다.
- 로컬 환경 구성 당시 `wrangler whoami`는 미로그인 상태였다. 이후 사용자 로그인 완료를 확인했다. 로그인은 무료 플랜 확인이나 원격 DB 연결·CPU 검증을 의미하지 않는다.

## 원격 개발 환경과 검증 — 2026-10-05

`wrangler.remote.example.jsonc`는 원격 개발 Worker의 템플릿이다. 계정 ID와 DB UUID는 예시값이며 실제 원격 설정은 `.wrangler/remote/wrangler.jsonc`에 Git에서 제외한 파일로 보관한다. 실제 설정의 Worker 진입점은 설정 파일 위치를 기준으로 `../../workers/index.ts`를 사용하며 별도 개발 DB ID를 연결한다. 기존 `wrangler.jsonc`의 로컬 UUID와 운영 환경은 유지한다.

원격 템플릿은 회원 화면 assets·업무 API·운영 DB·비밀을 포함하지 않는다. 별도 개발 D1의 상수 health 쿼리만 연결하고 `workers_dev`를 사용한다. 호출 CPU 기록을 위해 Workers Logs를 활성화하며 미리보기 URL은 비활성화한다. 로그에 실제 회원 정보나 자격 증명을 넣지 않는다. D1의 `remote: false`는 로컬 개발의 binding 접근 설정이며 배포된 Worker의 원격 D1 접근을 차단하는 옵션이 아니다. 실제 배포에서 별도 개발 DB ID와 binding의 일치를 확인했다.

```bash
npm run build:worker:remote
```

이 명령은 템플릿의 번들을 dry-run으로 검사하며 실제 배포하지 않는다. 이번 원격 배포는 실제 개발 설정과 명시한 환경 파일로 별도 실행했다.

Free 플랜의 확인 근거는 2026-10-05 사용자가 Cloudflare 대시보드의 **Compute → Workers plans → Free · $0 · Current plan**을 확인한 것이다. 로그인된 OAuth 토큰의 `GET /accounts/:accountId/subscriptions` 조회는 권한 오류 403을 반환했다. 이 오류와 `workers/account-settings`의 `default_usage_model: standard`는 Free 판정에 사용하지 않는다. [계정 구독 API와 권한](https://developers.cloudflare.com/api/resources/accounts/subresources/subscriptions/methods/get/)

APAC의 별도 개발 D1과 `bjj-member-manager-development-remote` Worker를 생성했다. 공개 개발 URL에서는 [연결 확인 API](https://bjj-member-manager-development-remote.gkoreamanr.workers.dev/api/runtime/health)만 제공한다. 회원 화면은 이 URL에 배포하거나 연결하지 않았다.

```bash
REMOTE_WORKER_URL=https://bjj-member-manager-development-remote.gkoreamanr.workers.dev npm run test:worker:remote
```

검증은 health `GET` 20회·미구현 API `GET` 1회·health `POST` 1회, 총 HTTP 요청 22회를 실행한다. 모든 요청에 같은 `X-Bjj-Validation-Run`을 보내고 health 응답의 CF-Ray를 보관한다. 왕복 시간·쿼리 메타데이터·상태는 `.wrangler/remote/health-verification.json`에 기록하며 이 시간은 CPU가 아니다. 원격 테스트는 `npm run check`에 넣지 않아 CI가 계정 로그인이나 원격 리소스를 요구하지 않는다.

2026-10-05 한국 시간 00:25:39~00:25:41의 성공 검증 결과는 다음과 같다.

| 항목                            | 확인 결과                                                |
| ------------------------------- | -------------------------------------------------------- |
| health 20회                     | 모두 200, 개발 환경·D1 연결·`no-store` 확인              |
| API 오류 2회                    | 미구현 경로 JSON 404, health POST 405·`Allow: GET`       |
| health HTTP 왕복 시간           | 중앙값 105.02ms·95백분위 118.31ms, CPU가 아님            |
| health의 상수 D1 쿼리           | 요청마다 읽기 0행·쓰기 0행, 실제 회원 테이블 조회가 아님 |
| 정확히 대응한 health CPU 로그   | 20건 모두 `ok`, 제한 초과 0건                            |
| Cloudflare가 표시한 정수 ms CPU | 최소 0·중앙값 0·95백분위 1·최대 2ms                      |

CPU 로그는 응답 CF-Ray·`GET /api/runtime/health`·같은 배포 버전으로 20건 전부 대응했다. 정수 ms의 0은 표시 정밀도이며 실제 CPU 사용이 정확히 0이라는 뜻이 아니다. 최초 조회에서는 로그 17건만 보였고 수집 이후에는 검증 밖 요청을 포함한 23건이 보여, 전체 로그 수를 health 검증 수로 대신하지 않았다.

GraphQL의 별도 Worker 시간 구간 집계는 22요청·오류 0건, CPU 최소 0.289·중앙값 0.879·95백분위 1.045·99백분위 및 최대 2.618ms·합계 19.409ms였다. 마이크로초를 ms로 변환한 값이고 adaptive sample interval은 1.8333이다. 이 집계는 정확히 대응한 health 20건의 모집단과 구분하며 실제 회원 조회·인증·출석의 CPU 합격 판정으로 사용하지 않는다.

배포 직후 첫 요청은 HTTP 500을 반환했고 7초 뒤 요청은 200이었다. 첫 500에 대응하는 Worker 호출 로그를 찾지 못했으며 원인은 미확정이다. 이 실패는 `.wrangler/remote/health-verification-first-deployment.json`에 보존하고 이후 성공한 실행과 구분한다.

원격 D1 관리 API에서는 가상 검증용 테이블 1행만 사용했다. INSERT는 읽기 1행·쓰기 1행, SELECT는 읽기 1행·쓰기 0행이었고 테이블 생성·삭제·삭제 확인까지 전체 쿼리 메타데이터는 읽기 7행·쓰기 3행이었다. 당시 임시 테이블을 제거했으며 이 진단 직후 업무 테이블 수는 0, DB 크기는 12,288바이트(12KiB)였다. 이후 초기 업무 마이그레이션으로 빈 업무 테이블 16개를 만들었으며 그 적용은 [D1 개발 안내](database-development.md)에 별도로 기록했다. 이는 업무 스키마·회원 seed·쓰기 API 구현이 아니다.

CPU를 다시 확인할 때는 [Workers Observability 조회 API](https://developers.cloudflare.com/api/resources/workers/subresources/observability/subresources/telemetry/methods/query/)에서 같은 Worker·배포 버전·측정 시간 구간을 선택하고 `GET`과 health 경로로 범위를 제한한다. 각 health 응답의 CF-Ray와 대응한 로그의 `$workers.cpuTimeMs`·outcome을 확인한다. 실행 헤더만으로 집계하면 오류 응답 2건까지 섞일 수 있다. GraphQL의 Worker 집계는 별도 모집단과 sampling 정보를 함께 기록한다. [Query Builder의 CPU 필드](https://developers.cloudflare.com/workers/observability/query-builder/)

실제 설정·계정과 DB ID·개별 로그·측정 원문은 Git에서 제외한다. 원격 검증 결과는 `health-verification.json`, `cpu-measurement.json`, `d1-probe-verification.json`, `provisioning-verification.json`으로 `.wrangler/remote/`에 보관한다. 이번 결과는 Free 개발 환경과 상수 health·가상 SQL의 확인이며 계정 전체 일일 사용량·인증·실제 출석 부하 검증은 후속 작업이다.

## Free 한도 — 2026-10-04 공식 문서 확인

| 대상             | 한도                         | 기준                                    |
| ---------------- | ---------------------------- | --------------------------------------- |
| Workers 요청     | 100,000회/일                 | 계정 전체 Worker 실행 요청 합산         |
| Workers HTTP CPU | 10ms/호출                    | 네트워크·DB 응답 대기는 제외            |
| Workers 메모리   | 128MB                        | isolate 기준                            |
| D1 읽기          | 5,000,000행/일               | 반환 건수가 아닌 실제 읽은 행           |
| D1 쓰기          | 100,000행/일                 | INSERT·UPDATE·DELETE와 인덱스 반영 포함 |
| D1 저장          | 계정 합계 5GB, DB 하나 500MB | 테이블·인덱스 포함                      |
| D1 DB 수         | 계정당 10개                  | 개발·테스트·운영과 다른 앱 합산         |
| D1 쿼리 수       | Worker 호출당 50개           | Free 기준                               |

일일 한도는 UTC 00:00, 한국 시간 09:00에 초기화된다. 출석의 한국 날짜 자정과 초기화 시각이 다르다. DB·로그·동일 계정의 다른 앱 사용량도 운영 예산에 포함한다. [Workers 한도](https://developers.cloudflare.com/workers/platform/limits/), [D1 요금과 행 계산](https://developers.cloudflare.com/d1/platform/pricing/), [D1 저장·쿼리 한도](https://developers.cloudflare.com/d1/platform/limits/)

D1 Free는 2026-09-01부터 일일 읽기·쓰기 한도를 초과하면 쿼리를 거절하며 초기화까지 오류를 반환한다. 저장된 자료가 사라지는 것은 아니다. 유료 승격이나 추가 청구를 해결책으로 전제하지 않고 실패 안내와 이후 재확인·복구 절차를 마련한다. [D1 한도 적용 변경 기록](https://developers.cloudflare.com/changelog/post/2026-09-01-d1-free-tier-limit-enforcement/)

지점 4개·회원 각 100명·하루 정상 출석 1회라는 가정은 최대 400개 출석 기록의 설계 예산이다. 지점당 50명/5분이라는 예상은 동시 구간의 부하 조건이며 하루 전체 조회·중복 터치·재시도 횟수를 결정하지 않는다. 요청량과 SQL 행 소비 예산은 `architecture.md`를 기준으로 실제 구현 결과와 비교한다. 아직 무료 운영이 실측으로 보장된 것은 아니다.

## CPU·부하 측정과 남은 검증

로컬 workerd에서 응답 시간·D1 메타데이터와 DevTools CPU 프로파일을 확인할 수 있다. 로컬 기기의 시간과 원격 Worker CPU는 같지 않으며 D1 `meta.duration`도 Worker CPU가 아니다. Cloudflare에 배포된 Worker의 `performance.now()`·`Date.now()`는 I/O 이후에만 진행하므로 이 값만으로 CPU 10ms 합격을 판정하지 않는다. [로컬 CPU 프로파일](https://developers.cloudflare.com/workers/observability/dev-tools/cpu-usage/), [로컬·원격 타이머 차이](https://developers.cloudflare.com/workers/runtime-apis/performance/)

원격 환경에서는 Workers invocation logs·CPU metrics와 `exceededCpu` 오류를 확인한다. CPU 한도 설정의 증가는 Paid 기능이므로 Free 한도를 설정값으로 늘리는 방식은 사용하지 않는다. [CPU 한도와 관찰 방법](https://developers.cloudflare.com/workers/platform/limits/), [Workers CPU metrics](https://developers.cloudflare.com/workers/observability/metrics-and-analytics/)

| 검증           | 로컬에서 가능한 범위                               | 원격 환경에서 남은 확인                            |
| -------------- | -------------------------------------------------- | -------------------------------------------------- |
| 런타임·D1      | 연결·타입·번들·환경 분리·오류 응답                 | Free 개발 DB·health 배포 확인, 업무 전환 후 재검증 |
| 회원 조회·출석 | 후속 업무 스키마·API 구현 뒤 기능·중복·재시도 검증 | 실제 행 소비·지연·저장 확정                        |
| CPU            | 프로파일로 병목 찾기                               | health CPU 확인, 실제 업무 호출과 한도 재검증      |
| 동시 사용      | 가상 자료로 지점 4개·각 50명/5분 요청              | 한국에서의 실제 지연·오류와 계정 사용량            |
| 인증           | 인증 이슈에서 구현·검증                            | Google 로그인·세션·기기·지점 검사 전체 CPU         |

Google 로그인 사전 성능 진단을 할 때는 공개키 import와 RS256 검증을 포함하는 cold 경로, 이미 import한 키를 재사용하는 warm 경로를 나눠 측정한다. 키 갱신 경로도 별도로 확인한다. 합성 서명이나 재사용된 키의 결과는 실제 Google 인증 완료를 의미하지 않는다. Workers Web Crypto는 RSA 서명 검증과 키 import를 지원하지만 실제 JWT 검증 라이브러리·클레임 검사·세션 발급·D1 권한 조회까지 포함한 CPU를 인증 구현에서 다시 확인해야 한다. 이 단계에는 인증 라이브러리나 진단용 로그인 API를 추가하지 않는다. [Workers Web Crypto](https://developers.cloudflare.com/workers/runtime-apis/web-crypto/)

실제 Google ID 토큰은 서명·`aud`·`iss`·`exp`를 검증하고 공개키의 `Cache-Control`을 따라 키를 갱신한다. 업무 요청마다 Google JWT를 다시 검증하는 방식 대신 확정한 앱 세션·현재 권한 계약을 구현하며 구체적인 절차는 관리자 인증 이슈에서 정한다. [Google ID 토큰 검증](https://developers.google.com/identity/gsi/web/guides/verify-google-id-token)

원격 개발 health의 CPU와 가상 SQL 소비는 위 기록으로 확인했다. 업무 API가 준비되기 전까지 D1 운영 소비·실제 출석·로그인 성능은 미실측으로 남긴다. 한도에 맞지 않는 경로는 업무 단위·쿼리·반환 자료를 줄이고 같은 무료 구성 안에서 다시 검증한다.
