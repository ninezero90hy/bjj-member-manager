# MAT · 주짓수 회원 관리

Vite + React + TypeScript SPA로 만드는 다지점 주짓수 도장 회원 관리 프로젝트입니다.

**기본 실행은 개발·테스트 D1의 가상 미리보기입니다.** Google 관리자 로그인·세션·총관리자 계정 관리·지점 권한 검사를 구현했고 실제 Google 계정의 로컬 로그인과 최초 총관리자 등록을 확인했습니다. 새 환경에서는 별도 OAuth 설정과 총관리자 등록이 필요합니다. 인증된 회원 등록·수정·탈퇴·조회, 지점 상품 관리, 회원권 구매·연장·수기 결제·직접 기간 조정·보상 연장·환불 기록과 이용 중지·휴회 등록/취소/조기 복귀를 D1에 연결했습니다. 태블릿 등록·인증·해제와 등록 기기의 후보 조회·선택·출석 원자적 저장·동일 키 재시도를 구현했습니다. 인증된 관리자의 날짜별·회원별 출석 조회, 사유 필수 수동 출석·시각 정정과 감사 조회도 연결했습니다. [관리자 출석 안내](docs/admin-attendance.md)를 따릅니다. 실제 오늘 출석·이용 중 회원·만료 예정 목록과 상세/연장 이동은 [홈 집계 안내](docs/admin-dashboard.md)를 따릅니다. 실제 회원 정보를 입력해 운영하는 단계가 아닙니다.

