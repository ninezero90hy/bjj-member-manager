import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AttendanceMembersResult } from '../domain/attendanceMembers'
import { loadAttendanceMembers } from './attendanceMembers'

const SELECTION = { startDate: '2026-10-01', endDate: '2026-10-31' }
const FILTERS = { q: ' 가상 ', includeExpired: false }
const RESULT: AttendanceMembersResult = {
  branchId: 'synthetic-dojo',
  today: '2026-11-25',
  ...SELECTION,
  q: '가상',
  includeExpired: false,
  members: [
    {
      memberId: 'synthetic-member',
      name: '가상 회원',
      phoneLast4: '1234',
      count: 1,
      expired: false,
    },
  ],
}
function load(signal?: AbortSignal) {
  return loadAttendanceMembers(RESULT.branchId, SELECTION, FILTERS, 7, signal)
}
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('출석 회원 단일 조회', () => {
  it('이름·기간·만료 포함을 한 요청으로 보내고 별도 명단이나 요약으로 보충하지 않는다', async () => {
    const fetch = vi.fn().mockResolvedValue(Response.json(RESULT))
    vi.stubGlobal('fetch', fetch)
    expect(await load()).toEqual(RESULT)
    expect(fetch).toHaveBeenCalledOnce()
    expect(fetch.mock.calls[0]?.[0]).toBe(
      '/api/admin/dojos/synthetic-dojo/attendances/members?startDate=2026-10-01&endDate=2026-10-31&q=%EA%B0%80%EC%83%81&includeExpired=false',
    )
    const options: RequestInit = fetch.mock.calls[0]?.[1]
    expect(new Headers(options.headers).get('X-Bjj-Admin-Version')).toBe('7')
    expect(options.cache).toBe('no-store')
    expect(options.credentials).toBe('same-origin')
  })

  it.each([401, 403, 500])('조회 실패 %s를 0회 성공으로 대체하지 않는다', async (status) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ code: 'FAILED' }, { status })))
    await expect(load()).rejects.toMatchObject({ status })
  })

  it('다른 이름 조건이나 다른 지점 응답을 표시하지 않는다', async () => {
    for (const body of [
      { ...RESULT, branchId: 'other-dojo' },
      { ...RESULT, q: '' },
    ]) {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(body)))
      await expect(load()).rejects.toThrow()
    }
  })

  it('취소 뒤 늦은 성공 응답이 도착해도 목록을 반환하지 않는다', async () => {
    const controller = new AbortController()
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(async () => {
        controller.abort()
        return Response.json(RESULT)
      }),
    )
    await expect(load(controller.signal)).rejects.toMatchObject({ name: 'AbortError' })
  })
})

describe('선택 회원 만료 판정', () => {
  it('선택 ID를 같은 요청에 보내고 서버의 제외 판정을 사용한다', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValue(Response.json({ ...RESULT, excludedSelectedMemberId: 'selected' }))
    vi.stubGlobal('fetch', fetch)
    const result = await loadAttendanceMembers(
      RESULT.branchId,
      SELECTION,
      FILTERS,
      7,
      undefined,
      'selected',
    )
    expect(result.excludedSelectedMemberId).toBe('selected')
    expect(fetch).toHaveBeenCalledOnce()
    expect(String(fetch.mock.calls[0]?.[0])).toContain('selectedMemberId=selected')
  })

  it('별도 상세 조회 판정에서 만료 제외 사유가 없으면 null을 보존한다', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(Response.json({ ...RESULT, excludedSelectedMemberId: null })),
    )
    const result = await loadAttendanceMembers(
      RESULT.branchId,
      SELECTION,
      FILTERS,
      7,
      undefined,
      'selected',
    )
    expect(result.excludedSelectedMemberId).toBeNull()
  })

  it('선택 판정이 누락되거나 다른 회원이면 전체 조회를 거절한다', async () => {
    for (const response of [RESULT, { ...RESULT, excludedSelectedMemberId: 'other' }]) {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(response)))
      await expect(
        loadAttendanceMembers(RESULT.branchId, SELECTION, FILTERS, 7, undefined, 'selected'),
      ).rejects.toThrow()
    }
  })
})
