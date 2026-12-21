# MAT 화면 디자인

관리자 로그인, 승인·접근 안내, 도장 현황, 회원, 출석, 기본 설정, 관리자 계정, 가상 관리자 화면 및 업무 모달은 **shadcn/ui Rhea · Neutral**을 기준으로 한다. 기존 Radix 프리미티브와 Vite·React 구성을 유지한다. [공식 Rhea 안내](https://ui.shadcn.com/docs/changelog/2026-05-rhea) · [#314](https://github.com/ninezero90hy/bjj-member-manager/issues/314)

## 관리자 적용 기준

- 참조 버전은 공식 홈페이지 시안의 `shadcn-ui/ui@67cef8fcb94a4223a144e8ed6cbd26169943db7a`다. 버튼·필드·탭·알림은 둥근 16px, 카드와 모달은 최대 24px를 사용한다. 입력은 옅은 중립 회색, 주요 버튼은 중립 검정, 카드와 메뉴는 흰색 표면과 얕은 그림자를 사용한다. [Rhea 스타일 원본](https://github.com/shadcn-ui/ui/blob/67cef8fcb94a4223a144e8ed6cbd26169943db7a/apps/v4/registry/styles/style-rhea.css)
- [관리자 Rhea 스타일](src/styles/admin-rhea.css)은 기존 Radix·native 컴포넌트의 시각값을 관리자 화면과 포털에 적용한다. 화면 폭과 작업 순서, 한국어 Pretendard 글꼴, 관리자 조작 영역 최소 44px, 좁은 화면의 입력 글자 16px를 유지한다. 연한 입력 배경 위의 경계를 구분할 수 있게 중립 선을 유지한다. 대비 높이기 설정에서는 경계를 강화하고, 강제 색상에서는 시스템 색상을 사용한다.
- 상태는 문구와 배지를 함께 표시한다. 오류는 빨간 경계와 입력 아래 메시지로 표시하고 기존 접근성 연결을 사용한다. 키보드 초점에 눈에 띄는 한 겹의 경계를 표시한다. 출석 날짜를 구분하는 달력 색상과 Google SDK가 그리는 로그인 버튼은 기존 동작을 따른다.
- `/design-system/`의 관리자 예시는 가상 자료를 사용한다. 인증과 저장은 실행하지 않는다.

## 키오스크

등록·가상 키오스크와 정적 샘플의 키오스크 예시는 기존 팔레트와 터치 배치를 사용한다. 키오스크 조작 영역은 최소 48px다. 키오스크 연결·조회·출석 규칙은 [요구사항](docs/requirements.md)을 따른다.

## 디자인 이력

[shadcn 이관 기록](docs/design/shadcn-migration/README.md)과 [당시의 Montage·MAT 가이드](https://github.com/ninezero90hy/bjj-member-manager/blob/6ffba40cb93c5934e27734cb8a63861e9701eac0/DESIGN.md)에서 이전 디자인을 확인할 수 있다.
