import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RouterContextProvider, type LoaderFunctionArgs } from 'react-router'
import type { AdminSession } from '../domain/admin'
import type {
  AttendanceMemberRange,
  AttendanceRange,
  AttendanceSummary,
} from '../domain/adminAttendance'
import { adminAuth } from './adminAuth'
import * as attendance from './adminAttendance'
import * as attendanceMembers from './attendanceMembers'
import type { AttendanceMembersResult } from '../domain/attendanceMembers'
import { adminSession, createAdminSession } from './adminSession'
import { loadAttendanceRoute } from './attendanceRoutes'

const SESSION: AdminSession = {
  admin: {
    id: 'synthetic-attendance-admin',
    name: '가상 관리자',
    email: 'attendance-route@example.test',
    role: 'branch_admin',
    version: 2,
  },
  dojos: [{ id: 'synthetic-dojo', slug: 'synthetic', name: '가상 지점' }],
  csrfToken: 'synthetic-attendance-csrf',
  expiresAt: '2027-01-01T00:00:00.000Z',
}
const FULL_RESULT: AttendanceRange = {
  branchId: 'synthetic-dojo',
  today: '2026-10-07',
  startDate: '2026-10-07',
  endDate: '2026-10-07',
  entries: [],
}
const SUMMARY_RESULT: AttendanceSummary = {
  branchId: 'synthetic-dojo',
  today: '2026-10-07',
  startDate: '2026-07-07',
  endDate: '2026-10-07',
  members: [],
  totalAttendances: 0,
}
const MEMBER_RESULT: AttendanceMemberRange = {
  branchId: 'synthetic-dojo',
  memberId: 'synthetic-member',
  today: '2026-10-07',
  startDate: '2026-09-07',
  endDate: '2026-10-07',
  entries: [],
}
const MEMBERS_RESULT: AttendanceMembersResult = {
  branchId: 'synthetic-dojo',
  today: '2026-10-07',
  startDate: '2026-10-07',
  endDate: '2026-10-07',
  q: '',
  includeExpired: true,
  members: [],
}
const DEFAULT_QUERY_KEY = 'resource=members&revision=0&period=today&q=&includeExpired=false'
const SELECTED_MEMBERS_RESULT: AttendanceMembersResult = {
  ...MEMBERS_RESULT,
  startDate: '2026-07-07',
  excludedSelectedMemberId: null,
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
const EMPTY_SELECTED_MEMBER_RESULT: AttendanceMemberRange = {
  ...MEMBER_RESULT,
  startDate: SELECTED_MEMBERS_RESULT.startDate,
  endDate: SELECTED_MEMBERS_RESULT.endDate,
}
const SELECTED_MEMBERS_SEARCH =
  '?resource=members&revision=3&period=3m&q=&includeExpired=true&selectedMemberId=synthetic-member'
const DETAIL_WITH_ATTENDANCE: AttendanceMemberRange = {
  ...EMPTY_SELECTED_MEMBER_RESULT,
  entries: [
    {
      id: 'synthetic-attendance',
      memberId: 'synthetic-member',
      name: '가상 회원',
      attendanceDate: '2026-10-07',
      checkedInAt: '2026-10-07T00:00:00.000Z',
      source: 'kiosk',
      reason: '',
      version: 1,
    },
  ],
}
const SELECTED_MEMBER_RESULT = DETAIL_WITH_ATTENDANCE
const INVALID_QUERIES: { reason: string; search: string }[] = [
  { reason: '중복 이름', search: '?resource=members&q=가상&q=다른' },
  { reason: '무효 만료조건', search: '?resource=members&includeExpired=0' },
  { reason: '중복 선택 ID', search: '?resource=members&selectedMemberId=a&selectedMemberId=b' },
  { reason: '회원 상세의 무효 조건', search: '?resource=member&memberId=a&q=이름' },
  { reason: '미지원 자원', search: '?resource=changes&period=today' },
  { reason: '중복 자원', search: '?resource=summary&resource=full&period=1m' },
  { reason: '안전한 정수 범위를 넘는 세대', search: '?resource=summary&revision=9007199254740992' },
  { reason: '중복 세대', search: '?resource=summary&revision=1&revision=2&period=1m' },
  {
    reason: '회원 대상 누락',
    search: '?resource=member&revision=2&startDate=2026-09-07&endDate=2026-10-07',
  },
]

function deferred<Value>() {
  let resolve: (value: Value) => void = () => undefined
  const promise = new Promise<Value>((complete) => {
    resolve = complete
  })
  return { promise, resolve }
}

function args(search = '', branchSlug = 'synthetic'): LoaderFunctionArgs {
  const url = new URL(`https://mat.example.test/admin/${branchSlug}/attendance${search}`)
  return {
    request: new Request(url),
    url,
    pattern: '/admin/:branchSlug/attendance',
    params: { branchSlug },
    context: new RouterContextProvider(),
  }
}

function expectNoAttendanceQueries() {
  expect(attendanceMembers.loadAttendanceMembers).not.toHaveBeenCalled()
  expect(attendance.loadAttendanceRange).not.toHaveBeenCalled()
  expect(attendance.loadAttendanceSummary).not.toHaveBeenCalled()
  expect(attendance.loadMemberAttendanceRange).not.toHaveBeenCalled()
}

beforeEach(() => {
  const auth = createAdminSession()
  vi.spyOn(adminSession, 'getSnapshot').mockImplementation(auth.getSnapshot)
  vi.spyOn(adminSession, 'ready').mockImplementation(auth.ready)
  vi.spyOn(adminSession, 'getScopeSignal').mockImplementation(auth.getScopeSignal)
  vi.spyOn(adminSession, 'isCurrentApproval').mockImplementation(auth.isCurrentApproval)
  vi.spyOn(adminSession, 'registerRouteSignal').mockImplementation(auth.registerRouteSignal)
  vi.spyOn(adminSession, 'refreshSession').mockImplementation(auth.refreshSession)
  vi.spyOn(adminSession, 'invalidateAccess').mockImplementation(auth.invalidateAccess)
  vi.spyOn(adminAuth, 'configuration').mockResolvedValue({
    enabled: true,
    configured: true,
    previewEnabled: false,
  })
  vi.spyOn(adminAuth, 'session').mockResolvedValue(SESSION)
  vi.spyOn(attendanceMembers, 'loadAttendanceMembers').mockResolvedValue(MEMBERS_RESULT)
  vi.spyOn(attendance, 'loadAttendanceRange').mockResolvedValue(FULL_RESULT)
  vi.spyOn(attendance, 'loadAttendanceSummary').mockResolvedValue(SUMMARY_RESULT)
  vi.spyOn(attendance, 'loadMemberAttendanceRange').mockResolvedValue(MEMBER_RESULT)
})
afterEach(() => vi.restoreAllMocks())

describe('출석 브라우저 loader', () => {
  it('빈 URL은 오늘 회원별 출석만 한 번 조회하고 기본 조회 키와 인증 범위를 반환한다', async () => {
    vi.mocked(attendanceMembers.loadAttendanceMembers).mockResolvedValueOnce({
      ...MEMBERS_RESULT,
      includeExpired: false,
    })
    expect(await loadAttendanceRoute(args())).toEqual({
      epoch: 1,
      branchId: 'synthetic-dojo',
      resource: 'members',
      filters: { q: '', includeExpired: false },
      selection: { period: 'today' },
      revision: 0,
      queryKey: DEFAULT_QUERY_KEY,
      result: { ...MEMBERS_RESULT, includeExpired: false },
    })
    expect(attendanceMembers.loadAttendanceMembers).toHaveBeenCalledExactlyOnceWith(
      'synthetic-dojo',
      { period: 'today' },
      { q: '', includeExpired: false },
      2,
      expect.any(AbortSignal),
      undefined,
    )
    expect(attendance.loadAttendanceRange).not.toHaveBeenCalled()
    expect(attendance.loadMemberAttendanceRange).not.toHaveBeenCalled()
  })

  it('이름·기간·만료 초안과 선택 ID를 한 loader에서 고정하고 내부 정보는 서비스 경계로만 전달한다', async () => {
    const result = await loadAttendanceRoute(
      args(
        '?resource=members&revision=3&period=3m&q=%20가상%20&includeExpired=false&selectedMemberId=synthetic-member',
      ),
    )
    expect(result).toMatchObject({
      resource: 'members',
      filters: { q: '가상', includeExpired: false },
      selectedMemberId: 'synthetic-member',
    })
    expect(attendanceMembers.loadAttendanceMembers).toHaveBeenCalledExactlyOnceWith(
      'synthetic-dojo',
      { period: '3m' },
      { q: '가상', includeExpired: false },
      2,
      expect.any(AbortSignal),
      'synthetic-member',
    )
    expect(attendance.loadAttendanceSummary).not.toHaveBeenCalled()
    expect(attendance.loadAttendanceRange).not.toHaveBeenCalled()
  })

  it('새 명단에 남은 선택 회원의 확정 기간 상세가 끝나기 전에 목록 성공을 반환하지 않는다', async () => {
    vi.mocked(attendanceMembers.loadAttendanceMembers).mockResolvedValueOnce(
      SELECTED_MEMBERS_RESULT,
    )
    const detail = deferred<AttendanceMemberRange>()
    const detailRequested = deferred<void>()
    vi.mocked(attendance.loadMemberAttendanceRange).mockImplementationOnce(() => {
      detailRequested.resolve()
      return detail.promise
    })
    const published = vi.fn()
    const loading = loadAttendanceRoute(args(SELECTED_MEMBERS_SEARCH))
    void loading.then(published)
    await Promise.race([detailRequested.promise, loading])

    expect(published).not.toHaveBeenCalled()
    expect(attendance.loadMemberAttendanceRange).toHaveBeenCalledExactlyOnceWith(
      'synthetic-dojo',
      'synthetic-member',
      { startDate: '2026-07-07', endDate: '2026-10-07' },
      2,
      expect.any(AbortSignal),
    )
    detail.resolve(SELECTED_MEMBER_RESULT)
    const result = await loading
    expect(result.error).toBeUndefined()
    expect(result.result).toMatchObject(SELECTED_MEMBERS_RESULT)
    if (result.resource !== 'members') throw new Error('회원 목록 응답이 아닙니다.')
    expect(result.result?.selectedAttendance).toBe(SELECTED_MEMBER_RESULT)
    expect(published).toHaveBeenCalledTimes(1)
  })

  it('새 명단에 남은 선택 회원의 상세 실패를 목록의 성공으로 공표하지 않는다', async () => {
    vi.mocked(attendanceMembers.loadAttendanceMembers).mockResolvedValueOnce(
      SELECTED_MEMBERS_RESULT,
    )
    vi.mocked(attendance.loadMemberAttendanceRange).mockRejectedValueOnce(
      new Error('선택 상세 실패'),
    )

    const result = await loadAttendanceRoute(args(SELECTED_MEMBERS_SEARCH))

    expect(result.result).toBeUndefined()
    expect(result.error).toEqual(expect.any(String))
    expect(attendance.loadMemberAttendanceRange).toHaveBeenCalledTimes(1)
  })

  it.each([
    {
      reason: '횟수',
      detail: {
        ...DETAIL_WITH_ATTENDANCE,
        entries: [...DETAIL_WITH_ATTENDANCE.entries, ...DETAIL_WITH_ATTENDANCE.entries],
      },
      confirmed: {
        ...SELECTED_MEMBERS_RESULT,
        members: SELECTED_MEMBERS_RESULT.members.map((member) => ({ ...member, count: 2 })),
      },
    },
    {
      reason: '한국 기준일',
      detail: { ...SELECTED_MEMBER_RESULT, today: '2026-10-08' },
      confirmed: { ...SELECTED_MEMBERS_RESULT, today: '2026-10-08' },
    },
  ])(
    '$reason 불일치는 확정 기간으로 명단·상세를 한 번 재확인한 뒤 함께 성공한다',
    async ({ detail, confirmed }) => {
      vi.mocked(attendanceMembers.loadAttendanceMembers)
        .mockResolvedValueOnce(SELECTED_MEMBERS_RESULT)
        .mockResolvedValueOnce(confirmed)
      vi.mocked(attendance.loadMemberAttendanceRange).mockResolvedValue(detail)

      const result = await loadAttendanceRoute(args(SELECTED_MEMBERS_SEARCH))

      expect(attendanceMembers.loadAttendanceMembers).toHaveBeenCalledTimes(2)
      expect(attendanceMembers.loadAttendanceMembers).toHaveBeenNthCalledWith(
        2,
        'synthetic-dojo',
        { startDate: '2026-07-07', endDate: '2026-10-07' },
        { q: '', includeExpired: true },
        2,
        expect.any(AbortSignal),
        'synthetic-member',
      )
      expect(attendance.loadMemberAttendanceRange).toHaveBeenCalledTimes(2)
      expect(attendance.loadMemberAttendanceRange).toHaveBeenNthCalledWith(
        2,
        'synthetic-dojo',
        'synthetic-member',
        { startDate: '2026-07-07', endDate: '2026-10-07' },
        2,
        expect.any(AbortSignal),
      )
      expect(result.error).toBeUndefined()
      expect(result.result).toMatchObject(confirmed)
      if (result.resource !== 'members') throw new Error('회원 목록 응답이 아닙니다.')
      expect(result.result?.selectedAttendance).toBe(detail)
    },
  )

  it('재확인 뒤에도 불일치하면 두 번 조회 상한에서 전체 오류를 반환한다', async () => {
    vi.mocked(attendanceMembers.loadAttendanceMembers).mockResolvedValue(SELECTED_MEMBERS_RESULT)
    vi.mocked(attendance.loadMemberAttendanceRange).mockResolvedValue(EMPTY_SELECTED_MEMBER_RESULT)

    const result = await loadAttendanceRoute(args(SELECTED_MEMBERS_SEARCH))

    expect(result.result).toBeUndefined()
    expect(result.error).toEqual(expect.any(String))
    expect(attendanceMembers.loadAttendanceMembers).toHaveBeenCalledTimes(2)
    expect(attendance.loadMemberAttendanceRange).toHaveBeenCalledTimes(2)
  })

  it('선택 상세 대기 중 요청이 취소되면 늦은 상세가 도착해도 성공을 반환하지 않는다', async () => {
    vi.mocked(attendanceMembers.loadAttendanceMembers).mockResolvedValueOnce(
      SELECTED_MEMBERS_RESULT,
    )
    const detail = deferred<AttendanceMemberRange>()
    const detailRequested = deferred<void>()
    vi.mocked(attendance.loadMemberAttendanceRange).mockImplementationOnce(() => {
      detailRequested.resolve()
      return detail.promise
    })
    const controller = new AbortController()
    const input = args(SELECTED_MEMBERS_SEARCH)
    input.request = new Request(input.request, { signal: controller.signal })
    const published = vi.fn()
    const loading = loadAttendanceRoute(input)
    const rejected = expect(loading).rejects.toMatchObject({ name: 'AbortError' })
    void loading.then(published, () => undefined)
    await detailRequested.promise

    controller.abort()
    const signal = vi.mocked(attendance.loadMemberAttendanceRange).mock.calls[0]?.[4]
    expect(signal?.aborted).toBe(true)
    detail.resolve(SELECTED_MEMBER_RESULT)

    await rejected
    expect(published).not.toHaveBeenCalled()
    expect(attendanceMembers.loadAttendanceMembers).toHaveBeenCalledTimes(1)
    expect(attendance.loadMemberAttendanceRange).toHaveBeenCalledTimes(1)
  })

  it.each([
    { reason: '선택 없음', search: '?resource=members&period=3m', result: MEMBERS_RESULT },
    {
      reason: '이름 검색에 숨은 선택',
      search: SELECTED_MEMBERS_SEARCH,
      result: { ...MEMBERS_RESULT, excludedSelectedMemberId: null },
    },
    {
      reason: '현재 만료로 제외된 선택',
      search: SELECTED_MEMBERS_SEARCH.replace('includeExpired=true', 'includeExpired=false'),
      result: {
        ...MEMBERS_RESULT,
        includeExpired: false,
        excludedSelectedMemberId: 'synthetic-member',
      },
    },
  ])('$reason이면 선택 상세를 추가 요청하지 않는다', async ({ search, result }) => {
    vi.mocked(attendanceMembers.loadAttendanceMembers).mockResolvedValueOnce(result)

    const loaded = await loadAttendanceRoute(args(search))

    expect(loaded.result).toMatchObject(result)
    expect(attendance.loadMemberAttendanceRange).not.toHaveBeenCalled()
  })

  it('전체 탭의 명시 조회는 확정 기간의 전체 기록 서비스를 유지한다', async () => {
    const selection = { startDate: '2026-10-07', endDate: '2026-10-07' }
    const result = await loadAttendanceRoute(
      args('?resource=full&revision=1&startDate=2026-10-07&endDate=2026-10-07'),
    )
    expect(result).toMatchObject({ resource: 'full', selection, result: FULL_RESULT })
    expect(attendance.loadAttendanceRange).toHaveBeenCalledExactlyOnceWith(
      'synthetic-dojo',
      selection,
      2,
      expect.any(AbortSignal),
    )
    expect(attendance.loadAttendanceSummary).not.toHaveBeenCalled()
    expect(attendance.loadMemberAttendanceRange).not.toHaveBeenCalled()
  })

  it('회원별 요약의 프리셋은 내부 조회 정보 없이 서버에 그대로 전달한다', async () => {
    expect(await loadAttendanceRoute(args('?resource=summary&revision=7&period=3m'))).toEqual({
      epoch: 1,
      branchId: 'synthetic-dojo',
      resource: 'summary',
      selection: { period: '3m' },
      revision: 7,
      queryKey: 'resource=summary&revision=7&period=3m',
      result: SUMMARY_RESULT,
    })
    expect(attendance.loadAttendanceSummary).toHaveBeenCalledExactlyOnceWith(
      'synthetic-dojo',
      { period: '3m' },
      2,
      expect.any(AbortSignal),
    )
    expect(attendance.loadAttendanceRange).not.toHaveBeenCalled()
    expect(attendance.loadMemberAttendanceRange).not.toHaveBeenCalled()
  })

  it('회원 상세는 회원 ID와 확정 기간만 기존 서비스에 전달한다', async () => {
    const result = await loadAttendanceRoute(
      args(
        '?resource=member&revision=4&memberId=synthetic-member&startDate=2026-09-07&endDate=2026-10-07',
      ),
    )
    expect(result).toEqual({
      epoch: 1,
      branchId: 'synthetic-dojo',
      resource: 'member',
      memberId: 'synthetic-member',
      selection: { startDate: '2026-09-07', endDate: '2026-10-07' },
      revision: 4,
      queryKey:
        'resource=member&revision=4&startDate=2026-09-07&endDate=2026-10-07&memberId=synthetic-member',
      result: MEMBER_RESULT,
    })
    expect(attendance.loadMemberAttendanceRange).toHaveBeenCalledExactlyOnceWith(
      'synthetic-dojo',
      'synthetic-member',
      { startDate: '2026-09-07', endDate: '2026-10-07' },
      2,
      expect.any(AbortSignal),
    )
    expect(attendance.loadAttendanceRange).not.toHaveBeenCalled()
    expect(attendance.loadAttendanceSummary).not.toHaveBeenCalled()
  })

  it.each(INVALID_QUERIES)('$reason 입력은 업무 API를 호출하지 않는다', async ({ search }) => {
    const result = await loadAttendanceRoute(args(search))
    expect(result).toMatchObject({
      epoch: 1,
      branchId: 'synthetic-dojo',
      resource: 'members',
      filters: { q: '', includeExpired: false },
      selection: { period: 'today' },
      revision: 0,
      queryKey: DEFAULT_QUERY_KEY,
      error: expect.any(String),
    })
    expect(result.result).toBeUndefined()
    expectNoAttendanceQueries()
  })

  it('초기 회원별 조회 실패는 같은 기본 조회 키의 오류로 남기고 빈 성공 결과로 바꾸지 않는다', async () => {
    vi.mocked(attendanceMembers.loadAttendanceMembers).mockRejectedValueOnce(
      new Error('출석 응답 실패'),
    )
    const result = await loadAttendanceRoute(args())
    expect(result).toEqual({
      epoch: 1,
      branchId: 'synthetic-dojo',
      resource: 'members',
      filters: { q: '', includeExpired: false },
      selection: { period: 'today' },
      revision: 0,
      queryKey: DEFAULT_QUERY_KEY,
      error: '출석 응답 실패',
    })
    expect(result.result).toBeUndefined()
    expect(attendanceMembers.loadAttendanceMembers).toHaveBeenCalledTimes(1)
    expect(attendance.loadAttendanceRange).not.toHaveBeenCalled()
    expect(attendance.loadMemberAttendanceRange).not.toHaveBeenCalled()
  })

  it('미배정 지점과 미리보기는 실제 출석 API를 호출하지 않는다', async () => {
    expect(await loadAttendanceRoute(args('', 'unassigned'))).toEqual({
      epoch: 1,
      resource: 'members',
      filters: { q: '', includeExpired: false },
      selection: { period: 'today' },
      revision: 0,
      queryKey: DEFAULT_QUERY_KEY,
    })
    vi.mocked(adminAuth.configuration).mockResolvedValueOnce({
      enabled: false,
      configured: false,
      previewEnabled: true,
    })
    await adminSession.refreshSession()
    expect(await loadAttendanceRoute(args('?resource=summary&revision=1&period=1m'))).toEqual({
      epoch: 2,
      resource: 'summary',
      selection: { period: '1m' },
      revision: 1,
      queryKey: 'resource=summary&revision=1&period=1m',
    })
    expectNoAttendanceQueries()
  })
})
