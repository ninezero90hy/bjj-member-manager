# 관리자 Google 로그인·계정·권한

## 문서 범위와 검증 기록

이 문서는 구현한 관리자 인증의 설정·최초 등록·개발 환경 검증 절차를 설명한다. 관리자 승인·역할·지점 권한의 업무 규칙은 [요구사항](requirements.md), API·세션·저장 계약은 [아키텍처](architecture.md)를 기준으로 한다. 작업 순서·남은 완료 기준·진행 상태는 [이슈 #4](https://github.com/ninezero90hy/bjj-member-manager/issues/4)와 [PR #22](https://github.com/ninezero90hy/bjj-member-manager/pull/22), 작업·검증 절차는 [프로젝트 작업 지침](../AGENTS.md)과 [검증 기준](validation.md)을 따른다.

Google 검증·승인 계정 연결, 서버 세션·로그아웃, 총관리자의 계정 승인·역할·지점 배정, 요청별 현재 권한 검사를 구현했다. 최신 원격 비용과 남은 검증은 [Google 인증 CPU 개선·재측정](google-auth-cpu-improvement.md)을 따른다. [가상 세션 계측 기록](admin-auth-measurement.md)과 [2026-10-06 실제 Google 실측](google-auth-measurement.md)은 별도 회차로 보존하며 무료 운영 검증 완료로 해석하지 않는다.

관리자 로그인 카드는 넓은 화면에서 오른쪽 영역 가운데에, 좁은 화면에서는 브랜드 아래에 표시한다. 출석 키오스크는 `/kiosk`로 직접 열거나 관리자 로그인 후 상단의 **태블릿 화면**에서 현재 지점으로 이동한다. [#328](https://github.com/ninezero90hy/bjj-member-manager/issues/328)

## 계정 연결과 최초 총관리자

Google 로그인이 성공한 미등록 계정은 `admin_login_requests`에 검증된 `sub`·표시 이메일·이름을 남긴다. 아직 승인되지 않았다는 403을 반환하며 업무 세션은 발급하지 않는다. 등록 신청은 7일간 유효하며 동일 sub의 재신청은 대기 중인 신청만 갱신한다. 이메일이 같아도 다른 sub의 승인 계정에 연결하지 않는다.

총관리자는 로그인으로 검증된 신청을 선택하고 역할과 지점을 지정한다. 공개 첫 로그인이나 이메일 일치만으로 총관리자를 생성하지 않는다. 최초 총관리자는 신뢰된 운영자가 신청 ID와 Google 계정 소유자를 확인한 뒤 로컬 CLI 또는 대상이 확인된 원격 DB 관리 절차로 지정한다. 기존 총관리자가 있으면 중복 bootstrap을 거절하며, 개발 가상 seed의 비활성 관리자는 가상 표식을 확인한 경우만 예외로 구분한다.

```bash
node scripts/bootstrap-admin.ts --environment development --request-id <확인한-등록-신청-ID>
```

CLI를 실행할 때는 개발 서버를 잠시 중지하고, 완료 후 다시 시작해 Google로 재로그인한다. CLI는 명시한 로컬 개발/테스트 D1만 사용한다. 원격 DB의 bootstrap은 별도 환경·대상 확인 후 검증된 신청을 관리 절차로 처리한다. 로컬 총관리자 등록은 원격 DB에 자동 반영되지 않는다. 계정 이메일·Google sub·실제 자격 증명을 소스나 예시에 기록하지 않는다.

## Google 설정

Google Cloud의 웹 애플리케이션 OAuth 클라이언트에 실제 사용할 JavaScript 출처를 등록한다. 로컬 기본 출처는 `http://localhost:5173`이며 `127.0.0.1`을 사용할 경우 별도 출처로 등록하고 앱 설정과 일치시킨다. GIS popup callback 방식을 사용하며 Google API 접근 권한·refresh token·client secret은 필요하지 않다.

Workers 환경에 `AUTH_ENABLED=true`, `GOOGLE_CLIENT_ID=<웹 클라이언트 ID>`, `AUTH_ORIGIN=<정확한 출처>`를 설정한다. 기본 개발 구성은 `AUTH_ENABLED=false`이며 Google 연결 준비 전에는 기존 가상 미리보기를 유지한다. 실제 ID는 Git 제외 `.dev.vars.development` 또는 별도 원격 설정에서 관리하고 예시 파일에는 넣지 않는다. 클라이언트 ID는 공개 설정이며 서버 config API가 화면에 제공한다.

### 로컬 설정과 최초 로그인 순서

1. Google Cloud에 웹 애플리케이션 OAuth 클라이언트를 만들고 승인된 JavaScript 출처로 `http://localhost`와 `http://localhost:5173`을 등록한다. 현재 popup·JavaScript callback에는 별도 리디렉션 URI를 사용하지 않는다. OAuth 앱이 테스트 상태라면 로그인할 계정을 테스트 사용자에 추가한다.
2. Git 제외 `.dev.vars.development`에 아래 설정을 저장하고 로컬 인증 마이그레이션을 적용한다. 새 설정 파일을 만든 뒤에는 개발 서버를 재시작한다.

   ```dotenv
   AUTH_ENABLED=true
   GOOGLE_CLIENT_ID=<웹 클라이언트 ID>
   AUTH_ORIGIN=http://localhost:5173
   ```

   ```bash
   npm run db:migrate:development
   npm run dev -- --port 5173 --strictPort
   ```

3. `http://localhost:5173/login`에서 지정한 Google 계정으로 로그인한다. 미승인 계정에는 등록 신청 번호가 표시된다. `/api/admin/auth/config`의 `configured`는 설정·DB binding 유무이며 인증 테이블 적용이나 로그인 성공의 증거가 아니다.
4. 신청 계정과 소유자를 확인하고 개발 서버를 중지한 뒤 위 CLI로 최초 총관리자를 등록한다. 개발 서버를 다시 시작하고 재로그인하면 `/admin/accounts`에서 총관리자·전체 지점·사용 허용 상태를 확인할 수 있다.

### 2026-10-05 로컬 확인 결과

실제 Google 발급 토큰의 검증과 미승인 신청 저장, 지정한 계정의 최초 총관리자 등록을 확인했다. 승인 신청·검증된 sub·활성 총관리자·`admin_bootstrap` 감사 기록을 연결한 검증 결과는 1건이며 활성 총관리자는 1명이다. 승인 후 재로그인으로 세션을 발급하고 관리자 계정 관리 화면과 허용 지점의 가상 회원 대시보드 조회를 확인했다.

이 결과는 로컬 development D1에 해당한다. [동일 출처 SPA·API의 원격 개발 환경](google-auth-remote-development.md)을 배포하고 Google 허용 출처도 등록했다. 해당 원격 DB의 실제 Google 등록 신청과 최초 총관리자 승인은 별도로 확인했다. 2026-10-06 사용자가 승인 후 원격 Google 로그인 성공을 확인했고 원격 D1의 세션 발급 기록도 확인했다. 원격 관리자 화면·실제 Google 세션 교체·로그아웃과 가상 관리자 권한 변경·해제는 [상세 검증](admin-access-validation.md)을 완료했다. [실제 Google 인증의 이전 실측](google-auth-measurement.md)을 보존하며 [최신 추가 개선·대조](google-auth-cpu-improvement.md)에서 CPU·독립 D1 15/15건·최대8ms를 확인했고 이번 표본의 CPU 기준을 통과했다. [최종 일반 로그인 TTL 실측](google-auth-cpu-improvement.md#일반-로그인-ttl-갱신-최종-확인--2026-10-07)에서 같은 캐시의 최초8ms·반복4ms·갱신3ms, 연결 공개키 fetch와 일반 인증 단계15/15건 CPU·독립 D1을 확인했다. 이번 요청인 일반 로그인 TTL 검증을 완료했으며 과거 진단 및 보조 대기 조회의 수집 한계는 별도로 보존한다. 회원 업무 저장은 미구현이다. 실제 계정·클라이언트 설정·로컬 D1 상태·화면 증빙은 Git 제외 영역에만 보관한다.

## 총관리자의 계정 관리

`/admin/accounts`에서 Google 로그인을 마친 미승인 신청을 확인하고 역할·지점을 배정한다. 총관리자는 전체 지점 권한을 가지므로 개별 지점 ID를 저장하지 않는다. 지점 관리자에게는 여러 지점을 선택할 수 있고, 모든 지점 배정을 해제하면 로그인은 가능하지만 지점 업무에는 접근할 수 없다. 이메일을 직접 입력해 다른 Google 계정의 권한을 승계시키는 기능은 없다.

| 요청                          | 입력·응답                                                | 제한                          |
| ----------------------------- | -------------------------------------------------------- | ----------------------------- |
| `GET /api/admin/admins`       | 관리자·승인 대기 신청·지점 전체                          | 총관리자만, 만료된 신청 제외  |
| `POST /api/admin/admins`      | `{ requestId, role, dojoIds }` → `{ admin }`, 201        | 유효한 검증 신청을 한 번 승인 |
| `PATCH /api/admin/admins/:id` | `{ version, role, enabled, dojoIds }` → `{ admin }`, 200 | 현재 버전과 일치해야 변경     |

기존 `page` 입력은 단일 1~1000 값만 검증한 뒤 무시한다. 새 요청은 페이지를 보내지 않으며 구 페이지 메타데이터가 포함된 응답은 거절한다. 저장 확정 후 목록 조회가 실패하면 저장 안내를 유지하고 목록만 다시 조회한다. 관리자 응답은 `id`, 표시 이메일·이름, 역할, 활성 상태, 버전, 허용 지점 ID만 포함하며 Google sub·세션 자격 증명은 반환하지 않는다.

승인·변경은 Origin·CSRF를 검사한 뒤 D1 batch 안에서 현재 요청자의 활성 세션과 총관리자 역할을 다시 확인한다. 변경 전후 역할·활성 상태·지점·버전, 처리 관리자와 시각을 감사 기록에 남긴다. 감사 기록이나 지점 저장이 실패하면 계정 변경도 롤백한다. 다른 요청이 먼저 변경했으면 409를 반환하여 다시 조회하도록 한다.

마지막 활성 총관리자는 비활성화하거나 지점 관리자로 낮출 수 없다. 계정 비활성화는 그 계정의 기존 세션을 모두 폐기한다. 나중에 다시 활성화해도 예전 쿠키는 사용할 수 없고 Google로 다시 로그인해야 한다.

개발 fixture의 비활성 관리자는 과거 가상 이력의 참조를 보존하는 계정이다. 정확한 fixture 식별자와 가상 seed 표식이 일치하면 관리 API에서 수정·활성화를 거절한다. 실제 관리자 등록은 검증된 Google 신청 승인으로 처리한다.

## 검증과 보안 경계

- `GET /api/admin/auth/challenge`: 커스텀 요청 헤더와 출처를 확인하고 브라우저 쿠키에 묶인 5분 유효 nonce를 발급한다.
- `POST /api/admin/auth/google`: 출처·JSON 크기·쿠키·nonce를 확인하고 challenge를 원자적으로 한 번만 소비한다. 이후 Google 서명과 claims를 검증하고 승인된 활성 관리자 sub와 연결한다.
- HTTPS 쿠키는 `__Host-` 접두사·Secure·HttpOnly·SameSite=Lax·Path=/를 사용한다. 로컬 development/test의 localhost HTTP에만 개발 쿠키를 허용한다.
- Google 토큰과 쿠키 원문은 DB·오류 응답·로그에 보관하지 않는다. challenge와 nonce는 해시만 저장한다. 인증·권한 응답은 no-store다.
- JWT 검증에는 Web Crypto/Workers를 지원하는 `jose`를 사용한다. 공개 Google JWKS만 10분 캐시하고 계정·세션·지점 권한은 캐시하지 않는다. 이 캐시 TTL은 jose의 명시 설정이며 Google 응답 Cache-Control 자동 적용이 아니다.
- 테스트에서만 로컬 RSA 공개 키와 시각을 코드로 주입한다. 원격 Worker 환경 값으로 Google 서명 검증을 우회하는 기능은 제공하지 않는다. 테스트 키로 발급한 JWT의 검증은 실제 Google 발급 토큰 검증과 구분한다.

### Google 토큰 발급 시각 오차

2026-10-07 로컬 로그인 조사에서 Google의 캐시 없는 HTTPS 응답 시각이 로컬 요청 중간 시각보다 약 1.8~2.1초 빠르게 관측됐다. 기존 `jose` 검증은 `maxTokenAge=600`과 `clockTolerance=0`을 사용하므로 정상 서명된 토큰도 `iat`가 현재보다 2초 빠르면 `INVALID_GOOGLE_TOKEN`으로 거절됐다. 같은 조건의 합성 RSA 토큰으로 이 거절을 재현했다. 실제 계정의 재시도 3회는 성공했으므로 최초 첨부 화면의 실패 원인이 시각 오차였다고 확정하지 않는다.

발급 시각에 한해 최대 5초의 미래 오차를 허용한다. `jose`의 전역 `clockTolerance`를 늘리면 `exp`·`nbf`와 최대 나이에도 유예가 적용되므로 0을 유지한다. `maxTokenAge` 옵션 대신 서명 검증 후 타입·안전한 정수 확인을 마친 `iat`를 같은 서버 시각과 비교하여 기존 600초 나이 제한과 5초 미래 경계를 함께 검사한다. 토큰 기간·나이 검사에 사용할 시각은 요청당 한 번 구한다. [jose 6.2.12의 시각 옵션](https://github.com/panva/jose/blob/v6.2.12/docs/jwt/verify/interfaces/JWTVerifyOptions.md)

| 조건                                | 처리                                |
| ----------------------------------- | ----------------------------------- |
| `iat`가 현재보다 1·2·5초 빠름       | 다른 인증 조건을 모두 충족하면 허용 |
| `iat`가 현재보다 6초 빠름           | 거절                                |
| 발급 후 정확히 600초 / 601초        | 허용 / 거절                         |
| `exp`가 현재 시각 이하              | 거절, 만료 유예 없음                |
| `nbf`가 현재보다 1초 빠름           | 거절, 사용 시작 유예 없음           |
| `iat` 누락·비정수 또는 `exp <= iat` | 거절                                |

서명·발급자·대상·verified 이메일·`sub`·`azp`·일회용 nonce·승인 계정·세션·지점 권한은 기존대로 검증한다. 토큰·개인 계정 원문을 진단 로그나 테스트 fixture에 넣지 않는다. 기존 미래 1초 거절 테스트의 기대값 변경은 이 발급 시각 경계를 반영하며, 단순 통과를 위한 검사 완화나 최대 나이 검사 삭제가 아니다. 이번 로컬 수정은 원격 배포·CPU 재측정 결과를 변경하지 않는다.

수정 후 발급 시각 회귀 테스트 74개, 전체 단위 테스트 1,058개와 전체 로컬 검사를 통과했다. 기본 병렬 실행에서는 변경 없는 증거·스타일 CLI 테스트가 5초를 초과했으며, `VITEST_MAX_WORKERS=4 npm run check`로 테스트·제한·assertion을 유지한 채 병렬 작업 수만 줄여 통과했다. E2E 전용 5174 포트에 기존 개발 서버가 있어 포트만 5175로 바꾼 임시 실행 설정으로 원래 E2E 100개를 통과했고, 임시 설정은 커밋하지 않았다. 실제 승인 계정으로 다시 Google 로그인하고 새로고침한 뒤 관리자 화면과 세션 유지도 확인했다. 수정본의 GitHub CI와 원격 CPU는 미확인이다.

## 세션과 로그인 화면

승인된 계정에는 8시간 유효한 무작위 세션 쿠키를 발급한다. D1에는 해시만 저장하며, 같은 브라우저에서 다시 로그인하면 이전 세션을 함께 폐기한다. `GET /api/admin/me`는 매 요청 D1 primary에서 활성 계정·현재 역할·허용 지점을 읽는다. 세션 확인으로 만료 시간을 늘리거나 매번 DB에 쓰지 않는다. 브라우저가 알고 있는 만료 시각에 도달하면 네트워크 재확인 없이 현재 세션과 조회 범위를 폐기한다. 이 판단은 브라우저 시계를 사용하며 서버의 세션 거절과 구분한다.

`POST /api/admin/auth/logout`은 정확한 Origin과 세션에 연결된 CSRF 헤더를 확인하고 D1 세션을 폐기한 뒤 쿠키를 제거한다. 명시적 로그아웃은 보호 자료를 먼저 닫고 로그인 화면으로 이동하며, 서버 폐기 확인 전에는 새 로그인과 보호 세션 복원을 제한한다. 같은 출처의 쿠키 변경은 Web Locks로 순서화하고 탭 간에는 인증 정보가 없는 폐기 미확인 표식과 쿠키 변경 회차만 공유한다. 명확한 D1 실패는 현재 탭에서 명시적으로 재시도할 수 있다. 시간 초과는 화면 안내만 바꾸며 진행 중인 요청과 잠금을 완료 증거 없이 해제하지 않는다. 통신 결과가 불명확하거나 안전한 재시도 문맥을 잃으면 보호 진입과 새 로그인을 제한한다.

Google 쿠키 변경이 진행되는 회차는 안정된 회차로 승인하지 않는다. 응답이 확인된 뒤에만 새 회차를 확정하며, 이전 회차의 CSRF로 폐기를 보내지 않는다. 시간 초과 후 늦게 도착한 응답도 원래 잠금 안에서 처리하므로 그 전에 새 로그인 쿠키가 발급되지 않는다. 결과를 확인할 수 없는 경우에는 자동 재시도하지 않고 확인 불가 안내를 표시한다.

보호 세션을 승인하기 전 비민감 표식 공간을 예약하고 매번 다른 고정 길이 값을 써서 저장소의 쓰기·읽기를 확인한다. 저장 공간이나 잠금을 확인할 수 없으면 실제 관리자 세션을 열지 않으며 공개 미리보기는 별도로 판별한다. Worker가 쿠키를 변경하지 않는 것으로 확인된 Google 오류의 상태와 코드는 이전 회차를 복구한다. 예기치 않은 응답이나 통신 결과가 불명확한 경우에는 복구를 추정하지 않는다. 전송 전 오프라인 확인이나 서버의 명확한 폐기 실패에는 사용자가 재시도할 수 있다. 이미 전송된 요청의 통신 실패는 미확정으로 보존하고 운영자 문의를 안내한다. 로그아웃 204는 완료 회차를 기록해 알림을 놓친 탭도 복귀할 때 이전 화면을 폐기한다.

인증 후 저장소 쓰기가 실패하면 인증 정보 없는 같은 출처 쿠키 표식의 쓰기와 읽기를 확인하고 BroadcastChannel로 열린 탭을 닫는다. 표식의 최대 수명은 관리자 세션과 같은 8시간이다. 표식과 알림을 사용할 수 있고 Web Lock 안에서 기존 승인 회차가 일치할 때만 기존 CSRF로 폐기를 시도한다. 실패한 폐기를 시작한 탭에서는 같은 회차와 잠금을 다시 확인한 뒤 명시적으로 재시도할 수 있다. 서버 204 이후에도 완료 회차를 기록할 수 없으면 쿠키 표식을 유지하고 확인 불가를 안내한다. 새 문서와 복귀 문서는 표식이 있는 동안 보호 세션과 새 Google 제출을 열지 않는다. 재시도 문맥이 없는 문서는 15초가 지나면 잠금 소유 여부를 확인하고 확인 불가 안내를 표시한다. 이 안내는 표식을 바꾸지 않으며 원래 탭의 안전한 재시도를 막지 않는다. 표식이나 알림을 사용할 수 없거나 회차를 확인할 수 없으면 폐기를 확인할 수 없다고 안내한다. 쿠키와 저장소가 동시에 외부에서 삭제되거나 알림까지 놓친 조건의 이력은 브라우저만으로 증명할 수 없다.

표식이 손상되거나 일부가 사라진 경우에는 보호 진입을 막는다. 쿠키만 남긴 채 출처 저장소 전체가 외부에서 지워진 후 새 문서가 열리면 최초 사용과 구분할 정보가 없어, 클라이언트 표식만으로 과거 폐기 상태를 확인할 수 없다.

폐기 요청의 결과를 기다릴 수 있으면 원래 창을 유지하고 확인된 결과를 기다린다. 새로고침 등으로 재시도 문맥을 잃었다면 서비스 운영자는 기존 프로필을 그대로 두고, 쿠키와 저장소가 분리된 새 브라우저 프로필에서 사용자가 일반 Google 로그인을 명시적으로 시작하도록 안내할 수 있다. 새 프로필의 접근은 새로 발급된 세션에 한정되며 원래 프로필의 세션 폐기 완료를 증명하지 않는다. 이전 CSRF를 재사용하거나 미확정 표식을 지우지 않으며, 서버 폐기가 확인되기 전에는 기존 로그아웃이 완료됐다고 안내하지 않는다.

원래 프로필로 다시 입장해야 하지만 요청 결과를 확인할 수 없다면, 서비스 운영자는 먼저 열려 있는 창에서 기존 폐기의 204 확인이 가능한지 살핀다. 확인할 수 없는 경우에는 브라우저 전체 프로세스를 완전히 종료한 뒤 앱을 다시 열기 전에 해당 사이트의 인증 쿠키를 포함한 쿠키와 사이트 저장소를 함께 제거하도록 안내할 수 있다. 표식만 따로 지우거나 이전 CSRF를 재사용하지 않는다. 이후 기존 로그인 화면에서 사용자가 Google 로그인을 명시적으로 시작하며, 새로 발급된 세션만 보호 화면에 사용할 수 있다. 이 절차는 브라우저에 남은 자격 정보를 제거하는 것이며, 이전 서버 세션의 폐기는 서버에서 확인되거나 기존 유효 기간이 끝나기 전까지 미확인이다.

브라우저에는 Google 토큰·세션 응답을 영구 저장하지 않는다. 로그인 화면에서는 관리 지점을 선택하지 않는다. 승인된 계정은 수원점이 배정된 경우 수원점으로, 그 외에는 서버가 반환한 첫 허용 지점으로 이동한다. 배정된 지점이 없으면 안내를 표시한다. 로그인 화면은 승인 대기 신청 번호와 설정·SDK 오류를 안내한다. 설정 조회 실패나 인증 미설정 상태에서는 관리자 화면을 열지 않는다. 인증이 꺼져 있고 서버가 명시적으로 개발 미리보기를 허용하는 경우에만 가상 화면을 연다.

탭 포커스나 가시성 복귀만으로 네트워크 재확인을 시작하지 않는다. 보호 페이지 이동에서는 현재 이동의 인증을 확인하고 승인 전 업무 영역을 숨긴다. 공통 지점 화면은 확인과 대상 조회 대기 중 일반 메뉴를 유지하고 제목 한 줄과 업무 본문 세 줄을 장식 자리표시로 바꾼다. 계정 관리와 접근 안내의 제목·포커스는 기존대로 유지한다. 서버 세션 거절과 로컬 만료는 기존 로그인 화면으로 이동한다.

단위 검증은 RSA 서명·claims, HTTP·쿠키·CSRF·세션 경계와 프런트 응답 검증을 포함한다. 실제 격리 D1에서는 승인·세션 교체·즉시 권한 조회·경합·롤백을 검증한다. `npm run test:auth:runtime`은 임시 RSA 키로 서명한 JWT와 격리 local workerd·D1을 사용하여 승인 대기부터 세션 교체·로그아웃까지 실제 HTTP 경로를 검증한다. 개인 키·토큰·쿠키는 메모리에서만 사용한다. 로그인 화면 E2E의 Google 응답은 테스트 대역이며 실제 Google 계정 로그인 실측과 구분한다. 회원·이력 조회의 세션·지점 제한도 실제 로컬 HTTP와 D1에서 검증한다.

공식 자료: [Google ID 토큰 검증](https://developers.google.com/identity/gsi/web/guides/verify-google-id-token), [GIS JavaScript API](https://developers.google.com/identity/gsi/web/reference/js-reference), [jose](https://github.com/panva/jose).

## 지점 접근과 권한 변경 반영

인증이 켜진 환경의 관리자 지점 목록·기본 진입 지점은 `/api/admin/me`의 허용 지점이다. 주소를 직접 바꿔도 허용되지 않은 지점의 회원 요청을 화면에서 시작하지 않으며, 서버도 쿠키·현재 계정·지점 권한을 회원 SQL보다 먼저 검사한다. 허용 지점이 없는 계정에는 안내와 로그아웃을 제공한다.

`AUTH_ENABLED=true`일 때 기존 `GET /api/preview/branches/:branchId`와 회원 이력 GET을 보호한다. 가상 fixture·개발/테스트 환경 제한은 유지한다. 새 운영 회원 API나 실제 자료 전환은 회원 업무 이슈의 범위다. `POST .../kiosk`는 정확히 일치하는 가상 키오스크 경로만 기존 개발/테스트 예외를 유지하며 회원 전체 정보·관리 기능을 열지 않는다. production에서 `/api/preview`는 계속 503이다.

매 요청 primary 세션 조회를 통해 권한 변경 완료 이후 시작된 다음 요청에 최신 권한을 적용한다. 프런트가 전달하는 `X-Bjj-Admin-Version`은 권한 부여 근거가 아니라 화면 갱신 확인 값이다. 서버의 최신 버전과 다르면 409 `ADMIN_ACCESS_CHANGED`, 허용 지점이 없으면 403, 세션이 폐기됐으면 401이다. 현재 보호 범위에서 이 거절을 받으면 기존 회원·이력을 제거하고 요청을 취소한다. 세션 401은 로그인으로 이동하고 지점 403과 권한 버전 409는 권한 확인 오류로 처리한다. 이미 열린 화면에 서버가 자동 푸시하는 기능은 없으며 서버 권한 변경은 다음 보호 이동 또는 업무 요청에서 확인한다.

인증이 꺼진 개발 가상 미리보기는 기존대로 사용할 수 있다. 인증이 켜졌는데 권한 검사 연결이나 설정이 없으면 실패로 처리한다. 기존 가상 조회 측정 헤더는 인증 SQL을 포함하지 않으므로 인증 활성 환경에서는 반환하지 않는다. 별도 계측 Worker가 세션·권한 조회 SQL을 포함한 합계를 수집한다. 가상 세션과 실제 Google 로그인 경로의 측정 범위·결과는 각각의 실측 기록으로 구분한다.

## 가상 세션 원격 계측 재현 — 2026-10-05

2026-10-05 원격 48회 측정은 통제된 일회성 작업으로 마련한 가상 관리자 세션을 사용했다. `/api/admin/me`, 허용 지점의 회원·이력 조회, 허용되지 않은 지점 거절, 로그아웃·세션 폐기 후 거절을 확인한다. `challenge`나 `google` 로그인 경로를 호출하지 않으므로 실제 Google 로그인 성공·Google 공개키 갱신·토큰 검증 CPU의 증거로 사용하지 않는다. 상세 수치와 CPU 로그 대조 결과는 [인증 계측 기록](admin-auth-measurement.md)에 남긴다.

### 계측 Worker와 가상 D1 준비

추적되는 설정 예시는 [`wrangler.admin-auth.example.jsonc`](../wrangler.admin-auth.example.jsonc)다. 실제 계정·DB ID는 Git 제외 설정에만 적고, 별도 개발 Worker `bjj-member-manager-development-admin-session`과 4개 지점·지점당 100명인 격리 가상 D1에 연결한다. 템플릿의 ID는 모두 자리표시자이며 실제 환경 값으로 교체해야 한다.

설정을 `.wrangler/remote/admin-session/wrangler.jsonc`에 두면 `main`은 `../../../workers/admin-auth-measurement.ts`, `migrations_dir`는 `../../../migrations`, `$schema`는 `../../../node_modules/wrangler/config-schema.json`으로 맞춘다. `AUTH_ORIGIN`은 해당 Worker의 정확한 HTTPS 출처로 바꾼다. `APP_ENV=development`, `PREVIEW_ENABLED=true`, `AUTH_ENABLED=true`, `AUTH_MEASUREMENT_ENABLED=true`가 모두 필요하다.

예시의 `GOOGLE_CLIENT_ID=synthetic-admin-session-measurement.apps.googleusercontent.com`은 계측 설정용 자리표시자다. 실제 Google 로그인용 클라이언트가 아니며 Google 검증을 우회하지도 않는다. Google 서명 검증 구현은 그대로 유지한다.

```bash
npx wrangler deploy --config .wrangler/remote/admin-session/wrangler.jsonc --env-file .env.worker.example --dry-run
npx wrangler deploy --config .wrangler/remote/admin-session/wrangler.jsonc --env-file .env.worker.example
```

배포 전 설정의 대상이 격리 가상 DB인지 확인하고, 배포 결과의 버전 ID를 기록한다. 계측 Worker는 요청마다 가상 fixture 표식을 확인한다. 이 보호 조회 **1쿼리**가 모든 요청의 D1·CPU 합계에 포함되므로 운영 경로 자체의 비용과 구분한다. D1 오류로 일부 쿼리 메타데이터를 얻지 못하면 완전한 합계처럼 표시하지 않고 계측 헤더를 생략한다.

가상 세션 준비도 별도의 통제된 일회성 작업이다. 격리 가상 DB에서만 임시 `branch_admin` 계정과 수원·광주 권한, 단기 계측용 세션을 마련하고 성남·가상 네번째 지점은 배정하지 않는다. 무작위 세션 원문은 준비 프로세스의 메모리에만 두고 D1에는 해시만 저장한다. 공개 로그인 API로 임의 세션을 만들거나 실제 Google 계정의 쿠키를 복사하는 절차가 아니다. 계측 후 임시 세션·계정·권한과 계측 Worker를 정리한다.

### 세션 runner 입력과 실행

`node scripts/verify-remote-admin-session.ts`는 명령행 인자를 받지 않는다. 다음 필드를 가진 JSON을 **stdin으로만** 전달한다. 입력 JSON 전체나 세션 원문을 파일·`.env`·명령행 인자·터미널 기록에 남기지 않는다.

| 필드                 | 값                                                                                                                |
| -------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `workerUrl`          | 별도 계측 Worker의 HTTPS 루트 주소                                                                                |
| `expectedWorkerName` | `bjj-member-manager-development-admin-session`                                                                    |
| `expectedVersion`    | 이번 배포의 버전 UUID                                                                                             |
| `origin`             | `workerUrl`과 동일한 출처, 끝의 `/` 제외                                                                          |
| `credential`         | 준비 프로세스의 메모리에 있는 43자리 base64url 세션 원문                                                          |
| `adminVersion`       | 임시 관리자 계정의 현재 양의 정수 버전                                                                            |
| `branches`           | `[{"id":"rouge-suwon","memberId":"capacity-suwon-001"},{"id":"rouge-gwangju","memberId":"capacity-gwangju-001"}]` |
| `deniedBranchIds`    | `["10thplanet-seongnam","capacity-fourth"]`                                                                       |
| `outputPath`         | 선택 항목. 기본값 `.wrangler/remote/admin-session-http.json`; `.wrangler/remote/admin-session-*.json`만 허용      |

runner는 고정된 개발 Worker 이름·원격 주소·같은 출처와 기존 capacity fixture의 지점·회원 ID를 검사한다. 먼저 쿠키 없이 개발 환경·가상 DB의 health를 확인한다. 이후 `__Host-bjj_admin` 쿠키와 요청 헤더를 전송하고 `/me` 응답의 CSRF 값은 메모리에서 로그아웃에만 사용한다.

이미 세션을 준비한 프로세스에서는 다음처럼 메모리 값을 자식 프로세스의 stdin에 직접 연결한다. `publicOptions`는 위 표의 공개 설정이며 `sessionCredential`은 같은 프로세스에서 생성한 세션 원문이다. 이 예시는 새로운 bootstrap 도구가 아니라 메모리 전달 방식만 보여준다.

```js
import { spawn } from 'node:child_process'

const runner = spawn(process.execPath, ['scripts/verify-remote-admin-session.ts'], {
  stdio: ['pipe', 'inherit', 'inherit'],
})
runner.stdin.end(JSON.stringify({ ...publicOptions, credential: sessionCredential }))
```

요청은 병렬 부하 없이 250ms 간격으로 순차 실행한다. 수원·광주 두 지점 허용과 나머지 두 지점 거절 구성의 총 요청 수는 48회다.

| 경로·시나리오                  | 횟수 | 기대 결과                |
| ------------------------------ | ---: | ------------------------ |
| 가상 개발 health               |    1 | 200                      |
| 현재 세션 `/api/admin/me`      |   20 | 200                      |
| 허용 지점 회원 조회            |   10 | 각 지점 5회, 200         |
| 허용 지점 이력 1페이지         |   10 | 각 지점 5회, 200         |
| 미배정 지점 회원·이력 조회     |    4 | 각 지점·각 경로 1회, 403 |
| CSRF 로그아웃                  |    1 | 204, 세션 폐기           |
| 폐기한 쿠키로 세션·회원 재조회 |    2 | 각 401                   |

### 보고서와 CPU 증거 대조

출력 보고서에는 검증 실행 ID, 배포 버전, 경로·메서드·HTTP 상태·CF-Ray, 요청 시각, HTTP 왕복 시간, D1 쿼리·행 소비량만 남긴다. 쿠키·CSRF·회원 본문·계정 개인정보·외부 오류 원문은 출력하지 않는다. HTTP 왕복 시간은 CPU 시간이 아니다. 측정 헤더 누락·예상 밖 응답은 실패로 남기며 누락된 수치를 0으로 보충하지 않는다.

100% 수집으로 설정한 Cloudflare invocation 로그·root span을 같은 Worker·배포 버전·CF-Ray·메서드·쿼리를 포함한 경로·상태로 대조한다. 로그가 누락되면 동일 요청의 root span CPU 증거가 있을 때만 보완한다. 둘 다 없으면 미확인으로 남긴다.

```bash
node scripts/summarize-remote-cpu.ts \
  .wrangler/remote/admin-session-http.json \
  .wrangler/remote/admin-session-invocations.json \
  .wrangler/remote/admin-session-cpu.json \
  .wrangler/remote/admin-session-root-spans.json
```

### 실제 Google 로그인 검증과 남은 성능 검증

로컬 OAuth 설정·실제 로그인·최초 총관리자 등록과 승인 후 세션은 확인했다. [별도 원격 개발 환경](google-auth-remote-development.md)에 SPA와 API를 같은 HTTPS 출처로 배포하고 Google 허용 출처와 Workers 인증 설정을 맞췄다. 해당 원격 D1의 실제 Google 등록 신청을 검증하여 최초 총관리자 1명을 승인했다. 승인 신청·계정·감사 기록의 연결을 확인했고 승인 후 원격 Google 로그인 성공은 사용자 확인과 D1 세션 발급 기록으로 확인했다. 원격 관리자 화면·실제 Google 세션 교체·로그아웃과 가상 관리자 권한 변경·해제의 [상세 검증](admin-access-validation.md)을 완료했다. Google 토큰·쿠키를 runner 입력으로 복사하지 않는다.

2026-10-06 이 브라우저 흐름의 요청 식별자와 배포 버전을 Cloudflare CPU·D1 기록에 연결했다. 실제 Google 로그인 10회는 모두 200이며 전체 HTTP·D1 53건을 수집했다. CPU는 invocation·root span 51건을 교차 대조했고 최대 16ms로 Free 기준을 충족하지 못했다. Google 요청의 JWKS 추적은 포함 4건·없음 3건·불완전 3건이며 첫 요청이라는 이유만으로 새 isolate나 캐시 초기 상태를 확정하지 않는다. [실제 Google 인증 실측](google-auth-measurement.md)에 누락과 예산을 보존한다. 후속 작업과 완료 기준은 [이슈 #4](https://github.com/ninezero90hy/bjj-member-manager/issues/4)와 [PR #22](https://github.com/ninezero90hy/bjj-member-manager/pull/22)를 따른다. 가상 세션 48회 측정과 로컬 RSA 검증은 실제 로그인 실측과 별도 근거로 유지한다.
