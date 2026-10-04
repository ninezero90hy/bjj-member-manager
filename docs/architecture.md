# 구조와 서버 연동 설계

## 현재 구조와 예정 구조

현재는 Vite가 개발 서버와 프런트엔드 빌드를 담당하고 React와 TypeScript로 화면을 구성하는 프로젝트다. React Router로 관리자 화면과 태블릿 화면을 구분한다. 화면에 쓰는 데이터는 가상 샘플이다.

다음 개발에서는 화면이 데이터베이스에 직접 업무 데이터를 쓰지 않고, repository 또는 API 계층을 통해 서버에 요청하도록 한다. 서버는 로그인·기기 권한과 회원권 규칙을 검사하고 PostgreSQL에 저장한다. Supabase를 선택하면 그 인증·PostgreSQL·서버 기능을 이 역할에 사용할 수 있지만 도입을 확정한 것은 아니다.

```mermaid
flowchart LR
    A[관리자 브라우저] --> C[React 화면]
    B[도장 태블릿] --> C
    C --> D[Repository / API 계층]
    D --> E[서버 서비스]
    E --> F[PostgreSQL]
    E --> G[관리자 인증·기기 권한]
```

가상 데이터를 실제 서버로 바꿀 때 화면 전체를 다시 작성하지 않도록 데이터 입출력을 분리한다. 현재 starter에서 서버로 교체할 대상과 구현 예정 기능을 명확하게 표시한다.

## 지점 선택과 조회 범위 — 현재 구현

`src/config/branches.ts`가 지점 목록의 단일 설정이다. `id`는 안정적인 데이터 식별자이고 `slug`는 공개 URL 이름이다. 배열 검증은 빈 목록·ID/slug 중복·잘못된 URL 이름을 차단한다. 설정 변경은 재빌드로 반영한다.

관리자는 `/admin/:branchSlug`에서 설정을 조회하고 `BranchContext`로 지점을 제공한다. 지점 전환은 새 지점 현황으로 이동하며 지점 ID를 key로 페이지를 다시 구성해 이전 데이터·입력 상태를 제거한다. `useMembers`는 선택 지점 ID를 필수로 전달한다. 키오스크도 `/kiosk/:branchSlug`를 검증하고 지점별 컴포넌트를 다시 구성해 조회 상태와 비동기 요청을 폐기한다.

`Member.branchId`로 가상 회원을 구분한다. Repository의 `snapshot(branchId)`, `list(branchId)`, `findById(branchId, id)`, `lookupForKiosk(branchId, lastFour)`는 모두 지점을 필수로 받고 서버의 미리보기 API를 호출한다. 미등록 지점은 거절하며 새 지점도 manifest와 JSON을 등록해야 한다. 회원·상품은 지점별 비공개 JSON의 서버 캐시에서 조회하며 쓰기 기능은 없다.

서버 연결 시 설정 ID를 `dojos.id`, slug를 `dojos.slug`에 연결한다. 관리자 API의 지점 선택은 명시적인 경로(`/api/admin/dojos/:dojoId/...`)로 확장하고 서버가 사용자와 지점의 권한 관계를 검증한다. 여러 지점 접근을 지원하려면 `admins`의 단일 `dojo_id` 관계 대신 `admin_dojo_permissions(admin_id, dojo_id, role)` 연결 테이블을 사용한다.

기기 자격 증명에서 확인한 `dojo_id`와 키오스크 URL의 지점이 일치해야 한다. 클라이언트가 전달한 지점 ID만 신뢰하지 않는다. 계약·상품·결제·휴회·출석·감사 기록의 관련 회원/상품도 같은 지점인지 서버와 DB에서 검증한다. 교차 지점 업무 데이터 연결은 `(dojo_id, id)` 복합 참조로 방지한다. 지점별 영구 저장·권한 검증은 현재 미구현이다. 운영 규칙 확정은 이슈 #2에서 재개하며 아직 착수하지 않은 기능 구현은 보류한다.

## 현재 읽기 전용 서버 구현

```mermaid
flowchart LR
    A[GitHub 비공개 저장소] --> B[Octokit · 동일 커밋의 JSON]
    B --> C[스키마 검증]
    C --> D[서버 메모리 캐시]
    D --> E[관리자 회원·상품 조회]
    D --> F[키오스크 최소 DTO 조회]
```

