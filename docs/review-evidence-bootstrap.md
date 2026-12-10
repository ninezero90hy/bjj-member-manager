# review-evidence 고정 SHA bootstrap 후보

이 문서는 [진단 대상 PR #194](https://github.com/ninezero90hy/bjj-member-manager/pull/194)의 CI 수리를 위한 bootstrap 설계다. 후보 구현·검수와 실제 status 게시·정상 병합 검증은 별도 단계다. 후보 작업에서는 dispatch·trigger·rerun·수동 status/check 게시·merge·보호/실행 정책 변경·운영 동작을 실행하지 않는다. 최종 후보 SHA·tree·base·snapshot·독립 원문·native QA 판정은 해당 작업 보고서와 수리 PR에서 고정한다.

## 실행 대상과 사전 대조

후속 실행 담당은 승인된 보고서의 40자리 후보 SHA를 `S`, 대상 PR 번호를 `N`, 승인된 대상 HEAD를 `H`로 기록한다. 수리 PR 자체와 #194는 각각 다른 `N/H`로 검증한다. 실행 직전에 GET으로 다음을 확인하고 시각·응답·결과를 보존한다.

1. native QA가 정확한 `S`와 현재 snapshot을 승인했는지 확인한다. 변경됐으면 영향 검증·독립 QA를 다시 받는다.
2. `cod98-review-evidence-status` branch tip이 `S`인지 확인한다. 현재 main과 merge-base·base 최신성, 수리 PR HEAD와 tree도 대조한다.
3. `S`의 `.github/workflows/review-evidence.yml`, `scripts/verify-review-evidence.ts`, `scripts/review-evidence/`가 검토한 코드인지 고정 commit API로 확인한다. branch 이름이나 dispatch 입력만으로 승인·불변성이 보장된다고 쓰지 않는다.
4. 대상 `N`이 열린 main PR이고 HEAD가 `H`인지, 본문·두 축 원문·snapshot이 현재 HEAD와 일치하는지 읽기 전용으로 검증한다.
5. 현재 ruleset의 main Active·PR필수·`check`/`review-evidence`·출처15368·최신 base·bypass 빈 목록을 확인한다. 필요한 권한이 없거나 값이 달라졌으면 실행하지 않고 보고한다.

위 확인을 마친 후에만 후속 작업의 승인 범위에서 workflow 파일 `review-evidence.yml`을 ref `cod98-review-evidence-status`와 inputs `approved_sha=S`, `target_pr=N`, `target_head_sha=H`로 dispatch한다. REST의 ref 계약은 branch/tag 이름이며 commit SHA 직접 dispatch를 가정하지 않는다. 이 문서는 실행 허가나 실행 기록이 아니다.

## 실행 중 고정성·실패 중단

workflow는 `github.workflow_sha`를 checkout하고 credentials를 보존하지 않는다. 설치·PR checkout·PR 코드 실행 없이 Node 기본 API로 검증기를 실행한다. CLI는 `GITHUB_SHA = GITHUB_WORKFLOW_SHA = REVIEW_CHECKOUT_SHA = approved_sha`와 정확한 workflow 경로/ref를 확인한다. dispatch는 main 또는 위 수리 branch만 허용하고 승인된 대상 HEAD 하나에만 게시한다. status가 SHA/context를 공유하므로 같은 HEAD의 열린 main PR은 모두 검증하며, 형제 PR 하나라도 증거 실패면 단일 대상 실행도 failure다. 다른 HEAD에는 게시하지 않는다.

게시 전마다 branch ref의 현재 tip=`S`, 대상 HEAD=`H`·열린 상태·main 대상을 다시 확인한다. 이후 증거 parser, 명세·원문 조회, HEAD/base/body 대조, 두 번의 fingerprint 검증, 최종 PR 대조를 같은 HEAD의 모든 대상에 적용한다. 번호로 정렬한 대상 집합도 재조회해 형제 PR 추가·이탈·HEAD/본문/대상 변경을 탐지한다. 같은 HEAD의 pending을 먼저 게시하고 실제 전체 판정만 success/failure로 게시한다. branch·대상·형제 집합 변경이나 API 오류는 성공으로 대체하지 않는다. pending 이후 guard 실패·게시 실패면 pending이 남을 수 있으며 새 코드나 다른 HEAD에 성공을 복사하지 않는다.

검증기는 승인 여부를 인증하는 실행체가 아니다. mutable branch의 workflow 자체가 바뀌면 그 안의 guard도 바뀔 수 있으므로 **외부 사전 대조와 실행의 `head_sha`·`workflow_sha` 대조가 필수**다. 코드 guard만으로 branch 변경자에 대한 불변 보안 경계를 만들었다고 주장하지 않는다. 마지막 GET과 POST 사이의 변경도 완전히 원자적으로 차단하지 못한다. 불일치가 관측되면 후속 게시·머지를 중단하고 해당 run과 status를 기록한다.

## 실제 gate의 기대 결과와 중단 조건

필요 권한은 기존 저장소의 Actions 실행과 `contents/pull-requests/issues: read`, `statuses: write`다. 새 App·외부 실행체·PAT·secret·유료 자원·범용 자격 증명을 추가하지 않는다. PR 자료는 API 데이터로만 읽으며 API URL·redirect·응답 크기·시간 제한을 유지한다.

후속 검증은 run 성공뿐 아니라 정확한 `S`, `N/H`, status의 context·state·작성 출처, 기존 동명 Check Run·suite와 required source 평가, PR의 실제 필수 검사 평가를 대조한다. GitHub는 GITHUB_TOKEN status를 수동 check suite 문제의 대안으로 안내하지만, 동명 check와 status가 있으면 둘 다 통과해야 한다. **기존 check 잔존 또는 출처 인식 때문에 Expected/BLOCKED가 남을 수 있다.** 이 경우 복구 실패로 기록하고 보호 해제·출처 전환·우회·성공값 대필 없이 중단한다. App 경로는 비교 대안일 뿐 설치·출처 전환 승인으로 해석하지 않는다.

실제 정상 머지·실패 증거 차단 검증은 후속 작업 범위에서만 수행한다. 기존 실패를 숨기려는 main 실패 커밋·실제 회원 자료 저장·D1/Worker 동작은 하지 않는다. PR은 자신의 relay name/types를 바꿔 후속 본문 수정 알림을 억제할 수 있다. 따라서 main의 매일 03:17 UTC schedule도 열린 PR 전체를 독립 재검증한다. 이는 즉시 무효화 보장이 아니며 GitHub의 일정 지연·누락·비활성 저장소 중단 조건을 받는다. 장기 고정 SHA에서는 반복 게시로 status API의 SHA/context당 1,000개 상한에 도달할 수 있으며 API 실패로 보고하고 보호를 유지한다.

도입 전 relay는 default branch에 없어 자동으로 publisher를 깨우지 못할 수 있고, 기존 main publisher는 아직 Checks API 경로다. bootstrap과 기존 실행이 시간차로 함께 보일 수 있으므로 각 SHA·API 경로·실행자를 구분한다.

## 복구와 근거

문제가 있으면 후속 실행을 중단하고 API 응답·최종 SHA·각 status/run·검증 로그를 보존한다. 게시된 status 이력과 기존 check는 코드 revert로 지워지지 않는다. 재검증은 승인된 동일 후보에서 현재 증거를 다시 읽어 실제 결과를 게시하는 경로만 허용한다. 코드 rollback은 보호된 main의 일반 PR을 사용하며 기존 main의 suite 문제로 돌아갈 위험도 기록한다. 이 절차는 보호 해제·admin/bypass·main 직접 push·기존 check 삭제 권한을 부여하지 않는다.

- [필수 검사 문제 해결·동명 check/status](https://docs.github.com/en/pull-requests/how-tos/merge-and-close-pull-requests/troubleshooting-required-status-checks)
- [workflow dispatch REST](https://docs.github.com/en/rest/actions/workflows#create-a-workflow-dispatch-event)
- [workflow 선택·트리거](https://docs.github.com/en/actions/concepts/workflows-and-actions/workflows#workflow-triggers)
- [github context의 workflow SHA/ref](https://docs.github.com/en/actions/reference/workflows-and-actions/contexts#github-context)
- [GITHUB_TOKEN의 App installation token](https://docs.github.com/en/actions/concepts/security/github_token)
- [commit status API](https://docs.github.com/en/rest/commits/statuses#create-a-commit-status)

- [schedule의 기본 브랜치·지연·비활성 저장소 조건](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule)
