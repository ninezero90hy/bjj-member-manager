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
  pagination: { page: 1, pageSize: 20, hasMore: false },
}
describe('실제 홈 집계 계약', () => {
  it('오늘과 7일 뒤를 포함하고 한국 자정·월말·윤년을 계산한다', () => {
    expect(parseAdminDashboard(fixture, 'rouge-suwon', 1)).toEqual(fixture)
    expect(todayInSeoul(new Date('2026-10-07T15:00:00.000Z'))).toBe('2026-10-08')
    expect(dashboardExpiryThrough('2028-02-25')).toBe('2028-03-03')
    expect(dashboardExpiryThrough('2026-12-28')).toBe('2027-01-04')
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
    { expiryThrough: '2026-10-13' },
    { members: [{ ...fixture.members[0], endDate: '2026-10-06' }, fixture.members[1]] },
    { members: [{ ...fixture.members[0], endDate: '2026-10-15' }, fixture.members[1]] },
    { members: [fixture.members[0], fixture.members[0]] },
    { pagination: { page: 1, pageSize: 20, hasMore: true } },
  ])('범위·중복·집계가 맞지 않는 성공 응답을 거절한다 (%j)', (change) => {
    expect(() => parseAdminDashboard({ ...fixture, ...change }, 'rouge-suwon', 1)).toThrow(
      RangeError,
    )
  })
  it('다음 페이지가 빈 경우 전체 집계는 보존한다', () => {
    expect(
      parseAdminDashboard(
        { ...fixture, members: [], pagination: { page: 2, pageSize: 20, hasMore: false } },
        'rouge-suwon',
        2,
      ).expiringCount,
    ).toBe(2)
  })
})
