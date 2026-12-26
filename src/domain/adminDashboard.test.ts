import { describe, expect, it } from 'vitest'
import { parseAdminDashboard, parseDashboardSearch, type AdminDashboard } from './adminDashboard'
import { dashboardExpiryThrough, todayInSeoul } from './membership'
const fixture: AdminDashboard = {
  branchId: 'rouge-suwon',
  today: '2026-10-07',
  expiryThrough: '2026-10-14',
  attendanceCount: 3,
  activeCount: 4,
  expiringCount: 2,
  members: [
    { id: 'today', name: '오늘', endDate: '2026-10-07' },
    { id: 'seventh', name: '경계', endDate: '2026-10-14' },
  ],
}
describe('실제 홈 집계 계약', () => {
  it('오늘과 7일 뒤를 포함하고 한국 자정·월말·윤년을 계산한다', () => {
    expect(parseAdminDashboard(fixture, 'rouge-suwon')).toEqual(fixture)
    expect(todayInSeoul(new Date('2026-10-07T15:00:00.000Z'))).toBe('2026-10-08')
    expect(dashboardExpiryThrough('2028-02-25')).toBe('2028-03-03')
    expect(dashboardExpiryThrough('2026-12-28')).toBe('2027-01-04')
  })
  it('14일 설정은 한국 연말의 오늘과 종료일을 포함한다', () => {
    const result = {
      ...fixture,
      today: '2026-12-26',
      expiryThrough: dashboardExpiryThrough('2026-12-26', 14),
      members: [
        { ...fixture.members[0], endDate: '2026-12-26' },
        { ...fixture.members[1], endDate: '2027-01-09' },
      ],
    }
    expect(result.expiryThrough).toBe('2027-01-09')
    expect(parseAdminDashboard(result, fixture.branchId)).toEqual(result)
  })
  it.each(['date=2026-10-07', 'page=0', 'page=1&page=2', 'page=10001', 'page=1.5'])(
    '클라이언트 날짜·잘못된 페이지 %s를 거절한다',
    (query) => {
      expect(() => parseDashboardSearch(new URLSearchParams(query))).toThrow(RangeError)
    },
  )
  it.each([
    { branchId: 'rouge-gwangju' },
    { attendanceCount: -1 },
    { activeCount: 1 },
    { expiringCount: 3 },
    { expiryThrough: '2026-10-07' },
    { expiryThrough: '2026-11-07' },
    { members: [{ ...fixture.members[0], endDate: '2026-10-06' }, fixture.members[1]] },
    { members: [{ ...fixture.members[0], endDate: '2026-10-15' }, fixture.members[1]] },
    { members: [fixture.members[0], fixture.members[0]] },
    { pagination: { page: 1, pageSize: 20, hasMore: true } },
  ])('범위·중복·집계가 맞지 않는 성공 응답을 거절한다 (%j)', (change) => {
    expect(() => parseAdminDashboard({ ...fixture, ...change }, 'rouge-suwon')).toThrow(RangeError)
  })
  it.each([0, 20, 21])('%i명의 전체 목록을 받아들인다', (size) => {
    const members = Array.from({ length: size }, (_, index) => ({
      id: `member-${index}`,
      name: `회원 ${index}`,
      endDate: fixture.today,
    }))
    expect(
      parseAdminDashboard(
        { ...fixture, activeCount: size, expiringCount: size, members },
        'rouge-suwon',
      ).members,
    ).toEqual(members)
  })
  it.each([
    { pagination: { page: 1, pageSize: 20, hasMore: false } },
    { page: 1 },
    { pageSize: 20 },
    { hasMore: false },
  ])('구 페이지 응답을 전체로 받지 않는다 (%j)', (legacy) => {
    const members = Array.from({ length: 20 }, (_, index) => ({
      id: String(index),
      name: '회원',
      endDate: fixture.today,
    }))
    expect(() =>
      parseAdminDashboard(
        { ...fixture, activeCount: 20, expiringCount: 20, members, ...legacy },
        'rouge-suwon',
      ),
    ).toThrow(RangeError)
  })
  it.each(['', 'page=1', 'page=10000'])('유효한 기존 조건 %s를 검증한다', (query) => {
    expect(() => parseDashboardSearch(new URLSearchParams(query))).not.toThrow()
  })
})
