import { describe, expect, it } from 'vitest'
import { parsePurchaseInput, type PurchaseInput } from './membershipPurchase'
const input: PurchaseInput = {
  productId: 'product',
  productVersion: 1,
  memberVersion: 1,
  periodId: null,
  periodVersion: null,
  method: 'cash',
  note: ' 메모 ',
  expectedToday: '2026-10-07',
  actualPaidDate: '2026-10-06',
  termsConfirmed: true,
}
describe('구매 저장 입력 경계', () => {
  it('실제 결제일과 계약 확인을 받는다', () =>
    expect(parsePurchaseInput(input)).toEqual({ ...input, note: '메모' }))
  it('합의한 마지막 이용일과 사유를 구매 조건으로 받는다', () => {
    const candidate = {
      ...input,
      startDate: '2026-10-07',
      endDate: '2026-10-21',
      endDateReason: ' 합의한 날짜 ',
    }
    expect(parsePurchaseInput(candidate)).toEqual({
      ...candidate,
      note: '메모',
      endDateReason: '합의한 날짜',
    })
  })
  it.each([
    { ...input, endDate: '2026-02-30' },
    { ...input, actualPaidDate: '2027-02-29' },
    { ...input, endDateReason: '끝 날짜 없음' },
    { ...input, durationMonths: 100 },
    { ...input, amount: 0 },
    { ...input, amount: -1 },
    { ...input, amount: 1.5 },
    { ...input, termsConfirmed: false },
    { ...input, method: 'online' },
    { ...input, periodId: 'period' },
    { ...input, expectedToday: '2027-02-29' },
    { ...input, memberVersion: 0 },
  ])('무효 또는 클라이언트 계산 값은 거절한다', (invalid) =>
    expect(() => parsePurchaseInput(invalid)).toThrow(),
  )
})
