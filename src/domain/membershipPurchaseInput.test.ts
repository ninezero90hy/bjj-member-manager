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
  termsConfirmed: true,
}
describe('구매 저장 입력 경계', () => {
  it('실제 결제와 계약 확인을 받고 날짜 계산 입력은 받지 않는다', () =>
    expect(parsePurchaseInput(input)).toEqual({ ...input, note: '메모' }))
  it.each([
    { ...input, endDate: '2099-12-31' },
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
