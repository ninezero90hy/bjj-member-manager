import { expect, it } from 'vitest'
import { parseKioskLookup, parseKioskSelection } from './kioskLookup'
const candidate = { displayName: '가상회원', selectionToken: 'a'.repeat(43) }
it('후보는 토큰·전체 이름만 허용하고 구분 불가·누락·추가 개인정보를 거절한다', () => {
  expect(parseKioskLookup({ outcome: 'choose', candidates: [candidate] }).candidates).toEqual([
    candidate,
  ])
  for (const candidates of [
    [{ ...candidate, phone: '01012345678' }],
    [{ displayName: '가상회원' }],
    [candidate, { ...candidate, displayName: '다른 가상회원' }],
  ])
    expect(() => parseKioskLookup({ outcome: 'choose', candidates })).toThrow()
  expect(() => parseKioskLookup({ outcome: 'manager_required', candidates: [candidate] })).toThrow()
})
it('문자열이 아닌 조회 결과는 관리자 확인 상태로 변환하지 않는다', () => {
  expect(() => parseKioskLookup({ outcome: ['not_found'], candidates: [] })).toThrow()
})
it('표기가 다른 동일 이름의 후보를 거절하고 구분 가능한 원래 이름을 보존한다', () => {
  for (const names of [
    ['합성가', '합성가'.normalize('NFD')],
    ['합성 가', '합성  가'],
  ]) {
    const candidates = [
      { ...candidate, displayName: names[0] },
      { selectionToken: 'b'.repeat(43), displayName: names[1] },
    ]
    expect(() => parseKioskLookup({ outcome: 'choose', candidates })).toThrow()
  }
  const distinct = [
    { ...candidate, displayName: '합성가'.normalize('NFD') },
    { selectionToken: 'b'.repeat(43), displayName: '합성나' },
  ]
  expect(parseKioskLookup({ outcome: 'choose', candidates: distinct }).candidates).toEqual(distinct)
})
it('선택 응답은 현재 최소 DTO만 허용하고 개인정보·잘못된 날짜를 거절한다', () => {
  const selected = {
    displayName: '가상회원',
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