`server/githubSnapshot.ts`는 Octokit으로 설정된 ref를 커밋 SHA로 한 번 확정하고 GitHub Contents API에서 그 SHA의 파일을 조회한다. `server/database.ts`는 스냅샷 조립·스키마 검증·캐시를 담당한다. Git 프로세스 실행이나 임시 clone은 사용하지 않는다. `createDatabaseCache`는 최초 Promise를 공유해 동시 조회도 한 번만 로딩하고 외부에 깊은 복사본을 반환한다. 데이터 검증 전체가 성공하기 전에는 캐시를 제공하지 않는다. 초기 실패는 유지되며 프로세스 재시작이 필요하다. 갱신 타이머나 refresh endpoint는 없다.

GitHub 요청은 30초 후 중단 신호를 보내며 일시적인 실패는 최대 두 번 재시도한다. 시간 초과·인증·권한·요청 제한 오류는 재시도하지 않고 시작 실패로 처리한다. JSON 파일은 디코딩 후 최대 4 MiB로 제한한다.

`server/api.ts`는 조회만 제공한다. 키오스크의 뒤 4자리는 POST 본문으로 받고 응답에서 전체 연락처·메모를 제외한다. 응답은 `Cache-Control: no-store`로 브라우저 저장을 막고 서버 캐시만 사용한다. `/api/preview`는 인증이 없는 가상 데이터 미리보기이며 실제 운영 API 계약과 구분한다.

Vite의 configureServer/configurePreviewServer가 캐시를 초기화하고 미들웨어를 연결한다. 독립 실행은 Node.js 24의 TypeScript 실행으로 `server/start.ts`를 구동하며 127.0.0.1에 바인딩한다. 정적 dist 배포에는 별도 API 서버와 같은 출처 프록시가 필요하다. 브라우저는 서버 모듈과 JSON을 import하지 않는다.

서버 설정은 `DATABASE_REPOSITORY`, `DATABASE_REF`, `DATABASE_GITHUB_TOKEN`, `API_PORT`다. 저장소는 `owner/repo` 형식을 기본으로 쓰며 기존 `git@github.com:owner/repo.git` 설정도 허용한다. 토큰은 선택한 비공개 데이터 저장소의 Contents 읽기 권한만 필요하며 서버 환경에만 둔다. Vite 개발·미리보기 서버는 `.env`, 독립 API는 `.env.server`에서 설정을 읽고 `VITE_` 변수는 사용하지 않는다. 테스트에 한해 `NODE_ENV=test`와 `DATABASE_TEST_PATH`로 제품 밖의 fixture를 읽는다. fixture는 GitHub 실패 시 자동 대체하지 않는다. 정기 동기화·쓰기·운영용 인증은 별도 구현 대상이다.

## 역할별 경계

| 계층             | 담당                                                         |
| ---------------- | ------------------------------------------------------------ |
| React 화면       | 입력, 검색 조건, 조회 결과, 로딩·오류·빈 상태, 태블릿 초기화 |
| Repository / API | 요청과 응답 변환, 통신 오류 처리, mock과 실제 API 교체       |
| 서버 서비스      | 권한, 한국 날짜, 회원권 계산, 휴회, 출석 유효성, 멱등 처리   |
| 데이터베이스     | 관계·유일 조건, 거래, 이력 보존, 데이터 영구 저장            |

화면에서 계산한 만료일은 관리자 확인을 위한 미리보기로만 사용한다. 실제 저장 값은 서버가 상품과 계약을 조회해 계산한다. 클라이언트가 보낸 회원 상태·기기 ID·오늘 날짜를 그대로 신뢰하지 않는다.

## 권장 데이터 모델

아래는 향후 관계형 DB를 선택할 때의 설계이며 현재 SQL 데이터베이스는 생성하지 않았다. 현재 구현된 가상 데이터 원본은 비공개 GitHub JSON이다. 각 지점을 `dojos`로 저장하고 `dojo_id`를 업무 데이터에 포함해 범위를 명확하게 한다.

