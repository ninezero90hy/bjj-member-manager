# anti-slop 출처

- 원본: [dmmulroy/anti-slop](https://github.com/dmmulroy/anti-slop/tree/c44ef22ca116d0ba62a3ff663a0bd13a3f3fa40b)
- 사용한 커밋: `c44ef22ca116d0ba62a3ff663a0bd13a3f3fa40b`, package 표시 0.1.2(원문은 private/vendored 방식).
- 라이선스: [MIT 원문](LICENSE).
- 변경하지 않은 설치 스킬: [upstream-SKILL.txt](references/upstream-SKILL.txt).
- 선택 규칙 원문: [no-chained-type-assertions](references/upstream-no-chained-type-assertions.txt).

설치 스킬은 이 프로젝트의 유지 관리 절차로 축약했다. 원문의 전체 generic plugin·Effect plugin·의존성 설치와 모든 규칙 활성화는 수행하지 않는다. 선택한 체인 단언 판정은 ESTree/Oxlint JS plugin 대신 기존 TypeScript AST 검사에 이식했고, 원문의 const-only 예외와 괄호 처리 의미를 유지한다. 한국어 진단·프로젝트 CLI 종료 코드·fixture로 연결하며 추가 npm 의존성은 없다. 원문 전체 스킬 묶음은 설치하지 않는다.
