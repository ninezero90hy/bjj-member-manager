import type {
  AttendanceChanges,
  AttendanceEntry,
  AttendanceList,
  AttendanceRange,
  AttendanceRangeSelection,
  AttendanceSummary,
  AttendanceMemberRange,
  AttendanceMembers,
} from './adminAttendance'
import { expect, test } from 'vitest'
import { addDays } from './membership'
import {
  parseAttendanceList,
  parseAttendanceChanges,
  parseAttendanceSearch,
  parseManualAttendance,
  parseAttendanceCorrection,
  parseAttendanceRangeSearch,
  resolveAttendanceRange,
  parseAttendanceRange,
  parseAttendanceSummary,
  parseAttendanceMemberRange,
  parseAttendanceMembers,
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
const page: AttendanceList = {
  branchId: 'dojo',
  memberId: null,
  date: '2026-10-07',
  today: '2026-10-07',
  entries: [entry],
}
test('한국 자정의 기록과 요청 범위·페이지를 검증한다', () => {
  expect(parseAttendanceList(page, 'dojo', null, '2026-10-07')).toEqual(page)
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
  { ...page, pagination: { page: 1, pageSize: 20, hasMore: false } },
])('범위·한국 날짜·중복·경로·페이지 불일치를 거절한다 %#', (value: unknown) =>
  expect(() => parseAttendanceList(value, 'dojo', null, '2026-10-07')).toThrow(),
)

test.each([
  ['today', '2026-10-12'],
  ['1m', '2026-09-12'],
  ['3m', '2026-07-12'],
  ['6m', '2026-04-12'],
  ['12m', '2025-10-12'],
])('프리셋 %s은 서버 한국 날짜에서 시작일 %s을 포함한다', (period, startDate) => {
  const selection = parseAttendanceRangeSearch(new URLSearchParams({ period }), '2026-10-12')
  expect(selection).toEqual({ period })
  expect(resolveAttendanceRange(selection, '2026-10-12')).toEqual({
    startDate,
    endDate: '2026-10-12',
  })
})

test('전체 조회의 기본은 오늘이며 기존 날짜는 같은 날 범위의 별칭이다', () => {
  expect(parseAttendanceRangeSearch(new URLSearchParams(), '2026-10-12')).toEqual({
    period: 'today',
  })
  expect(parseAttendanceRangeSearch(new URLSearchParams('date=2026-10-07'))).toEqual({
    startDate: '2026-10-07',
    endDate: '2026-10-07',
  })
})

test('직접 지정은 양끝을 포함하고 임의의 기간·미래일 제한을 두지 않는다', () => {
  expect(
    parseAttendanceRangeSearch(
      new URLSearchParams('startDate=2020-01-01&endDate=2028-12-31'),
      '2026-10-12',
    ),
  ).toEqual({ startDate: '2020-01-01', endDate: '2028-12-31' })
  expect(
    resolveAttendanceRange({ startDate: '2026-10-12', endDate: '2026-10-12' }, '2026-10-12'),
  ).toEqual({ startDate: '2026-10-12', endDate: '2026-10-12' })
})

test.each([
  'period=',
  'period=2m',
  'period=custom',
  'period=today&period=1m',
  'period=today&startDate=2026-10-12&endDate=2026-10-12',
  'period=today&date=2026-10-12',
  'date=2026-10-12&startDate=2026-10-12&endDate=2026-10-12',
  'startDate=2026-10-12',
  'endDate=2026-10-12',
  'startDate=2026-10-12&endDate=2026-10-11',
  'startDate=2026-02-30&endDate=2026-10-12',
  'startDate=2026-10-12&endDate=2026-13-12',
  'startDate=2026-10-12&endDate=2026-10-12&endDate=2026-10-13',
  'date=2026-02-30',
  'date=2026-10-12&date=2026-10-13',
  'page=1',
  'date=2026-10-12&page=1',
  'branchId=other',
])('기간 조회의 무효·혼합·중복·페이지 조건을 거절한다: %s', (query) => {
  expect(() => parseAttendanceRangeSearch(new URLSearchParams(query), '2026-10-12')).toThrow()
})

const range: AttendanceRange = {
  branchId: 'dojo',
  today: '2026-10-12',
  startDate: '2026-09-12',
  endDate: '2026-10-12',
  entries: [entry],
}

const summary: AttendanceSummary = {
  branchId: range.branchId,
  today: range.today,
  startDate: range.startDate,
  endDate: range.endDate,
  members: [
    { memberId: 'member', name: '동명이인', count: 2, lastAttendanceDate: '2026-10-07' },
    { memberId: 'other', name: '동명이인', count: 1, lastAttendanceDate: '2026-09-12' },
  ],
  totalAttendances: 3,
}

const attendanceMembersResult: AttendanceMembers = {
  branchId: range.branchId,
  today: range.today,
  startDate: range.startDate,
  endDate: range.endDate,
  q: '동명',
  includeExpired: true,
  members: [
    { memberId: 'one', name: '동명이인', phoneLast4: '0001', count: 1, expired: true },
    { memberId: 'two', name: '동명이인', phoneLast4: '0001', count: 2, expired: false },
  ],
}

test('출석 회원 응답은 조건·동명이인·만료와 빈 결과를 보존한다', () => {
  expect(
    parseAttendanceMembers(attendanceMembersResult, 'dojo', { period: '1m' }, ' 동명 ', true),
  ).toEqual(attendanceMembersResult)
  const empty = { ...attendanceMembersResult, members: [] }
  expect(parseAttendanceMembers(empty, 'dojo', { period: '1m' }, '동명', true)).toEqual(empty)
})

test.each([
  null,
  { ...attendanceMembersResult, branchId: 'other' },
  { ...attendanceMembersResult, today: '2026-02-30' },
  { ...attendanceMembersResult, endDate: '2026-10-11' },
  { ...attendanceMembersResult, q: 'other' },
  { ...attendanceMembersResult, includeExpired: false },
  { ...attendanceMembersResult, pagination: {} },
  { ...attendanceMembersResult, members: {} },
  {
    ...attendanceMembersResult,
    members: [attendanceMembersResult.members[0], attendanceMembersResult.members[0]],
  },
  { ...attendanceMembersResult, members: [{ ...attendanceMembersResult.members[0], count: -1 }] },
  { ...attendanceMembersResult, members: [{ ...attendanceMembersResult.members[0], count: 0.5 }] },
  {
    ...attendanceMembersResult,
    members: [{ ...attendanceMembersResult.members[0], phoneLast4: '12' }],
  },
  { ...attendanceMembersResult, members: [{ ...attendanceMembersResult.members[0], expired: 1 }] },
  {
    ...attendanceMembersResult,
    members: [{ ...attendanceMembersResult.members[0], memberId: ' ' }],
  },
])('출석 회원 응답의 조건 불일치·중복·잘못된 행을 거절한다 %#', (value: unknown) => {
  expect(() => parseAttendanceMembers(value, 'dojo', { period: '1m' }, '동명', true)).toThrow()
})

test('만료 제외 요청에서 만료 행을 거절한다', () => {
  expect(() =>
    parseAttendanceMembers(
      { ...attendanceMembersResult, includeExpired: false },
      'dojo',
      { period: '1m' },
      '동명',
      false,
    ),
  ).toThrow()
})

test('출석 집계는 동명이인을 ID로 구분하고 20명 이상의 전체 회원을 검증한다', () => {
  expect(parseAttendanceSummary(summary, 'dojo', { period: '1m' })).toEqual(summary)
  const members = Array.from({ length: 25 }, (_, index) => ({
    memberId: `member-${index}`,
    name: '동명이인',
    count: index + 1,
    lastAttendanceDate: range.endDate,
  }))
  const all: AttendanceSummary = { ...summary, members, totalAttendances: 325 }
  expect(parseAttendanceSummary(all, 'dojo', { period: '1m' })).toEqual(all)
  const empty: AttendanceSummary = { ...summary, members: [], totalAttendances: 0 }
  expect(parseAttendanceSummary(empty, 'dojo', { period: '1m' })).toEqual(empty)
})

test.each([
  null,
  { ...summary, branchId: 'other' },
  { ...summary, today: '2026-02-30' },
  { ...summary, startDate: '2026-09-13' },
  { ...summary, endDate: '2026-10-13' },
  { ...summary, members: {} },
  { ...summary, pagination: { page: 1, hasMore: true } },
  { ...summary, totalAttendances: 4 },
  { ...summary, totalAttendances: -1 },
  { ...summary, totalAttendances: 1.5 },
  { ...summary, totalAttendances: Number.MAX_SAFE_INTEGER + 1 },
  { ...summary, members: [summary.members[0], summary.members[0]], totalAttendances: 4 },
  { ...summary, members: [{ ...summary.members[0], count: 0 }], totalAttendances: 0 },
  { ...summary, members: [{ ...summary.members[0], count: -2 }], totalAttendances: -2 },
  { ...summary, members: [{ ...summary.members[0], count: 1.5 }], totalAttendances: 1.5 },
  { ...summary, members: [{ ...summary.members[0], count: '2' }] },
  { ...summary, members: [{ ...summary.members[0], count: Number.MAX_SAFE_INTEGER + 1 }] },
  { ...summary, members: [{ ...summary.members[0], memberId: ' ' }], totalAttendances: 2 },
  { ...summary, members: [{ ...summary.members[0], name: ' ' }], totalAttendances: 2 },
  {
    ...summary,
    members: [{ ...summary.members[0], lastAttendanceDate: '2026-09-11' }],
    totalAttendances: 2,
  },
  {
    ...summary,
    members: [{ ...summary.members[0], lastAttendanceDate: '2026-10-13' }],
    totalAttendances: 2,
  },
  {
    ...summary,
    members: [{ ...summary.members[0], lastAttendanceDate: '2026-02-30' }],
    totalAttendances: 2,
  },
  {
    ...summary,
    totalAttendances: Number.MAX_SAFE_INTEGER,
    members: summary.members.map((member) => ({ ...member, count: Number.MAX_SAFE_INTEGER })),
  },
])('출석 집계의 다른 범위·페이지·중복·무효 횟수·불일치 합계를 거절한다 %#', (value: unknown) => {
  expect(() => parseAttendanceSummary(value, 'dojo', { period: '1m' })).toThrow()
})

test('회원 기간 조회는 선택한 ID의 모든 기록·사유·버전을 보존한다', () => {
  const selected: AttendanceMemberRange = {
    ...range,
    memberId: 'member',
    entries: Array.from({ length: 25 }, (_, index) => {
      const attendanceDate = addDays(range.endDate, -index)
      return {
        ...entry,
        id: `selected-${index}`,
        attendanceDate,
        checkedInAt: `${attendanceDate}T00:00:00.000Z`,
        reason: `사유 ${index}`,
        version: index + 1,
      }
    }),
  }
  expect(parseAttendanceMemberRange(selected, 'dojo', 'member', { period: '1m' })).toEqual(selected)
  const empty: AttendanceMemberRange = { ...selected, entries: [] }
  expect(parseAttendanceMemberRange(empty, 'dojo', 'member', { period: '1m' })).toEqual(empty)
})

test.each([
  { ...range, memberId: 'other' },
  { ...range, memberId: 'member', entries: [{ ...entry, memberId: 'other' }] },
  { ...range, memberId: 'member', pagination: { page: 1, hasMore: true } },
  { ...range, memberId: 'member', branchId: 'other' },
  { ...range, memberId: 'member', startDate: '2026-09-13' },
])('회원 기간 조회의 다른 회원·지점·기간·부분 응답을 거절한다 %#', (value: unknown) => {
  expect(() => parseAttendanceMemberRange(value, 'dojo', 'member', { period: '1m' })).toThrow()
})

test('20건을 초과해도 모든 행과 양끝의 한국 자정 출석을 그대로 받는다', () => {
  const first: AttendanceEntry = {
    ...entry,
    id: 'first',
    attendanceDate: '2026-09-12',
    checkedInAt: '2026-09-11T15:00:00.000Z',
  }
  const last: AttendanceEntry = {
    ...entry,
    id: 'last',
    attendanceDate: '2026-10-12',
    checkedInAt: '2026-10-12T14:59:59.999Z',
  }
  const allEntries = [
    first,
    ...Array.from({ length: 21 }, (_, index): AttendanceEntry => ({
      ...entry,
      id: `attendance-${index}`,
      memberId: `member-${index}`,
    })),
    last,
  ]
  const allRows: AttendanceRange = { ...range, entries: allEntries }
  const parsed = parseAttendanceRange(allRows, 'dojo', { period: '1m' })
  expect(parsed).toEqual(allRows)
  expect(parsed.entries).toHaveLength(23)
  expect(parsed.entries.at(-1)).toEqual(last)
})

test('서버가 반환한 오늘로 프리셋의 적용 날짜를 검증한다', () => {
  const afterMidnight: AttendanceRange = {
    ...range,
    today: '2026-10-13',
    startDate: '2026-09-13',
    endDate: '2026-10-13',
  }
  expect(parseAttendanceRange(afterMidnight, 'dojo', { period: '1m' })).toEqual(afterMidnight)
  expect(() =>
    parseAttendanceRange({ ...range, today: '2026-10-13' }, 'dojo', { period: '1m' }),
  ).toThrow()
})

test('정상 UTC 초 단위와 밀리초 시각을 유지한다', () => {
  const secondsOnly: AttendanceRange = {
    ...range,
    entries: [{ ...entry, checkedInAt: '2026-10-06T15:00:00Z' }],
  }
  expect(parseAttendanceRange(secondsOnly, 'dojo', { period: '1m' })).toEqual(secondsOnly)
  expect(parseAttendanceRange(range, 'dojo', { period: '1m' })).toEqual(range)
})

test.each([
  ['2026-02-29T00:00:00.000Z', '2026-03-01'],
  ['2026-02-30T00:00:00.000Z', '2026-03-02'],
])('달력에 없는 UTC 시각 %s을 %s으로 정규화한 응답은 거절한다', (checkedInAt, attendanceDate) => {
  const invalidUtcCalendar: AttendanceRange = {
    ...range,
    startDate: attendanceDate,
    endDate: attendanceDate,
    entries: [{ ...entry, attendanceDate, checkedInAt }],
  }
  expect(() =>
    parseAttendanceRange(invalidUtcCalendar, 'dojo', {
      startDate: attendanceDate,
      endDate: attendanceDate,
    }),
  ).toThrow()
  expect(() =>
    parseAttendanceList(
      { ...page, date: attendanceDate, entries: invalidUtcCalendar.entries },
      'dojo',
      null,
      attendanceDate,
    ),
  ).toThrow()
})

test('직접 지정 및 빈 범위를 실제 요청 범위와 대조한다', () => {
  const selection: AttendanceRangeSelection = {
    startDate: '2026-10-07',
    endDate: '2026-10-07',
  }
  const custom: AttendanceRange = { ...range, ...selection }
  expect(parseAttendanceRange(custom, 'dojo', selection)).toEqual(custom)
  expect(parseAttendanceRange({ ...custom, entries: [] }, 'dojo', selection).entries).toEqual([])
})

test.each([
  null,
  [],
  { ...range, branchId: 'other' },
  { ...range, today: '2026-02-30' },
  { ...range, startDate: '2026-09-13' },
  { ...range, endDate: '2026-10-13' },
  { ...range, entries: {} },
  { ...range, pagination: { page: 1, pageSize: 20, hasMore: true } },
  { ...range, entries: [entry, entry] },
  { ...range, entries: [{ ...entry, id: ' ' }] },
  { ...range, entries: [{ ...entry, memberId: ' ' }] },
  { ...range, entries: [{ ...entry, name: ' ' }] },
  { ...range, entries: [{ ...entry, version: 0 }] },
  { ...range, entries: [{ ...entry, version: 1.5 }] },
  { ...range, entries: [{ ...entry, source: 'unknown' }] },
  { ...range, entries: [{ ...entry, reason: null }] },
  { ...range, entries: [{ ...entry, checkedInAt: '2026-10-06T14:59:59.999Z' }] },
  { ...range, entries: [{ ...entry, checkedInAt: '2026-10-07T00:00:00+09:00' }] },
  {
    ...range,
    entries: [{ ...entry, attendanceDate: '2026-09-11', checkedInAt: '2026-09-10T15:00:00.000Z' }],
  },
  {
    ...range,
    entries: [{ ...entry, attendanceDate: '2026-10-13', checkedInAt: '2026-10-12T15:00:00.000Z' }],
  },
])('전체 범위의 다른 지점·부분 응답·중복·범위 밖·잘못된 행을 거절한다 %#', (value: unknown) => {
  expect(() => parseAttendanceRange(value, 'dojo', { period: '1m' })).toThrow()
})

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

test.each([0, 20, 21])('회원 출석과 감사의 전체 응답 %i건을 독립적으로 검증한다', (count) => {
  const attendance: AttendanceList = {
    branchId: 'dojo',
    memberId: 'member',
    date: null,
    today: '2026-10-07',
    entries: Array.from({ length: count }, (_, index) => {
      const attendanceDate = addDays(entry.attendanceDate, -index)
      return {
        ...entry,
        id: `attendance-${index}`,
        attendanceDate,
        checkedInAt: `${attendanceDate}T00:00:00.000Z`,
      }
    }),
  }
  const changes: AttendanceChanges = {
    branchId: 'dojo',
    memberId: 'member',
    entries: attendance.entries.map((saved, index) => ({
      id: `audit-${index}`,
      attendanceId: saved.id,
      operation: 'attendance.created',
      beforeJson: null,
      afterJson: JSON.stringify({
        id: saved.id,
        memberId: 'member',
        checkedInAt: saved.checkedInAt,
      }),
      reason: '',
      recordedById: null,
      recordedBy: '기기',
      recordedAt: saved.checkedInAt,
    })),
  }
  expect(parseAttendanceList(attendance, 'dojo', 'member', null)).toEqual(attendance)
  expect(parseAttendanceChanges(changes, 'dojo', 'member')).toEqual(changes)
  for (const metadata of [
    { pagination: { page: 1, pageSize: 20, hasMore: false } },
    { page: 1 },
    { pageSize: 20 },
    { hasMore: false },
  ]) {
    expect(() =>
      parseAttendanceList({ ...attendance, ...metadata }, 'dojo', 'member', null),
    ).toThrow()
    expect(() => parseAttendanceChanges({ ...changes, ...metadata }, 'dojo', 'member')).toThrow()
  }
  if (count > 0) {
    expect(() =>
      parseAttendanceList(
        { ...attendance, entries: [attendance.entries[0], attendance.entries[0]] },
        'dojo',
        'member',
        null,
      ),
    ).toThrow()
    expect(() =>
      parseAttendanceChanges(
        { ...changes, entries: [changes.entries[0], changes.entries[0]] },
        'dojo',
        'member',
      ),
    ).toThrow()
  }
})

test.each([
  'page=',
  'page=0',
  'page=01',
  'page=10001',
  'page=1&page=2',
  'date=2026-10-07',
  'page=9007199254740992',
])('회원 이력의 잘못된 기존 조건을 거절한다: %s', (query) => {
  expect(() => parseAttendanceSearch(new URLSearchParams(query), 'member')).toThrow()
})

test.each(['page=1', 'page=2', 'page=10000'])(
  '회원 이력의 유효 기존 조건을 검증한다: %s',
  (query) => {
    expect(parseAttendanceSearch(new URLSearchParams(query), 'member').date).toBeNull()
  },
)
