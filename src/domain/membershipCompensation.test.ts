import { expect, it } from 'vitest'
import { planMembershipCompensation } from './membership'
import { parseMembershipCompensation } from './membershipCompensation'
const input = {
  memberVersion: 1,
  periodId: 'period',
  periodVersion: 1,
  days: 5,
  reason: '보상 사유',
}
it('보상은 월말·윤년·연도 경계에 실제 일수를 더하고 원래 시작일·환불 상태를 유지한다', () => {
  expect(
    planMembershipCompensation(
      { startDate: '2026-10-01', endDate: '2026-11-30', status: 'active' },
      3,
    ),
  ).toEqual({
    startDate: '2026-10-01',
    beforeEndDate: '2026-11-30',
    endDate: '2026-12-03',
    status: 'active',
    daysDelta: 3,
  })
  expect(
    planMembershipCompensation(
      { startDate: '2028-02-01', endDate: '2028-02-28', status: 'refunded' },
      2,
    ),
  ).toMatchObject({ endDate: '2028-03-01', status: 'refunded' })
  expect(
    planMembershipCompensation(
      { startDate: '2026-12-01', endDate: '2026-12-31', status: 'active' },
      1,
    ).endDate,
  ).toBe('2027-01-01')
})
it.each([0, -1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER])(
  '잘못된 일수·날짜 범위를 저장 전에 거절한다: %s',
  (days) => {
    expect(() =>
      planMembershipCompensation(
        { startDate: '2026-10-01', endDate: '2026-10-31', status: 'active' },
        days,
      ),
    ).toThrow()
  },
)
it('날짜 순서와 지원 연도 범위를 확인한다', () => {
  expect(() =>
    planMembershipCompensation(
      { startDate: '2026-11-01', endDate: '2026-10-31', status: 'active' },
      1,
    ),
  ).toThrow()
  expect(() =>
    planMembershipCompensation(
      { startDate: '9999-12-01', endDate: '9999-12-31', status: 'active' },
      1,
    ),
  ).toThrow()
})
it('필수 사유와 버전을 검증하고 공백만 정리한다', () => {
  expect(parseMembershipCompensation({ ...input, reason: ' 보상 사유 ' })).toEqual(input)
})
it.each([
  { ...input, days: 0 },
  { ...input, days: 1.1 },
  { ...input, reason: ' ' },
  { ...input, reason: '\0' },
  { ...input, periodVersion: 0 },
  { ...input, periodId: 'foreign/path' },
  { ...input, memberVersion: null },
  { ...input, endDate: '2099-12-31' },
])('임의 날짜·오래된 형식·잘못된 입력을 거절한다', (invalid) =>
  expect(() => parseMembershipCompensation(invalid)).toThrow(),
)
