# 관리자 Google 로그인·계정·권한

## 구현 순서와 상태

이슈 [#4](https://github.com/ninezero90hy/bjj-member-manager/issues/4)를 다섯 단계로 진행한다. 단계마다 검증 후 커밋하며 최종 푸시·PR에서 전체 범위와 실측을 연결한다.

1. Google 검증·승인 계정 연결: 구현 완료. Google RS256 서명·issuer·audience·만료·iat·nonce·sub·email_verified·azp를 검사한다. 검증된 sub가 승인 계정과 연결되어야 한다.
2. 서버 세션·로그아웃·로그인 화면: 구현 완료. 8시간 절대 만료·세션 교체·CSRF 로그아웃과 Google 로그인 화면을 연결했다.
3. 총관리자의 등록 신청 승인·관리자 역할·지점 배정: 후속 단계.
4. 지점 접근 제한·기존 세션의 즉시 권한 반영: 후속 단계.
5. 실제 Google 로그인 경로의 원격 CPU·D1 소비: Google 클라이언트 설정과 사용자 로그인 이후 측정.

## 계정 연결과 최초 총관리자

Google 로그인이 성공한 미등록 계정은 `admin_login_requests`에 검증된 `sub`·표시 이메일·이름을 남긴다. 아직 승인되지 않았다는 403을 반환하며 업무 세션은 발급하지 않는다. 등록 신청은 7일간 유효하며 동일 sub의 재신청은 대기 중인 신청만 갱신한다. 이메일이 같아도 다른 sub의 승인 계정에 연결하지 않는다.

총관리자는 로그인으로 검증된 신청을 선택하고 역할과 지점을 지정한다. 공개 첫 로그인이나 이메일 일치만으로 총관리자를 생성하지 않는다. 최초 총관리자는 신뢰된 운영자가 신청 ID와 Google 계정 소유자를 확인한 뒤 로컬 CLI로 지정한다. 기존 총관리자가 있으면 중복 bootstrap을 거절하며, 개발 가상 seed의 비활성 관리자는 가상 표식을 확인한 경우만 예외로 구분한다.

```bash
npm run db:migrate:development
node scripts/bootstrap-admin.ts --environment development --request-id <확인한-등록-신청-ID>
```

CLI는 명시한 로컬 개발/테스트 D1만 사용한다. 원격 운영 DB의 bootstrap은 별도 환경·대상 확인 후 검증된 신청을 관리 절차로 처리한다. 계정 이메일·Google sub·실제 자격 증명을 소스나 예시에 기록하지 않는다.

## Google 설정

Google Cloud의 웹 애플리케이션 OAuth 클라이언트에 실제 사용할 JavaScript 출처를 등록한다. 로컬 기본 출처는 `http://localhost:5173`이며 `127.0.0.1`을 사용할 경우 별도 출처로 등록하고 앱 설정과 일치시킨다. GIS popup callback 방식을 사용하며 Google API 접근 권한·refresh token·client secret은 필요하지 않다.

Workers 환경에 `AUTH_ENABLED=true`, `GOOGLE_CLIENT_ID=<웹 클라이언트 ID>`, `AUTH_ORIGIN=<정확한 출처>`를 설정한다. 기본 개발 구성은 `AUTH_ENABLED=false`이며 Google 연결 준비 전에는 기존 가상 미리보기를 유지한다. 실제 ID는 Git 제외 `.dev.vars.development` 또는 별도 원격 설정에서 관리하고 예시 파일에는 넣지 않는다. 클라이언트 ID는 공개 설정이며 서버 config API가 화면에 제공한다.

## 검증과 보안 경계

- `GET /api/admin/auth/challenge`: 커스텀 요청 헤더와 출처를 확인하고 브라우저 쿠키에 묶인 5분 유효 nonce를 발급한다.
- `POST /api/admin/auth/google`: 출처·JSON 크기·쿠키·nonce를 확인하고 challenge를 원자적으로 한 번만 소비한다. 이후 Google 서명과 claims를 검증하고 승인된 활성 관리자 sub와 연결한다.
- HTTPS 쿠키는 `__Host-` 접두사·Secure·HttpOnly·SameSite=Lax·Path=/를 사용한다. 로컬 development/test의 localhost HTTP에만 개발 쿠키를 허용한다.
- Google 토큰과 쿠키 원문은 DB·오류 응답·로그에 보관하지 않는다. challenge와 nonce는 해시만 저장한다. 인증·권한 응답은 no-store다.
- JWT 검증에는 Web Crypto/Workers를 지원하는 `jose`를 사용한다. 공개 Google JWKS만 10분 캐시하고 계정·세션·지점 권한은 캐시하지 않는다. 이 캐시 TTL은 jose의 명시 설정이며 Google 응답 Cache-Control 자동 적용이 아니다.
- 테스트에서만 로컬 RSA 공개 키와 시각을 코드로 주입한다. 원격 Worker 환경 값으로 Google 서명 검증을 우회하는 기능은 제공하지 않는다. 테스트 키로 발급한 JWT의 검증은 실제 Google 발급 토큰 검증과 구분한다.

## 세션과 로그인 화면

승인된 계정에는 8시간 유효한 무작위 세션 쿠키를 발급한다. D1에는 해시만 저장하며, 같은 브라우저에서 다시 로그인하면 이전 세션을 함께 폐기한다. `GET /api/admin/me`는 매 요청 D1 primary에서 활성 계정·현재 역할·허용 지점을 읽는다. 세션 확인으로 만료 시간을 늘리거나 매번 DB에 쓰지 않는다.

`POST /api/admin/auth/logout`은 정확한 Origin과 세션에 연결된 CSRF 헤더를 확인하고 D1 세션을 폐기한 뒤 쿠키를 제거한다. DB 오류를 로그아웃 성공으로 표시하지 않는다. 화면에서도 실패 시 관리자 정보를 제거하고 재확인을 안내한다.

브라우저에는 Google 토큰·세션 응답을 영구 저장하지 않는다. 로그인 화면은 승인 대기 신청 번호와 설정·SDK 오류를 안내한다. 설정 조회 실패나 인증 미설정 상태에서는 관리자 화면을 열지 않는다. 인증이 꺼져 있고 서버가 명시적으로 개발 미리보기를 허용하는 경우에만 가상 화면을 연다.

단위 검증은 RSA 서명·claims, HTTP·쿠키·CSRF·세션 경계와 프런트 응답 검증을 포함한다. 실제 격리 D1에서는 승인·세션 교체·즉시 권한 조회·경합·롤백을 검증한다. `npm run test:auth:runtime`은 임시 RSA 키로 서명한 JWT와 격리 local workerd·D1을 사용하여 승인 대기부터 세션 교체·로그아웃까지 실제 HTTP 경로를 검증한다. 개인 키·토큰·쿠키는 메모리에서만 사용한다. 로그인 화면 E2E의 Google 응답은 테스트 대역이며 실제 Google 계정 로그인 실측과 구분한다. 업무 조회 API의 세션·지점 제한은 4단계에서 연결한다.

공식 자료: [Google ID 토큰 검증](https://developers.google.com/identity/gsi/web/guides/verify-google-id-token), [GIS JavaScript API](https://developers.google.com/identity/gsi/web/reference/js-reference), [jose](https://github.com/panva/jose).
