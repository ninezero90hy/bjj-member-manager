# 스킬의 기존 문서 연결

이 프로젝트는 하나의 Vite·React·TypeScript 애플리케이션이다. 스킬이 도메인 용어·설계 결정·리뷰 기준을 찾을 때 아래 기존 문서를 읽는다.

| 기준                  | 기존 문서                                                                                                |
| --------------------- | -------------------------------------------------------------------------------------------------------- |
| 업무 용어·운영 규칙   | [운영 명세](../requirements.md)                                                                          |
| 구조·API·설계 결정    | [아키텍처](../architecture.md)와 해당 영역에서 연결한 문서                                               |
| 코드·작업 규칙        | [루트 AGENTS.md](../../AGENTS.md), [프런트엔드](../../src/AGENTS.md), [Workers](../../workers/AGENTS.md) |
| 상세 코딩·독립 리뷰   | [코드 리뷰 기준](code-review.md)                                                                         |
| 검사·테스트·결과 보고 | [검증 기준](../validation.md)                                                                            |
| 진행 상태             | [기존 이슈 관리](issue-tracker.md)                                                                       |

Codex의 지침 탐색은 시작 디렉터리와 전역 지침, `AGENTS.override.md` 우선순위 및 크기 제한에 따라 달라진다. 프로젝트 루트부터 시작 디렉터리까지 각 디렉터리에서 `AGENTS.override.md`, `AGENTS.md`, 설정된 `project_doc_fallback_filenames` 순으로 확인하며 디렉터리마다 최대 한 파일의 지침을 적용한다. 아래는 이 저장소 안에서 시작한 예시이며 실제 적용 지침을 확인한다. 루트에서 시작해 `src` 또는 `workers`를 수정할 때는 해당 영역의 AGENTS.md도 직접 읽는다. 기본 크기 제한은 32 KiB이나 지침이 빠진 원인을 제한으로 단정하지 않는다. [OpenAI의 AGENTS.md 탐색 안내](https://learn.chatgpt.com/docs/agent-configuration/agents-md#how-codex-discovers-guidance) (2026-12-09 확인).

| 시작 위치 | 저장소 내 지침 예시                   |
| --------- | ------------------------------------- |
| 루트      | `AGENTS.md`                           |
| `src`     | 루트 `AGENTS.md`, `src/AGENTS.md`     |
| `workers` | 루트 `AGENTS.md`, `workers/AGENTS.md` |

기존 업무 이름과 현재 기능을 존중하고, 스킬의 예시·용어·일반 권고를 근거로 규칙이나 설계를 바꾸지 않는다. 설계 결정과 다른 제안은 해당 결정과 실제 변경의 어려움을 함께 설명한다.

스킬 기본 경로인 `GLOSSARY.md`·`GLOSSARY-MAP.md`·`docs/adr/`가 없어도 위 문서를 기준으로 진행한다. 설치를 이유로 중복 용어집·ADR·코딩 규칙 문서나 모노레포 문서 구조를 만들지 않는다. 새 기록이 필요하면 기존 문서 위치와 역할을 먼저 따르며 [명시적인 구조 분석 원칙](../../AGENTS.md#에이전트-스킬)을 유지한다.
