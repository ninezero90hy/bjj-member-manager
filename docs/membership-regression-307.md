# #307 회원권·출석 회귀 검증 대조표

[기준 엑셀 929행](https://github.com/user-attachments/files/36689065/20261222112912-issue-307-seongnam-test-results.xlsx)과 [최신 #307 엑셀](https://github.com/user-attachments/files/36715761/20261222222649-issue-307-automated-and-representative.xlsx)의 #321 구매 6행을 연결했다. 현행 엑셀 검증 범위는 성남점 933행이다. 이 대조표에는 기존 기준의 별도 운영 기록 2행도 이력으로 보존한다. 기준 엑셀 SHA-256은 7958d8bba68c049749cad6161880d3e9d174dece8eb78a95e5176453f4f546e9다. 기대 동작은 [운영 명세](requirements.md), [회원권 사례](membership-admin-cases.md), [출석 관리](admin-attendance.md), [#317 구매 정책](https://github.com/ninezero90hy/bjj-member-manager/issues/317)을 따른다.

npm run test:members는 기존 회원 관리 검사를 마친 뒤 npm run test:members:workbook을 실행한다. 엑셀 검사는 매번 별도 D1에 합성 자료를 만들어 기존 조회 검사의 날짜별 출석 건수에 영향을 주지 않는다. npm run test:membership-purchase-dates는 약속일·결제일·누적 출석을, npm run test:e2e는 관리자·키오스크 상호작용을 확인한다. 운영 결과와 증거는 #307 원본 엑셀에 남긴다. 운영 데이터 정리 행은 합성 자료의 업무 제약과 이력 보존에 연결한다.

[케이스별 CSV](membership-regression-307-cases.csv)에는 원본의 조건·판정과 자동 검사 연결을 함께 기록한다. 실행 통과 여부는 PR에서 해당 커밋의 CI 기록으로 확인한다.

## 시트별 실행 연결

ID 없는 시트의 번호는 헤더 아래 첫 사례를 001로 센다. 격리 전환은 시나리오 ID와 판정 날짜를 함께 사용한다.

| 시트와 행                       | 실행 연결                                                                                                                                                                                                         |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 업무별 케이스 61행              | 아래 업무별 연결                                                                                                                                                                                                  |
| 차단 검증 N001–N161             | [기대 코드](../scripts/membership-regression/rejectionCases.ts) · [verifyRejections](../scripts/membership-regression/verifyRejections.ts). 응답 코드·메시지와 업무 테이블 16개 동등성                            |
| 성남점 운영 출석 O001–O223      | [날짜별 행](../scripts/membership-regression/operationalCases.ts) · [verifyWeeklyTransitions](../scripts/membership-regression/verifyWeeklyTransitions.ts)의 operationalCases. 일자·상품 한도·누적·재시도·저장 행 |
| 성남점 운영 업무 W001–W038      | 아래 날짜별 운영 업무 연결                                                                                                                                                                                        |
| 격리 전환 재현 S001–S056, 216행 | [날짜별 조건](../scripts/membership-regression/legacyCases.ts) · [verifyWeeklyTransitions](../scripts/membership-regression/verifyWeeklyTransitions.ts)의 legacyCases                                             |
| 격리 휴회 환불 L001–L015        | [verifyLifecycle](../scripts/membership-regression/verifyLifecycle.ts)의 시나리오별 L ID. 예약권이 이미 존재하는 경우                                                                                             |
| 격리 재구매 Q001–Q200           | [재구매 조건](../scripts/membership-regression/purchaseCases.ts) · [verifyWeeklyTransitions](../scripts/membership-regression/verifyWeeklyTransitions.ts)의 purchaseCases                                         |
| 격리 자연 만료 E001             | [verifyNaturalExpiry](../scripts/membership-regression/verifyNaturalExpiry.ts)의 12월 21일 종료 횟수권·주 3일·주 7일권. 원본의 과거 두 버전 관찰은 엑셀에 보존                                                    |
| 운영 자연 만료 Z001–Z002        | verifyNaturalExpiry의 12월 22일 종료 5회권. 5→4회와 한국 자정 이후 4회 보존                                                                                                                                       |
| 운영 데이터 정리 C001–C003      | 아래 운영 자료 점검 연결                                                                                                                                                                                          |
| 수원점 운영 점검 U001–U002      | 아래 운영 자료 점검 연결                                                                                                                                                                                          |
| 7→3 운영 재검증 T001–T007       | [날짜별 행](../scripts/membership-regression/operationalCases.ts)의 별도 주 7일권 재검증. 12/22~24 출석, 12/25~27 차단, 12/28 새 주 출석                                                                          |

O166·O167은 12월 27일 이전 상품으로 그 주 첫 출석을 저장한다. O222·O223은 월요일 28일에 새 상품을 등록하고 이번 주 누적 1일을 확인한다. W017의 운영 실패는 월요일 준비 출석 1건이 기대됐으나 실제 0건이었던 기록이다. 월요일 출석을 준비한 흐름과 비워 둔 흐름의 이후 허용·차단을 각각 검증한다.

P04의 원래 엑셀은 10월 7일에 이용기간을 10월 5~6일로 하는 첫 횟수권의 저장 거절을 기대했습니다. #319 기준의 인증 API는 HTTP 200을 반환하고 구매 1건을 저장했습니다. [#321](https://github.com/ninezero90hy/bjj-member-manager/issues/321)에서 마지막 이용일의 오늘 하한을 확정한 뒤 같은 요청을 검증해 HTTP 400과 구매·결제·이용기간 각각 0건을 확인했습니다. 이 하위 조건을 실행하는 테스트는 #321 구현 PR의 `npm run test:membership-purchase-dates`에 있습니다. [P04 구현 및 검증 근거](https://github.com/ninezero90hy/bjj-member-manager/pull/322)

## #321 횟수권 마지막 이용일

[구매 날짜 검사](../scripts/verify-membership-purchase-dates.ts)의 `sessionEndDateCases`에서 케이스 ID별로 확인한다. 기준일은 한국 날짜 2026-12-22다. 12/21 종료는 HTTP 400과 신규 업무 기록 0건을, 12/22 종료는 HTTP 200과 새 구매·결제·이용기간 각 1건을 확인한다. 재구매 시 이전 구매·결제·이용기간과 환불 원본도 대조한다.

| 케이스  | 구매 조건                    | 확인하는 종료일 | 검사 |
| ------- | ---------------------------- | --------------- | ---- |
| 321-F01 | 최초 구매 · 12/20 시작       | 12/21 차단      | 기존 |
| 321-F02 | 최초 구매 · 12/20 시작       | 12/22 허용      | 기존 |
| 321-E01 | 만료 후 재등록 · 12/21 시작  | 12/21 차단      | 추가 |
| 321-E02 | 만료 후 재등록 · 12/21 시작  | 12/22 허용      | 추가 |
| 321-R01 | 환불 후 새 구매 · 12/20 시작 | 12/21 차단      | 기존 |
| 321-R02 | 환불 후 새 구매 · 12/20 시작 | 12/22 허용      | 기존 |

## 업무별 연결

- **회원** · [회원 관리 검사](../scripts/verify-member-management.ts)
- **날짜** · [구매 날짜 검사](../scripts/verify-membership-purchase-dates.ts)
- **일정** · [이용기간 검사](../scripts/verify-membership-schedules.ts)
- **경계** · [회원권 경계 검사](../scripts/verify-membership-boundaries.ts)
- **휴회** · [휴회 검사](../scripts/verify-membership-pauses.ts)와 [휴회 중 환불 검사](../scripts/verify-refund-pause-resolutions.ts)
- **키오스크** · [출석](../scripts/verify-kiosk-attendance.ts), [조회·선택](../scripts/verify-kiosk-lookups.ts), [기기](../scripts/verify-kiosk-devices.ts)
- **관리자 출석** · [관리자 출석 검사](../scripts/verify-admin-attendance.ts)
- **UI** · [회원](../tests/e2e/member-management.spec.ts), [키오스크](../tests/e2e/kiosk-lookups.spec.ts), [관리자 출석](../tests/e2e/admin-attendance.spec.ts), [출석 조회](../tests/e2e/attendance-summary.spec.ts)
- **단위** · [달력](../src/domain/membership.test.ts), [구매](../src/domain/membershipPurchaseInput.test.ts), [횟수 조정](../src/domain/membershipSessionAdjustment.test.ts), [휴회](../src/domain/membershipPause.test.ts), [휴회 처리](../src/domain/membershipPauseResolution.test.ts)

| ID  | 업무                                        | 실행 조건 또는 검사 이름                                                                                                                                    |
| --- | ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P01 | 첫 구매 · 개월권                            | 날짜의 첫 구매 약속일·등록일·실제 결제일, UI #317 처음 구매할 개월권                                                                                        |
| P02 | 첫 구매 · 개월권                            | 달력 단위의 월말·윤년·연초, 회원 verifyMembershipPurchases의 달력 명세 저장 순회                                                                            |
| P03 | 첫 구매 · 개월권                            | 날짜의 시작·종료 직접 입력, UI #317 처음 구매할 개월권 사유 표시, N026–N028                                                                                 |
| P04 | 첫 구매 · 횟수권                            | verifyRejections의 P04 과거·오늘·미래 시작 및 시작일보다 이른 종료일, N025. 지난 마지막 이용일은 위 #321 검증 참조                                          |
| P05 | 첫 구매 · 횟수권                            | 회원 verifyTypedMembershipPurchases의 총·초기 잔여와 이관 0, 구매 단위 범위, UI 상품 약정과 횟수권 초기 잔여, N029–N030                                     |
| P06 | 구매 가능 여부 · 공통                       | N001–N014·N132, UI #319의 시작 전·이용 중 양 상품 및 #307 횟수권의 휴회 조건                                                                                |
| P07 | 구매 가능 여부 · 공통                       | 회원 verifyMembershipPurchases 첫 구매·verifyPurchaseCancellation 재등록·verifyExpiredMembershipPurchases 만료, 날짜 환불 뒤 구매, N015                     |
| P08 | 자연 만료 후 재등록 · 개월↔횟수·동일 유형   | 회원 verifyExpiredMembershipPurchases, Q001–Q200 자연 만료, N031, UI 개월권 재구매에서 이전 날짜가 바뀌면                                                   |
| P09 | 실제 소진 후 재등록 · 횟수→횟수             | 회원 verifySessionAdjustments와 키오스크 verifyTypedAttendance 실제 소진, N032, UI #307 횟수권의 실제 소진 하한                                             |
| P10 | 실제 소진 후 재등록 · 횟수→개월             | 키오스크 verifyTypedAttendance의 마지막 출석과 관리자 소진 이후 개월권 전환 및 중복                                                                         |
| P11 | 이관 초기 0·잔여 날짜 만료 · 횟수→개월·횟수 | 회원 verifyExpiredMembershipPurchases·verifyTypedMembershipPurchases, W031, N009–N010, Z001–Z002                                                            |
| P12 | 기간 겹침 · 공통                            | 회원 verifyPurchaseCancellation, 날짜의 환불 뒤 가입·미환불 기간, N031·N050, 일정 orderedMember 앞뒤 경계                                                   |
| P13 | 환불 뒤 새 구매 · 개월↔횟수·동일 유형       | 날짜 sam·unused 환불 뒤 요청, 회원 verifyExpiredMembershipPurchases, 키오스크 verifyRefundAttendanceMatrix                                                  |
| P14 | 판매·동시성 · 공통                          | N016–N023·N156, 회원 verifyProducts·verifyMembershipPurchases, UI 상품 통신 오류·회원권 구매의 불명확한 응답·#218 KST 자정                                  |
| P15 | 구매 취소 · 공통                            | 회원 verifyPurchaseCancellation 첫 구매·원본·감사, UI 구매 기록 취소는 미수납 확인, N087–N089                                                               |
| P16 | 구매 취소 · 공통                            | 회원 verifyPurchaseCancellation 후속·경합, UI 같은 기간에 연장 구매·첫 구매 뒤 이용기간 변경·#226, N090–N093·N133                                           |
| P17 | 취소 후 같은 날짜 · 공통                    | 회원 verifyPurchaseCancellation, [구매 이력 경계](../scripts/verify-purchase-history-boundaries.ts), N157                                                   |
| A01 | 기간 변경 · 개월권                          | 날짜의 미사용 시작일 저장, UI #317 미래 시작일을 앞당겨                                                                                                     |
| A02 | 기간 변경 · 개월권                          | 날짜 수납·휴회·출석 전제, N037–N043·N051, 일정 기존 후속 일정                                                                                               |
| A03 | 기간 변경 · 개월권                          | 날짜의 정정 이력, UI #317 미래 시작일을 앞당겨의 수동 종료와 두 날짜 되돌리기                                                                               |
| A04 | 기간 변경 · 개월권                          | 일정 단축·연장·겹침, 날짜 기간 조정, N044–N045·N127                                                                                                         |
| A05 | 기간 변경 · 개월권                          | 일정 orderedMember·occupiedMember, N127·N130–N132                                                                                                           |
| A06 | 기간 변경 · 개월권(기존 예약권)             | 일정 orderedMember 순서 경계, N122–N124, UI #307 달력                                                                                                       |
| A07 | 기간 변경 · 개월권(기존 예약권)             | 일정 validDates, N124, UI #307 달력과 #307 새 시작일이 없으면                                                                                               |
| A08 | 기간 변경 · 개월권(기존 예약권)             | 일정 휴회 후 보호일·재계산, N125, UI #307 새 시작일이 없으면                                                                                                |
| A09 | 기간 변경 · 개월권(기존 예약권)             | 일정 A09의 실제 KST 자정 직전 허용·직후 거절, N019·N049·N126, UI #307 이용 시작 및 다른 관리자 저장 이후 재조회                                             |
| A10 | 기간 변경 · 횟수권                          | 일정 횟수권 연장, N045–N047, UI #307 횟수권                                                                                                                 |
| A11 | 기간 변경 · 횟수권                          | N033–N036·N039·N051·N135·N137, UI #307 횟수권                                                                                                               |
| A12 | 기간 변경 · 공통                            | N048–N050·N127, 일정과 날짜의 저장·이력                                                                                                                     |
| R01 | 남은 횟수 조정 · 횟수권                     | 회원 verifySessionAdjustments, 횟수 조정 단위, UI 최종 잔여·현재 횟수권의 명목 초과, N058–N062                                                              |
| R02 | 남은 횟수 조정 · 횟수권                     | verifyRejections의 R02 시작 전 양수 저장과 감사·원본, N053의 0회 거절, UI 이용 시작 전 0회 인라인 안내                                                      |
| R03 | 남은 횟수 조정 · 횟수권                     | 회원 verifySessionAdjustments, 키오스크 verifyLastSessionSameKey·verifyAdjustedAttendance, N054·N063                                                        |
| R04 | 남은 횟수 조정 · 공통                       | N052·N054–N057·N064·N134·N136, UI 개월권의 다른 처리 메뉴·#307 횟수권                                                                                       |
| H01 | 휴회 등록 · 개월권                          | 휴회 verifyMembershipPauses, 휴회 단위, L001–L003·W008–W011                                                                                                 |
| H02 | 휴회 등록 · 개월권                          | N069–N074·N128–N129, 휴회 verifyMembershipPauses                                                                                                            |
| H03 | 휴회 등록 · 공통                            | N065–N068·N075·N138, [업무 자격](../scripts/verify-membership-eligibility.ts), [탈퇴](../scripts/verify-withdrawn-membership.ts)                            |
| H04 | 휴회 중·예약 중 · 공통                      | N011–N014·N040–N041·N114–N115·N134–N137, L001–L003·W008–W009·W022·W026                                                                                      |
| H05 | 휴회 일정 이동 · 개월권(기존 예약권)        | 일정의 replayMember·orderedMember 일정 이동 및 원구매, L001–L003                                                                                            |
| H06 | 휴회 취소·복귀 · 개월권                     | 휴회 verifyPauseResolutions, 휴회 처리 단위, L004–L006·N076–N079                                                                                            |
| H07 | 휴회 취소·복귀 · 공통                       | 휴회 verifyPauseResolutions 경합, 경계의 중복·출석, verifyRefundPauseResolutions, N076–N079·N149                                                            |
| H08 | 과거 횟수권 휴회 · 횟수권                   | 키오스크 verifyTypedAttendance의 과거 횟수권 휴회와 마지막 차감                                                                                             |
| F01 | 환불 · 공통                                 | 회원 verifyMembershipRefunds, N080–N086·N092·N161, L009–L012·W023                                                                                           |
| F02 | 환불 · 공통                                 | verifyRefundPauseResolutions의 예약·첫날·중간·마지막·종료, L013–L015                                                                                        |
| F03 | 환불 · 공통                                 | 회원 verifyMembershipRefunds 시각·원본, 날짜 수납일·출석 보존, L009–L015                                                                                    |
| F04 | 환불·새 주 · 개월권                         | Q001–Q200·T001–T007, 자연 만료·환불 후 첫 출석 및 월요일                                                                                                    |
| D01 | 실제 결제일 · 개월·횟수                     | 날짜 record와 횟수권 결제, UI #317 처음 구매할 개월권, N020–N022                                                                                            |
| D02 | 결제일 정정 · 공통                          | 날짜 paymentChange와 미확인 자료·재정정, UI #317 결제 목록에서 미확인 결제일, N094·N096–N099                                                                |
| D03 | 결제일 정정 · 공통                          | 날짜 refunded·sameDay의 원기록, 회원 verifyPurchaseCancellation, N095·N158                                                                                  |
| D04 | 결제일 정정 · 공통                          | 날짜의 다른 처리 관리자·정정 경합, N097·N152·N159–N160                                                                                                      |
| K01 | 출석 기본 자격 · 개월·횟수                  | N100–N119·N130–N131·N138·N140, E001·W005·W019·W036                                                                                                          |
| K02 | 주 출석 · 개월권                            | N120–N121·O001–O223, 키오스크 verifyAttendanceStorage                                                                                                       |
| K03 | 주 출석 전환 · 개월권                       | S001–S056·O001–O223·Q001–Q200의 날짜·양방향·누적                                                                                                            |
| K04 | 주 출석 특수 경계 · 개월권                  | S001–S056 중 연말·연초, L003·L009–L015·W023·W036·W038                                                                                                       |
| K05 | 차감·종료 · 횟수권                          | 키오스크 verifyLastSessionSameKey·verifyTypedAttendance·verifyAdjustedAttendance, W005–W006·N110–N113                                                       |
| K06 | 키오스크 선택 · 공통                        | 키오스크 verifyKioskLookups·verifyKioskSelections·verifyKioskPrivacy, UI 후보 선택 및 미노출                                                                |
| K07 | 키오스크 저장 경합 · 공통                   | 키오스크 verifyFixedKioskAttendanceDay·verifyAttendanceConcurrency, 관리자 verifyAdminAttendanceBoundaries, UI 같은 요청으로 다시 확인, N145                |
| K08 | 키오스크 거절 · 공통                        | 키오스크 verifyDeviceBoundaries·verifyDeviceCredentials, UI 키오스크 저장 거절·재확인                                                                       |
| K09 | 관리자 출석 · 공통                          | 관리자 verifyAdminAttendanceWrites·verifyAdminAttendanceHttp, UI 관리자 시각 정정과 신규 수동 출석 제한, N139–N144                                          |
| K10 | 관리자 출석 · 공통                          | 관리자 verifyAdminAttendanceBoundaries, UI 탈퇴·권한 회수·충돌, N139·N144·N153                                                                              |
| I01 | 이력·표시 · 공통                            | 회원 verifyMemberHistory·verifyMembershipCompensations·verifyPurchaseCancellation, UI #289 기존 보상 이력·#259 이력 기준·인증 상세에서 현재·이전 기간       |
| I02 | 이력·표시 · 공통                            | [회원 이력 경계](../scripts/verify-member-history-boundaries.ts), 회원 verifyMemberSearch·verifyMemberEditDuplicates, UI 상세 이력의 권한 회수 및 선택 복원 |

## 날짜별 운영 업무 연결

현행 사례는 [verifyCurrentLifecycle](../scripts/membership-regression/verifyCurrentLifecycle.ts), 시작·차감 및 이관 0회는 [verifyNaturalStart](../scripts/membership-regression/verifyNaturalExpiry.ts), 옛 일정은 verifyLifecycle에서 실행한다.

| ID   | 사례                                | 실행 조건 또는 검사 이름                                                        |
| ---- | ----------------------------------- | ------------------------------------------------------------------------------- |
| W001 | 휴회 취소                           | 현행 예약 취소 / L004                                                           |
| W002 | 휴회 첫날 조기 복귀                 | 현행 첫날 조기 복귀 / L005                                                      |
| W003 | 전환 전 환불                        | L009의 전환 전 환불 유지                                                        |
| W004 | 휴회 예약 후 환불                   | L013 / 예약의 환불 해소                                                         |
| W005 | 새 횟수권 첫 출석                   | verifyNaturalStart 최초 출석의 D1 잔여                                          |
| W006 | 새 횟수권 당일 두 번째 출석         | verifyNaturalStart 재시도 뒤 D1 한 행 / verifyAttendanceStorage                 |
| W007 | 12/21 종료 실제 경계                | E001 직전·직후                                                                  |
| W008 | 양방향 자연 휴회                    | L001–L002 및 현행 양방향 자연 휴회                                              |
| W009 | 주간 경계용 하루 휴회               | L003 및 현행 주간 경계용 하루 휴회                                              |
| W010 | 중간 복귀 사례                      | L006 및 현행 중간 조기 복귀                                                     |
| W011 | 중간 환불 사례                      | L015의 등록과 첫날 차단                                                         |
| W012 | 두 권 사이에 걸치는 신청            | N128–N129 / L007                                                                |
| W013 | 출석일을 휴회에 포함                | N074 / L007                                                                     |
| W014 | 휴회 예약 이후 일반 변경            | N011–N014·N040·N069 / L008                                                      |
| W015 | 휴회 첫날 환불                      | L014 / verifyRefundPauseResolutions                                             |
| W016 | 휴회 중 키오스크 거절               | N114 / UI 키오스크의 휴회 안내와 저장 거절                                      |
| W017 | 기존 월요일 사례 7→3 p3의 준비 출석 | operationalCases 7→3 p3의 월요일 준비 있음·없음                                 |
| W018 | 최신 배포 후 확인                   | O001–O223 / UI #319 추가 구매 차단 / 날짜의 실제 결제일                         |
| W019 | 개월권과 횟수권                     | verifyNaturalStart의 시작 전 거절과 시작 후 성공                                |
| W020 | 취소했던 휴회                       | L004 및 현행 예약 취소                                                          |
| W021 | 중간 조기 복귀                      | L006 및 현행 중간 조기 복귀                                                     |
| W022 | 진행 상태의 제약                    | N013–N014·N041·N070 / L008                                                      |
| W023 | 공백 기간에 환불                    | 현행 만료 후 미래 시작과 환불                                                   |
| W024 | 종료된 휴회 예약 날짜               | L013의 차단 유지                                                                |
| W025 | 휴회 중간 환불                      | L015 / verifyRefundPauseResolutions                                             |
| W026 | 자연 휴회 양방향 종료               | 현행 자연 휴회의 이전 한도와 추가 구매 거절                                     |
| W027 | 첫날 복귀 사례 전환                 | 현행 첫날 조기 복귀의 12/24 새 권과 출석                                        |
| W028 | 전환 전 환불 및 공백 환불           | L009 / 현행 만료 후 미래 시작과 환불                                            |
| W029 | 전환 당일 환불                      | 현행 새 권의 환불과 출석 보존 24                                                |
| W030 | 전환 다음 날 환불 준비              | 현행 새 권의 환불과 출석 보존 25의 24일 최초 출석                               |
| W031 | 계약 마지막 이용일이 지난 이관 0회  | verifyNaturalStart의 이관 0회 종료일·다음 날 조회, 각각의 거절 사유와 잔여 보존 |
| W032 | 예약 취소 후 전환                   | 현행 예약 취소의 12/25 새 권과 한도                                             |
| W033 | 전환 다음 날 환불 및 재등록         | 현행 새 권의 환불과 출석 보존 25의 당일 재구매                                  |
| W034 | 양방향 자연 종료·중간 복귀 뒤 전환  | 현행 자연 휴회·중간 복귀의 12/26 새 권                                          |
| W035 | 주간 경계용 휴회                    | 현행 주간 경계용 하루 휴회의 12/26 차단                                         |
| W036 | 주말 자연 종료 뒤 날짜 공백         | 현행 자연 만료 뒤 2월 시작 공백                                                 |
| W037 | 주간 경계용 휴회 종료               | 현행 주간 경계용 하루 휴회의 12/27 이전권                                       |
| W038 | 휴회 마감 및 새 주                  | 현행 주간 경계용 하루 휴회의 12/28 새 권 / O222–O223                            |

## 운영 자료 점검 연결

| ID   | 업무 제약                                   | 합성 검증                                                                                     |
| ---- | ------------------------------------------- | --------------------------------------------------------------------------------------------- |
| C001 | 활성 기간 추가 구매 차단과 기존 출석 보존   | N001–N014의 거절 전후 비교, operationalCases의 이전·새 출석                                   |
| C002 | 현재 일정·이전 출석 보존, 종료 전 구매 차단 | operationalCases의 현행 날짜, UI #319, N001                                                   |
| C003 | 구매·결제 원본 조회와 예정된 최초권 처리    | verifyNaturalStart의 C003 시작일 정정 전후 출석 및 원구매·결제, UI #317 최초 구매·시작일 정정 |
| U001 | 지점별 중복·이용기간·휴회·소진 조건         | 회원 verifyMemberEditDuplicates·verifyMemberSearch, P12·H02·K05·N146–N153                     |
| U002 | 현재권·출석 보존 및 추가 구매 차단          | N001–N014, UI #319, T001–T007                                                                 |
