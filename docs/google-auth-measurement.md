# 실제 Google 로그인 원격 실측

이 문서의 날짜별 수치·측정 당시 제한은 이전 회차 기록이다. 최신 CPU·캐시·로그 전체 대조와 남은 조건은 [Google 인증 CPU 개선·재측정](google-auth-cpu-improvement.md)을 따른다.

## 일반 로그인에서 같은 캐시 TTL 재현

명시적으로 생성하는 개발 하네스의 `TTL 대기 조회 시작`은 로그인된 세션을 최대12분 동안5초마다 조회한다. 일반 `/api/admin/me` 요청만 사용하고 Google 공개키 사전 조회·TTL 변경·시계 조작은 하지 않는다. 로그인 준비 중에는 자동 조회를 멈추며 로그아웃·401·시간 제한에서 타이머를 정리한다. 짧은 간격의 조회도 Cloudflare의 같은 isolate 배정을 보장하지 않으므로 실제 캐시 ID로 판정한다.

최초·반복 로그인에서 같은 캐시 ID와 initial·fresh를 확인한 뒤 실제10분 이상 기다린다. 새 로그인 준비로 유효한 nonce와 새 Google 토큰을 받고 일반 로그인 POST의 expired→fresh와 해당 요청에 연결된 공개키 fetch span·CPU·D1을 대조한다. 캐시 ID가 바뀐 initial 요청은 TTL 갱신 증거로 쓰지 않는다.

화면 보고서는 고정 경로·시각·공개 캐시 상태·숫자 계측값만 투영한다. 계정 ID·이메일·Google 토큰·nonce·쿠키·CSRF는 포함하지 않는다. 조회를 중지한 뒤 로그아웃204·세션401도 같은 보고서에 기록하고, 전사본의 검증값을 비교해 Git 제외 측정 디렉터리에 보관한다. 새 일반 로그인 TTL 회차의 결과와 이전 제한은 [CPU 개선·전체 대조](google-auth-cpu-improvement.md)에서 구분한다.

## 판정 — 2026-10-06

실제 Google 로그인·재인증·세션 교체·로그아웃과 원격 지점 권한 변경·해제의 기능 검증을 완료했다. **현재 인증 경로는 Workers Free의 요청당 CPU 10ms 기준을 충족했다고 판정하지 않는다.** 실제 공개키 조회를 포함한 로그인에서 CPU 16ms가 관측됐다. 일일 요청·D1 예산의 여유와 요청당 CPU 기준은 별개의 조건이다.

