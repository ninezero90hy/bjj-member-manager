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

업무 규칙은 [요구사항](requirements.md), 인증·저장 계약은 [아키텍처](architecture.md), 검사·원격 증거 기준은 [검증 기준](validation.md)을 따른다.

## 2단계 실제 Google 재측정 — 2026-10-07

개선 구현 커밋 `519f9a19fecd4d36b18afcaaf73ca1ba710f2505`를 기존 별도 개발 Worker에 minify 배포했다. 배포 버전은 `d426f741-7486-4e7e-9445-2390dfea99be`이며 4지점·가상 회원 400명·승인된 실제 Google 계정 1개를 유지했다. 요금제·OAuth 권한·키 TTL·업무 규칙을 변경하지 않았다.

한국 시간 00:47:27~01:03:01에 공식 GIS에서 매번 새 nonce로 Google 로그인 10회를 수행했고 모두 200이었다. 전체 HTTP 53건의 D1 계측은 SQL 134개·읽기 269행·쓰기 102행이다. 로그아웃 204와 이후 세션 401도 확인했다. [캐시 관측 요약](measurements/google-auth-cache-observations-2026-10-07.json)은 CPU 전체 대조 전의 측정 사실을 보존한다.

실제 캐시 상태는 최초 키 조회 6건·fresh 재사용 4건이고 캐시 객체는 6개였다. 첫 키 조회 후 10분 이상 경과한 요청도 새 객체의 `initial`이었다. `refresh`로 선택한 요청에 `expired` 상태가 없었으므로 **같은 캐시의 실제 TTL 갱신은 미확인**이다. 캐시 TTL을 줄이거나 시계를 조작해 성공으로 바꾸지 않는다. 설치된 jose의 10분 경계 갱신은 단위 테스트에서 별도로 검증하며 실제 원격 갱신의 대용으로 표시하지 않는다.

증거 CLI에 `--require-cache-lifecycle` 선택 기준을 추가했다. 같은 객체의 initial·fresh·expired 상태와 연결된 완전한 Google fetch trace를 함께 요구하며, 누락·동시 요청·객체 교체는 갱신 증거로 채택하지 않는다. 미완료 보고서는 저장하고 종료 코드 1을 반환한다. 기존 회차의 6개 인자 호출과 CPU strict 검증은 유지한다.

초기 수집에서는 첫 키 조회 10ms·재사용 3ms를 invocation/root 양쪽에서 확인했다. 이후 키 조회에서 13ms가 live tail·invocation·root에 모두 나타났다. **개선 후에도 Free의 10ms 초과 표본이 남았다.** 전체 요청의 최종 CPU·D1 대조와 일일 예산은 3단계에서 기록한다. 저장 로그 일부가 조회되지 않아 실시간 tail을 붙인 별도 회차도 수행하며, 재시도한 요청으로 이전 누락을 채우지 않는다.

### 전체 합성 로그인 추가 진단

세 개의 격리 local workerd·D1에서 measurement Worker의 전체 로그인 경로를 profile했다. JWKS만 합성 응답으로 바꾸었고 RS256·nonce·세션 발급·현재 권한 검증을 실행했다. Challenge와 토큰 생성은 profile 밖이며 실제 Google·원격 DB·네트워크는 포함하지 않는다. [비민감 집계](measurements/google-auth-whole-login-profile-2026-10-07.json)에 9개 profile을 보존한다.

| 경로               |        반복 수 | 연산당 non-idle 표본 중앙값 |
| ------------------ | -------------: | --------------------------: |
| 최초 Google POST   |  runtime당 1회 |                    13.715ms |
| fresh 키·새 세션   | runtime당 40회 |                     7.239ms |
| fresh 키·세션 교체 | runtime당 40회 |                     6.544ms |

반복 신규 로그인에서 D1 binding 호출 스택의 표본은 약 3.83ms/회, 선택한 jose 검증 스택은 약 0.42ms/회였다. 최초 jose 스택은 2.31~2.79ms였고 전체 최초 표본의 편차도 컸다. D1 직렬화·binding 처리와 최초 검증을 추가 조사할 근거이며 특정 함수가 원격 초과의 전부라는 결론은 아니다. 최초 POST 이전에 challenge가 실행됐으므로 isolate cold start도 증명하지 않는다. 로컬 응답 시간은 CPU로 사용하지 않는다.

로컬 검증은 `npm run check`의 단위 733건·포맷·린트·타입·빌드·격리 Workers/D1 통합과 `npm run test:e2e` 37건이 통과했다. 이 단계의 추가 변경은 로컬 증거 집계기·CLI·문서·기능 안내다. 원격 성능·갱신 미확인을 로컬 검사 성공으로 대체하지 않는다.
