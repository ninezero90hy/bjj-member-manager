# 검증 기준과 결과 보고

## 문서의 기준

| 구분                               | 기준                                                                                                | 다른 문서의 역할                                                               |
| ---------------------------------- | --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| 회원권·휴회·환불·출석 등 업무 규칙 | [운영 명세](requirements.md)                                                                        | 실행 안내와 측정 문서는 해당 규칙을 링크한다.                                  |
| 저장 구조·권한 경계·API 계약       | [구조·API 계약](architecture.md)                                                                    | 도구별 안내는 설정·재현 방법을 설명한다.                                       |
| 착수·보류·완료·다음 작업           | [로드맵 이슈 #1](https://github.com/ninezero90hy/bjj-member-manager/issues/1)와 연결된 작업 이슈·PR | [로드맵 안내](roadmap.md)와 화면 기능 설명은 작업 관리 원본을 대신하지 않는다. |
| 작업 규칙·실행 방법                | [AGENTS.md](../AGENTS.md), [README](../README.md)                                                   | 이 문서는 변경 유형별 검사와 증거의 범위를 정의한다.                           |

날짜가 있는 측정 문서는 해당 회차의 환경·버전·결과·한계를 보존한다. 과거 실패나 누락을 최신 통과 결과로 덮어쓰지 않는다. 문서 불일치를 정리할 때 업무 규칙이나 기능 동작을 임의로 변경하지 않으며, 정책 변경이 필요하면 근거와 관련 이슈를 먼저 연결한다.

## 로컬 검사

코드·공유 도구·검사 설정 변경의 완료 검사는 `npm run check`다. 관련 검사를 먼저 실행할 수 있지만 해당 변경의 완료 시 전체 검사를 대체하지 않는다. 순수 문서·문구·국소 서식으로 실행 동작이 바뀌지 않으면 `npm run format:check`·`npm run lint:docs`와 최종 diff·실제 표시를 확인하고 단위·타입·빌드·E2E를 기계적으로 추가 실행하지 않는다. 실행 명령·API 계약·CI/설정이 바뀌는 문서는 순수 안내로 분류하지 않는다. 화면·조회 API에 영향을 주는 변경에는 `npm run test:e2e`도 실행한다. 사용자가 별도로 지정한 검사·범위가 있으면 해당 요청을 따른다. GitHub CI는 문서 변경에도 기존 전체 check/E2E를 실행하며, 간소화한 로컬 검사와 원격 결과를 구분해 보고한다.

| 기존 npm 명령                                                                        | 확인 범위                                                            | 제한                                                          |
| ------------------------------------------------------------------------------------ | -------------------------------------------------------------------- | ------------------------------------------------------------- |
| `npm run format:check`                                                               | Prettier 서식                                                        | 업무 규칙·책임 분리를 판단하지 않는다.                        |
| `npm run lint:docs`                                                                  | 변경 문서·변경된 대상을 가리키는 기존 Markdown의 로컬 파일/제목 링크 | 외부 URL·HTML 링크/비 Markdown 앵커는 검사하지 않는다.        |
| `npm run lint`                                                                       | Oxlint와 AST 스타일 검사                                             | 이름·상수 의미·주석 유용성은 diff 리뷰로 확인한다.            |
| `npm run test:pwa`                                                                   | 생성된 PWA manifest가 설정과 일치하는지 확인                         | 실제 기기 설치를 검증하지 않는다.                             |
| `npm run test:backup`                                                                | 격리 로컬 D1의 SQL 백업·복원과 업무 결과 대조                        | 원격 복구·운영 백업을 검증하지 않는다.                        |
| `npm run typecheck`                                                                  | Workers 타입 생성·TypeScript                                         | 외부 입력 검증과 실행 결과를 대신하지 않는다.                 |
| `npm test`                                                                           | Vitest 단위 테스트                                                   | 원격 Google 발급·Free CPU·계정 사용량을 검증하지 않는다.      |
| `npm run build`                                                                      | SPA 타입·번들·Worker dry-run                                         | 실제 배포·원격 D1 연결을 의미하지 않는다.                     |
| `npm run test:worker` · `npm run test:database`                                      | 로컬 Worker 조회·D1 마이그레이션·제약·가상 seed·롤백                 | 가상 개발/테스트 환경의 결과다.                               |
| `npm run test:admin-auth` · `npm run test:admin-management` · `npm run test:members` | 격리 로컬 D1의 인증·세션·승인·권한·회원 등록/검색/상세/이력·원자성   | 실제 Google 로그인이나 원격 성능의 근거가 아니다.             |
| `npm run test:auth:runtime` · `npm run test:auth:measurement`                        | 로컬 workerd HTTP·D1의 인증 경계·계측                                | RSA 테스트 검증·무효 토큰 경로와 실제 Google 검증을 구분한다. |
| `npm run test:e2e`                                                                   | Playwright의 화면·라우팅·조회·인증 상태 흐름                         | 실제 Google 로그인·운영 저장·원격 성능을 대신하지 않는다.     |

`npm run check`는 위 목록에서 E2E를 제외한 검사를 [package.json](../package.json)의 `check`를 실행 순서의 원본으로 삼아 실행한다. 실패하면 뒤 검사는 실행되지 않을 수 있으므로 검사별 결과를 구분한다. 로컬 D1·마이그레이션·E2E 환경은 [DB 개발 안내](database-development.md), 인증 검증 환경은 [관리자 인증 안내](admin-auth.md)를 따른다.

### 문서 링크 검사

`npm run lint:docs`는 기존 Prettier Markdown AST를 사용해 인라인·참조·이미지 링크의 저장소 내부 대상과 Markdown 제목 앵커를 확인한다. 코드 예제의 링크는 제외하고 한글·인라인 서식·중복 제목·인코딩된 경로/앵커를 처리한다. 대상 파일 삭제·이름 변경·제목 변경으로 영향을 받는 기존 문서의 링크도 검사하며, 변경과 무관한 기존 오류는 이번 변경의 오류로 집계하지 않는다.

로컬 비교는 `origin/main`과 HEAD의 공통 조상이며 원격 ref가 없는 저장소는 HEAD를 사용한다. committed·staged·unstaged·새 파일의 변경 경로를 모아 **현재 작업 파일**을 검사한다. index 내용이 작업 파일과 다르면 실제 다음 커밋 대상은 `review:prepare`의 staged 구역으로 별도 확인한다. 명시적 비교는 `npm run lint:docs -- --base <SHA 또는 ref>`를 사용한다. 오류는 파일·줄·링크와 함께 종료1로 보고하며 파일·Git·외부 서비스를 변경하지 않는다.

CI는 checkout의 `fetch-depth: 0`으로 기준 이력을 확보하고 `BJJ_DOCS_BASE`에 PR base SHA 또는 main push 이전 SHA를 전달한다. 첫 push의 0 SHA는 전체 tracked 문서를 선택한다. `npm run check`의 문서 검사 단계가 실패하면 job은 실패하며 원격 보호 설정의 병합 강제와는 구분한다. 외부 URL·raw HTML 링크·비 Markdown 대상의 앵커는 직접 확인 대상이다. 검사 대상이 없는 통과를 전체 문서/외부 링크 검증으로 확대하지 않는다.

## 기능 완료 후 점검과 재검증

기능 구현과 정리의 판단·범위는 [AGENTS.md의 기능 구현과 정리 원칙](../AGENTS.md#기능-구현과-정리-원칙)을 따른다. [규모별 리뷰 기준](agents/code-review.md)에 따라 자동 검사와 실제 동작의 증거를 별도 컨텍스트 `mattpocock-skills:code-review`에 최종 diff·요청과 함께 제공한다. `npm run review:prepare`로 고정 SHA·요구사항·미커밋/새 파일 자료를 생성할 수 있으며 이 명령의 성공은 리뷰 통과를 의미하지 않는다. reviewed HEAD·리뷰 원문·실행 및 미확인 기록은 [독립 리뷰 원문과 최종 상태 연결](agents/code-review.md#독립-리뷰-원문과-최종-상태의-연결)을 따른다. 확인된 문제와 필요한 작은 정리의 수정·재검증·최종 리뷰를 마친 뒤 다음 기능으로 진행한다.

정리가 있으면 중요한 동작과 회귀 위험에 맞는 기존 검사를 다시 실행한다. 동작을 유지하는 구조 정리에서는 기존 기대값을 유지하며, 테스트 변경이 필요하면 아래 [테스트 변경 기준](#테스트-변경-기준)에 따라 근거를 남긴다. 새 테스트는 중요한 동작이나 회귀 위험을 검증할 필요가 있을 때 추가한다.

## 실제 동작 검증

변경의 실제 결과는 기존 Codex·Playwright·로컬 D1 검사와 아래 절차로 확인한다. [OpenAI의 테스트·리뷰 권고](https://learn.chatgpt.com/guides/best-practices#improve-reliability-with-testing-and-review)를 참고하며, 기존 도구가 충분하므로 중복 검증 스킬을 만들지 않는다. 기존 도입 이력은 [워크플로 감사](agents/workflow-audit.md)에 남긴다. (공식 문서 2026-12-09 확인)

변경 전에 아래 내용을 관련 이슈·PR 또는 작업 보고에 정한다. 새 문서 양식을 매번 만들 필요는 없다.

| 항목 | 기록할 내용                                                                     |
| ---- | ------------------------------------------------------------------------------- |
| 대상 | 기준 SHA, 실제 미커밋 diff·새 파일, 확인할 구현과 사용자 진입 경로              |
| 준비 | 명령, 포트·환경·fixture, 준비 완료를 판정할 실제 응답·화면·프로세스             |
| 동작 | 입력·클릭·호출 순서와 명세의 기대 결과, 실패·빈 상태·경계 중 관련 사례          |
| 관찰 | 화면·HTTP 응답·출력·D1 저장/조회 중 필요한 실제 결과와 증거 경로                |
| 범위 | 가상 API 대역, 실제 로컬 HTTP/D1, 실제 Google/원격 중 실행한 범위와 미검증 항목 |
| 정리 | 직접 시작한 프로세스·임시 DB·브라우저 종료 방법, 증거를 보존할 위치             |

### 실행 준비와 격리

- Node 버전은 `.nvmrc`와 `package.json`, 패키지는 lockfile을 따른다. 새 환경은 `npm ci`와 `npm run test:e2e:install`로 준비한다. 수동 개발 실행은 [README](../README.md#실행)를 재사용한다.
- E2E는 `npm run test:e2e`로 실행한다. `scripts/start-e2e.ts`가 `.env.worker.example`과 `test` 설정으로 매번 새 임시 D1을 마이그레이션·시드한다. `.env`·`.dev.vars`·기존 개발 DB를 사용하지 않으며 운영 자료·실제 계정이 필요하지 않다.
- Playwright가 설정 URL의 HTTP 응답을 기다린 뒤 각 검사가 예상 fixture·화면·응답을 확인한다. `reuseExistingServer: false`와 `--strictPort`를 유지한다. 포트가 사용 중이면 기존 서버를 종료하거나 재사용하지 않고 `BJJ_E2E_PORT=5175 npm run test:e2e`처럼 빈 포트를 지정한다. 서버와 브라우저는 `scripts/e2e-environment.ts`에서 검증한 같은 포트를 사용한다. 로컬에서 `lsof -nP -iTCP:5175 -sTCP:LISTEN`으로 소유 프로세스를 확인할 수 있다.
- 불일치가 보이면 먼저 현재 URL·포트·환경·fixture·프로세스를 대조한다. 오래된 화면·다른 서버의 응답을 현재 수정본 증거로 쓰지 않는다. 준비 실패는 동작 실패와 구분해 기록한다.

[#139의 조회 지연](https://github.com/ninezero90hy/bjj-member-manager/issues/139)을 조사할 때 `BJJ_E2E_REQUEST_DIAGNOSTICS=1 npm run test:e2e -- --fail-on-flaky-tests`를 실행한다. 기본값은 꺼짐이다. 결과 폴더(기본 `test-results/`, 변경 시 `--output`)의 `request-diagnostics/`에 `browser-*.jsonl`과 `server.jsonl`이 생긴다. `requestId`로 묶고 `wallMs`로 계층 사이를 밀리초 단위로 대조하며 `monotonicMs`로 같은 계층의 경과를 읽는다. `browser.dispatch`는 Playwright가 요청 시작을 관찰한 시각이고 `browser.send`와 `browser.headers`는 Chromium에서 가능한 경우 받은 네트워크 시각이다. `browser.failed`, `vite.close`, `workerd.enter`는 응답 전에 중단된 구간을 보여준다. 인증 설정·미리보기 회원·이력의 자격 증명 없는 GET에는 브라우저 ID를 전송한다. 그 밖의 요청은 Vite 응답이 온 경우 `browser.link`의 `browserRequestId`로 브라우저 시작 기록을 조인한다. 브라우저 대역으로 끝난 요청과 응답 없이 중단된 일부 요청은 브라우저 기록만 조회할 수 있다. 로그 필드는 경로 유형·상태·시각과 요청 ID로 제한한다. 파일마다 브라우저 16 MiB, 서버 32 MiB에 도달하면 `log.limit`를 남긴다. Chromium 라우팅의 HTTP 캐시 비활성화로 진단 실행의 소요 시간이 달라질 수 있다. 동시 실행에는 다른 포트와 `--output` 경로를 사용한다.

### 현재 기능의 검증 경로

| 구현/진입 경로                                                                           | 기존 실행                                                                                        | 동작과 관찰 결과                                                                                       | 증거·검증 범위                                                                                                                        |
| ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------- |
| 회원 상세 `/admin/suwon/members/:id` → 회원 정보                                         | `npm run test:e2e -- --grep '브라우저 시간대와 회원 변경 시각'`                                  | 탭 클릭 후 한국 시각, ISO `dateTime`·등록일·메모 원문 보존                                             | 실제 브라우저·합성 API 응답; 저장·Google 인증 증거는 아님                                                                             |
| 미리보기 회원 이력 `/admin/suwon/members/fixture-suwon-cancelled-pause` → `/kiosk/suwon` | `npm run test:e2e -- --grep '취소된 휴회의 원문'`                                                | 실제 이력 HTTP 200/no-store·ISO 구매 원문, 한국 시각·기간·휴회 취소 이력 확인 후 `1011` 입력·회원 확인 | 실제 로컬 Worker/D1 읽기·브라우저 화면; API 응답 첨부·화면 캡처, 출석 쓰기는 하지 않음                                                |
| 기본설정 `/admin/suwon/settings` → 상품/출석 태블릿                                      | `npm run test:e2e -- tests/e2e/settings-workspace.spec.ts tests/e2e/settings-credential.spec.ts` | 작업 창 열기·입력/닫기 후 재열기 기본값, 미확정 저장 재확인, 최근 사용의 한국 시각                     | 합성 API 응답을 사용한 실제 화면·초안·포커스 검사; 실제 저장은 아래 통합 검사와 구분                                                  |
| 인증 회원→구매→기기→출석→휴회→해제                                                       | `npm run test:members`                                                                           | 실제 격리 D1 변경·원문 보존·새 출석 거절·동일 키 결과·기기 해제 확인                                   | 로컬 CLI의 종료 코드와 단계 결과, 실제 D1/라우터·workerd 검사; [업무 흐름](operational-validation.md#같은-회원의-로컬-업무-흐름) 참조 |
| SQL 전체 백업·복구                                                                       | `npm run test:backup`                                                                            | 원본과 새 DB 스키마·행 해시·업무 이력·복구 후 접근/출석 대조                                           | 새 임시 D1과 실제 SQL 내보내기/가져오기; [복구 절차](database-backup-recovery.md) 참조                                                |

변경된 기능의 경로가 이 표에 없거나 바뀌면 해당 업무 문서·기존 검사를 먼저 찾아 보완한다. 표의 대표 경로만 실행한 것을 전체 기능 검증으로 보고하지 않는다. API·CLI 변경은 실제 호출·명령과 저장 결과/종료 코드로 검증하며, 빌드·대역 응답만으로 영구 저장을 확인했다고 표시하지 않는다.

### 대표 절차 실행과 증거

```sh
BJJ_E2E_PORT=5175 npm run test:e2e -- --grep '브라우저 시간대와 회원 변경 시각|취소된 휴회의 원문' --trace on --output .wrangler/diagnostics/verification-example
```

이 절차는 합성 API의 날짜 경계와 실제 로컬 D1의 미리보기 이력→키오스크 읽기 흐름을 함께 실행한다. 성공 화면·실제 이력 응답 첨부와 클릭/응답/DOM의 trace를 위 폴더에 남긴다. API 합성 결과는 실제 저장 증거에 섞지 않는다. `npx playwright show-trace <trace.zip의 실제 경로>`로 동작 전후를 읽고 생성된 PNG·JSON을 직접 확인한다. 경로·기준 SHA·명령·기대/실제 결과·미검증 범위를 보고한다. 이 대표 실행은 절차가 동작하는지 확인할 뿐 `npm run check`와 전체 `npm run test:e2e`를 대체하지 않는다.

기본 전체 E2E 결과는 기존 `test-results/`와 실패 artifact를 사용한다. 별도 대표 증거는 Git 제외 `.wrangler/diagnostics/`에 두어 다음 전체 E2E의 결과 폴더 초기화와 구분한다. 동일 증거 경로를 다시 사용하면 이전 결과가 대체되므로 보존이 필요하면 회차별 경로를 지정한다. 콘솔은 기존 도구·Actions 로그를 사용하며 별도 로그 저장 체계를 추가하지 않는다.

### 2026-10-11 절차 확인 기록

기준 HEAD는 `3e292bdc2d81f82a30ad56ef84e4d16f83cf8871`이며 이번 검증 환경·지침의 미커밋 변경과 새 파일을 포함해 실행했다. 대표 명령의 출력 경로는 `.wrangler/diagnostics/pstack-2026-10-11/browser`로 지정했다. 실제 D1 이력 응답의 HTTP 200·no-store·구매 ISO 원문과 한국 시각 표시, `1011` 키오스크 조회가 통과했다. 별도 LA 시간대 화면 검사도 원문·등록일·메모를 보존했다. PNG·trace와 응답 첨부를 확인했고 JSON 첨부를 같은 증거 폴더에 추출했다.

| 실행                                              | 결과                                                                                                |
| ------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| 대표 E2E 위 명령                                  | 2개 통과; 합성 API 화면과 실제 로컬 D1 읽기를 구분                                                  |
| `npm run check`                                   | 성공; 단위 1,088개와 실제 로컬 D1 업무·SQL 백업/복구 포함                                           |
| `BJJ_E2E_PORT=5175 npm run test:e2e`              | 전체 130개 통과                                                                                     |
| `BJJ_E2E_PORT=invalid npm run test:e2e -- --list` | 예상 거절, 종료 코드 1; 서버 시작 전 포트 오류                                                      |
| 메모리에서 테스트 날짜 누락·UTC 포맷 변조         | 필수 `TEST_TODAY` 누락은 TS1360, 잘못된 UTC 결과는 assertion 실패; 정상 구현 통과, 작업 파일 무변경 |

`guards.json`에 음성 검증 결과를, `cleanup-before.json`·`cleanup-during-full.json`·`cleanup-after.json`에 정리 전후를 남겼다. 별도 서버 PID 64270과 임시 `bjj-e2e-lVCBZ7`가 종료·삭제됐고 기존 개발 서버 PID 17314와 대표 증거는 보존됐다. 규칙 준수·요청 충족의 별도 컨텍스트 리뷰에서 확정된 지적은 없었다.

[기존 CI 38074109409](https://github.com/ninezero90hy/bjj-member-manager/actions/runs/38074109409)의 위 HEAD에서는 고정된 테스트 날짜가 환경에 누락돼 휴회 기대값과 실제 날짜가 달랐다. 이번 필수 테스트 환경과 응답 날짜 검사는 그 원인을 해결했으며 업무 규칙은 바꾸지 않았다. 이번 초기 검사에서 E2E의 브라우저 서비스 import로 NodeNext 타입 검사가 실패한 문제도 앱 의존성 대신 실제 응답의 literal 계약 값을 검사하도록 수정하고 전체 검사를 다시 통과했다. 실제 Google 로그인·원격 Worker·실물 태블릿은 이 회차에서 실행하지 않았다. 푸시 이후 수정본 CI는 해당 SHA의 실행 결과를 별도로 확인한다.

### 종료와 정리

Playwright 종료·SIGINT는 자신이 시작한 서버에 SIGTERM을 전달한다. `start-e2e.ts`는 자식 프로세스 종료와 D1 연결 해제 뒤 생성한 임시 `bjj-e2e-*` 폴더만 정리한다. 수동 시작은 해당 터미널의 Ctrl-C 또는 기록한 PID로 종료한다. 프로세스 이름으로 일괄 종료하거나 개발 DB·타인의 프로세스를 지우지 않는다. 실행 포트의 종료, 기존 개발 서버의 유지, 증거 파일의 잔존을 직접 확인한다. 강제 종료로 정리가 완료되지 않았으면 해당 실행의 PID·임시 경로를 확인한 뒤 그 범위만 정리하고 결과를 보고한다.

## 반복 오류의 재발 방지

반복된 피드백은 근거 없이 새 규칙 문구를 늘리는 대신 기존 강제 수단에 연결한다. [OpenAI의 반복 피드백 반영 안내](https://learn.chatgpt.com/docs/customization/overview#when-to-update-agentsmd)를 참고한다. 기존 도입 이력은 [워크플로 감사](agents/workflow-audit.md)에 남긴다. (공식 문서 2026-12-09 확인)

1. 과거 수정·실패·리뷰 위치와 실제 오류 입력을 확인하고 단발성인지 반복인지 구분한다.
2. 현재 범위의 작은 구조 변경으로 원인을 제거할 수 있는지 먼저 본다. 타입 제약·경계 검사·기존 린트·실제 동작 테스트 중 적절한 수단을 선택한다.
3. 오류 사례에서 검사 실패와 정상 구현에서 통과를 직접 확인한다. 변경 파일을 무작정 덮어쓰지 않고 메모리 입력·임시 격리 복사본 등으로 실패를 재현한다. 전체 검사도 별도로 수행한다.
4. 널리 남아 있는 문제는 새 변경에서 증가하지 않는 범위를 명시하고 개선 후보를 기존 이슈 방식으로 기록한다. 확인되지 않은 오류의 일괄 수정·검사 제외·새 추상화는 하지 않는다.

확인된 사례는 아래와 같다. 결과 기록은 해당 실행의 SHA와 현재 미커밋 변경 포함 여부를 함께 남긴다.

| 반복 사례/근거                                                                                                                                                                                | 원인 제거와 자동 검사                                                                                                                                                                                                       | 실패 재현과 정상 판정                                                                                                                                                    |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 휴회 통합 검사의 `active !== paused`: 로컬 반복 실패와 [기존 CI](https://github.com/ninezero90hy/bjj-member-manager/actions/runs/38074109409), SHA `3e292bdc2d81f82a30ad56ef84e4d16f83cf8871` | 고정 `TODAY` 누락으로 실제 날짜를 섞었다. `WorkflowTestEnvironment`의 필수 `TEST_TODAY`와 선택 응답 날짜 assertion을 추가하고 기존 휴회·거절·보존 검사는 유지한다. `typecheck`·`test:members`는 기존 `check`·CI에 포함된다. | 값 누락 시 타입 실패, 실제 선택 날짜 불일치 시 통합 검사 실패; 정상 환경에서 실제 D1 업무 흐름 통과를 확인한다.                                                          |
| 최근 ISO 원문·서로 다른 시각 표기                                                                                                                                                             | 기존 `src/domain/dateTime.ts`와 단위/E2E 한국 시간 경계 검사를 재사용한다. 앱 구조와 날짜 전용 계약은 변경하지 않는다.                                                                                                      | UTC 포맷터의 오류 결과가 기존 한국 시간 기대값과 다른지 확인하고, 정상 함수·실제 화면으로 통과를 재확인한다.                                                             |
| E2E 기본 포트와 기존 개발 서버 충돌                                                                                                                                                           | 같은 검증 함수로 서버/브라우저의 `BJJ_E2E_PORT`를 일치시킨다. 점유 포트 거절과 새 임시 D1 격리는 유지한다.                                                                                                                  | 잘못된 포트의 함수·CLI 시작 실패와 정상 별도 포트의 실제 대표/전체 E2E, 종료 후 기존 서버 보존을 확인한다.                                                               |
| 가상 키오스크 POST의 `read ECONNRESET` ([#133](https://github.com/ninezero90hy/bjj-member-manager/issues/133))                                                                                | 브라우저 검증 전에 직접 실행하는 가상 GET 두 건에만 `Connection: close`를 보낸다. Playwright가 Vite의 유휴 종료 시점에 앞선 GET 소켓을 POST에 다시 쓰는 경합을 없앤다.                                                      | 같은 로컬 Vite·시드 D1에서 유휴 종료 경계의 재사용과 POST 미도착을 재현했다. 기존 E2E는 두 GET의 HTTP 연결 종료 응답과 기존 조회·새로고침·개인 필드·no-store를 확인한다. |
| 수정키로 연 새 탭의 `page` 이벤트 미수신 ([#135](https://github.com/ninezero90hy/bjj-member-manager/issues/135))                                                                              | 새 탭 첫 문서의 가로채기와 응답 gate를 제거한다. 실제 test 서버의 응답으로 해당 URL을 열고 회원 관리 화면을 표시해야 통과한다.                                                                                              | CI trace에서 수정키·기본 동작 허용·새 문서 요청·대역 응답까지 확인한 뒤 페이지 대기에서 실패했다. 기존 원래 탭·세션·조회 검증과 실제 새 탭 URL을 유지한다.               |
| 열린 모바일 메뉴의 회원 링크 탐색 타임아웃 ([#137](https://github.com/ninezero90hy/bjj-member-manager/issues/137))                                                                            | 최초 도장 현황 화면이 표시된 뒤 메뉴를 연다. 기존 단일 터치 검사의 준비 조건을 낮은 화면 서랍·총관리자 터치 좌표·이미 수신한 이동 검사에도 적용한다.                                                                        | 현황 응답을 보류한 실제 브라우저에서 320·390px 임시 메뉴와 링크가 첫 라우트 확정 때 제거됨을 재현했다. 실제 현황에서 기존 좌표·단일 터치·인증 대기·이동 검사를 유지한다. |

정리 전 검사 성공을 정리 후 결과로 보고하지 않는다. 최종 변경 상태에서 위 변경 유형에 필요한 완료 검사를 수행하며, 정리 중 실행한 관련 검사로 전체 완료 검사를 대체하지 않는다. 정리할 근거가 없으면 추가 변경 없이 그 판단을 완료 보고에 남긴다.

## 변경 유형별 검사와 별도 원격 검증

| 변경 유형                         | 필요한 로컬 검사                                                                                                       | 별도 원격 검증이 필요한 경우와 기존 도구                                                                                                                                                                                                                                          |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 안내 문서·서식                    | `npm run format:check`·`npm run lint:docs`·최종 diff/표시 확인; 실행 계약·설정이나 화면·API 영향은 해당 코드 검사 적용 | 문서 변경만으로 원격 배포·DB 쓰기를 실행하지 않는다. 기존 측정은 해당 회차로 인용한다.                                                                                                                                                                                            |
| CI·검사 설정·실행 환경            | `npm run check`와 `npm run test:e2e`                                                                                   | 푸시 후 수정 내용을 포함한 GitHub CI의 SHA·실행 링크·단계 결과를 확인한다. 실제 Worker 배포는 별도 범위다.                                                                                                                                                                        |
| 회원권 날짜·휴회·출석 순수 계산   | `npm run check`, 화면/조회 결과에 영향을 주면 `npm run test:e2e`                                                       | 운영 API에 연결하는 작업에서는 해당 API의 원격 검증이 추가로 필요하다. 현재 미구현 업무 저장을 가상 조회 도구로 검증했다고 표시하지 않는다.                                                                                                                                       |
| 화면·라우팅·조회 서비스           | `npm run check`와 `npm run test:e2e`                                                                                   | 원격 조회 변경을 배포한 경우 `test:worker:remote`·`test:preview:remote`로 대상 개발 Worker의 응답을 확인하고 CPU·D1 증거를 별도로 대조한다.                                                                                                                                       |
| Worker 조회·D1 스키마·repository  | `npm run check`와 `npm run test:e2e`                                                                                   | 별도 개발 DB의 마이그레이션·제약·기존 자료 보존을 확인한다. `build:worker:remote`는 dry-run이며, `test:worker:remote`·`test:preview:remote`는 실제 원격 응답 검증이다. [가상 조회 절차](remote-validation.md)를 따른다.                                                           |
| Google 인증·세션·관리자·지점 권한 | `npm run check`와 `npm run test:e2e`                                                                                   | 승인된 실제 Google 브라우저 흐름과 임시 가상 계정의 `test:admin-access:remote`·`test:admin-session:remote`를 구분한다. 세션 교체·로그아웃·권한 해제와 실제 로그인 CPU·D1을 확인한다. [접근 검증](admin-access-validation.md), [Google 실측](google-auth-measurement.md)을 따른다. |
| 성능·계측·무료 예산               | `npm run check`; 화면/조회 API 영향 시 `npm run test:e2e`                                                              | 같은 데이터·기간·배포 조건의 HTTP·invocation/root CPU·D1을 대조한다. `report:google-auth:remote`는 수집 파일의 대조, `budget:free`·`budget:google-auth:free`는 가정 예산 계산이다. 이 명령들은 새 원격 실측을 수행하지 않는다.                                                    |

원격 명령은 모두 `npm run <명령>` 형식이다. `test:auth:remote`는 별도 개발 probe의 합성 서명·공개키 사전 진단으로, 실제 Google 로그인 전체 경로를 대신하지 않는다. 가상 계정·해시 세션의 준비도 실제 Google 발급 증거가 아니다.

원격 배포·DB 준비·세션 폐기·권한 변경은 대상과 실행 범위가 확정된 작업에서만 수행한다. 위 표는 원격 작업의 자동 실행 허가가 아니다. CI·문서만 정리하는 작업에서는 Cloudflare 배포·원격 DB 변경·성능 재측정을 실행하지 않는다. 실제 자격 증명·회원 자료를 테스트 fixture·콘솔·artifact에 추가하지 않는다.

Google CPU의 최신 실제 회차는 [CPU 개선·전체 대조](google-auth-cpu-improvement.md)를 따른다. `report:google-auth:remote`의 `--tail-invocations`는 live TraceItem을 저장 invocation·root와 별도 출처로 대조하고, `--d1-spans`는 모든 HTTP의 D1 헤더와 연결 span 카운터를 확인한다. `--require-cache-lifecycle`는 같은 캐시의 실제 초기·반복·TTL 갱신을 요구한다. 회차 간 누락을 채우거나 SQL·wall 시간을 CPU로 쓰지 않는다. 대조 명령 성공·로컬 검사 성공과 무료 CPU·TTL 통과를 각각 보고한다.

## 테스트 변경 기준

- 기대값을 바꾸면 변경한 명세·API 계약·이슈 또는 확인된 기존 오류를 근거로 남긴다. 변경 전후의 의미와 영향 범위를 테스트 또는 PR 설명에서 확인할 수 있어야 한다.
- 버그를 수정하면 해당 오류를 재현하는 회귀 테스트를 추가하고 수정 전 실패·수정 후 결과를 연결한다. 테스트는 같은 오류가 다시 생겼을 때 실패해야 한다.
- 단순 통과를 위한 assertion 완화, 테스트 삭제·skip, 검사 제외나 전체 규칙 해제는 금지한다. 필요한 국소 예외는 AGENTS.md에 따라 이유와 범위를 명시하며 실패를 숨기는 용도로 쓰지 않는다.
- 기존 업무 규칙과 구현이 다르면 편한 쪽으로 기대값만 맞추지 않는다. 권위 문서·실제 원인을 확인하고 기능 변경과 리팩토링을 분리한다.

## GitHub CI와 실패 증거

[check.yml](../.github/workflows/check.yml)의 워크플로 이름은 `Code checks`, 필수 최종 검사 이름은 `check`다. `pull_request`와 `main` push에서 `validation`이 `npm ci` → `npm run check`(변경 문서 링크 검사 포함), 독립적인 두 병렬 job `e2e (1/2)`와 `e2e (2/2)`가 각각 버전·digest를 고정한 공식 Playwright Linux 이미지에서 `npm ci` → `npm run test:e2e -- --fail-on-flaky-tests --shard=N/2`를 실행한다. 이미지는 headless Chromium과 OS 의존성을 포함한다. lockfile의 Playwright 버전을 갱신할 때 두 shard의 이미지 버전과 digest도 함께 갱신한다. `N`은 1 또는 2다. 한 shard가 실패해도 나머지 shard는 계속 실행한다. job 제한은 validation 40분, E2E 각 shard와 최종 check 15분이다. 테스트별 timeout·대상·workers·재시도는 유지한다. 원격 Cloudflare 검증은 이 CI에 포함되지 않는다.

종합 `check`는 `needs`로 `validation`과 두 E2E job을 기다리고 `always()`로 실행한다. [결과 집계 도구](../scripts/verify-ci-results.ts)는 세 job의 `needs.<job>.result`를 각각 받아 모두 `success`일 때 통과한다. 실패·취소·skip·누락은 실패 처리한다. [집계 테스트](../scripts/verify-ci-results.test.ts)에서 각 상태의 종료 코드를 확인한다. 도구는 외부 명령·API를 실행하지 않는다. workflow 전체가 취소되면 종합 검사가 실행되지 않을 수도 있으며 성공으로 해석하지 않는다.

2026-10-14 [PR #59의 최초 실행](https://github.com/ninezero90hy/bjj-member-manager/actions/runs/38543499268)은 전체 check 4분 25초와 Chromium 설치가 성공한 뒤 E2E 157개가 통과하던 중 단일 job의 15분 제한으로 취소됐다. 로그상 assertion 실패·재시도는 없고 전체 E2E 통과는 미확인이다. 두 검사를 분리해 합산 시간 제한 문제를 해소하며 제한 증가·검사 축소로 실패를 숨기지 않는다. 이 최초 취소와 수정본 CI 결과를 구분한다.

CI의 재시도 1회는 실패 진단을 위해 유지한다. 최초 실패 후 재시도에서 통과한 flaky 테스트도 `--fail-on-flaky-tests`로 E2E 단계를 실패시켜 기존 실패 artifact 업로드 대상으로 남긴다. 로컬 기본 재시도는 0회다. CI와 같은 판정은 `CI=true npm run test:e2e -- --fail-on-flaky-tests`로 확인하며 재시도 통과를 정상 통과로 보고하지 않는다. 이는 검사 job의 실패 판정이며 브랜치 보호에 의한 병합 차단을 뜻하지 않는다.

E2E shard가 실패하면 `actions/upload-artifact@v7.0.1`로 해당 job의 `test-results/`를 각각 `test-results-e2e-1`, `test-results-e2e-2` artifact에 업로드한다. 조건은 `if: failure()`, 보관은 7일, 파일이 없으면 `if-no-files-found: warn`이다. 현재 Playwright 설정의 실패 trace·스크린샷을 활용하며 별도 콘솔 로그 파일·리포터는 추가하지 않는다. E2E job의 이미지 준비나 의존성 설치가 테스트보다 먼저 실패하면 결과 파일이 없을 수 있다. validation만 실패하고 E2E가 통과한 경우에는 실패한 Playwright artifact를 생성하지 않는다. 원인은 기존 Actions 단계 콘솔에서 확인하고, artifact 없음의 경고를 원래 실패의 통과로 해석하지 않는다. 성공 실행에서는 이 단계가 건너뛰어지므로 실패 업로드 자체의 실행 증거와 구분한다. [공식 artifact 동작](https://github.com/actions/upload-artifact)

[PR #138의 첫 실행](https://github.com/ninezero90hy/bjj-member-manager/actions/runs/46995027763/attempts/1)은 Ubuntu 미러의 OS 의존성 다운로드에 11분 41초가 걸렸고 E2E 2/2가 기존 잡 제한으로 취소됐다. 두 shard가 고정한 이미지에 브라우저와 OS 의존성을 함께 포함해 실행마다 수행하던 Ubuntu 미러 다운로드를 제거한다. 관련 E2E 결과와 함께 이미지 준비·검사 완료를 확인한다.

job 취소·시간 제한으로 실행 자체가 끝나면 artifact 단계도 실행되지 않을 수 있다. `if: failure()`를 취소 이후의 업로드 보장으로 설명하지 않는다.

로컬 검증과 GitHub CI 검증은 별도로 보고한다. PR 실행에서는 브랜치 HEAD와 GitHub가 생성한 merge commit을 구분하고, 수정 내용이 포함됐는지 확인한 실행만 수정본 CI로 기록한다. 과거 다른 SHA의 성공을 현재 변경의 CI 성공으로 쓰지 않는다. 실행을 찾지 못하거나 완료 결과를 확인하지 못하면 **수정본 CI 미확인**으로 표시하고, 확인된 단계·미완료 단계를 함께 적는다.

### 이번 수정 전의 기존 CI 확인 기록

2026-10-07 조회한 [기존 실행 37341425009](https://github.com/ninezero90hy/bjj-member-manager/actions/runs/37341425009)의 SHA는 `f2deee6da75457c2c53e9ce515205b45382991b0`이며 결론은 `cancelled`다. `npm ci`·`npm run check`는 성공했지만 `npx playwright install --with-deps chromium` 단계에서 job의 기존 15분 시간 제한에 도달해 취소됐고 E2E는 건너뛰었다. 콘솔에는 OS 의존성 다운로드 진행이 남아 있으나 정지 원인은 확정하지 않는다. 이 회차에 새 artifact 단계는 없었다.

직전 [성공 실행 37330707603](https://github.com/ninezero90hy/bjj-member-manager/actions/runs/37330707603)의 SHA `b91fa67c07ebba772ecb0fefbf50a9c9f8f51908`과 취소된 SHA의 `check.yml` Git blob은 동일하다. 이번 문서·artifact 변경 이전부터 발생한 환경 준비 시간 초과이며 코드 검사 실패로 기록하지 않는다. 기존 SHA의 E2E나 이번 수정본 CI가 통과했다는 근거로도 쓰지 않는다. 검사 흐름과 시간 제한은 이번 작업에서 변경하지 않는다.

## main 보호 설정과 필수 검사

보호 설정은 조회 결과와 수동 설정 안내를 구분한다. 아래 확인 기록은 설정을 변경한 결과가 아니다. 필요한 실제 필수 검사 이름은 **`check`**이며 `Code checks`는 워크플로 표시 이름이다. `npm run check`·`npm run test:e2e`는 job 안의 단계이므로 별도의 required status check 이름으로 등록하지 않는다.

2026-10-07 `ninezero90hy/bjj-member-manager`를 읽기 전용으로 조회했다. `main` branch API는 `protected: false`, classic protection API는 404 `Branch not protected`, 상위 규칙을 포함한 rulesets API와 `main` effective rules API는 각각 빈 배열이었다. 조회 권한은 ADMIN이며 권한 거절이 없었으므로 현재 main 보호와 필수 검사 강제가 없는 것으로 확인했다. 설정은 변경하지 않았다. 앞으로 조회가 거절되면 `미확인`으로 기록하며 404 하나만으로 보호 없음이나 권한 부족을 추정하지 않는다.

| 조회 대상             | REST API 경로 (`repos/ninezero90hy/bjj-member-manager/` 뒤)   | 확인 결과                    |
| --------------------- | ------------------------------------------------------------- | ---------------------------- |
| main 상태             | `branches/main`                                               | 200, 보호 꺼짐               |
| classic 보호          | `branches/main/protection`                                    | 404, `Branch not protected`  |
| rulesets              | `rulesets?includes_parents=true`                              | 200, 빈 배열                 |
| 적용되는 branch rules | `rules/branches/main`                                         | 200, 빈 배열                 |
| 실제 검사 이름        | `commits/f2deee6da75457c2c53e9ce515205b45382991b0/check-runs` | `check`, 앱 `github-actions` |

관리자는 저장소 **Settings → Branches → Branch protection rules**에서 `main` 규칙을 확인하거나 추가하고, **Require status checks to pass before merging**에서 GitHub Actions의 `check`를 선택해 저장한다. **Require branches to be up to date before merging**을 적용할지는 팀 운영 정책으로 결정한다. 이미 ruleset을 사용하면 **Settings → Rules → Rulesets**의 `main` 대상 규칙에서 동일 검사를 선택하고 기존 규칙과 겹치는 조건도 확인한다. 검색 결과가 없으면 최근 `check` 실행을 먼저 확인한다. 이번 작업에서는 저장·보호 설정·리뷰 요구·플랜을 변경하지 않는다. [공식 보호 설정 절차](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-protected-branches/managing-a-branch-protection-rule), [검사 이름과 조건](https://docs.github.com/en/pull-requests/how-tos/merge-and-close-pull-requests/troubleshooting-required-status-checks)

### 2026-10-12 재조회: 현재 보호 상태와 조회 제한

기존 2026-10-07 기록은 당시 결과로 보존한다. 현재 `branches/main`은 200·`protected: false`, 저장소 권한 조회는 ADMIN이다. classic protection·상위 rulesets·effective rules 조회는 모두 403이며 응답은 비공개 저장소의 해당 기능 사용에 GitHub Pro 또는 공개 전환이 필요하다고 안내한다. 상세 보호 설정과 우회 정책은 확인 불가이며, 현재 조회로 필수 검사에 의한 병합 차단이 강제된다고 확인할 수 없다. 권한·공개 여부·플랜·보호 설정은 변경하지 않았다.

남은 관리자 작업은 현재 플랜에서 비공개 보호 규칙을 사용할 수 있는지 확인한 후 위 설정 절차로 `main` 대상 **Require a pull request before merging** 및 **Require status checks → GitHub Actions / check**를 지정하고 실제 실패 PR에서 병합 거절을 확인하는 것이다. 직접 push·관리자 우회도 팀 정책에 따라 제한해야 강제가 유지된다. PR 템플릿·독립 리뷰 문서·CI job의 존재만으로 이 외부 설정을 대체하지 않는다. 자동 병합·배포는 이번 보완 범위에 포함하지 않는다.

## 완료 보고

- 구현한 기능과 중요한 동작, 또는 기능 변경 없이 수행한 작업의 목적.
- 점검에서 발견한 변경의 어려움과 구체적인 코드 위치, 수행한 정리와 동작 유지 검증. 정리가 불필요했다면 그 이유를 적고, 별도 작업으로 남긴 문제도 구분한다.
- 변경 파일과 목적, 작업 브랜치·전체 HEAD SHA, 검사 시 미커밋 변경 포함 여부와 최종 작업 트리 상태.
- 로컬 `npm run check`·`npm run test:e2e` 및 별도 검사의 **성공·실패·미실행**. 연쇄 실행이 중단되면 뒤 검사도 미실행으로 남긴다.
- 기존 실패의 SHA·실행 링크·원인과 이번 변경의 관련성. 실패를 이번 수정으로 해결했다고 추정하지 않는다.
- GitHub CI의 SHA·실행 링크·완료 상태·단계별 결과 또는 **수정본 CI 미확인**. 실패 artifact의 실제 업로드/건너뛰기/파일 없음도 구분한다.
- 보호 설정의 조회 성공·미확인 항목, 실제 required check 이름과 남은 수동 설정. 로컬 테스트·CI 성공을 원격 무료 한도·운영 준비 완료로 확대하지 않는다.

## 백업·복구 검증

[#74 금액 제거](money-removal.md)는 구 스키마/가상 SQL → 최신 마이그레이션에서 네 금액 열과 snapshot/감사 금액 경로 부재, 비금전 구매·결제 수단/메모·관계·환불/기간/출석 보존을 대조한다. 신규 저장 결과 혼합 후 전체 SQL 복원도 검증한다. 구 `price`/`amount` 요청의 422 거절은 현재 권한·CSRF와 미확정 키 잠금 보호를 유지해야 한다. 개월권 선택과 금액 없는 결제 기록은 유지한다. 원격 DB·과거 백업/Time Travel 정화·배포는 로컬 통과로 대체하지 않는다.

`npm run test:backup`은 매번 새 가상 로컬 D1에서 전체 SQL을 내보내 별도 빈 D1에 가져온다. 시스템 내부 저장 표를 제외한 전체 스키마·모든 행 해시·마이그레이션/sequence·FK/quick_check와 모든 회원 조회/이력·지점 홈을 대조한다. 실제 저장으로 만든 휴회/취소/보상/기간 정정/환불과 환불 전 출석, 복구 후 출석 재시도·동시 새 키의 최초 기록 보존, 환불 이용 중지·현재 지점 권한/세션 폐기를 확인한다. 해시 불일치 전 차단·잘못된 SQL 실패·대상 폐기·새 빈 DB 재시도와 원본 무변경도 확인한다. `npm run check`에 포함되며 원격 Worker/D1·Time Travel·운영 백업 스케줄러·실제 RPO/RTO 실측을 수행하지 않는다. 운영 절차는 [백업·복구 안내](database-backup-recovery.md)를 따른다.

## 장애·태블릿 운영 검증

[장애·태블릿 검증 안내](operational-validation.md)는 API 전체 응답 제한·권한/플랫폼 오류 구분·같은 키 재확인, 네 가지 터치 화면 크기와 동일 회원 로컬 D1 업무 흐름을 설명한다. `test:members`에 통합 업무 검사를 포함하며 실제 태블릿·이번 업무의 원격 HTTPS·Free 전체 부하/CPU/D1·계정 예산 증거는 별도다. 해당 증거가 미확인이면 #17은 열린 상태로 유지한다.

### 검사 실행과 병합 차단의 구분

현재 확인 결과는 위 2026-10-12 기록을 따른다. CI 실패는 해당 job을 실패로 끝내지만 `main`의 `protected: false`와 상세 설정 조회 403 상태에서 검사 실패·리뷰 누락의 병합 차단을 보장할 수 없다. 보호 기능을 사용할 수 있게 되기 전까지 PR의 최종 SHA에 대한 CI 성공, 독립 리뷰 결과·원문 및 미확인 사항을 수동 확인한다. 이 절차는 GitHub가 강제하는 보호 규칙으로 보고하지 않는다. 실패를 우회하기 위한 재시도 증가·검사 제외는 하지 않는다.

브랜치 보호·필수 리뷰·우회 제한의 적용은 별도 관리자 작업이며 이번 변경에서 설정하지 않는다. 해당 작업은 보호 기능 사용 가능 여부 확인 → `main`의 PR 필수·`check` 필수 검사 지정 → 직접 push/우회 정책 확인 → 실패 PR의 병합 거절 검증 순서로 진행한다. [독립 리뷰 원문과 최종 상태](agents/code-review.md#독립-리뷰-원문과-최종-상태의-연결)를 PR의 Evidence에 연결한다.

### 기기 세션 재확인 테스트의 재발 방지

PR #46의 기기 세션 E2E는 개발 StrictMode의 최초 요청이 정확히 두 번 네트워크에 도달한다고 기대했다. 첫 mount의 fetch가 cleanup에서 네트워크 전달 전에 취소되면 한 번만 관측된다. 이 경로를 고정했을 때 기존 테스트의 `Expected: 2 / Received: 1` 실패를 재현했다. 이는 자동 재전송의 증거가 아니므로 제품 코드를 바꾸지 않는다.

`tests/e2e/kiosk-lookups.spec.ts`는 일반 브라우저 요청과 첫 fetch의 네트워크 전 취소를 각각 검증한다. 통신 장애·D1 장애 뒤 30초 동안 추가 요청 없음, 수동 재확인당 한 요청, 장애 안내·재확인 버튼 유지와 최종 정상 화면을 검사한다. 응답 단계는 최초 전송 횟수와 분리한다. 취소 경로에서는 fetch 시작 두 번·첫 요청 취소·네트워크 한 번도 확인한다. 회귀 검사는 기존 `npm run test:e2e`와 CI에서 실행하며 retries·timeout·skip을 늘리지 않는다.

## review-evidence 실행과 병합 보호의 연결

[증거 계약](agents/code-review.md#review-evidence-검사-계약)에 따라 기존 `review:prepare`·PR 템플릿·독립 리뷰 원문을 재사용한다. `scripts/review-evidence/review-evidence.test.ts`는 실제 GitHub에 쓰지 않는 API fixture로 누락·만료·접근 불가·지적 미해결·최신 정상·small 허용/위장·잘린 diff·기존 코드 fence 안의 명령 변경·원문 삭제·같은 HEAD 재검사·새 HEAD·실행 중 변경·페이지/조회 실패를 검사한다. 기존 `npm run check`의 Vitest에 포함된다. 기존 check와 전체 E2E·`--fail-on-flaky-tests`·진단용 CI retry1은 유지한다.

[review-evidence.yml](../.github/workflows/review-evidence.yml)의 수리 후보는 `review-evidence`를 PR HEAD의 **commit status**로 게시한다. 권한은 contents/PR/issues 읽기와 `statuses: write`이며 Checks API를 조회·생성·수정하지 않는다. 기존 parser·assessPull·원문 계약을 재사용하고, pending을 먼저 게시한 뒤 HEAD·base·본문·원문 fingerprint를 대조해 success/failure를 게시한다. job `Review evidence publisher`는 main 또는 승인된 bootstrap 코드의 실행 결과이며 PR HEAD의 status와 구분한다. 열린 PR 전체의 통합 job 실패와 각 PR status도 구분한다.

commit status는 PR 번호가 아닌 SHA/context를 공유하므로, 검증기는 열린 main PR 전체에서 같은 HEAD의 대상을 모아 **모두 유효할 때만** success를 게시한다. 자동 sweep·읽기 전용 `--pr`·승인된 단일 대상 bootstrap 모두 같은 함수와 정책을 사용한다. 형제 PR의 누락·만료·삭제·출처/API 실패가 있으면 정상 PR의 뒤이은 실행도 failure다. 다른 HEAD의 증거 실패는 정상 HEAD의 판정에 섞지 않는다. 대상 목록과 각 PR의 HEAD/base/body/state, 두 번의 원문 fingerprint를 함께 재조회하며 집합 추가·이탈·변경은 해당 실행을 실패로 끝낸다. 목록 순서 변경은 허용하고 대상 누락·조회 불완전은 성공으로 대체하지 않는다. 관련 회귀는 기존 Vitest→check→CI에 포함한다. 이전 후보의 같은 HEAD invalid→valid 실행은 공용 status에 마지막 success를 남기는 실패를 재현했으며, 실제 GitHub gate 시험과 구분한다.

PR 생성·새 커밋·본문·대상 수정은 쓰기 권한·checkout 없는 [Review evidence wake](../.github/workflows/review-evidence-wake.yml)의 `pull_request` 이벤트가 알린다. main의 `workflow_run`은 이 완료를 깨우기 신호로만 사용하고 성공 여부·PR payload SHA·artifact를 신뢰하지 않는다. 댓글 생성/수정/삭제는 `issue_comment`, 연결 이슈 수정/삭제는 `issues`로 처리한다. 다른 대상 PR 본문도 원문이 될 수 있어 relay에 branches 필터를 두지 않는다. PR은 자신의 relay name/types를 바꿔 본문 수정 알림을 억제할 수 있으므로 main의 매일 03:17 UTC schedule에서도 전체 PR을 독립 재검증한다. 일정은 best effort이며 지연·누락·비활성 저장소 중단이 있어 즉시 갱신을 보장하지 않는다. 반복 게시에는 SHA/context당 status 1,000개 상한도 적용된다. publisher는 API로 main 대상 열린 PR 전체를 재조회하며 PR 코드·의존성·artifact를 실행하지 않는다. 실행 코드는 `github.workflow_sha`로 checkout하고 실제 checkout SHA와 workflow 경로·ref·SHA를 검증한다. `pull_request_target` 실행 정책 옵트아웃은 필요하지 않다.

모든 게시 실행은 저장소 단위 concurrency로 직렬화하고 진행 중 실행을 취소하지 않는다. 이벤트는 비동기이며 대기 이벤트가 대체될 수 있으므로 자동 이벤트마다 main 대상 열린 PR 전체를 검사한다. `GITHUB_TOKEN` 변경의 후속 이벤트 억제·새 workflow 미도입·fork relay 승인 대기에서는 자동 갱신이 보장되지 않는다. 수동 재확인은 [고정 SHA bootstrap 절차](review-evidence-bootstrap.md)를 따른다. API 장애·취소·시간 제한은 이전 성공을 즉시 무효화하지 못할 수 있고 pending 게시 뒤 중단되면 pending이 남는다. 마지막 조회와 게시·병합 사이의 짧은 변경 창은 원자적으로 제거하지 못한다.

테스트의 SHA별 status 이력 fixture는 실제 parser·원문 조회·경합·실패 뒤 재검증을 확인하지만 GitHub suite·App 출처·ruleset·실제 merge 판정을 구현하지 않는다. [GitHub 공식 문제 해결](https://docs.github.com/en/pull-requests/how-tos/merge-and-close-pull-requests/troubleshooting-required-status-checks)은 수동 check의 과거 suite 문제에 commit status를 대안으로 안내하며, **동명 Check Run과 status가 있으면 둘 다 통과해야 한다**고 설명한다. 따라서 기존 check 잔존·필수 출처15368 인식·실제 gate는 후속 검증 전 미확인이다. 로컬 통과·publisher 성공만으로 복구나 머지 가능을 보고하지 않는다. 보호·필수 출처·strict·bypass는 이 후보에서 변경하지 않는다.

### 최초 도입과 준비된 보호 설정

신뢰 워크플로 파일과 검사 코드는 먼저 main에 도입돼야 한다. 도입 PR은 fixture 전체와 최종 SHA의 읽기 전용 `review:verify -- --pr <번호>`로 확인하고, 기존 check의 최종 CI·E2E와 Standards/Spec 원문을 연결한다. 이 PR에서 새 main 워크플로가 이미 강제된 것처럼 보고하지 않는다. 사용자가 도입 PR을 검토·병합한 뒤 새/열린 PR에서 workflow를 실행해 PR HEAD의 `review-evidence`를 확인한다. 자동 병합·운영 배포는 하지 않는다.

보호 기능을 사용할 수 있는 환경에서는 검사 정상 실행 후 아래 정확한 Ruleset을 최종 승인 대상으로 제시한다.

| 설정                     | 적용안                                                            |
| ------------------------ | ----------------------------------------------------------------- |
| 대상 / Enforcement       | main / Active                                                     |
| PR 필수 / 필수 승인      | 활성 / 0명 (AI 원문은 GitHub APPROVED 리뷰가 아님)                |
| 필수 검사                | check, review-evidence; 가능한 경우 예상 출처 github-actions 지정 |
| 최신 base 필요           | 활성                                                              |
| force push / 브랜치 삭제 | 차단 / 제한                                                       |
| bypass                   | 빈 목록                                                           |

영향: main 직접 push·검사/증거 누락 PR 병합·오래된 base·force push·삭제를 제한한다. 복구: 승인받은 관리자가 해당 Ruleset만 Disabled로 변경하거나 변경 전 내보낸 설정으로 복원한다. 다른 보호 규칙을 일괄 해제하지 않는다. 적용 전에 현재 규칙과 충돌을 확인하고 최종 승인을 받는다. 지원되지 않으면 구매·공개 전환·우회 설정을 하지 않는다.

2026-10-12 확인한 현재 환경은 비공개·ADMIN·main protected:false, 보호/Rulesets/effective rules 모두403 플랜 제한이다. 이번 구현에서 외부 보호 설정은 변경하지 않는다. 따라서 상태는 **검사 코드·워크플로는 PR로 준비됨, 신뢰된 서버 검사 활성화는 main 도입 후, GitHub 실제 병합 차단은 미적용**이다. 로컬 읽기 전용 검사·훅·스크립트를 서버 보호로 설명하지 않는다.

보호 적용 후에만 승인된 테스트용 PR로 실패 check·증거 누락/이전 HEAD가 실제 병합을 막는지 확인한다. main에 실패 커밋·실제 업무 자료를 넣지 않는다. 이번 도입에서는 보호 적용·서버 병합 차단 검증을 **미실행**으로 기록한다. 서버 검사 결과와 리뷰 원문의 품질 판단 및 보호에 의한 차단은 각각 보고한다.

## 프로젝트 스킬·슬롭 검사와 화면 비교

프로젝트 스킬과 호출 조건은 [에이전트 스킬](../AGENTS.md#에이전트-스킬)을 따른다. 작업 checkout의 `.agents/skills`를 사용하며 전역 Codex 설정을 변경하지 않는다. 실제 발견 여부는 해당 cwd의 `skills/list` 읽기 전용 결과에서 repo scope·enabled·경로·오류를 확인한다. 현재 세션에 변경이 보이지 않으면 그 checkout에서 새 세션으로 확인하며 설치 파일 존재만으로 실제 호출을 증명하지 않는다.

[선정 기록](agents/code-review.md#ai-슬롭-감소와-검사-선정)의 no-chained-type-assertions는 기존 `npm run lint:style`→`lint`→`check`→GitHub check에 연결된다. check-code-style.test.ts는 as/angle-bracket/괄호 우회·const-only 예외·정상 단언·unknown/typeof 경계·문자열/주석과 실제 CLI 종료1/0을 확인한다. 검사 성공을 리뷰 실행이나 디자인 품질 증거로 확대하지 않는다.

완료 보고는 실행 명령·출력·종료 코드와 검증한 상태를 확인한다. 마지막 런타임/설정 변경 이후 관련 검사를 실행하고 최종 diff·스냅샷을 대조한다. 같은 상태의 전체 검사를 보고할 때마다 반복하지 않으며 과거 결과를 사용하면 SHA·범위·현재 적용 가능성을 명시한다. 로컬·현재 PR HEAD의 GitHub CI·별도 리뷰·실기기/운영 검증은 구분한다.

화면 비교는 같은 URL·viewport·fixture·입력/선택 상태를 사용하고 실제 캡처를 열어 상태를 확인한다. 합성 인증/API의 등록·회원권·저장 미확정 화면은 실제 Google·D1 저장 증거가 아니다. 미리보기 조회는 격리 로컬 Worker/D1이며 운영 검증이 아니다. 작은 viewport의 스크롤 검사로 실제 화면 키보드·터치·태블릿 설치·원격 성능을 완료했다고 표시하지 않는다. 비교와 각 단계의 문제/한계는 기존 [Wanted 기록](design/wanted-montage/README.md)에 연결한다.

### 지점별 만료 예정 기간 — #368

`npm run test:members`에서 격리 D1과 관리자 API의 기본값, 지점 권한·CSRF, 선택 범위, 지점별 저장·재조회, 같은 키 재시도와 14일 집계 경계를 확인한다. `tests/e2e/admin-dashboard.spec.ts`에서 PC·휴대폰의 상단 버튼과 셀렉트, 저장 직후 홈의 집계·목록, 다른 관리자 화면에서 저장한 뒤 홈에 적용되는 흐름을 확인한다.

### 관리자 목록의 세로 스크롤 — #366

[공통 화면 규칙](../.interface-design/system.md#관리자-목록의-세로-스크롤)을 기존 GitHub CI의 전체 브라우저 검사에서 검증한다. 실제 관리자 목록에 고유한 `data-admin-list` 값을 부여하고, 새 목록에는 해당 값으로 `verifyAdminListScroll`을 호출하는 브라우저 검사를 추가한다. `admin-list-coverage.spec.ts`는 목록과 브라우저 검사 등록이 일치하지 않으면 실패한다. 브라우저 검사 중에 확인하는 화면에 등록되지 않은 표가 나타나도 실패한다. 탭에서 하나의 공용 표를 사용하는 경우에도 내용이나 배치가 달라지는 탭은 해당 화면의 검사에서 확인한다.

- 공간이 충분하고 행이 많은 화면에서는 페이지나 바깥 콘텐츠 영역의 세로 스크롤, 목록 끝 접근 실패, 독립 목록이나 상단 조작 요소의 위치 이동을 회귀로 본다. 첫 진입과 필터 또는 탭 전환을 확인한다.
- 낮은 데스크톱 창에서는 페이지를 내려 검색·정렬·탭과 목록 영역에 접근하고, 마지막 행은 목록 내부 스크롤로 확인한다. 카드형 목록에서는 마지막 카드 전체가 보여야 하고 카드가 한 장뿐이면 내부 스크롤이 생기지 않아야 한다. 행이 늘어 페이지 스크롤 범위가 길어지거나 한 목록을 내릴 때 반대쪽 목록이 움직이면 실패한다.
- 도장 현황의 나란한 두 표는 같은 폭의 950px·600px 높이에서 목록 표시 높이를 비교한다. 낮은 창에서 새로 열거나 행 수가 달라져도 높이가 같아야 한다. 짧은 목록은 실제 행만큼만 높이를 사용한다.
- 휴대폰에서는 페이지를 내려 마지막 행과 조작 요소에 접근할 수 없으면 실패한다.
- 짧은 목록과 빈 상태에는 불필요한 세로 스크롤이 생기지 않는지 확인한다. 키보드·휠 입력 결과와 합성 자료 사용 여부는 실행 증거에 표시한다.

### SPA 조회·전환 회귀 — #67

`npm run check`와 엄격한 전체 E2E를 완료 기준으로 유지한다. 조사 중에는 다음 관련 검사로 원인을 좁힐 수 있다. 별도 포트는 [기존 격리 절차](#실행-준비와-격리)를 따른다.

```sh
npm run test:e2e -- --fail-on-flaky-tests tests/e2e/spa-navigation.spec.ts tests/e2e/page-loading.spec.ts tests/e2e/admin-permissions.spec.ts
npm run test:e2e -- --fail-on-flaky-tests
```

| 검사                                                       | 확인하는 동작                                                                                                                                                                                                                                                         |
| ---------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `spa-navigation.spec.ts`                                   | 문서·세션 확인 반복 없음, 같은 지점의 URL·활성 메뉴·본문 일치, 검색 URL/history, 복귀 재확인 중 첫 일반 메뉴 입력과 승인 전 조회 차단, 세션 재확인의 개인정보·초안 제거, 반복 권한 거절의 종료, 검색 높이·스크롤·포커스, 응답 대기 전 모바일 메뉴 닫힘·목적 화면 안내 |
| `page-loading.spec.ts`                                     | 180ms 표시 지연과 즉시 요청, 병렬 요청의 마지막 완료, 실패·취소·timeout 뒤 막대·타이머 정리                                                                                                                                                                           |
| `admin-permissions.spec.ts`·`admin-management.spec.ts`     | 지점 전환·권한 회수의 이전 자료 차단, 지점 없는 총관리자, 계정 URL 페이지·확정 저장 뒤 현재 목록 재검증과 실패 표시                                                                                                                                                   |
| `admin-attendance.spec.ts`·`attendance-summary.spec.ts`    | 서버 한국 날짜·날짜 초안/적용·탭 복귀, 이전 응답 차단, 실패와 빈 결과 구분, 명시 조회와 저장 미확정 보호                                                                                                                                                              |
| `settings-workspace.spec.ts`·`settings-credential.spec.ts` | 상품·기기의 병렬 독립 완료, 해당 목록만 재조회, 다른 탭의 페이지·포커스 유지, 닫은 모달 초기화, 전달 전 연결 코드 보존                                                                                                                                                |

응답을 제어하는 gate로 대기·취소·늦은 응답을 확인한다. 메뉴 전환의 대기 캡처는 같은 클릭과 응답 조건을 비교하며, 바뀐 계약상 이전 화면의 제목·URL이 유지되는 이유를 명시한다. 검색 결과 대기는 이전 행을 남기지 않고 높이만 보존하는지 확인한다. 초기 오류를 자동으로 다시 조회하거나 재검증 실패를 구식 권한 목록·0명으로 표시하지 않는다.

비교 이미지와 측정 범위는 [기존 Wanted 기록의 #67](design/wanted-montage/README.md#spa-조회전환과-로딩-비교--67)을 따른다. 합성 API 화면·격리 로컬 Worker/D1·GitHub CI 결과를 구분하며, 이 검사로 실제 Google·태블릿 설치·원격 CPU 또는 운영 배포를 완료했다고 표시하지 않는다.

### 현재 관리자 이동·로그아웃 검증 — #112

아래 검사는 #112의 현재 관리자 인증·이동 계약을 확인한다. #67 절은 당시 전환 회귀 기록으로 보존한다.

```sh
npm run test:e2e -- --fail-on-flaky-tests tests/e2e/spa-navigation.spec.ts tests/e2e/admin-login.spec.ts tests/e2e/mobile-admin-header.spec.ts
npm run test:auth:runtime
```

- `tests/e2e/spa-navigation.spec.ts`의 `보호 이동 전에 세션을 확인하고 승인 전 본문과 대상 조회를 숨긴다`는 focus·visibility 복귀만으로 추가 인증 요청이 없고, 보호 이동에서 `/me`를 한 번 확인하는지 검증한다. 현재 계약은 확인 중 공통 메뉴와 제목을 유지하고 업무 영역의 이전 자료와 승인 전 대상 조회를 숨기며 고정 Skeleton을 표시한다. `메뉴와 뒤로·앞으로 이동은 이동마다 확인하고 공통 프레임을 유지한다`는 이동마다 한 번 확인하고 공통 프레임을 유지하는지 확인한다.
- 같은 파일의 `모바일 메뉴 선택은 응답 전 서랍·포커스와 자리표시를 유지한다`는 응답 대기 중 서랍과 선택 포커스를 유지하고 대상 이동이 완료된 뒤 서랍을 닫는지 확인한다. `도장 현황의 권한 409는 자동 확인 없이 닫고 명시적 재확인 뒤 최신 집계를 표시한다`는 자동 재확인 없이 이전 집계를 제거하고 명시 확인 뒤 최신 집계를 표시하는지 확인한다.
- `tests/e2e/admin-login.spec.ts`의 `로그아웃 요청이 실패해도 현재 관리자 정보를 화면에서 제거한다`는 POST 응답 전 로그인 화면과 보호 정보 제거, 추가 인증 확인 없음, 실패 뒤 명시적 재시도를 확인한다. `tests/e2e/mobile-admin-header.spec.ts`는 모바일 계정 메뉴와 로그아웃 조작을 확인한다.
- `npm run test:auth:runtime`은 `scripts/verify-admin-runtime.ts`로 격리된 로컬 Worker/D1에 올바른 Origin을 보내고 잘못된 CSRF 거절, 세션 폐기·쿠키 삭제를 확인한다. 합성 API·Google 대역의 브라우저 결과, 격리 Worker/D1, 실제 Google·실기기와 수정본 GitHub CI는 각각 구분해 기록한다.

## 관리자 보호 이동 제목 자리표시 — #114

공통 지점 화면의 보호 이동은 인증과 대상 조회 대기 중 기존 URL·일반 메뉴를 유지하고 제목 한 줄과 업무 본문 세 줄을 장식 자리표시로 표시한다. 이전·대상 제목과 보호 자료는 업무 DOM에 남기지 않는다. 위 #112 기록의 이전 제목 유지 설명은 당시 검증 이력이며 이 범위의 현재 계약은 #114를 따른다. 계정 관리와 접근 안내의 기존 제목·포커스는 유지한다.

`tests/e2e/spa-navigation.spec.ts`는 합성 출석 자료에서 회원 관리로 이동하며 `/me`와 대상 GET을 각각 보류한다. 두 구간의 DOM·접근성 트리, 제목·본문 자리표시, 메뉴와 포커스·요청 순서, 도착 화면을 PC 클릭·Enter와 320/390px 터치로 확인한다. 실제 브라우저 결과와 수정본 GitHub CI·실기기·스크린리더 검증은 각각 구분한다.

## 개월권 예약 검증 — #370

`npm run check`로 날짜·격리 D1을 검사하고 `npm run test:e2e`로 브라우저를 확인한다. 합성 회원·상품, 고정 한국 날짜와 매번 초기화하는 로컬 D1을 사용한다. 검증 작업의 실행 제한은 격리 D1 주간 조합 175건을 두 입력 순서로 실행하는 시간을 반영해 40분으로 둔다.

| 검사                                   | 기대 결과                                                                                                                                                                                         |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/domain/prepaidMembership.test.ts` | 2024~2032년의 날짜 3,288일과 상품 1~12개월 조합 39,456건, 한국 자정 직전·직후 6,576건, 만료 예정 조회 상한 13,152건과 최근 만료 범위 3,288건을 독립 UTC 달력 기대값과 대조                        |
| `npm run test:membership-reservations` | 주 1~7일 두 계약과 월~수 출석 조합 175건을 키오스크 먼저와 관리자 먼저 각각 검사. 목요일 순서별 허용 141·차단 34건, 허용된 날 하루 한 건과 새 상품 주간 약정, 다음 월요일 한도 초기화             |
| 회원 상태별 예약 38건                  | `prepaid-member-states.ts`에서 19가지 상태 × 두 상품의 허용 1건과 차단 37건에 대해 응답·저장 내역 대조. 횟수권 신규 휴회 차단과 과거 휴회 자료 구분                                               |
| 가상 이관 12건                         | `prepaid-imports.ts`에서 0022 → 0023 원본 보존 및 마지막 날·자정 출석 기간 ID 대조. 기본·단축·연장·별도 일정 × 예약 없음·정상 전환·예약 환불. 일정 시작일과 출석 영수증, 구매 ID도 확인           |
| 같은 격리 D1 검사                      | 예약 구매·환불 단계별 전체 롤백, 두 요청 경합·응답 유실·이전 키 결과 재확인·재예약, 자정·23:55 경계와 관리자 출석, 휴회 유형·해결 순서, 판매 중지·기간 정정·검색/만료 카운트 및 두 지점 권한      |
| 관리자 두 창 13건                      | `prepaid-admin-d1.spec.ts`로 예약·환불 동시 제출 2건, 휴회 예약·당일 휴회·기간 변경·현재권 환불·탈퇴 양방향 10건과 동일 상품 재예약 뒤 이전 창 환불 1건의 충돌 안내, 새로고침 결과와 격리 D1 대조 |
| `tests/e2e/prepaid-kiosk-d1.spec.ts`   | 등록 키오스크 화면에서 시작 전 A, 시작 후 B(다른 상품 및 동일 상품), 환불 후 A·원래 시작일 차단, 동일 상품 재예약 C를 실제 로컬 D1의 출석 ID·기기·기간·구매 ID와 대조                             |
| `tests/e2e/member-management.spec.ts`  | 관리자 PC·휴대폰 예약 표시, 작업 제한·오등록 환불과 이력의 수납 구분, 목록의 마우스·키보드·터치 태그와 높이·정렬 검증                                                                             |

출석에 연결된 기간·상품·약정과 해당 날짜의 일정 구매 ID는 `assertAttendance`에서 직접 조회한다. 실제 Google 인증·실기기·운영 D1과 수정본 GitHub CI는 각각 검증 근거를 구분한다.
