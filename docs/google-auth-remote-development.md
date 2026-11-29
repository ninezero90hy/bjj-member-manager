# Google 인증용 원격 개발 환경 당시 기록 (2026-10-05~06)

## 2026-10-05 배포 위치와 당시 상태

SPA와 API를 Cloudflare Workers Free의 **동일한 HTTPS 출처**에서 제공한다. 별도 서버 인스턴스나 Cloudflare Pages를 추가하지 않고 하나의 Worker에 Vite 빌드의 정적 파일과 기존 인증 API를 함께 배포했다.

- 당시 개발 화면: <https://bjj-member-manager-development-google-auth.gkoreamanr.workers.dev/login>
- Worker: `bjj-member-manager-development-google-auth`
- D1: 같은 이름의 별도 원격 개발 DB. 기존 원격 가상 조회 DB와 로컬 DB에서 분리한다.
- 배포일: 2026-10-05. 확인 버전: `80ec6455-f6b7-4a16-8103-28a3a8b98039`.

Google OAuth 클라이언트의 승인된 JavaScript 출처에 위 HTTPS 출처를 추가했고, 기존 로컬 출처도 유지했다. 실제 클라이언트 ID·Cloudflare 계정/DB ID는 Git 제외 설정에서 관리한다. 유료 플랜 변경 없이 개발 환경을 배포했다.

인증 DB에는 마이그레이션 `0001`, `0002`를 적용했다. 가상 자료는 4개 지점·지점당 100명이며 최초 총관리자 1명을 원격의 검증된 등록 신청으로 승인했다. 로컬에서 승인한 총관리자를 원격 DB에 복사하지 않았다. 실제 회원 등록·회원권 변경·출석 저장과 실제 키오스크 인증은 이번 배포 범위에 포함하지 않는다.

## 요청 처리 구조

| 주소                                                     | 처리 대상                           | 접근 범위                                           |
| -------------------------------------------------------- | ----------------------------------- | --------------------------------------------------- |
| `/login`, `/admin/accounts`, `/kiosk/suwon` 등 화면 경로 | `dist/client`의 SPA 정적 파일       | HTML·JS·CSS는 공개. 관리자 화면은 세션 확인 후 진입 |
| `/api/*`                                                 | `workers/admin-auth-measurement.ts` | 인증·권한·가상 자료 보호 규칙을 적용                |
| Worker의 `DB` binding                                    | 별도 원격 D1                        | 브라우저에서 DB에 직접 접속하지 않음                |

`assets.not_found_handling=single-page-application`으로 화면의 직접 URL 접근을 지원한다. `assets.run_worker_first=["/api", "/api/*"]`로 API 요청은 Worker가 먼저 처리한다. 존재하지 않는 API는 JSON 404를 반환하며 SPA HTML로 바꾸지 않는다.

인증이 켜진 관리자·회원 조회는 세션과 현재 지점 권한을 확인한다. 기존 가상 키오스크 POST 조회의 개발 예외는 유지한다. 이는 실제 태블릿 기기 인증이나 출석 저장을 구현했다는 의미가 아니다. 정상적으로 계측한 API 요청 합계에는 가상 fixture 표식 확인을 위한 보호 조회 1회가 포함된다. D1 실패 응답에는 불완전한 계측 합계를 반환하지 않는다.

## 설정과 재배포

아래는 2026-10-05 원격 개발 회차의 기록이다. 같은 이름 `bjj-member-manager-development-google-auth`는 후속 실제 운영 대상에도 사용됐다. 이 예시를 현재 운영 설정이나 재배포 승인으로 사용하지 말고 [운영 배포 실행서](production-deployment.md)에서 대상·설정·승인을 확인한다.

추적되는 템플릿은 [`wrangler.google-auth.example.jsonc`](../wrangler.google-auth.example.jsonc)이며 ID·클라이언트·출처는 자리표시자다. 실제 설정은 `.wrangler/remote/google-auth-spa/wrangler.jsonc`에 보관한다. 해당 위치에서는 다음 상대 경로를 사용한다.

- `$schema`: `../../../node_modules/wrangler/config-schema.json`
- `main`: `../../../workers/admin-auth-measurement.ts`
- `assets.directory`: `../../../dist/client`
- `migrations_dir`: `../../../migrations`

`APP_ENV=development`, `PREVIEW_ENABLED=true`, `AUTH_ENABLED=true`, `AUTH_MEASUREMENT_ENABLED=true`를 유지한다. `AUTH_ORIGIN`과 Google의 허용 JavaScript 출처는 실제 Worker HTTPS 출처와 정확히 일치해야 한다. `GOOGLE_CLIENT_ID`는 웹 클라이언트의 공개 ID이며 client secret은 사용하지 않는다.

빌드가 생성하는 기본 배포 설정과 이 환경을 혼동하지 않도록 아래 명령에서 **별도 config를 명시**한다. 기본 `wrangler.jsonc`나 기존 `wrangler.remote.example.jsonc`로 이 환경을 배포하지 않는다.

**경고:** 아래는 당시 명령 원문이다. 같은 이름이 현재 운영 대상에도 사용되므로 실행하지 말고 [운영 배포 실행서](production-deployment.md)에서 현재 대상·설정·승인을 확인한다.

```bash
npm run build
npx wrangler deploy \
  --config .wrangler/remote/google-auth-spa/wrangler.jsonc \
  --env-file .env.worker.example \
  --dry-run --outdir .wrangler/remote/google-auth-spa/bundle \
  --minify --no-autoconfig
npx wrangler deploy \
  --config .wrangler/remote/google-auth-spa/wrangler.jsonc \
  --env-file .env.worker.example \
  --minify --no-autoconfig
```

