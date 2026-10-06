# Google 로그인 CPU 개선·재측정

최신 판정은 아래 [일반 로그인 TTL 갱신 최종 확인](#일반-로그인-ttl-갱신-최종-확인--2026-10-07)을 따른다. 이전 회차의 실패·미확인·누락은 측정 당시 기록으로 보존한다.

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

## 3단계 전체 증거 대조와 무료 예산 — 2026-10-07

같은 배포 버전에서 주회차와 별도 수집 회차를 각각 대조했다. HTTP의 CF-Ray·메서드·경로·상태·배포 버전이 일치하는 CPU만 사용한다. 저장 invocation·HTTP root span·live Wrangler TraceItem을 서로 다른 출처로 보존하며 중복 CPU를 합산하지 않는다. 출처가 겹치면 CPU가 같아야 한다. wall 시간·SQL 시간·다른 요청의 CPU로 누락을 채우지 않는다.

| 확인 항목                              |          주회차 | 별도 수집 회차 |
| -------------------------------------- | --------------: | -------------: |
| HTTP / 실제 Google 로그인 성공         |         53 / 10 |         18 / 3 |
| 저장 invocation / root CPU             |         51 / 51 |        18 / 18 |
| live tail CPU / 세 출처 모두 일치      |         14 / 14 |        18 / 18 |
| CPU 대조                               |           51/53 |          18/18 |
| 최대 CPU                               |            25ms |           10ms |
| 10ms 경계 / 10ms 초과                  |           1 / 5 |          1 / 0 |
| 완전한 Google trace                    |            9/10 |            3/3 |
| 실제 initial / fresh / expired 키 상태 |       6 / 4 / 0 |      3 / 0 / 0 |
| HTTP D1 헤더 확보                      |           53/53 |          18/18 |
| HTTP와 연결 D1 span 카운터 일치        |           51/53 |          18/18 |
| 전체 HTTP SQL / 읽기 / 쓰기            | 134 / 269 / 102 |   42 / 80 / 30 |
| 독립 연결 span SQL / 읽기 / 쓰기       |  125 / 252 / 92 |   42 / 80 / 30 |

[주회차 전체 집계](measurements/google-auth-2026-10-07.json)와 [별도 수집 집계](measurements/google-auth-recollection-2026-10-07.json)에 요청별 출처·캐시 조건·D1 대조·누락·수집 페이지를 남겼다. `cold/warm/refresh`는 브라우저에서 선택한 요청 단계이며 실제 캐시 상태는 아니다. 주회차 initial CPU는 10·20·13·25·13·12ms, fresh CPU는 3·5·5ms와 미확인 1건이다. 별도 회차의 로그인 10·9·9ms는 모두 새 캐시의 initial이었다. 서로 다른 회차나 캐시 상태의 최대값 차이를 개선율로 해석하지 않는다.

저장 invocation·span은 끝의 빈 페이지까지 조회했고 모든 페이지 ABR은 1이었다. 주회차 invocation 8페이지·span 21페이지, 별도 회차 4페이지·8페이지를 보존한다. 이는 조회 완료의 근거이며 저장 누락이 없다는 근거는 아니다. live tail은 주회차 중간부터 연결했으므로 앞선 누락을 복원하지 못한다. 별도 회차는 수집된 18개 HTTP 전부에서 invocation·root·tail의 CPU와 wall 표시가 일치했다. upstream의 정확한 drop 카운터는 제공되지 않아 전달받지 않은 이벤트의 손실률을 0으로 보장하지 않는다. Tail 원문은 메모리에서 안전한 필드만 골랐으며 원문·자격 증명·SQL·Wrangler 디스크 로그는 저장하지 않았다. [실시간 로그](https://developers.cloudflare.com/workers/observability/logs/real-time-logs/), [TraceItem CPU의 ms 단위 구현](https://github.com/cloudflare/workerd/blob/main/src/workerd/api/trace.c%2B%2B#L191-L210)

### 이전 미확인과 이번 누락

| 회차            | CPU 미확인 요청                                      | 재조회 결과   |
| --------------- | ---------------------------------------------------- | ------------- |
| 이전 2026-10-06 | `POST /api/admin/auth/google` · `a45db174a836ce43`   | 복원하지 못함 |
| 이전 2026-10-06 | `GET /api/admin/me` · `a45db3763f5c9c20`             | 복원하지 못함 |
| 이번 주회차     | `GET /api/admin/auth/challenge` · `a465cf8cbcaad3d9` | 복원하지 못함 |
| 이번 주회차     | `POST /api/admin/auth/google` · `a465d0db8e23d3d9`   | 복원하지 못함 |

이전 회차는 원래 버전의 invocation·span을 다시 끝 페이지까지 조회했지만 CPU 51/53 상태였다. [재조회 기록](measurements/google-auth-log-recovery-2026-10-07.json)을 별도로 남기며 기존 실측 파일은 수정하지 않는다. 이번 주회차도 정확한 Ray 조회와 버전 필터를 뺀 시간 구간 조회를 수행했지만 두 CPU는 없었다. root와 연결되지 않은 D1 span 3개는 주회차에 배정하지 않는다. 별도 회차의 완전 대조는 새로운 18개 요청의 결과이며 이전 또는 주회차의 미확인을 해결한 결과가 아니다.

### 재현과 검사 결과의 의미

`report:google-auth:remote`의 기존 6개 파일 인자는 유지한다. `--tail-invocations`는 안전하게 투영한 실시간 CPU, `--d1-spans`는 독립 D1 카운터 대조, `--require-cache-lifecycle`는 같은 캐시의 initial·fresh·expired와 완전한 fetch trace 확인을 추가한다. D1 span은 실제 trace·부모 연결로만 HTTP에 배정하며 batch의 SQL 문장 수를 한 번 합산한다. 카운터 일치와 전체 trace 완전성은 별개다.

아래 원본은 Git 제외 개발 산출물이다. 재현 명령은 새 로그인을 만들거나 원격 데이터를 변경하지 않는다.

```sh
measurement_dir=.wrangler/remote/google-auth-spa/remeasure-20261007
measurement_version=d426f741-7486-4e7e-9445-2390dfea99be
primary_dir="$measurement_dir/attempt-01"
npm run report:google-auth:remote -- \
  "$primary_dir/google-measurement-http.json" \
  "$primary_dir/google-measurement-invocations.json" \
  "$primary_dir/google-measurement-roots.json" \
  "$primary_dir/google-measurement-traces.json" \
  "$measurement_version" "$primary_dir/verified-summary.json" \
  --tail-invocations "$primary_dir/google-measurement-tail-invocations.json" \
  --d1-spans "$primary_dir/google-measurement-spans.json" \
  --require-cache-lifecycle

recollection_dir="$measurement_dir/attempt-02"
npm run report:google-auth:remote -- \
  "$recollection_dir/google-measurement-http.json" \
  "$recollection_dir/google-measurement-invocations.json" \
  "$recollection_dir/google-measurement-roots.json" \
  "$recollection_dir/google-measurement-traces.json" \
  "$measurement_version" "$recollection_dir/verified-summary.json" \
  --tail-invocations "$recollection_dir/google-measurement-tail-invocations.json" \
  --d1-spans "$recollection_dir/google-measurement-spans.json"

npm run budget:google-auth:free -- \
  docs/measurements/google-auth-2026-10-07.json \
  docs/measurements/free-budget-2026-10-05.json \
  docs/measurements/google-auth-free-budget-2026-10-07.json
```

주회차 대조 명령은 미완료 보고서를 저장하고 종료 코드 1을 반환했다. 이번 코드 변경의 검사 실패가 아니라 누락 CPU·로그인 trace·D1·TTL 조건의 미충족을 그대로 드러낸 결과다. 별도 회차는 CPU·D1 대조가 완료되어 코드 0이지만 캐시 TTL 검증 옵션을 적용하지 않았고 CPU 안전성도 충족하지 않았다. 예산 명령의 코드 0은 계산 성공을 뜻하며 무료 한도 판정은 `overall: false`다.

### 무료 한도 판정

일일 가정은 기존 가상 조회 5,100회·읽기 845,800행, Google 로그인 흐름 20회, 추가 세션 조회 1,000회, 기존 관리자 요청 1,100회의 현재 권한 확인과 미구현 업무 쓰기 10,000행을 포함한다. [최신 예산 집계](measurements/google-auth-free-budget-2026-10-07.json)는 경로별 관측 최대 비용을 적용한다.

| 일일 가정  |            요청 |              D1 읽기 |         D1 쓰기 |
| ---------- | --------------: | -------------------: | --------------: |
| 기본       |   6,220 (6.22%) |   861,080 (17.2216%) | 10,260 (10.26%) |
| 재시도 2배 | 12,440 (12.44%) | 1,722,160 (34.4432%) | 20,520 (20.52%) |
| Free 한도  |         100,000 |            5,000,000 |         100,000 |

일일 요청·D1 가정은 한도 안이다. HTTP 요청 CPU 한도는 10ms이며 현재 보수적 검증 기준 `<10ms`를 유지한다. 주회차 25ms 초과, 별도 회차 10ms 경계, 주회차 CPU 누락 때문에 **무료 운영 적합성은 미확인·미충족**이다. HTTP 200이나 일일 예산 여유만으로 CPU 통과를 판정하지 않는다. [Workers 한도](https://developers.cloudflare.com/workers/platform/limits/), [D1 Free 가격·일일 한도](https://developers.cloudflare.com/d1/platform/pricing/), [D1 저장·쿼리 제한](https://developers.cloudflare.com/d1/platform/limits/)

다른 Worker·DB의 계정 전체 소비, 실제 미구현 업무 쓰기, 장기 저장 용량은 이번 예산에 포함하지 않는다. 계정 요금제 API는 조회 권한이 없어 이전 사용자의 Free 대시보드 확인을 유지했으며 요금제를 변경하지 않았다. 마지막 읽기 전용 DB 확인에서 가상 회원 400명·지점 4개·활성 실제 관리자 1명·활성 실제 세션 0개·FK 오류 0개였다. 로그아웃 뒤 `/me` 401을 확인했고 정리 확인 쿼리는 회차 D1 소비에 섞지 않았다.

1단계의 반복 연산·D1 호출 감소는 적용했지만 전체 원격 CPU 감소를 입증하지 못했다. 다음 조사는 D1 binding 처리·직렬화와 최초 JWT 검증의 비용, 같은 캐시의 실제 TTL 갱신 및 요청 전체 증거 수집이다. [이슈 #4](https://github.com/ninezero90hy/bjj-member-manager/issues/4)와 [PR #22](https://github.com/ninezero90hy/bjj-member-manager/pull/22)는 완료 처리하지 않으며 회원 저장 구현 #5는 시작하지 않는다.

이 단계의 로컬 검증은 `npm run check`의 단위 753건·포맷·린트·타입·빌드·격리 Workers/D1 통합과 `npm run test:e2e` 37건이 모두 성공했다. 검사 시 2단계 커밋 `9b9d857`에 이번 미커밋 변경을 포함했다. CPU 출처 충돌·누락, D1 부모 그래프·batch 합산, 미완료 시 CLI 실패, 날짜·예산 출처를 추가 검증했으며 기대값 완화나 검사 제외는 하지 않았다. 독립 diff 리뷰와 실제 입력의 D1 재집계에서도 불일치가 없었다. GitHub CI는 푸시 후 해당 SHA의 결과를 PR에 기록하며 로컬 성공과 구분한다.

## 추가 개선 1단계 — 검증된 subject의 primary batch

2026-10-07 추가 개선에서 승인 계정 조회와 세션 발급·교체·현재 권한 조회를 같은 `first-primary` batch로 묶었다. `issueForSubject`는 Google 서명·claims·nonce 검증이 끝난 subject만 받는다. 미등록 계정은 세션을 만들지 않고 기존 승인 요청 절차로 이동하며 비활성 계정은 거절한다. 이전 세션 폐기는 새 세션 INSERT 성공 조건을 유지한다. 권한 조회 실패는 전체 batch를 롤백한다. 매 요청 권한 확인·10분 JWKS TTL·RS256 검증은 유지한다.

개발 계측 보호 조회까지 포함한 D1 binding 호출은 4회에서 3회로 줄었고 SQL 문장 수는 신규 로그인 5개·교체 6개로 같다. account 조회는 비활성 여부 한 열만 반환하므로 계정 전체 행을 별도로 직렬화하지 않는다. 계측 meta를 잃는 `raw()` 조회는 사용하지 않았다. [D1 API](https://developers.cloudflare.com/d1/worker-api/d1-database/), [prepared statement 결과](https://developers.cloudflare.com/d1/worker-api/prepared-statements/)

같은 local workerd 실행기의 3라운드 비idle 표본 중앙값은 최초 POST 13.715→10.802ms, fresh 신규 7.239→6.018ms, fresh 교체 6.544→5.543ms였다. [추가 프로파일](measurements/google-auth-subject-batch-profile-2026-10-07.json)에 기존과 새 표본을 분리했다. 이는 로컬 합성 JWKS·D1 진단이며 실제 Google 원격 CPU 개선율이나 무료 합격의 근거가 아니다. 최초 검증의 jose 알고리즘·키 import·claim 검사를 바꾸지 않았으며 JWT 검증 자체의 비용 감소를 입증하지 않는다.

실제 로컬 D1에서 subject 발급·세션 교체, 미등록·비활성 거절, 이전 세션 보존과 권한 조회 실패 롤백을 검증했다. 추가 원격 회차의 배포·TTL·전체 CPU/D1 결과는 후속 절에 기록한다. 이전 실패·누락은 보존한다.

추가 개선의 로컬 `npm run check`와 E2E 37개가 통과했다. 기존 계정 조회 실패 테스트는 합친 batch의 계정 조회 실패로 이동했으며 동일한 503·쿠키 미발급·민감 오류 비노출 기대를 유지한다.

## 추가 개선 2단계 — 실제 TTL 경과와 캐시 관측

구현 `13f2c73`을 기존 별도 개발 Worker에 minify 배포했다. 버전은 `7124f722-92e3-45ae-83e8-f2992bf6d6db`다. 4지점·가상 회원 400명·승인 관리자 1명을 유지했으며 실제 회원 업무·OAuth 권한·요금제·키 TTL을 변경하지 않았다. 실시간 tail을 먼저 연결하고 한국 시간 01:35:46~01:47:44의 실제 Google 로그인 6회, 주기적인 세션 조회와 로그아웃·회수 확인을 수행했다. HTTP 53건에 로그인 준비와 TTL 대기 중 조회도 포함한다.

[안전한 캐시 관측](measurements/google-auth-subject-cache-2026-10-07.json)에서 같은 첫 캐시의 initial·fresh를 확인했다. 최초 키 선택 성공에서 10분 이상 실제 시간이 지난 후 새 nonce의 Google 로그인 3회를 수행했지만 다른 캐시의 initial·fresh·fresh였다. 전체 캐시 객체는 3개, initial 3건·fresh 3건·expired 0건이다. **같은 캐시의 실제 TTL 갱신은 미확인**이다. 계속된 세션 조회로 Cloudflare isolate의 고정을 보장할 수 없으며 요청 단계 `refresh`를 실제 갱신 증거로 바꾸지 않는다. TTL 단축·시계 조작·서명 우회는 하지 않았다.

로그인 6회는 모두 200이었고 로그아웃은 204, 이후 세션 조회는 401이었다. 토큰·nonce·계정·쿠키 본문 없이 공개 캐시 상태·CF-Ray·D1 헤더만 보관했다. CPU·D1 전체 대조와 무료 판정은 다음 절을 따른다. 과거 회차의 실패·누락은 유지하며 이 측정만으로 #4를 완료하거나 PR #22를 병합하지 않는다.

## 추가 개선 3단계 — 전체 증거 대조·무료 판정

추가 개선 버전의 [전체 집계](measurements/google-auth-subject-batch-2026-10-07.json)는 HTTP 53건·Google 로그인 6건을 보존한다. 저장 invocation 52건, root CPU 53건, 실시간 tail CPU 53건이다. root와 tail은 53건 모두 일치하고 세 출처가 있는 52건도 일치했다. 저장 invocation이 없는 세션 조회 한 건은 같은 CF-Ray·메서드·경로·상태·배포 버전의 root와 tail로 CPU 2ms를 확인했다. 저장 누락을 복원했다고 표시하지 않는다.

| 항목                              | 추가 개선 회차 |
| --------------------------------- | -------------: |
| HTTP / 실제 Google 로그인 성공    |         53 / 6 |
| 저장 invocation / root / tail CPU |   52 / 53 / 53 |
| CPU 대조 / 최대                   |   53/53 / 11ms |
| 실제 initial / fresh / expired    |      3 / 3 / 0 |
| HTTP D1 헤더 / 독립 span 일치     |  53/53 / 52/53 |
| HTTP SQL / 읽기 / 쓰기            | 122 / 304 / 61 |
| 독립 연결 SQL / 읽기 / 쓰기       | 120 / 297 / 61 |

initial 로그인 CPU는 8·7·11ms, fresh는 3·6·6ms였다. 11ms 요청은 저장 invocation·root·tail에서 모두 일치했다. 10ms 경계 표본은 없고 초과 1건이다. 과거 최대 25ms와 새 최대 11ms의 차이를 동일 표본 개선율로 해석하지 않는다. 최초 JWT 자체의 비용 감소나 운영 부하에서의 상한도 입증하지 않는다.

저장 로그는 4페이지, span은 9페이지를 끝의 빈 페이지까지 조회했다. 모든 페이지 ABR은 1이다. trace view의 보고된 span 수와 로그인 6건의 전체 연결 span이 일치하고 Google 공개키 fetch는 initial 3건에서 확인했다. root만 남은 세션 조회 `a4661a116c9176b3`의 D1 연결 span 두 개와 저장 invocation은 없다. service·version 필터를 빼고 정확한 trace ID `319356e719fe041389478906555ca018`로 재조회해도 root 하나만 반환됐다. 이 요청의 HTTP D1 헤더는 SQL 2개·읽기 7행·쓰기 0행이다. 다른 요청·다른 회차의 span으로 이 누락을 채우지 않는다. 플랫폼이 보고한 span 수와 일치한다는 사실만으로 D1 전체 비용 증거가 완전하다고 판단하지 않는다.

안전한 HTTP 저장본은 화면 보고서의 모든 숫자·날짜·Ray·캐시 필드를 정규화한 길이·rolling checksum과 대조했다. 이는 전사 확인이며 보안 무결성의 근거는 아니다. Cloudflare 조회는 작은 페이지에서 허용된 숫자·공개 메타데이터만 투영했고 토큰·쿠키·계정·SQL 원문을 저장하지 않았다. live tail의 전달받은 표본은 53건이며 정확한 upstream 손실률은 알 수 없다.

[새 일일 예산](measurements/google-auth-subject-budget-2026-10-07.json)의 가정·계정 범위는 앞선 회차와 같다. 일일 기본 요청 6,220건·읽기 861,060행·쓰기 10,240행, 재시도 2배는 12,440건·읽기 1,722,120행·쓰기 20,480행으로 일일 한도 안이다. 다만 **최대 CPU 11ms 초과·동일 캐시 TTL 갱신 미확인·D1 독립 대조 1건 누락으로 무료 운영 적합성은 미충족**이다. 예산 `overall`은 false이며 대조 CLI는 미완료 보고서를 저장하고 코드 1을 반환했다. CPU 53/53 대조·로컬 검사 성공·예산 계산 성공을 무료 운영 합격과 구분한다. [Workers CPU 한도](https://developers.cloudflare.com/workers/platform/limits/), [D1 Free 가격](https://developers.cloudflare.com/d1/platform/pricing/)

재현 파일은 Git 제외 `.wrangler/remote/google-auth-spa/subject-batch-20261007/`다. 앞 절의 재현 명령에서 디렉터리와 버전을 `7124f722-92e3-45ae-83e8-f2992bf6d6db`로 바꾸며 `--tail-invocations`·`--d1-spans`·`--require-cache-lifecycle`를 모두 적용한다. 예산 입력은 이번 추가 개선 집계이며 과거 측정 파일을 덮어쓰지 않는다.

정리 후 읽기 전용 D1 확인은 가상 회원 400명·지점 4개·활성 관리자 1명·활성 실제 세션 0개·외래 키 오류 0개였다. 로그아웃 이후 401과 별도로 확인했으며 정리 조회를 측정 합계에 포함하지 않았다.

로컬 `npm run check`는 단위 753개·포맷·린트·타입·빌드·격리 Workers/D1 통합 검사를 통과했다. 런타임 변경의 E2E 37개도 통과했다. 그 뒤에는 측정 집계·문서·기능 안내만 추가했고 최종 포맷과 diff를 검토한다. #4는 OPEN, PR #22는 Draft를 유지하며 #5는 착수하지 않는다. 남은 작업은 최초 검증 CPU의 추가 원인 분리, 같은 캐시의 실제 TTL 조건 확보와 누락 없는 독립 D1 대조다.

## 고정 해시 비교 1단계 — 최초 검증 원인 분리

`d293aba`의 합성 workerd 프로파일에서 JWT local cold는 0.101~0.124ms, remote cold(합성 fetch)는 0.174~0.203ms, warm은 0.062~0.070ms의 요청당 non-idle 표본이었다. 전체 최초 로그인은 D1·라우팅·JSON·해싱을 포함한다. 이는 실제 Google 네트워크나 원격 11ms의 원인별 CPU 증거가 아니며 원격 초과를 JWT 하나의 비용으로 확정할 수 없다. 기존 jose 6.2.12는 JWK·CryptoKey를 재사용한다.

로그인 nonce와 CSRF는 이미 SHA-256 hex이므로 형식을 검사한 64바이트를 native timingSafeEqual로 비교한다. 두 해시의 SHA-256 재계산을 없애며 임의 길이 문자열은 기존 equalSecret을 유지한다. native 미지원 환경은 HMAC fallback을 유지하고 native 실패는 우회하지 않는다. 서명·claims·nonce 소모·DB 권한·키 TTL은 유지한다. [Workers native 비교](https://developers.cloudflare.com/workers/runtime-apis/web-crypto/)

새 전체 로그인 프로파일의 3회 중앙값은 최초 11.926ms·반복 신규 5.545ms·교체 5.643ms이며 이전 10.802·6.018·5.543ms와 비교해 최초 개선은 입증되지 않았다. 표본 오차와 unattributed sample을 포함하고 원격 CPU가 아니다. 정확한 중복 연산 제거와 실제 무료 CPU 합격을 구분한다. 이후 실제 Google 원격 재측정과 독립 CPU/D1 대조에서 판정한다.

1단계 원격 개발 배포 `e031c163-a946-404c-b9d5-3e00ac1034c9`에서 첫 실제 Google 로그인은 200·actual initial이었다. live tail CPU 표시값은 14ms로 무료 합격은 입증되지 않았다. 저장 invocation/root 및 전체 D1 대조는 3단계에서 확정한다. 로컬 check(단위 760개·전체 통합)와 E2E 37개는 통과했다. 중복 해싱 제거를 최초 JWT 비용 감소나 초과 해소로 표시하지 않는다.

## 고정 해시 비교 2단계 — 요청 연결 내 공개키 TTL probe

일반 실제 Google 로그인은 여러 캐시로 분산되므로, 공개키 resolver의 수명과 로그인 전체 비용을 분리해 측정한다. `createGoogleSigningKeySet` factory로 인증과 probe가 같은 Google certs URL·TTL 600000ms·cooldown 30000ms·timeout 5000ms를 사용한다. 인증 모듈의 resolver는 기존처럼 module당 한 번 생성한다.

별도 임시 개발 entry `google-key-lifecycle-measurement.ts`는 명시적 development·AUTH_MEASUREMENT_ENABLED·AUTH_ENABLED·PREVIEW_ENABLED 환경에서만 `/api/runtime/public-key-lifecycle` GET을 허용한다. 기존 인증 경로는 그대로 위임한다. 이 경로는 공개 서명 키만 선택하며 사용자 자격 증명·nonce·ID token·D1을 처리하지 않는다. 운영 entry와 일반 SPA에 연결하지 않는다. 실측 후 원래 개발 entry를 재배포해 경로를 제거한다.

한 HTTP stream 안에서 request-local resolver 한 개를 유지하고 최초 reload·warm 선택을 기록한다. 이후 30초 heartbeat는 캐시를 갱신하지 않으며 실제 시간 10분+1초를 지난 후 같은 resolver에 RS256 key 선택을 요청한다. TTL 단축·시계 조작은 원격에서 사용하지 않는다. 단위 테스트의 가짜 시간으로 resolver 1개·fetch 2회와 만료 전후 상태, 개발 환경 제한·fetch 실패의 정보 비노출을 검사한다. 별도 새 Worker 주소의 HTTP1042·브라우저 차단 때문에 해당 Worker는 삭제했고 기존 개발 측정 출처로 실행한다. 이 probe의 대기는 로그인 CPU나 전체 로그인 갱신 증거가 아니다.

[원격 공개키 수명 probe](measurements/google-key-lifecycle-probe-2026-10-07.json)는 같은 캐시 1개에서 초기 fetch·warm·600000ms 시점 만료·630038ms 시점 자동 갱신을 확인했다. 배포 `2d086e17-3c3e-4c6a-a363-5deca36f7fe0`, 동일 root trace 아래 Google fetch는 2개다. 총 요청 CPU는 저장 invocation/root 모두 15ms이며 21회의 heartbeat와 두 fetch를 포함한다. 이를 JWT 한 번의 CPU나 무료 합격으로 사용하지 않는다. 일반 로그인 요청의 실제 expired 관측은 별도 미확인이다. 원격 시계·TTL 조작 없이 초기 fetch만 명시적 reload를 사용하고 갱신은 자동 key 선택이었다.

임시 공개키 Worker를 삭제했고 기존 개발 Worker도 원래 `admin-auth-measurement.ts` entry로 복구했다. 복구 버전은 `3c3c6298-07de-4643-951d-25bff4eec358`이다. 로컬 check 단위765개·전체 통합, E2E37개와 최종 포맷 검사를 통과했다. 인증 factory의 설정·module당 캐시 재사용은 그대로 유지한다.

## 고정 해시 비교 3단계 — 실제 로그인 전체 증거 재대조

[새 실제 로그인 회차](measurements/google-auth-hash-compare-2026-10-07.json)는 배포 `e031c163-a946-404c-b9d5-3e00ac1034c9`의 브라우저 HTTP20건·실제 Google 로그인5회를 포함한다. 저장 invocation·root·live tail CPU 모두20/20이며 각 수치가 일치했다. 독립 D1 span도20/20 대조했고 미배정 span은 없다. HTTP와 독립 합계는 SQL54개·읽기93행·쓰기50행이다. 저장 로그2페이지·span4페이지를 마지막 빈 페이지까지 조회했고 ABR은 모두1이다. HTTP 전사 정규화 길이4343·rolling checksum3343382755를 화면 보고서와 대조했다. checksum은 전사 확인이며 보안 무결성 증거가 아니다.

로그인 CPU는 actual initial14·11·15·9ms, fresh5ms다. 최대15ms·초과3건으로 **무료 CPU 기준은 미충족**이며 최초 개선 효과도 입증되지 않았다. initial4·fresh1·expired0, 로그인 trace5건은 보고된 span 수와 일치했고 Google fetch4건을 확인했다. 공개키 probe에서 같은 resolver의 TTL 갱신을 확인했지만 일반 로그인 객체의 expired 관측은 아직 없으므로 엄격 `--require-cache-lifecycle` 대조 CLI는 보고서를 저장하고 exit1을 반환했다. 검사 옵션을 낮추지 않았다.

브라우저 회차 밖의 연결 확인 health1건(CPU3ms)은 별도 tail 기록으로 보존한다. 그 요청의 HTTP D1 헤더는 수집하지 않았으므로20/20 대조에 포함하지 않는다. 세션 정리는 임시 probe 배포 버전에서 logout204·세션401, 저장 invocation/root CPU4·3ms와 D1 SQL2/1개·읽기2/1행·쓰기1/0행을 별도 확인했다. 서로 다른 버전의 표본을 하나의 일일 예산 입력으로 합치지 않는다. 새 브라우저 회차에는 session/logout 종류가 없어 예산 CLI는 입력 거절(exit1)이며 새 일일 예산은 미계산이다. 이전 일일 가정 예산을 이번 측정의 예산으로 바꾸지 않는다.

이전 누락 `a4661a116c9176b3`은 원래16:39 요청의 정확한 trace ID를 service/version 필터 없이 다시 조회해도 root1개(CPU2ms)만 반환했고 D1 span과 저장 invocation을 복원하지 못했다. 과거 독립 D152/53을 새20/20으로 덮어쓰지 않는다. 신규 회차의 수집 누락 해소와 과거 기록 복구 실패를 구분한다.

정리 확인은 가상 회원400·지점4·활성 관리자1·활성 실제 세션0·외래 키 오류0이다. 임시 공개키 Worker는 삭제했고 원래 개발 entry 복구 후 probe 경로404를 확인했다. 실제 계정·토큰·Cookie·nonce·SQL 원문은 저장하지 않았다. Git 제외 재현 파일은 `.wrangler/remote/google-auth-spa/hash-compare-20261007/`이며 앞 명령의 버전과 입력을 이번 회차로 바꾸고 tail은 `google-measurement-tail-scoped.json`을 사용한다. 전체 tail21건과 회차 밖1건도 따로 보존한다.

복구된 배포 `3c3c6298-07de-4643-951d-25bff4eec358`에서 [별도 전체 흐름12건](measurements/google-auth-hash-complete-2026-10-07.json)을 추가 측정했다. 실제 Google 로그인2회·세션 교체·인증 세션 조회·logout204·이후401을 포함하며 저장 invocation/root/tail CPU12/12와 독립 D112/12가 모두 일치했다. SQL28개·읽기53행·쓰기20행, 미배정 span0개다. initial 로그인10ms·같은 캐시 fresh3ms이며 최대10ms 경계1건으로 엄격한 `<10ms` 기준은 미충족이다. TTL 만료 표본은 없고 `--require-cache-lifecycle` CLI는 exit1을 유지한다. 정규화 길이2332·rolling checksum1345318519를 화면과 확인했다. 로그2페이지·span3페이지를 끝 빈 페이지까지 조회했으며 ABR은1이다.20건 회차와 버전을 섞거나 합계로 제시하지 않는다.

이 별도 전체 흐름의 [일일 가정 예산](measurements/google-auth-hash-budget-2026-10-07.json)은 정상 요청6220·읽기861060행·쓰기10220행이며 2배 재시도12440·읽기1722120·쓰기20440행으로 일일 한도 안이다. 미구현 업무 계획 쓰기10000행/일을 포함한다. 예산 계산 CLI는 exit0이나 최대CPU10ms 경계·실제 로그인 TTL 미확인으로 overall=false다. 앞선 최대15ms·과거 누락은 여전히 보존한다. 예산 계산 성공을 무료 운영 합격으로 바꾸지 않는다.

로컬 최종 check는 단위765개·전체 통합, E2E37개를 통과했다. 이번 결과로 #4를 닫거나 PR을 병합하지 않는다. 남은 완료 조건은 실제 최초 로그인의 CPU 초과·경계 해소와 일반 Google 로그인 객체의 TTL 갱신 실측이다. 과거 플랫폼 기록 누락은 복구되지 않은 상태로 보존한다.

## 활성 계정 경로 1단계 — 중복 상태 SQL 제거

2026-10-07 재개 작업은 JWT의 RS256·claims·nonce·10분 공개키 TTL을 유지한다. 기존 전체 로그인 프로파일에서 최초 비용의 큰 비중이 D1 binding의 `_send`·`toJson`에 있었으며 JWT 자체의 단독 최대11ms로 해석하지 않는다. 활성 계정의 조건부 INSERT가 성공하면 이미 활성 상태를 확인했으므로 별도 상태 SELECT를 없앴다. 신규 발급 batch는 SQL3→2개·교체는4→3개, binding 횟수는 같다. INSERT가 실패한 subject만 같은 primary에서 조회해 미등록과 비활성을 구분하며 기존 세션 폐기는 새 세션 INSERT 성공을 계속 요구한다. 이후 모든 요청의 현재 권한 조회도 유지한다.

[로컬 프로파일](measurements/google-auth-active-status-profile-2026-10-07.json)의 중앙값은 최초12.594ms·반복 신규6.249ms·교체5.801ms다. 원격 CPU나 개선율이 아니며 최초 감소는 이 프로파일로 입증하지 못했다. 조건부 실패 조회의 읽기와 binding 비용 증가는 실패 경로에만 적용된다. 실제 격리 D1에서 미등록·비활성의 발급/기존 세션 보존, 권한 조회 장애와 회전 실패 롤백을 검증했다. 기대 쿼리 수 변경은 정상 경로 SQL1개 제거를 확인한다. [D1 batch 원자성](https://developers.cloudflare.com/d1/worker-api/d1-database/).

개발 배포 `725d0287-bd8d-4f49-aa5b-fc38dbca3f13`의 실제 Google 로그인2회는 initial8ms·같은 캐시 fresh3ms다. HTTP15건 모두 저장 invocation/root/live tail CPU와 독립 D1이 일치했으며 최대8ms로 이번 표본은 `<10ms`다. SQL31개·읽기55행·쓰기23행이다. 저장 로그2페이지·span4페이지의 끝 빈 페이지와 ABR1, 플랫폼 trace count15건을 확인했다. HTTP 전사 길이4920·rolling checksum3185577626이 일치했다. 재현 자료는 Git 제외 `active-status-20261007/`에 보관하며 전체 공개 증거는 3단계에 추가한다. 이전15ms·10ms·11ms 회차를 덮어쓰거나 이 두 로그인만으로 장기 무료 합격을 보장하지 않는다. 실제 expired 표본은 아직 없고 엄격 캐시 대조 CLI는 exit1이다.

이번 변경의 `npm run check` 단위765개·전체 통합과 E2E37개를 통과했다. 다음은 같은 캐시의 실제 만료·갱신과 전체 CPU/D1 재대조다.

## 활성 계정 경로 2단계 — 로그인 모듈 공개키 캐시의 실제 TTL

별도 요청의 읽기 전용 관측 연결을 유지하는 시도는 curl·브라우저 모두 일반 로그인과 다른 캐시 ID에 배정됐다. 이를 같은 캐시 증거로 사용하지 않으며 해당 관측 도구는 최종 코드에 남기지 않는다. 두 진단 배포의 최초 로그인 CPU는 저장 invocation/root/tail에서9ms·7ms로 일치했다. 이 표본은 주회차15건과 다른 배포이며 합산하지 않는다.

임시 개발 wrapper의 공개키 probe가 새 resolver를 만드는 대신 실제 `createGoogleVerifier()` 기본 경로와 동일한 module resolver를 사용하도록 했다. 같은 객체·ID의 재사용은 단위 테스트로 확인하며 서명·claims·nonce·TTL·cooldown을 바꾸지 않는다. probe의 성공한 key 선택만 기존 공개 관측 상태에 반영한다. 운영 entry에는 probe 경로를 추가하지 않았다.

[실제 module 캐시 스트림](measurements/google-login-module-key-ttl-2026-10-07.json)은 같은 ID에서 초기 fetch·warm 재사용·600000ms 만료·630024ms 자동 key 갱신을 확인했다. 원격 시계나 TTL을 조작하지 않았고 초기 fetch만 명시적 reload다. 이후 갱신은 기존 jose resolver의 자동 key 선택이다. 배포는 `8099f7ba-f0fd-4404-9ed2-d929b0d49c64`이다. 저장 조회는 현재 초기 fetch1개만 반환하며 두 번째 fetch·root·invocation CPU의 독립 확인은 아직 미완료다. 없는 CPU를0으로 대체하지 않는다. 이 스트림에는 실제 Google 토큰 검증·D1 로그인은 없으며 일반 Google 로그인 POST의 expired 표본과 구분한다.

원래 개발 entry와 정적 파일 경로로 복구한 버전은 `8d702fe5-86e3-4120-bc15-989266ccee98`이며 probe 경로404를 확인했다. 정리 후 가상 회원400·지점4·활성 관리자1·활성 세션0·FK 오류0이다. 수정본 check 단위766개·전체 통합, E2E37개를 통과했다. 원격 재현 파일은 Git 제외 `shared-ttl-20261007/`에 보존한다.

## 활성 계정 경로 3단계 — 전체 증거와 일일 가정 재대조

[주회차15건의 공개 대조](measurements/google-auth-active-status-2026-10-07.json)는 실제 Google 로그인2회·세션 조회·교체·logout204·이후401을 포함한다. 저장 invocation/root/live tail CPU15/15·독립 연결 D115/15가 모두 일치하며 미배정 D1 span은0개다. 최대8ms·경계0·초과0으로 이번 표본의 CPU 기준은 통과했다. initial8ms·같은 캐시 fresh3ms이며 actual expired는0이다. SQL31개·읽기55행·쓰기23행이다. 로그2페이지·span4페이지의 마지막 빈 페이지, 플랫폼 trace count15건과 ABR1을 확인했다. tail의 잘림·sampling 경고·잘못된 JSON·buffer 누락은 모두0이다. 정규화 HTTP 길이4920·rolling checksum3185577626이 일치하며 보안 무결성 증거로 사용하지 않는다.

[일일 가정 예산](measurements/google-auth-active-status-budget-2026-10-07.json)은 정상 요청6220·읽기861040·쓰기10220행, 2배 재시도12440·읽기1722080·쓰기20440행이다. 관측 CPU와 D1 일일 가정의 계산 overall=true·CLI exit0이다. 그러나 이는 실제 로그인 TTL·계정 전체 사용량·장기 용량·미구현 업무 쓰기·과거 플랫폼 증거 복구까지 통과한 것이 아니다. 정상 업무 쓰기10000행/일은 여전히 계획값이다. 엄격 `--require-cache-lifecycle` CLI는 일반 로그인 expired 표본이 없어 exit1을 유지하며 검증 옵션·기준을 낮추지 않는다.

과거 누락 trace를 원래16:39 구간에서 service/version 필터 없이 다시 조회했다. root CPU2ms1개만 반환했고 독립 D1과 저장 invocation은 복구되지 않았다. 과거52/53은 그대로 보존한다. 새 회차는 수집 누락 없이15/15이나 이를 과거 누락 복구로 표시하지 않는다. 별도 curl/브라우저 관측 시도의 최초 CPU9ms·7ms는 invocation/root/tail에서 일치했으며 주회차와 다른 배포다. 별도 cleanup은 logout204·세션401, CPU4ms·1ms와 연결 D1 SQL2/1·읽기2/1·쓰기1/0을 확인했다. 이들을 주회차의 일일 예산 입력에 합치지 않는다.

무료 CPU의 이번 표본과 새 D1 대조는 통과했으나 #4 전체 운영 완료는 미완료다. 일반 Google 로그인 POST의 실제 TTL 갱신 CPU와 새 module probe의 독립 저장 trace 확인이 남았다. 과거 플랫폼 누락은 복원되지 않은 상태로 보존한다. #4 OPEN·PR #22 Draft·#5 미착수를 유지한다.

최종 로컬 `npm run check`의 단위766개·포맷·린트·AST·타입·빌드·전체 격리 통합과 E2E37개를 통과했다. 문서·JSON의 마지막 포맷 검사와 diff 리뷰도 확인했다. 수정본 GitHub CI는 푸시 후 해당 SHA의 결과로 이슈·PR에서 별도 관리한다.

## 일반 로그인 TTL 갱신 최종 확인 — 2026-10-07

마지막 남은 일반 Google 로그인 POST의 TTL 갱신 CPU와 연결 공개키 기록을 확인했다. 배포 `cc6bbdb9-fb40-468c-bba3-a2dceaf699cb`는 기존 일반 인증 측정 entry를 사용하며 JWT·RS256·claims·nonce·10분 TTL을 바꾸지 않았다. 첫 시도의 1분 안팎 세션 조회에서는 재로그인이 다른 캐시 ID의 initial로 배정돼 TTL 증거로 쓰지 않는다. 해당 진단의 최초8ms·반복2ms·다른 캐시 initial9ms는 별도 회차로 보존한다.

개발 하네스에 최대12분·5초 간격의 일반 세션 조회를 추가했다. 최종 하네스는 로그인 준비 중 자동 조회를 멈추고 로그아웃·401·시간 제한에서 정리한다. 원격 회차에서도 로그인 준비 동안 조회를 수동 중지했다. 공개키 사전 조회·시계 조작·TTL 축소·토큰 재사용은 하지 않았다. 같은 캐시 배정을 추정하지 않고 응답의 공개 캐시 ID와 실제 fetch trace로 확인했다.

[일반 인증 단계15건의 대조](measurements/google-auth-login-ttl-2026-10-07.json)는 기존 세션 확인1건, health/config/challenge9건, 실제 Google 로그인3건, logout204·이후401을 포함한다. 대기용 반복 세션 조회127건은 별도 부록으로 보존하며 이15건에 합산하지 않는다.

| 일반 인증 조건       | CPU | 캐시 상태     | 해당 로그인의 전체 trace         |
| -------------------- | --: | ------------- | -------------------------------- |
| 최초 로그인          | 8ms | initial→fresh | root·D1·Google fetch 총5개       |
| 반복 로그인          | 4ms | fresh→fresh   | root·D1 총4개, Google fetch 없음 |
| 실제 TTL 갱신 로그인 | 3ms | expired→fresh | root·D1·Google fetch 총5개       |

세 요청의 캐시 ID는 `2eec5820-184d-4f6d-a10f-e4f393af6ed6`으로 같고 비동시 key 선택이 성공했다. 최초 완료에서 갱신 요청 시작까지 실제662731ms를 기다렸다. 갱신 trace `31d9fbe865c6f45b1cb1b6b48d0ce505`의 root `2f42301cad96c422`에 Google 공개키 fetch `92c0a6c8f0a7e7b3`이 연결된다. fetch의16ms는 네트워크 span 시간이며 CPU3ms와 구분한다. 세 로그인 모두 저장 invocation·root·live tail CPU가 일치했다.

일반 인증15건은 저장 invocation/root CPU15/15·독립 D115/15, live tail12/15이며 시작 직후 준비3건의 tail은 누락됐다. 없는 tail을 만들어 채우지 않는다. SQL35개·읽기64행·쓰기32행, 최대CPU8ms·10ms 경계0·초과0이다. 전체 trace 수와 부모 연결을 확인한 `--require-cache-lifecycle`·D1 대조 CLI가 exit0으로 통과했다. 이전 module probe의 불완전한 저장 trace는 별도 진단 한계로 보존하며, 이번 일반 로그인 POST의 완전한 갱신 trace로 마지막 완료 조건을 확인했다.

[대기 조회를 포함한 전체142건 부록](measurements/google-auth-login-ttl-supplemental-2026-10-07.json)은 CPU142/142·최대8ms이나 독립 D1은135/142다. 저장 invocation137건·root135건·live tail139건이며 CPU 누락5건은 같은 요청의 live tail에서 확인했다. 독립 D1 누락7건·미배정 D1 span4개는 보존한다. 넓은 조회8페이지·span22페이지의 끝 빈 페이지와 ABR1, 누락 구간14회 및 서비스·버전 필터 없는14회 재조회를 확인했으나 보조 조회의 누락은 복구되지 않았다. 전체 부록 CLI의 exit1을 유지하며 인증15건이나 이전 회차로135/142를 덮어쓰지 않는다. HTTP 전사 길이37143·rolling checksum3918820909는 원문과 일치하며 보안 무결성 증거로 쓰지 않는다.

[최종 일일 가정 예산](measurements/google-auth-login-ttl-budget-2026-10-07.json)은 정상 요청6220·읽기861040·쓰기10240행, 2배 재시도12440·읽기1722080·쓰기20480행이다. nonce 정리로 관측된 challenge 최대 쓰기4행을 반영해 이전 회차보다 계획 쓰기20행/일이 늘었다. 정상·2배 시나리오의 CPU와 D1 일일 가정은 overall=true·CLI exit0이다. 미구현 업무 계획 쓰기10000행/일을 포함하며 계정 전체 소비·장기 용량·운영 업무 저장의 준비를 판정하지 않는다.

과거 D1 누락1건은 복구 불가한 과거 측정 한계로 종료하며 현재 완료 차단 조건에서 제외한다. 기존 주회차15/15의 전체 CPU·D1 대조를 유지하고, 이번 일반 인증15/15 및 동일 캐시 TTL 갱신의 독립 증거로 이번 요청인 일반 로그인 TTL 검증을 완료했다. 보조 대기 조회의 수집 한계는 별도 부록에 남긴다. PR 검토 상태와 병합은 GitHub에서 관리하며 #5는 사용자 재개 요청 전까지 미착수다.

측정 후 logout204·세션401, 가상 회원400·지점4·활성 관리자1·활성 세션0·외래 키 오류0을 확인했다. 원문 자격 증명·계정 식별자·SQL은 공개 보고서에 추가하지 않았다. 일반 SPA 복구 배포 `b71b63fe-a9ea-4ee2-826f-9dace1b2dd7d`에서 임시 하네스가 제거됐고 해당 URL은 SPA의 페이지 없음 화면을 표시했다. 최종 로컬 `npm run check`는 단위767개·포맷·린트·AST·타입·빌드·전체 격리 통합, E2E37개를 통과했다. 수정 SHA의 GitHub CI는 푸시 뒤 이슈·PR에 별도 기록한다.
