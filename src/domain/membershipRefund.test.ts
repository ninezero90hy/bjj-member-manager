import { expect, it } from 'vitest'
import { parseMembershipRefund } from './membershipRefund'
const input = {
  memberVersion: 2,
  periodId: 'period',
  periodVersion: 1,
  refundDate: '2026-10-07',
  reason: '실제 환불 사유',
}
it('환불일·필수 사유와 대상 기간 버전을 보존한다', () => {
  expect(parseMembershipRefund({ ...input, reason: ' 실제 환불 사유 ' })).toEqual(input)
})
it.each([
  { ...input, amount: 0 },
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
])('구 금액 필드·잘못된 날짜·버전·부분 취소/상태 입력을 거절한다', (invalid) =>
  expect(() => parseMembershipRefund(invalid)).toThrow(),
)