최초 준비 시 새 DB의 업무·인증 테이블이 비어 있는지 확인하고 스키마 적용 후 내보내기를 보관했다. `npm run prepare:fixtures:remote`의 capacity fixture를 **새 DB에만** 넣었으며, 4지점·400명·seed 표식 1건·마이그레이션 2건·활성 관리자 0명·외래 키 위반 0건을 확인했다. 기존 DB에 이 seed를 반복 적용하는 절차로 사용하지 않는다.

## 배포 검증과 남은 작업

2026-10-05 배포 후 HTTP 13개 사례를 확인했다.

- 루트·로그인·관리자·지점 키오스크 직접 URL과 JS/CSS 정적 파일: 200.
- 인증 설정과 가상 D1 health: 200. 설정 확인은 실제 로그인 성공과 구분한다.
- 쿠키 없는 관리자 세션·관리자 목록·가상 회원 조회: 401 및 `no-store`.
- 동일 출처 challenge: 200. HTTPS의 `__Host-`·Secure·HttpOnly·SameSite 쿠키 속성 확인.
- HTML 탐색 헤더로 호출한 미등록 API: HTML 대신 JSON 404.

실제 Chrome에서 Google 로그인 버튼 표시와 미로그인 `/admin/accounts` 접근의 `/login` 이동도 확인했다. 로그·화면 증빙·HTTP 검증 결과는 Git 제외 `.wrangler/remote/google-auth-spa/`에 보관하며 Google 토큰·쿠키 원문·계정 개인정보는 HTTP 보고서에 남기지 않는다.

### 원격 등록 신청과 최초 총관리자 승인

2026-10-05 사용자가 지정 계정으로 원격 Google 로그인을 시도한 뒤 승인 대기 신청이 표시됐다. 해당 DB의 신청이 지정 이메일과 일치하고, 검증된 Google subject를 가지며, 대기 중·만료 전인 것을 확인했다. 기존 실제 총관리자가 없고 정확한 가상 fixture 표식만 있는 새 개발 DB에서 기존 bootstrap의 총관리자 중복 방지 조건을 적용했다.

신청의 검증된 subject를 직접 선택하여 총관리자 생성·신청 승인·`admin_bootstrap` 감사 기록을 단일 D1 batch로 저장했다. 이메일만으로 계정을 생성하거나 공개 로그인 API에서 자동 승격하지 않았다. 신청과 계정의 subject·이메일 일치, 승인 ID 연결, 활성 총관리자 1명·버전 1, 감사 actor/target·역할·버전 일치, 4지점·400명 보존·외래 키 위반 0건을 확인했다. 실제 식별자·개인정보는 추적 문서에 기록하지 않는다.

승인 대기 안내는 Google 인증 실패가 아니다. 미승인 로그인에서는 업무 세션을 발급하지 않으며 관리자 승인은 로그인 세션을 대신 만들지 않는다. 승인 후 화면의 **로그인 다시 시도**를 누르고 같은 Google 계정으로 재로그인해야 한다. 로컬 전용 `scripts/bootstrap-admin.ts`를 원격 DB용으로 실행하지 않는다.

### 승인 후 원격 로그인 확인

2026-10-06 사용자가 승인 후 원격 Google 로그인 성공을 확인했다. 원격 D1에서도 승인 계정과 연결된 세션 발급 기록 1건을 읽기 전용으로 확인했다. 이 발급 기록은 현재 세션이 계속 활성 상태라는 증거로 사용하지 않으며 토큰·쿠키·Google subject 원문을 조회하지 않았다.

2026-10-06 [관리자 접근 상세 검증](admin-access-validation.md)을 완료했다. 실제 Google 로그인·재인증·로그아웃의 브라우저 기록 11건과 별도 가상 관리자 HTTP 24건을 구분했다. 실제 세션 교체·폐기를 D1에서도 확인했으며 가상 계정의 지점 권한 제거·재배정·비활성화는 동일 쿠키의 다음 요청부터 반영됐다. 총관리자 권한과 가상 회원 400명은 유지했고 임시 계정·세션은 비활성화·폐기하며 감사 이력을 보존했다.

2026-10-06 당시 검증 페이지는 `npm run build` 다음 `npm run prepare:auth-harness:remote`로 명시적으로 추가하고 위 별도 config로 배포한다. 확인 버전은 `671db2ec-75f0-4bf5-8462-8208a20e7c7c`다. 일반 빌드에는 포함하지 않으며 실제 Google 검증을 우회하는 API를 추가하지 않는다.

실제 Google 인증의 원격 측정·현재 CPU 미충족·캐시 조건·로그 대조는 [Google 인증 CPU 개선·재측정](google-auth-cpu-improvement.md)을 따른다. 이전 회차는 [실제 Google 인증 실측](google-auth-measurement.md)에 보존한다. 이슈 [#4](https://github.com/ninezero90hy/bjj-member-manager/issues/4)의 완료 기준과 [PR #22](https://github.com/ninezero90hy/bjj-member-manager/pull/22)의 상태를 확인한 뒤 후속 업무에 착수한다. 회원 등록·검색·상세 이슈 #5는 아직 착수하지 않았다.

관련 안내: [관리자 인증](admin-auth.md), [가상 세션 실측](admin-auth-measurement.md), [실제 Google 인증 실측](google-auth-measurement.md). 공식 자료: [Workers SPA 라우팅](https://developers.cloudflare.com/workers/static-assets/routing/single-page-application/), [Workers Static Assets](https://developers.cloudflare.com/workers/static-assets/).
