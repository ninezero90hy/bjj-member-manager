# Cloudflare Workers·D1 운영 구조와 전환 명세

## 결정과 현재 상태

운영 API는 **Cloudflare Workers Free**, 영구 데이터 원본은 **Cloudflare D1 Free**로 확정한다. Vite + React + TypeScript SPA와 React Router를 유지한다. 월 서비스 비용 0원과 직접 운영하는 상시 서버가 없는 구성을 목표로 한다.

**현재 회원 화면은 로컬 D1의 가상 자료를 Workers API로 조회한다.** Vite의 Cloudflare 플러그인이 실제 workerd와 개발·테스트 DB를 연결한다. 회원·개월 상품·현재 이용기간·구매/결제/휴회/환불/기간 변경 이력과 키오스크의 최소 응답을 읽는다. Google 관리자 로그인·세션·계정 관리를 구현했으며 조회 API의 지점 권한까지 연결했다. 회원 기본 정보의 인증 등록·감사·멱등 저장 API를 추가했으며 서버 검색·상태 필터를 구현했고 인증된 목록·등록·직접 상세 화면을 연결했다. 인증된 보존 이력 조회도 연결했다. 회원 수정·탈퇴와 상품 관리, 달력 개월 계산·회원권 구매/연장·수기 결제·직접 기간 조정·보상 연장·환불 기록과 이용 중지·휴회 등록/취소/조기 복귀를 구현했다. 기기 등록·인증·지점 확인·해제와 등록 기기의 후보 조회·선택을 구현했다. 인증된 관리자 기간별 출석·이름/현재 만료 조건의 서버 회원 목록과 ID별 집계/같은 기간 상세·회원 상세의 전체 출석·변경 감사·시각 정정과 서버 수동 출석 API는 [관리자 출석 안내](admin-attendance.md)를 따른다. 등록 기기 출석 저장·동일 키 재확인은 [출석 안내](kiosk-attendance.md)를 따른다. 업무 규칙은 [요구사항](requirements.md), 저장 구조와 가상 자료 준비는 [D1 개발 안내](database-development.md)를 따른다.

