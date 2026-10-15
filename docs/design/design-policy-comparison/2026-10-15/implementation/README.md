# #64 디자인 지침 실제 UI 전후 비교

실제 React/CSS를 Chrome에서 실행해 캡처한 원본 JPEG 14장입니다. 회원 목록·회원 등록·기간별 출석 요약의 같은 URL 경로, 합성 API, 날짜, 선택, 화면 크기를 비교합니다. 이미지를 합성·보정·재인코딩하지 않았습니다.

- 적용 전 코드: `f528e0d9b5262d32bf60a28e82227bdd196b7f1d`
- 적용 후 코드: `131281f672aa7402a5b8c70ca3417aa0e7755ff8`
- 적용한 지침: [PR #65](https://github.com/ninezero90hy/bjj-member-manager/pull/65)의 `90f68a3bb2615d8364ed846677bfffa8bf434740`
- 원본별 캡처 시각·URL·뷰포트·실제 JPEG 크기·SHA-256: [evidence.json](evidence.json)

| 비교 상태 | 크기 | 적용 전 | 적용 후 |
| --- | --- | --- | --- |
| 회원 목록 / 데스크톱 | 1280×900 | [적용 전](before/members-desktop-1280.jpg) | [적용 후](after/members-desktop-1280.jpg) |
| 회원 등록 / 데스크톱 | 1280×900 | [적용 전](before/registration-desktop-1280.jpg) | [적용 후](after/registration-desktop-1280.jpg) |
| 회원 목록 / 모바일 | 390×844 | [적용 전](before/members-mobile-390.jpg) | [적용 후](after/members-mobile-390.jpg) |
| 회원 등록 / 모바일 | 390×844 | [적용 전](before/registration-mobile-390.jpg) | [적용 후](after/registration-mobile-390.jpg) |
| 출석 요약 / 데스크톱 | 1280×900 | [적용 전](before/attendance-summary-desktop-1280.jpg) | [적용 후](after/attendance-summary-desktop-1280.jpg) |
| 출석 요약 표 포커스 / 데스크톱 | 1280×900 | [적용 전](before/attendance-summary-focus-1280.jpg) | [적용 후](after/attendance-summary-focus-1280.jpg) |
| 출석 요약 표 포커스 / 모바일 전체 페이지 | 390×844 viewport / 390×1487 전체 페이지 JPEG | [적용 전](before/attendance-summary-mobile-390.jpg) | [적용 후](after/attendance-summary-mobile-390.jpg) |

적용 전 7장은 고정 기준 커밋의 별도 소스를 frontend-only Vite로 실행해 다시 캡처했습니다. 격리된 ignored 경로에서 Worker 플러그인을 생략했으며 같은 합성 HTTP 프록시를 사용했습니다. UI 소스와 정적 파일 157개가 기준 커밋의 바이트와 같음을 독립적으로 다시 대조했습니다. 적용 후 6장이 최초 캡처 도우미의 phase 유지 오류로 적용 전 경로에 저장되어 있었으나, 변경하지 않은 JPEG 바이트를 적용 후 경로로 복구하고 적용 전 7장을 재촬영했습니다. 모바일 출석 요약 적용 후 원본은 처음부터 올바른 경로에 있었으며 그대로 보존했습니다. 최종 14장 메타데이터는 phase·소스 SHA·실행 환경·캡처 시각을 명시합니다.

회원 목록은 합성 회원 20명의 초기 검색·필터·스크롤 상태입니다. 등록 폼은 이름 입력에 최초 포커스가 있고, 이름·전화번호·메모는 비어 있으며 등록일은 2026-10-15입니다. 출석 요약은 2026-09-15부터 2026-10-15까지 같은 기간을 조회하고 첫 번째 동명이인 `synthetic-audit-member`의 6개 기록을 선택했습니다. 포커스 비교는 요약 탭에서 Tab 두 번으로 표 영역에 도달한 상태입니다.

입력·날짜·선택 컨트롤의 식별 경계와 포커스, 선택 회원의 Check 표시를 확인할 수 있습니다. 기존 native 경계의 흰 배경 대비는 약 1.289:1, 공식 필드 경계는 약 1.219:1이었습니다. 새로 관측한 `rgba(55, 56, 60, 0.61)` 경계는 흰 표면에 합성하면 약 3.658:1입니다. 기존 필드 포커스의 안쪽 대비는 약 1.918:1이었고 새 `rgb(0, 102, 255)` 포커스는 흰 표면에서 약 4.834:1입니다. 표 영역은 브라우저 기본 `auto 1px`에서 `solid 3px`로 바뀌었고, 선택 회원 Check는 0개에서 1개로 바뀝니다.

`after-observations.json`의 별도 수동 동작 관측은 캡처 뒤 Enter로 두 번째 동명이인 `synthetic-audit-1`의 4개 기록을 선택한 결과입니다. 비교 이미지의 첫 회원 선택 상태와 구분해 evidence.json에 기록했습니다.

모든 이미지에서 빈 화면·로딩 상태가 없고 요청한 상태가 보이는지 직접 열어 확인했습니다. 14장 모두 JPEG SOI/EOI, 예상 픽셀 크기, SHA-256과 로컬 재읽기 일치를 검사했습니다. GitHub 게시 후 원격 blob 재읽기 결과는 별도 게시 검증 기록으로 남깁니다.

합성 API를 사용한 브라우저 렌더링이며 운영 회원 데이터는 포함하지 않습니다. 실제 Google 인증·D1 업무 저장·실물 태블릿 검증, 전체 WCAG 감사·인증의 증거가 아닙니다. 대비 계산은 관측된 RGB/RGBA와 불투명 흰 표면에 한정합니다. 모바일 표의 기존 가로 스크롤은 유지됩니다. 이미지 비교만으로 최종 `npm run check`, 전체 E2E, 수정본 GitHub CI 통과를 주장하지 않으며 해당 결과는 구현 PR의 별도 검증 기록을 확인해야 합니다.
