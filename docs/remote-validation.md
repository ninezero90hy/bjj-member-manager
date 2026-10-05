# 원격 개발 환경 검증

## 범위와 재현

2026-10-05 사용자 요청으로 #20의 원격 조회 측정 → 무료 예산 비교 → 오류·Google 서명 검증 CPU 예비 측정을 순서대로 진행한다. 각 단계는 별도 커밋으로 남긴다. 운영 인증·출석 저장·회원권 변경 API의 완료를 뜻하지 않는다.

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

D1 메타데이터는 가상 표식·지점·회원 존재 확인을 포함한 모든 SELECT의 결과를 합산한다. 목록은 5개, 키오스크는 4개, 이력은 9개 SQL이다. 정상 개발 미리보기 응답에만 숫자 헤더 `X-Bjj-D1-Queries`, `X-Bjj-D1-Rows-Read`, `X-Bjj-D1-Rows-Written`, `X-Bjj-D1-Sql-Ms`를 추가한다. 실패 응답의 부분 합계를 전체 소비량이나 0으로 기록하지 않는다. SQL 시간 합계는 병렬 쿼리 누적 시간이며 CPU나 HTTP 지연이 아니다. 메타데이터는 쿼리 결과 기준이며 자동 재시도와 계정 전체 사용량은 별도 예산으로 구분한다. [D1 반환 객체](https://developers.cloudflare.com/d1/worker-api/return-object/)

CPU는 HTTP 타이머 대신 Cloudflare invocation log의 `cpuTimeMs`를 사용한다. 응답 CF-Ray·메서드·쿼리를 포함한 경로·응답 상태·실제 배포 버전을 일치시킨다. 정수 ms의 0은 표시 정밀도이며 CPU가 전혀 없다는 뜻이 아니다. [Workers CPU](https://developers.cloudflare.com/workers/platform/limits/#cpu-time), [로그 조회 API](https://developers.cloudflare.com/api/resources/workers/subresources/observability/subresources/telemetry/methods/query/)

원문은 Git 제외 경로의 `preview-http.json`, `preview-invocations.json`, `preview-cpu.json`에 남긴다. 로그 조회 시 `view=events`, `dry=true`, 측정 시각의 epoch ms 구간, `$metadata.service`, `$metadata.type=cf-worker-event`, `$workers.scriptVersion.id` 필터를 사용한다. 최대 2,000건 제한을 넘으면 커서 페이지를 모두 조회해야 한다. 로그에는 요청 헤더·IP가 포함될 수 있으므로 아래 필드만 추출한다.

```typescript
{
  ;(rayId, method, path, status, cpuMs, outcome, version)
}
```

```bash
node scripts/summarize-remote-cpu.ts
```

이 도구는 성공 응답마다 CPU 로그가 정확히 한 건인지 검사한다. 로그 누락·버전 불일치는 통과로 처리하지 않는다. 집계 결과만 저장소의 `docs/measurements`에 남긴다. 전체 기간의 GraphQL 집계나 Observability 조회의 `rows_read`를 이 시험의 CPU·업무 D1 읽기 수로 대신하지 않는다.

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

**CPU 최대 12ms는 Free의 HTTP 기준 10ms를 넘는다.** 이 실행에서 `exceededCpu` 없이 모두 `ok`였더라도 CPU 여유가 확보됐다는 판정은 하지 않는다. 한도 초과 실패가 발생하지 않은 것과 기준 아래라는 것은 별개다. 요청·D1 일일 예산 비교는 2단계에서 수행하며 운영 투입 전 해당 조회 경로의 CPU 개선·재측정이 필요하다. [Workers CPU 한도](https://developers.cloudflare.com/workers/platform/limits/#cpu-time)

집계 원문은 [조회 측정 JSON](measurements/preview-2026-10-05.json)에 보관했다. 원래 15명 fixture 보존·400명 구성·이력 두 페이지 회귀 테스트를 추가했고, `npm run check`(단위 189개·타입·포맷·린트·빌드·Workers/D1 통합)와 화면 E2E 14개를 통과했다. 이 결과는 운영 인증·출석 저장의 실측이 아니다.
