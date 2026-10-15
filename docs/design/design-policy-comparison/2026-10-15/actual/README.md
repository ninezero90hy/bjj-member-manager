# #64 현재 앱 실제 화면 캡처

[이슈 #64](https://github.com/ninezero90hy/bjj-member-manager/issues/64) / [지침 Draft PR #65](https://github.com/ninezero90hy/bjj-member-manager/pull/65)의 검수용 현재 구현 화면이다. 2026-10-15에 HEAD `90f68a3bb2615d8364ed846677bfffa8bf434740`의 실제 React 컴포넌트·CSS를 Chrome에서 렌더링하고 `cua_repl`로 직접 캡처했다. 원본 JPEG를 수정·합성·크롭하지 않았다.

## 화면과 조건

| 파일 | CSS viewport | 상태 |
| --- | --- | --- |
| 01-members-desktop-1280.jpg | 1280×900 | PC 회원 목록, 합성 회원20명 |
| 02-registration-desktop-1280.jpg | 1280×900 | 실제 회원 등록 모달 열림, 초기 이름 입력 포커스, 저장하지 않음 |
| 03-members-mobile-390.jpg | 390×844 | 모바일 회원 목록의 초기 가로 스크롤 위치. 표 일부 열은 가로 영역 밖에 있음 |
| 04-navigation-mobile-390.jpg | 390×844 | 기존 관리자 메뉴 서랍·현재 메뉴 선택 표시 |
| 05-kiosk-tablet-1024.jpg | 1024×768 | 등록 기기 키오스크의 입력 전 초기 화면, 조회·출석 저장 미실행 |

브라우저 캡처 바이트를 그대로 로컬에 저장하고 각 파일을 열어 확인했다. 빈 화면·로딩·오류 화면이 없고 모달/서랍의 배경 가림은 해당 열린 상태다. JPEG 디코딩·크기·SHA-256도 확인했다. 별도 읽기 전용 점검에서 화면과 상태 설명의 일치를 확인했다. 뷰포트와 캡처 탭을 복원·종료하고 이번 작업의 로컬 서버5196/5197만 종료했다. 사용자의 다른 프로젝트 localhost5173과 WebStorm의 변경 파일은 건드리지 않았다.

## 앱 변경 여부와 검증 한계

비교 기준 `f528e0d9b5262d32bf60a28e82227bdd196b7f1d`부터 HEAD까지 변경은 AGENTS.md·DESIGN.md·docs/agents/code-review.md·docs/validation.md뿐이다. `git diff --quiet <base> <HEAD> -- src public index.html vite.config.ts package.json package-lock.json`은 종료0이다. 이번 지침 PR로 앱·CSS·토큰이 바뀌지 않아 실제 화면의 전후 차이는 없다. 이미지는 현재 구현 화면이며 새 UI 개선이나 운영 반영을 의미하지 않는다.

기존 E2E 서버의 격리 임시 test D1을 준비하고, 로컬 HTTP 프록시에서 합성 관리자/등록기기 세션·가상 회원·회원권 API 응답으로 실제 화면을 표시했다. 실제 Google 로그인·원격/운영 Worker·D1 업무 저장·실물 태블릿·화면 키보드는 검증하지 않았다. 새 대비 측정이나 전체 WCAG 검증을 수행한 자료도 아니다. 등록 저장·회원 조회 입력·출석 저장을 실행하지 않았다. 수정 모달·출석 기록 목록은 이 5장에 포함되지 않는다.

현재 캡처의 URL·시간·상태·비교 SHA·SHA-256은 evidence.json에 보존한다. 폴더는 이미지 자료 브랜치에만 추가하며 지침 PR HEAD·main과 기존 리뷰 증거는 유지한다. 병합·배포는 수행하지 않는다.