| 테이블                 | 핵심 컬럼                                                                                                                             | 관계·규칙                                                   |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| `dojos`                | `id`, `slug`, `name`, `timezone`                                                                                                      | slug 고유, 시간대 기본값 `Asia/Seoul`                       |
| `admins`               | `id`, `auth_subject`, `disabled_at`                                                                                                   | 로그인 제공자의 사용자와 연결, 지점 권한은 별도 연결 테이블 |
| `members`              | `id`, `dojo_id`, `name`, `phone_normalized`, `phone_last4`, `joined_on`, `note`, `withdrawn_at`                                       | 전화번호 중복 허용, 전화번호를 기본키로 사용하지 않음       |
| `membership_products`  | `id`, `dojo_id`, `name`, `duration_days`, `base_price`, `active`                                                                      | 이용 일수는 양수, 금액은 정수 원                            |
| `memberships`          | `id`, `dojo_id`, `member_id`, `product_id`, `product_name_snapshot`, `duration_days_snapshot`, `starts_on`, `ends_on`, `cancelled_at` | 시작일 ≤ 종료일, 같은 회원의 활성 계약은 기간 겹침 금지     |
| `payments`             | `id`, `membership_id`, `amount_krw`, `method`, `paid_at`, `note`, `recorded_by`                                                       | 수기 결제 기록, 외부 카드 승인과 별개                       |
| `membership_pauses`    | `id`, `membership_id`, `starts_on`, `ends_on`, `reason`, `status`, `approved_by`                                                      | 휴회 겹침 방지, 적용 이력 보존                              |
| `attendances`          | `id`, `dojo_id`, `member_id`, `attendance_date`, `checked_in_at`, `source`, `device_id`, `recorded_by`                                | `UNIQUE (dojo_id, member_id, attendance_date)`              |
| `kiosk_devices`        | `id`, `dojo_id`, `name`, `credential_hash`, `registered_by`, `last_seen_at`, `revoked_at`                                             | 토큰 원문을 저장하지 않고 해제 상태 검사                    |
| `audit_logs`           | `id`, `dojo_id`, `actor_id`, `action`, `entity_type`, `entity_id`, `before`, `after`, `reason`, `created_at`                          | 민감 정보 최소화, 등록·연장·휴회·정정 추적                  |
| `idempotency_requests` | `id`, `dojo_id`, `principal_id`, `key`, `request_hash`, `result`, `created_at`                                                        | 사용자·기기 범위의 키 유일 조건, 동일 요청 결과 재사용      |

한국의 업무 날짜는 PostgreSQL `date`, 실제 사건 시각은 `timestamptz`로 저장한다. 날짜만 있는 값에 자정 UTC를 붙여 브라우저 시간대로 변환하지 않는다. 화면은 한국 날짜를 유지하고 시각은 한국 시간으로 표시한다.

## 관리자 Google 로그인·기기 인증

관리자 로그인은 Google로 하고 사전 승인된 활성 계정만 허용한다. 최초 총관리자는 신뢰할 수 있는 사전 계정 검증·운영자 등록으로 Google `sub`를 확보해 서버 초기 설정과 연결한다. 공개 첫 로그인이나 이메일 일치만으로 총관리자를 만들지 않는다. 계정 연결·초대·승인 화면의 절차는 관리자 인증 이슈에서 구체화하며 승인 전에는 업무 세션을 부여하지 않는다.

