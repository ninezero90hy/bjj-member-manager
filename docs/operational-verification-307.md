# #307 검증 준비와 운영·격리 결과 집계

[#307 확정 기준](https://github.com/ninezero90hy/bjj-member-manager/issues/307)을 실제 검증과 엑셀에서 같은 방식으로 적용한다. 운영 화면이나 D1을 이 도구에서 자동으로 변경하지 않는다. 운영 검증에서 쓰기가 필요한 경우에는 별도 승인 범위에서 합성 회원과 정상 관리자·키오스크 절차를 사용한다.

## 목록을 준비하고 실행 가능 여부 확인

1. 기존 #307 엑셀의 **현행 재검증** 탭에서 케이스 ID·대상 날짜·조건·기대 결과를 읽는다. 날짜가 지정된 키는 `T004@2026-12-25`처럼 일자를 붙인다. 자정 경계를 확인하는 E001은 12/21~22 범위를 그대로 쓰고 양쪽 날짜의 근거를 확인한다.
2. 실행 전에 대상 운영 Worker의 배포 버전 또는 격리 소스 버전, 각 케이스의 필수 준비 조건과 실제 조작 후 확인할 증거를 입력한다. 상태·날짜·자료는 정상 화면이나 읽기 전용 조회에서 대조하고 출처를 기록한다. 운영 버전 문자열은 같은 배포를 항상 같은 값으로 기록한다.
3. `prepare`가 실행 가능 여부를 나눈다. `미실시` 항목은 조작을 건너뛴다. 정상 절차로 당일 보완할 수 있으면 최신 조회 근거로 다시 준비한다. 실제 날짜가 다른 경우 소급 출석 없이 해당 날짜의 미실시를 보존한다. 전체를 준비할 때 정의가 없는 케이스도 미실시와 이유를 기록한다. 일부만 재검증할 때는 `selected`에 해당 키만 넣는다.

`request.json` 예시다. `scope`는 `operating` 또는 `isolated`이며, 날짜가 없는 케이스는 ID만 사용한다.

```json
{
  "scope": "operating",
  "version": "확인한 운영 배포 커밋",
  "selected": ["W017@2026-12-22"],
  "cases": {
    "W017@2026-12-22": {
      "readiness": {
        "mondayVisits": { "actual": 0, "source": "#307 12/21 운영 D1 읽기 확인" }
      }
    }
  }
}
```

일반 케이스는 각 조건의 `requirements.preparation`과 `requirements.evidence`에 키별 `{"label":"출석 행","expected":0}`처럼 기대값을 넣고, 준비 관찰값은 같은 키를 `readiness`에 담는다. 정책과 문서가 다른 경우 `requirements.policy`에 `basis`, `conflict`, `resolved`를 기록한다. `resolved:false`는 판정 기준 확인 전까지 미실시로 남는다. 판단과 무관하게 이미 관찰한 결과도 근거로 보존할 수 있다.

W017 운영에는 월요일 실제 출석 1건을 필수 준비 조건으로 적용한다. 별도 T004(12/25)에서는 `t004Snapshot`에 `{ "source": "읽기 전용 확인의 근거", "data": { ... } }`를 넣는다. 기대 자료는 기존 주 7일권(12/22~24), 시작 전 추가 구매 0건, 12/22~24에 각각 키오스크 출석 1건(한도 7일과 누적 1·2·3일), 12/25 신규 조작 전 출석 0건이다. `data`에는 `start_date`, `end_date`, `weekly_attendance_days`, `future_advance`, `attendances`를 넣는다. 출석 항목은 `day`, `source`, `weekly_limit`, `week_total`을 가진다. 준비되면 정상 관리자 화면에서 자연 만료 뒤 새 주 3일권을 구매하고 `renewed`(구매 성공), `kioskCode`(`MEMBERSHIP_WEEKLY_LIMIT`), `weekCount`(3), `newRows`(0)를 확인한다.

## 실제 결과 기록

`record`는 준비 결과와 같은 환경·버전의 `evidence.json`을 읽어 시도 기록을 하나 만든다. 실행 전 준비가 부족하거나 필요한 결과가 빠지면 미실시로 기록한다. 필요한 결과 모두를 확인한 뒤에만 기대값과 관찰값을 비교한다. 근거가 없는 화면이나 저장 결과는 `{"unavailable":"D1 조회 실패"}`처럼 사유를 남긴다.

```json
{
  "scope": "operating",
  "version": "확인한 운영 배포 커밋",
  "cases": {}
}
```

`cases`의 각 키 아래에 같은 이름의 필수 근거를 `{"actual":0,"source":"읽기 결과 링크나 식별자 없는 확인 설명"}` 형태로 기록한다. 개인 정보, 로그인 자격 증명, 회원 식별번호는 남기지 않는다. 이미 종료된 날짜는 기존 기록을 읽어 확인하고 소급 실행하지 않는다. 실제 확인 뒤 엑셀 기록만 늦어진 경우 해당 케이스의 확인 근거를 `{"checkedAt":"2026-12-22T12:00:00.000Z","facts":{}}` 형태로 적는다. 준비 후 실제 확인한 시각을 근거와 함께 사용한다. 같은 버전에서 날짜를 가로지르는 케이스는 새 날짜를 다른 케이스 키로 저장한다.

운영과 격리 모두 준비 결과에서 실행 가능으로 표시한 항목만 각각의 정상 절차로 진행한다. 저장소 내부 테스트에서 검증 함수를 연결할 때는 `executeCase(run, row, runCase)`를 사용한다. 준비 조건 미달 시 `runCase`를 호출하지 않는다. 각 후속 검증의 실행자가 대상 케이스의 준비 조건과 관찰 근거를 정의한다. W017·T004·E001에 고정 요건을 제공하고, 다른 케이스는 정의를 제공하기 전까지 자동으로 미실시로 남긴다.

## 엑셀 생성

Artifact Tool이 설치된 런타임의 `node_modules` 경로를 `BJJ_ARTIFACT_NODE_MODULES`로 설정하고 다음 순서로 실행한다. 입력과 출력은 별도 파일로 두고 시도 기록은 이름이 다른 파일에 저장한다.

```sh
npm run xlsx:307 -- catalog source.xlsx catalog.json
npm run verify:307 -- prepare catalog.json request.json plan.json
npm run verify:307 -- record plan.json evidence.json attempts.json
npm run verify:307 -- report catalog.json 운영버전 격리버전 report.json attempts.json
npm run xlsx:307 -- render source.xlsx report.json updated.xlsx
```

여러 `attempts.json`을 마지막 인수에 넣으면 같은 케이스의 재시도와 이전 버전 결과를 보존한다. 엑셀은 원래 검증 시트에 #307 결과 집계, 케이스 판정, 시도 이력 탭을 추가한다. 요약 탭에서 새 집계로 이동할 수 있다. 새 버전에 해당하는 기록이 없으면 그 배포 집계에서 미실시로 보이며, 새 성공은 날짜와 배포 버전이 같은 케이스의 최신 판정에서 한 번만 센다. 현재 날짜별 집계의 운영·격리 열은 서로 다른 결과를 읽는다.

원본 엑셀의 운영 관찰값과 근거는 시도 이력에 보존한다. 보고서 헤더의 버전은 집계 당시 운영 버전이다. 실제 조작에 적용된 배포를 확인한 행만 해당 버전 운영 집계에 포함한다. 원본의 #321 여섯 건은 [개별 운영 검증 결과](https://github.com/ninezero90hy/bjj-member-manager/issues/321#issuecomment-7938737784)의 배포 근거와 연결한다. 배포를 확인하지 못한 이전 행은 시도 이력에 실행 버전 미확인으로 표시한다. 이력에 나타나는 시각은 원본 집계 시각이며, 개별 조작 시각은 원본 관찰값에 남는다.
