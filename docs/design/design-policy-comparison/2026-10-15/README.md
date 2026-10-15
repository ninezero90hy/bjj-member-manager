# #64 디자인 지침 전후 비교 자료

이 자료는 [이슈 #64](https://github.com/ninezero90hy/bjj-member-manager/issues/64) / [검수용 PR #65](https://github.com/ninezero90hy/bjj-member-manager/pull/65)의 **문서 정책 비교 요약 이미지**다. 실제 앱 화면 캡처·UI 시안·새 자동 검사·전체 WCAG 검증 결과가 아니다. 앱·CSS·토큰 값의 변경은 없다.

- 변경 전: `f528e0d9b5262d32bf60a28e82227bdd196b7f1d`.
- 변경 후: `90f68a3bb2615d8364ed846677bfffa8bf434740`.
- [실제 문서 diff](https://github.com/ninezero90hy/bjj-member-manager/compare/f528e0d9b5262d32bf60a28e82227bdd196b7f1d...90f68a3bb2615d8364ed846677bfffa8bf434740).
- 원문: AGENTS.md, DESIGN.md, docs/agents/code-review.md, docs/validation.md. 상세 규칙의 원본은 DESIGN.md이며 이 자료로 대체하지 않는다.
- `01-system-tokens-effects.png`: 기존 시스템 보존·역할 토큰·새 테마와 장식의 전후 비교.
- `02-state-contrast-validation.png`: 상태 표시·기존 4.5:1 유지 및 대비 조건/예외·검증/리뷰 연결의 전후 비교.

기존에도 상태 문구·4.5:1 기준·포커스·화면 비교·일부 자동 검사가 있었다. 이미지의 변경 후 열은 이를 유지하면서 명확하게 한 내용과 이번 보완을 함께 표시한다. 특정 색상군 전체의 금지나 OpenAI의 보편적 색상 금지로 해석하지 않는다.

2026-10-15에 실제 Git diff를 대조하고 한국어 텍스트·표를 Pillow로 렌더링했다. 프로젝트의 [Pretendard Variable](https://github.com/ninezero90hy/bjj-member-manager/blob/90f68a3bb2615d8364ed846677bfffa8bf434740/public/fonts/pretendard/LICENSE.txt) 글꼴을 로컬 렌더링에 사용했으며 글꼴 파일을 이 폴더에 재배포하지 않는다. 두 PNG는 각각 3200×2500px이며 직접 열어 문구·줄바꿈·잘림을 확인했다. 비교 SHA·이미지 SHA-256·문안은 evidence.json에 기록한다.

이미지 자료는 별도 브랜치 `docs/issue-64-design-policy-comparison`에 보관하며, 검수 대기 중인 지침 PR의 HEAD와 기존 리뷰 증거를 변경하지 않는다. main 병합·배포는 수행하지 않는다.
