# Wanted 공식 Montage 회원 화면 시범 비교 — #43

첫 회원 시범의 기본/상태 비교 56장은 당시 적용본을 기록한다. 사이드바 대표 색상 후속 비교 4장은 문서 마지막에 별도로 기록한다.

기준 화면은 `d7df6a58864411e7af8f37365f7571f397837572`, 적용본은 `feat/43-wanted-montage-pilot` 브랜치다. 공식 `@montage-ui/core` 4.0.2와 transitive engine/theme/icon 4.0.2를 공개 npm에서 사용한다. 패키지명·공개 설치 경로는 [공식 v4.0.2 README](https://github.com/wanteddev/montage-web/blob/v4.0.2/packages/core/README.md)를 확인했다. 기존 3.x GitHub Packages 인증 거절 기록과 구분한다.

모든 자료는 테스트 대역의 가상 회원·관리자이며 실제 계정·회원·외부 문서 저장은 없다. PC는 1280×900, 모바일은 390×844이며 같은 자료·입력·상태·뷰포트·100% 브라우저 배율로 캡처한다. 이미지는 실제 앱을 Playwright로 실행한 결과이며 생성형 목업이 아니다.

## 유지한 구조와 변경

- 기존 회원 상세/회원권 탭·native AdminActionDialog·라우팅·서비스/훅을 유지했다.
- 모달의 열기/닫기·최초/복귀 포커스·초안·미확정 저장 시 닫기 차단·같은 요청 재확인과 기존 업무 API 계약을 유지했다.
- 회원 목록의 Table과 버튼, 등록/수정의 TextField·TextArea·버튼만 공식 컴포넌트로 교체했다. Wanted 기본 파란색·입력 focus ring·컴포넌트 크기·모서리를 비교한다.
- 기본 select·상태 배지·모달 외곽·목록 검색·다른 업무 화면·키오스크는 기존 구현이다. 전체 공식 컴포넌트 전환 완료로 표시하지 않는다.
- 기존 전역 input focus와 공식 wrapper focus ring의 충돌, 브라우저 button border와 TextArea 배치만 시범 영역에서 정리했다. 별도 범용 래퍼나 새로운 상태 모델을 만들지 않았다.

## 기본 화면

### PC

| 화면      | 변경 전                                             | 공식 적용 후                                            |
| --------- | --------------------------------------------------- | ------------------------------------------------------- |
| 회원 목록 | ![변경 전](compare/before-list-normal-1280.png)     | ![공식 적용 후](compare/after-list-normal-1280.png)     |
| 회원 등록 | ![변경 전](compare/before-register-normal-1280.png) | ![공식 적용 후](compare/after-register-normal-1280.png) |
| 회원 수정 | ![변경 전](compare/before-edit-normal-1280.png)     | ![공식 적용 후](compare/after-edit-normal-1280.png)     |

### 모바일

| 화면      | 변경 전                                            | 공식 적용 후                                           |
| --------- | -------------------------------------------------- | ------------------------------------------------------ |
| 회원 목록 | ![변경 전](compare/before-list-normal-390.png)     | ![공식 적용 후](compare/after-list-normal-390.png)     |
| 회원 등록 | ![변경 전](compare/before-register-normal-390.png) | ![공식 적용 후](compare/after-register-normal-390.png) |
| 회원 수정 | ![변경 전](compare/before-edit-normal-390.png)     | ![공식 적용 후](compare/after-edit-normal-390.png)     |

회원 목록은 표와 주/보조 버튼의 공식 기본 스타일을 비교한다. 등록/수정은 입력 크기·focus ring·메모 영역·동작 버튼을 비교하며, 기존 모달 외곽과 탭 배치는 유지한다.

## 상태별 결과

<details>
<summary>PC 주요 상태 비교</summary>

| 상태           | 변경 전                                                  | 공식 적용 후                                                 |
| -------------- | -------------------------------------------------------- | ------------------------------------------------------------ |
| 검색 적용      | ![변경 전](compare/before-list-search-1280.png)          | ![공식 적용 후](compare/after-list-search-1280.png)          |
| 빈 목록        | ![변경 전](compare/before-list-empty-1280.png)           | ![공식 적용 후](compare/after-list-empty-1280.png)           |
| 조회 오류      | ![변경 전](compare/before-list-error-1280.png)           | ![공식 적용 후](compare/after-list-error-1280.png)           |
| 로딩           | ![변경 전](compare/before-list-loading-1280.png)         | ![공식 적용 후](compare/after-list-loading-1280.png)         |
| 등록 입력 거절 | ![변경 전](compare/before-register-invalid-1280.png)     | ![공식 적용 후](compare/after-register-invalid-1280.png)     |
| 등록 저장 중   | ![변경 전](compare/before-register-saving-1280.png)      | ![공식 적용 후](compare/after-register-saving-1280.png)      |
| 등록 미확정    | ![변경 전](compare/before-register-unconfirmed-1280.png) | ![공식 적용 후](compare/after-register-unconfirmed-1280.png) |
| 수정 입력 거절 | ![변경 전](compare/before-edit-invalid-1280.png)         | ![공식 적용 후](compare/after-edit-invalid-1280.png)         |
| 수정 저장 중   | ![변경 전](compare/before-edit-saving-1280.png)          | ![공식 적용 후](compare/after-edit-saving-1280.png)          |
| 수정 미확정    | ![변경 전](compare/before-edit-unconfirmed-1280.png)     | ![공식 적용 후](compare/after-edit-unconfirmed-1280.png)     |

</details>

<details>
<summary>모바일 주요 상태 비교</summary>

| 상태           | 변경 전                                                 | 공식 적용 후                                                |
| -------------- | ------------------------------------------------------- | ----------------------------------------------------------- |
| 검색 적용      | ![변경 전](compare/before-list-search-390.png)          | ![공식 적용 후](compare/after-list-search-390.png)          |
| 빈 목록        | ![변경 전](compare/before-list-empty-390.png)           | ![공식 적용 후](compare/after-list-empty-390.png)           |
| 조회 오류      | ![변경 전](compare/before-list-error-390.png)           | ![공식 적용 후](compare/after-list-error-390.png)           |
| 로딩           | ![변경 전](compare/before-list-loading-390.png)         | ![공식 적용 후](compare/after-list-loading-390.png)         |
| 등록 입력 거절 | ![변경 전](compare/before-register-invalid-390.png)     | ![공식 적용 후](compare/after-register-invalid-390.png)     |
| 등록 저장 중   | ![변경 전](compare/before-register-saving-390.png)      | ![공식 적용 후](compare/after-register-saving-390.png)      |
| 등록 미확정    | ![변경 전](compare/before-register-unconfirmed-390.png) | ![공식 적용 후](compare/after-register-unconfirmed-390.png) |
| 수정 입력 거절 | ![변경 전](compare/before-edit-invalid-390.png)         | ![공식 적용 후](compare/after-edit-invalid-390.png)         |
| 수정 저장 중   | ![변경 전](compare/before-edit-saving-390.png)          | ![공식 적용 후](compare/after-edit-saving-390.png)          |
| 수정 미확정    | ![변경 전](compare/before-edit-unconfirmed-390.png)     | ![공식 적용 후](compare/after-edit-unconfirmed-390.png)     |

</details>

## 긴 메모와 다운로드 크기

별도 리뷰에서 요구된 긴 메모 증거를 보완한다. 12줄의 긴 가상 메모를 PC/모바일에서 동일하게 입력하고, 모달 내부에서 스크롤한 뒤 저장 버튼이 화면 안에 있으며 조작 가능하고 페이지 가로 넘침이 없는지 확인한다.

| 화면           | 변경 전                                            | 공식 적용 후                                           |
| -------------- | -------------------------------------------------- | ------------------------------------------------------ |
| 긴 메모 PC     | ![변경 전](compare/before-edit-long-note-1280.png) | ![공식 적용 후](compare/after-edit-long-note-1280.png) |
| 긴 메모 모바일 | ![변경 전](compare/before-edit-long-note-390.png)  | ![공식 적용 후](compare/after-edit-long-note-390.png)  |

사이드바 색상 후속 변경 전 최초 회원 시범(`f756511`) 프로덕션 빌드의 `dist/client/assets` JS·CSS 합계이며 gzip은 동일한 level 9로 계산했다. 실제 네트워크 전송·기기 로딩 시간·Worker CPU 실측으로 해석하지 않는다. 기존 Pretendard 파일과 외부 폰트 요청 정책은 유지한다.

| 측정          |   변경 전 | 시범 적용 후 |              증가 |
| ------------- | --------: | -----------: | ----------------: |
| JS 원문       | 624,883 B |    809,639 B |         184,756 B |
| JS gzip 합계  | 174,946 B |    228,674 B | 53,728 B (+30.7%) |
| CSS 원문      |  45,294 B |     89,707 B |          44,413 B |
| CSS gzip 합계 |   8,238 B |     14,126 B |           5,888 B |

공식 라이브러리 도입에는 위 다운로드 비용이 있다. 전체 확대 전에 시각적 이점과 실제 태블릿 성능을 함께 판단하며 이번 시범만으로 성능 완료를 표시하지 않는다. npm audit는 기존 Cloudflare 개발 도구 계열 high 4건을 동일하게 보고했고 새 취약 패키지는 없었다. 무관한 도구 업그레이드는 이번 시범에서 하지 않았다.

## 검증과 남은 범위

이전/이후의 상태 캡처 테스트는 같은 가상 자료와 응답을 사용한다. 입력 거절은 수정·닫기가 가능하고, 저장 중·미확정에서는 입력/닫기를 차단하며 Escape로도 모달이 닫히지 않아야 한다. 기존 회귀 테스트는 모달 초안·탭 이동·키보드 포커스·등록/수정 저장·멱등을 확인한다.

공식 컴포넌트 검사는 주 버튼의 기본 파란색, browser border 제거, 실제 공식 field wrapper·44px 이상 조작 표면·focus ring과 native dialog·복귀 포커스를 확인한다. 실제 메모의 접근성 이름을 기준으로 캡처하고 공식 API에 없는 DOM 속성을 가정하지 않는다. 초기 캡처 준비의 상대 import/포트 오류와 메모 선택자·없는 버튼 속성 검사 실패는 수정했다. 첫 전체 E2E의 143건 통과/2건 실패에서 공식 Button의 내부 aria-labelledby가 기존 페이지 이동 이름을 덮어쓰는 문제를 찾아 기존 aria-label을 우선하도록 고쳤다. 환불 테스트는 이전 DOM의 열린 메뉴를 조회한 직후 재조회 DOM으로 교체되어 메뉴가 닫히는 trace가 확인돼, 새 환불 요약을 먼저 기다리는 검증을 추가했다. 환불/탭/모달 제품 코드는 변경하지 않았고 기존 기대값·시간 제한을 완화하지 않았다.

첫 수정본 GitHub CI는 check와 시범 검사를 포함한 E2E 144건이 통과하고 기존 반응형 검사 1건이 실패했다. trace에서 3개 뷰포트의 18회 화면 이동이 성공하며 누적 시간이 단일 테스트의 30초 제한에 걸린 것을 확인했다. 같은 뷰포트·경로·넘침/터치 높이 단언을 화면 크기별 독립 3개 테스트로 나눴으며 기대값·시간 제한·재시도는 유지했다. 별도 Standards/Spec 추가 리뷰도 지적 0건이다. 최종 전체 check·E2E·수정본 CI 결과는 이슈/PR에 기록한다. 실제 Google 계정·외부 시트 쓰기·운영 Worker/D1·실제 태블릿을 검증하지 않았다. 시각적 채택·전체 확장 방향은 사용자의 비교 의견 후 결정하며 #43은 열어 둔다.

## 후속: 사이드바 대표 색상

사용자 요청으로 관리자 메뉴의 활성 상태를 Wanted 기본 파란 배경·흰 글자/아이콘으로 맞춘다. 공식 brand surface/static white 토큰을 사용하고 포커스도 공식 brand 토큰을 따른다. 기존 어두운 사이드바·NavLink·메뉴 경로·모바일 배치·탭·모달은 유지한다. 파란 배경/흰 글자의 대비는 약 4.83:1이다. 이전 캡처는 수정 전 `377833a`의 기존 회원 목록 캡처이며 동일 가상 자료와 뷰포트로 비교한다.

| 화면   | 변경 전                                           | 대표 색상 적용 후                                |
| ------ | ------------------------------------------------- | ------------------------------------------------ |
| PC     | ![변경 전](compare/before-sidebar-brand-1280.png) | ![적용 후](compare/after-sidebar-brand-1280.png) |
| 모바일 | ![변경 전](compare/before-sidebar-brand-390.png)  | ![적용 후](compare/after-sidebar-brand-390.png)  |

활성 메뉴의 aria-current·공식 색상·아이콘 색상·키보드 Enter 탐색·가로 넘침을 PC/모바일에서 검증한다. 이후 전체 적용 방향은 사용자 비교 의견을 따른다.

사이드바 변경 후 최종 로컬 전체 `npm run check`(단위 1,098건·build/lint/type·격리 D1/복원)와 E2E 149건이 통과했다. 별도 Standards/Spec 리뷰 지적은 0건이며, CSS 토큰 연결만으로 해결해 추가 추상화는 하지 않았다. 수정본 GitHub CI는 이슈/PR에서 별도로 확인한다.

## 후속: 앱 전체 Wanted 밝은 배경

사용자 요청으로 페이지/키오스크 바탕은 공식 background neutral secondary, 카드·입력·상단·모달·사이드바는 흰 표면, 약한 영역/상태/비활성 배경은 공식 역할 토큰을 사용한다. 사이드바의 로고·비활성 메뉴는 중립 글자색으로 조정한다. native 메뉴·탭·모달·업무 API·키패드 크기는 유지한다. 자체 버튼/링크에는 brand strong을 사용해 약한 파란 표면 위 글자 대비를 유지하며 공식 컴포넌트와 활성 메뉴는 brand primary를 사용한다.

기준점 `2c3870a`의 실제 앱을 별도 임시 체크아웃에서 같은 테스트 자료/크기/입력으로 캡처했다. 로그인·현황·설정·키오스크는 로컬 가상 미리보기, 회원 목록·등록 모달은 가상 인증/API 응답으로 구분한다. 외부 계정이나 실제 회원·저장은 없다. 공개 MAT 디자인 미리보기는 초기 자체 CSS 비교 자료로 유지한다.

### 전체 배경 비교 1280px

| 화면      | 변경 전                                                | 공식 배경 적용 후                                     |
| --------- | ------------------------------------------------------ | ----------------------------------------------------- |
| 로그인    | ![변경 전](compare/before-surfaces-login-1280.png)     | ![적용 후](compare/after-surfaces-login-1280.png)     |
| 현황      | ![변경 전](compare/before-surfaces-dashboard-1280.png) | ![적용 후](compare/after-surfaces-dashboard-1280.png) |
| 회원 목록 | ![변경 전](compare/before-surfaces-members-1280.png)   | ![적용 후](compare/after-surfaces-members-1280.png)   |
| 등록 모달 | ![변경 전](compare/before-surfaces-register-1280.png)  | ![적용 후](compare/after-surfaces-register-1280.png)  |
| 설정      | ![변경 전](compare/before-surfaces-settings-1280.png)  | ![적용 후](compare/after-surfaces-settings-1280.png)  |
| 키오스크  | ![변경 전](compare/before-surfaces-kiosk-1280.png)     | ![적용 후](compare/after-surfaces-kiosk-1280.png)     |

### 전체 배경 비교 390px

| 화면      | 변경 전                                               | 공식 배경 적용 후                                    |
| --------- | ----------------------------------------------------- | ---------------------------------------------------- |
| 로그인    | ![변경 전](compare/before-surfaces-login-390.png)     | ![적용 후](compare/after-surfaces-login-390.png)     |
| 현황      | ![변경 전](compare/before-surfaces-dashboard-390.png) | ![적용 후](compare/after-surfaces-dashboard-390.png) |
| 회원 목록 | ![변경 전](compare/before-surfaces-members-390.png)   | ![적용 후](compare/after-surfaces-members-390.png)   |
| 등록 모달 | ![변경 전](compare/before-surfaces-register-390.png)  | ![적용 후](compare/after-surfaces-register-390.png)  |
| 설정      | ![변경 전](compare/before-surfaces-settings-390.png)  | ![적용 후](compare/after-surfaces-settings-390.png)  |
| 키오스크  | ![변경 전](compare/before-surfaces-kiosk-390.png)     | ![적용 후](compare/after-surfaces-kiosk-390.png)     |

배경 변경에 따른 기존 디자인 검사의 색상 기대값만 의도한 공식 토큰 값으로 갱신한다. 동작·글자 크기·간격·키보드·터치·저장 보호 단언과 시간 제한·재시도는 유지한다. 관련 검사·전체 check/E2E·별도 리뷰·수정본 CI 결과는 이슈/PR에 기록한다.

전체 배경 변경 후 최종 로컬 check(단위 1,098건·format/lint/type/build·격리 D1/복원)와 E2E 161건 통과, 별도 Standards/Spec 리뷰 지적 0건이다. 기존 변수 경계를 재사용해 추가 구조 정리는 불필요했다. 전체 배경 비교 24장을 더해 비교 PNG는 총 84장이다. 수정본 CI는 이전 커밋 결과와 구분해 이슈/PR에 기록한다.

최종 가독성 확인에서 공식 neutral tertiary 보조 글자를 흰 사이드바에 합성하면 약 3.66:1로 기준 4.5:1보다 낮음을 확인했다. 기존 대비 계산에 RGBA 합성을 반영하고 사이드바 보조 문구를 검사해 수정 전 실패를 재현했다. 공식 neutral secondary로 한 단계 진하게 보완하며 기준·시간 제한을 유지한다.

대비 보완 후 관련 검사 1건과 최종 전체 check·E2E 161건이 다시 통과했다. 추가 Standards/Spec 리뷰 지적은 0건이며 적용 후 캡처 12장을 보완본으로 갱신했다. 앞선 배경 적용 커밋 45d074e의 CI도 단위 1,098건·E2E 161건에 재시도 없이 성공했으며 보완본 CI는 별도로 확인한다.

## 후속: 사용자 콘솔 참고 화면

최신 방향은 사용자 제공 AWS console 느낌의 참고 화면이다. 이전 밝은 Wanted 배경 비교는 당시 결과로 남긴다. 기준 커밋은 `00ee154`이며 기존 적용 후 표면 캡처를 변경 전 자료로 사용한다. 같은 가상 회원·뷰포트·브라우저 조건으로 새 결과를 비교한다. 남색 전체 헤더, 흰 본문·사이드바, 옅은 파란 활성 메뉴, 얇은 경계와 작은 패널 모서리를 적용한다. 기존 지점 선택·메뉴·탭·모달·키패드 기능을 유지하며 운영 API나 실제 회원 자료를 사용하지 않는다.

### 콘솔 비교 1280px

| 화면      | 변경 전                                               | 콘솔 적용 후                                              |
| --------- | ----------------------------------------------------- | --------------------------------------------------------- |
| 로그인    | ![변경 전](compare/before-console-login-1280.png)     | ![콘솔 적용 후](compare/after-console-login-1280.png)     |
| 현황      | ![변경 전](compare/before-console-dashboard-1280.png) | ![콘솔 적용 후](compare/after-console-dashboard-1280.png) |
| 회원 목록 | ![변경 전](compare/before-console-members-1280.png)   | ![콘솔 적용 후](compare/after-console-members-1280.png)   |
| 등록 모달 | ![변경 전](compare/before-console-register-1280.png)  | ![콘솔 적용 후](compare/after-console-register-1280.png)  |
| 설정      | ![변경 전](compare/before-console-settings-1280.png)  | ![콘솔 적용 후](compare/after-console-settings-1280.png)  |
| 키오스크  | ![변경 전](compare/before-console-kiosk-1280.png)     | ![콘솔 적용 후](compare/after-console-kiosk-1280.png)     |

### 콘솔 비교 390px

| 화면      | 변경 전                                              | 콘솔 적용 후                                             |
| --------- | ---------------------------------------------------- | -------------------------------------------------------- |
| 로그인    | ![변경 전](compare/before-console-login-390.png)     | ![콘솔 적용 후](compare/after-console-login-390.png)     |
| 현황      | ![변경 전](compare/before-console-dashboard-390.png) | ![콘솔 적용 후](compare/after-console-dashboard-390.png) |
| 회원 목록 | ![변경 전](compare/before-console-members-390.png)   | ![콘솔 적용 후](compare/after-console-members-390.png)   |
| 등록 모달 | ![변경 전](compare/before-console-register-390.png)  | ![콘솔 적용 후](compare/after-console-register-390.png)  |
| 설정      | ![변경 전](compare/before-console-settings-390.png)  | ![콘솔 적용 후](compare/after-console-settings-390.png)  |
| 키오스크  | ![변경 전](compare/before-console-kiosk-390.png)     | ![콘솔 적용 후](compare/after-console-kiosk-390.png)     |

콘솔 적용의 최종 로컬 `npm run check`는 단위 1,098건·format/Oxlint/AST/type/build·격리 D1/workerd/HTTP·22개 테이블 복원까지 통과했다. 전체 E2E는 161건 통과했으며 PC/모바일 전체 폭 헤더·사이드바 위치·지점 선택 높이와 기존 초안·포커스·탭·모달·저장 보호·키패드를 확인했다. 별도 Standards/Spec 리뷰 지적은 각각 0건이다. 기존 테마·레이아웃 경계로 충분해 추가 구조 정리는 불필요했다. PNG 24장을 추가했고 GitHub CI는 해당 커밋 결과를 이슈/PR에서 별도로 기록한다. 실제 태블릿·운영 배포는 수행하지 않았다. WebStorm 원본 checkout은 변경하지 않았다.

## AI 슬롭 감소와 실제 화면 점검 — #52

기준은 main `3cee0a45f88b5c370c611bb0e55c0b6c6f8117b7`, 변경은 `feat/ai-slop-ui-quality`다. PC 1280×900, 모바일 390×844, 태블릿 768×1024의 Chrome 실제 렌더링을 먼저 캡처하고 같은 경로·자료·입력·선택 상태로 비교했다. 생성 이미지·설치 성공을 디자인 검증으로 대신하지 않았다. 자료는 가상이다. 키오스크 결과는 기존 5초 초기화 전에 캡처했다. 잘못 캡처한 초기화 화면과 잘못 준비한 현황 응답은 정상 비교에서 제외했다.

아래 점검과 캡처는 #52 당시 기록이다. 당시 회원 목록의 내보내기 도구도 비교에 포함됐으며, 이후 2026-10-12 사용자 결정에 따른 [제거 작업 #57](https://github.com/ninezero90hy/bjj-member-manager/issues/57)에서 현재 제공 범위에서 제외한다. 현재 화면의 디자인 기준은 [DESIGN.md](../../../DESIGN.md)를 따른다.

`4194`의 미리보기 조회는 격리된 로컬 Worker/D1의 시드 자료, `4195`의 인증 관리자·등록 기기 화면은 합성 API 응답이다. 합성 관리자 저장은 성공으로 만들지 않았고, 등록 기기의 첫 출석 응답 실패와 수동 재확인의 동일 요청 재생 응답만 재현했다. 운영 인증·운영 저장의 증거가 아니다. 조회 시각 같은 동적 값은 다시 조회한 시각이며 디자인 차이로 평가하지 않았다.

| 점검 흐름                      | 발견 위치·사용자 영향                                                                                    | 변경 또는 유지                                                                                                   |
| ------------------------------ | -------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| 목록 → 검색 → 상세             | 768px 고정 메뉴가 본문을 줄임; 별도 내보내기 도구가 첫 회원을 아래로 밀어냄; 긴 이름 열이 압축될 수 있음 | 1024px 이하 메뉴를 위로 배치, 제목 행동을 묶음, 이름 폭·줄바꿈 확보, 실제 스크롤에 키보드 포커스, 상세 이동 고정 |
| 검색의 빈 상태·오류            | 조회 오류가 저장 재확인 안내를 표시하고 입력 안쪽에만 포커스가 표시됨                                    | 조회 실패 문구와 저장 미확정 문구 구분, 검색 아이콘을 포함한 전체 필드 포커스; 로딩·빈 상태·오류 분리 유지       |
| 회원 등록·수정                 | 등록 제목·본문의 설명 중복, 긴 이름 뒤 전화번호가 분절됨                                                 | 반복 설명 축약, 전체 전화번호를 한 줄로 유지; native dialog·최초/복귀 포커스·Escape·초안 보호 유지               |
| 회원 상세                      | 64px 장식용 아바타와 큰 이름이 상태·기간보다 두드러짐                                                    | 아바타 제거, 이름 24px·긴 이름 줄바꿈; 기존 회원권/회원 정보/출석 탭 유지                                        |
| 구매·연장                      | 메모 옆 결제 select가 약 70px로 늘어남                                                                   | 필드 상단 정렬로 select 44px 유지, 메모 96px 이상·기간 계산·판매 조건·확인 필수 유지                             |
| 휴회·환불                      | 긴 대상 회원 정보가 읽기 어려움                                                                          | 공통 전체 전화번호 표시 적용; 날짜·사유·실제 지급 안내·저장 확인 조건 유지                                       |
| 키오스크 조회·선택·저장·재확인 | 조회 전용 결과의 장식용 체크가 완료를 암시함                                                             | 미리보기 장식 제거; 등록 기기의 저장 전·미확정·수동 재확인 구분과 48px 이상 터치 영역 유지                       |
| 현황·설정                      | 태블릿 본문 폭과 제목 여백, 현황 빈 상태 설명의 반복                                                     | 같은 메뉴·제목 간격 적용, 빈 상태에 회원 목록에서 확인할 수 있는 다음 행동 안내; 설정 탭·API 유지                |

### 같은 조건의 주요 비교

| 화면               | 변경 전                                                            | 변경 후                                                           |
| ------------------ | ------------------------------------------------------------------ | ----------------------------------------------------------------- |
| 태블릿 회원 목록   | ![변경 전](compare/ai-slop-before-16-auth-members-768.jpg)         | ![변경 후](compare/ai-slop-after-16-auth-members-768.jpg)         |
| 모바일 회원 목록   | ![변경 전](compare/ai-slop-before-17-auth-members-390.jpg)         | ![변경 후](compare/ai-slop-after-17-auth-members-390.jpg)         |
| 긴 이름·메모 수정  | ![변경 전](compare/ai-slop-before-23-edit-390.jpg)                 | ![변경 후](compare/ai-slop-after-23-edit-390.jpg)                 |
| PC 구매 폼         | ![변경 전](compare/ai-slop-before-25-purchase-1280.jpg)            | ![변경 후](compare/ai-slop-after-25-purchase-1280.jpg)            |
| 조회 전용 키오스크 | ![변경 전](compare/ai-slop-before-14-kiosk-preview-result-768.jpg) | ![변경 후](compare/ai-slop-after-14-kiosk-preview-result-768.jpg) |
| 조회 실패          | ![변경 전](compare/ai-slop-before-40-search-error-768.jpg)         | ![변경 후](compare/ai-slop-after-40-search-error-768.jpg)         |
| 태블릿 현황        | ![변경 전](compare/ai-slop-before-38-auth-dashboard-768.jpg)       | ![변경 후](compare/ai-slop-after-38-auth-dashboard-768.jpg)       |

<details>
<summary>나머지 흐름과 유지한 저장 보호 비교</summary>

| 화면                          | 변경 전                                                              | 변경 후                                                             |
| ----------------------------- | -------------------------------------------------------------------- | ------------------------------------------------------------------- |
| 03-members-768                | ![변경 전](compare/ai-slop-before-03-members-768.jpg)                | ![변경 후](compare/ai-slop-after-03-members-768.jpg)                |
| 04-search-1280                | ![변경 전](compare/ai-slop-before-04-search-1280.jpg)                | ![변경 후](compare/ai-slop-after-04-search-1280.jpg)                |
| 15-auth-members-1280          | ![변경 전](compare/ai-slop-before-15-auth-members-1280.jpg)          | ![변경 후](compare/ai-slop-after-15-auth-members-1280.jpg)          |
| 21-auth-detail-768            | ![변경 전](compare/ai-slop-before-21-auth-detail-768.jpg)            | ![변경 후](compare/ai-slop-after-21-auth-detail-768.jpg)            |
| 24-purchase-390               | ![변경 전](compare/ai-slop-before-24-purchase-390.jpg)               | ![변경 후](compare/ai-slop-after-24-purchase-390.jpg)               |
| 26-pause-1280                 | ![변경 전](compare/ai-slop-before-26-pause-1280.jpg)                 | ![변경 후](compare/ai-slop-after-26-pause-1280.jpg)                 |
| 27-pause-390                  | ![변경 전](compare/ai-slop-before-27-pause-390.jpg)                  | ![변경 후](compare/ai-slop-after-27-pause-390.jpg)                  |
| 28-extension-390              | ![변경 전](compare/ai-slop-before-28-extension-390.jpg)              | ![변경 후](compare/ai-slop-after-28-extension-390.jpg)              |
| 29-refund-390                 | ![변경 전](compare/ai-slop-before-29-refund-390.jpg)                 | ![변경 후](compare/ai-slop-after-29-refund-390.jpg)                 |
| 30-refund-1280                | ![변경 전](compare/ai-slop-before-30-refund-1280.jpg)                | ![변경 후](compare/ai-slop-after-30-refund-1280.jpg)                |
| 31-registered-kiosk-768       | ![변경 전](compare/ai-slop-before-31-registered-kiosk-768.jpg)       | ![변경 후](compare/ai-slop-after-31-registered-kiosk-768.jpg)       |
| 32-registered-candidates-768  | ![변경 전](compare/ai-slop-before-32-registered-candidates-768.jpg)  | ![변경 후](compare/ai-slop-after-32-registered-candidates-768.jpg)  |
| 33-before-attendance-save-768 | ![변경 전](compare/ai-slop-before-33-before-attendance-save-768.jpg) | ![변경 후](compare/ai-slop-after-33-before-attendance-save-768.jpg) |
| 34-attendance-unconfirmed-768 | ![변경 전](compare/ai-slop-before-34-attendance-unconfirmed-768.jpg) | ![변경 후](compare/ai-slop-after-34-attendance-unconfirmed-768.jpg) |
| 35-attendance-reconfirmed-768 | ![변경 전](compare/ai-slop-before-35-attendance-reconfirmed-768.jpg) | ![변경 후](compare/ai-slop-after-35-attendance-reconfirmed-768.jpg) |
| 36-auth-settings-768          | ![변경 전](compare/ai-slop-before-36-auth-settings-768.jpg)          | ![변경 후](compare/ai-slop-after-36-auth-settings-768.jpg)          |
| 39-search-empty-768           | ![변경 전](compare/ai-slop-before-39-search-empty-768.jpg)           | ![변경 후](compare/ai-slop-after-39-search-empty-768.jpg)           |

</details>

### 검증 범위와 한계

새 회귀 검사는 768/390px에서 긴 이름·상세 이동·메뉴 배치·가로 넘침·키보드 좌우 스크롤을 확인하고, 모바일 수정 모달의 전체 전화번호·최초/복귀 포커스와 PC 구매 폼의 select·메모 높이를 확인한다. 기존 전체 E2E의 로딩·조회 오류·저장 미확정·탭·초안·키오스크 계약 검사는 유지한다. 최초 추가 검사에서 End 키를 가로 스크롤로 잘못 기대한 부분은 실제 브라우저의 ArrowRight 동작으로 교정했다. 전체 E2E 첫 실행에서 안내 문구 변경과 맞지 않는 세 검사가 실패했다. 빈 상태의 제목·다음 행동과 조회 실패의 새 문구를 정확히 확인하도록 갱신하고, 오류를 빈 결과로 바꾸지 않는 기존 단언을 유지했다. 테스트 대상·timeout·진단 재시도 설정은 완화하지 않았다.

실기기 태블릿 설치·터치·화면 키보드·가상 키보드 높이·스크린리더 전체·실제 Google·운영 저장·원격 CPU/성능은 미검증이다. 새 브랜드·폰트·색상·디자인 의존성을 추가하지 않았다. 스킬·검사 선정과 제외 근거는 [기존 리뷰 기준](../../agents/code-review.md#ai-슬롭-감소와-검사-선정), 재현 절차는 [기존 검증 기준](../../validation.md#프로젝트-스킬슬롭-검사와-화면-비교)에 둔다. 최종 검사·독립 리뷰 결과는 이슈 #52와 PR의 현재 변경 상태에 연결한다.

1차 정리 검증 결과: `npm run check` 종료 0(단위 테스트 68개 파일·1,197개), 추가 AST/API 회귀 검사 35개 통과, `BJJ_E2E_PORT=5192 CI=1 npm run test:e2e -- --fail-on-flaky-tests` 종료 0(165개 전부 통과, 재시도 통과 없음). 최초 E2E의 세 문구 불일치를 수정한 뒤 포맷·문서 링크·린트·타입 검사와 전체 E2E를 다시 실행했다. `skills/list`는 설치한 두 스킬을 `scope: repo`, `enabled: true`, 발견 오류 없음으로 반환했다. 이 결과는 로컬 검증이며 최종 GitHub CI와 독립 리뷰 원문은 PR의 해당 HEAD 증거로 별도 확인한다.

### 추가 경계 사례: 공백 없는 긴 이름

1차 정리 `7702704`에서 390×844px·합성 회원 `synthetic-wanted-member`의 85자 영문 이름을 추가로 확인했다. 헤더의 flex 자식이 줄어들지 않아 설명이 잘리고 닫기 버튼이 화면 밖으로 밀렸다. 실제 실패 캡처와 같은 E2E 자료·경로·뷰포트의 수정 캡처를 비교한다. 아래 한 쌍의 변경 전 기준은 위의 24쌍과 다르게 1차 정리본이며, 총 비교는 25쌍이다.

헤더의 내용에 `min-width: 0`과 기존 줄바꿈 방식 `overflow-wrap: anywhere`를 적용했다. 리뷰에서 작게 보인 닫기 아이콘은 공통 버튼 padding이 전용 padding을 덮어쓰는 기존 충돌이었다. 닫기 버튼 선택자의 우선순위만 바로잡고 선언된 20px SVG가 줄어들지 않는지도 확인한다. 한국어·영문 이름 모두 전체 값·전화번호·최초/복귀 포커스·가로 넘침 없음·닫기 버튼의 화면 내 접근을 검증한다. 처음 추가한 캡처의 테스트 인자 누락은 수정했고, 실제 UI 단언과 두 사례는 모두 통과했다. 이름 길이 제한·입력 값·모달 닫기 보호는 변경하지 않았다.

| 390×844 변경 전                                                                | 같은 자료의 수정 후                                                             |
| ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------- |
| ![긴 영문 이름의 헤더 넘침](compare/ai-slop-before-edit-unbroken-name-390.png) | ![전체 이름과 닫기 버튼 표시](compare/ai-slop-after-edit-unbroken-name-390.png) |

이 추가 수정 이후의 전체 검사·166개 전체 E2E·독립 리뷰·GitHub CI 결과는 PR #53의 최종 SHA에 연결한다. 이전 165개 통과를 추가 수정의 검증으로 대신하지 않는다.

추가 수정의 로컬 결과: 전체 `check`는 병행 실행 중 기존 증거 CLI 테스트 1건이 5초 제한을 넘겼다. timeout·대상·규칙을 변경하지 않고 E2E 종료 후 해당 파일 31개와 전체 `check` 1,197개·격리 Worker/D1/복원을 다시 실행해 종료 0을 확인했다. 병행 부하가 원인이라는 가설은 미확정이다. 닫기 버튼의 CSS 우선순위 수정 후 포맷·링크·린트·최종 빌드를 다시 확인했고, 전체 strict E2E도 166개 전부 통과(재시도 통과 없음)했다. 최종 두 이름 사례에서 20px 닫기 아이콘·화면 내 버튼·전체 전화번호·최초/복귀 포커스·가로 넘침 없음을 함께 확인했다.

## SPA 조회·전환과 로딩 비교 — #67

기준은 main `2217da2ff72abb0c9f896a4e8a3244bda334702b`, 변경 후는 이번 PR의 로컬 빌드다. Vite SPA와 Wanted Montage를 유지했다. 같은 합성 인증/API·한국 날짜 2026-10-07·100% 배율·동작 감소·응답 보류 후 브라우저 시계 200ms 조건으로 실제 앱을 캡처했다. 화면 크기는 PC 1280×900, 모바일 390×844, 태블릿 viewport 820×1180이며 긴 본문 이미지는 전체 페이지 캡처다. 운영 자료나 생성형 목업은 없다.

같은 지점 메뉴 이동은 **클릭 직전 URL·활성 메뉴·본문을 유지하다 목적 응답과 함께 전환**한다. 따라서 대기 중 전후 이미지의 제목과 URL은 의도적으로 다르다. 이동 대상은 PC·태블릿 메뉴의 밑줄과 공통 로딩바로 구분한다. 모바일은 메뉴를 선택하면 서랍을 즉시 닫고 현재 본문·로딩바를 표시한다. 본문 상단의 기존 여백에는 목적 화면 이름을 잠시 표시해 대상을 구분하고, 헤더 높이와 본문 배치는 유지한다. 모바일 헤더의 완료 시점 경로별 재마운트는 기존 방식이며 모든 DOM이 유지된다고 주장하지 않는다.

| 화면·동작                             | 변경 전                                           | 변경 후                                          |
| ------------------------------------- | ------------------------------------------------- | ------------------------------------------------ |
| PC 회원 → 도장 현황 대기              | ![변경 전](compare/spa-before-dashboard-1280.png) | ![변경 후](compare/spa-after-dashboard-1280.png) |
| PC 도장 현황 → 회원 대기              | ![변경 전](compare/spa-before-members-1280.png)   | ![변경 후](compare/spa-after-members-1280.png)   |
| PC 인증 재확인 대기                   | ![변경 전](compare/spa-before-session-1280.png)   | ![변경 후](compare/spa-after-session-1280.png)   |
| 모바일 회원 → 도장 현황 대기          | ![변경 전](compare/spa-before-dashboard-390.png)  | ![변경 후](compare/spa-after-dashboard-390.png)  |
| 모바일 도장 현황 → 회원 대기          | ![변경 전](compare/spa-before-members-390.png)    | ![변경 후](compare/spa-after-members-390.png)    |
| 모바일 인증 재확인 대기               | ![변경 전](compare/spa-before-session-390.png)    | ![변경 후](compare/spa-after-session-390.png)    |
| 태블릿 viewport 회원 → 도장 현황 대기 | ![변경 전](compare/spa-before-dashboard-820.png)  | ![변경 후](compare/spa-after-dashboard-820.png)  |
| 태블릿 viewport 도장 현황 → 회원 대기 | ![변경 전](compare/spa-before-members-820.png)    | ![변경 후](compare/spa-after-members-820.png)    |
| 태블릿 viewport 인증 재확인 대기      | ![변경 전](compare/spa-before-session-820.png)    | ![변경 후](compare/spa-after-session-820.png)    |

모바일 회원 → 현황 대기의 본문 높이는 변경 전 630→193px, 변경 후 630→630px였다. 태블릿 viewport는 536→211px에서 536→536px가 됐다. 목적 화면 완료 후에는 그 화면의 실제 높이를 따른다. PC는 기존 최소 높이 때문에 모두 780px였지만, 표·집계를 대기 문구로 교체하던 동작을 현재 본문 유지로 바꿨다. 양쪽 모두 전체 경로의 문서 요청은 최초 1개였으므로 문서 새로고침 제거 효과로 설명하지 않는다.

인증 재확인은 일반 메뉴 이동과 다르다. 이전 관리자·지점·회원·전화번호를 즉시 숨기고 비민감 콘솔 프레임과 중립 자리표시를 표시한다. 같은 계정·권한 버전이어도 새로운 인증 범위의 조회를 마친 뒤 표시한다. 오류와 저장 미확정은 기존 안내·조작 잠금을 유지하며 성공/빈 결과로 숨기지 않는다.

### 검색 중 높이와 포커스

종합 점검 중 20명 목록을 검색하면 이전 표를 숨기는 순간 패널이 약 964px 줄어드는 문제가 확인됐다. 아래 변경 전은 초기 기준 main이 아니라 **5단계 완료본 `3c21780`**이며, 같은 20명 합성 자료·입력·뷰포트로 6단계 보완을 비교한다. 이전 회원 정보는 계속 제거하고 직전 결과 영역의 높이 숫자만 보관한다. 응답 완료·오류에는 높이 제한을 해제하며 인증·지점 이탈 시 영역도 해제한다.

| viewport   | 보완 전 준비 → 대기 | 보완 후 준비 → 대기 |
| ---------- | ------------------- | ------------------- |
| PC 1280    | 1,464 → 499px       | 1,464 → 1,464px     |
| 모바일 390 | 1,516 → 551px       | 1,516 → 1,516px     |
| 태블릿 820 | 1,464 → 499px       | 1,464 → 1,464px     |

<details>
<summary>같은 검색 대기의 전체 페이지 비교</summary>

| 화면            | 보완 전                                               | 보완 후                                              |
| --------------- | ----------------------------------------------------- | ---------------------------------------------------- |
| PC              | ![보완 전](compare/spa-before-search-height-1280.png) | ![보완 후](compare/spa-after-search-height-1280.png) |
| 모바일          | ![보완 전](compare/spa-before-search-height-390.png)  | ![보완 후](compare/spa-after-search-height-390.png)  |
| 태블릿 viewport | ![보완 전](compare/spa-before-search-height-820.png)  | ![보완 후](compare/spa-after-search-height-820.png)  |

</details>

높이·스크롤·입력 포커스·이전 표 제거·가로 넘침을 확인하는 세 E2E는 보완 전 실패하고 보완 후 통과했다. 모바일 응답 보류 중 메뉴가 남는 회귀도 새 검사에서 실패를 확인한 뒤 수정했다. 기존 회원 등록/수정 모달의 최초·복귀 포커스·초안과 키오스크 터치 크기 검사는 유지한다. 전체 회귀·독립 리뷰·최종 SHA의 CI 결과는 이슈 #67과 연결된 PR에서 확인한다.

전후 각 21장의 캡처에서 각 viewport의 흐름은 최초 문서 1회·GET API 8회이며 예상 밖 API·외부 요청·브라우저 오류·문서 가로 넘침은 모두 0이었다. 인증 재확인 중 민감 텍스트도 0이었다. 이는 합성 API 화면 관찰이며 API 지연 시간·CLS·원격 CPU의 성능 측정이 아니다. 실제 격리 로컬 Worker/D1 검사는 전체 check/E2E의 통합 흐름과 구분한다. 실제 Google·실기기/화면 키보드·PWA 설치·원격 저장/성능·운영 배포는 이번 검증에 포함하지 않는다.
