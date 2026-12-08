import { describe, expect, it } from 'vitest'
import { parseProductInput, parseProductEdit, parseManagedProduct } from './productManagement'
const input = {
  name: ' 1개월권 ',
  durationMonths: 1,
  isActive: true,
  salesTerms: ' 별도 약정 혜택 ',
}
describe('지점 상품 계약', () => {
  it('개월·판매 여부와 별도 약정을 정규화한다', () => {
    expect(parseProductInput(input)).toEqual({
      ...input,
      type: 'months',
      weeklyAttendanceDays: 7,
      name: '1개월권',
      salesTerms: '별도 약정 혜택',
    })
    expect(parseProductEdit({ ...input, version: 2 }).version).toBe(2)
    expect(
      parseManagedProduct({ ...input, version: 1, id: 'product', branchId: 'dojo' }, 'dojo').id,
    ).toBe('product')
  })
  it.each([
    { ...input, durationMonths: 0 },
    { ...input, durationMonths: 1.5 },
    { ...input, price: 0 },
    { ...input, price: -1 },
    { ...input, price: 1.5 },
    { ...input, isActive: 1 },
    { ...input, branchId: 'foreign' },
    { ...input, durationDays: 30 },
  ])('무효 상품 입력을 거절한다', (invalid) => {
    expect(() => parseProductInput(invalid)).toThrow()
  })
  it('교차 지점 상품과 버전 없는 수정을 거절한다', () => {
    expect(() => parseProductEdit(input)).toThrow()
    expect(() =>
      parseManagedProduct({ ...input, version: 1, id: 'product', branchId: 'foreign' }, 'dojo'),
    ).toThrow()
  })
})
