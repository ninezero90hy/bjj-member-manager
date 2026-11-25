import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AttendanceSummary } from '../domain/adminAttendance'
import type { MemberDirectory } from './memberManagement'
import { loadAttendanceMembers } from './attendanceMembers'

const SUMMARY: AttendanceSummary = {
  branchId: 'synthetic-dojo',
  today: '2026-11-25',
  startDate: '2026-10-01',
  endDate: '2026-11-15',
  members: [],
  totalAttendances: 0,
}
const DIRECTORY: MemberDirectory = {
  branchId: SUMMARY.branchId,
  today: SUMMARY.today,
  environment: 'test',
  members: [
    {
      id: 'synthetic-zero',
      branchId: SUMMARY.branchId,
      name: '가상 0회 회원',
      phone: '01000001234',
      belt: 'white',
      stripes: 0,
      note: '',
      registeredDate: '2024-01-01',
      withdrawnAt: null,
      version: 1,
      status: 'none',
    },
  ],
}

afterEach(() => vi.unstubAllGlobals())

describe('출석용 인증 회원 조회', () => {
  it('같은 지점 전체 회원의 인증 응답을 검증한 뒤에만 0회 회원을 반환한다', async () => {
    const fetch = vi.fn().mockResolvedValue(Response.json(DIRECTORY))
    vi.stubGlobal('fetch', fetch)
    expect(await loadAttendanceMembers(SUMMARY, 7)).toEqual([
      {
        memberId: 'synthetic-zero',
        name: '가상 0회 회원',
        phoneLast4: '1234',
        count: 0,
      },
    ])
    expect(fetch).toHaveBeenCalledOnce()
    expect(fetch.mock.calls[0]?.[0]).toBe('/api/admin/dojos/synthetic-dojo/members?q=&status=all')
    const options: RequestInit = fetch.mock.calls[0]?.[1]
    expect(new Headers(options.headers).get('X-Bjj-Admin-Version')).toBe('7')
    expect(options.cache).toBe('no-store')
    expect(options.credentials).toBe('same-origin')
  })

  it.each([403, 500])('회원 조회 실패 %s를 0회 성공으로 대체하지 않는다', async (status) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ code: 'FAILED' }, { status })))
    await expect(loadAttendanceMembers(SUMMARY, 7)).rejects.toMatchObject({ status })
  })

  it('부분 목록이나 다른 지점 응답은 0회 목록으로 연결하지 않는다', async () => {
    for (const body of [
      { ...DIRECTORY, branchId: 'other-dojo' },
      { ...DIRECTORY, pagination: { hasMore: false } },
    ]) {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(body)))
      await expect(loadAttendanceMembers(SUMMARY, 7)).rejects.toThrow()
    }
  })

  it('취소 뒤 늦은 성공 응답이 도착해도 목록을 반환하지 않는다', async () => {
    const controller = new AbortController()
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(async () => {
        controller.abort()
        return Response.json(DIRECTORY)
      }),
    )
    await expect(loadAttendanceMembers(SUMMARY, 7, controller.signal)).rejects.toMatchObject({
      name: 'AbortError',
    })
  })
})
