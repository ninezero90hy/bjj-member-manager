# MAT · 주짓수 회원 관리

Vite + React + TypeScript로 시작하는 주짓수 도장 회원 관리 프로젝트입니다. 앞서 조사한 회원·회원권 관리, 태블릿 출석과 본인 회원권 조회 기능을 개발 명세와 기본 화면에 포함했습니다.

**현재는 가상 데이터 조회 미리보기입니다.** 비공개 GitHub 저장소의 JSON을 서버에서 읽어 캐싱하는 조회 기능을 연결했습니다. 실제 회원 등록·연장·출석 저장, 관리자 로그인과 태블릿 인증은 아직 연결하지 않았습니다. 실제 회원 정보를 입력해 운영하는 단계가 아닙니다.

## 확정한 운영 구성 — 전환 전

운영 API는 **Cloudflare Workers Free**, 영구 데이터 원본은 **Cloudflare D1 Free**로 결정했습니다. Vite + React + TypeScript SPA를 유지하며 월 서비스 비용 0원을 목표로 합니다. 회원·회원권·출석과 권한은 D1에 저장하고, 관리자 저장 완료 후 별도 태블릿의 다음 조회에서 최신 정보를 확인하도록 합니다.

GitHub JSON 저장·00:10 동기화·브라우저 변경분 배치는 운영 계획에서 제외했습니다. GitHub는 소스·마이그레이션·가상 테스트 자료·로드맵을 관리합니다. 무료 한도와 인증 CPU·출석 부하는 전환 구현에서 검증하며 유료 업그레이드를 전제로 하지 않습니다.

