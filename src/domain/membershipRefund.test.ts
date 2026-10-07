import { expect, it } from 'vitest'
import { parseMembershipRefund } from './membershipRefund'
const input = {
  memberVersion: 2,
  periodId: 'period',
  periodVersion: 1,
  amount: 73000,
  refundDate: '2026-10-07',
  reason: '실제 환불 사유',
}
it('수기 금액·일자·필수 사유만 보존하며 원금 비율·사용 일수로 금액을 다시 계산하지 않는다', () => {
  expect(parseMembershipRefund({ ...input, reason: ' 실제 환불 사유 ' })).toEqual(input)
  expect(parseMembershipRefund({ ...input, amount: 0 }).amount).toBe(0)
  expect(parseMembershipRefund({ ...input, amount: 123456 }).amount).toBe(123456)
})
it.each([
  { ...input, amount: -1 },
  { ...input, amount: 1.2 },
  { ...input, amount: '73000' },
  { ...input, amount: Number.MAX_SAFE_INTEGER + 1 },
  { ...input, refundDate: '2026-02-30' },
  { ...input, refundDate: '2026-10-07T00:00:00Z' },
  { ...input, reason: ' ' },
  { ...input, reason: '\0' },
  { ...input, periodVersion: 0 },
  { ...input, periodId: '../period' },
  { ...input, status: 'active' },
  { ...input, purchaseId: 'purchase' },
  { ...input, endDate: '2026-10-07' },
])('잘못된 금액·날짜·버전·부분 취소/상태 입력을 거절한다', (invalid) =>
  expect(() => parseMembershipRefund(invalid)).toThrow(),
)
