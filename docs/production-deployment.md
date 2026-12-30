# 운영 배포와 복구 실행서

이 문서는 담당 운영자의 대상 확인과 승인된 실행을 위한 절차다. 문서나 로컬 검사 통과는 배포·원격 DB 작업의 승인이 아니다. 실제 설정·접근 방법·담당자는 운영자에게 확인하고 자격 증명, DB 식별값, 실제 회원 자료를 예시·로그·이슈에 복제하지 않는다.

## 대상과 확인된 기록

- 추적된 `wrangler.jsonc`의 `production`은 DB binding이 없는 자리표시자다. `npm run build`의 Wrangler dry-run은 `development` 설정이며 운영 대상 검증이나 업로드가 아니다.
- `wrangler.remote.example.jsonc`는 과거 원격 가상 조회, `wrangler.google-auth.example.jsonc`는 과거 인증 측정 예시다. 후자의 측정 진입점·자리표시자를 현재 운영 설정으로 간주하지 않는다. [당시 기록](google-auth-remote-development.md)을 보존한다.
- [2026-11-27 운영 기록](https://github.com/ninezero90hy/bjj-member-manager/issues/67#issuecomment-7205564595)은 Worker `bjj-member-manager-development-google-auth`, SHA `3b42903e9dbc227bd7cd0945c2faf9526176b353`, version `ded54373-5572-4041-aba8-53523d732b2d`의 100% 트래픽과 HTTP 16건·JS/CSS 바이트 대조를 기록한다. 실제 브라우저 렌더·Google 로그인·인증 조회·저장은 그 회차의 확인 범위가 아니다.
- 기준 main `57437825c71265e73fb63cc44149fa97aca01732`의 [CI](https://github.com/ninezero90hy/bjj-member-manager/actions/runs/45995988422)는 해당 소스 검사이며 위 운영 배포 증거가 아니다. 최신 운영 버전과 실제 config 경로는 이 기록만으로 확정할 수 없다. 운영자가 제공한 읽기 전용 메타데이터 또는 승인된 기록과 대조하고 없으면 확인된 마지막 회차만 기록한다.

## 배포 전 검토와 최초 전환 참고 명령

[#333 워크플로 설치 후에는 GitHub 운영 작업](#github-운영-작업과-점검--333)을 사용한다. 아래 직접 실행 명령은 최초 전환과 기존 기록 확인을 위한 참고다.

1. 배포 범위·대상·담당자와 실행 승인을 확인한다. 깨끗한 checkout의 전체 Git SHA와 그 SHA의 main CI 결과를 기록하고 같은 SHA에서 `npm ci`, `npm run build`를 실행한다. 빌드 산출물과 자산 해시·바이트를 보관한다.
2. 운영자가 가진 Git 제외 실제 config와 권한을 확인한다. Worker 이름, D1 binding·대상, 환경 변수, `AUTH_ORIGIN`, 정적 자산 경로, 라우팅과 환경이 승인 대상과 일치해야 한다. 실제 운영 설정은 확인 전까지 미확인이다. 기존 배포 ID·Worker version·트래픽과 스키마, binding, assets의 이전 버전 호환성도 기록한다.
3. lockfile의 Wrangler 4.147.0 도움말과 실제 설정을 기준으로 명시적 config를 지정한다. `--env`는 해당 config에 정의된 환경일 때만 사용한다. `--env-file`은 운영자가 승인한 필요한 파일을 명시할 때만 사용하며 파일 내용은 출력하지 않는다. `--no-autoconfig`는 자동 구성 방지 옵션이다. 아래 변수는 운영자가 실제 승인된 값으로 설정한다. `OPERATING_ENV`와 `OPERATING_ENV_FILE`은 해당 환경과 파일이 필요한 경우에만 설정한다. 배포와 롤백에서 같은 대상 선택 조건을 사용한다.

```bash
(
: "${OPERATING_CONFIG:?승인된 운영 config 경로 필요}"
: "${DRY_RUN_OUTPUT:?격리 출력 경로 필요}"
TARGET_OPTIONS=(--config "$OPERATING_CONFIG")
if [[ -n "${OPERATING_ENV:-}" ]]; then TARGET_OPTIONS+=(--env "$OPERATING_ENV"); fi
if [[ -n "${OPERATING_ENV_FILE:-}" ]]; then TARGET_OPTIONS+=(--env-file "$OPERATING_ENV_FILE"); fi
npx wrangler deploy "${TARGET_OPTIONS[@]}" --no-autoconfig --dry-run --outdir "$DRY_RUN_OUTPUT"
)
```

이 명령은 컴파일·검사만 하며 업로드하지 않는다. dry-run의 대상·binding·산출물을 확인하고 결과를 기록한다. `--config`, `--env-file`, `--autoconfig`와 `--dry-run`은 설치된 Wrangler `deploy --help` 및 [공식 명령](https://developers.cloudflare.com/workers/wrangler/commands/workers/)·[설정](https://developers.cloudflare.com/workers/wrangler/configuration/)을 따른다. 일반 코드 배포에 원격 migration이나 seed를 섞지 않는다.

## 승인 후 배포와 확인

별도 실행 승인을 받은 뒤 확인한 동일 config와 필요한 옵션으로 실행한다. 앞서 확인한 변수에 같은 승인 대상 값을 설정한다.

```bash
(
: "${OPERATING_CONFIG:?승인된 운영 config 경로 필요}"
TARGET_OPTIONS=(--config "$OPERATING_CONFIG")
if [[ -n "${OPERATING_ENV:-}" ]]; then TARGET_OPTIONS+=(--env "$OPERATING_ENV"); fi
if [[ -n "${OPERATING_ENV_FILE:-}" ]]; then TARGET_OPTIONS+=(--env-file "$OPERATING_ENV_FILE"); fi
npx wrangler deploy "${TARGET_OPTIONS[@]}" --no-autoconfig
)
```

새 deployment ID, Worker version, 트래픽과 Git SHA·빌드 결과를 연결한다. 실제 제공된 index가 가리키는 JS/CSS의 해시와 바이트를 해당 빌드와 대조한다. 주 화면과 직접 접속 SPA fallback, `GET /api/runtime/health`, `GET /api/admin/auth/config`의 인증 설정, 쿠키 없이 `X-Bjj-Request: 1` 헤더를 보낸 `GET /api/admin/me`의 JSON 401과 미등록 API의 JSON 404를 확인한다. HTML 200만으로 기능 성공을 판정하지 않는다. 새 세션과 기존 탭·설치된 PWA 재열기를 구분한다. 로그인 UI 초기화는 임시 challenge를 만들 수 있으므로 단순 HTTP 확인과 분리한다. 실제 Google 로그인·인증된 조회/저장·실기기 확인은 별도 승인과 증거가 있을 때만 기록한다.

지속 기기 연결의 추가 스키마 적용, 호환 Worker, 명시적 활성화와 복구는 [기기 전환 절차](kiosk-devices.md#지속-연결-전환과-복구)를 따른다. 호환 Worker의 목록 정책 값에 따라 발급 화면은 활성화 전 90일, 활성화 후 지속 연결을 안내한다. 기기별 쿠키 갱신·기존 만료 경계 관찰과 물리 태블릿 확인은 별도 승인 및 증거가 필요하다.

## 롤백과 D1 복구

운영 DB의 0010 적용은 [#96 검수](https://github.com/ninezero90hy/bjj-member-manager/issues/96#issuecomment-6593386437)와 [#74 후속 기록](https://github.com/ninezero90hy/bjj-member-manager/issues/74#issuecomment-6593386771)으로 확인됐다. 당시 백업 예외로 해당 회차 복구본은 없었고 과거 백업·Time Travel의 금액 정화는 미실행이다. 이 예외를 이후 백업 생략 승인으로 사용하지 않는다.

1. 현재 배포와 이전에 동작이 확인된 version, 트래픽, 스키마·binding·assets 호환성을 확인한다. 기존 쓰기 차단 수단이 실제 존재하는지, 진행 중 요청과 멱등 미확정 처리 및 재개 방법을 확인한다.
2. 장애 판정과 실행 승인을 받는다. 호환성을 확인할 수 없거나 0010 이전 Worker처럼 호환되지 않으면 중단하고 안전한 수정본 또는 복구 판단으로 인계한다. 0010 적용 후 호환되지 않는 구 Worker나 과거 DB로 자동 롤백하지 않는다.
3. 배포 전과 동일하게 승인된 config, 해당하는 이름 있는 환경과 필요한 env-file을 확인한 뒤 아래 명령으로 확인된 버전을 선택하고 배포·트래픽·자산·HTTP 계약을 다시 확인한다. [Cloudflare 롤백](https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/)은 새 deployment로 선택 version에 트래픽을 보내며 연결된 D1을 되돌리지 않는다. 기존 페이지의 자산 불일치 가능성도 확인한다.

0023의 예약 슬롯에 이용권이 저장된 뒤에는 슬롯을 해석하지 못하는 구 Worker 버전으로 단독 롤백하지 않는다. 구 버전은 예약 시작일부터 새 기간 대신 기존 만료권을 조회·저장 대상으로 삼을 수 있다. 같은 스키마를 읽고 한국 날짜 전환·예약 환불·출석 연결을 보존하는 호환 버전이나 수정 배포를 격리 D1에서 검증한다. 이미 저장된 예약·구매·결제·환불·출석을 대조하고 배포 및 복구 결정에 영향을 기록한다.

#379 배포는 점검을 켠 상태에서 `0024_session_membership_reservations.sql` 적용을 확인하고 그다음 호환 Worker를 올린다. 조기 소진 감사 및 다음 날 출석의 계약 연결을 격리 D1에서 미리 검증한다. 적용 뒤 새 유형 예약을 저장했다면 0023까지만 지원하는 Worker로 단독 복귀하지 않는다. 해당 버전에는 조기 시작한 횟수권의 출석 상품 연결과 대기 중 잔여 변경 제한이 없다. 점검을 유지하고 같은 스키마와 동작을 지원하는 수정본으로 복구한다.

```bash
(
: "${OPERATING_CONFIG:?승인된 운영 config 경로 필요}"
: "${ROLLBACK_VERSION_ID:?확인된 정상 version ID 필요}"
TARGET_OPTIONS=(--config "$OPERATING_CONFIG")
if [[ -n "${OPERATING_ENV:-}" ]]; then TARGET_OPTIONS+=(--env "$OPERATING_ENV"); fi
if [[ -n "${OPERATING_ENV_FILE:-}" ]]; then TARGET_OPTIONS+=(--env-file "$OPERATING_ENV_FILE"); fi
npx wrangler rollback "$ROLLBACK_VERSION_ID" "${TARGET_OPTIONS[@]}"
)
```

Worker 버전 전환과 D1 백업·Time Travel 복원은 독립 절차다. 복원은 데이터를 덮어쓰므로 대상·쓰기 중단·복구본·승인과 복원 후 검증을 [백업·복구 안내](database-backup-recovery.md)에서 따로 확인한다. Wrangler migration 실패 시 해당 실패 migration의 롤백이 전체 회차의 자동 복구나 검증된 복구본을 보장하지 않는다. [D1 Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/)

## GitHub 운영 작업과 점검 · #333

[운영 점검 이슈](https://github.com/ninezero90hy/bjj-member-manager/issues/333)의 GitHub 워크플로를 설치한 뒤 운영 앱 배포와 운영 D1 유지보수는 **Actions → Production operations → Run workflow**에서 실행한다. 문구·디자인, 긴급 수정, 한 지점의 운영 자료 변경에도 전 지점에 같은 점검을 적용한다.

### 최초 전환 준비

1. 별도 승인된 최초 전환에서 운영 백업과 복구 대상을 확인한다. 운영 D1에 `0021_production_maintenance.sql`을 적용하고, `MAINTENANCE_ENABLED=true`를 설정한 호환 Worker와 웹 자산을 올린다. 이 두 준비가 끝나야 읽기 전용 상태 API와 업무 차단을 확인할 수 있다. 첫 적용과 이전 앱을 이미 열어 둔 화면의 전환은 계획된 별도 점검으로 관리한다. 다음 작업부터 이 워크플로를 사용한다.
2. GitHub의 `production` 환경은 `main` 배포만 허용하도록 설정한다. 환경 비밀값에는 승인된 운영 전용 `CLOUDFLARE_API_TOKEN`과 `BJJ_PRODUCTION_WRANGLER_CONFIG`를 등록한다. Wrangler 설정은 저장소 루트에서 읽을 수 있는 JSON이며 실제 운영 Worker·D1 binding과 `workers/index.ts`, 빌드 자산 경로, `/api/*`의 Worker 우선 처리, 운영 HTTPS 출처, `APP_ENV=production`, `MAINTENANCE_ENABLED=true`를 포함한다. 운영에 필요한 공개 설정 값을 모두 포함하고 테스트 날짜와 미리보기는 구성하지 않는다. 비밀값은 설정 및 실행 로그에 출력하지 않는다.
3. Actions 변수 `BJJ_PRODUCTION_OPERATOR_IDS`에 실행할 GitHub 계정의 숫자 ID를 쉼표로 구분해 등록한다. 워크플로는 `main`에서 허용된 운영 담당자가 실행한 새 요청만 처리한다. 저장소를 비공개로 운영할 때 GitHub 환경을 지원하는 요금제가 필요하다. [GitHub 환경 설정](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/manage-environments)

### 자동 점검과 수동 해제

- 작업에서 `deploy`(운영 앱), `migrate`(D1 스키마), `apply-data`(검토된 D1 자료 변경), `rollback`(검증된 Worker 버전 복귀)을 선택한다. `deploy`는 해당 main SHA의 CI 성공을 확인한다. `apply-data`는 main의 `ops/production-data/`에 등록된 검토 완료 SQL 파일을 사용한다. 실제 회원 정보나 제어 테이블 변경을 SQL 파일에 넣지 않는다.
- GitHub 실행이 D1에 점검을 켜고, 서비스 상태 응답에서 같은 작업 ID가 확인되면 이미 처리 중인 요청을 기다린다. 업무 변경은 D1에 기록된 진행 중 요청이 모두 끝난 뒤 시작한다. 결과가 미확정이면 점검을 유지하고 변경을 멈춘다.
- 여러 작업이 등록되면 GitHub가 순서대로 실행한다. 성공한 실행 요약에 작업 ID와 트래픽 100%를 처리하는 Worker 버전이 표시된다. DB 연결 확인은 업무 레코드를 읽거나 쓰지 않는 점검 상태 확인으로 수행한다.
- 모든 운영 작업이 끝나면 같은 워크플로에서 `release`를 선택하고 마지막 성공 실행의 **Operation ID**를 `expected_operation`에 입력한다. 이전 ID, 진행·대기 중인 다른 운영 작업, 트래픽 버전 변경, DB 연결 확인 실패 또는 미확정 요청이 있으면 점검을 유지한다. 정상 확인 뒤에만 같은 ID의 점검을 해제한다.
- 배포나 D1 확인이 실패하면 실행 요약에서 실패 단계를 확인한다. GitHub 이슈 알림을 받은 운영 담당자가 수정 배포 또는 확인된 Worker 복귀를 결정한다. 원격 변경 명령이 시작된 뒤 실패나 취소가 발생하면 Cloudflare에서 실제 반영 여부와 종료를 먼저 확인한다. 결과를 기록한 GitHub 실행 링크를 `target`, 중단된 작업 ID를 `expected_operation`에 넣어 `reconcile`을 실행한다. 이 작업은 정지된 제어 상태만 풀고 점검을 유지한다. 원격 변경을 시작하기 전에 중단됐다면 종료된 실행의 정확한 작업 ID로 다음 운영 작업을 올릴 수 있다. 이전 실행의 재실행은 새 승인으로 사용하지 않는다.
- 미확정 기록은 시간 경과로 제거하지 않는다. 이미 저장한 출석·회원·구매는 같은 요청의 확정 응답으로 이전 미확정 기록과 연결한다. 그 밖에는 해당 시간의 요청과 기록된 내부 영수증 식별자를 저장 근거와 대조한다. 근거만으로 확정할 수 없는 경우 운영 변경을 보류한다. 운영 D1 기록의 정리·복원은 그 대상과 작업의 별도 승인 및 [DB 복구 실행서](database-backup-recovery.md)를 따른다.
