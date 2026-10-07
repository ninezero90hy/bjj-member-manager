import { expect, it } from 'vitest'
import { parseKioskLookup, parseKioskSelection } from './kioskLookup'
const candidate = { displayName: '가**원', selectionToken: 'a'.repeat(43) }
it('후보는 토큰·가린 이름만 허용하고 구분 불가·누락·추가 개인정보를 거절한다', () => {
  expect(parseKioskLookup({ outcome: 'choose', candidates: [candidate] }).candidates).toEqual([
    candidate,
  ])
  for (const candidates of [
    [{ ...candidate, phone: '01012345678' }],
    [{ displayName: '가**원' }],
    [candidate, candidate],
  ])
    expect(() => parseKioskLookup({ outcome: 'choose', candidates })).toThrow()
  expect(() => parseKioskLookup({ outcome: 'manager_required', candidates: [candidate] })).toThrow()
})
it('선택 응답은 현재 최소 DTO만 허용하고 개인정보·잘못된 날짜를 거절한다', () => {
  const selected = {
    displayName: '가**원',
    today: '2026-10-07',
    status: 'none',
    productName: null,
    endDate: null,
    remainingDays: 0,
  }
  expect(parseKioskSelection(selected)).toEqual(selected)
  expect(() => parseKioskSelection({ ...selected, id: 'member' })).toThrow()
  expect(() => parseKioskSelection({ ...selected, today: '2026-02-30' })).toThrow()
  expect(() => parseKioskSelection({ ...selected, status: 'active' })).toThrow()
})
