import type { AttendanceEntry, AttendancePage } from './adminAttendance'
import { expect, test } from 'vitest'
import {
  parseAttendancePage,
  parseAttendanceSearch,
  parseManualAttendance,
  parseAttendanceCorrection,
} from './adminAttendance'
const entry: AttendanceEntry = {
  id: 'saved',
  memberId: 'member',
  name: '가상 회원',
  attendanceDate: '2026-10-07',
  checkedInAt: '2026-10-06T15:00:00.000Z',
  version: 1,
  source: 'kiosk',
  reason: '',
}
const page: AttendancePage = {
  branchId: 'dojo',
  memberId: null,
  date: '2026-10-07',
  today: '2026-10-07',
  entries: [entry],
  pagination: { page: 1, pageSize: 20, hasMore: false },
}
test('한국 자정의 기록과 요청 범위·페이지를 검증한다', () => {
  expect(parseAttendancePage(page, 'dojo', null, '2026-10-07', 1)).toEqual(page)
  expect(parseAttendanceSearch(new URLSearchParams('date=2026-10-07&page=2'))).toEqual({
    date: '2026-10-07',
    page: 2,
  })
})
test.each(['page=0', 'page=1&page=2', 'page=10001', 'date=2026-02-30', 'memberId=other'])(
  '잘못된 날짜·중복·초과·추가 조건 거절 %s',
  (query) => expect(() => parseAttendanceSearch(new URLSearchParams(query))).toThrow(),
)
test.each([
  { ...page, branchId: 'other' },
  { ...page, entries: [{ ...entry, checkedInAt: '2026-10-06T14:59:59.999Z' }] },
  { ...page, entries: [{ ...entry, source: 'unknown' }] },
  { ...page, entries: [entry, entry] },
  { ...page, pagination: { ...page.pagination, page: 2 } },
])('범위·한국 날짜·중복·경로·페이지 불일치를 거절한다 %#', (value: unknown) =>
  expect(() => parseAttendancePage(value, 'dojo', null, '2026-10-07', 1)).toThrow(),
)

test.each([
  null,
  {},
  { reason: '' },
  { reason: ' ' },
  { reason: '기록', attendanceDate: '2026-10-07' },
  { reason: 'x'.repeat(2001) },
])('수동 출석은 사유 필수·서버 날짜 전용 %#', (value: unknown) =>
  expect(() => parseManualAttendance(value)).toThrow(),
)
test('수동 출석 사유와 정정의 버전·시각을 엄격하게 받는다', () => {
  expect(parseManualAttendance({ reason: ' 대체 기록 ' })).toEqual({ reason: '대체 기록' })
  expect(
    parseAttendanceCorrection({
      version: 1,
      checkedInAt: '2026-10-07T00:00:00.000Z',
      reason: '정정',
    }),
  ).toEqual({ version: 1, checkedInAt: '2026-10-07T00:00:00.000Z', reason: '정정' })
  expect(() =>
    parseAttendanceCorrection({
      version: 0,
      checkedInAt: '2026-10-07T00:00:00.000Z',
      reason: '정정',
    }),
  ).toThrow()
  expect(() =>
    parseAttendanceCorrection({
      version: 1,
      checkedInAt: '2026-10-07T09:00:00+09:00',
      reason: '정정',
    }),
  ).toThrow()
})
