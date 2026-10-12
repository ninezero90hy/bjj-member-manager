---
name: install-anti-slop
description: 이 프로젝트의 anti-slop 검사 선택·갱신을 검토할 때 사용한다. 기존 Oxlint·AST 검사를 유지하고 입력 검증·테스트 경계와 충돌하는 일괄 활성화를 피한다.
license: MIT
---

# MAT의 선택적 anti-slop 유지 관리

이 checkout의 검사에만 적용한다. [UPSTREAM](UPSTREAM.md)의 고정 원문과 기존 docs/agents/code-review.md의 규칙 선정 기록을 읽는다.

1. 현재 Oxlint·AST 설정, 실제 코드와 사용자 요청을 대조한다. 이미 강제되는 규칙을 복제하지 않는다.
2. no-chained-type-assertions는 기존 scripts/check-code-style.ts에 TypeScript Compiler API로 연결돼 있다. npm run lint·check와 기존 CI에서 실행한다. 공식 Oxlint JS plugin 전체를 설치했다고 표시하지 않는다.
3. 갱신할 때 괄호·as·angle-bracket 체인과 const-only 예외의 원문 의미를 유지하고 위반/정상 fixture와 실제 CLI 종료 코드를 확인한다.
4. unknown·typeof 입력 검증, 필요한 테스트 대역·Reflect 사용, Prettier 서식과 충돌하는 규칙을 일괄 활성화하지 않는다. 새 의존성·광범위한 코드 재작성 대신 필요한 기존 검사를 우선 활용한다.
5. 선택·제외한 규칙과 이유, 원문과의 차이, 실행 결과·미확인 범위를 기존 리뷰·검증 문서에 기록한다. 범위 밖의 전역 설정·다른 프로젝트는 변경하지 않는다.
