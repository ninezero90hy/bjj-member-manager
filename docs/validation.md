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

기본 검사는 `npm run check`다. 관련 검사를 먼저 실행할 수 있지만 완료 시 전체 검사를 대체하지 않는다. 화면·조회 API에 영향을 주는 변경에는 `npm run test:e2e`도 실행한다. 사용자가 별도로 지정한 검사·범위가 있으면 해당 요청을 따른다.

| 기존 npm 명령                                                                        | 확인 범위                                                          | 제한                                                          |
| ------------------------------------------------------------------------------------ | ------------------------------------------------------------------ | ------------------------------------------------------------- |
| `npm run format:check`                                                               | Prettier 서식                                                      | 업무 규칙·책임 분리를 판단하지 않는다.                        |
| `npm run lint`                                                                       | Oxlint와 AST 스타일 검사                                           | 이름·상수 의미·주석 유용성은 diff 리뷰로 확인한다.            |
| `npm run typecheck`                                                                  | Workers 타입 생성·TypeScript                                       | 외부 입력 검증과 실행 결과를 대신하지 않는다.                 |
| `npm test`                                                                           | Vitest 단위 테스트                                                 | 원격 Google 발급·Free CPU·계정 사용량을 검증하지 않는다.      |
| `npm run build`                                                                      | SPA 타입·번들·Worker dry-run                                       | 실제 배포·원격 D1 연결을 의미하지 않는다.                     |
| `npm run test:worker` · `npm run test:database`                                      | 로컬 Worker 조회·D1 마이그레이션·제약·가상 seed·롤백               | 가상 개발/테스트 환경의 결과다.                               |
| `npm run test:admin-auth` · `npm run test:admin-management` · `npm run test:members` | 격리 로컬 D1의 인증·세션·승인·권한·회원 등록/검색/상세/이력·원자성 | 실제 Google 로그인이나 원격 성능의 근거가 아니다.             |
| `npm run test:auth:runtime` · `npm run test:auth:measurement`                        | 로컬 workerd HTTP·D1의 인증 경계·계측                              | RSA 테스트 검증·무효 토큰 경로와 실제 Google 검증을 구분한다. |
| `npm run test:e2e`                                                                   | Playwright의 화면·라우팅·조회·인증 상태 흐름                       | 실제 Google 로그인·운영 저장·원격 성능을 대신하지 않는다.     |

`npm run check`는 위 목록에서 E2E를 제외한 검사를 기존 `package.json`의 순서대로 실행한다. 실패하면 뒤 검사는 실행되지 않을 수 있으므로 검사별 결과를 구분한다. 로컬 D1·마이그레이션·E2E 환경은 [DB 개발 안내](database-development.md), 인증 검증 환경은 [관리자 인증 안내](admin-auth.md)를 따른다.

## 기능 완료 후 점검과 재검증