이슈 [#4](https://github.com/ninezero90hy/bjj-member-manager/issues/4)와 [PR #22](https://github.com/ninezero90hy/bjj-member-manager/pull/22)는 인증 CPU 개선·재측정과 전체 증거 대조를 완료하기 전까지 열어 둔다. 코드 구현과 측정 실행을 마쳤다는 사실을 무료 운영 준비 완료로 표시하지 않는다.

## 환경과 표본

- 동일 출처 SPA·API: `bjj-member-manager-development-google-auth` 개발 Worker.
- 배포 버전: `333b13d6-0e27-4ded-9e10-8f3b1fb84f5f`. 구현 기반 `b436754`.
- 별도 원격 D1의 4개 지점·지점당 100명 가상 회원, 승인된 실제 총관리자 1명.
- UTC 2026-10-05 16:05:55.267~16:11:42.129, 한국 시간 2026-10-06 01:05:55~01:11:42.
- 새 challenge·nonce로 Google 로그인 10회. 첫 로그인 1회와 기존 쿠키를 유지한 재인증 9회가 모두 200.
- 관련 HTTP 53건의 D1 헤더를 수집했다. 승인 대기·계정 승인과 회원·결제·출석 업무 쓰기는 이번 성능 표본에 포함하지 않는다.

일반 Vite 빌드 후 명시적으로 생성한 개발 검증 페이지에서 공식 GIS와 기존 인증 API를 사용했다. 토큰 재사용·합성 JWT·Google 서명 검증 우회 없이 브라우저의 HttpOnly 쿠키를 유지했다. 기능 검증 HTTP 24건·실제 Google 기능 확인 HTTP 11건·기존 가상 세션 측정 48건과 별도 회차다. [기능 검증](admin-access-validation.md), [배포 절차](google-auth-remote-development.md)

## 관측 결과

[개인정보 없는 집계](measurements/google-auth-2026-10-06.json)는 전체 HTTP·D1 비용과 확보한 CPU 표본을 구분한다. 아래 CPU 중앙값·최대값은 확인된 표본만 사용하며, 미확인 요청의 비용을 추정하지 않는다.

| 경로               | HTTP | CPU 확인 | CPU 중앙값 / 최대 | SQL 문장 합계 | 읽기 행 합계 | 쓰기 행 합계 |
| ------------------ | ---: | -------: | ----------------: | ------------: | -----------: | -----------: |
| 환경 확인          |   10 |       10 |           1 / 2ms |            10 |           10 |            0 |
| 공개 로그인 설정   |   10 |       10 |           1 / 2ms |            10 |           10 |            0 |
| challenge 발급     |   10 |       10 |           3 / 7ms |            30 |           21 |           32 |
| 실제 Google 로그인 |   10 |        9 |          7 / 16ms |            59 |          148 |           69 |
| 세션 조회          |   12 |       11 |           3 / 7ms |            22 |           72 |            0 |
| 로그아웃           |    1 |        1 |           2 / 2ms |             2 |            2 |            1 |
| 합계               |   53 |       51 |                 — |           133 |          263 |          102 |

10회 로그인이 모두 성공했으며 세션 조회에는 로그인 전·로그아웃 후의 401 두 건을 포함한다. 성공 로그인 한 번의 D1 비용은 첫 요청 SQL 5개·읽기 13행·쓰기 6행, 기존 세션을 교체하는 요청 SQL 6개·읽기 15행·쓰기 7행이었다. challenge 정리와 세션 폐기의 삭제 행도 D1 쓰기에 포함한다. 전체 CPU에서 10ms 표시 2건, 16ms 표시 2건이 확인됐다. 10ms 경계값도 이번 검증의 여유 기준인 **10ms 미만**으로 판정하지 않는다.

| 실제 공개키 fetch 증거 | 로그인 수 | 확인된 CPU          | 판정 범위                                       |
| ---------------------- | --------: | ------------------- | ----------------------------------------------- |
| 포함                   |         4 | 16·10·10·16ms       | 첫 로그인 16ms와 반복 로그인 16ms에서 초과 확인 |
| 전체 trace에서 없음    |         3 | 6·4·7ms             | 해당 요청에서 외부 공개키 fetch가 없었음        |
| 불완전                 |         3 | 5·7ms 및 미확인 1건 | 공개키 조회 유무를 확정하지 않음                |

공개키 조회가 포함된 요청과 초과가 함께 관측됐다는 근거다. 네트워크 대기 시간을 CPU로 계산하거나 공개키 조회만을 유일한 CPU 원인으로 확정하지 않는다.

## CPU 증거와 누락

HTTP 53건 중 invocation CPU 51건을 CF-Ray·메서드·경로·상태·배포 버전으로 대조했고, 동일 요청 root span 51건의 CPU도 일치했다. 나머지 로그인 1건·세션 조회 1건은 CPU 미확인이다. 페이지당 8건으로 끝의 빈 페이지까지 수집했고, 한 번에 조회한 결과와 전체 서비스·넓고 좁은 시간 범위의 별도 Ray 검색에서도 두 CPU 기록을 복원하지 못했다. 누락 원인을 샘플링·지연으로 확정하지 않는다.

미확인 CPU는 0으로 바꾸거나 통과 표본에서 조용히 제외하지 않는다. 전체 HTTP·D1 합계는 53건, CPU 통계는 확인된 51건임을 집계 파일에 표시한다. 자식 D1 span의 SQL 시간이나 HTTP 왕복 시간으로 요청 전체 CPU를 대신하지 않는다. 이전 가상 조회 회차의 미확인 기록과 다른 회차다.

성공한 로그인은 가상 보호 SELECT·challenge 소비·승인 계정 조회·세션 발급 batch·현재 세션 조회의 D1 호출 5개를 거친다. SQL 문장은 첫 로그인 5개, 교체 로그인 6개다. trace의 D1 batch는 호출 한 건이 여러 SQL을 포함하므로 wrapper와 SQL을 중복 합산하지 않는다. 전체 trace의 끝 빈 페이지·API span 개수·부모 연결을 확인하고 D1 trace의 SQL/읽기/쓰기 합계를 HTTP 헤더와도 비교했다. D1 호출 일부가 없는 trace 2건과 root가 없는 로그인 1건은 공개키 조회 여부를 확정하지 않는다.

`cold`·`warm`은 브라우저에서 선택한 요청 구분이다. 반복 요청에도 다른 isolate의 키 조회가 포함될 수 있으므로 요청 순서로 캐시 상태를 단정하지 않는다. Google 키 URL의 fetch child span이 있는 요청과, D1까지 대조한 전체 trace에 해당 fetch가 없는 요청을 구분한다. isolate 시작이나 10분 TTL 만료 후 갱신 자체를 검증한 결과는 아니다. [공식 span 속성](https://developers.cloudflare.com/workers/observability/traces/spans-and-attributes/)

## 무료 한도와 후속 작업

현재 공식 Free 한도는 Workers 100,000요청/일·HTTP CPU 10ms/요청, D1 읽기 5,000,000행/일·쓰기 100,000행/일·계정 저장 5GB다. 일일 한도는 UTC 00시, 한국 시간 09시에 갱신된다. 드물게 CPU 기준을 넘은 요청도 isolate의 일시적 여유로 성공할 수 있으므로 HTTP 200만으로 CPU 충족을 판단하지 않는다. [Workers 한도](https://developers.cloudflare.com/workers/platform/limits/), [Workers 요금](https://developers.cloudflare.com/workers/platform/pricing/), [D1 요금](https://developers.cloudflare.com/d1/platform/pricing/)

[재현 가능한 일일 예산](measurements/google-auth-free-budget-2026-10-06.json)은 기존 가상 조회 5,100요청·읽기 845,800행에 실제 인증의 경로별 관측 최대 비용을 추가한다. 하루 로그인 흐름 20회(health·config·challenge·google·me·logout 각각 1회), 추가 세션 조회 1,000회를 가정한다. 기존 관리자 조회 1,100회에는 세션 확인의 최대 읽기 7행을 추가하되 새 HTTP 요청으로 세지 않는다. 가상 표식 보호 SELECT도 비용에서 빼지 않는다.

| 일일 가정          |    Workers 요청 |           D1 읽기 행 |      D1 쓰기 행 |
| ------------------ | --------------: | -------------------: | --------------: |
| 기본               |   6,220 (6.22%) |   861,080 (17.2216%) | 10,240 (10.24%) |
| 전체 호출·쓰기 2배 | 12,440 (12.44%) | 1,722,160 (34.4432%) | 20,480 (20.48%) |

쓰기의 기본값은 **미구현 업무 저장의 계획 예산 10,000행**과 관측 인증 비용을 적용한 240행이다. 실제 업무 저장을 10,000행으로 측정한 결과가 아니다. 2배 가정은 계획 쓰기에도 적용했으며 멱등성·실제 재시도 비용을 검증한 것으로 해석하지 않는다. 다른 앱·관리 쿼리·배포 확인·일회성 준비 비용과 장기 자료 증가는 포함하지 않았다. 따라서 일일 가정은 한도 이내이지만, CPU 초과·부분 대조 때문에 종합 판정은 `overall: false`, 운영 준비도는 `readyForProduction: false`다.

다음 작업은 공개키 조회가 포함된 로그인 CPU의 원인 확인·개선과 동일한 실제 Google 흐름의 재측정이다. CPU 누락·불완전 trace를 함께 다시 수집한다. 유료 플랜으로 변경하거나 인증 검증을 줄여서 기준을 충족시키지 않는다. 실제 회원 업무 쓰기·기기 인증·계정 전체 사용량·장기 이력 증가·정리 작업 비용은 별도 후속 검증이다.

원문 보고서는 Git 제외 `.wrangler/remote/google-auth-spa/`에 보관한다. 추적 집계에는 개인정보·Google 토큰·nonce·쿠키·CSRF 원문·SQL·IP·회원 응답을 기록하지 않는다. 측정 후 실제 로그인 세션을 모두 폐기하고 활성 실제 총관리자 1명·가상 회원 400명·외래 키 위반 0건을 확인했다.

## 재현과 검증

기존 CPU 대조기를 재사용하는 `scripts/remote/google-auth-evidence.ts`가 외부 입력을 검증한다. strict 함수는 CPU 누락을 거절한다. 시도 보고서 함수는 전체 HTTP·D1과 확인된 CPU를 구분해 보존하고, 아래 CLI는 CPU·로그인 trace가 불완전하면 보고서를 저장한 뒤 종료 코드 1을 반환한다. 미완료 회차의 종료 코드 1을 검사 통과로 바꾸지 않는다.

```sh
npm run report:google-auth:remote -- \
  .wrangler/remote/google-auth-spa/google-measurement-http.json \
  .wrangler/remote/google-auth-spa/google-measurement-invocations.json \
  .wrangler/remote/google-auth-spa/google-measurement-roots.json \
  .wrangler/remote/google-auth-spa/google-measurement-traces.json \
  333b13d6-0e27-4ded-9e10-8f3b1fb84f5f \
  .wrangler/remote/google-auth-spa/google-attempt-recomputed.json
npm run budget:google-auth:free
```

원문이 있는 로컬 환경에서만 첫 명령을 실행할 수 있다. 추적 집계의 측정일·시간·가상 환경·수집 및 종료 상태는 실제 실행 기록으로 별도 보강한 메타데이터다. 예산 명령은 추적 집계와 기존 조회 예산만으로 재현된다. 토큰·본문·개인정보는 오류 메시지에도 출력하지 않는다. 부분 CPU·불완전 trace·버전·중복·부모 연결·D1 예산과 실패 종료 코드는 단위 테스트로 확인한다.

이번 변경의 `npm run check`는 포맷·린트·AST 스타일·타입·단위 테스트 708개·빌드·실제 로컬 Workers/D1 통합을 통과했다. `npm run test:e2e`도 37개를 통과했다. 독립 리뷰에서 원문 메타데이터의 재집계와 추적 측정 JSON·예산 재계산·문서 표가 일치함을 확인했다. 이 코드 검사 통과는 원격 CPU 초과와 부분 대조 판정을 바꾸지 않는다.
