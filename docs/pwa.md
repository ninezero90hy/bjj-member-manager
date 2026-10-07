# 태블릿 Chrome PWA

2026-10-07 사용자 결정으로 태블릿 Chrome의 홈 화면에 설치해 사용하는 PWA를 구현한다. Vite + React + TypeScript SPA와 Workers/D1 API를 유지한다. 관련 작업은 [#17](https://github.com/ninezero90hy/bjj-member-manager/issues/17)이며 설치 지원과 운영 투입 검증을 구분한다.

## 구현 범위

- `index.html`의 manifest·테마 색상·MAT 아이콘 연결과 192/512px PNG 아이콘. 512px 아이콘은 배경을 채우고 중앙 M을 안전 영역에 두어 maskable 용도로도 제공한다. 원본은 `public/pwa/icon.svg`다.
- `display: standalone`, 세로·가로 방향 허용, 전체 SPA 경로를 포함하는 같은 출처 scope. 기본 시작 화면은 `/kiosk`의 지점 선택이다.
- `/kiosk/:branchSlug`에서 설치하면 해당 지점의 manifest와 고정 id·시작 URL을 사용한다. 예를 들어 수원점의 시작 주소는 `/kiosk/suwon`이다. 화면 이동 시 현재 manifest를 갱신한다. 잘못된 지점이나 관리자 화면은 기본 설정을 사용한다. 설치 정보는 공개 지점 이름만 포함한다.
- `src/config/branches.ts`에서 생성한 공개 manifest를 정적 자산으로 제공한다. `npm run pwa:generate`로 생성하고 `npm run test:pwa`로 설정과 파일의 일치를 확인한다. dev/build 전에 생성하며 check에 일치 검사를 포함한다. 지점 설정 변경 후에는 생성 명령을 실행한 뒤 검증·커밋한다.
- 설치가 인증·기기 등록을 대신하지 않는다. 시작 주소의 지점과 HttpOnly 기기 쿠키를 매 요청 서버에서 확인한다. 설치 URL에 회원 ID·전화번호·코드·선택 토큰을 넣지 않는다.

서비스 워커·업무 응답 캐시·오프라인 출석 큐는 이번 범위에 추가하지 않는다. 인터넷 연결이 없으면 저장 결과를 확인할 수 없고, 복구 후 같은 키로 확인한다. 설치 후에도 현재 서버의 권한·회원권·저장 결과가 기준이다. 자체 설치 버튼·자동 설치 팝업도 추가하지 않는다.

## Chrome 홈 화면 설치

안드로이드 태블릿에서 승인된 같은 HTTPS 출처의 해당 지점 키오스크 주소를 연다. Chrome 메뉴 → 홈 화면에 추가 → 설치 안내를 따른다. 실제 메뉴 문구와 설치 가능 여부는 기기·Chrome 버전에서 확인한다. 개발 검증에는 localhost/127.0.0.1을 사용할 수 있지만 태블릿에서 접속하는 일반 LAN HTTP 주소를 설치 가능한 운영 주소로 판단하지 않는다.

Chrome은 메뉴 설치에 fetch 서비스 워커를 요구하지 않는다. 자동 설치 프롬프트 조건과 메뉴 설치를 혼동하지 않는다. [Chrome 설치 기준](https://developer.chrome.com/blog/update-install-criteria), [설치 안내](https://support.google.com/chrome/answer/9658361?co=GENIE.Platform%3DAndroid&hl=ko), [manifest와 HTTPS 조건](https://developer.mozilla.org/en-US/docs/Web/Progressive_web_apps/Guides/Making_PWAs_installable)을 따른다.

## 검증과 남은 범위

로컬 E2E에서 세 지점의 시작 주소/id·독립 창 설정·manifest JSON MIME·실제 PNG 크기·Chromium의 manifest 파싱 오류 없음·직접 URL/새로고침/지점 전환·기본 설정 복귀를 검사한다. 서비스 워커·Cache Storage가 새로 생기지 않는 것도 확인한다. 기존 조회·출석·오류·같은 키 재시도 검사는 유지한다.

이 검증은 홈 화면에 설치된 실제 앱 창의 검증이 아니다. 실제 태블릿에서는 설치/제거/재설치, 해당 지점으로 홈 아이콘 재실행, 주소창 없는 창, 방향 전환·화면 키보드·터치·5초/30초 초기화, 연결/해제·오프라인·재접속·같은 키 재확인, 앱 재실행 시 서버 기록과 개인정보 초기화를 확인한다. 앱 종료로 메모리의 미확정 키가 사라질 수 있으므로 재실행을 같은 키 재시도로 표시하지 않는다. 당일 새 키 출석은 서버의 하루 한 건 조건을 따른다.

이번 구현으로 원격 배포·실기기 설치·Free CPU/D1 실측을 완료했다고 표시하지 않는다. #17의 남은 운영 증거는 [장애·태블릿 검증 안내](operational-validation.md)를 따른다.
