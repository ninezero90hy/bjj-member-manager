import { expect, test } from 'vitest'
import { parseKioskAttendance, type KioskAttendance } from './kioskAttendance'
import { todayInSeoul } from './membership'
const RECEIPT: KioskAttendance = {
  attendanceId: 'saved-id',
  attendanceDate: '2026-10-07',
  checkedInAt: '2026-10-07T00:00:00.000Z',
  outcome: 'created',
  replayed: false,
  displayName: '출**원',
  productName: null,
  startDate: '2026-10-07',
  endDate: '2026-10-07',
  remainingDays: 1,
}
test('출석 완료는 확정 ID·최초 시각·최소 기간 정보가 모두 있는 응답만 허용한다', () => {
  expect(parseKioskAttendance(RECEIPT)).toEqual(RECEIPT)
  expect(parseKioskAttendance({ ...RECEIPT, replayed: true })).toEqual({
    ...RECEIPT,
    replayed: true,
  })
})
test.each([
  {},
  null,
  { ...RECEIPT, memberId: 'private-member' },
  { ...RECEIPT, phone: '01012345678' },
  { ...RECEIPT, attendanceId: '' },
  { ...RECEIPT, checkedInAt: 'invalid' },
  { ...RECEIPT, attendanceDate: '2026-02-30' },
  { ...RECEIPT, replayed: 'true' },
  { ...RECEIPT, outcome: 'pending' },
  { ...RECEIPT, remainingDays: 0 },
  { ...RECEIPT, remainingDays: 2 },
  { ...RECEIPT, startDate: '2026-10-08' },
  { ...RECEIPT, endDate: '2026-10-06' },
])('미확인·개인정보·날짜/일수 불일치 응답은 성공으로 파싱하지 않는다 %#', (receipt: unknown) => {
  expect(() => parseKioskAttendance(receipt)).toThrow()
})
test('한국 자정은 클라이언트 날짜와 무관하게 서버 시각의 날짜로 나눈다', () => {
  expect(todayInSeoul(new Date('2026-10-07T14:59:59.999Z'))).toBe('2026-10-07')
  expect(todayInSeoul(new Date('2026-10-07T15:00:00.000Z'))).toBe('2026-10-08')
})
