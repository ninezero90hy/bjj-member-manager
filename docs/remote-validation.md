# 원격 개발 환경 검증

## 범위와 재현

2026-10-05 사용자 요청으로 #20의 원격 조회 측정 → 무료 예산 비교 → 오류·Google 서명 검증 CPU 예비 측정을 순서대로 진행하고 각 단계를 별도 커밋으로 남겼다. 이어 조회 CPU를 개선하고 같은 조건으로 재측정했다. 최신 결과는 이 문서의 **5단계**를 따른다. 1~4단계의 수치·판정은 당시 기록이며 운영 인증·출석 저장·회원권 변경 API의 완료를 뜻하지 않는다.

1단계는 기존 별도 개발 Worker `bjj-member-manager-development-remote`와 APAC 개발 D1을 사용한다. 공개 `workers.dev` 주소에 가상 조회 API만 배포하며 SPA 화면·실제 회원 자료·활성 관리자·활성 기기·비밀을 넣지 않는다. 원격 설정의 `PREVIEW_ENABLED=true`, `PREVIEW_METRICS=true`를 명시하고 가상 표식도 검사한다. 기본 로컬 설정과 15명 fixture는 유지한다.

원격 업무 테이블 16개가 모두 비었음을 확인하고 적용 전 SQL을 내보냈다. `scripts/database/remote-capacity.ts`는 기존 fixture를 포함하는 검토용 SQL만 생성한다. 새 자료는 4지점 각 100명, 기간 401개, 구매·결제 각각 494개다. 각 지점의 `capacity-*-001` 회원에 구매·결제 24건을 두어 20건과 4건의 페이지를 측정한다. 반복 구매는 부하용 가상 자료이며 실제 연장 처리 이력이 아니다. 생성 SQL은 기존 자료가 있는 DB에 재적용하지 않는다.

```bash
npm run prepare:fixtures:remote
# 별도 개발 DB의 ID·빈 업무 테이블·적용 전 내보내기를 확인한 뒤에만 실행한다.
npx wrangler d1 execute DB --config .wrangler/remote/wrangler.jsonc \
  --env-file .env.worker.example --remote --file .wrangler/remote/capacity-fixture.sql --yes
npm run check
npm run test:e2e
npx wrangler deploy --config .wrangler/remote/wrangler.jsonc \
  --env-file .env.worker.example --dry-run
npx wrangler deploy --config .wrangler/remote/wrangler.jsonc --env-file .env.worker.example
REMOTE_WORKER_URL=https://bjj-member-manager-development-remote.gkoreamanr.workers.dev \
REMOTE_WORKER_VERSION=<배포에서-반환한-버전-UUID> npm run test:preview:remote
```

실제 config의 main·migration 경로는 config 파일 위치에 맞춘다. `wrangler.remote.example.jsonc`는 템플릿이며 실제 계정·DB ID를 넣은 설정은 `.wrangler/remote`에 둔다. 원격 실행은 `npm run check`에 포함하지 않는다. 현재 계정 OAuth의 Workers 배포·D1 쓰기 권한으로 실행했고 플랜 변경은 하지 않았다. Free 플랜 근거는 앞서 사용자가 대시보드에서 확인한 `Free · $0 · Current plan`이다.

## 1단계 — 조회 CPU·D1 소비량

기준 측정은 회원 목록·상품, 키오스크 단일 후보, 이력 첫 페이지, 이력 다음 페이지를 각 20회(4지점 × 5회) 실행한다. 이후 4지점에서 동시에 6초마다 한 번씩 50라운드를 실행한다. 총 280회이며 실제 구간 길이와 실패를 함께 기록한다. 이 시험은 각 지점에서 50명이 같은 순간에 요청하는 시험이 아니라 5분 동안 50회씩 요청하는 조건이다.

