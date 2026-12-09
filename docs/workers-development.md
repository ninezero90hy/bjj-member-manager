# Workers·D1 개발 환경과 무료 한도 검증

[전환 작업 #20](https://github.com/ninezero90hy/bjj-member-manager/issues/20)에서 Workers·D1 개발 환경, 업무 스키마·가상 seed, 화면의 D1 읽기 전용 조회를 연결했다. Vite + React + TypeScript SPA를 유지한다.

## 현재 확인 범위

| 구분                        | 상태                                                                        |
| --------------------------- | --------------------------------------------------------------------------- |
| Workers 설정·타입·번들      | Wrangler·Cloudflare Vite 플러그인·실제 workerd·dry-run                      |
| 로컬 D1                     | 환경별 binding·업무 스키마·가상 seed·실제 조회                              |
| 관리자 화면                 | 지점별 회원·개월 단위 상품·현재 이용기간·구매/결제/환불/휴회/변경 이력 조회 |
| 키오스크 화면               | 지점별 뒤 4자리 조회·전체 시드 이름·현재 이용기간·Worker 기준 한국 날짜     |
| 화면 경로·API 경로          | SPA fallback과 `/api`·`/api/*` Worker 처리 분리                             |
| 원격 개발 D1·Worker         | 가상 4지점·각 100명, API 전용 health·회원·상품·키오스크·이력 조회 배포      |
| 관리자 인증·지점 권한       | 개발 환경 구현, 설정·검증은 [관리자 인증 안내](admin-auth.md)               |
| 기기 인증·회원 업무 저장    | 권한 검증과 저장 구현, 운영 검증은 별도                                     |
| 달력 개월 구매·연장 계산    | 인증 업무 API 구현, 로컬 검증                                               |
| Free 개발 health CPU        | 사용자 Free 확인·이전 원격 health 20건 CPU 로그 확인                        |
| 회원 API 원격 CPU·운영 부하 | 가상 조회 baseline·peak 측정, 실제 인증은 별도 기록, 출석·계정 전체는 후속  |

로컬 D1은 Cloudflare에 생성된 DB가 아니다. 로컬 연결·조회·dry-run 성공은 운영 저장이나 무료 운영 검증 완료를 의미하지 않는다.

## 실행

Node.js 24 이상과 프로젝트의 Wrangler를 사용한다. 최초 실행에서 로컬 DB를 준비한다.

```bash
npm ci
npm run db:migrate:development
npm run db:seed:development
npm run dev
```

개발 DB가 준비되어 있으면 `npm run dev`만 실행한다. 기본 `http://127.0.0.1:5173`에서 Vite HMR과 실제 Workers 런타임이 함께 실행된다. Cloudflare 로그인 없이 로컬 D1을 사용한다.

가상 데이터 기준일은 2026-10-05로 고정되어 있으며 실행 날짜에 따라 상태가 달라진다. 수원 키오스크의 `1001`은 전화번호 공유 회원 두 명, `1003`은 만료, `1004`는 2026-10-05 기준 10/04~10/06 휴회, `1005`는 같은 기준일에 시작 전, `1006`은 회원권 없음, `1007`은 환불 이용 중지 예시다. 광주 `1001`은 광주 회원만 조회한다. 가상 키오스크는 결과 5초·무입력 30초 뒤 초기화하며 출석을 저장하지 않는다.

개발 서버 실행 후 `/cdn-cgi/local/explorer`에서 D1의 `DB`를 선택해 테이블·SQL을 확인할 수 있다. 기본 주소는 `http://127.0.0.1:5173/cdn-cgi/local/explorer`이며 실제 실행 포트를 사용한다. 로컬 SQLite 동작, 설정 파일, 터미널 조회와 DB 툴 파일 연결은 [로컬 DB 접속 안내](database-development.md#로컬-db-동작과-연결-설정)를 따른다.

빌드한 SPA를 Wrangler로 확인할 수도 있다.

```bash
npm run build
npm run dev:worker
```

기본 `http://localhost:8787`에서 같은 조회 API와 SPA를 제공한다. `build`는 타입 검사, Vite의 client/Worker 빌드와 Worker dry-run을 실행하며 실제 업로드하지 않는다. `npm run preview`도 빌드한 Worker의 로컬 실행이며 빌드 시 선택한 환경을 사용한다.

```bash
curl http://localhost:8787/api/runtime/health
curl http://localhost:8787/api/preview/branches/rouge-suwon
```

health는 `SELECT 1 AS connected`만 실행하고 환경·연결 여부·D1의 읽기/쓰기 행·쿼리 시간을 반환한다. 회원 조회는 D1을 요청마다 읽는다. 개발·테스트 환경, `PREVIEW_ENABLED: true`, 가상 시드 표식을 모두 확인한 경우에만 미리보기 조회를 허용한다. 시드를 적용하지 않거나 설정이 빠지면 503을 반환한다.

모든 API 응답은 `Cache-Control: no-store`다. DB 실패를 빈 목록·성공·가상 fallback으로 바꾸지 않는다. 미구현 경로는 JSON 404, 잘못된 입력은 400, 메서드는 405, 제한을 넘긴 키오스크 본문은 413으로 반환한다. 기본 개발 구성은 인증 없는 가상 미리보기다. Google 관리자 인증의 활성 설정은 [관리자 인증 안내](admin-auth.md)를 따르며 실제 회원 개인정보는 개발·테스트 DB에 입력하지 않는다.

## 설정과 환경 분리

`wrangler.jsonc`는 `workers/index.ts`를 Worker 진입점으로 사용한다. `vite.config.ts`의 공식 Cloudflare Vite 플러그인이 같은 설정을 읽어 workerd와 D1 binding을 실행한다. `CLOUDFLARE_ENV` 기본값은 `development`이며 허용한 환경만 받는다.

| 환경                     | D1 binding·미리보기                     | 로컬 상태                                               |
| ------------------------ | --------------------------------------- | ------------------------------------------------------- |
| `development`            | 로컬 `DB`, 예시 UUID, `PREVIEW_ENABLED` | `.wrangler/state/development/v3`                        |
| `test`                   | 별도 로컬 `DB`, 날짜 `2026-10-05` 고정  | 검증별 임시 경로, 수동 실행은 `.wrangler/state/test/v3` |
| `production`·기본 미설정 | DB 없음, health·미리보기 거절           | D1에 접근하지 않음                                      |

마이그레이션·Vite 플러그인·Wrangler dev는 같은 환경별 상태 루트를 사용하고 실제 저장 경로에 `v3`를 붙인다. 시드의 platform proxy는 `v3`까지 명시한다. 테스트 UUID는 로컬 식별 값이며 원격 DB 연결이나 생성에 사용하지 않는다.

Wrangler 명령은 `--config wrangler.jsonc`·`--env-file .env.worker.example`·`--local`을 명시하고 Vite와 proxy는 `remoteBindings: false`를 사용한다. Cloudflare 플러그인이 빌드 후 생성한 배포 설정으로 CLI가 자동 전환되는 것을 명시적 원본 config로 방지한다. `.env.worker.example`에는 비밀이 없으며 Vite 실행에서 dotenv를 통한 Worker 비밀 자동 로딩을 끈다. [Vite 플러그인](https://developers.cloudflare.com/workers/vite-plugin/), [로컬 데이터](https://developers.cloudflare.com/workers/local-development/local-data/)

실제 자격 증명·운영 자료·로컬 D1 상태·생성 타입·빌드 산출물은 Git에 넣지 않고 `VITE_`에 비밀을 넣지 않는다. 로컬 설정의 `workers_dev`·`preview_urls`는 꺼져 있고 빌드는 `--dry-run`이다. 원격 개발 가상 조회는 별도 설정으로 배포하며 초기 health 기록과 현재 조회 측정을 구분한다.

정적 assets는 `dist/client`이며 `not_found_handling: single-page-application`으로 화면 경로를 SPA에 연결한다. `run_worker_first: ['/api', '/api/*']`로 API는 항상 Worker에 전달한다. 브라우저 내비게이션 헤더가 있어도 API 오류를 HTML로 바꾸지 않는다. [SPA 라우팅](https://developers.cloudflare.com/workers/static-assets/routing/single-page-application/), [정적 assets 요금](https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/)

## 프로젝트 검증

```bash
npm run check
npm run test:e2e
```

`check`는 포맷·Oxlint·AST 스타일·타입·단위 테스트·Vite/Worker 빌드·실제 로컬 Worker·D1 스키마 통합 검증을 실행한다. `test:worker`를 별도로 실행하려면 먼저 `build`가 필요하다.

- `test:worker`: 실제 임시 D1에 마이그레이션·가상 시드를 적용해 회원·상품·이력 조회, 지점·키오스크 경계, DB 변경 후 다음 조회 반영, 환경/메서드/본문/SPA 오류 처리를 확인한다.
- `test:database`: 참조·유일·타입·날짜 제약, 실패 batch 롤백, 환경 분리·재시드 보존을 검증한다.
- `test:e2e`: 임시 test D1을 만들고 실제 Vite/workerd에서 관리자·키오스크 흐름을 검증한다. Worker와 브라우저 날짜는 `2026-10-05`로 고정하고 종료 후 해당 임시 상태만 제거한다.

검증은 계정 로그인 없이 가상 자료로 실행하며 기존 개발 DB·원격 DB에 테스트를 실행하지 않는다.

## 로컬 검증 기록 — 2026-10-05

실제 Vite 플러그인·workerd에서 development health와 가상 회원 목록이 200으로 응답하는 것을 확인했다. Worker 통합 검증은 지점별 D1 회원·상품·이력, 제한된 키오스크 응답, 변경 후 재조회와 production 거절을 통과했다. E2E는 실제 임시 D1에서 11개를 통과했다. 로컬 HTTP 왕복 시간·D1 쿼리 시간은 원격 Free CPU 합격 판정으로 사용하지 않는다.

## 원격 개발 환경과 검증 — 2026-10-05

`wrangler.remote.example.jsonc`는 원격 개발 Worker의 템플릿이다. 계정 ID와 DB UUID는 예시값이며 실제 원격 설정은 `.wrangler/remote/wrangler.jsonc`에 Git에서 제외한 파일로 보관한다. 실제 설정의 Worker 진입점은 설정 파일 위치를 기준으로 `../../workers/index.ts`를 사용하며 별도 개발 DB ID를 연결한다. 기존 `wrangler.jsonc`의 로컬 UUID와 운영 환경은 유지한다.

원격 템플릿은 회원 화면 assets·업무 쓰기 API·운영 DB·비밀을 포함하지 않는다. 현재 별도 개발 D1의 상수 health와 가상 조회 API를 연결하고 `workers_dev`를 사용한다. 호출 CPU 기록을 위해 Workers Logs를 활성화하며 미리보기 URL은 비활성화한다. 로그에 실제 회원 정보나 자격 증명을 넣지 않는다. D1의 `remote: false`는 로컬 개발의 binding 접근 설정이며 배포된 Worker의 원격 D1 접근을 차단하는 옵션이 아니다. 실제 배포에서 별도 개발 DB ID와 binding의 일치를 확인했다.

```bash
npm run build:worker:remote
```

이 명령은 템플릿의 번들을 dry-run으로 검사하며 실제 배포하지 않는다. 실제 원격 health·가상 조회 배포는 개발 설정과 명시한 환경 파일로 별도 실행한다.

### 현재 원격 가상 조회 측정 배포

사용자 승인으로 16개 업무 테이블이 빈 별도 원격 개발 DB를 내보낸 뒤 가상 용량 SQL을 일회 수동 적용했다. 현재 4지점·각 100명·총 400명, 이용기간 401건·구매와 결제 각 494건·외래 키 위반 0건이며 저장 크기는 1,753,088바이트다. 초기 적용의 읽기 17,012행·쓰기 11,673행은 아래 조회 측정의 소비와 분리한다. [D1 개발 안내](database-development.md)에 자료 생성·적용 범위를 기록한다.

조회 CPU 개선을 반영한 가상 조회 API 전용 Worker의 배포 버전은 `5cb4d5f6-ff63-484f-866f-8304ca77db50`다. 이전 비교 버전은 `2309c9db-42b2-4eba-94fb-af58d21f80e0`로 기록한다. 화면 assets를 배포하지 않았으므로 원격 프런트엔드나 운영 서비스 배포가 아니다. 가상 조회의 측정 메타데이터 헤더는 `PREVIEW_METRICS: 'true'`인 development/test의 가상 조회 성공 200 응답에만 제공하며 오류·운영 응답에는 포함하지 않는다. 이 가상 조회 전용 Worker에는 인증·업무 쓰기·출석 저장을 연결하지 않았다. 별도 인증 개발 환경은 [원격 인증 개발 안내](google-auth-remote-development.md)로 구분한다.

측정 범위는 baseline 80요청과 4지점 동시 6초 간격 50라운드의 peak 200요청(5분 구간)이다. HTTP 왕복·D1 쿼리 시간과 Workers CPU 로그를 구분하고, 결과·CF-Ray·배포 버전 대조 및 재현 절차는 [원격 가상 조회 검증](remote-validation.md)에서 별도로 기록한다. 이 범위 설명은 측정 통과·무료 운영 보장·실제 출석이나 인증 완료를 선언하지 않는다.

실제 설정·적용 전 내보내기·가상 용량 SQL·측정 원문은 `.wrangler/remote/`에 보관하고 Git에서 제외한다. 로컬 15명 fixture·기존 개발 DB는 유지하며 일반 시드 CLI에는 원격 기능을 추가하지 않았다. 일반 로컬 실행의 `remoteBindings: false`와 환경별 저장 경로도 유지한다.

### 초기 원격 health 검증 기록 — 조회 배포 전

Free 플랜의 확인 근거는 2026-10-05 사용자가 Cloudflare 대시보드의 **Compute → Workers plans → Free · $0 · Current plan**을 확인한 것이다. 로그인된 OAuth 토큰의 `GET /accounts/:accountId/subscriptions` 조회는 권한 오류 403을 반환했다. 이 오류와 `workers/account-settings`의 `default_usage_model: standard`는 Free 판정에 사용하지 않는다. [계정 구독 API와 권한](https://developers.cloudflare.com/api/resources/accounts/subresources/subscriptions/methods/get/)

초기 배포에서 APAC의 별도 개발 D1과 `bjj-member-manager-development-remote` Worker를 생성했다. 당시 공개 개발 URL에서는 [연결 확인 API](https://bjj-member-manager-development-remote.gkoreamanr.workers.dev/api/runtime/health)만 제공했으며 회원 조회 API는 아직 배포하지 않았다. 회원 화면 assets는 당시와 현재 모두 이 URL에 배포하거나 연결하지 않았다.

```bash
REMOTE_WORKER_URL=https://bjj-member-manager-development-remote.gkoreamanr.workers.dev npm run test:worker:remote
```

당시 검증은 health `GET` 20회·미구현 API `GET` 1회·health `POST` 1회, 총 HTTP 요청 22회를 실행했다. 모든 요청에 같은 `X-Bjj-Validation-Run`을 보내고 health 응답의 CF-Ray를 보관했다. 왕복 시간·쿼리 메타데이터·상태는 `.wrangler/remote/health-verification.json`에 기록하며 이 시간은 CPU가 아니다. 원격 테스트는 `npm run check`에 넣지 않아 CI가 계정 로그인이나 원격 리소스를 요구하지 않는다.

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

초기 원격 D1 관리 API 진단에서는 가상 검증용 테이블 1행만 사용했다. INSERT는 읽기 1행·쓰기 1행, SELECT는 읽기 1행·쓰기 0행이었고 테이블 생성·삭제·삭제 확인까지 전체 쿼리 메타데이터는 읽기 7행·쓰기 3행이었다. 당시 임시 테이블을 제거했으며 이 진단 직후 업무 테이블 수는 0, DB 크기는 12,288바이트(12KiB)였다. 이후 초기 업무 마이그레이션으로 빈 업무 테이블 16개를 만들었고, 현재 가상 용량 측정 자료는 그 뒤 사용자 승인으로 별도 적용했다. 두 적용은 [D1 개발 안내](database-development.md)에 구분해 기록한다. 초기 진단 쿼리는 업무 스키마·회원 seed·쓰기 API 구현을 검증한 것이 아니다.

CPU를 다시 확인할 때는 [Workers Observability 조회 API](https://developers.cloudflare.com/api/resources/workers/subresources/observability/subresources/telemetry/methods/query/)에서 같은 Worker·배포 버전·측정 시간 구간을 선택하고 `GET`과 health 경로로 범위를 제한한다. 각 health 응답의 CF-Ray와 대응한 로그의 `$workers.cpuTimeMs`·outcome을 확인한다. 실행 헤더만으로 집계하면 오류 응답 2건까지 섞일 수 있다. GraphQL의 Worker 집계는 별도 모집단과 sampling 정보를 함께 기록한다. [Query Builder의 CPU 필드](https://developers.cloudflare.com/workers/observability/query-builder/)

실제 설정·계정과 DB ID·개별 로그·측정 원문은 Git에서 제외한다. 원격 검증 결과는 `health-verification.json`, `cpu-measurement.json`, `d1-probe-verification.json`, `provisioning-verification.json`으로 `.wrangler/remote/`에 보관한다. 이번 결과는 Free 개발 환경과 상수 health·가상 SQL의 확인이며 계정 전체 일일 사용량·인증·실제 출석 부하 검증은 후속 작업이다.

## Free 한도 — 2026-10-05 공식 문서 재확인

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

지점 4개·회원 각 100명·하루 정상 출석 1회라는 가정은 최대 400개 출석 기록의 설계 예산이다. 지점당 50명/5분이라는 예상은 동시 구간의 부하 조건이며 하루 전체 조회·중복 터치·재시도 횟수를 결정하지 않는다. 요청량과 SQL 행 소비 예산은 `architecture.md`를 기준으로 실제 구현 결과와 비교한다. 현재 가상 조회의 예상 읽기 845,800행/일과 계정 부분 일자 집계는 [원격 검증 2단계](remote-validation.md)에 기록했다. 아직 무료 운영이 실측으로 보장된 것은 아니다.

## CPU·부하 측정과 남은 검증

로컬 workerd에서 응답 시간·D1 메타데이터와 DevTools CPU 프로파일을 확인할 수 있다. 로컬 기기의 시간과 원격 Worker CPU는 같지 않으며 D1 `meta.duration`도 Worker CPU가 아니다. Cloudflare에 배포된 Worker의 `performance.now()`·`Date.now()`는 I/O 이후에만 진행하므로 이 값만으로 CPU 10ms 합격을 판정하지 않는다. [로컬 CPU 프로파일](https://developers.cloudflare.com/workers/observability/dev-tools/cpu-usage/), [로컬·원격 타이머 차이](https://developers.cloudflare.com/workers/runtime-apis/performance/)

원격 환경에서는 Workers invocation logs·CPU metrics와 `exceededCpu` 오류를 확인한다. CPU 한도 설정의 증가는 Paid 기능이므로 Free 한도를 설정값으로 늘리는 방식은 사용하지 않는다. [CPU 한도와 관찰 방법](https://developers.cloudflare.com/workers/platform/limits/), [Workers CPU metrics](https://developers.cloudflare.com/workers/observability/metrics-and-analytics/)

| 검증           | 로컬에서 가능한 범위                                                                                                 | 원격 환경에서 남은 확인                                                                                                             |
| -------------- | -------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| 런타임·D1      | 연결·타입·번들·환경 분리·오류 응답                                                                                   | 환경별 배포·D1 준비 결과는 [원격 가상 조회 검증](remote-validation.md)과 [운영 배포 실행서](production-deployment.md)에서 확인한다. |
| 회원 조회·출석 | 가상 조회와 [등록 기기 출석 저장·재확인](kiosk-attendance.md)                                                        | 가상 조회의 사용량·지연·CPU와 [실제 출석 운영 검증](operational-validation.md)을 각각 확인한다.                                     |
| CPU            | 프로파일로 병목 찾기                                                                                                 | 초기 health CPU와 현재 가상 조회 CPU 측정 구분, 운영 경로 재검증                                                                    |
| 동시 사용      | 기존 임시 fixture의 조회 흐름                                                                                        | 가상 4지점·각 50회/5분의 [조회 측정](remote-validation.md)과 [전체 운영 소비 검증](operational-validation.md)을 각각 확인한다.      |
| 인증           | [관리자 세션·지점 권한](admin-auth.md#지점-접근과-권한-변경-반영)과 [등록 기기 인증](kiosk-devices.md#경계통합-검증) | [실제 Google 로그인 측정](google-auth-measurement.md)과 [운영 검증](operational-validation.md)                                      |

2026-10-05의 Google 로그인 사전 진단은 공개키 import와 RS256을 포함한 cold 경로, 이미 import한 키를 재사용하는 warm 경로를 나눴다. 키 갱신 경로도 별도로 확인한다. 합성 서명이나 재사용된 키의 결과는 실제 Google 인증 완료를 의미하지 않는다. Workers Web Crypto는 RSA 서명 검증과 키 import를 지원한다. 실제 JWT·클레임·세션·D1 권한을 포함한 경로는 [실제 Google 인증 실측](google-auth-measurement.md)을 따른다. [Workers Web Crypto](https://developers.cloudflare.com/workers/runtime-apis/web-crypto/)

2026-10-05 별도 임시 Worker에서 위 사전 진단을 수행했다. 최종 81회와 CPU 로그를 모두 대응했고 합성 cold·warm 최대는 각각 2ms·3ms, Google 공개키 갱신은 6ms였다. 이 임시 Worker는 측정 후 제거했으며 앱의 실제 로그인 API는 추가하지 않았다. 앞선 redirect 관련 실패 2건·수정과 한도/DB 오류 주입·화면 복구 검증은 [원격 검증 3단계](remote-validation.md)에 기록한다. 조회 CPU 개선과 같은 조건의 재측정은 원격 검증 4단계, 로그·root span 보완으로 CPU 280/280건·최대 6ms를 확인한 결과는 5단계에 기록했다. 이후 실제 Google 로그인 경로의 측정은 [실제 Google 인증 실측](google-auth-measurement.md)에 별도 기록했다.

실제 Google 검증·공개키 캐시·앱 세션·요청별 현재 권한의 구현 계약은 [아키텍처](architecture.md), 인증 설정과 검증 경계는 [관리자 인증 안내](admin-auth.md)를 따른다. [Google ID 토큰 검증](https://developers.google.com/identity/gsi/web/guides/verify-google-id-token)

초기 원격 개발 health의 CPU와 가상 SQL 소비는 위 역사 기록으로 보존하고, 가상 회원 조회 측정은 [원격 가상 조회 검증](remote-validation.md), 실제 Google 로그인 측정은 [실제 Google 인증 실측](google-auth-measurement.md)으로 구분한다. 업무 저장·실제 출석·계정 전체 소비의 운영 검증 범위는 [운영 검증 안내](operational-validation.md)와 [#17](https://github.com/ninezero90hy/bjj-member-manager/issues/17)에서 확인한다. 후속 작업과 완료 기준은 [로드맵 #1](https://github.com/ninezero90hy/bjj-member-manager/issues/1)과 연결된 이슈·PR에서 관리한다.
