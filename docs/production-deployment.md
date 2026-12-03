# 운영 배포와 복구 실행서

이 문서는 담당 운영자의 대상 확인과 승인된 실행을 위한 절차다. 문서나 로컬 검사 통과는 배포·원격 DB 작업의 승인이 아니다. 실제 설정·접근 방법·담당자는 운영자에게 확인하고 자격 증명, DB 식별값, 실제 회원 자료를 예시·로그·이슈에 복제하지 않는다.

## 대상과 확인된 기록

- 추적된 `wrangler.jsonc`의 `production`은 DB binding이 없는 자리표시자다. `npm run build`의 Wrangler dry-run은 `development` 설정이며 운영 대상 검증이나 업로드가 아니다.
- `wrangler.remote.example.jsonc`는 과거 원격 가상 조회, `wrangler.google-auth.example.jsonc`는 과거 인증 측정 예시다. 후자의 측정 진입점·자리표시자를 현재 운영 설정으로 간주하지 않는다. [당시 기록](google-auth-remote-development.md)을 보존한다.
- [2026-11-27 운영 기록](https://github.com/ninezero90hy/bjj-member-manager/issues/67#issuecomment-7205564595)은 Worker `bjj-member-manager-development-google-auth`, SHA `3b42903e9dbc227bd7cd0945c2faf9526176b353`, version `ded54373-5572-4041-aba8-53523d732b2d`의 100% 트래픽과 HTTP 16건·JS/CSS 바이트 대조를 기록한다. 실제 브라우저 렌더·Google 로그인·인증 조회·저장은 그 회차의 확인 범위가 아니다.
- 기준 main `57437825c71265e73fb63cc44149fa97aca01732`의 [CI](https://github.com/ninezero90hy/bjj-member-manager/actions/runs/45995988422)는 해당 소스 검사이며 위 운영 배포 증거가 아니다. 최신 운영 버전과 실제 config 경로는 이 기록만으로 확정할 수 없다. 운영자가 제공한 읽기 전용 메타데이터 또는 승인된 기록과 대조하고 없으면 확인된 마지막 회차만 기록한다.

## 배포 전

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
