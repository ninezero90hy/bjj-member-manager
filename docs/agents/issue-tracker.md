# 스킬의 GitHub 이슈 연결

이 프로젝트의 이슈·명세·진행 상태는 [ninezero90hy/bjj-member-manager](https://github.com/ninezero90hy/bjj-member-manager)의 GitHub Issues와 PR에서 관리한다. [로드맵 #1](https://github.com/ninezero90hy/bjj-member-manager/issues/1)과 연결된 작업 이슈를 재사용한다. 별도 로컬 티켓 체계를 만들지 않는다.

요청·명세를 리뷰에 직접 제공한 작업은 이슈가 없다는 이유로 설정을 다시 묻거나 임의 이슈를 만들지 않는다. 실제 diff와 해당 요청을 리뷰 기준으로 사용한다.

관련 이슈 조회에는 기존 `gh` CLI를 사용한다.

```sh
gh issue view <number> --repo ninezero90hy/bjj-member-manager --json number,title,body,labels,comments
```

이슈 생성·수정·완료와 개발 착수는 [프로젝트 작업 지침](../../AGENTS.md#검증과-완료-기준)을 따른다. 스킬 설치·이슈 등록만으로 보류된 개발을 재개하거나 이슈를 닫지 않는다. 다중 행 본문을 작성할 때는 실제 줄바꿈을 보존한 파일과 `--body-file`을 사용한다.

기존 `roadmap`, `status:candidate`, `status:paused` 등 라벨을 유지한다. `triage`의 다섯 역할에 대한 매핑은 아직 정하지 않았으며 이번 연결에서 기본 라벨을 생성·적용하지 않는다. 자동 triage가 필요하면 먼저 기존 라벨과의 매핑을 별도 작업에서 정한다.

**PRs as a request surface: no.** PR은 구현·검증의 검토 수단이며 외부 PR을 자동으로 요구사항 큐에 추가하지 않는다.