기능 구현과 정리의 판단·범위는 [AGENTS.md의 기능 구현과 정리 원칙](../AGENTS.md#기능-구현과-정리-원칙)을 따른다. 기능 동작을 검증한 뒤 변경 코드와 직접 연결된 부분을 점검하고 필요한 작은 정리를 수행한다. 최종 diff의 별도 컨텍스트 `mattpocock-skills:code-review`와 확인된 문제의 수정·재검증을 마친 뒤 다음 기능으로 진행한다.

정리가 있으면 중요한 동작과 회귀 위험에 맞는 기존 검사를 다시 실행한다. 동작을 유지하는 구조 정리에서는 기존 기대값을 유지하며, 테스트 변경이 필요하면 아래 [테스트 변경 기준](#테스트-변경-기준)에 따라 근거를 남긴다. 새 테스트는 중요한 동작이나 회귀 위험을 검증할 필요가 있을 때 추가한다.

정리 전 검사 성공을 정리 후 결과로 보고하지 않는다. 최종 변경 상태에서 `npm run check`와 변경 유형에 필요한 `npm run test:e2e` 등 완료 검사를 수행하며, 정리 중 실행한 관련 검사로 전체 완료 검사를 대체하지 않는다. 정리할 근거가 없으면 추가 변경 없이 그 판단을 완료 보고에 남긴다.

## 변경 유형별 검사와 별도 원격 검증

| 변경 유형                         | 필요한 로컬 검사                                                           | 별도 원격 검증이 필요한 경우와 기존 도구                                                                                                                                                                                                                                          |
| --------------------------------- | -------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 안내 문서·서식                    | `npm run check`; 화면·API 영향이나 명시적 요청이 있으면 `npm run test:e2e` | 문서 변경만으로 원격 배포·DB 쓰기를 실행하지 않는다. 기존 측정은 해당 회차로 인용한다.                                                                                                                                                                                            |
| CI·검사 설정·실행 환경            | `npm run check`와 `npm run test:e2e`                                       | 푸시 후 수정 내용을 포함한 GitHub CI의 SHA·실행 링크·단계 결과를 확인한다. 실제 Worker 배포는 별도 범위다.                                                                                                                                                                        |
| 회원권 날짜·휴회·출석 순수 계산   | `npm run check`, 화면/조회 결과에 영향을 주면 `npm run test:e2e`           | 운영 API에 연결하는 작업에서는 해당 API의 원격 검증이 추가로 필요하다. 현재 미구현 업무 저장을 가상 조회 도구로 검증했다고 표시하지 않는다.                                                                                                                                       |
| 화면·라우팅·조회 서비스           | `npm run check`와 `npm run test:e2e`                                       | 원격 조회 변경을 배포한 경우 `test:worker:remote`·`test:preview:remote`로 대상 개발 Worker의 응답을 확인하고 CPU·D1 증거를 별도로 대조한다.                                                                                                                                       |
| Worker 조회·D1 스키마·repository  | `npm run check`와 `npm run test:e2e`                                       | 별도 개발 DB의 마이그레이션·제약·기존 자료 보존을 확인한다. `build:worker:remote`는 dry-run이며, `test:worker:remote`·`test:preview:remote`는 실제 원격 응답 검증이다. [가상 조회 절차](remote-validation.md)를 따른다.                                                           |
| Google 인증·세션·관리자·지점 권한 | `npm run check`와 `npm run test:e2e`                                       | 승인된 실제 Google 브라우저 흐름과 임시 가상 계정의 `test:admin-access:remote`·`test:admin-session:remote`를 구분한다. 세션 교체·로그아웃·권한 해제와 실제 로그인 CPU·D1을 확인한다. [접근 검증](admin-access-validation.md), [Google 실측](google-auth-measurement.md)을 따른다. |
| 성능·계측·무료 예산               | `npm run check`; 화면/조회 API 영향 시 `npm run test:e2e`                  | 같은 데이터·기간·배포 조건의 HTTP·invocation/root CPU·D1을 대조한다. `report:google-auth:remote`는 수집 파일의 대조, `budget:free`·`budget:google-auth:free`는 가정 예산 계산이다. 이 명령들은 새 원격 실측을 수행하지 않는다.                                                    |

원격 명령은 모두 `npm run <명령>` 형식이다. `test:auth:remote`는 별도 개발 probe의 합성 서명·공개키 사전 진단으로, 실제 Google 로그인 전체 경로를 대신하지 않는다. 가상 계정·해시 세션의 준비도 실제 Google 발급 증거가 아니다.

원격 배포·DB 준비·세션 폐기·권한 변경은 대상과 실행 범위가 확정된 작업에서만 수행한다. 위 표는 원격 작업의 자동 실행 허가가 아니다. CI·문서만 정리하는 작업에서는 Cloudflare 배포·원격 DB 변경·성능 재측정을 실행하지 않는다. 실제 자격 증명·회원 자료를 테스트 fixture·콘솔·artifact에 추가하지 않는다.

Google CPU의 최신 실제 회차는 [CPU 개선·전체 대조](google-auth-cpu-improvement.md)를 따른다. `report:google-auth:remote`의 `--tail-invocations`는 live TraceItem을 저장 invocation·root와 별도 출처로 대조하고, `--d1-spans`는 모든 HTTP의 D1 헤더와 연결 span 카운터를 확인한다. `--require-cache-lifecycle`는 같은 캐시의 실제 초기·반복·TTL 갱신을 요구한다. 회차 간 누락을 채우거나 SQL·wall 시간을 CPU로 쓰지 않는다. 대조 명령 성공·로컬 검사 성공과 무료 CPU·TTL 통과를 각각 보고한다.

## 테스트 변경 기준

- 기대값을 바꾸면 변경한 명세·API 계약·이슈 또는 확인된 기존 오류를 근거로 남긴다. 변경 전후의 의미와 영향 범위를 테스트 또는 PR 설명에서 확인할 수 있어야 한다.
- 버그를 수정하면 해당 오류를 재현하는 회귀 테스트를 추가하고 수정 전 실패·수정 후 결과를 연결한다. 테스트는 같은 오류가 다시 생겼을 때 실패해야 한다.
- 단순 통과를 위한 assertion 완화, 테스트 삭제·skip, 검사 제외나 전체 규칙 해제는 금지한다. 필요한 국소 예외는 AGENTS.md에 따라 이유와 범위를 명시하며 실패를 숨기는 용도로 쓰지 않는다.
- 기존 업무 규칙과 구현이 다르면 편한 쪽으로 기대값만 맞추지 않는다. 권위 문서·실제 원인을 확인하고 기능 변경과 리팩토링을 분리한다.

## GitHub CI와 실패 증거

[check.yml](../.github/workflows/check.yml)의 워크플로 이름은 `Code checks`, job ID와 실제 검사 이름은 `check`다. `pull_request`와 `main` push에서 `npm ci` → `npm run check` → Chromium 설치 → `npm run test:e2e`를 실행한다. 원격 Cloudflare 검증은 이 CI에 포함되지 않는다.

실패 시 `actions/upload-artifact@v7.0.1`로 `test-results/`를 `test-results` artifact에 업로드한다. 조건은 `if: failure()`, 보관은 7일, 파일이 없으면 `if-no-files-found: warn`이다. 현재 Playwright 설정의 실패 trace·스크린샷을 활용하며 별도 콘솔 로그 파일·리포터는 추가하지 않는다. 검사나 브라우저 설치가 E2E보다 먼저 실패하면 결과 파일이 없을 수 있다. 원인은 기존 Actions 단계 콘솔에서 확인하고, artifact 없음의 경고를 원래 실패의 통과로 해석하지 않는다. 성공 실행에서는 이 단계가 건너뛰어지므로 실패 업로드 자체의 실행 증거와 구분한다. [공식 artifact 동작](https://github.com/actions/upload-artifact)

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

## 완료 보고

- 구현한 기능과 중요한 동작, 또는 기능 변경 없이 수행한 작업의 목적.
- 점검에서 발견한 변경의 어려움과 구체적인 코드 위치, 수행한 정리와 동작 유지 검증. 정리가 불필요했다면 그 이유를 적고, 별도 작업으로 남긴 문제도 구분한다.
- 변경 파일과 목적, 작업 브랜치·전체 HEAD SHA, 검사 시 미커밋 변경 포함 여부와 최종 작업 트리 상태.
- 로컬 `npm run check`·`npm run test:e2e` 및 별도 검사의 **성공·실패·미실행**. 연쇄 실행이 중단되면 뒤 검사도 미실행으로 남긴다.
- 기존 실패의 SHA·실행 링크·원인과 이번 변경의 관련성. 실패를 이번 수정으로 해결했다고 추정하지 않는다.
- GitHub CI의 SHA·실행 링크·완료 상태·단계별 결과 또는 **수정본 CI 미확인**. 실패 artifact의 실제 업로드/건너뛰기/파일 없음도 구분한다.
- 보호 설정의 조회 성공·미확인 항목, 실제 required check 이름과 남은 수동 설정. 로컬 테스트·CI 성공을 원격 무료 한도·운영 준비 완료로 확대하지 않는다.

## 백업·복구 검증

`npm run test:backup`은 매번 새 가상 로컬 D1에서 전체 SQL을 내보내 별도 빈 D1에 가져온다. 시스템 내부 저장 표를 제외한 전체 스키마·모든 행 해시·마이그레이션/sequence·FK/quick_check와 모든 회원 조회/이력·지점 홈을 대조한다. 실제 저장으로 만든 휴회/취소/보상/기간 정정/환불과 환불 전 출석, 복구 후 출석 재시도·동시 새 키의 최초 기록 보존, 환불 이용 중지·현재 지점 권한/세션 폐기를 확인한다. 해시 불일치 전 차단·잘못된 SQL 실패·대상 폐기·새 빈 DB 재시도와 원본 무변경도 확인한다. `npm run check`에 포함되며 원격 Worker/D1·Time Travel·운영 백업 스케줄러·실제 RPO/RTO 실측을 수행하지 않는다. 운영 절차는 [백업·복구 안내](database-backup-recovery.md)를 따른다.

## 장애·태블릿 운영 검증

[장애·태블릿 검증 안내](operational-validation.md)는 API 전체 응답 제한·권한/플랫폼 오류 구분·같은 키 재확인, 네 가지 터치 화면 크기와 동일 회원 로컬 D1 업무 흐름을 설명한다. `test:members`에 통합 업무 검사를 포함하며 실제 태블릿·이번 업무의 원격 HTTPS·Free 전체 부하/CPU/D1·계정 예산 증거는 별도다. 해당 증거가 미확인이면 #17은 열린 상태로 유지한다.
