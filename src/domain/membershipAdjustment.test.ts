import { expect, it } from 'vitest'
import { parseMembershipAdjustment } from './membershipAdjustment'
const input = {
  memberVersion: 1,
  periodId: 'period',
  periodVersion: 1,
  startDate: '2026-10-01',
  endDate: '2026-11-01',
  reason: '시설 휴관 보상',
}
it('직접 조정의 유효 날짜·필수 사유·버전을 검증한다', () =>
  expect(parseMembershipAdjustment(input)).toEqual(input))
it.each([
  { ...input, reason: '' },
  { ...input, startDate: '2026-12-01' },
  { ...input, endDate: '2027-02-29' },
  { ...input, status: 'active' },
  { ...input, periodVersion: 0 },
])('무효 입력과 환불 상태 해제를 거절한다', (invalid) =>
  expect(() => parseMembershipAdjustment(invalid)).toThrow(),
)