서버는 Google 자격 증명의 서명·발급자·대상 `aud`·만료를 검증하고 `sub`로 영구 저장소 관리자를 식별한다. 클라이언트가 보낸 이메일·역할·지점만으로 권한을 부여하지 않는다. 총관리자는 관리자 승인·비활성화·역할·복수 지점 배정을 관리하고 지점 관리자는 자신의 권한을 늘릴 수 없다. [Google ID 토큰 검증](https://developers.google.com/identity/gsi/web/guides/verify-google-id-token)

세션은 영구 저장소에 해시·만료·해제 상태를 저장하고 브라우저에는 `HttpOnly`, `Secure`, 적절한 `SameSite` 쿠키로 전달한다. 로그인·상태 변경 요청의 출처와 CSRF를 검증한다. 매 요청마다 현재 관리자·역할·허용 지점을 영구 저장소에서 확인해 권한 변경·해제 완료 이후 요청에 적용한다.

키오스크는 Google 관리자 세션과 별개의 등록 기기 자격 증명을 사용한다. 기기 지점·활성 상태를 매 요청 확인하며 자격 증명 원문은 서버 로그·영구 저장소에 저장하지 않는다. 세션·기기의 실제 토큰 전달·회전·만료 구현은 인증·기기 이슈에서 확정한다.

| 요청                               | 목적                       | 권한               |
| ---------------------------------- | -------------------------- | ------------------ |
| `POST /api/admin/auth/google`      | Google 검증·앱 세션 발급   | 승인된 활성 관리자 |
| `GET /api/admin/me`                | 현재 관리자·허용 지점      | 활성 관리자        |
| `POST /api/admin/auth/logout`      | 현재 세션 폐기             | 로그인한 관리자    |
| `GET /api/admin/admins`            | 관리자·역할·지점·상태 조회 | 총관리자           |
| `POST /api/admin/admins`           | 등록·승인                  | 총관리자           |
| `PATCH /api/admin/admins/:adminId` | 역할·지점·활성 상태 변경   | 총관리자           |

현재 `/api/preview`는 인증 없는 가상 데이터 API다. 위 경로와 아래 운영 경로는 설계 계약이며 구현된 API가 아니다. `/me`와 업무 응답에는 Google 토큰·세션 원문·서버 자격 증명을 반환하지 않는다.

## API 데이터 계약 예시

아래 TypeScript 계약은 서버·화면 연결을 구체화하기 위한 예시다. 실제 starter의 타입과 API 구현 상태를 의미하지 않는다.

```ts
type LocalDate = string // YYYY-MM-DD, 서버에서 형식과 유효 날짜 검사
type IsoInstant = string // ISO 8601 timestamp
type MemberId = string

interface MembershipSummary {
  id: string
  productName: string
  startsOn: LocalDate
  endsOn: LocalDate
  remainingDays: number
  status: 'scheduled' | 'active' | 'paused' | 'expired' | 'cancelled'
}

interface AdminMember {
  id: MemberId
  name: string
  phone: string
  joinedOn: LocalDate
  note: string
  status: 'active' | 'expired' | 'paused' | 'withdrawn'
  currentMembership: MembershipSummary | null
}

// 태블릿에는 관리자용 회원 객체를 반환하지 않는다.
interface KioskCandidate {
  selectionToken: string // 기기·조회·짧은 유효 시간에 묶인 선택 토큰
  displayName: string // 일부 가린 이름
  hint?: string // 구분용 승인된 최소 정보
}

interface KioskCheckInResult {
  attendanceId: string
  outcome: 'created' | 'already_checked_in'
  displayName: string
  checkedInAt: IsoInstant
  membership: Pick<MembershipSummary, 'productName' | 'endsOn' | 'remainingDays'>
}

interface ApiError {
  code: string
  message: string
  requestId: string
  fields?: Record<string, string>
}
```

공통 오류 코드는 `UNAUTHENTICATED`, `FORBIDDEN`, `DEVICE_REVOKED`, `MEMBER_NOT_FOUND`, `MEMBERSHIP_NOT_STARTED`, `MEMBERSHIP_EXPIRED`, `MEMBERSHIP_PAUSED`, `MEMBER_WITHDRAWN`, `INVALID_INPUT`, `CONFLICT`, `RATE_LIMITED`를 기본으로 한다. 이미 출석한 요청은 정상 응답에 `already_checked_in`을 넣어 최초 기록을 보여준다.

## REST 경로 예시

| 요청                                                       | 목적                       | 권한        |
| ---------------------------------------------------------- | -------------------------- | ----------- |
| `GET /api/admin/dojos/:dojoId/dashboard?date=2026-10-04`   | 관리자 지표                | 관리자      |
| `GET /api/admin/dojos/:dojoId/members?q=김&status=active`  | 회원 검색                  | 관리자      |
| `POST /api/admin/dojos/:dojoId/members`                    | 회원 등록                  | 관리자      |
| `GET /api/admin/dojos/:dojoId/members/:id`                 | 회원 상세·현재 계약        | 관리자      |
| `PATCH /api/admin/dojos/:dojoId/members/:id`               | 회원 수정·탈퇴             | 관리자      |
| `GET /api/admin/dojos/:dojoId/members/:id/history`         | 계약·결제·변경 이력        | 관리자      |
| `POST /api/admin/dojos/:dojoId/members/:id/memberships`    | 새 회원권 등록             | 관리자      |
| `POST /api/admin/dojos/:dojoId/members/:id/extensions`     | 연결된 기간 뒤 회원권 연장 | 관리자      |
| `POST /api/admin/dojos/:dojoId/memberships/:id/pauses`     | 휴회 등록·승인             | 관리자      |
| `GET /api/admin/dojos/:dojoId/attendances?date=2026-10-04` | 날짜별 출석                | 관리자      |
| `GET /api/admin/dojos/:dojoId/members/:id/attendances`     | 회원별 출석                | 관리자      |
| `POST /api/admin/dojos/:dojoId/attendances`                | 사유를 남기는 수동 출석    | 관리자      |
| `PATCH /api/admin/dojos/:dojoId/attendances/:id`           | 사유를 남기는 정정         | 관리자      |
| `GET /api/admin/dojos/:dojoId/products`                    | 회원권 상품 목록           | 관리자      |
| `POST /api/admin/dojos/:dojoId/products`                   | 상품 추가                  | 관리자      |
| `PATCH /api/admin/dojos/:dojoId/products/:id`              | 상품 수정·판매 중지        | 관리자      |
| `POST /api/admin/dojos/:dojoId/kiosk-devices`              | 기기 등록                  | 관리자      |
| `DELETE /api/admin/dojos/:dojoId/kiosk-devices/:id`        | 기기 권한 해제             | 관리자      |
| `POST /api/kiosk/member-lookups`                           | 뒤 4자리 후보 조회         | 등록된 기기 |
| `POST /api/kiosk/check-ins`                                | 본인 선택·출석 저장        | 등록된 기기 |

태블릿 조회의 요청 본문은 `{ "phoneLast4": "1234" }`, 출석 본문은 `{ "selectionToken": "..." }`처럼 최소화한다. 출석에는 `Idempotency-Key` 헤더를 보낸다. 기기 자격 증명에서 도장과 기기를 결정하며 본문에서 임의의 `dojoId`나 `deviceId`를 받지 않는다.

회원권 등록·연장 요청에는 상품 ID, 필요한 시작일 조정, 결제 기록, 변경 사유를 보낸다. 서버가 확정한 시작일·종료일·결제 이력을 응답한다.

관리자 API의 `:dojoId`는 요청 지점이며 서버가 허용 지점 권한을 확인한다. URL에서 다른 지점을 선택해도 권한 검증을 통과하지 못하면 접근을 거절한다.

## 저장의 원자성과 재시도

회원권 등록은 계약·결제·감사 기록을 하나의 거래로 저장한다. 연장은 회원의 계약 기간을 잠그거나 직렬화해 두 관리자가 동시에 같은 날짜로 연장하지 못하게 한다. 휴회 역시 휴회 기록과 계약·예정 계약의 날짜 조정을 한 거래로 처리한다.

태블릿 출석 처리 순서는 다음과 같다.

1. 기기 권한과 선택 토큰의 유효성, 요청 빈도를 검사한다.
2. 멱등 키가 이미 처리된 요청이면 저장된 결과를 반환한다. 같은 키에 다른 본문이면 충돌 응답을 반환한다.
3. 서버의 한국 날짜로 회원권·휴회·탈퇴 상태를 검사한다.
4. 회원·날짜 유일 조건으로 출석을 저장한다. 기존 건이 있으면 그 기록을 반환한다.
5. 출석 결과와 멱등 요청 결과를 함께 확정한다.

통신이 끊겨 클라이언트가 결과를 못 받은 경우 같은 키로 재시도한다. 서버는 저장된 결과를 반환하고 브라우저는 확인 후 완료 화면을 표시한다. 오프라인 출석 대기열은 첫 버전 범위에서 제외한다.

## 인증·환경 변수·배포

- 관리자 인증은 서버 세션 또는 인증 제공자와 연결하고 모든 관리자 API에서 서버가 권한을 검사한다. 화면 라우트 제한만으로 접근 제어를 끝내지 않는다.
- 태블릿은 로그인 관리자와 별도의 기기 권한을 사용한다. 기기 해제·분실 대응과 키 교체를 지원한다.
- 프런트엔드에 넣는 `VITE_` 변수는 빌드된 JavaScript에 포함될 수 있다. 공개 API 주소처럼 공개 가능한 설정만 넣는다.
- 데이터베이스 비밀번호, 관리자 서비스 키, 서명 키는 서버 환경 변수에서 관리한다.
- Supabase를 선택하면 인증과 데이터 접근 정책을 설계하고, 높은 권한의 서비스 키를 브라우저에 배포하지 않는다. 태블릿 응답은 전용 DTO로 제한한다.
- Vite 정적 빌드와 서버는 별도 배포할 수 있다. 같은 출처의 `/api` 프록시 또는 허용 출처를 지정한 CORS를 사용한다.
- React Router의 직접 경로 접근이 동작하도록 호스팅에 SPA fallback을 설정한다.
- 운영 전 HTTPS, 서버 로그의 개인정보 제외, 데이터 백업 및 복구 확인을 완료한다.

## 확인할 위험

날짜 경계, 동시 연장, 휴회 취소, 요청 재시도는 화면만으로 보장할 수 없는 영역이다. 서버와 데이터베이스를 연결할 때 이 조건을 먼저 검증한다. 전화번호 뒤 4자리는 유추하기 쉬우므로 등록된 태블릿의 제한된 조회 기능으로 사용한다.
