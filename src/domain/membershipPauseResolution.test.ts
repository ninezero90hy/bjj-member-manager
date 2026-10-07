import { expect, it } from 'vitest'
import { planPauseResolution } from './membership'
import { parseMembershipPauseResolution } from './membershipPauseResolution'
const period = { startDate: '2026-10-01', endDate: '2026-12-10', status: 'active' as const }
const pause = {
  requestedStartDate: '2026-11-10',
  requestedEndDate: '2026-11-12',
  actualStartDate: '2026-11-10',
  actualEndDate: '2026-11-12',
  grantedDays: 3,
  recoveredDays: 0,
  status: 'registered' as const,
  registeredPurchaseCount: 2,
  currentPurchaseCount: 2,
}
it('직접 연장 후 취소는 현재 마지막 이용일에서 3일만 회수하고 원종료일로 복원하지 않는다', () =>
  expect(planPauseResolution(period, pause, '2026-11-09', 'cancel')).toMatchObject({
    afterEndDate: '2026-12-07',
    recoveredDays: 3,
    actualStartDate: null,
    actualEndDate: null,
    status: 'cancelled',
  }))
it.each([
  ['2026-11-10', 3, '2026-12-07', null, null],
  ['2026-11-11', 2, '2026-12-08', '2026-11-10', '2026-11-10'],
  ['2026-11-12', 1, '2026-12-09', '2026-11-10', '2026-11-11'],
] as const)(
  '복귀일 %s는 오늘부터 회수하고 어제까지 실제 휴회를 보존한다',
  (today, days, after, start, end) =>
    expect(planPauseResolution(period, pause, today, 'return')).toMatchObject({
      afterEndDate: after,
      recoveredDays: days,
      actualStartDate: start,
      actualEndDate: end,
      status: 'returned',
    }),
)
it.each([
  ['2026-11-10', 'cancel'],
  ['2026-11-12', 'cancel'],
  ['2026-11-13', 'return'],
  ['2026-11-09', 'return'],
] as const)('현재 날짜 %s의 잘못된 처리 %s는 거절한다', (today, action) =>
  expect(() => planPauseResolution(period, pause, today, action)).toThrow(),
)
it.each([
  { ...pause, registeredPurchaseCount: null },
  { ...pause, currentPurchaseCount: 3 },
  { ...pause, status: 'returned' as const },
  { ...pause, recoveredDays: 1 },
  { ...pause, grantedDays: 4 },
  { ...pause, actualStartDate: null },
])('중복 처리·추가 구매·원문 불일치를 거절한다', (invalid) =>
  expect(() => planPauseResolution(period, invalid, '2026-11-09', 'cancel')).toThrow(),
)
it('윤년 경계의 하루 회수와 역전 기간 거절', () => {
  const leap = {
    ...pause,
    requestedStartDate: '2028-02-28',
    requestedEndDate: '2028-03-01',
    actualStartDate: '2028-02-28',
    actualEndDate: '2028-03-01',
  }
  expect(
    planPauseResolution({ ...period, endDate: '2028-03-01' }, leap, '2028-03-01', 'return')
      .afterEndDate,
  ).toBe('2028-02-29')
  expect(() =>
    planPauseResolution({ ...period, startDate: '2026-12-09' }, pause, '2026-11-09', 'cancel'),
  ).toThrow()
})
const input = {
  memberVersion: 1,
  periodId: 'period',
  periodVersion: 1,
  expectedToday: '2026-10-07',
}
it('해결 사유는 선택이며 클라이언트 복귀일·일수는 받지 않는다', () =>
  expect(parseMembershipPauseResolution(input)).toEqual({ ...input, reason: '' }))
it.each([
  { ...input, actualEndDate: '2026-10-07' },
  { ...input, recoveredDays: 3 },
  { ...input, expectedToday: 'bad' },
  { ...input, reason: null },
  { ...input, periodVersion: 0 },
  { ...input, pauseStatus: 'cancelled' },
])('해결 입력을 검증한다', (invalid) =>
  expect(() => parseMembershipPauseResolution(invalid)).toThrow(),
)
