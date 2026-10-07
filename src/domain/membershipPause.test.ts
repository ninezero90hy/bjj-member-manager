import { expect, it } from 'vitest'
import { parseMembershipPause } from './membershipPause'
const input = {
  memberVersion: 1,
  periodId: 'period',
  periodVersion: 1,
  startDate: '2026-10-28',
  endDate: '2026-11-03',
  expectedToday: '2026-10-07',
}
it('휴회 사유는 선택이고 일수/종료일 보상 입력을 받지 않는다', () => {
  expect(parseMembershipPause(input).reason).toBe('')
  expect(parseMembershipPause({ ...input, reason: ' 선택 사유 ' }).reason).toBe('선택 사유')
})
it.each([
  { ...input, startDate: '2026-02-30' },
  { ...input, endDate: '2026-10-01' },
  { ...input, reason: null },
  { ...input, reason: '\0' },
  { ...input, reason: 'x'.repeat(2001) },
  { ...input, memberVersion: 0 },
  { ...input, periodId: '../period' },
  { ...input, grantedDays: 3 },
  { ...input, expectedToday: 'invalid' },
])('잘못된 날짜·버전·사유·클라이언트 일수는 거절한다', (invalid) =>
  expect(() => parseMembershipPause(invalid)).toThrow(),
)
