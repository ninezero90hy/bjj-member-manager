## Summary

<!-- 관련 이슈 또는 사용자 요청 출처. 변경 이유와 실제 전후 동작을 짧게 적는다. -->

## Evidence

<!-- 검증 기준: docs/validation.md. 규모·위험에 맞게 작성하며 무관한 새 테스트는 요구하지 않는다. -->

- 비교 기준 SHA / 검증한 HEAD와 미커밋 변경:
- 실행한 검사·실제 동작·결과·증거:
- 독립 리뷰 원문 링크 / 검토한 최종 SHA·스냅샷 해시 / GitHub 공식 리뷰 제출 여부(서로 구분):
- 독립 리뷰: 요구사항·기준·최종 diff 전달, Standards / Spec 결과와 수정 후 재검증. 작은 변경에서 간소화했다면 이유:
- 기준 문서 이동·분리가 있으면 이전 항목 → 새 위치·의무/조건/예외의 유지 또는 변경 근거(해당 시):
- 미실행·미확인 범위 및 GitHub CI 링크·상태:

## Merge Danger

- 영향 범위:
- 되돌리기: 코드 revert로 복구되는 범위와 DB·외부 작업의 별도 복구 방법:
- 되돌리기 어려운 변경: 데이터 삭제·결제/환불 실행·외부 발송/시트 쓰기·마이그레이션 유무와 실행 대상. 없으면 없음:

- 병합 조건: GitHub CI 결과와 필수 검사·리뷰 강제 여부를 구분. 보호 설정 미확인/미적용이면 수동 확인 결과와 남은 외부 설정:

<!-- 상세 기준: docs/agents/code-review.md. 승인·보호 설정은 별도이며 템플릿 작성 자체는 병합 차단을 보장하지 않는다. -->

<!-- review-evidence:v1 -->

```json
{
  "version": 1,
  "mode": "full",
  "headSha": "<현재 PR HEAD>",
  "requirements": "<이슈·명세 링크 또는 user-request: 실제 요청>",
  "snapshotSha256": "<최종 리뷰 자료 SHA-256>",
  "reviews": {
    "standards": {
      "url": "<원문 링크>",
      "status": "<실행 상태>",
      "unresolvedRequired": "<남은 필수 지적 수>",
      "disposition": "<처리 결과>"
    },
    "spec": {
      "url": "<원문 링크>",
      "status": "<실행 상태>",
      "unresolvedRequired": "<남은 필수 지적 수>",
      "disposition": "<처리 결과>"
    }
  },
  "validation": { "executed": ["<실제 검사·결과·증거>"], "unverified": "<미확인 범위 또는 없음>" }
}
```

<!-- /review-evidence -->

<!-- 필드·원문 블록·보수적 small 예외: docs/agents/code-review.md#review-evidence-검사-계약. 자리표시자는 검사 실패다. 최종 SHA는 PR 본문·댓글에 기록하고 커밋 파일에 넣지 않는다. -->
