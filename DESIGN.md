# MAT 디자인 시스템

## 제품과 방향

MAT은 다지점 주짓수 도장의 관리자 회원·회원권 업무와 태블릿 출석을 위한 Vite·React·TypeScript 웹 앱이다. 관리자는 표·검색·입력 폼을 반복 사용하고, 회원은 키오스크에서 짧은 안내와 큰 숫자 키패드를 사용한다. 명확한 업무 상태와 읽기 쉬운 한국어를 우선한다.

Wanted의 한국어 UI·일관된 색상 역할·타이포·간격 원칙을 참고한 MAT 독립 시스템이다. 첨부 `Wanted Design System (Community)`의 개별 토큰을 추출하거나 Figma와 픽셀 단위 일치를 보장하지 않는다. 공식 React 라이브러리를 설치하거나 그 코드를 복사하지 않는다. 참조: [Wanted Montage](https://github.com/wanteddev/montage-web), [공식 React 사용 안내](https://github.com/wanteddev/montage-web/blob/main/packages/wds/README.md).

기존 MAT 초록색과 네비게이션 구조를 유지한다. 기본은 밝은 업무 화면·흰색 표면·얇은 구분선이며, 과도한 그림자·장식·움직임을 사용하지 않는다. 관리자 화면은 정렬된 그리드, 키오스크는 한 단계에 한 행동을 보여준다. 다크 팔레트는 미리보기에서만 비교하며 운영 앱의 다크 모드를 새로 제공하지 않는다.

## 원본과 사용

- `public/design-system/tokens.css`: 역할별 CSS 변수·Pretendard font-face. 모든 실제 값의 원본.
- `public/design-system/components.css`: 버튼·입력·상태·표·키패드의 공통 스타일. 기존 앱의 `.button`·`.status-*`와 새 `.mat-*` 클래스에 같은 규칙을 적용한다.
- `public/design-system/index.html`: 실행 가능한 관리자·키오스크·컴포넌트 가상 미리보기. 개발 서버의 `/design-system/`에서 열린다. API·인증·DB·출석 저장을 호출하지 않는다.
- 앱 연결은 `src/index.css`, 화면별 구조는 기존 `src/App.css`에서 관리한다. 기능·업무 계산·권한·멱등·저장 확인을 디자인 CSS로 대체하지 않는다.

```css
/* 새 패널은 기존 토큰으로 표현한다. */
.example-panel {
  padding: var(--mat-space-6);
  background: var(--mat-surface);
  color: var(--mat-text);
  border: 1px solid var(--mat-border);
  border-radius: var(--mat-radius-panel);
}
```

## 글꼴과 타이포

Pretendard Variable 1.3.9를 `/fonts/pretendard/PretendardVariable.woff2`에서 자체 제공한다. 100~900 굵기, `font-display: swap`, 한국어 시스템 폰트 fallback을 사용한다. 전체 폰트는 약 2MB이며 외부 CDN 요청 없이 제공한다. 최초 다운로드·기기별 렌더링은 실제 태블릿 검증에서 별도 확인한다. 파일·SIL OFL 저작권 고지는 `public/fonts/pretendard/LICENSE.txt`에 함께 보존한다. [Pretendard 원본](https://github.com/orioncactus/pretendard/tree/v1.3.9).

| 역할          | 크기    | 굵기·행간          | 기준                  |
| ------------- | ------- | ------------------ | --------------------- |
| 페이지 제목   | 25~32px | 700 · 1.25         | 기존 반응형 제목 유지 |
| 패널 제목     | 20px    | 600~700 · 1.4~1.5  | 정보 묶음             |
| 본문          | 16px    | 400 · 1.5~1.65     | 안내·입력 설명        |
| 표·버튼·필드  | 14px    | 400 또는 600 · 1.5 | 반복 업무             |
| 보조·배지     | 12px    | 400 또는 600 · 1.5 | 작아도 상태 문구 유지 |
| 키오스크 숫자 | 26~32px | 600 · 기존 배치    | 크고 고정된 숫자      |

날짜·금액·회원 수·키패드에 `font-variant-numeric: tabular-nums`를 사용한다. 코드는 `--mat-font-code`의 시스템 고정폭 글꼴을 사용한다. 한국어 본문에 지나친 음수 자간을 추가하지 않는다.

## 색상

| 역할                    | 밝은 테마                         | 사용                |
| ----------------------- | --------------------------------- | ------------------- |
| 주색 / hover            | `#11795E` / `#0B654E`             | 주 동작·선택·브랜드 |
| 주색 약한 배경          | `#EAF5F0`                         | 선택 행·보조 영역   |
| 본문 / 보조 / 안내      | `#171719` / `#50545C` / `#646B76` | 내용 중요도         |
| 바탕 / 표면 / 약한 표면 | `#F6F7F9` / `#FFFFFF` / `#F2F4F7` | 업무 화면·카드·헤더 |
| 경계 / 강조 경계        | `#D6DAE1` / `#A9B0BC`             | 레이아웃·필드       |
| 성공 / 약한 배경        | `#0B7055` / `#EAF5F0`             | 이용 중·확정 결과   |
| 주의 / 약한 배경        | `#855400` / `#FFF4DC`             | 휴회·확인 필요      |
| 오류 / 약한 배경        | `#B42332` / `#FFF0F1`             | 오류·환불           |
| 정보 / 약한 배경        | `#245DB0` / `#EDF3FF`             | 시작 전·안내        |

색상만으로 상태를 구분하지 않고 `이용 중 / 휴회 / 환불 / 시작 전 / 만료 / 미등록` 문구를 함께 표시한다. 만료·미등록은 중립 색상으로 표현하고 오류로 오인시키지 않는다. 배지·본문·주 버튼의 글자 대비 4.5:1 이상을 검증한다. 비활성 컨트롤·구분선과 모든 상태/사진까지의 전체 접근성 인증은 별도다.

## 간격·레이아웃·테두리

기본 4px, 공통 간격 `4 / 8 / 12 / 16 / 20 / 24 / 32 / 48px`. 행 내부 8~16px, 폼 필드 12~16px, 패널 내부 24px, 큰 영역 32~48px를 사용한다. 기존 페이지의 업무 배치·브레이크포인트를 보존하며 모든 픽셀을 기계적으로 토큰으로 바꾸지 않는다.

모서리는 작은 요소 6px, 필드·버튼 8px, 패널 12px, 상태 배지 pill. 모든 요소를 같은 둥글기로 만들지 않는다. 표는 행 경계·좌측 정렬·가로 스크롤을 유지한다. 이름·입력 레이블·에러 메시지는 축약하지 않는다.

## 공통 컴포넌트 계약

| 구성         | 기존/신규 사용                                                   | 계약                                               |
| ------------ | ---------------------------------------------------------------- | -------------------------------------------------- |
| 주 버튼      | `.button.button-primary` 또는 `.mat-button.mat-button-primary`   | 영역당 주 행동 하나, 관리자 최소 44px              |
| 보조 버튼    | `.button.button-outline` 또는 `.mat-button.mat-button-outline`   | 취소·되돌리기·보조 조회                            |
| 링크 행동    | `.mat-button.mat-button-ghost`                                   | 이동은 실제 anchor, 저장은 button                  |
| 필드         | 실제 label + input/select/textarea                               | 레이블을 placeholder로 대체하지 않음               |
| 오류         | `aria-invalid` + `aria-describedby` + `.form-error`/`.mat-error` | 무엇을 수정할지 문구로 설명                        |
| 상태         | 기존 `StatusBadge` / `.mat-badge-*`                              | 도메인 상태와 문구 유지, 신규 상태 생성 없음       |
| 표           | 실제 caption·th·td                                               | 읽기 순서·헤더·서버 페이지 계약 유지               |
| 키오스크     | 기존 `.keypad`·`.kiosk-card`                                     | 모든 터치 버튼/필드 최소 48px, 숫자 키는 73px 이상 |
| 빈 상태/제목 | 기존 `EmptyState`·`PageHeading`                                  | 조회·권한·오류 안내를 가상 데이터로 대체하지 않음  |

```tsx
<button className="button button-primary" type="submit" disabled={saving}>
  저장
</button>
<label htmlFor="member-name">회원 이름</label>
<input id="member-name" aria-invalid={invalid} aria-describedby="member-name-help" />
<p id="member-name-help" className="form-error">{message}</p>
```

HTML 기본 의미·키보드 focus-visible 3px 표시를 유지한다. 작은 체크박스/라디오는 별도 레이블로 조작하도록 하며 컨트롤 높이 규칙으로 강제 확대하지 않는다. 비활성 이유와 처리 중·저장 확인·미확정 안내는 기존 컴포넌트 동작을 따른다.

## 모션

색상 전환 120ms, 일반 피드백 180ms, ease-out. 움직임은 입력 피드백에 한정한다. `prefers-reduced-motion: reduce`에서 전환과 미리보기의 부드러운 스크롤을 제거한다. 기존 타이머·출석 완료 초기화·로딩 상태는 변경하지 않는다.

## 검증·변경 기록

[검증 기준](docs/validation.md)에 따라 전체 check·전체 E2E를 실행한다. 디자인 E2E는 미리보기의 폰트·대비·검색·테마·키패드와 API 미호출, 실제 관리자/키오스크의 공통 스타일과 모바일 가로 넘침·터치 크기를 확인한다. 에뮬레이션을 실제 태블릿 설치·터치·성능 통과로 기록하지 않는다.

| 날짜       | 결정                                                   | 이유                                                  |
| ---------- | ------------------------------------------------------ | ----------------------------------------------------- |
| 2026-10-07 | Wanted 기반 MAT 독립 토큰과 규칙                       | 사용자가 승인한 design-consultation 방향              |
| 2026-10-07 | 자체 제공 Pretendard·기존 주색·기존 업무 컴포넌트 유지 | 한국어 일관성·외부 폰트 의존 제거·업무 회귀 범위 축소 |
| 2026-10-07 | 미리보기의 다크 비교와 앱 밝은 테마 구분               | 앱 전체 테마 전환은 별도 기능으로 관리                |
