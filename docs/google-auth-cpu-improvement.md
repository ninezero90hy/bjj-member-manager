# Google 로그인 CPU 개선·재측정

## 1단계 원인 조사와 개선 — 2026-10-07

[이슈 #4](https://github.com/ninezero90hy/bjj-member-manager/issues/4)의 인증 계약과 Workers Free 구성을 유지한다. 기존 실제 Google 회차의 최대 CPU 16ms·HTTP 53건 중 CPU 51건과 미확인 두 요청은 [기존 실측](google-auth-measurement.md)에 보존한다. 2026-10-07 같은 회차의 invocation·root span을 끝 페이지까지 다시 조회했지만 두 CPU 기록을 복원하지 못했다. 기존 미확인을 새 측정이나 D1 SQL 시간으로 채우지 않는다.

### 확인한 반복 처리

- 설치된 jose 6.2.12는 이미 공개 JWKS와 알고리즘별 import된 CryptoKey를 캐시한다. 같은 캐시를 추가하거나 TTL을 늘리지 않는다. RS256·issuer·audience·기간·nonce·subject·검증 이메일·azp 검사, 10분 키 TTL·30초 unknown-kid cooldown·5초 timeout을 유지한다.
- 기존 비밀값 비교는 매번 HMAC 키 import·서명·검증을 실행했다. Workers에서 두 문자열을 SHA-256 고정 32바이트로 만든 뒤 native `timingSafeEqual`로 비교한다. native 미지원 런타임에서만 기존 HMAC을 사용하며 native 오류를 fallback으로 숨기지 않는다. 길이나 문자열 내용의 직접 비교로 대체하지 않는다. [Workers Web Crypto](https://developers.cloudflare.com/workers/runtime-apis/web-crypto/#timingsafeequal)
- 기존 로그인은 세션 발급 batch 뒤 같은 자격 증명을 다시 해시하고 현재 권한을 별도로 조회했다. `issueAndRead`는 발급·이전 세션 회수·현재 권한 SELECT를 하나의 `first-primary` batch로 처리한다. SQL 문장 수는 유지하고 D1 binding 호출을 5회에서 4회로 줄인다. 마지막 조회 실패도 발급·회수와 함께 롤백한다. 이후 `/me`·지점 접근은 매 요청 현재 primary 권한을 다시 확인하며 권한 캐시를 추가하지 않는다. [D1 batch·Sessions API](https://developers.cloudflare.com/d1/worker-api/d1-database/)

공개키 fetch가 포함된 기존 로그인은 16·10·10·16ms였고 fetch가 없는 완전 trace는 6·4·7ms였다. 네트워크 대기 시간은 CPU가 아니며 이 상관관계만으로 공개키 조회를 유일한 원인으로 확정하지 않는다.

### 로컬 프로파일 근거

가상 RSA/JWKS만 사용하는 local workerd에서 V8 Profiler로 비교했다. 실제 Google·D1·원격 네트워크·새 isolate 초기화는 포함하지 않는다. 각 반복 요청의 비idle 표본을 연산 수로 나눈 값이며 `(program)` 등 원인을 구분하지 못한 비idle 표본도 포함한다. [개인정보 없는 집계](measurements/google-auth-local-profile-2026-10-07.json)에 세 라운드를 보존한다.

| 연산                                   | 라운드당 반복 | 연산당 비idle 표본 중앙값 |
| -------------------------------------- | ------------: | ------------------------: |
| 기존 HMAC 비교                         |         5,000 |                 0.02434ms |
| 고정 해시·native 비교                  |         5,000 |                 0.01513ms |
| JWKS JSON 해석·매번 키 import·JWT 검증 |         1,000 |                 0.19293ms |
| 매번 JWK import·JWT 검증               |         1,000 |                 0.11998ms |
| import된 키 재사용·JWT 검증            |         1,000 |                 0.06501ms |

비교 연산의 로컬 표본은 약 38% 줄었다. 이것은 요청 전체의 원격 16ms를 해결했다거나 CPU 한도에 합격했다는 결과가 아니다. 원문 프로파일 15개와 일회성 합성 실행기는 Git 제외 `cpu-improvement/`에 보관한다. 실제 원격 함수 구간에 `performance.now()` 차이를 붙여 CPU로 표시하지 않는다. [공식 CPU 프로파일 안내](https://developers.cloudflare.com/workers/observability/dev-tools/cpu-usage/)

### 재측정에서 확인할 조건

별도 개발 계측 Worker의 Google 검증은 기존 singleton을 그대로 사용한다. `X-Bjj-Google-Jwks`에는 캐시 instance ID·jose `fresh/reloading`의 전후 상태·공개 키 선택 성공 여부·마지막 성공 시각만 담는다. 토큰·nonce·계정·키 본문·kid는 담지 않으며 운영 Worker에는 이 헤더를 추가하지 않는다. observer 오류는 검증 결과를 바꾸지 않는다.

`initial`·`fresh`·`expired`는 키 선택 직전의 공개 캐시 상태다. 겹치는 요청은 `concurrent`로 분리하며 어떤 요청이 키 fetch를 수행했는지 헤더로 추정하지 않는다. 마지막 키 선택 시각은 jose TTL 시작 시각이 아니다. 실제 Google fetch 유무는 해당 요청의 완전한 child span과 대조한다.

첫 로그인·반복 로그인·10분 TTL 경과 뒤 새 nonce의 Google 로그인을 같은 배포 버전에서 수행한다. TTL 갱신은 같은 cache instance의 `hasLoaded=true`·`freshBefore=false`와 실제 certs fetch를 함께 확인한다. ID가 바뀌면 새 캐시 초기 요청으로 구분하고 요청 순서만으로 갱신이나 warm을 확정하지 않는다. 모든 HTTP의 invocation/root CPU·D1 메타데이터를 끝의 빈 페이지까지 수집한다. 기존 회차의 누락은 남겨 두고 새 회차의 완전 대조 여부를 별도로 판정한다.

현재 단계는 코드 개선과 로컬 진단이다. 원격 재측정·무료 한도 판정은 다음 단계에서 확정한다. 업무 규칙은 [요구사항](requirements.md), 인증·저장 계약은 [아키텍처](architecture.md), 검사·원격 증거 기준은 [검증 기준](validation.md)을 따른다.
