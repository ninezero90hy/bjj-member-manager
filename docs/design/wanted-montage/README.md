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