[#74 금액 제거](docs/money-removal.md)는 기존 개월권 선택·등록/연장·결제 수단·메모·결제 이력을 유지하며 상품·구매·결제·환불의 금액 입력·표시·응답과 과거 구조화 금액만 제거한다. 원격 DB 전환·과거 백업 정화·배포는 별도 운영 범위다.

관리자 화면에 복귀한 직후 메뉴를 다시 선택해야 하는 문제를 수정했습니다. 복귀 재확인 중에도 같은 지점의 일반 메뉴를 선택할 수 있고, 권한이 확인된 뒤 마지막 선택이 열립니다. 이 문제를 계기로 검토한 링형 표시 변경은 취소했습니다. [탭 복귀 수정 PR #109](https://github.com/ninezero90hy/bjj-member-manager/pull/109) · [#67 결정 기록](https://github.com/ninezero90hy/bjj-member-manager/issues/67) · [공통 로딩바 안내](docs/architecture.md#브라우저-공통-로딩-표시)

## 운영 구성과 현재 상태

운영 API는 **Cloudflare Workers Free**, 영구 데이터 원본은 **Cloudflare D1 Free**로 결정했습니다. Vite + React + TypeScript SPA를 유지하며 월 서비스 비용 0원을 목표로 합니다. 관리자 저장 완료 후 별도 태블릿의 다음 조회에서 최신 정보를 확인하는 방식입니다.

GitHub는 소스·마이그레이션·가상 테스트 자료·로드맵을 관리합니다.

Workers·D1 개발 환경, 업무 스키마와 가상 seed, 관리자·키오스크의 D1 읽기 전용 조회를 연결했습니다. 개발·테스트 설정과 가상 데이터 표식을 확인한 뒤 조회 API가 열립니다. 각 요청은 D1을 다시 읽고 응답은 `no-store`로 반환합니다. 기존 원격 가상 조회 Worker는 **조회 API만** 제공하며, 측정용 D1에 네 지점 각 100명·총 400명의 가상 자료를 사용합니다. 별도 인증 개발 Worker·D1은 같은 규모의 가상 자료와 동일 HTTPS 출처의 SPA·API를 제공합니다. 인증 설정과 확인 기록은 [원격 인증 개발 안내](docs/google-auth-remote-development.md), 측정 결과는 아래 「D1 개발 환경과 검증」에서 구분합니다.

원격 가상 조회의 CPU 병목을 확인해 한국 날짜 포맷 설정을 재사용하고 표식·지점 확인 SQL을 통합했습니다. 조회마다 SQL이 한 번씩 줄었으며 동일한 4지점·400명·5분 조건으로 재측정했습니다. 기존 로컬 15명 fixture와 개발 DB는 유지했고, 원격 재측정도 기존 가상 데이터로 수행했습니다. 측정 절차·결과와 남은 범위는 [원격 가상 조회 검증](docs/remote-validation.md)에 기록합니다. 이 측정을 운영 인증·출석 저장이나 무료 운영 보장으로 표시하지 않습니다.

네 지점·하루 400명 이용 가정의 조회 예산은 요청 5.1%·D1 읽기 16.916%입니다. 오류·수동 복구와 별도 임시 Worker의 합성 서명·Google 공개키 CPU 사전 진단도 완료했습니다. 이 사전 진단에는 실제 로그인 전체 경로를 포함하지 않았으며 진단 Worker는 측정 후 제거했습니다. 후속 동일 조건 280회는 로그·추적 기록을 합쳐 CPU 280/280건을 대조했고 최대 6ms로 확인했습니다. 이전 회차의 미확인 기록은 보존합니다. 가상 조회 결과와 남은 완료 기준은 원격 검증 5단계와 [이슈 #20](https://github.com/ninezero90hy/bjj-member-manager/issues/20)에서 관리합니다.

업무 규칙은 [기능 명세](docs/requirements.md), 구조·API 계약은 [아키텍처](docs/architecture.md), 작업 순서와 진행 상태는 [로드맵 이슈 #1](https://github.com/ninezero90hy/bjj-member-manager/issues/1)과 연결된 이슈·PR을 기준으로 합니다.

## 실행

Node.js 24 이상과 npm을 사용합니다. `.nvmrc`에 권장 버전을 지정했습니다. 최초 실행 시 로컬 DB를 준비합니다.

```bash
npm install
npm run db:migrate:development
npm run db:seed:development
npm run dev
```

이미 로컬 DB를 준비했다면 `npm run dev`만 실행합니다. **Cloudflare 로그인은 로컬 실행에 필요하지 않습니다.** 시드를 다시 실행해도 기존 변경을 덮어쓰지 않습니다.

개발 서버 기본 주소는 `http://127.0.0.1:5173`입니다. Vite가 화면과 실제 로컬 Workers 런타임을 함께 실행합니다. 포트가 사용 중이면 터미널에 표시한 주소를 확인하세요.

| 주소                                        | 화면                                                   |
| ------------------------------------------- | ------------------------------------------------------ |
| `/admin`                                    | 지점별 가상 회원 현황·만료 예정 회원                   |
| `/admin/suwon/members`                      | 이름·전화번호 검색, 회원 상태 필터                     |
| `/admin/suwon/members/fixture-suwon-active` | 현재 이용기간·이전 기간·구매·결제·변경 이력            |
| `/admin/suwon/attendance`                   | 출석 조회 미구현 안내                                  |
| `/admin/suwon/settings`                     | 개월 단위 상품·조회 시각                               |
| `/admin/suwon/development`                  | 현재 미리보기와 개발 예정 기능                         |
| `/kiosk`                                    | 지점 선택                                              |
| `/kiosk/:branchSlug`                        | 지점별 태블릿 번호 입력·회원 선택·회원권 조회 미리보기 |

가상 데이터의 기준일은 **2026-10-05**이며 실행 날짜에 맞춰 계약 날짜를 이동하지 않습니다. 수원 태블릿에서 `1001`은 같은 전화번호를 공유하는 두 회원, `1003`은 만료, `1004`는 10/04~10/06 휴회, `1005`는 시작 전, `1006`은 회원권 없음, `1007`은 환불 이용 중지 예시입니다. 날짜가 지나면 표시 상태도 바뀝니다. 광주의 `1001`은 광주 회원만 조회합니다.

터치와 숫자 키보드를 지원합니다. 조회 결과는 5초 뒤, 입력·선택 화면은 무입력 30초 뒤 초기화합니다. **출석 기록은 생성되지 않습니다.**

## 지점 설정

`src/config/branches.ts`의 `branches` 배열에 지점을 추가하고 다시 빌드하면 관리자 목록과 키오스크 URL에 반영됩니다. 아래 세 지점은 변경 가능한 예시이며 개수 제한은 없습니다.

```ts
{ id: 'rouge-suwon', slug: 'suwon', name: '수원점' },
{ id: 'rouge-gwangju', slug: 'gwangju', name: '광주점' },
{ id: '10thplanet-seongnam', slug: 'seongnam', name: '성남점' },
```

`id`는 데이터 연결용 고유 값, `slug`는 URL용 영문 소문자·숫자·하이픈, `name`은 표시 이름입니다. ID와 slug는 각각 중복될 수 없습니다. 연결 후 ID를 유지하세요. 가상 미리보기에서는 첫 지점이 `/admin`의 기본 진입 지점이고, 인증 환경에서는 서버가 반환한 허용 지점 중 첫 지점으로 진입합니다. 관리자 화면에서 지점 설정을 저장하는 기능은 없습니다.

지점별 회원·상품은 D1의 `dojo_id`로 구분합니다. 새 지점을 조회하려면 앱 설정과 D1의 `dojos` 등록을 함께 준비해야 합니다. 현재 가상 seed는 위 세 지점만 포함하며 앱 설정만으로 DB를 자동 변경하지 않습니다. 빈 지점의 회원·상품은 빈 목록을 표시합니다.

회원은 고유 ID로 식별하며 전화번호·뒤 4자리 중복을 허용합니다. 다른 지점의 회원 ID로 상세·이력을 조회하면 404를 반환합니다. 각 태블릿에 `/kiosk/suwon`, `/kiosk/gwangju`, `/kiosk/seongnam`을 저장합니다. 인증을 켜면 관리자 조회는 현재 계정의 지점 권한을 검사합니다. URL 선택만으로 권한이 생기지 않습니다. 인증 비활성 태블릿은 가상 조회를 제공하고 인증 환경에서는 등록 기기의 권한과 제한된 회원 후보 조회·선택을 제공합니다. 등록 기기 출석은 서버의 현재 이용 조건과 일일 유일 조건을 검사한 뒤 저장합니다. 원격 운영 전환은 후속 검증 범위입니다.

## D1 개발 환경과 검증

인증 설정·배포는 [동일 출처 원격 개발 안내](docs/google-auth-remote-development.md), 기능 확인은 [관리자 접근 검증](docs/admin-access-validation.md)을 따릅니다. 2026-10-07 [최종 일반 로그인 TTL 실측](docs/google-auth-cpu-improvement.md#일반-로그인-ttl-갱신-최종-확인--2026-10-07)은 같은 캐시에서 최초8ms·반복4ms·실제 만료 후 갱신3ms와 공개키 fetch 기록을 확인했습니다. 일반 인증 단계15건의 CPU·독립 D1 대조와 엄격 TTL 검증이 모두 통과해 #4의 요청된 인증 구현·CPU·TTL 완료 기준을 확인했습니다. 대기용 반복 조회127건의 별도 기록 한계와 과거 초과·누락은 보존합니다. PR 검토·진행 상태는 [이슈 #4](https://github.com/ninezero90hy/bjj-member-manager/issues/4)와 [PR #22](https://github.com/ninezero90hy/bjj-member-manager/pull/22)를 따릅니다.

일일 요청·D1 가정 예산과 남은 검증은 위 재측정 문서를 따릅니다. **미구현 업무의 계획 쓰기 10,000행/일**을 포함한 예산이며 계정 전체의 실측 소비가 아닙니다. 인증 표본의 통과를 계정 전체 사용량·장기 자료·아직 구현하지 않은 업무 저장의 운영 준비 완료로 확대하지 않습니다.

`npm run dev`는 `@cloudflare/vite-plugin`으로 Vite와 workerd를 함께 실행합니다. 개발 DB 상태는 `.wrangler/state/development/v3`, 테스트 DB는 별도 경로에 보관하며 Git에 넣지 않습니다.

로컬 DB는 SQLite이며 별도 DB 서버나 계정 설정 없이 실행됩니다. 개발 서버를 켠 뒤 [Local Explorer](http://127.0.0.1:5173/cdn-cgi/local/explorer)에서 D1의 `DB`를 선택하면 테이블과 SQL을 확인할 수 있습니다. 포트가 달라지면 실행 로그의 주소에 `/cdn-cgi/local/explorer`를 붙이세요. [로컬 DB 접속 안내](docs/database-development.md#로컬-db-동작과-연결-설정)에 연결 설정, Wrangler SQL 조회, DataGrip·DBeaver 파일 연결과 현재 확인된 제한을 정리했습니다.

빌드 결과를 Wrangler로 확인하려면 다음 명령을 사용합니다.

```bash
npm run build
npm run dev:worker
```

기본 `http://localhost:8787`에서 같은 미리보기 API와 빌드된 SPA를 제공합니다. `/api/runtime/health`는 상수 SQL의 연결·쿼리 메타데이터만 확인합니다. `production`·기본 미설정 환경은 DB binding이 없고 조회를 거절합니다. 빌드와 `build:worker`는 실제 업로드를 하지 않습니다.

[D1 개발 안내](docs/database-development.md)는 마이그레이션·시드 보호·저장 구조를, [Workers 개발 안내](docs/workers-development.md)는 실행·환경 분리·검증 범위를 설명합니다. 이전 원격 health CPU 측정은 당시의 상수 SQL 확인 기록으로 보존하며, 현재 원격 가상 조회 측정은 [별도 검증 문서](docs/remote-validation.md)에서 관리합니다. 실제 Google 로그인·운영 권한·출석 쓰기는 이번 조회 측정에 포함하지 않습니다.

`node scripts/database/remote-capacity.ts`는 기존 fixture를 보존한 측정용 SQL을 Git 제외 경로 `.wrangler/remote/capacity-fixture.sql`에 생성합니다. DB에 연결하거나 적용하지 않으며, 일반 로컬 마이그레이션·seed·검사는 원격 자료를 변경하지 않습니다. 측정용 네 번째 지점 `capacity-fourth`는 원격 가상 API 자료에만 포함하고 앱의 세 지점 설정은 유지합니다.

## 개발 명세

| 문서                                                               | 내용                                       |
| ------------------------------------------------------------------ | ------------------------------------------ |
| [기능 명세](docs/requirements.md)                                  | 확정 업무 규칙과 검증 예시                 |
| [구조와 서버 연동](docs/architecture.md)                           | 데이터 모델·읽기 미리보기·운영 API 계약    |
| [검증 기준](docs/validation.md)                                    | 로컬·CI 검사와 원격 실측의 역할            |
| [D1 개발·DB 접속 안내](docs/database-development.md)               | 로컬 DB 접속·마이그레이션·가상 seed·제약   |
| [Workers 개발 안내](docs/workers-development.md)                   | 로컬 실행·환경 분리·무료 한도와 실측 범위  |
| [원격 가상 조회 검증](docs/remote-validation.md)                   | 400명 조회의 CPU·D1 소비와 측정 제한       |
| [실제 Google 인증 실측](docs/google-auth-measurement.md)           | 로그인 CPU 초과·D1 소비·증거 누락·재측정   |
| [Google 인증 CPU 개선·재측정](docs/google-auth-cpu-improvement.md) | 개선 근거·캐시 상태·세 출처 대조·무료 예산 |
| [개발 로드맵](docs/roadmap.md)                                     | 구현 범위와 GitHub 이슈 관리               |
| [회원권 기간의 법적 근거](docs/reference-membership-period-law.md) | 민법 조문·계약 적용 조건                   |

개발 상태는 [GitHub 로드맵 #1](https://github.com/ninezero90hy/bjj-member-manager/issues/1)과 하위 이슈에서, 화면 기능 설명은 `src/config/features.ts`에서 관리합니다.

## 지금 확인할 수 있는 것

- 관리자·키오스크의 지점별 화면 이동과 가상 회원 검색·상태 필터.
- 현재 이용기간 하나와 이전 기간·구매 당시 조건·결제·환불·휴회·변경 이력 조회.
- 전화번호 뒤 4자리 중복 선택, 가린 이름·회원권 상태·마지막 이용일·남은 일수 표시.
- 미래 휴회는 해당 날짜에만 휴회로 표시하고 환불된 기간은 날짜가 남아도 이용 중지로 표시.
- DB 변경 후 다음 요청에서 최신 값 조회, DB 오류·설정 누락은 실패로 표시.
- 실제 로컬 Workers/D1의 쿼리·지점 경계·제약·재시드 보존·브라우저 흐름 검증.
- Google 승인 계정 로그인·서버 세션·로그아웃과 총관리자의 등록 신청 승인·지점 배정·비활성화. 설정과 단계별 남은 범위는 [관리자 인증 안내](docs/admin-auth.md)를 참고하세요.

## 운영 업무 규칙과 구현 경계

회원권 기간·유료 연장·휴회·보상·관리자 기간 조정·환불·출석의 확정 규칙과 검증 예시는 [기능 명세](docs/requirements.md)를 기준으로 합니다. 회원권 기간의 [민법 근거와 계약 적용 조건](docs/reference-membership-period-law.md)은 별도로 기록했습니다. 업무 저장·권한·원자적 처리·재시도의 API 계약은 [아키텍처](docs/architecture.md)를 따릅니다.

회원·상품 관리와 회원권 구매·수기 결제·직접 기간 조정·보상 연장·환불 기록과 이용 중지·휴회 등록/취소/조기 복귀의 로컬 구현을 완료했습니다. 등록 기기 출석 저장·재확인과 관리자 출석 조회·수동 출석·정정을 구현했습니다. 백업 운영 정책과 가상 자료의 격리 로컬 SQL 전체 복원·업무/권한/실패 검증은 [백업·복구 안내](docs/database-backup-recovery.md)를 따릅니다. 자동 백업 배포·원격 Time Travel 실행·실제 운영 복구는 검증하지 않았습니다. 관리자 인증의 완료 기준과 후속 성능 검증은 [이슈 #4](https://github.com/ninezero90hy/bjj-member-manager/issues/4)·[PR #22](https://github.com/ninezero90hy/bjj-member-manager/pull/22), 전체 착수 순서는 [로드맵 #1](https://github.com/ninezero90hy/bjj-member-manager/issues/1)에서 확인합니다.

현재 미리보기는 D1에 확정된 날짜와 개월 단위 상품을 읽습니다. 인증 화면·API에서는 달력 개월 계산으로 신규 구매·연장을 저장합니다. 회원 상태와 남은 이용 일수는 Worker가 반환한 한국 날짜를 기준으로 표시하며, 미래에 등록한 휴회는 그 날짜에만 휴회 상태로 표시합니다.

## 기술 구성과 폴더

Vite·React·TypeScript·React Router, Lucide React를 사용합니다. Cloudflare Vite 플러그인은 개발 화면과 실제 Workers 런타임을 연결하며 Wrangler는 D1 마이그레이션·로컬 실행·타입 생성·dry-run을 담당합니다. 검사는 Oxlint·Prettier·Vitest·Playwright를 사용합니다.

```text
src/
  components/       공통 레이아웃·표시 컴포넌트
  config/           지점 설정·기능 설명·회원 상태 문구
  domain/           업무 타입·날짜·상태 계산·단위테스트
  hooks/            회원 조회 훅
  pages/            관리자·태블릿·이력 화면
  services/         조회 API 클라이언트·응답 검증
workers/            환경 확인·D1 가상 데이터 읽기 API
migrations/         D1 업무 스키마
fixtures/database/  로컬 전용 가상 SQL seed
scripts/            스타일·Worker·DB 통합 검증·E2E 서버 준비
docs/               기능 명세·설계·로드맵·참고 조사
tests/e2e/          브라우저 흐름 검증
```

## 코드 스타일과 자동 검사

작업·코드 스타일·리뷰 원칙은 [루트 AGENTS.md](AGENTS.md), [프런트엔드 기준](src/AGENTS.md), [Workers 기준](workers/AGENTS.md)을 따릅니다. 서식은 `.prettierrc.json`·`.editorconfig`, 코드 규칙은 `.oxlintrc.json`·TypeScript AST 검사, 타입은 영역별 strict 설정으로 검사합니다. 검사별 역할과 완료 기준은 [검증 기준](docs/validation.md), 문서 링크 검사는 `npm run lint:docs`, 규모별 독립 리뷰·자료 생성은 [상세 리뷰 기준](docs/agents/code-review.md)을 참고하세요.

```bash
npm run format
npm run lint
npm run typecheck
npm run check
npm run test:e2e
```

`check`와 CI의 검사 범위·실행 순서는 [검증 기준](docs/validation.md)을 따릅니다. 로컬 검사와 CI에는 Cloudflare 계정 로그인·실제 회원 데이터가 필요하지 않습니다.

## 검증·빌드

```bash
npm run test
npm run test:worker
npm run test:database
npm run build
npm run preview
```

`test:worker`와 `preview`는 앞서 빌드한 결과를 사용합니다. Vite 빌드는 `dist/client`의 SPA와 `dist/bjj_member_manager_runtime`의 Worker·설정을 생성합니다. `preview`는 빌드 당시 선택된 환경의 로컬 Worker를 실행하며 운영 배포가 아닙니다. 실제 운영 환경은 인증과 업무 API를 구현한 뒤 별도 설정합니다.

브라우저 테스트 최초 실행에는 Chromium이 필요합니다.

```bash
npm run test:e2e:install
npm run test:e2e
```

E2E는 기본 `127.0.0.1:5174`의 별도 서버와 임시 test D1을 사용합니다. 서버 시작 전에 실제 마이그레이션·가상 시드를 적용하고 종료 후 해당 임시 DB만 제거합니다. 기존 개발 DB는 사용하지 않습니다. Worker의 테스트 날짜와 브라우저 시계는 `2026-10-05`로 고정합니다. 기존 서버는 재사용하지 않으며 포트가 사용 중이면 `BJJ_E2E_PORT=5175 npm run test:e2e`로 빈 포트를 지정합니다. `PLAYWRIGHT_CHROMIUM_EXECUTABLE`로 필요한 경우 기존 Chromium 경로를 지정할 수 있습니다. 실제 동작의 준비·입력·증거·정리와 대표 실행은 [검증 절차](docs/validation.md#실제-동작-검증)를 따릅니다.

## 공식 문서

- [Vite 시작하기](https://vite.dev/guide/)
- [React 프로젝트 직접 구성](https://react.dev/learn/build-a-react-app-from-scratch)
- [React Router 설치](https://reactrouter.com/start/declarative/installation)
- [Cloudflare Vite 플러그인](https://developers.cloudflare.com/workers/vite-plugin/)
- [D1 로컬 개발](https://developers.cloudflare.com/d1/best-practices/local-development/)

Google 설정·최초 총관리자 등록은 [관리자 인증 안내](docs/admin-auth.md)를 따릅니다.

회원 등록·검색·상세·이력의 API·멱등 저장과 인증 화면 계약은 [회원 관리 안내](docs/member-management.md)를 참고하세요. 운영 DB 배포·실제 회원 입력과 원격 무료 한도 확인은 별도 범위입니다.

기기 관리의 인증 관리자 태블릿 등록·조회·해제와 감사/멱등 저장은 [기기 관리 안내](docs/kiosk-devices.md)를 따른다. 기기 자격 증명 발급·교체·태블릿 연결과 매 요청 인증, 등록 기기의 후보 조회·선택을 구현했다. 등록 기기 출석 저장·재확인은 [출석 저장 안내](docs/kiosk-attendance.md)를 따른다.

등록 기기의 제한 후보 조회·선택과 현재 회원권 조회는 [등록 기기 조회 안내](docs/kiosk-lookups.md)를 따릅니다. 기기별 호출 제한, 30초 선택 토큰, 후보·결과 개인정보 제한과 초기화를 구현했습니다. #12의 [출석 저장·동일 키 재확인](docs/kiosk-attendance.md)을 연결했습니다. 조회는 30초 무입력 후, 저장 확인 결과는 5초 후 초기화합니다.

`npm run test:backup`은 실제 Wrangler SQL export/import와 복구 후 업무 동작을 검사합니다. 운영 설정을 받지 않는 가상 자료 전용이며 `npm run check`에 포함됩니다.
