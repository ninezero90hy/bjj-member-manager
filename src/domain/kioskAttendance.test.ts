import { expect, test } from 'vitest'
import { parseKioskAttendance, type KioskAttendance } from './kioskAttendance'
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
test('출석 완료 응답의 날짜는 저장 시각을 한국 시간으로 변환한 날짜와 일치한다', () => {
  const beforeMidnight = { ...RECEIPT, checkedInAt: '2026-10-07T14:59:59.999Z' }
  const atMidnight = { ...RECEIPT, checkedInAt: '2026-10-07T15:00:00.000Z' }
  expect(parseKioskAttendance(beforeMidnight)).toEqual(beforeMidnight)
  expect(() => parseKioskAttendance(atMidnight)).toThrow('출석 응답 확인 실패')
  expect(parseKioskAttendance({ ...atMidnight, replayed: true })).toEqual({
    ...atMidnight,
    replayed: true,
  })
  expect(parseKioskAttendance({ ...atMidnight, outcome: 'already_checked_in' })).toEqual({
    ...atMidnight,
    outcome: 'already_checked_in',
  })
  const nextDay = {
    ...atMidnight,
    attendanceDate: '2026-10-08',
    startDate: '2026-10-08',
    endDate: '2026-10-08',
  }
  expect(parseKioskAttendance(nextDay)).toEqual(nextDay)
})
