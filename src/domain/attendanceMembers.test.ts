import { describe, expect, it } from 'vitest'
import { parseAttendanceMembers } from './adminAttendance'
import type { AttendanceMembersResult } from './attendanceMembers'

const FILTERS = { q: '가상', includeExpired: true }
const SELECTION = { startDate: '2026-10-01', endDate: '2026-10-31' }
const RESULT: AttendanceMembersResult = {
  branchId: 'synthetic-dojo',
  today: '2026-11-25',
  ...SELECTION,
  ...FILTERS,
  members: [
    { memberId: 'expired', name: '가상 동명', phoneLast4: '1234', count: 5, expired: true },
    { memberId: 'active', name: '가상 동명', phoneLast4: '1234', count: 1, expired: false },
  ],
}
function parse(value: unknown, filters = FILTERS) {
  return parseAttendanceMembers(
    value,
    RESULT.branchId,
    SELECTION,
    filters.q,
    filters.includeExpired,
  )
}

describe('서버 출석 회원 목록 검증', () => {
  it('서버 확정 기간·기준일·조건과 ID별 출석 횟수·만료를 그대로 유지한다', () => {
    expect(parse(RESULT)).toEqual(RESULT)
    expect(parse(RESULT, { ...FILTERS, q: '  가상  ' })).toEqual(RESULT)
    expect(parse({ ...RESULT, members: [] }).members).toEqual([])
  })

  it.each([
    { branchId: 'other-dojo' },
    { today: '2026-02-30' },
    { startDate: '2026-09-01' },
    { endDate: '2026-11-01' },
    { q: '' },
    { includeExpired: false },
    { pagination: { hasMore: false } },
    { members: null },
    { members: [...RESULT.members, RESULT.members[0]] },
  ])('잘못된 조회 범위·조건·부분 응답을 0회나 빈 성공으로 바꾸지 않는다: %j', (patch) => {
    expect(() => parse({ ...RESULT, ...patch })).toThrow()
  })

  it.each([
    { count: -1 },
    { count: 0 },
    { count: 0.5 },
    { count: Number.MAX_SAFE_INTEGER + 1 },
    { expired: 'false' },
    { status: 'unknown' },
    { status: 'active' },
    { phoneLast4: '12345' },
    { phoneLast4: undefined },
    { memberId: '' },
    { name: '' },
  ])('잘못된 회원 행을 거절한다: %j', (patch) => {
    expect(() => parse({ ...RESULT, members: [{ ...RESULT.members[0], ...patch }] })).toThrow()
  })

  it('제외 조건에 만료 행이 섞인 응답을 거절하고 별도 집계에서 보충하지 않는다', () => {
    expect(() =>
      parse({ ...RESULT, includeExpired: false }, { ...FILTERS, includeExpired: false }),
    ).toThrow()
    expect(
      parse(
        { ...RESULT, includeExpired: false, members: [RESULT.members[1]] },
        { ...FILTERS, includeExpired: false },
      ).members,
    ).toEqual([RESULT.members[1]])
  })

  it('현재 상태와 만료 여부가 일치하면 공통 태그에 사용할 상태를 보존한다', () => {
    const members = [
      { ...RESULT.members[0], status: 'expired' },
      { ...RESULT.members[1], status: 'paused' },
    ]
    expect(parse({ ...RESULT, members }).members).toEqual(members)
  })

  it('프리셋은 브라우저 날짜 대신 응답의 한국 날짜로 대조한다', () => {
    const value = { ...RESULT, startDate: RESULT.today, endDate: RESULT.today }
    expect(
      parseAttendanceMembers(
        value,
        RESULT.branchId,
        { period: 'today' },
        FILTERS.q,
        FILTERS.includeExpired,
      ),
    ).toEqual(value)
  })
})

describe('같은 조회의 선택 회원 만료 제외 판정', () => {
  const filters = { ...FILTERS, includeExpired: false }
  const result = { ...RESULT, includeExpired: false, members: [RESULT.members[1]] }
  const parseSelected = (value: unknown, includeExpired = false) =>
    parseAttendanceMembers(value, RESULT.branchId, SELECTION, filters.q, includeExpired, 'selected')

  it('요청한 선택의 제외와 미제외 결과를 보존한다', () => {
    expect(
      parseSelected({ ...result, excludedSelectedMemberId: 'selected' }).excludedSelectedMemberId,
    ).toBe('selected')
    expect(
      parseSelected({ ...result, excludedSelectedMemberId: null }).excludedSelectedMemberId,
    ).toBeNull()
  })
  it('누락·다른 ID·목록과 모순된 응답 또는 포함 조회의 제외를 거절한다', () => {
    expect(() => parseSelected(result)).toThrow()
    expect(() => parseSelected({ ...result, excludedSelectedMemberId: 'other' })).toThrow()
    expect(() =>
      parseSelected({
        ...result,
        excludedSelectedMemberId: 'selected',
        members: [{ ...RESULT.members[1], memberId: 'selected' }],
      }),
    ).toThrow()
    expect(() =>
      parseSelected(
        { ...result, includeExpired: true, excludedSelectedMemberId: 'selected' },
        true,
      ),
    ).toThrow()
    expect(() => parse({ ...RESULT, excludedSelectedMemberId: null })).toThrow()
  })
})