**Workers·로컬 D1 개발 환경과 별도 원격 개발 DB·연결 확인 API를 마련했습니다.** 사용자가 대시보드에서 Free 플랜을 확인한 뒤 개발 Worker를 배포하고 health 20건의 CPU와 가상 SQL 소비를 확인했습니다. D1 업무 스키마와 로컬 개발·테스트 가상 seed도 마련했습니다. 회원 조회 전환·인증·출석 저장은 아직 구현하지 않았습니다. 아래 GitHub 토큰 설정은 현재 가상 회원 화면의 실행에 계속 필요합니다. [기능 명세](docs/requirements.md)와 [전환 설계](docs/architecture.md)를 기준으로 [전환 작업 #20](https://github.com/ninezero90hy/bjj-member-manager/issues/20)에서 진행하며, 실행과 검증 범위는 [Workers 개발 안내](docs/workers-development.md)를 따릅니다.

## 지점 설정

다지점 화면 구조를 적용했으며 실제 저장·인증은 연결 전입니다. 다음 개발의 운영 결정과 진행 상태는 GitHub 로드맵 이슈에서 관리합니다.

`src/config/branches.ts`의 `branches` 배열에 지점을 추가하고 다시 빌드하면 관리자 선택 목록과 지점별 키오스크 URL에 반영됩니다. 아래 세 지점은 변경 가능한 예시이며 개수 제한은 없습니다.

```ts
{ id: 'rouge-suwon', slug: 'suwon', name: '수원점' },
{ id: 'rouge-gwangju', slug: 'gwangju', name: '광주점' },
{ id: '10thplanet-seongnam', slug: 'seongnam', name: '성남점' },
// 추가 예시
{ id: 'branch-yongin', slug: 'yongin', name: '용인점' },
```

`id`는 데이터 연결용 고유 값, `slug`는 URL용 영문 소문자·숫자·하이픈, `name`은 화면 표시 이름입니다. ID와 slug는 각각 중복될 수 없습니다. 데이터를 연결한 뒤에는 ID를 유지하세요. 첫 지점은 `/admin`의 기본 진입 지점입니다. 설정 변경은 소스 변경과 재빌드가 필요하며 관리자 화면에서 설정을 저장하는 기능은 없습니다.

관리자 상단에서 지점을 바꾸면 해당 지점의 현황으로 이동합니다. URL에 지점이 포함되어 새로고침과 직접 접근에서도 선택을 유지합니다. 회원 목록·검색·상세·현황 집계는 해당 지점만 조회합니다. 회원과 상품은 데이터 저장소의 지점별 JSON을 읽어 표시합니다. 초기 상품값은 같지만 파일은 별도이며 실제 상품·출석·회원권 쓰기는 미연결입니다.

키오스크 `/kiosk`는 지점 선택 화면입니다. 각 태블릿에는 `/kiosk/suwon`, `/kiosk/gwangju`, `/kiosk/seongnam`처럼 해당 지점의 URL을 저장합니다. 다른 지점의 회원은 조회되지 않습니다. 등록되지 않은 지점 URL은 안내 화면을 표시합니다. 새 지점은 데이터 저장소의 manifest에 등록하고 지점 파일을 추가해야 합니다. 회원·상품 배열을 비우면 빈 상태로 시작하며, 파일이 누락되면 잘못된 데이터로 판단해 서버 시작을 중단합니다. 테스트용 회원은 해당 지점 JSON에 `branchId`를 지정해 추가합니다. 수원은 기존 6명, 광주와 성남은 각 1명의 독립된 가상 회원 예시입니다.

실제 운영에서는 서버가 관리자의 지점 권한과 기기 등록 지점을 검증해야 합니다. URL의 지점 선택만으로 접근 권한이 생기지는 않습니다.

## 전환 전 미리보기의 비공개 데이터 저장소와 캐시

데이터 저장소: `ninezero90hy/bjj-member-manager-database` (비공개).

```text
manifest.json
branches/
  rouge-suwon.json
  rouge-gwangju.json
  10thplanet-seongnam.json
```

각 지점 JSON에는 `schemaVersion`, `branchId`, `members`, `products`가 있습니다. 회원 ID는 전체 지점에서 고유하고 전화번호·뒤 4자리 중복은 허용합니다. 계약 날짜는 고정된 `YYYY-MM-DD` 값으로 저장하며 로딩 시 오늘 기준으로 이동하지 않습니다. 이전 동적 샘플과 달리 시간이 지나면 정상적으로 만료됩니다.

서버 시작 시 공식 GitHub SDK인 Octokit으로 `DATABASE_REF`(기본 `main`)를 커밋 SHA로 한 번 확정하고, GitHub Contents API에서 그 커밋의 manifest와 지점 파일을 읽습니다. 형식·지점·고유 ID·계약 날짜·상품을 모두 검증한 뒤 메모리 캐시를 생성합니다. 이후 관리자와 키오스크 조회는 캐시만 사용합니다. GitHub 토큰은 서버에만 두며 회원 전체 데이터도 정적 빌드에 포함하지 않습니다. 키오스크 응답은 서버에서 가린 이름과 회원권으로 제한합니다.

**00:10 정기 동기화, 수동 갱신, GitHub 쓰기, 출석 저장은 구현하지 않았습니다.** 저장소 변경은 서버 재시작 후 반영됩니다. 캐시는 서버 프로세스 메모리에만 있으며 서버를 재시작하면 GitHub에서 다시 읽습니다. 초기 접근 실패나 JSON 오류는 서버 시작 실패로 표시하며 로컬 fixture나 빈 데이터로 대체하지 않습니다.

비공개 저장소 조회에는 서버 전용 `DATABASE_GITHUB_TOKEN`이 필요합니다. GitHub의 [fine-grained personal access token](https://github.com/settings/personal-access-tokens/new)을 만들 때 데이터 저장소만 선택하고 **Repository permissions → Contents: Read-only**를 지정합니다. Git 설치·SSH 키·임시 clone은 필요하지 않습니다.

Vite 개발·미리보기 서버는 `.env.example`을 `.env`로 복사한 뒤 빈 `DATABASE_GITHUB_TOKEN`에 발급한 토큰을 설정합니다. 독립 API(`npm run start:api`)는 같은 설정을 `.env.server`에서 읽습니다. 두 파일은 Git에서 제외되어 있습니다. 배포 환경에서는 파일 대신 서버의 비밀 환경 변수로 토큰을 설정할 수 있습니다.

| 설정                    | 용도                                                                                |
| ----------------------- | ----------------------------------------------------------------------------------- |
| `DATABASE_REPOSITORY`   | `owner/repo` 형식의 데이터 저장소. 기존 `git@github.com:owner/repo.git` 설정도 허용 |
| `DATABASE_REF`          | 조회할 브랜치·태그·커밋. 기본값은 `main`                                            |
| `DATABASE_GITHUB_TOKEN` | 비공개 데이터 저장소 읽기용 서버 토큰. 환경 예시에는 값을 넣지 않음                 |

토큰은 `VITE_` 변수·소스·환경 예시에 넣거나 커밋하지 않습니다. 현재는 가상 데이터만 허용하는 미리보기이며 관리자·기기 권한 검증이 없으므로 실제 개인정보 운영에 사용하지 않습니다.

지점을 추가할 때 앱의 `branches.ts`에 설정을 추가하고 데이터 저장소의 manifest와 `branches/<지점ID>.json`도 함께 추가합니다. 데이터 파일을 수정해도 앱 저장소를 커밋하거나 다시 빌드할 필요는 없으며 서버를 재시작하면 됩니다. 지점 설정 변경은 앱 재빌드가 필요합니다.

## 실행

Node.js 24 이상과 npm을 사용합니다. `.nvmrc`에 권장 Node 버전을 지정했습니다.

```bash
npm install
cp .env.example .env
# .env의 DATABASE_GITHUB_TOKEN을 설정한 뒤 실행
npm run dev
```

프로젝트 밖에서 실행한다면 먼저 이동합니다.

```bash
cd /Users/ninezero/Documents/workwpaces/bjj-member-manager
npm run dev
```

개발 서버는 시작할 때 비공개 데이터 저장소를 읽고 조회 API도 함께 제공합니다. 서버용 GitHub 토큰과 저장소 읽기 권한이 필요합니다.

개발 서버 기본 주소는 `http://localhost:5173`입니다. 사용 중인 포트가 있으면 Vite가 표시한 주소를 확인하세요.

| 주소                           | 화면                                                   |
| ------------------------------ | ------------------------------------------------------ |
| `/admin`                       | 가상 회원 현황·만료 예정 회원                          |
| `/admin/suwon/members`         | 이름·전화번호 검색, 회원권 상태 필터                   |
| `/admin/suwon/members/demo-01` | 회원 상세·회원권 기간 계산                             |
| `/admin/suwon/attendance`      | 출석 기록 화면의 빈 상태                               |
| `/admin/suwon/settings`        | 가상 상품 목록·기기 관리 안내                          |
| `/admin/suwon/development`     | 현재 미리보기와 개발 예정 기능                         |
| `/kiosk`                       | 지점 선택                                              |
| `/kiosk/:branchSlug`           | 지점별 태블릿 번호 입력·회원 선택·회원권 조회 미리보기 |

수원 태블릿 화면에서 `5678`은 단일 회원, `1234`는 뒤 4자리 중복 회원, `9876`은 만료 회원, `2468`은 이용 예정 회원, `0007`은 회원권 없는 회원 예시입니다. 터치와 숫자 키보드 입력을 지원합니다. 회원권 조회 후 5초가 지나면 초기화하고, 입력·회원 선택 화면은 30초 동안 입력이 없으면 초기화합니다. **출석 기록은 생성되지 않습니다.**

## Workers·로컬 D1 개발 환경

```bash
npm run build
npm run dev:worker
```

기본 `http://localhost:8787/api/runtime/health`에서 개발용 로컬 D1 연결과 쿼리 메타데이터를 확인합니다. 이 API는 `SELECT 1`만 실행하며 회원·출석 데이터를 읽거나 저장하지 않습니다. 별도의 GitHub 토큰이나 Cloudflare 로그인이 필요하지 않으며 로컬 DB가 원격 D1에 생성되는 것은 아닙니다.

로컬 Worker는 빌드된 SPA도 제공하지만 회원 조회 API는 아직 이관하지 않아 이 주소의 회원 조회는 완료되지 않습니다. 가상 회원 화면은 위의 `npm run dev`로 계속 확인합니다. `production`·기본 미설정 환경은 DB binding이 없고 연결 확인을 거절합니다. `npm run build:worker`는 실제 업로드 없는 dry-run입니다. 별도 원격 개발 Worker는 화면 assets 없이 [연결 확인 API](https://bjj-member-manager-development-remote.gkoreamanr.workers.dev/api/runtime/health)만 제공합니다.

`npm run test:worker`는 실제 로컬 Wrangler·workerd·D1으로 환경별 저장 분리·연결 확인·API와 SPA 경계를 검사합니다. 2026-10-05 원격 health 20건과 API 오류 2건을 확인했고, 정확히 대응한 health CPU 로그의 최대 표시값은 2ms였습니다. 정수 ms의 0은 실제 CPU가 0이라는 뜻이 아니며 HTTP 왕복 시간과 CPU도 구분합니다. D1 운영 소비·인증과 출석 성능은 후속 검증입니다. 첫 배포 요청의 원인 미확정 500과 이후 성공 결과를 포함한 기록은 [Workers 개발 안내](docs/workers-development.md)에 정리했습니다.

## 개발 명세

| 문서                                                               | 내용                                                          |
| ------------------------------------------------------------------ | ------------------------------------------------------------- |
| [기능 명세](docs/requirements.md)                                  | 회원·회원권·휴회·출석·태블릿·설정 기능, 업무 규칙과 완료 기준 |
| [구조와 서버 연동](docs/architecture.md)                           | 계층 분리, 데이터 모델, API 계약, 서버 권한·중복 처리         |
| [D1 개발 데이터 안내](docs/database-development.md)                | SQL 마이그레이션·안전한 가상 seed·제약 통합 검증              |
| [Workers 개발 안내](docs/workers-development.md)                   | 로컬 Worker·D1 실행, 환경 분리, 무료 한도와 실측 범위         |
| [개발 로드맵](docs/roadmap.md)                                     | 현재 구현 범위와 GitHub 이슈 관리 안내                        |
| [코너맨 참고 조사](docs/reference-cornerman.md)                    | 공개 기능·스크린샷 출처, 확인되지 않은 동작 구분              |
| [회원권 기간의 법적 근거](docs/reference-membership-period-law.md) | 민법 조문·계약 적용 조건·안내 문구 초안                       |

개발 작업과 진행 상태는 [GitHub 로드맵 이슈](https://github.com/ninezero90hy/bjj-member-manager/issues/1)와 연결된 하위 이슈에서 관리합니다. 운영 방침·저장 방식·API 계약을 확정한 뒤 해당 기능을 구현하며, 화면의 `src/config/features.ts`는 현재 미리보기와 향후 기능 설명을 담당합니다.

## 지금 확인할 수 있는 것

- 관리자·태블릿의 화면 이동과 반응형 기본 레이아웃.
- 가상 회원 검색·회원권 상태 필터·회원 상세 조회.
- 기간형 상품의 날짜 계산과 연장 시작일 제안. 계산 결과는 저장되지 않습니다.
- 뒤 4자리 조회, 중복 회원 선택, 일부 가린 이름과 회원권 상태·만료일·남은 기간 표시.
- 조회 자동 초기화, 회원 없음 안내, 회원권 미등록·만료·휴회·시작 전 상태.
- 기능 범위 표시와 순수 날짜 계산 단위테스트, 브라우저 흐름 테스트.
- 개발용 Workers·로컬 D1 연결 확인과 환경별 저장 분리 검증.
- D1 업무 스키마·로컬 가상 seed와 참조·중복·재시드 보존 검증. 화면 조회는 전환 전입니다.

## 앞으로 연결할 업무

회원 등록·수정·탈퇴, 회원권 등록·연장과 수기 결제·환불 기록 저장, 휴회 처리, 실제 출석 기록·중복 방지, Google 관리자 로그인·지점 권한, 출석 기기 등록·해제, 변경 이력, 백업·복구입니다. 다지점 기준의 개발 명세를 따르며 관리자 로그인·권한 정책은 [기능 명세](docs/requirements.md)에 정리합니다.

**운영 회원권은 1·3·6개월 등 달력 개월 수로 계산합니다.** 시작일·종료일을 포함하고, 시작일에서 전체 개월 수만큼 지난 월에 같은 날짜가 있으면 그 전날까지, 없으면 그 달의 마지막 날까지 이용합니다. 월말 예외에는 하루를 추가로 빼지 않으며 최소 30일·90일·180일 보장은 별도 약정이 없는 기본 계산에 적용하지 않습니다. [확정 명세와 검증 예시](docs/requirements.md)를 기준으로 날짜 계산은 `src/domain/membership.ts`에서 구현할 예정입니다.

[민법 근거와 계약 적용 조건](docs/reference-membership-period-law.md)도 기록했습니다. 시작일 포함과 토요일·공휴일 자동 연장 제외는 회원 계약에 명시할 조건이며 같은 조건이 없는 기존 계약에 일괄 적용하지 않습니다. 기존 회원권의 약속한 기간·혜택과 확정 종료일은 자동 변경하지 않습니다. 휴회·보상·관리자 기간 조정·환불·출석은 아래 확정한 별도 운영 명세를 따릅니다.

**회원별로 현재의 연속 이용기간 하나와 구매·결제·변경 이력을 관리합니다.** 구매할 때마다 현재·다음 회원권 일정을 따로 만들지 않습니다. 유료 연장은 기존 마지막 이용일 다음 날부터 상품의 달력 개월 수로 계산해 같은 이용기간의 마지막 날을 갱신합니다. 이미 만료됐다면 서버 기준 한국 날짜 오늘부터 새 이용기간을 만들고 종료된 이전 기간은 이력에 보존합니다.

**휴회는 현재 회원권의 이용기간이 유효할 때만 등록합니다.** 서버 기준 한국 날짜 오늘과 휴회 시작일이 모두 현재 이용기간 안에 있어야 합니다. 이용기간이 없거나 만료·시작 전 상태이거나 휴회 시작일이 기간 밖이라면 지점 관리자가 먼저 기간을 확정·연장·조정한 뒤 휴회를 등록합니다. 휴회 종료일은 기존 마지막 이용일을 넘어도 전체 휴회 일수만큼 보상하는 규칙을 유지합니다.

**휴회 기간은 한 번 입력하고 전체 일수만큼 마지막 이용일을 연장합니다.** 시작일·종료일을 모두 포함해 계산하며 휴회 날짜에만 출석을 막습니다. 사유·횟수·기간 제한 없이 허용하고 앞으로의 휴회도 미리 등록할 수 있습니다. 구매 이력의 경계에 따라 4일·3일로 나누거나 다음 회원권 일정을 이동하지 않습니다. 종료된 이전 이용기간에는 휴회를 등록하지 않습니다.

예를 들어 `10/01~10/31`에 1개월을 추가 구매하면 이용기간은 `10/01~11/30`입니다. `10/28~11/03`의 7일 휴회를 등록하면 `10/01~12/07`로 바뀌며, 휴회를 제외한 이용 가능 일수는 기존 61일로 유지됩니다.

**휴회 시작 전 취소는 보상한 전체 일수를 회수하고, 진행 중 조기 복귀는 실제 휴회 일수만 보상합니다.** 복귀일부터 출석할 수 있으며 미사용 휴회 일수만큼 현재 마지막 이용일을 줄입니다. 예를 들어 마지막 이용일 `11/30`에 `11/10~11/12`의 3일 휴회를 등록하면 `12/03`으로 연장됩니다. `11/11`에 복귀하면 실제 휴회는 `11/10`의 1일이므로 2일을 회수해 `12/01`로 조정합니다.

**휴회가 종료됐거나 해당 휴회를 등록한 뒤 추가 구매했다면 그 휴회는 취소·수정할 수 없습니다.** 휴회 전에 이미 구매한 기록만으로 취소를 제한하지 않습니다. 앞으로의 휴회 날짜를 바꾸려면 취소가 허용되는 시작 전 휴회를 취소하고 새로 등록합니다.

**과거 기간 보상은 현재 이용기간의 별도 연장으로 처리합니다.** 관리자가 보상 일수·사유를 기록하고 마지막 이용일을 그 일수만큼 늘립니다. 종료된 이전 이용기간 날짜는 변경하지 않습니다.

**추가 보상이나 오류 조정은 권한 있는 지점 관리자가 현재 관리 대상 이용기간의 시작일·마지막 이용일을 직접 변경합니다.** 연장과 단축 모두 가능하며 사유를 필수로 기록합니다. 변경 전후의 두 날짜·처리 관리자·시각을 남기고 기존 구매·결제·휴회 원문과 종료된 이전 이용기간은 보존합니다. 이 날짜 조정은 유료 연장의 달력 개월 계산이나 과거 보상 일수 연장과 별도 업무입니다.

**환불은 하나의 업무로 기록하고 현재 회원권을 사용중지합니다.** 관리자가 실제 환불금액·환불일자·사유를 입력하며 처리 관리자·시각과 원래 구매·결제·이용기간을 보존합니다. 환불 기록과 회원권 사용중지를 서버에서 함께 확정하고 회원 기록은 유지합니다. 이용기간 날짜를 변경해도 환불 사용중지 상태는 유지합니다. 부분 취소·부분 환불·자동 환불금액 계산과 카드 환불 API는 첫 버전에 포함하지 않습니다.

**출석은 회원별 한국 날짜에 최초 한 건을 유지합니다.** 같은 날 다시 체크하면 기존 기록과 “이미 출석했습니다” 안내를 반환합니다. 만료·휴회·환불 사용중지 상태는 출석할 수 없으며 관리자 수동 출석에도 같은 기준을 적용합니다.

구매 당시 상품·개월 수·금액·판매 조건·산정 기준일, 결제 수단과 기간 변경 전후 값·처리 관리자·시각을 별도 이력에 남깁니다. 이용기간 갱신과 구매·결제·휴회·보상·변경 이력 저장은 서버에서 함께 확정합니다. **단일 이용기간·휴회 취소와 복귀·관리자 날짜 조정·환불·출석은 확정한 운영 명세이며 실제 D1 저장·출석 차단·기간 변경은 미구현입니다.**

현재 가상 미리보기는 아직 30일·90일 등 **일수 기준**으로 계산합니다. 30일권 종료일은 시작일에 29일을 더한 날짜이고 남은 이용 일수에는 오늘을 포함합니다. 연장 미리보기는 기존 종료일 다음 날부터, 만료된 경우 오늘부터 계산합니다. 달력 개월 계산과 실제 저장·출석 판단은 미구현이며 운영에서는 서버의 `Asia/Seoul` 날짜로 처리해야 합니다.

## 기술 구성과 폴더

- Vite: 개발 서버와 정적 프런트엔드 빌드.
- React + TypeScript: 화면과 타입.
- React Router: SPA 화면 이동.
- Lucide React: 아이콘.
- Octokit: 서버에서 비공개 GitHub JSON 조회.
- Wrangler: Workers 로컬 런타임·D1 연결, 타입 생성과 dry-run 빌드.
- Oxlint + Prettier: 코드 검사와 서식.
- Vitest + Playwright: 날짜 규칙과 기본 브라우저 흐름 검증.

```text
src/
  components/       공통 레이아웃·표시 컴포넌트
  config/           지점 설정·기능 범위·회원권 상태 문구
  domain/           업무 타입·날짜 유틸·단위테스트
  hooks/            회원 데이터 조회 훅
  pages/            관리자·태블릿 페이지
  services/         서버 조회 API 클라이언트
server/             GitHub JSON 로더·검증·캐시·미리보기 API
workers/            개발용 Workers·로컬 D1 연결 확인 API
docs/               기능 명세·설계·로드맵·참고 조사
tests/e2e/          기본 브라우저 흐름 검증
tests/fixtures/     네트워크 없이 테스트하는 가상 JSON (제품 번들에 미포함)
```

`src/services/memberRepository.ts`는 같은 출처의 `/api/preview/branches/:branchId`와 키오스크 POST API를 호출합니다. Vite 개발·미리보기 서버는 해당 API를 제공하고, 독립 API 서버는 다음 명령으로 실행합니다.

```bash
npm run start:api
```

독립 API는 `127.0.0.1:3001`에 바인딩합니다. 처음 실행할 때 `.env.example`을 `.env.server`로 복사하고 `DATABASE_GITHUB_TOKEN`을 설정합니다. 정적 사이트 배포 시 같은 출처의 `/api`를 이 API 서버로 연결하는 역방향 프록시가 필요합니다. Vite의 개발 플러그인은 `dist/`에 API 서버를 포함하지 않습니다. 운영 인증·권한은 별도 구현 대상입니다.

운영 저장소는 D1 Free로 확정했습니다. 현재 D1 연결은 로컬과 별도 원격 개발 DB의 health 확인에 한정하며 위 회원 조회는 계속 GitHub 미리보기 API를 사용합니다. 원격 운영 DB·회원 조회·업무 저장은 연결 전입니다. `VITE_` 변수는 브라우저에 공개되므로 현재 GitHub 자격 증명이나 향후 Cloudflare 관리 자격 증명을 넣지 않습니다.

## 코드 스타일과 자동 검사

기술 구성은 Vite + React + TypeScript, Node.js 24를 유지합니다. `chaos-board`의 작업 원칙을 현재 구성에 맞게 루트·프런트엔드·서버 AGENTS.md에 정리했습니다.

| 설정                                                                                           | 담당                                                                         |
| ---------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `.prettierrc.json`                                                                             | 세미콜론 없음, 작은따옴표, trailing comma, 줄 너비 100                       |
| `.editorconfig`                                                                                | 들여쓰기 2칸, UTF-8, LF, 파일 끝 개행. Markdown의 의미 있는 뒤 공백은 보존   |
| `.oxlintrc.json`                                                                               | const 우선, var·중첩 삼항·명시적 any 금지, 엄격한 동등 비교, 기존 React 규칙 |
| `scripts/check-code-style.ts`                                                                  | TypeScript AST로 else·else if 금지. 문자열·주석·JSX 텍스트는 허용            |
| `tsconfig.app.json`, `tsconfig.node.json`, `tsconfig.worker.json`, `tsconfig.worker-test.json` | 프런트엔드·서버·검사 스크립트·Worker와 테스트에 strict 타입 검사             |
| `tsconfig.e2e.json`                                                                            | Playwright 설정·E2E 테스트에 NodeNext 모듈 및 Node·DOM 타입으로 strict 검사  |
| `AGENTS.md`, `src/AGENTS.md`, `server/AGENTS.md`, `workers/AGENTS.md`                          | 책임 분리, 명명, 상수, 객체·순수 함수 구분과 리뷰 기준                       |
| `.github/workflows/check.yml`                                                                  | PR과 main 푸시에서 동일 검사 및 브라우저 테스트                              |

```bash
npm run format       # Prettier로 서식 수정
npm run lint         # Oxlint와 AST 스타일 검사. 경고도 실패로 처리
npm run lint:style   # else·else if 금지만 별도 검사
npm run check        # 포맷 → 린트·AST → 타입 → 단위 테스트 → 빌드 → 로컬 Worker 검증
npm run test:e2e     # 화면·조회 API 회귀 검증
```

AST 검사는 src·server·workers·scripts·tests와 루트의 JS/TS 설정 파일을 읽습니다. 의존성·빌드 산출물·Wrangler 생성 타입·JSON·CSS는 대상이 아닙니다. Oxlint의 `no-else-return`은 모든 else를 금지하지 않으므로 AST 검사로 보완했습니다. 기존 TypeScript를 사용하며 추가 검사 라이브러리는 도입하지 않았습니다.

검사 설정과 구현이 다른 상태를 만들지 않도록 기존 중첩 삼항은 early return 렌더링 함수로 바꾸고, JSON 검증 테스트의 any는 manifest·지점 fixture 타입으로 교체했습니다. API·JSON·캐시 동작은 그대로 유지합니다.

의미 있는 이름, 책임 분리, 상수 추출, 유용한 한국어 JSDoc은 리뷰로 확인합니다. 모든 숫자를 상수로 바꾸거나 모든 함수를 클래스로 만들지는 않습니다. 스키마 검증은 기존 구현을 유지하며 전용 스키마 라이브러리 도입은 별도 작업입니다.

CI는 Node 버전을 `.nvmrc`에서 읽고 npm ci·통합 검사·Chromium 설치·브라우저 테스트를 실행합니다. GitHub API 모킹과 JSON fixture로 검증하므로 GitHub 토큰이나 비공개 저장소 접근이 필요하지 않습니다.

## 검증·빌드

```bash
npm run test          # 날짜·회원권 업무 규칙
npm run typecheck     # TypeScript 검사
npm run lint          # Oxlint 검사
npm run format:check  # 서식 검사
npm run build         # 프로덕션 빌드
npm run preview       # 빌드 결과 미리보기
```

브라우저 테스트를 처음 실행하는 환경에서는 Chromium을 설치합니다.

```bash
npm run test:e2e:install
npm run test:e2e
```

브라우저 테스트는 `127.0.0.1:5174`에 전용 개발 서버를 실행합니다. 기존 서버는 재사용하지 않으므로 테스트 전에 해당 포트를 비워주세요. `NODE_ENV=test`, `DATABASE_TEST_PATH=tests/fixtures/database`로 GitHub 대신 테스트 전용 fixture를 읽고 동일한 검증·캐시·API 경로를 거칩니다. 테스트 시계는 fixture의 seedDate에 고정합니다. 제품 실행에서 이 fixture 설정은 거절하며 GitHub 실패 시 대체 데이터로 사용하지 않습니다. Chromium은 기본 Playwright 브라우저를 사용합니다. 기존 브라우저 실행 파일을 사용해야 하는 환경에서는 `PLAYWRIGHT_CHROMIUM_EXECUTABLE`을 명시적으로 지정할 수 있습니다.

프로덕션 빌드의 결과는 `dist/`입니다. 배포할 때 `/admin/suwon/members`와 `/kiosk` 같은 직접 주소 접근을 위해 호스팅에 SPA fallback을 설정합니다. 개발 서버의 API는 인증이 없는 가상 데이터 읽기 전용 미리보기입니다.

## 공식 문서

- [Vite 시작하기](https://vite.dev/guide/)
- [React 프로젝트 직접 구성](https://react.dev/learn/build-a-react-app-from-scratch)
- [React Router 설치](https://reactrouter.com/start/declarative/installation)
- [Octokit GitHub SDK](https://github.com/octokit/octokit.js)