기존 원격 가상 조회 Worker는 health와 가상 회원·상품·키오스크·이력 조회 API를 제공한다. 사용자 승인 뒤 업무 테이블이 빈 별도 개발 D1을 내보내고 4지점·각 100명·총 400명의 가상 자료를 일회 수동 적용했다. 이 조회 Worker에는 화면 assets가 없으며 로컬 화면과 15명 fixture·개발 DB는 유지한다. 별도 인증 개발 Worker와 신규 D1에는 SPA·API를 같은 HTTPS 출처로 배포하고 같은 규모의 가상 자료를 준비했다. 환경별 실행·검증 기록은 [Workers 개발 안내](workers-development.md), [원격 가상 조회 검증](remote-validation.md), [원격 인증 개발 안내](google-auth-remote-development.md)로 구분한다. 작업 순서와 진행 상태는 [로드맵 #1](https://github.com/ninezero90hy/bjj-member-manager/issues/1)과 연결된 이슈·PR에서 관리한다. 개발 환경의 기능 검증과 운영 인증·업무 저장·실제 출석·무료 운영 검증은 구분한다.

GitHub는 소스·SQL 마이그레이션·가상 fixture·이슈를 관리한다. 업무 원본은 D1이며 브라우저 변경 큐와 정기 파일 동기화를 사용하지 않는다. 아래 그림과 저장 성공·인증·업무 쓰기 계약은 후속 운영 구현의 기준이다.

```mermaid
flowchart LR
    A[관리자 PC·휴대폰] --> C[Vite React SPA]
    B[별도 키오스크 태블릿] --> C
    C --> D[같은 출처의 Workers API]
    D --> E[Google·관리자·기기 권한 검증]
    D --> F[D1 영구 데이터]
    D --> G[한국 날짜·회원권·출석 규칙]
```

## 금액 제거 — #74

[금액 제거 안내](money-removal.md)의 후속 사용자 정정을 적용한다. 개월권 선택·구매/연장·결제 수단·메모·결제 기록과 이력은 유지한다. 신규 `0010_remove_financial_records.sql`은 상품·구매·결제·환불 금액 네 열과 snapshot/감사의 구조화 금액을 삭제한다. `payments` 표와 연결·메모·처리자/시각·감사 paymentId는 보존한다. 구 `price`/`amount` 요청은 인증·CSRF·지점 검사 후 `422 REQUEST_CONTRACT_CHANGED`로 거절하고 원래 멱등 키·해시·결과는 유지한다. 기존 미확정 건은 기존 버전에서 먼저 확인해야 하며 422를 과거 저장 실패의 증거로 사용하지 않는다. 원격 전환·이전 백업/Time Travel 정화와 배포는 로컬 구현 완료와 구분한다.

## 운영 데이터 저장·조회·성공 기준 — 후속 계약

- D1은 회원·상품·단일 이용기간·구매·결제·환불·휴회·기간 변경·출석·감사 기록과 관리자·기기·세션·멱등 결과의 원본이다. 브라우저 상태와 Workers 메모리는 영구 저장을 대신하지 않는다.
- 첫 운영 DB는 하나로 두고 업무 데이터에 지점 ID를 넣는다. 개발·테스트·운영 DB를 분리하고 환경별 binding을 명시한다. 회원은 고유 ID로 식별하고 전화번호·뒤 4자리 중복을 허용한다.
- Workers가 현재 활성 관리자·허용 지점 또는 등록 기기·연결 지점을 검증한 뒤 D1을 읽고 쓴다. 브라우저에 DB 접근 자격 증명과 Cloudflare 배포 토큰을 전달하지 않는다.
- 업무에 필요한 모든 기록을 원자적으로 확정한 뒤 성공 응답을 반환한다. 등록·연장의 이용기간·구매·결제·변경 이력·감사·멱등 결과, 출석·감사·멱등 결과가 일부만 저장되지 않도록 한다.
- 성공 응답 후 관리자 화면은 반환된 확정 값으로 갱신한다. 해당 지점 태블릿의 다음 회원 조회·출석 판정은 D1 최신 상태를 사용한다. 기기 간 로컬 저장소 공유와 야간 배치는 필요하지 않다.
- 첫 버전은 D1 primary에서 최신 상태를 조회한다. 현재 가상 회원 조회는 기본 binding을 사용하고, 인증 저장소는 매 요청 Sessions API의 `withSession('first-primary')`로 첫 SQL을 primary에서 읽고 이후 SQL의 순차 일관성을 유지한다. 이 옵션이 세션의 모든 쿼리를 primary에 고정하는 것은 아니다. 읽기 복제본이나 브라우저의 오래된 bookmark는 사용하지 않는다. 향후 복제본을 도입하면 권한·회원권·출석 판정의 최신 읽기 계약을 다시 검증한다. [D1 읽기 일관성](https://developers.cloudflare.com/d1/best-practices/read-replication/)
- 업무 응답은 `Cache-Control: no-store`로 제공한다. 이미 열린 키오스크 결과에 자동 푸시하거나 상시 폴링하는 기능은 첫 버전에서 제외한다. 저장 완료 이후 시작된 다음 조회의 최신성을 기준으로 한다.
- 브라우저에는 화면 입력과 허용된 최소 응답을 유지한다. 전체 운영 회원 데이터를 정적 번들·localStorage·서비스 워커 캐시에 저장하지 않는다. 오프라인 쓰기 큐는 첫 버전에서 제외한다.
- D1 오류·무료 한도·통신 실패 시 저장 여부를 확인하기 전 완료로 표시하지 않는다. 불명확한 쓰기 결과는 같은 멱등 키로 재조회·재시도하며 검증을 우회하거나 샘플 데이터로 대체하지 않는다.
- 관리자 저장에서 서버가 충돌을 반환하면 응답 코드와 최신 자료를 대조한다. 다른 저장으로 대상 버전이 바뀌었으면 확인 팝업을 띄우고 재조회 전 저장을 막는다. 팝업을 닫으면 양식으로 돌아가며 저장 요청은 자동으로 다시 보내지 않는다. 최신 내용을 읽지 못하면 실패 안내를 표시하고 조회를 다시 시도할 수 있게 한다. 업무 제한, 같은 저장 키로 다른 입력을 보낸 요청, 권한 재확인과 결과 미확정은 기존 처리 경로를 따른다. 관리자 승인 불가 응답은 만료와 다른 화면의 승인을 구분할 수 없어 기존 목록 재조회 안내를 표시한다. [#219](https://github.com/ninezero90hy/bjj-member-manager/issues/219)

## 계층과 지점 경계

| 계층                | 책임                                                                                          |
| ------------------- | --------------------------------------------------------------------------------------------- |
| React 화면·훅       | 입력, 조회 상태, 지점 전환, 확정 응답 반영, 키오스크 초기화                                   |
| 브라우저 repository | API 요청·응답 검증, 오류 변환, 요청 취소                                                      |
| Workers API·서비스  | Google·세션·기기·지점 권한, 입력 검증, 업무 명령과 조회                                       |
| 순수 도메인         | 한국 날짜·기간 상태·날짜 연산·휴회 신청·출석용 회원권 판정과 연장안, 달력 개월 계산·구매 계획 |
| D1 repository·SQL   | 영구 저장, 지점 조건, 유일·참조 제약, 버전·멱등·원자성                                        |

`src/config/branches.ts`의 안정적인 ID·영문 slug와 `/admin/:branchSlug`, `/kiosk/:branchSlug`를 유지한다. 지점 메타데이터는 D1 `dojos`에 등록하고 앱 설정과 ID·slug를 일치시킨다. 지점 추가 시 앱 설정·D1 등록·재빌드를 수행한다. 로컬 가상 seed의 예시 지점을 바꾸는 경우에는 fixture를 별도로 검토한다. URL·화면 필터는 운영 접근 권한을 대신하지 않는다.

관리자 API는 `:dojoId`를 현재 관리자의 허용 지점과 비교한다. 키오스크 API는 기기 자격 증명에서 지점을 얻고 화면 URL 지점과 일치해야 한다. 본문에 임의의 기기·지점을 넣어 권한을 늘리지 못한다. 모든 관련 회원·상품·이용기간·구매·결제·환불·휴회·기간 변경·출석·감사 기록은 같은 지점 범위를 검사한다.

## SPA 조회·전환 개선 — #67 작업 기준

[실행 순서](https://github.com/ninezero90hy/bjj-member-manager/issues/67#issuecomment-6185680342)는 공통 로딩 → Data Router 기반 → 회원 → 대시보드·출석·설정·계정 → 화면 비교 → 최종 검증이다. Vite SPA와 기존 브라우저 서비스를 유지하며 SSR·서버 endpoint·업무 API·DB 변경은 포함하지 않는다. 초기 조회를 loader로 옮기는 영역은 기존 effect를 함께 제거하고 확정 저장 뒤 재조회까지 연결한다.

기준 코드는 main `2217da2ff72abb0c9f896a4e8a3244bda334702b`다. 기존 `/login`, `/admin`, `/admin/accounts`, `/admin/:branchSlug`와 하위 회원 목록·상세/출석/설정/개발 화면, `/kiosk`·`/kiosk/:branchSlug`, 미등록 경로를 보존한다. 인증 확정 대기·권한 변경·지점 전환 중 이전 개인정보 차단이 핵심 위험이며, 매끄러운 전환을 위해 저장 미확정·오류·권한 경계를 숨기지 않는다. 설정의 상품·기기 병렬 조회와 업무 쓰기의 동일 입력·멱등 키·수동 재확인은 유지한다.

비교는 같은 합성 인증/API·한국 날짜·응답 게이트와 PC 1280×900, 모바일 390×844, 태블릿 viewport 820×1180에서 수행한다. 기준 화면은 메뉴 이동 중 표/통계가 사라지고 세션 재확인 중 전체 관리자 화면을 숨긴다. 메뉴 이동은 새 document를 요청하지 않는다. 이는 로컬 화면 관찰이며 실제 기기·Google·D1 저장·원격 성능 증거가 아니다. 변경 영역의 사용자 흐름과 권한/취소/실패를 먼저 확인하고, 공통 라우터 교체와 최종 상태에서 전체 check·E2E를 수행한다. 구현·검증 상태와 전후 이미지는 이슈에서 관리한다.

## 브라우저 공통 로딩 표시

`createBrowserRouter`·`RouterProvider`의 Data Mode로 기존 URL을 연결한다. 라우터는 React 렌더 밖에서 한 번 생성한다. 인증 controller의 단일 메모리 snapshot을 Provider와 loader가 공유하며, 관리자 loader는 초기 인증 확정을 기다린다. 재확인·로그아웃을 시작하면 scope epoch와 취소 신호를 교체하고 개인정보를 즉시 숨긴다. 브라우저에 알려진 만료 시각은 네트워크 재확인 없이 현재 세션과 조회 범위를 폐기한다. 같은 계정·권한 버전으로 확인돼도 이전 loaderData는 새 epoch 재검증 뒤에만 표시한다. 지점 이동 대기에는 이전 지점 본문을 제거한다. 예기치 않은 자식 화면 오류는 관리자 메뉴를 유지하는 경계에서 처리한다. [Data Mode 라우트](https://reactrouter.com/start/data/routing)

명시적 로그아웃은 로컬 보호 범위를 즉시 폐기하고 로그인 화면으로 전환한다. 서버 쿠키 폐기 확인 전에는 비민감 표식과 쿠키 변경 회차를 탭 간에 공유하고 Web Locks로 새 세션 발급과 폐기 요청의 순서를 정한다. 승인된 회차가 달라졌거나 네트워크 결과가 불명확하면 이전 CSRF의 전송·재시도와 새 자격 제출을 차단한다. 화면의 시간 초과는 진행 중 요청이나 잠금의 완료를 뜻하지 않는다. CSRF 값은 폐기를 시작한 탭의 메모리에만 보관하며, 안전한 재시도 문맥을 잃으면 보호 진입을 제한한다.

탭 복귀만으로 네트워크 확인을 시작하지 않는다. 보호 페이지 이동의 공통 loader 확인이 끝날 때까지 비민감 일반 메뉴를 남기고 공통 지점 화면의 제목과 업무 영역에 고정 장식 자리표시를 표시한다. 보호 loader는 같은 이동의 임시 확인 결과를 공유하고 라우터가 해당 이동을 확정할 때만 세션 epoch를 게시한다. 라우터 화면이 승인된 epoch를 아직 반영하지 않은 동안 현재 세션이 허용한 지점의 공통 프레임을 유지하고 보호 본문과 컨트롤을 가린다. 취소된 이동의 임시 확인과 이전 범위의 응답은 표시하지 않는다. 독립 fetcher는 현재 이동의 커밋이나 취소를 기다린 뒤 자신의 범위를 다시 판단한다.

라우터 화면 경계에 `PageLoadingBar`를 배치하여 로그인·관리자·키오스크의 일반 조회·재조회·저장 중에 상단 로딩바를 표시한다. `requestApi`는 `requestActivity`에 진행 상태만 등록하며 URL·회원 정보·자격 증명은 저장하지 않는다. React의 `useSyncExternalStore`로 이 상태를 구독하며 보호 이동의 인증 확인만 진행 중일 때는 표시하지 않는다.

응답 본문을 읽을 때까지 요청을 진행 중으로 취급하며, 180ms 이상 이어질 때만 막대를 표시한다. 이 지연은 시각적 표시에만 적용하고 요청 시작·취소·15초 응답 제한·저장 잠금을 늦추지 않는다. 설정의 상품·기기 병렬 조회를 포함해 실제 시작한 요청이 모두 끝나면 최소 표시 시간을 기다리지 않고 즉시 제거하며, 대기 중 완료·취소·화면 해제에는 표시 타이머도 정리한다. 실패·취소·응답 제한 시간 초과도 정리하고 기존 페이지의 오류·저장 확인 안내를 따른다. 진행률은 추정하지 않으며 동작 감소 설정에서는 막대를 정지해 표시한다. 요청 시점·재시도·권한 차단과 확정 응답을 반영하는 기존 흐름은 유지한다.

공통 조회 경계는 현재 인증과 명시한 지점·총관리자 범위를 확인하고 `request.signal`·인증 scope 신호를 서비스까지 전달한다. 지점 조회는 배정 지점이 필요하며 총관리자 조회는 역할을 명시 검사하고 지점 ID를 만들지 않는다. 오래된 응답을 폐기하며 현재 보호 요청의 확인된 세션 401은 재확인 없이 세션을 닫고 로그인으로 이동한다. 403과 권한 버전 충돌은 현재 보호 범위를 닫고 권한 오류를 표시한다. 업무 충돌과 통신 오류는 구분한다. API의 서버 권한·멱등·저장 계약은 변경하지 않는다.

도장 현황도 같은 조회 경계의 browser loader로 서버 집계를 준비한다. 만료 목록 전체와 집계가 일치하는 응답만 표시한다. 기존 URL의 유효한 `page`는 검증 후 무시하며 새 요청에는 보내지 않는다. 조회 실패에는 집계나 빈 결과를 표시하지 않으며 한국 날짜·만료 포함 경계와 기존 상세/연장 경로는 서버 응답 계약을 유지한다.

출석의 첫 회원 목록 조회는 loader에서 준비하며 초기 오류도 한 번의 조회 결과로 소비해 자동 재시도하지 않는다. 이후 명시 조회와 선택 회원 상세는 같은 SPA 라우트의 loader를 독립 fetcher로 호출한다. 이름·날짜·만료 포함 초안과 적용 조건은 구분하며 프리셋 재조회는 서버 한국 날짜, 선택 상세는 마지막 성공의 확정 기간을 따른다. fetcher의 과거 data는 현재 요청·인증 epoch와 일치할 때만 사용하고 새 조회·화면 해제에는 이전 요청을 취소한다. 출석 회원 API가 등록 회원 0회와 탈퇴 보존 기록을 포함한 조건별 목록·ID별 횟수·선택 회원의 현재 만료 제외 여부를 같은 D1 batch에서 확정한다. 브라우저에서 별도 명단이나 요약을 연결하지 않는다. 선택 상세의 같은 기간 전체 출석에서 월 횟수·달력 날짜를 계산하고 월 전환에는 요청하지 않는다. 상세와 목록의 횟수 또는 기준일이 다르면 같은 확정 기간·이름·만료 조건으로 목록을 재조회한다. 세부 API 계약은 [관리자 출석 안내](admin-attendance.md)를 따른다.

설정은 상품·기기의 독립 완료를 보존하기 위해 인증·지점 확인 후 프레임을 열고 두 목록의 fetcher를 병렬 실행한다. 한 목록이 먼저 완료되면 사용할 수 있으며 공통 막대는 마지막 진행 요청까지 유지한다. 탭과 편집기는 그대로 유지하고 확정 저장은 해당 전체 목록만 다시 읽는다. 조회 실패는 해당 목록을 명시적으로 다시 조회할 수 있다. 다른 탭의 초안은 초기화하지 않으며 연결 코드 원문은 전달 완료 전까지 유지한다. 조회 실패는 기존 안내로 표시하고 미확정 저장의 입력·키·잠금은 조회 성공과 구분한다.

관리자 계정 목록은 총관리자 범위의 loader로 준비하며 배정 지점이 없어도 조회할 수 있다. 관리자와 만료되지 않은 승인 대기 신청을 각각 전체 조회하며 유효한 기존 page URL은 검증 후 전체 목록을 연다. 선택한 신청·계정의 승인과 권한 변경은 공통 모달에서 처리하며 미확정 쓰기는 명시적으로 목록을 재조회하기 전 반복하지 않는다. 자기 계정의 저장 결과가 미확정이면 보호 목록과 지점 이동을 숨기고 사용자가 확인한 뒤 세션을 재검증한다. 승인·권한 변경 확정 후 전체 목록을 재검증한다. 재조회 중에는 이전 권한을 다시 변경하지 못하게 잠그며 실패하면 저장 안내를 유지하면서 이전 목록을 숨기고 목록만 다시 조회한다. 자기 권한 변경은 기존 세션 재확인으로 목록을 즉시 제거한다. 이 브라우저 역할 검사는 서버 권한 검사를 대신하지 않는다.

## 인증 회원 등록 구현 — 이슈 #5

인증 회원 목록·프로필은 브라우저 loader가 기존 `memberManagement` 서비스를 호출해 준비한다. 옮긴 초기 effect는 제거했다. 첫 진입은 인증 확정 뒤 허용 지점의 프레임·중립 자리표시를 열어 지점 변경과 조회 취소를 허용한다. 같은 지점 메뉴 이동은 기존 URL·일반 메뉴를 유지하고 제목과 업무 본문을 고정 장식 자리표시로 교체한 뒤 결과와 함께 전환한다. 목록 검색은 URL의 q/status에 연결하며 유효한 이전 page 링크는 조건을 유지한 전체 목록으로 연다. 입력 중 URL 교체는 방문 이력을 늘리지 않고 필터 변경과 history 복원을 구분한다. 등록 확정 뒤에는 등록 창을 정리하고 상세 준비 중 재등록을 막는다. 상세의 확정 저장은 현재 loader를 명시 재검증하며 탭·모달·미확정 요청의 기존 보호를 유지한다.

`POST /api/admin/dojos/:dojoId/members`의 회원 기본 정보·감사·멱등 저장을 구현했다. 현재 세션·지점 권한·Origin·CSRF·권한 버전을 검사하고 batch 안에서도 저장 직전 권한을 확인한다. 같은 경로의 GET은 서버의 이름·정규화 번호·현재 상태 필터와 조건 내 전체 조회를 제공한다. 가상 미리보기 API와 분리하며 인증된 회원 목록·등록·직접 상세·이력 화면을 연결했다. 회원권 구매·기간 변경 저장은 [구매·기간 조정 안내](membership-purchases.md)의 별도 명령으로 구현했다. 입력·재시도·검증은 [회원 관리 구현](member-management.md)을 따른다.

## 현재 개발·테스트 가상 조회 계약

`workers/preview.ts`는 `APP_ENV`가 `development` 또는 `test`이고 `PREVIEW_ENABLED: 'true'`·`DB` binding이 있는 경우에만 조회한다. DB의 `audit_logs`에서 `fixture-seed-v1`·`development_fixture_seed`와 `synthetic: true`·유효한 기준 날짜를 확인한다. 환경·DB·가상 표식이 없으면 JSON 503을 반환하며 운영 DB나 브라우저 샘플로 대체하지 않는다. 이 표식은 가상 자료의 개발 환경을 확인하는 용도이며 관리자·기기 인증을 대신하지 않는다.

| 구현된 요청                                                     | 응답                                                    |
| --------------------------------------------------------------- | ------------------------------------------------------- |
| `GET /api/preview/branches/:branchId`                           | 선택 지점의 가상 회원·판매 상품·조회 메타데이터         |
| `POST /api/preview/branches/:branchId/kiosk`                    | `{ "lastFour": "1001" }`에 해당하는 지점별 가상 후보    |
| `GET /api/preview/branches/:branchId/members/:memberId/history` | 해당 회원의 이용기간·구매·결제·환불·휴회·기간 변경 이력 |

모든 SQL은 prepared statement로 지점과 회원 범위를 적용한다. 회원의 `current_period_id`를 같은 지점·회원의 기간에 연결하여 현재 `membership`을 반환한다. 상품명은 해당 기간의 최근 구매 snapshot이며 구매 시점 날짜를 현재 이용기간으로 재계산하지 않는다. 상품의 `durationMonths`는 양수 정수이고 현재 seed는 1·3개월 상품이다.

현재 기간 응답은 `id`, `productName`(구매가 없으면 NULL), `startDate`, `endDate`, `status: 'active' | 'refunded'`, `pauses: [{ startDate, endDate }]`다. `pauses`에는 실제 적용 구간을 담고 원래 신청·부여/회수 일수는 별도 휴회 이력에 남긴다. 회원권이 없으면 `membership`을 생략한다. 환불 상태를 우선하며 만료·예정·휴회는 확정 기간과 서버의 한국 날짜를 기준으로 파생한다. 미래 휴회는 실제 휴회 시작 전의 회원을 휴회 상태로 표시하지 않는다.

snapshot 메타데이터는 `{ source: 'd1', environment: 'development' | 'test', dataset: 'synthetic-v1', loadedAt, referenceDate, today }`다. `loadedAt`은 해당 조회 시각, `referenceDate`는 가상 자료의 기준일이며 현재는 `2026-10-05`, `today`는 Workers가 계산한 한국 날짜다. 테스트 환경에서만 유효한 `TEST_TODAY`로 날짜를 고정할 수 있다. 관리자와 키오스크의 상태·남은 일수는 응답의 서버 날짜를 사용한다.

키오스크 후보는 `id`, 전체 시드 이름인 `displayName`, 현재 `membership`, `today`만 반환한다. 연락처·메모·결제·감사·관리자·기기 자격 증명은 응답하지 않는다. 뒤 4자리는 문자열 네 자리로 검증하고 요청 본문은 실제 읽은 바이트를 기준으로 4KiB까지 허용한다. 현재 후보 조회는 출석 저장이나 운영 본인 인증이 아니다.

이력은 `periods`, `purchases`, `payments`, `refunds`, `pauses`, `changes`를 분리한다. 각 종류를 시각·ID 내림차순으로 전체 조회한다. 유효한 구 `page` 1~1000은 검증 후 무시하며 구 페이지 DTO는 거절한다. 화면은 현재 기간·이전 기간, 구매 당시 계산 날짜·판매 조건, 원래 휴회 신청과 실제 구간, 환불과 기간 변경을 구분한다.

API와 브라우저 요청은 `no-store`를 사용한다. 지점 전환·재조회·키오스크 초기화·컴포넌트 종료 시 요청을 취소하고 이전 범위의 응답·오류를 새 화면에 적용하지 않는다. 브라우저 repository는 JSON을 `unknown`에서 검증해 타입·날짜·전체 응답·지점/회원 범위를 확인한다. 잘못된 요청은 JSON 400, 본문 초과는 413, 없는 지점·회원·경로는 404, 지원하지 않는 메서드는 405, DB·가상 설정 오류는 503으로 안내한다.

원격 용량 측정의 조회 메타데이터 헤더는 `PREVIEW_METRICS: 'true'`인 development/test의 가상 조회 성공 200 응답에만 제공한다. 오류·운영 환경 응답에는 포함하지 않으며 실제 개인정보나 자격 증명을 포함하지 않는다. 이 측정 기능도 가상 조회 범위이며 운영 인증·출석 성공 응답을 추가하지 않는다.

가상 seed는 고정된 로컬 개발·테스트 설정에서 업무 테이블이 모두 비었을 때만 실행한다. fixture와 표식을 같은 D1 batch로 저장하고 재실행으로 이후 수정·추가 자료를 덮어쓰지 않는다. 운영·원격 seed 옵션을 제공하지 않으며 비활성 관리자·해제 기기 예시만 포함한다. seed 실행은 업무 쓰기 API 구현을 의미하지 않는다.

## D1 데이터 모델·마이그레이션

D1의 SQLite 모델을 사용한다. 아래 16개 업무 테이블을 `migrations/0001_initial_schema.sql`의 STRICT 테이블·복합 참조·유일 제약으로 구현했다. `0002_admin_auth.sql`은 관리자 표시 정보·버전과 검증된 등록 신청·로그인 challenge 테이블을 추가했으며 당시 전체 테이블은 18개였다. 이후 마이그레이션은 `migrations/`를 따른다. 계정·세션·권한 저장과 API는 [관리자 인증 안내](admin-auth.md)를 따른다. 로컬 화면은 가상 회원·상품과 관련 업무 이력을 조회한다. 별도 원격 개발 DB는 초기 스키마 적용 당시 회원 0명이었고, 이후 사용자 승인으로 용량 측정용 가상 회원 400명을 일회 수동 적용해 조회 API에 사용한다. 원격 health 자체는 업무 테이블을 읽지 않는다. 적용·재실행·환경 분리와 DB 제약 검증은 [D1 개발 안내](database-development.md)를 따른다. [D1 마이그레이션](https://developers.cloudflare.com/d1/reference/migrations/)

| 테이블                      | 핵심 데이터                                                                                     | 제약·규칙                                          |
| --------------------------- | ----------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| `dojos`                     | `id`, `slug`, `name`, `timezone`                                                                | ID·slug 고유, `Asia/Seoul`                         |
| `admins`                    | `id`, `google_sub`, `role`, `disabled_at`                                                       | 검증된 Google `sub` 고유, 사전 승인 계정           |
| `admin_dojo_permissions`    | `admin_id`, `dojo_id`                                                                           | 관리자에게 하나 또는 여러 지점 배정                |
| `admin_sessions`            | `id`, `admin_id`, `credential_hash`, `expires_at`, `revoked_at`                                 | 세션 원문 저장 금지, 현재 권한은 요청마다 조회     |
| `members`                   | `id`, `dojo_id`, 이름·연락처·등록일·메모·탈퇴 상태, `current_period_id`, `version`              | 전화번호 중복 허용, 버전으로 동시 변경 검사        |
| `membership_products`       | `id`, `dojo_id`, 상품명·`durationMonths`·판매 여부                                              | 양수 정수 개월 수, 기본 1·3개월                    |
| `membership_periods`        | 회원 참조, 시작일·마지막 이용일·현재/과거 구분·이용 중지 상태·버전                              | 관리 대상 기간 하나, 환불 후 날짜로 중지 해제 불가 |
| `membership_purchases`      | 회원·이용기간·상품 참조, 상품명·개월 수·판매 조건·당시 산정 날짜                                | 구매 시점의 조건 보존, 별도 이용 일정 아님         |
| `payments`                  | 구매 참조, 수단·시각·메모·처리 관리자                                                           | 수기 기록, 외부 결제 승인 없음                     |
| `membership_refunds`        | 회원·이용기간 참조, 환불일·필수 사유·처리 관리자·기록 시각                                      | 기간별 환불 한 건, 원결제 보존·부분 환불 없음      |
| `membership_pauses`         | 회원·이용기간 참조, 신청/실제 적용 날짜·부여/회수 일수·선택 사유·상태·처리 관리자               | 원래 신청 보존, 취소·복귀 후 실제 날짜로 차단      |
| `membership_period_changes` | 회원·기간·관련 구매/휴회/환불 참조, 업무 종류·변경 전후 날짜/상태·개월 수/일수·사유·처리자·시각 | 등록·연장·휴회·보상·정정·환불 이력 보존            |
| `attendances`               | `id`, `dojo_id`, `member_id`, 한국 업무 날짜·시각·출처·처리자                                   | `UNIQUE (dojo_id, member_id, attendance_date)`     |
| `kiosk_devices`             | `id`, `dojo_id`, 이름·자격 증명 해시·사용·해제 시각                                             | 관리자 권한과 분리, 해제 이후 요청 거절            |
| `audit_logs`                | 지점·처리자·업무·대상·변경 전후·사유·시각                                                       | 민감 정보 최소화, 업무 쓰기와 함께 저장            |
| `idempotency_requests`      | 지점·요청자·키·본문 해시·결과·시각                                                              | 요청자 범위 키 고유, 같은 키·다른 본문 거절        |

기간은 SQLite `TEXT`의 `YYYY-MM-DD`, 사건 시각은 UTC ISO 8601 `TEXT`로 저장하며 구조화 금액 열은 제거한다. Workers가 형식·유효 날짜·한국 업무 날짜를 검증한다. PostgreSQL 전용 `date`, `timestamptz`, `SELECT FOR UPDATE`에 의존하지 않는다.

운영 상품은 달력 기준 개월 수(`durationMonths`, 양의 정수)를 사용하고 1·3·6개월 등 개월 단위 상품을 지원한다. 기본 계산은 고정 30일·90일·180일로 환산하거나 최소 일수·부족 일수를 보충하지 않는다. 별도 혜택으로 약정한 보장은 계약 조건과 별도 혜택 명세를 따른다. 날짜 계산은 `src/domain/membership.ts`에서 관리하고 시작일·종료일을 포함한다.

시작일에서 전체 개월 수만큼 지난 연·월을 한 번에 구한다. 그 월에 시작일과 같은 일자가 있으면 그 전날, 없으면 그 달의 마지막 날을 종료일로 한다. 월말 예외에 하루를 추가로 빼지 않으며 윤년 2월은 29일까지다. 상세 계약과 9개 검증 예시는 `docs/requirements.md`의 확정 이용기간 명세를 따른다. 한국 날짜 기준 종료일 다음 날부터 만료되며 종료일까지 시설 운영시간 내 이용한다.

회원별 현재 연속 이용기간 하나를 출석 판정·관리자 조회의 원본으로 관리한다. 구매마다 실제 현재·예정 이용 일정을 추가하지 않는다. 회원은 현재 기간을 참조하고 종료된 이전 기간과 구매·결제·기간 변경 이력은 별도로 보존한다. 같은 회원의 관리 대상 기간이 둘 이상 생성되지 않도록 전환 SQL의 참조·유일 조건과 원자적 쓰기로 검증한다.

신규 등록·만료 후 재등록은 새 기간을 만들고 한국 날짜 오늘을 기본 시작일로 한다. 만료된 미환불 기간 뒤에는 같은 유형과 다른 유형 모두 이전 종료일 다음 날부터 시작일을 선택할 수 있다. 아직 끝나지 않고 이용 중지되지 않은 기간의 같은 유형 추가 구매는 기존 마지막 이용일 다음 날부터 이어지고 현재 기간의 시작일을 유지한다. 개월권 종료일은 새 구매의 시작일부터 달력 개월로 계산한다. 종료된 이전 기간과 이력을 보존한다. 환불된 기간 뒤의 구매는 새 기간을 사용한다.

구매마다 상품·개월 수·판매 조건·당시 계산 시작일·산정 종료일을 `membership_purchases`에 남기고 실제 수기 결제를 연결한다. 이 날짜는 판매 시점 계산 기록이며 휴회 때문에 이동하는 예정 계약 일정이 아니다. 기간 변경은 `membership_period_changes`에 업무 종류·변경 전후 날짜·개월 수/일수·사유·처리자·시각을 추가한다. 현재 상태를 빠르게 읽고 별도 보존 이력을 조회한다.

휴회는 회원과 기간을 한 번 입력하여 현재 이용기간의 마지막 이용일에 시작일·종료일을 포함한 전체 일수를 한 번 더한다. 미래 휴회도 사전에 기록할 수 있고 실제 휴회 날짜에만 키오스크·관리자 수동 출석을 차단한다. 사유는 선택이며 횟수·개별/누적 기간에 운영상 제한을 두지 않는다. 같은 요청 재시도와 겹치는 휴회 일수의 중복 보상을 검사한다. 등록 시 서버 오늘과 휴회 시작일이 모두 현재 이용기간 안이어야 한다. 기간 없음·시작 전·만료·기간 밖 휴회 시작일은 거절하고 관리자가 먼저 기간을 등록·연장·조정한 뒤 신청한다. 휴회 종료일이 기존 마지막 이용일을 넘는 것은 기존 전체 일수 연장 규칙을 따르며 별도 최대 기간을 두지 않는다. 현재 휴회 상태를 회원권 만료로 간주하지 않고 기간 유효성과 겹침을 따로 검사한다.

순수 판정은 `src/domain/membership.ts`의 `evaluatePauseRequest(membership: CurrentMembership | undefined, requestedPause: MembershipPauseInterval, today: string)`로 분리한다. `today`는 서버가 계산한 한국 날짜를 명시적으로 주입한다. 거절은 `allowed: false`와 `no_membership`·`not_started`·`expired`·`refunded`·`start_outside_period`·`overlapping_pause` 중 사유를 반환한다. 허용은 `allowed: true`, `periodId`, `beforeEndDate`, `afterEndDate`, `grantedDays`의 계산안을 반환한다. 오늘과 요청 시작일은 현재 이용기간의 양끝을 포함하며, 겹침은 실제 휴회 구간과 신청 구간의 양끝을 포함해 검사한다. 취소된 휴회의 원신청 구간은 중복 검사에 넣지 않고 조기 복귀는 보존된 실제 구간만 사용한다. 잘못된 달력 날짜·역순 구간·연장 결과의 지원 연도 `0001~9999` 초과는 `RangeError`다. 사유·횟수 제한이나 신청 시작일이 오늘 이상이어야 한다는 새 조건을 추가하지 않는다. 입력과 DB를 바꾸지 않는 함수이며 실제 등록 UI·API·권한·버전·원자적 저장·출석은 연결하지 않는다. 단위 및 기존 가상 D1 조회 결과를 재사용하는 통합 검증 범위다.

휴회 시작 전 취소는 원래 부여한 전체 일수를 현재 마지막 이용일에서 차감한다. 진행 중 조기 복귀는 서버 한국 날짜 오늘을 복귀일로 삼아 어제까지 실제 휴회일수만 유지하고 오늘부터 기존 휴회 종료일까지의 미사용 일수만 회수한다. 복귀일은 휴회 날짜에서 제외하고 다른 출석 조건은 그대로 검사한다. 미래 날짜 변경은 허용되는 시작 전 취소 후 새 등록으로 처리하며 종료일 다음 날 이후의 휴회 취소·수정은 막는다. 해당 휴회 등록 뒤 같은 이용기간에 완료된 추가 구매가 있어도 취소·수정을 막고 등록 전 구매만으로는 막지 않는다. 구매 시작일이나 변경 전 종료일이 아닌 업무 발생 순서로 검사한다. 원래 휴회 신청 날짜·부여한 일수와 취소/복귀 적용 날짜·회수 일수는 이력으로 보존한다.

허용 지점의 관리자는 필수 사유를 남기고 현재 관리 대상 이용기간의 시작일·마지막 이용일을 직접 원하는 날짜로 변경할 수 있다. 연장·단축을 허용하며 유효한 날짜·`시작일 ≤ 마지막 이용일`·권한을 검사한다. 상품 개월 수·구매·결제·기존 휴회 기록을 다시 쓰거나 후속 날짜를 재계산하지 않는다. 수정이 금지된 휴회의 보상·오류 조정도 이 별도 업무로 처리하고 현재 휴회 날짜의 출석 차단은 유지한다. 변경 전후 날짜·증감·사유·관리자·시각을 남기며 종료된 이전 이용기간은 보존한다.

과거 기간 보상은 현재 이용기간의 마지막 이용일에 보상 일수를 더하고 일수·사유를 필수로 기록하는 별도 업무다. 종료된 이전 이용기간이나 구매·결제 조건은 변경하지 않는다. 기간·구매·결제·휴회/보상·변경 이력·감사·멱등 결과 중 해당 업무에 필요한 기록을 함께 확정한다. 관리자 확인 뒤 최신 상태가 바뀌면 충돌로 재조회·재확인을 요구한다. 휴회 취소·조기 복귀·직접 기간 변경도 같은 원자성·버전·멱등 계약을 따른다. 시설 휴관 등 추가 보상도 사유를 남기는 직접 날짜 변경으로 처리하며 자동 보상 산식은 포함하지 않는다.

환불은 단일 업무로 환불일·필수 사유를 `membership_refunds`에 기록하고 현재 기간을 `refunded` 이용 중지 상태로 저장한다. 부분 취소·부분 환불·분할 환불·금액 자동 산정·결제사 환불 실행은 하지 않는다. 회원 삭제·탈퇴와 구분하며 원래 구매·결제·날짜와 과거 출석·휴회는 그대로 보존한다. 환불 기록·기간 중지·상태 변경 이력·감사·멱등 결과를 원자적으로 확정하고 기간별 환불 유일 조건으로 반복 기록을 막는다. 날짜가 유효해 보여도 출석과 휴회 등록을 차단하며 직접 기간 변경·보상으로 이용 중지를 해제하지 않는다. 별도 환불 취소·중지 해제 기능은 첫 버전에 추가하지 않는다.

운영 화면은 현재 시작일·마지막 이용일을 표시하고 이용 예정 회원에게 이용 가능 기간을 안내한다. 상품명은 최근 구매 상품 정보로 구분한다. 조회·출석은 현재 기간과 실제 휴회 날짜를 함께 판단하고 구매 이력의 계산 날짜로 현재 이용 가능 여부를 대신하지 않는다. 현재 가상 화면은 저장된 현재 기간·이력·개월 상품을 읽으며 일수 기준 계산 화면은 제거했다. 달력 개월 계산은 신규 구매 명령에서 처리하고 기존 확정 날짜를 자동 재계산하지 않는다. 기간의 상태는 `active`·`refunded`만 저장하고 만료·예정·휴회는 서버 한국 날짜와 실제 구간으로 파생한다. 구매·직접 조정의 권한·원자적 쓰기·이력 보존을 격리 D1에서 검증했다. 휴회 등록·취소·조기 복귀는 인증 API로 구현했고 등록 기기 출석 API에서도 실제 휴회 구간을 검사한다.

[민법 근거와 적용 조건](reference-membership-period-law.md)을 함께 따른다. 시작일 포함과 토요일·공휴일 자동 연장 제외는 회원 계약의 명시 조건이며 같은 조건이 없는 기존 계약에 일괄 적용하지 않는다. 계약의 판매 당시 기간 산정·주말 처리·별도 약정 혜택과 확정 종료일을 보존하고 조회·출석은 보존된 판매 조건을 바탕으로 확정한 현재 이용기간의 마지막 이용일을 기준으로 판단한다. 시설 휴관 보상은 별도 운영 규칙이다. 이 문서 반영은 개별 약관의 유효성을 확인한 법률 검토나 공휴일 기능 구현이 아니다.

지점과 ID의 복합 유일·참조 제약으로 교차 지점 연결을 차단한다. 이름·전화번호 검색과 `(dojo_id, phone_last4)`, 회원의 현재 이용기간, 구매·기간 변경 이력, 날짜별·회원별 출석, 세션·멱등 조회에 맞는 인덱스를 설계한다. 구매·변경 이력과 회원 상세 출석·출석 감사는 전체 조회한다. 관리자 기간 출석은 지정한 지점·날짜 범위의 전체 기록을 반환하며 회원별 요약은 해당 범위만 서버에서 집계한다. 읽기·쓰기 행 소비는 인덱스와 실제 SQL로 측정한다.

로컬·원격 개발·운영 환경에 같은 마이그레이션을 반복 가능한 절차로 적용한다. 가상 seed는 개발·테스트만 허용하고 운영 DB에 자동 주입하지 않는다. 운영 데이터의 내보내기·복구 파일과 자격 증명은 Git에서 제외한다.

## 관리자 Google 로그인·기기 인증

관리자 로그인은 Google로 하고 사전 승인된 활성 계정만 허용한다. 최초 총관리자는 신뢰할 수 있는 사전 계정 검증·운영자 등록으로 Google `sub`를 확보해 Workers 초기 설정과 연결한다. 공개 첫 로그인이나 이메일 일치만으로 총관리자를 만들지 않는다. 검증된 미등록 Google 로그인은 승인 대기 신청으로 저장하고 총관리자가 신청을 선택한다. 최초 총관리자는 신뢰된 로컬 CLI로 해당 신청을 승인한다. 승인 전에는 업무 세션을 부여하지 않는다. 로컬에서는 실제 Google 발급 토큰의 검증 신청, 지정 계정의 최초 총관리자 승인과 감사 기록, 재로그인 세션·전체 지점 권한·가상 회원 조회를 확인했다. 이 로컬 등록은 별도 원격 개발 D1에 적용되지 않는다.

Workers는 Google 자격 증명의 서명·발급자·대상 `aud`·만료를 검증하고 `sub`로 D1 관리자를 식별한다. 클라이언트가 보낸 이메일·역할·지점만으로 권한을 부여하지 않는다. 총관리자는 관리자 승인·비활성화·역할·복수 지점 배정을 관리하고 지점 관리자는 자신의 권한을 늘릴 수 없다. [Google ID 토큰 검증](https://developers.google.com/identity/gsi/web/guides/verify-google-id-token)

Google ID 토큰의 정수 발급 시각 `iat`는 검증 시각보다 최대 5초 빠른 경우까지 허용한다. 이미 발급된 토큰의 나이는 600초 이하로 제한하며 만료 `exp`·사용 시작 `nbf`에는 유예를 적용하지 않는다. 토큰 기간·발급 시각 검사에는 같은 서버 시각을 한 번 구해 사용한다. 배경과 검증 경계는 [관리자 인증의 시각 오차 안내](admin-auth.md#google-토큰-발급-시각-오차)를 따른다.

세션은 D1에 해시·만료·해제 상태를 저장하고 브라우저에는 `HttpOnly`, `Secure`, 적절한 `SameSite` 쿠키로 전달한다. 로그인·상태 변경 요청의 출처와 CSRF를 검증한다. 매 요청마다 현재 관리자·역할·허용 지점을 primary에서 확인해 권한 변경·해제 완료 이후 요청에 적용한다.

로그인의 새 세션 발급·이전 세션 회수·현재 권한 조회는 한 `first-primary` batch로 처리한다. 뒤의 권한 조회가 실패해도 전체 batch를 롤백하며 이후 요청의 권한을 캐시하지 않는다. 비밀값 비교는 고정 크기 SHA-256과 Workers native `timingSafeEqual`을 사용하고 미지원 런타임에만 HMAC을 유지한다. 공개키 캐시 상태의 개발 전용 관측과 로컬 CPU 근거는 [인증 CPU 개선](google-auth-cpu-improvement.md)을 따른다.

키오스크는 Google 관리자 세션과 별개의 등록 기기 자격 증명을 사용한다. 기기 지점·활성 상태를 매 요청 확인하며 자격 증명 원문은 서버 로그·D1에 저장하지 않는다. 관리자 세션은 8시간 절대 만료·재로그인 교체·로그아웃 및 계정 비활성화 시 폐기를 구현했다. 기기 자격 증명은 명시적 활성화 후 해제·교체까지 유지되며 primary에서 확인한다. 전환 전 유효한 기존 자격만 이관한다. [기기 관리 안내](kiosk-devices.md)를 따른다.

| 요청                               | 목적                       | 권한               |
| ---------------------------------- | -------------------------- | ------------------ |
| `POST /api/admin/auth/google`      | Google 검증·앱 세션 발급   | 승인된 활성 관리자 |
| `GET /api/admin/me`                | 현재 관리자·허용 지점      | 활성 관리자        |
| `POST /api/admin/auth/logout`      | 현재 세션 폐기             | 로그인한 관리자    |
| `GET /api/admin/admins`            | 관리자·역할·지점·상태 조회 | 총관리자           |
| `POST /api/admin/admins`           | 등록·승인                  | 총관리자           |
| `PATCH /api/admin/admins/:adminId` | 역할·지점·활성 상태 변경   | 총관리자           |

위 관리자 인증·계정 관리 경로와 `GET /api/admin/auth/config`, `GET /api/admin/auth/challenge`는 구현했다. `/api/preview`의 회원·이력 조회는 AUTH_ENABLED=true이면 현재 관리자·지점 권한을 검사한다. 기본 인증 없는 개발 모드와 정확한 가상 키오스크 경로의 예외는 가상 표식·개발/테스트 환경으로 제한하고 production에서는 계속 거절한다. 세부 설정·입력·검증은 [관리자 인증 안내](admin-auth.md)를 따른다. 회원 업무의 구현 경로와 상태는 [회원 관리](member-management.md)와 [회원권 구매 안내](membership-purchases.md)를 따른다. 아래 [운영 REST 경로](#운영-rest-경로)는 각 업무 문서와 함께 확인한다. 운영 `/me`와 업무 응답에는 Google 토큰·세션 원문·Cloudflare 자격 증명을 반환하지 않는다.

## 운영 API 데이터 계약

아래는 후속 운영 Workers API의 계약이다. 현재 가상 조회 DTO는 `src/domain/types.ts`와 앞의 로컬 조회 계약을 따른다. 아래 운영 타입·경로는 아직 제공하지 않으며 각 업무 이슈에서 입력 검증·페이지네이션·버전·멱등 필드를 구체화한다.

```ts
type LocalDate = string // YYYY-MM-DD, 서버에서 형식과 유효 날짜 검사
type IsoInstant = string // ISO 8601 timestamp
type MemberId = string

interface MembershipPeriodSummary {
  id: string
  latestPurchaseProductName: string | null
  startsOn: LocalDate
  endsOn: LocalDate
  remainingDays: number
  status: 'scheduled' | 'active' | 'paused' | 'expired' | 'cancelled' | 'refunded'
}

interface AdminMember {
  id: MemberId
  name: string
  phone: string
  joinedOn: LocalDate
  note: string
  status: 'active' | 'expired' | 'paused' | 'withdrawn' | 'refunded'
  currentPeriod: MembershipPeriodSummary | null
}

// 태블릿에는 관리자용 회원 객체를 반환하지 않는다.
interface KioskCandidate {
  selectionToken: string // 기기·조회·짧은 유효 시간에 묶인 선택 토큰
  displayName: string // 등록 회원의 전체 이름
  hint?: string // 구분용 승인된 최소 정보
}

interface KioskCheckInResult {
  attendanceId: string
  attendanceDate: DateOnly
  outcome: 'created' | 'already_checked_in'
  replayed: boolean
  displayName: string
  checkedInAt: IsoInstant
  productName: string | null
  startDate: DateOnly
  endDate: DateOnly
  remainingDays: number
}

interface ApiError {
  code: string
  message: string
  requestId: string
  fields?: Record<string, string>
}
```

공통 오류 코드는 `UNAUTHENTICATED`, `FORBIDDEN`, `DEVICE_REVOKED`, `MEMBER_NOT_FOUND`, `MEMBERSHIP_NOT_STARTED`, `MEMBERSHIP_EXPIRED`, `MEMBERSHIP_PAUSED`, `MEMBERSHIP_REFUNDED`, `MEMBER_WITHDRAWN`, `INVALID_INPUT`, `CONFLICT`, `RATE_LIMITED`를 기본으로 한다. 새 출석 요청은 현재 상태가 이용 가능할 때만 당일 기존 기록과 `already_checked_in`을 반환한다.

현재 순수 함수는 `evaluateAttendanceMembership(membership: CurrentMembership | undefined, today: string): AttendanceMembershipEvaluation`이다. 서버 한국 날짜를 명시적으로 주입하고 기존 `getMembershipStatus`의 날짜 검증·실제 휴회 양끝 포함·환불 우선 판정을 사용하며 잘못된 날짜·역순의 `RangeError`도 유지한다. 상태별 반환은 다음과 같은 고정된 union이다.

| 상태       | `allowed` | 순수 판정의 `code`       |
| ---------- | --------- | ------------------------ |
| `active`   | `true`    | 없음                     |
| `none`     | `false`   | `INVALID_INPUT`          |
| `upcoming` | `false`   | `MEMBERSHIP_NOT_STARTED` |
| `expired`  | `false`   | `MEMBERSHIP_EXPIRED`     |
| `paused`   | `false`   | `MEMBERSHIP_PAUSED`      |
| `refunded` | `false`   | `MEMBERSHIP_REFUNDED`    |

허용 결과의 `status`는 `active`이며 거절 결과도 위 상태와 코드의 조합을 유지한다. 회원권 없음의 `INVALID_INPUT`은 순수 함수의 매핑이고, 회원 자체를 찾지 못한 `MEMBER_NOT_FOUND`는 조회 단계에서 구분한다. 새 API 오류 코드를 만들거나 현재 HTTP 미리보기 오류 응답을 확장하지 않는다. 함수에는 관리자·기기 권한·탈퇴·기존 출석·멱등 결과를 입력하지 않으며 `allowed: true`를 운영 출석 승인이나 저장 성공으로 사용하지 않는다. 신규 실행에서는 후속 서비스가 현재 조건을 검사한 다음 당일 기존 출석을 처리한다. 성공한 같은 멱등 키 확인은 현재 요청자 권한·본문 확인 뒤 최초 결과를 반환하는 별도 계약이며 이번 함수로 구현하지 않는다.

## 운영 REST 경로

| 요청                                                                     | 목적                                             | 권한        |
| ------------------------------------------------------------------------ | ------------------------------------------------ | ----------- |
| `GET /api/admin/dojos/:dojoId/dashboard`                                 | 실제 홈 지표·전체 만료 목록                      | 관리자      |
| `GET /api/admin/dojos/:dojoId/members?q=김&status=active`                | 회원 검색                                        | 관리자      |
| `POST /api/admin/dojos/:dojoId/members`                                  | 회원 등록                                        | 관리자      |
| `GET /api/admin/dojos/:dojoId/members/:id`                               | 회원 상세·현재 이용기간                          | 관리자      |
| `PATCH /api/admin/dojos/:dojoId/members/:id`                             | 회원 기본 정보 수정                              | 관리자      |
| `POST /api/admin/dojos/:dojoId/members/:id/withdraw`                     | 회원 탈퇴 기록                                   | 관리자      |
| `GET /api/admin/dojos/:dojoId/members/:id/history`                       | 이용기간·구매·결제·이력                          | 관리자      |
| `POST /api/admin/dojos/:dojoId/members/:id/purchases`                    | 회원권 신규 구매·연장                            | 관리자      |
| `GET /api/admin/dojos/:dojoId/members/:id/purchases/:purchaseId/cancel`  | 구매 기록 취소 가능 여부와 사유 조회             | 관리자      |
| `POST /api/admin/dojos/:dojoId/members/:id/purchases/:purchaseId/cancel` | 미사용 첫 구매의 기록 취소, 원본 및 감사 보존    | 관리자      |
| `POST /api/admin/dojos/:dojoId/members/:id/pauses`                       | 휴회·마지막 이용일 조정                          | 관리자      |
| `POST /api/admin/dojos/:dojoId/members/:id/pauses/:pauseId/cancel`       | 시작 전 휴회 취소·일수 회수                      | 관리자      |
| `POST /api/admin/dojos/:dojoId/members/:id/pauses/:pauseId/return`       | 오늘부터 조기 복귀·미사용 일수 회수              | 관리자      |
| `PATCH /api/admin/dojos/:dojoId/members/:id/membership-period`           | 사유를 남기는 직접 기간 변경                     | 관리자      |
| `POST /api/admin/dojos/:dojoId/members/:id/refunds`                      | 단일 환불 기록·현재 회원권 이용 중지             | 관리자      |
| `GET /api/admin/dojos/:dojoId/attendances?period=1m`                     | 기간별 전체 출석 · 직접 startDate/endDate도 허용 | 관리자      |
| `GET /api/admin/dojos/:dojoId/attendances/summary?period=1m`             | 기간의 회원별 횟수·마지막 출석·총 횟수           | 관리자      |
| `GET /api/admin/dojos/:dojoId/attendances/members?period=1m`             | 이름·현재 만료 조건과 기간별 회원 출석 횟수      | 관리자      |
| `GET /api/admin/dojos/:dojoId/members/:id/attendances/range?period=1m`   | 선택 회원의 같은 기간 전체 출석                  | 관리자      |
| `GET /api/admin/dojos/:dojoId/members/:id/attendances`                   | 회원별 출석                                      | 관리자      |
| `POST /api/admin/dojos/:dojoId/members/:id/attendances`                  | 사유를 남기는 수동 출석                          | 관리자      |
| `PATCH /api/admin/dojos/:dojoId/members/:id/attendances/:attendanceId`   | 사유를 남기는 정정                               | 관리자      |
| `GET /api/admin/dojos/:dojoId/products`                                  | 회원권 상품 목록                                 | 관리자      |
| `POST /api/admin/dojos/:dojoId/products`                                 | 상품 추가                                        | 관리자      |
| `PATCH /api/admin/dojos/:dojoId/products/:id`                            | 상품 수정·판매 중지                              | 관리자      |
| `POST /api/admin/dojos/:dojoId/kiosk-devices`                            | 기기 등록                                        | 관리자      |
| `DELETE /api/admin/dojos/:dojoId/kiosk-devices/:id`                      | 기기 권한 해제                                   | 관리자      |
| `POST /api/kiosk/member-lookups`                                         | 뒤 4자리 후보 조회                               | 등록된 기기 |
| `POST /api/kiosk/member-selections`                                      | 현재 회원권 최소 조회                            | 등록된 기기 |
| `POST /api/kiosk/check-ins`                                              | 본인 선택·출석 저장                              | 등록된 기기 |

홈 API는 클라이언트 날짜를 받지 않으며 서버 한국 날짜의 오늘 출석·이용 중 회원·오늘부터 7일 뒤까지 양끝 포함 만료 목록을 한 primary 배치로 반환한다. 실제 휴회·환불·탈퇴와 저장된 하루 한 건 출석을 구분한다. [홈 집계 계약](admin-dashboard.md)을 따른다.

기존 출석 기간의 전체·요약·회원 상세 API는 오늘/최근 개월 프리셋 또는 포함 범위 `startDate/endDate`를 받는다. 전체 응답은 `{branchId,today,startDate,endDate,entries}`, 회원 기간 상세는 같은 필드에 `memberId`, 요약은 `{branchId,today,startDate,endDate,members:[{memberId,name,count,lastAttendanceDate}],totalAttendances}`다. 요약은 현재 권한을 재검사하는 primary batch에서 날짜 범위의 저장된 출석을 회원 ID별 `COUNT(*)`·`MAX(attendance_date)`로 집계한다. 이름/전화번호 중복과 태블릿/관리자 경로를 구분해 회원을 합치거나 제외하지 않는다. 이 요약 API는 0회 회원을 반환하지 않으며 정정·동일 키 재확인은 출석 행을 추가하지 않아 횟수도 유지한다.

출석 회원 API는 같은 기간 조건에 이름 부분 일치 `q`, `includeExpired=true|false`와 선택적 `selectedMemberId`를 함께 받는다. 기본값은 빈 이름과 만료 포함이며 이름의 앞뒤 공백을 제거하고 최대 100자를 허용한다. SQL 검색 특수문자는 글자 그대로 처리하고 전화번호는 검색하지 않는다. 응답은 `{branchId,today,startDate,endDate,q,includeExpired,members:[{memberId,name,phoneLast4,count,expired}]}`다. 선택 ID를 요청하면 `excludedSelectedMemberId`가 `null` 또는 같은 요청 ID로 포함되고 요청하지 않으면 응답 필드가 없다. 현재 지점 권한·서버 한국 날짜의 현재 회원 상태·이름·만료 조건·ID별 기간 집계와 선택 회원의 제외 판정을 같은 primary D1 batch에서 원자적으로 확인한다. 등록 회원의 0회를 포함하고 탈퇴 회원은 해당 기간 출석이 있을 때만 보존하며 탈퇴 상태는 만료보다 우선한다.

출석 화면은 보기 탭·전체 기록 링크 없이 상단 기간·시작일·종료일·이름·만료 포함·조회 조건과 회원 목록을 표시한다. 최초 loader와 명시적 조회는 출석 회원 API를 사용하며 입력 초안만 바꿔서는 성공 목록·선택 상세를 바꾸지 않는다. 서버가 선별한 목록에 별도 명단이나 조건 없는 요약을 합치지 않고 선택 회원의 같은 기간 상세에서 월별 달력을 계산한다. 조회 시 선택 ID를 함께 보내 목록과 같은 서버 기준일·D1 batch의 `excludedSelectedMemberId`로만 만료 제외에 따른 선택 해제를 확정한다. 별도 회원 프로필 GET으로 현재 상태를 재확인하거나 목록을 보충하지 않는다. 이름 조건으로만 숨은 선택은 유지·복원하고 만료 제외로 해제한 선택은 재포함 시 자동 복원하지 않는다.

브라우저 출석 loader는 선택 ID가 새 목록에 남으면 응답의 확정 `startDate/endDate`로 기존 회원 기간 상세 API도 기다린다. 목록의 `today`·회원 `count`와 상세의 기준일·행 수가 일치한 뒤 선택적 내부 필드 `selectedAttendance`에 준비한 상세를 담아 함께 공표한다. 이 필드는 브라우저 결과에만 있으며 서버 DTO·API는 바꾸지 않는다. 상세 지연 중에는 상위 조회의 로딩을 유지하고 새 목록·기준일·횟수를 먼저 공표하지 않으며 상세 실패는 전체 조회 오류다. 기준일 또는 횟수가 다르면 같은 확정 기간·이름·만료 조건으로 목록과 상세를 한 번 다시 확인하고 계속 불일치하면 전체 조회를 실패시킨다. 준비한 상세는 하위 화면이 재요청하지 않고 사용하며 수동 회원 선택은 기존처럼 새 상세를 별도로 조회한다. 이름 조건으로 숨은 선택·만료 제외·선택 없음에는 준비 상세 조회를 추가하지 않는다. 서버의 선택 만료 판정은 위의 같은 D1 batch 계약을 유지한다.

브라우저의 `unknown` 응답 검증·지점/회원/기간·적용 조건 일치·취소·권한 갱신·`no-store`는 기존 읽기 경계를 재사용한다. 출석 적용 기간은 선택 회원 상세에서 표시하고 서버 기준일은 현재 만료 판정과 목록·상세 일치 확인에 사용한다. 실패를 0회나 빈 성공으로 바꾸지 않는다. 회원 상세의 출석·감사는 각각 전체 조회하고 시각 정정을 제공한다. 기존 전체·요약 API와 서버 수동 출석 POST를 유지한다. #103의 최종 Git SHA·통합 검사·Chromium E2E·독립 리뷰 원문과 남은 검증은 작업 티켓에서 관리한다. 로컬 가상 규모의 검증을 원격 Free CPU·실기기·운영 검증으로 표시하지 않는다. 상세 조건과 오류 계약은 [관리자 출석 안내](admin-attendance.md)를 따른다.

태블릿 조회의 요청 본문은 `{ "lastFour": "1234" }`, 출석 본문은 `{ "selectionToken": "..." }`처럼 최소화한다. 출석에는 `Idempotency-Key` 헤더를 보낸다. 기기 자격 증명에서 도장과 기기를 결정하며 본문에서 임의의 `dojoId`나 `deviceId`를 받지 않는다.

등록·추가 구매 요청에는 상품 ID, 필요한 시작일 조정, 결제 기록, 변경 사유를 보낸다. Workers가 최신 현재 이용기간과 달력 개월 규칙으로 계산하고 확정된 이용기간·구매·결제·변경 이력을 응답한다. 휴회 요청은 회원과 시작일·종료일·선택 사유를 받고 서버 오늘·휴회 시작일이 현재 이용기간 안인지 검증한 뒤 현재 마지막 이용일과 변경 이력을 함께 확정한다.

휴회 취소·복귀 요청은 기존 휴회 ID로 처리한다. Workers가 최신 휴회 상태·서버 한국 날짜·휴회 등록 이후의 추가 구매를 검사하고 현재 마지막 이용일에서 회수할 일수를 산정한다. 조기 복귀일은 서버의 오늘이며 지난 날짜를 입력받아 휴회 일수를 다시 배분하지 않는다. 직접 기간 변경 요청은 새 시작일·마지막 이용일·필수 사유·예상 버전을 전달하고 서버가 권한·유효 날짜·날짜 순서를 검증한다. 각 응답은 확정한 현재 기간과 변경 이력을 반환하며 해당 기록·감사·멱등 결과를 함께 저장한다.

환불 요청은 현재 이용기간·환불일·필수 사유·예상 버전을 전달한다. Workers가 지점 권한·기간·중복 환불·입력을 검증하고 환불 기록과 확정한 이용 중지 상태를 응답한다. 실제 환불 지급은 프로그램 밖에서 처리하며 화면의 기록 성공을 결제사의 환불 승인으로 표시하지 않는다.

관리자 API의 `:dojoId`는 요청 지점이며 서버가 허용 지점 권한을 확인한다. URL에서 다른 지점을 선택해도 권한 검증을 통과하지 못하면 접근을 거절한다.

## 원자성·동시 변경·재시도

D1 prepared statement와 원자적인 `DB.batch()`를 사용해 관련 변경을 함께 확정한다. SQL이 실패하면 batch 전체가 롤백된다. 일반 Node DB 연결의 대화형 트랜잭션이나 JavaScript 메모리 잠금을 전제로 하지 않는다. [D1 batch 계약](https://developers.cloudflare.com/d1/worker-api/d1-database/#batch)

회원권 등록·연장·휴회·보상 연장·정정·환불은 서버가 최신 상태를 읽고 도메인 규칙으로 계산한 뒤 회원 버전 등 예상 상태와 조건부로 저장한다. 다른 요청이 상태를 바꿨으면 `409 CONFLICT`를 반환하고 재조회 후 다시 확인하도록 한다. 버전 조건의 UPDATE가 0행인 것은 SQL 오류가 아니므로 구매·결제·환불·휴회·기간 변경·감사·멱등 쓰기를 무조건 실행하지 않는다. batch 내부의 조건·제약으로 관련 변경 전체가 적용되거나 적용되지 않도록 보장하고 실제 동시 요청 테스트로 검증한다.

쓰기 요청에는 요청자 범위의 `Idempotency-Key`를 사용한다. 현재 요청자의 권한과 본문 해시를 확인한 뒤 기존 결과를 먼저 찾는다. 같은 키·같은 본문은 최초 확정 결과를 재사용하고 같은 키·다른 본문은 거절한다. 기존 성공 결과의 확인은 선택 토큰 만료 등 새 업무 검증 때문에 막지 않으며 신규 실행일 때만 현재 업무 조건을 검증한다. 회원권 기간 변경 등 중복되면 문제가 생기는 업무도 출석과 같은 재시도 계약을 따른다.

출석은 기기·선택 토큰·회원권·휴회·탈퇴·환불 중지 상태·한국 날짜를 검증하고 지점·회원·날짜 유일 제약으로 저장한다. 만료·휴회·환불 중지는 관리자 수동 출석도 차단하며 예외 승인하지 않는다. 같은 날 두 번 이상 체크해도 정상 출석 기록은 최초 한 건과 최초 시각을 유지한다. 새 요청은 현재 이용 가능 상태를 먼저 검사한 뒤 당일 기존 기록을 반환한다. 저장 직전 상태가 바뀌는 경우에도 오래된 조회로 승인하지 않도록 상태·버전 검증과 출석 INSERT를 원자적 SQL 조건으로 연결하고 충돌 시 재검증한다. 이미 성공한 동일 멱등 키 확인은 현재 권한·본문 확인 뒤 최초 결과를 반환하는 앞선 재시도 계약을 유지하며 과거 저장 확인을 현재 이용 가능 상태의 재승인으로 취급하지 않는다.

신규 `created`에만 출석 생성 감사 기록을 한 건 남기고 출석·감사·멱등 결과를 원자적으로 확정한다. `already_checked_in`과 같은 키 재시도는 출석·업무 감사 기록을 추가하지 않는다. 새 키의 멱등 결과에 기존 출석을 연결하는 것은 허용한다. 응답이 끊기면 같은 키로 재시도해 결과를 확인하며 첫 버전에서 오프라인 출석을 성공으로 처리하지 않는다.

오류는 `401 UNAUTHENTICATED`, `403 FORBIDDEN` 또는 `DEVICE_REVOKED`, `409 CONFLICT`, `429 RATE_LIMITED`, `503 SERVICE_UNAVAILABLE`과 업무 오류로 구분한다. 무료 한도·D1 장애는 검증을 우회하는 성공 응답으로 바꾸지 않는다. 일시 오류만 횟수·지연을 제한해 재시도하고 개인정보·SQL·자격 증명 원문을 응답·로그에 노출하지 않는다.

## 무료 한도와 운영 투입 검증

2026-10-07 재확인한 요청·D1 일일 한도와 저장 합계는 계정 전체 기준이다. Workers API 요청 100,000회/일, HTTP·예약 실행 CPU 10ms/실행, D1 읽기 5,000,000행/일·쓰기 100,000행/일·계정 총 5GB·DB 하나 500MB다. D1 Free는 계정당 DB 10개·Worker 호출당 쿼리 50개이며 개발·테스트와 다른 앱도 합산한다. 네트워크·DB 응답 대기는 Worker CPU에 포함되지 않는다. Free 초과는 추가 과금 대신 요청·쿼리 실패가 될 수 있고 일 한도는 UTC 00:00, 한국 시간 오전 9시에 초기화된다. [Workers 한도](https://developers.cloudflare.com/workers/platform/limits/), [D1 요금](https://developers.cloudflare.com/d1/platform/pricing/), [D1 저장 한도](https://developers.cloudflare.com/d1/platform/limits/)

D1은 2026-09-01부터 Free 일일 읽기·쓰기 한도를 넘으면 초기화까지 쿼리를 거절한다. 로컬 D1 연결·메타데이터·통합 검증은 원격 계정 한도의 실측이 아니다. 2026-10-05 초기 health 배포 당시에는 Free 개발 환경의 health 20건을 CF-Ray·GET 경로·배포 버전으로 대응한 CPU 로그와 별도 가상 SQL 소비를 확인했다. health CPU의 최대 정수 표시값은 2ms이며 0ms를 실제 CPU 0으로 해석하지 않는다. Worker 전체 22요청 GraphQL 집계와 정확한 health 20건 로그는 구분한다. 첫 배포 요청의 원인 미확정 500·측정값·Google 검증과 후속 운영 부하 절차는 [Workers 개발 안내](workers-development.md)에 기록한다. 현재 400명 가상 자료의 조회 측정은 이 초기 health 결과와 별도로 [원격 가상 조회 검증](remote-validation.md)에 기록하며 실제 인증·출석 검증이나 계정 전체 무료 운영 보장으로 해석하지 않는다. [D1 한도 적용](https://developers.cloudflare.com/changelog/post/2026-09-01-d1-free-tier-limit-enforcement/)

지점 4개·회원 각 100명·하루 정상 출석 1회이면 출석 기록은 최대 400건/일이다. 조회·재시도를 포함한 출석당 API 10회, 관리자 1,000회, 동기화가 아닌 운영 요청 여유 100회를 잡으면 5,100회/일(5.1%)이다. 출석당 감사·멱등·인덱스 쓰기 20행과 기타 2,000행을 잡으면 10,000행/일(10%)이다. 이 값은 실측이나 보장 상한이 아닌 설계 예산이다. 현재 가상 조회 실측을 대입한 읽기 예산은 845,800행/일(16.916%), 호출 2배 시 1,691,600행/일(33.832%)다. 같은 계정의 부분 일자 사용량과 재현 계산은 [원격 검증 2단계](remote-validation.md)에 기록한다. 초기 조회 CPU 최대는 12ms였다. 조회 개선 뒤 로그·root span 수집을 보완한 동일 조건의 새 280회는 전체 CPU를 대조했고 최대 6ms로 모두 10ms 미만이었다. 이전 미완료 회차는 별도로 보존하며 최신 근거는 원격 검증 5단계를 따른다. 이 가상 조회 결과를 운영 인증·업무 쓰기까지 포함한 무료 운영 준비 완료로 해석하지 않는다.

실제 Google 인증을 더한 일일 가정 예산·측정별 CPU·D1 소비는 [Google 인증 CPU 개선·재측정](google-auth-cpu-improvement.md)을 따른다. 미구현 업무의 계획 쓰기 10,000행/일을 포함하며 계정 전체 실측이나 보장 상한이 아니다. 일일 요청·D1 예산에 여유가 있어도 요청당 CPU 초과·TTL 갱신 미확인·로그 누락은 별도 미충족 조건이다.

운영 투입 전 다음을 측정한다.

- Google 로그인·세션·기기·지점 권한과 조회·쓰기 경로의 CPU 10ms 충족 여부.
- 지점당 50건/5분 출석, 지점 4개 동시 사용, 중복 터치·응답 유실·재시도에서의 확정 결과와 SQL 행 소비.
- `meta.rows_read`, `meta.rows_written`, 저장 크기, 실패·요청량과 계정의 다른 앱 사용량을 포함한 한도 여유.
- 0원 구성을 유지하며 한도·통신 장애를 처리하고 자동 유료 전환 없이 복구하는 절차.

로그인 CPU를 포함해 Free 제한에 맞지 않는 경로가 있으면 업무 단위를 줄이거나 같은 무료 범위의 구성 변경을 검토한다. 제품 선택은 확정했지만 무료 운영 성능 검증은 미완료이며 유료 업그레이드를 해결책으로 전제하지 않는다.

## 배포·설정·백업

Vite 정적 빌드와 `/api/*` Workers API를 같은 출처로 제공한다. SPA fallback은 화면 경로에 적용하고 API 오류를 `index.html`로 대체하지 않는다. 정적 자산과 업무 API의 라우팅을 구분한다. [Workers SPA 배포](https://developers.cloudflare.com/workers/static-assets/routing/single-page-application/)

현재 `wrangler.jsonc`는 `dist/client` assets·SPA fallback과 `run_worker_first: ['/api', '/api/*']`를 설정한다. `npm run dev`의 Cloudflare Vite 플러그인은 같은 설정의 실제 workerd에서 `/api/*`를 처리한다. 기본 환경은 `development`이며 `CLOUDFLARE_ENV`는 `development`, `test`, `production`만 허용한다. 플러그인의 `remoteBindings: false`와 개발·테스트 DB의 `remote: false`로 로컬 상태를 사용한다. DB 이름·로컬 UUID와 저장 위치를 환경별로 분리하고 일반 `.env`를 Worker 변수로 자동 로드하지 않는다.

CLI의 로컬 마이그레이션 `--persist-to .wrangler/state/<환경>`과 Vite 플러그인의 `persistState.path`는 같은 환경 폴더를 사용하며 내부 D1 상태는 그 아래 `v3/d1`에 생성된다. seed의 `getPlatformProxy`는 `v3`를 자동 추가하지 않으므로 `.wrangler/state/<환경>/v3`를 명시한다. 이 경로가 달라지면 마이그레이션·seed·화면이 서로 다른 DB를 읽으므로 함께 검증한다. E2E는 `test` 환경과 임시 `TEST_D1_STATE_PATH`로 별도 DB를 준비하고 종료 시 정리한다.

기본 미설정·`production` 환경에는 `DB` binding과 `PREVIEW_ENABLED`가 없다. 이 환경의 health·가상 조회는 DB를 읽기 전에 JSON 503으로 거절한다. `workers_dev`·`preview_urls`를 끄고 `npm run build`는 Vite의 클라이언트·Worker 출력과 Wrangler dry-run을 검증한다. 이 빌드의 dry-run을 실제 운영 설정 검증이나 배포로 해석하지 않는다. 실제 운영 대상과 승인 절차는 [운영 배포 실행서](production-deployment.md)를 따른다.

기존 원격 가상 조회 Worker는 `wrangler.remote.example.jsonc`에서 준비한 Git 제외 실제 설정으로 가상 조회 API만 배포한다. 별도 개발 D1·`APP_ENV: development`·`PREVIEW_ENABLED`와 가상 표식을 사용하며 화면 assets·운영 DB·실제 회원 자료·운영 인증 비밀을 포함하지 않는다. 로컬 설정의 `remote: false`는 배포된 Worker의 원격 DB 접근을 막지 않으므로 실제 개발 DB ID와 binding의 일치를 별도로 확인한다. 일반 로컬 실행은 `remoteBindings: false`를 유지해 이 원격 DB에 접근하지 않는다. 사용자 대시보드에서 Free · $0 · Current plan을 확인한 뒤 초기 배포했으며 실제 설정·내보내기·가상 용량 SQL·개별 측정 원문은 `.wrangler/remote/`에 보관하고 Git에서 제외한다.

인증 검증용 별도 원격 개발 Worker는 `wrangler.google-auth.example.jsonc`를 기반으로 준비한다. SPA의 `dist/client` assets와 `workers/admin-auth-measurement.ts`를 같은 `workers.dev` HTTPS 출처로 제공하고 `/api`·`/api/*`는 Worker에서 먼저 처리한다. `AUTH_ORIGIN`은 이 단일 출처와 일치시키고 Google 허용 JavaScript 출처에도 등록한다. 신규 개발 D1에는 마이그레이션 2개와 4지점·총 400명의 가상 자료만 넣었다. 원격의 검증된 Google 신청을 별도 관리 절차로 승인해 활성 총관리자 1명과 감사 기록을 확인했다. 로컬 관리자·세션은 복사하지 않으며 승인 후 원격 Google 로그인 성공은 사용자가 확인했다. 원격 관리자 화면·실제 Google 세션 교체·로그아웃과 가상 관리자 권한 변경·해제를 독립 검증했다. 가상 DB 표식·인증·계측 설정이 모두 있어야 API가 열리고 관리자 조회에는 현재 세션·지점 권한을 검사한다. 정적 화면은 공개되며 가상 키오스크 POST의 개발용 미인증 예외는 유지한다. [원격 인증 개발 안내](google-auth-remote-development.md)에 배포 대상과 남은 검증을 구분한다.

D1은 `DB` binding으로 연결한다. 환경별 DB ID·마이그레이션 위치와 공개 Google 앱 설정은 배포 설정으로 관리하고 관리자 세션은 별도 서명 비밀 없이 무작위 쿠키·D1 해시로 검증한다. 후속 기기 비밀이 필요하면 Workers secrets로 관리한다. 관리용 Cloudflare API 토큰은 로컬 또는 CI의 비밀 설정에만 둔다. `VITE_`는 공개 설정만 사용한다. 로컬 가상 조회에 외부 저장소 접근 토큰과 실제 회원 자료를 요구하지 않는다.

운영 복구는 D1 Free의 최근 7일 Time Travel과 별도 SQL 내보내기·복원 절차를 기준으로 한다. 스키마 변경 전 내보내기와 격리 DB 복원 테스트를 수행하고 백업 파일은 운영자가 관리하는 별도 보관 위치에 둔다. 매일 전체 SQL 30일 보관·총관리자 책임·RPO 24시간/RTO 4시간 목표와 개인정보 보호·복구 전후 절차는 [백업·복구 안내](database-backup-recovery.md)를 따른다. 자동 백업 배포·원격 복구 실측은 별도다. 실제 운영 DB나 백업 파일을 GitHub에 커밋하지 않는다. [D1 복구](https://developers.cloudflare.com/d1/reference/time-travel/), [SQL 내보내기](https://developers.cloudflare.com/d1/best-practices/import-export-data/)

## 구현 경계와 검증 기록

회원·상품·현재 이용기간·이력·가상 키오스크 조회는 로컬 D1과 Workers로 전환했다. 브라우저 repository는 실제 D1 조회 응답을 검증하고 E2E도 같은 Vite/workerd 경로를 사용한다. 지점 ID·영문 URL과 한국 날짜 도메인은 유지한다.

Workers 통합 검증은 가상 표식·지점/회원 경계·최소 응답·이력 페이징·DB 수정 후 재조회를 실제 로컬 D1으로 확인한다. 별도 DB 검증은 마이그레이션 재실행·참조/유일/정수 제약·원자적 batch 롤백·seed 재실행 보존·환경 분리를 확인한다. 이러한 로컬 통과 결과를 원격 무료 한도·운영 권한 검증으로 표시하지 않는다.

Google 관리자 인증·계정·현재 지점 권한 검사는 구현했고 로컬 및 별도 동일 출처 원격 개발 환경에서 실제 Google 계정 연결을 확인했다. 기능 검증은 [관리자 접근 검증](admin-access-validation.md), 최신 비용·캐시·로그 대조는 [Google 인증 CPU 개선·재측정](google-auth-cpu-improvement.md)을 따른다. 날짜별 이전 측정은 별도 회차로 보존한다. 남은 완료 기준과 진행 상태는 [이슈 #4](https://github.com/ninezero90hy/bjj-member-manager/issues/4)와 [PR #22](https://github.com/ninezero90hy/bjj-member-manager/pull/22)를 따른다.

회원 기본 정보의 인증 등록, 달력 개월 계산, 회원권 구매/연장, 기간 조정, 보상·환불 기록, 휴회 등록·취소·조기 복귀를 구현했다. 기기 권한과 등록 기기 후보 조회·선택을 구현했다. 등록 기기 출석 저장·동일 키 재확인은 [출석 안내](kiosk-attendance.md)를 따른다. 기존 확정 날짜를 개월 규칙으로 다시 계산하지 않으며 실제 운영 데이터 이전은 가상 seed와 별개의 검토·권한·복구 절차를 따른다. 인증 없는 preview가 운영 DB를 읽지 못하도록 현재 환경과 표식 조건을 유지한다.

전체 운영 투입은 인증·기기·업무 쓰기·복구·계정 사용량과 실제 업무의 원격 무료 한도 검증 완료 기준을 모두 충족한 뒤 진행한다. 2026-11-27의 개별 운영 배포 회차는 이 전체 완료와 구분하며 [운영 배포 실행서](production-deployment.md)에 기록한다. 남은 기준은 [운영 검증](operational-validation.md)을 따른다.

인증된 회원 상세는 `GET /api/admin/dojos/:dojoId/members/:memberId`로 직접 조회한다. 목록·상세 응답은 환경과 한국 날짜를 포함하며 다른 지점의 회원 ID를 찾으면404다. 화면은 인증 없는 가상 미리보기와 이 API를 분리한다. 자세한 계약은 [회원 관리 안내](member-management.md)를 따른다.

인증 이력 경로는 `GET /api/admin/dojos/:dojoId/members/:memberId/history`이다. 현재 권한·회원 소유와 여섯 종류의 보존 이력을 같은 읽기 batch에 묶는다. 구매 조건 원문과 업무별 처리자·시각·휴회 해결·기간 변경 일수/상태 계약은 [회원 관리 안내](member-management.md)를 따른다.

## 회원 변경 저장 — #8 구현

회원 변경은 기존 세션·Origin·CSRF·지점 권한 경계 안에서 수행한다. batch 첫 예약의 회원 버전 조건이 일치한 요청만 후속 회원 변경·감사·멱등 저장을 수행하므로 UPDATE 0행은 부분 저장을 만들지 않는다. 감사 조회는 허용 지점·회원의 전체 기록을 반환한다. API 계약은 [회원 관리 안내](member-management.md)를 따른다.

## 지점 상품 관리 — #6 구현

인증 관리자 상품 등록·수정·판매 중지 API와 설정 화면을 D1에 연결했다. 개월 수·정수 원화·지점 권한·최신 버전·원자적 감사/멱등 저장을 검증하고 기존 구매 조건·확정 종료일을 보존한다. 새 지점은 빈 목록으로 시작한다. 계약과 검증 범위는 [상품 관리 안내](product-management.md)를 따른다.

## 회원권 구매·직접 기간 조정 API

인증된 지점의 달력 개월 구매·연장·수기 결제와 현재 기간의 직접 조정을 구현했다. 회원/기간/상품 버전·서버 한국 날짜·원자적 D1 batch·멱등 재시도와 구매 조건 보존은 [구매·기간 조정 안내](membership-purchases.md)를 따른다. 직접 조정은 필수 사유와 변경 전후·증감·관리자/시각을 기록하고 환불 이용 중지를 해제하지 않는다. 등록 기기 출석 저장은 [출석 안내](kiosk-attendance.md)를 따르며 원격 운영 검증은 후속 범위다.

## 관리자 결제 메모 조회

인증 회원 이력의 결제 메모는 현재 권한을 검사한 D1 조회에서만 반환하며 키오스크에는 보내지 않는다. [보상·환불 업무 안내](member-financial-records.md)를 따른다.

## 현재 기간 보상 연장

현재 기간의 보상은 날짜 계산을 `src/domain/membership.ts`에서 수행하며 `POST .../members/:memberId/compensations`에서 일수·필수 사유·현재 버전을 검증한다. 기간/회원 버전·변경/감사·멱등 결과를 조건부 예약 batch로 확정하고 환불 상태·원문·보관 기간을 유지한다. [보상·환불 업무 안내](member-financial-records.md)를 따른다.

## 현재 기간 환불 결과 저장

환불 API·화면은 [보상·환불 업무 안내](member-financial-records.md)를 따른다. 현재 권한·회원/기간 버전·기간별 단일 환불 조건을 멱등 예약과 묶고 환불·변경·감사·상태/버전을 원자적으로 저장한다. 모든 후속 SQL은 해당 요청이 새로 예약한 작업 ID에 조건을 걸어 이전 키 재확인이나 버전 충돌이 다른 이용기간을 바꾸지 않는다. 실제 지급은 외부에서 처리하고 원구매·결제·날짜·휴회·출석은 보존한다.

## 현재 기간 휴회 등록

인증된 휴회 등록과 원자적 기간 연장을 구현했다. 신청 조건·구매 건수 표식·출석 저장과의 경계는 [휴회 업무 안내](membership-pauses.md)를 따른다. 취소·조기 복귀도 인증 API로 구현했다.

기기 관리의 인증 관리자 태블릿 등록·조회·해제와 감사/멱등 저장은 [기기 관리 안내](kiosk-devices.md)를 따른다. 기기 자격 증명 발급·교체·태블릿 연결과 매 요청 인증, 등록 기기의 후보 조회·선택을 구현했다. 등록 기기 출석 저장·동일 키 재확인은 [출석 안내](kiosk-attendance.md)를 따른다.

인증 환경에서는 기존 `/api/preview/branches/:branchId/kiosk`를 자료 조회 전에 404로 거절한다. 인증 비활성 개발/테스트의 가상 키오스크는 기존 표식 검사를 유지한다. 등록 기기의 조회·선택 API는 #10에서 연결했고 실제 출석 저장·멱등 재확인은 #12에서 연결했다. 관리자 출석 조회·수동 출석·정정은 #13의 범위다.

## 등록 기기 후보 조회 — #10 1단계

`POST /api/kiosk/member-lookups?branchId=:dojoId`는 기기 쿠키·정확한 Origin과 primary의 자격 수명·해제·기기 지점을 확인한다. 본문은 `{ lastFour: '0007' }`만 허용한다. 탈퇴를 제외한 해당 지점 후보 최대 10명의 전체 이름만 반환하며 구분 불가·초과는 `manager_required`다. D1 기기별 한 행의 60초 고정 구간·20회 원자적 제한을 적용하고 429/Retry-After를 반환한다. 선택 토큰과 등록 기기 화면을 연결했다. 응답은 no-store이며 원격 배포·CPU 검증을 수행하지 않았다.

### 선택 토큰·현재 회원권 — #10 2단계

후보 응답은 `{ outcome: 'choose' | 'not_found' | 'manager_required', candidates: [{ displayName, selectionToken }] }`다. 회원 ID나 후보의 회원권·전화번호는 반환하지 않는다. 후보의 전체 이름으로 구분할 수 없으면 관리자 확인으로 안내한다. 256비트 불투명 선택 토큰은 D1 해시·기기·기기 버전·지점·조회·회원·30초 만료에 묶는다. 기기당 최신 조회 최대 10행만 보관하고 새 조회는 이전 토큰을 삭제한다. 선택은 `POST /api/kiosk/member-selections?branchId=:dojoId`의 `{ selectionToken }`으로 현재 기기와 탈퇴·현재 이용기간·휴회를 다시 확인한다. 후보 조회와 선택이 같은 기기별 제한을 공유한다. 최소 결과는 전체 이름·서버 한국 날짜·현재 상태·최근 상품명·마지막 이용일·남은 일수이며 결제/메모/회원 ID/기간 이력을 제공하지 않는다. 화면은 한 명 자동 선택·중복 후보 선택·30초 무입력 초기화를 제공한다. 조회만으로 출석은 저장되지 않으며 이용 가능한 결과에 별도의 출석 저장 버튼을 제공한다. 이용 불가 결과는 저장되지 않았음을 안내한다. 확정 응답과 동일 키 과거 결과 재확인은 [#12 출석 계약](kiosk-attendance.md)을 따른다.

### 개인정보·초기화 검증 — #10 3단계

조회 후 후보가 추가되거나 회원 이름·전화번호 등 식별 버전이 바뀌면 다시 조회하도록 거절한다. 발급 batch의 후보 수와 선택 시 최신 후보의 조회 소속을 검사한다. 조회만으로 출석 성공을 표시하지 않으며 등록 기기의 별도 인증 저장과 확정 응답은 [출석 안내](kiosk-attendance.md)를 따른다. 오류·지점 전환·무입력은 대기 요청과 정보 모두 지운다. 입력·저장·검증 상세는 [등록 기기 조회 안내](kiosk-lookups.md)를 따른다. 원격 무료 CPU·운영 준비는 별도 검증 범위다.

### 공통 API 응답 제한

`src/services/apiRequest.ts`는 같은 출처 API의 헤더·본문 읽기에 15초 제한과 화면 취소 전달을 적용한다. 구조화된 서버 오류와 비 JSON 플랫폼 장애를 구분한다. 서비스별 DTO 검증과 업무·권한 오류 분류는 기존 서비스에 남긴다. 자동 재전송·대체 자료 반환 없이 실패하며 저장 훅이 같은 본문·키를 보존한다. [장애·태블릿 검증](operational-validation.md)을 참고한다.

## PWA 사용 방식 확정

사용자 결정으로 태블릿 Chrome 홈 화면에 설치하는 PWA를 구현한다. 지점별 고정 시작 주소·독립 창 설정·공개 설치 정보·아이콘은 [PWA 안내](pwa.md)를 따른다. Vite + React SPA를 유지하고 API 캐시·오프라인 출석 저장은 추가하지 않는다. 실제 태블릿 설치·재실행과 원격 Free 운영 검증은 별도 완료 기준으로 남긴다.

## MAT 공통 디자인

화면의 저장 시각은 `src/domain/dateTime.ts`에서 `Asia/Seoul` 기준 `YYYY년 MM월 DD일 HH:mm:ss`로 표시한다. 날짜를 별도로 보여주는 출석 화면의 시각은 `HH:mm:ss`를 사용한다. 브라우저 시간대와 관계없이 24시간제로 표시하고 밀리초는 생략한다. API·저장 원문과 `<time>`의 `dateTime`은 ISO 값을 유지하며, 회원권 이용기간·등록일 같은 날짜 전용 값과 자유 입력 메모는 변환하지 않는다.

[DESIGN.md](../DESIGN.md)는 화면 디자인 기준이다. `src/styles/shadcn.css`의 중립 역할 토큰과 화면별 업무 배치를 사용하며, 키오스크와 출석 달력의 파란색은 해당 영역에 한정한다. 독립 정적 샘플 `/design-system/`은 합성 데이터만 사용하고 API·인증·저장을 실행하지 않는다. 개발 기능 화면에서 새 탭으로 연다. 실제 태블릿 검증과 앱 다크 모드는 별도다.

### 이전 Wanted Montage 회원 화면 시범 — 이슈 #43 (이력)

사이드바는 기존 NavLink를 유지하며 현재 활성 메뉴는 공식 brand subtle 배경과 brand strong 글자·아이콘을 사용한다. 로고와 기존 지점·계정 조작은 전체 폭 남색 헤더에 배치한다. 메뉴 경로·권한·업무 동작은 유지한다.

`src/main.tsx`의 공식 ThemeProvider와 theme.css는 컴포넌트의 기본 밝은 테마를 제공한다. 기본 전역 배경 변경과 앱 다크 모드는 사용하지 않는다. 회원 목록/등록/수정만 공식 Table·Button·TextField·TextArea를 사용하고 기존 native AdminActionDialog·탭·서비스/훅·저장 보호는 유지한다. 기존 CSS와의 충돌은 `.montage-member-pilot`와 명시한 공식 입력 속성 범위에서만 조정한다. 공개 npm 의존성이므로 GitHub Packages 토큰은 필요하지 않다.

### 이전 앱 전체 공식 Wanted 배경·표면 (이력)

`src/index.css`에서 `src/styles/wanted-theme.css`를 연결해 실제 앱의 페이지·카드·입력·안내/상태·비활성 배경을 공식 Montage 밝은 테마로 일원화한다. 현재 사용자 콘솔 참고 화면을 따라 페이지·사이드바는 흰 배경, 전체 폭 헤더는 #232F3E, 활성 메뉴는 옅은 파란 배경·진한 파란 글자다. 얇은 경계·6px 패널 모서리·그림자 없는 표면을 사용하며 모달 backdrop은 공식 dimmer다. 기존 라우팅·탭·native 모달·업무 API·터치 크기는 유지하고 헤더의 기존 조작 배치와 관리자 제목/여백만 정돈한다. 독립 MAT 미리보기의 기존 light/dark 팔레트와 실제 앱의 공식 배경 적용을 구분한다.