D1 메타데이터는 가상 표식·지점·회원 존재 확인을 포함한 모든 SELECT의 결과를 합산한다. 1단계 당시 목록은 5개, 키오스크는 4개, 이력은 9개 SQL이었다. 정상 개발 미리보기 응답에만 숫자 헤더 `X-Bjj-D1-Queries`, `X-Bjj-D1-Rows-Read`, `X-Bjj-D1-Rows-Written`, `X-Bjj-D1-Sql-Ms`를 추가한다. 실패 응답의 부분 합계를 전체 소비량이나 0으로 기록하지 않는다. SQL 시간 합계는 병렬 쿼리 누적 시간이며 CPU나 HTTP 지연이 아니다. 메타데이터는 쿼리 결과 기준이며 자동 재시도와 계정 전체 사용량은 별도 예산으로 구분한다. [D1 반환 객체](https://developers.cloudflare.com/d1/worker-api/return-object/)

CPU는 HTTP 타이머 대신 Cloudflare invocation log의 `cpuTimeMs`를 사용한다. 응답 CF-Ray·메서드·쿼리를 포함한 경로·응답 상태·실제 배포 버전을 일치시킨다. 정수 ms의 0은 표시 정밀도이며 CPU가 전혀 없다는 뜻이 아니다. [Workers CPU](https://developers.cloudflare.com/workers/platform/limits/#cpu-time), [로그 조회 API](https://developers.cloudflare.com/api/resources/workers/subresources/observability/subresources/telemetry/methods/query/)

원문은 Git 제외 경로의 `preview-http.json`, `preview-invocations.json`, `preview-cpu.json`에 남긴다. 로그 조회 시 `view=events`, `dry=true`, 측정 시각의 epoch ms 구간, `$metadata.service`, `$metadata.type=cf-worker-event`, `$workers.scriptVersion.id` 필터를 사용한다. 최대 2,000건 제한을 넘으면 커서 페이지를 모두 조회해야 한다. 로그에는 요청 헤더·IP가 포함될 수 있으므로 아래 필드만 추출한다.

수집 필드: `rayId`, `method`, `path`, `status`, `cpuMs`, `outcome`, `version`.

```bash
node scripts/summarize-remote-cpu.ts
```

이 도구는 성공 응답마다 invocation 로그가 정확히 한 건인지 검사한다. 5단계부터는 별도 검증한 root span CPU로 같은 요청의 누락을 보완할 수 있으며 출처별 개수와 교차 대조 수를 기록한다. 로그 누락·버전 불일치는 통과로 처리하지 않는다. 집계 결과만 저장소의 `docs/measurements`에 남긴다. 전체 기간의 GraphQL 집계나 Observability 조회의 `rows_read`를 이 시험의 CPU·업무 D1 읽기 수로 대신하지 않는다.

### 2026-10-05 측정 결과

280회 모두 HTTP 200이고 D1 쓰기는 모든 조회에서 0행이다. CF-Ray·경로·메서드·응답 상태·배포 버전으로 CPU 로그 280/280건을 대응했다. 동시 구간 200회는 294.326초에 완료됐다. 아래 CPU는 Cloudflare의 정수 ms 표시값이며, HTTP 95백분위는 한국의 실행 클라이언트에서 측정한 왕복 시간이다.

| 경로               | 요청 | SQL/회 | 읽기 행/회 | CPU 중앙/P95/최대(ms) | HTTP P95(ms) |
| ------------------ | ---: | -----: | ---------: | --------------------: | -----------: |
| 회원·상품 목록     |   20 |      5 |    555~558 |             4 / 8 / 9 |       167.10 |
| 키오스크 기준      |   20 |      4 |         58 |             3 / 4 / 6 |       155.73 |
| 이력 첫 페이지     |   20 |      9 |    206~207 |             5 / 7 / 7 |       209.20 |
| 이력 둘째 페이지   |   20 |      9 |    206~207 |             5 / 6 / 8 |       200.84 |
| 키오스크 동시 구간 |  200 |      4 |      12~58 |            3 / 7 / 12 |       469.12 |

키오스크 기준 측정은 구매 24건인 회원, 동시 구간은 지점마다 추가 회원 50명을 차례로 조회했다. 이력·구매 수에 따라 실제 스캔량이 달라지므로 반환 후보 한 명을 읽기 한 행으로 계산하지 않는다. DB 저장량은 1,753,088바이트이며 일회성 seed는 읽기 17,012행·쓰기 11,673행을 소비했다. seed·관리 쿼리는 조회 측정과 별도로 계정 소비에 포함한다.

**당시 CPU 최대 12ms는 Free의 HTTP 기준 10ms를 넘었다.** 이 실행에서 `exceededCpu` 없이 모두 `ok`였더라도 CPU 여유가 확보됐다는 판정은 하지 않는다. 한도 초과 실패가 발생하지 않은 것과 기준 아래라는 것은 별개다. 요청·D1 일일 예산 비교는 2단계에서 수행하며 이에 따라 조회 경로를 개선하고 4단계에서 재측정했다. [Workers CPU 한도](https://developers.cloudflare.com/workers/platform/limits/#cpu-time)

집계 원문은 [조회 측정 JSON](measurements/preview-2026-10-05.json)에 보관했다. 원래 15명 fixture 보존·400명 구성·이력 두 페이지 회귀 테스트를 추가했고, `npm run check`(단위 189개·타입·포맷·린트·빌드·Workers/D1 통합)와 화면 E2E 14개를 통과했다. 이 결과는 운영 인증·출석 저장의 실측이 아니다.

## 2단계 — 예상 이용량과 Free 예산

2026-10-05 공식 한도를 재확인했다. 계정 전체 Workers 실행 100,000회/일, D1 읽기 5,000,000행/일·쓰기 100,000행/일·저장 합계 5GB, DB 하나 500MB다. Free CPU 10ms/호출은 일일 합계와 별도의 조건이다. [Workers 한도](https://developers.cloudflare.com/workers/platform/limits/), [D1 요금](https://developers.cloudflare.com/d1/platform/pricing/), [D1 한도](https://developers.cloudflare.com/d1/platform/limits/)

네 지점 각 100명 모두 하루 한 번 방문하고, 방문당 키오스크 API를 10회 호출한다고 가정한다. 관리자 1,000회와 기타 요청 여유 100회도 포함한다. 1단계에서 측정한 키오스크 최대 58행, 관리자 목록·이력 중 최대 558행을 각 요청에 적용한다. 사용자 예상인 지점당 50명/5분은 혼잡 시간의 조건이므로 일일 호출량은 이처럼 별도로 가정한다. 회원별 구매 이력이 더 쌓이거나 조회 구현이 달라지면 다시 계산해야 한다.

| 항목        |       기본 시나리오 | 전체 호출이 2배인 시나리오 | Free 일일 한도 |
| ----------- | ------------------: | -------------------------: | -------------: |
| Worker 요청 |      5,100회 (5.1%) |           10,200회 (10.2%) |      100,000회 |
| D1 읽기     | 845,800행 (16.916%) |      1,691,600행 (33.832%) |    5,000,000행 |

계산식은 `4,000 × 58 + 1,100 × 558 = 845,800`이다. 재시도 예산 2배는 모든 요청에 여유를 더한 가정이며 실제 재시도 정책이나 무제한 재시도를 뜻하지 않는다. 자동 폴링·봇·외부 호출·다른 서비스의 사용량은 별도로 더해야 한다. 현재 공개 개발 주소에도 접속 제한이 없으므로 이 계산이 실제 사용량의 상한은 아니다.

**요청·읽기 예산에는 여유가 있으나 무료 운영 검증은 미완료다.** 조회의 실제 쓰기는 0행이며, 출석당 20행과 기타 2,000행을 잡은 향후 업무 쓰기 10,000행/일(10%)은 미구현 기능의 설계 예산이다. 출석·감사·멱등·인덱스 변경이 구현되면 실측해야 한다. 저장량 1,753,088바이트는 보수적으로 500,000,000바이트 기준 0.351%이며 장기 이력 증가·백업·운영 DB 추가까지 보장하지 않는다. 당시 CPU 최대 12ms로 10ms 조건을 넘었으므로 일일 예산 통과를 전체 합격으로 바꾸지 않았다. 이후 조회 개선 결과는 4단계를 따른다.

`npm run budget:free`는 추적 중인 1단계 측정 JSON을 검사하고 [예산 JSON](measurements/free-budget-2026-10-05.json)을 재생성한다. 원격 API를 호출하지 않는다. 누락·잘못된 행 수를 0으로 처리하지 않고 계산을 중단한다.

### 같은 계정의 현재 사용량

2026-10-05 00:00~01:52:57 UTC 구간(한국 09:00~10:52:57)에 계정 GraphQL을 조회했다. D1은 읽기 44,899행·쓰기 11,673행으로 각각 일 한도의 약 0.898%·11.673%였다. 초기 seed·관리 쿼리도 포함한 값이며 위 예상 예산에 중복해서 더하지 않는다. 계정의 DB 목록은 1개, 저장 합계 1,753,088바이트다. 시점별 집계는 [계정 사용량 JSON](measurements/account-2026-10-05.json)에 보관한다. [D1 Analytics](https://developers.cloudflare.com/d1/observability/metrics-analytics/)

Workers adaptive 집계는 개발 Worker 한 개가 요청 276회·오류 0건으로 나타났으며 평균 sample interval은 약 1.091이었다. 샘플링·수집 지연이 있는 참고값이므로 1단계의 CF-Ray로 확인한 정확한 280건을 대체하지 않는다. 해당 시간대에 다른 Worker 사용량이 나타나지 않았다는 뜻이며 이후·다른 날짜의 소비를 보장하지 않는다. 일일 한도는 UTC 00:00(한국 09:00)에 초기화되며 출석 날짜의 한국 자정과 다르다.

현재 Workers Logs Free는 200,000 events/일·3일 보관이다. invocation·사용자 로그·trace 수는 요청 수와 같다고 가정하지 않으며 운영에서는 별도로 추적한다. 2026-12-01부터 안내된 로그·trace 통합 0.5GB/일·7일 보관 정책은 현재 한도와 구분하고 적용 시점에 재확인한다. [현재 Workers Logs](https://developers.cloudflare.com/workers/observability/logs/workers-logs/), [예정 Observability 정책](https://developers.cloudflare.com/observability/pricing/)

2단계 검증은 예산 산술·불완전 입력 거절 단위 테스트 2개를 포함한 `npm run check` 전체를 통과했다. 앱·조회 API의 동작은 바꾸지 않아 1단계에서 통과한 E2E 결과를 유지한다.

## 3단계 — 오류 처리·Google 인증 CPU 사전 진단

### 오류 처리 범위

DB 일반 장애와 일일 quota 예외를 가상 주입해 health·목록·키오스크·이력의 공통 실패 경계를 검사한다. 쿼리 일부가 이미 성공한 뒤 실패해도 전체 요청은 `503 DATABASE_UNAVAILABLE`, `no-store`로 끝나며 부분 회원 응답·부분 측정 헤더·SQL·자격 증명·회원 원문을 내보내지 않아야 한다. 이는 실제 계정의 무료 한도를 소진한 시험이 아니다. 실패 전에 완료한 D1 쿼리가 있다면 소비가 0이라는 뜻도 아니다.

플랫폼이 Worker 실행 전에 거절하거나 CPU 실행을 중단하면 앱의 JSON 503 대신 HTML 등 다른 오류를 돌려줄 수 있다. 저장소 클라이언트의 non-JSON 429·503·500과 네트워크 오류 거절을 검사하고, 브라우저는 성공 → 실패 → 수동 재시도 회복에서 이전 회원 결과를 현재 결과로 표시하지 않는지 검증한다. 자동 무한 재시도나 빈 목록·샘플 성공으로 대체하지 않는다. 상태 코드만으로 quota와 모든 DB 장애의 원인을 구분한다고 주장하지 않는다.

한도 장애 시 관리자는 Cloudflare 대시보드의 계정 Workers·D1 사용량을 확인한다. 일 한도 소진이면 한국 오전 9시 초기화까지 불필요한 재시도를 중단하고 이후 수동 조회한다. CPU 한도 오류는 하루 초기화로 해결되지 않으므로 해당 코드의 CPU 개선이 필요하다. 일반 DB·통신 장애는 연결이 복구된 뒤 다시 조회한다. 현재 실제 출석·저장 API가 없으므로 오프라인 출석 완료를 표시하거나 변경을 임의 적재하지 않는다. 향후 쓰기의 불명확한 결과는 기존 명세의 동일 멱등 키 확인·재시도 계약을 구현한다.

### CPU 측정 방식

`wrangler.auth-probe.example.jsonc`는 DB·비밀·화면 assets가 없는 임시 Worker 템플릿이다. 기존 조회 Worker와 별도로 `bjj-member-manager-development-auth-probe`를 만들며 측정 후 제거한다. `scripts/remote/auth-probe-worker.ts`는 고정된 합성 자료만 사용하고 요청에서 Google 토큰이나 임의 키·외부 URL을 받지 않는다. 실제 로그인 API나 운영 JWT 검증기로 재사용하지 않는다.

| 경로                   | 측정하는 작업                                                           |
| ---------------------- | ----------------------------------------------------------------------- |
| `/baseline`            | JSON 응답의 최소 기준 비용                                              |
| `/cold`                | 고정 합성 JWT decode·JSON parse, RSA 공개키 import, RS256 서명 검증     |
| `/warm`                | 매번 JWT decode·parse·RS256 검증, isolate에 이미 import한 공개키 재사용 |
| `/google-keys-refresh` | 고정 Google JWKS HTTPS 조회·JSON 검사·현재 공개 RSA 키 import           |

합성 서명은 RSA 2048비트이며 issuer·audience가 Google·실제 앱과 무관하다. 개인키는 생성 시에만 사용하고 소스·배포에 넣지 않는다. cold는 매번 강제로 키를 import하는 경로이지 isolate 시작 CPU 전체의 측정은 아니다. warm 응답의 `imported`로 해당 요청에서 import가 발생했는지 구분하므로 isolate 변경을 재사용 성공으로 잘못 계산하지 않는다. Google 키 갱신 경로는 실제 Google 토큰의 서명·claims를 검증하지 않으며 세 경로를 더해서 실제 로그인 CPU로 표시하지 않는다.

정상 측정 한 번은 예열 1회 뒤 네 경로를 각각 20회씩, 총 81회 순차 실행한다. 실패한 실행과 진단 요청은 별도로 보존한다. 원격 진단은 일반 check에 포함하지 않는다. 요청별 CF-Ray·경로·메서드·상태·배포 버전으로 invocation CPU를 대응하고 HTTP 왕복 시간과 구분한다. 클라이언트와 플랫폼 시각 차이를 고려해 로그 검색 구간 앞뒤에 여유를 두되 실제 표본은 CF-Ray로 정확히 연결한다. 응답 본문·토큰·IP·헤더 원문은 추적 보고서에 남기지 않는다.

```bash
# 템플릿의 계정·main 경로를 맞춘 별도 Git 제외 config로 배포한다.
npx wrangler deploy --config .wrangler/remote/auth-probe.jsonc \
  --env-file .env.worker.example --dry-run
npx wrangler deploy --config .wrangler/remote/auth-probe.jsonc --env-file .env.worker.example
REMOTE_WORKER_URL=https://bjj-member-manager-development-auth-probe.gkoreamanr.workers.dev \
REMOTE_WORKER_VERSION=<배포-버전> npm run test:auth:remote
# 1단계와 같은 로그 조회 절차로 auth-probe-invocations.json에 대응용 필드만 저장한다.
node scripts/summarize-remote-cpu.ts .wrangler/remote/auth-probe-http.json \
  .wrangler/remote/auth-probe-invocations.json .wrangler/remote/auth-probe-cpu.json
```

실제 인증은 신뢰할 수 있는 JWT 라이브러리 선정, Google 서명·`aud`·`iss`·`exp`와 선택한 로그인 흐름의 요청 위조 방지, 공개키 `Cache-Control`에 따른 갱신, 앱 세션·현재 지점 권한 D1 조회까지 구현한 뒤 다시 측정한다. 이번 갱신 경로는 진단을 위해 매번 fetch하며 운영 캐시 정책을 구현하지 않는다. [Google ID 토큰 검증](https://developers.google.com/identity/gsi/web/guides/verify-google-id-token), [Workers Web Crypto](https://developers.cloudflare.com/workers/runtime-apis/web-crypto/)

### 2026-10-05 진단 결과

최종 배포 `f7bf4471-3e56-4d09-8f9c-d07e1c4db2d5`의 81요청 모두 HTTP 200·outcome `ok`였고 CPU 로그도 81/81건 일치했다. warm 본 측정 20건 모두 실제 공개키 재사용(`imported:false`)이었으며 Google 갱신은 매번 RSA 공개키 2개를 import했다.

| 경로                      | 표본 | CPU 중앙/P95/최대(ms) | HTTP P95(ms) |
| ------------------------- | ---: | --------------------: | -----------: |
| 기준 JSON                 |   20 |             0 / 0 / 0 |       105.40 |
| 합성 서명·매번 키 import  |   20 |             1 / 1 / 2 |        96.95 |
| 합성 서명·키 재사용       |   20 |             1 / 1 / 3 |       101.64 |
| Google 공개키 조회·import |   20 |             2 / 3 / 6 |       113.93 |
| warm 최초 예열            |    1 |             3 / 3 / 3 |       360.72 |

모두 표시값 기준 10ms 미만이다. 정수 반올림·작은 표본 때문에 기준 JSON의 0을 CPU 0이나 warm이 반드시 cold보다 빠르다는 뜻으로 해석하지 않는다. 실제 Google 로그인·세션·권한 조회를 합한 성능은 미측정이며, **이 사전 진단 자체는 1단계 회원 조회의 최대 12ms 문제를 해결하지 않는다.** 조회 개선·재측정은 4단계에 별도로 기록한다. 결과는 [진단 JSON](measurements/auth-probe-2026-10-05.json)에 보관한다.

첫 실행은 61회 성공 후 Google 키 갱신에서 503을 반환했고, 분류 로그를 넣은 추가 진단 1회도 503이었다. 진단에서는 fetch 단계의 `TypeError`·`redirect_option`을 관측했으며 원문 예외는 보관하지 않았다. `redirect: 'manual'`과 비정상 상태 거절로 바꾸어 리다이렉트를 따라가지 않게 한 뒤 최종 81회를 통과했다. 이전 실행·진단의 63회까지 포함한 실제 진단 요청은 총 144회이며 실패 2회를 성공 표본에서 숨기지 않는다. 302 응답을 따라가지 않고 503으로 처리하는 회귀 테스트도 추가했다.

오류 주입·공개키 진단 테스트를 포함한 `npm run check` 전체(단위 218개·포맷·린트·타입·빌드·실제 로컬 Worker/D1 통합)와 화면 E2E 16개를 통과했다. 기존 오류 처리의 동작 변경은 필요 없었고 관리자·키오스크의 수동 복구 검증을 추가했다. 최종 측정과 로그 확보 후 이번에 만든 임시 인증 진단 Worker를 삭제했으며 API 성공을 확인했다. 기존 가상 조회 Worker와 개발 DB는 유지한다. 3단계 종료 시점에는 조회 CPU 개선·재측정이 남아 있었으며 후속 결과는 4단계를 따른다.

## 4단계 — 조회 CPU 개선·같은 조건 재측정

### 병목과 변경 범위

같은 400명 fixture를 격리된 로컬 D1에 넣고 실제 workerd의 V8 CPU 프로파일을 비교했다. 각 실행은 예열 3회 뒤 목록·키오스크·이력 첫 페이지를 각각 300회, 총 900회 순차 조회했다. 100µs 간격의 self sample 합계에서 `todayInSeoul`은 1,816.668ms → 537.483ms로 약 70.4% 감소했다. D1 내부 `toJson`은 802.642ms → 717.391ms, 앱 `jsonResponse`는 115.499ms → 115.255ms였다. 응답 JSON 생성보다 매 요청 생성하던 한국 날짜 포맷 객체가 주요 앱 비용이었다.

이는 프로파일러 오버헤드를 포함한 로컬 표본 합계이며 원격 호출 CPU나 과금값으로 환산하지 않는다. [로컬 집계](measurements/preview-local-profile-2026-10-05.json)와 [Workers CPU 프로파일 방법](https://developers.cloudflare.com/workers/observability/dev-tools/cpu-usage/)을 참고한다.

변경은 두 곳으로 제한했다.

- 한국 날짜의 `Intl.DateTimeFormat` 설정 객체를 모듈에서 재사용한다. 날짜는 호출마다 현재 시각에서 계산하며 날짜·회원 응답을 캐싱하지 않는다. 한국 자정·연말·윤년과 시계 역행을 검증했다.
- 가상 seed 표식과 요청 지점 존재를 PK 조건의 한 SELECT로 확인한다. 각 요청의 SQL은 목록 5 → 4개, 키오스크 4 → 3개, 이력 9 → 8개다. 표식 오류는 503, 정상 표식의 없는 지점은 404로 처리한 뒤에만 회원을 조회한다. 환경·입력 검증, 지점 조건, 키오스크 최소 DTO, `no-store`와 실패 시 측정 헤더 제거를 유지했다.

기존 회원·휴회 쿼리, 스키마·인덱스·라이브러리는 변경하지 않았다. 원격 개발 DB의 동일한 4지점·각 100명, 기간 401개, 구매·결제 각각 494개와 FK 위반 0건을 확인했다. 이번 작업은 DB 재시드나 업무 쓰기 없이 기존 개발 Worker의 코드만 배포했다.

### 재측정 결과와 로그 누락

개선 버전은 `5cb4d5f6-ff63-484f-866f-8304ca77db50`이며 코드 커밋은 `c601ded`다. 최초와 동일한 기준 80회 + 지점별 50회/5분의 200회를 실행했다. 첫 실행은 280회 모두 HTTP 200, 동시 구간 297.454초였으나 CPU 로그는 278/280건만 대응했다. 누락을 확인하기 위해 코드·데이터·조건을 바꾸지 않고 한 번 더 실행했다. 두 번째도 280회 모두 HTTP 200, 동시 구간 297.525초이며 CPU 로그는 279/280건만 대응했다.

아래 CPU는 **두 번째 실행에서 로그가 확보된 요청만의 통계**다. 키오스크 동시 구간의 나머지 1건은 CPU를 알 수 없으므로 통계에 0으로 넣지 않는다. HTTP·SQL·읽기 수는 전체 280개 성공 응답 기준이다.

| 경로               | HTTP 요청 / CPU 표본 | SQL/회 | 읽기 행/회 | 관측 CPU 중앙/P95/최대(ms) | HTTP P95(ms) |
| ------------------ | -------------------: | -----: | ---------: | -------------------------: | -----------: |
| 회원·상품 목록     |              20 / 20 |      4 |    555~558 |                  4 / 7 / 8 |       150.38 |
| 키오스크 기준      |              20 / 20 |      3 |         58 |                  2 / 4 / 4 |       132.35 |
| 이력 첫 페이지     |              20 / 20 |      8 |    206~207 |                  4 / 6 / 7 |       182.59 |
| 이력 둘째 페이지   |              20 / 20 |      8 |    206~207 |                  4 / 5 / 6 |       186.36 |
| 키오스크 동시 구간 |            200 / 199 |      3 |      12~58 |                  2 / 4 / 8 |       460.50 |

첫 실행의 관측 최대 CPU는 9ms, 두 번째는 8ms였다. 기존 1단계의 동시 구간은 200/200 CPU 표본에서 중앙 3ms·P95 7ms·최대 12ms였고, 이번 두 번째는 199/200에서 중앙 2ms·P95 4ms·최대 8ms다. 확보한 표본에서는 개선됐지만, 표본 누락을 무시하고 전체 요청의 10ms 충족으로 결론 내리지 않는다. HTTP 최대는 첫 실행 3,585.74ms, 두 번째 6,724.30ms로 지연도 관찰됐다. 네트워크·대기 시간이 포함되므로 CPU 개선을 모든 응답 시간의 개선으로 설명하지 않으며 지연 원인은 확정하지 않았다.

280회당 SQL은 1,340 → 1,060개로 280개(약 20.9%) 줄었다. 읽기는 두 실행 각각 23,109행, 쓰기는 각각 0행으로 기존 측정과 같다. 쿼리를 합쳐 호출·변환 비용을 줄인 것이므로 읽기 행이 감소했다고 표시하지 않는다. 최악 관측 읽기 수인 키오스크 58행·관리자 558행이 같아 일일 읽기 예산 845,800행(16.916%)과 두 배 예산도 유지한다. 두 실행의 실제 시험 소비는 요청 560회·읽기 46,218행·쓰기 0행이며 별도 관리 조회는 이 합계에 포함하지 않는다.

로그는 CF-Ray·경로·메서드·상태·배포 버전으로 대조했다. 배포된 Worker의 invocation logs·persist가 켜져 있고 head sampling이 100%임을 확인했으며, 페이지 조회·여유 시간 구간·개별 CF-Ray 재조회에서도 3건은 확보하지 못했다. 누락 원인은 확정하지 않았다. `summarize-remote-cpu.ts`의 엄격한 전체 대조 검사는 두 실행 모두 누락 때문에 실패했으며 기준을 완화하지 않았다. 따라서 **응답·D1 검증은 통과, 전체 CPU 판정은 미완료**다. 기록에서 `cpu.status`는 `incomplete`, `allWithinFreeCpu`는 `null`로 남긴다.

[첫 실행 JSON](measurements/preview-optimized-attempt1-2026-10-05.json)과 [두 번째 실행 JSON](measurements/preview-optimized-2026-10-05.json)을 함께 보관한다. Git 제외 경로의 첫 실행 `preview-optimized-attempt1-http.json`·`preview-optimized-attempt1-invocations.json`, 두 번째 `preview-optimized-attempt2-http.json`·`preview-optimized-repeat-invocations.json`으로 재대조할 수 있다. 이전 1단계 원문도 `preview-before-optimization-*`로 보존했다. 누락 CPU를 다른 요청이나 계정 집계로 대신하지 않는다.

### 검증과 다음 범위

`npm run check`(단위 227개·포맷·린트·타입·빌드·실제 로컬 Workers/D1 통합)와 E2E 16개를 통과했다. 가상 표식·없는 지점·본문 오류의 검사 순서, 요청별 지점/표식 변경 반영, 측정 헤더 격리와 한국 날짜 경계를 검증했다. 코드 리뷰에서도 DTO·지점 분리·업무 데이터 최신 조회가 유지됨을 확인했다.

4단계 종료 시점에는 CPU 로그 누락으로 #20의 성능 완료 체크를 보류했다. 후속 로그 재확인·수집 경로 보완과 전체 대조 결과는 5단계를 따른다. 실제 Google 로그인·세션·지점 권한과 인증을 포함한 CPU는 #4, 실제 출석·업무 쓰기 및 최종 운영 부하는 #12·#17 등 후속 이슈에서 구현·측정한다. 운영 인증을 #20 종료 조건으로 두어 #4의 선행 관계가 순환하지 않도록 구분한다.

## 5단계 — CPU 증거 수집 보완·전체 요청 대조

### 이전 누락과 수집 계약 확인

기존 두 회차의 invocation 로그를 CF-Ray 개별 조회·전체 필드 검색·여유 시간 구간으로 재확인했다. 해당 배포의 집계도 557건이었고 조회 `abr_level=1`, 수집 `sampleInterval=1`이었다. 설정의 head sampling 100%와 함께 확인했으나 이것만으로 나머지 3건의 CPU를 추정하지 않는다. 집계의 `rows_read`는 로그 조회 통계이며 업무 D1 읽기에 더하지 않는다.

첫 회차의 미확인 2건 중 1건은 같은 요청의 root fetch span에서 CPU 1ms를 확보했다. 요청 CF-Ray·경로·메서드·200 응답·Worker·배포 버전·outcome을 직접 대조했다. 나머지 2건은 invocation과 root span 모두 없어 여전히 미확인이다. 이전 회차의 불완전 보고서는 당시 확인 상태로 보존하고, 이번에 찾은 1건도 다른 미확인 요청에 대신 적용하지 않는다.

남은 두 요청은 모두 `POST /api/preview/branches/rouge-suwon/kiosk`다. 각 요청의 HTTP 200·D1 쿼리 3회·읽기 12행·쓰기 0행은 확인됐으며 미확인 항목은 CPU다. 2026-10-05 요청 ID의 전체 필드 검색과 Ray 필드 직접 조회를 다시 수행했지만 두 요청 모두 호출 로그·root span이 반환되지 않았다. 같은 조건으로 이미 확보한 root span은 정상 조회되어 조회 경로도 확인했다. 요청별 시각은 HTTP 원문에 저장하지 않았으므로 회차 전체 구간과 구분한다.

| 이전 회차 | CF-Ray             | HTTP 왕복(ms) | CPU    |
| --------- | ------------------ | ------------: | ------ |
| 1회차     | `a459099ccd1cfd14` |        303.24 | 미확인 |
| 2회차     | `a4590e8f096e135a` |        358.15 | 미확인 |

기존 560회 중 invocation 557개와 같은 요청의 root span 1개로 558건을 확인한 상태다. 성공 응답·SQL 시간·다른 요청의 CPU로 나머지 2건의 CPU를 추정하거나 10ms 미만으로 판정하지 않는다.

공식 root span의 `cloudflare.cpu_time_ms`는 해당 Worker 호출의 CPU(ms)다. 실제 조회 API에서는 `source.cpu_time_ms`로 반환되는 직렬화 형태를 확인했다. `wall_time_ms`·`durationMS`·HTTP 왕복 시간을 CPU로 대체하거나 자식 span의 시간을 합산하지 않는다. [공식 span 속성](https://developers.cloudflare.com/workers/observability/traces/spans-and-attributes/)

CPU 원문은 아래 두 출처를 각각 보관한다.

- invocation: 기존 `rayId`, `method`, `path`, `status`, `cpuMs`, `outcome`, `version`.
- root span: 위 필드와 `eventId`, `traceId`, `spanId`, `source: 'root-span'`, `workerName`, `handlerType: 'fetch'`, `trigger: 'http'`. 원문에 직접 있는 root 전용 CPU·handler·trigger 속성만 투영한다. 메타데이터와 원문의 trace/span ID, service·Ray와 `source.cloudflare` 및 `source.faas`의 Worker명·버전·Ray 일치, `source.name`과 HTTP 메서드 일치를 확인하고 URL에서 쿼리까지 보존한다. 요청 헤더·IP·원문 본문은 저장하지 않는다.

조회에는 `parameters`와 `filterCombination: 'and'`를 항상 지정한다. `queryId`는 임의 조회 식별자이며 조건 없이 저장된 쿼리를 재실행하는 용도로 사용하지 않는다. 해당 Worker·배포 버전·실행 전후 여유 시간 구간을 고정하고, invocation은 80건, root span은 40건씩 마지막 `$metadata.id`를 `offset`/`offsetDirection: 'next'`에 넣어 끝까지 수집한다. root span은 `$metadata.type=span`, `cpu_time_ms exists`, `cloudflare.handler_type=fetch`, `faas.trigger=http`와 배포 버전으로 제한한다. API의 반환 개수와 실제 배열 길이·행의 객체 형식이 일치하는지 확인하고 페이지별 개수·커서·`abr_level`을 별도 기록한다. [조회 API 계약](https://developers.cloudflare.com/api/resources/workers/subresources/observability/subresources/telemetry/methods/query/)

### 대조 도구 보완

`scripts/remote/cpu-evidence.ts`는 전체 HTTP 요청을 두 출처와 대조한다. invocation이 있으면 사용하되 같은 요청의 root span도 있으면 CPU를 포함한 모든 대조 필드가 같아야 한다. invocation이 없는 요청에만 검증된 root span을 사용한다. source별 CF-Ray 중복·root의 `(traceId, spanId)` 중복·HTTP 요청 중복, 잘못된 출처·Worker, 메서드·쿼리 경로·상태·버전·outcome 불일치, CPU 충돌·누락은 실패로 처리한다. 확인되지 않은 CPU를 0으로 바꾸거나 표본에서 빼지 않는다.

기존 세 인자의 CLI는 유지하고 선택적인 네 번째 인자에 root span 파일을 지정한다. 출력의 `sourceCounts`는 실제 채택한 출처별 요청 수이고 `crossChecked`는 두 출처를 모두 비교한 요청 수다. 두 출처가 있어도 요청은 한 번만 집계한다. 실패 시 성공 보고서를 새로 쓰지 않으므로 실행마다 고유한 출력 파일을 사용하고 종료 코드를 확인한다.

```bash
node scripts/summarize-remote-cpu.ts \
  .wrangler/remote/cpu-evidence-http.json \
  .wrangler/remote/cpu-evidence-invocations.json \
  .wrangler/remote/cpu-evidence-summary.json \
  .wrangler/remote/cpu-evidence-root-spans.json
```

Traces 속성은 beta 계약이므로 형태가 달라지면 정규화·검증을 갱신한다. 로그·추적 수집의 완전성을 설정만으로 보장하지 않고 매 측정의 실제 요청 수와 대조한다. [Tracing 제한](https://developers.cloudflare.com/workers/observability/traces/known-limitations/)

### 실제 수집에서 확인한 예외

root span을 80건씩 전달하자 Cloudflare API의 반환 개수는 총 280건이었지만 MCP 도구 출력에는 249개 객체와 잘림 안내 문자열 3개만 남았다. 형식 검사가 이를 거절했으며 해당 입력은 폐기 대상으로 따로 보존했다. 40건씩 다시 수집해 각 페이지의 배열 길이·객체 형식과 마지막 빈 페이지까지 확인한 뒤 280개 원문을 확보했다. 이 도구 출력 잘림을 이전 회차의 플랫폼 invocation 누락 원인으로 단정하지 않는다.

실제 root span 280개에서 `$metadata.id`가 다른 요청과 겹치는 행 7개도 확인했다. 같은 이벤트 ID를 직접 재조회하자 서로 다른 Ray·trace ID·span ID·경로의 두 기록이 반환됐다. 따라서 `eventId`를 전역 고유 키로 가정한 초기 대조 검사를 수정했다. `eventId`는 커서·조회 위치로 남기고, 원문과 메타데이터 양쪽에서 일치한 `(traceId, spanId)` 조합을 증거 식별자로 사용한다. 새로운 자료의 CF-Ray와 trace/span 조합은 각각 280개 모두 고유하며 출처별 CF-Ray 중복 거절도 유지한다.

### 2026-10-05 전체 대조 결과

앱 코드·배포·DB·sampling 설정을 바꾸지 않고 같은 Worker 버전 `5cb4d5f6-ff63-484f-866f-8304ca77db50`에서 동일한 4지점·400명·기준 80회 + 5분 동시 구간 200회를 실행했다. 전체 280회가 HTTP 200이었고 동시 구간은 294.349초에 완료됐다.

- invocation 로그 279개와 root fetch span 280개를 수집했다.
- 279개 요청은 두 출처의 CPU·메서드·쿼리 포함 경로·상태·결과·버전이 모두 일치했다.
- invocation이 없는 성남 키오스크 요청 1개는 같은 요청의 root span CPU 2ms로 확인했다.
- **CPU 증거 280/280건 대조가 통과했고, 이번 실행은 표시값 기준 모두 10ms 미만이다.** 최대 CPU는 6ms다.

| 경로               | 요청 / CPU 표본 | CPU 중앙/P95/최대(ms) | HTTP P95(ms) |
| ------------------ | --------------: | --------------------: | -----------: |
| 회원·상품 목록     |         20 / 20 |             3 / 4 / 5 |       140.32 |
| 키오스크 기준      |         20 / 20 |             2 / 3 / 3 |       124.75 |
| 이력 첫 페이지     |         20 / 20 |             3 / 4 / 5 |       160.21 |
| 이력 둘째 페이지   |         20 / 20 |             3 / 5 / 5 |       153.28 |
| 키오스크 동시 구간 |       200 / 200 |             2 / 4 / 6 |       475.54 |

SQL 1,060개·D1 읽기 23,109행·쓰기 0행이며 데이터·일일 예산은 4단계와 같다. 동시 구간 HTTP 최대는 3,516.76ms로, 모든 응답 지연이 짧다는 의미는 아니다. 이번 작업은 수집·대조만 보완했으므로 이전 회차와의 CPU 차이를 새 런타임 최적화의 효과라고 설명하지 않는다.

집계와 페이지 감사 결과는 [전체 대조 JSON](measurements/preview-cpu-evidence-2026-10-05.json)에 보관한다. 이전 560회 중 2건의 CPU는 여전히 미확인이며, 새 280회의 완료로 과거 불완전 보고서를 완전한 결과로 바꾸지 않는다. 기존 누락의 원인은 미확정이다.

대조 회귀 테스트 20개를 포함한 `npm run check` 전체(단위 247개·포맷·린트·타입·빌드·실제 로컬 Workers/D1 통합)를 통과했다. 기존 인증 사전 진단의 invocation-only 81건도 그대로 통과하고, 이전 회차들은 root 증거 한 건을 보완한 뒤에도 나머지 누락을 실패로 처리하는지 확인했다. 앱·조회 API 동작 변경은 없다.

#20의 가상 조회 CPU·D1 소비 및 오류 처리 측정 완료 기준을 충족했다. [구현 PR #21](https://github.com/ninezero90hy/bjj-member-manager/pull/21)에 변경·검증·제한을 연결하고 환경·지점 경계·키오스크 개인정보·스키마·화면·문서의 독립 diff 검토를 마쳤다. 당시 병합 전에는 #20을 열린 상태로 두었으며, 이후 [PR #21](https://github.com/ninezero90hy/bjj-member-manager/pull/21) 병합으로 [#20](https://github.com/ninezero90hy/bjj-member-manager/issues/20)이 종료됐다. 후속 관리자 Google 로그인·세션·D1 지점 권한은 [PR #22](https://github.com/ninezero90hy/bjj-member-manager/pull/22)를 따른다. 운영 인증·출석·회원권 쓰기를 포함한 CPU와 계정 전체 실제 운영 예산은 각 후속 이슈에서 다시 검증한다.
