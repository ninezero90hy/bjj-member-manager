import type {
  AttendanceChanges,
  AttendanceList,
  AttendanceMemberRange,
  AttendanceRange,
  AttendanceReceipt,
  AttendanceSummary,
} from '../domain/adminAttendance'
import { afterEach, expect, test, vi } from 'vitest'
import {
  saveAdminAttendance,
  loadAdminAttendance,
  loadAttendanceChanges,
  loadAttendanceRange,
  loadAttendanceSummary,
  loadMemberAttendanceRange,
} from './adminAttendance'
import { AdminAuthError, requiresAdminSessionRefresh } from './adminAuth'
import { ApiUnavailableError } from './apiRequest'
import { addDays } from '../domain/membership'
const receipt: AttendanceReceipt = {
  branchId: 'dojo',
  attendanceId: 'saved',
  attendanceDate: '2026-10-07',
  checkedInAt: '2026-10-07T00:00:00.000Z',
  version: 1,
  outcome: 'created',
  replayed: false,
}
afterEach(() => vi.unstubAllGlobals())
const range: AttendanceRange = {
  branchId: 'dojo',
  today: '2026-10-07',
  startDate: '2026-09-07',
  endDate: '2026-10-07',
  entries: Array.from({ length: 25 }, (_, index) => ({
    id: `saved-${index}`,
    memberId: `member-${index}`,
    name: `가상 회원 ${index}`,
    attendanceDate: '2026-10-07',
    checkedInAt: '2026-10-07T00:00:00.000Z',
    version: 1,
    source: 'kiosk',
    reason: '',
  })),
}
const summary: AttendanceSummary = {
  branchId: 'dojo',
  today: '2026-10-07',
  startDate: '2026-09-07',
  endDate: '2026-10-07',
  members: [
    { memberId: 'member-0', name: '가상 회원', count: 8, lastAttendanceDate: '2026-10-07' },
    { memberId: 'member-1', name: '가상 회원', count: 4, lastAttendanceDate: '2026-10-06' },
  ],
  totalAttendances: 12,
}
const memberRange: AttendanceMemberRange = {
  ...range,
  memberId: 'member-0',
  entries: range.entries.map((entry, index) => {
    const attendanceDate = addDays('2026-10-07', -index)
    return {
      ...entry,
      memberId: 'member-0',
      name: '가상 회원',
      attendanceDate,
      checkedInAt: `${attendanceDate}T00:00:00.000Z`,
    }
  }),
}
test('기간 출석은 서버 프리셋·권한·취소를 전송하고 20건을 넘는 전체 응답을 보존한다', async () => {
  const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(Response.json(range))
  vi.stubGlobal('fetch', fetchMock)
  const controller = new AbortController()
  expect(await loadAttendanceRange('dojo', { period: '1m' }, 2, controller.signal)).toEqual(range)
  const [path, options] = fetchMock.mock.calls[0]
  expect(path).toBe('/api/admin/dojos/dojo/attendances?period=1m')
  expect(options).toMatchObject({
    signal: controller.signal,
    credentials: 'same-origin',
    cache: 'no-store',
  })
  expect(new Headers(options?.headers).get('X-Bjj-Request')).toBe('1')
  expect(new Headers(options?.headers).get('X-Bjj-Admin-Version')).toBe('2')
})
test('직접 지정은 양끝 날짜만 전송하고 다른 지점·범위의 응답을 거절한다', async () => {
  const fetchMock = vi
    .fn<typeof fetch>()
    .mockImplementation(() => Promise.resolve(Response.json(range)))
  vi.stubGlobal('fetch', fetchMock)
  await expect(
    loadAttendanceRange('other-dojo', { startDate: '2026-09-07', endDate: '2026-10-07' }, 2),
  ).rejects.toThrow('조회 범위')
  expect(fetchMock.mock.calls[0][0]).toBe(
    '/api/admin/dojos/other-dojo/attendances?startDate=2026-09-07&endDate=2026-10-07',
  )
  await expect(
    loadAttendanceRange('dojo', { startDate: '2026-09-08', endDate: '2026-10-07' }, 2),
  ).rejects.toThrow('조회 범위')
})
test('기간 조회 오류는 빈 결과로 보충하지 않고 권한 갱신 코드를 보존한다', async () => {
  vi.stubGlobal(
    'fetch',
    vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json({ code: 'ADMIN_ACCESS_CHANGED' }, { status: 409 })),
  )
  const failure = await loadAttendanceRange('dojo', { period: 'today' }, 2).catch(
    (error: unknown) => error,
  )
  expect(requiresAdminSessionRefresh(failure)).toBe(true)
})
test('회원별 집계는 인코딩된 지점·프리셋·현재 권한으로 별도 API를 조회한다', async () => {
  const response = { ...summary, branchId: '도장/A' }
  const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(Response.json(response))
  vi.stubGlobal('fetch', fetchMock)
  const controller = new AbortController()
  expect(await loadAttendanceSummary('도장/A', { period: '1m' }, 3, controller.signal)).toEqual(
    response,
  )
  const [path, options] = fetchMock.mock.calls[0]
  expect(path).toBe('/api/admin/dojos/%EB%8F%84%EC%9E%A5%2FA/attendances/summary?period=1m')
  expect(options).toMatchObject({
    signal: controller.signal,
    credentials: 'same-origin',
    cache: 'no-store',
  })
  expect(new Headers(options?.headers).get('X-Bjj-Request')).toBe('1')
  expect(new Headers(options?.headers).get('X-Bjj-Admin-Version')).toBe('3')
})
test('이미 적용한 양끝 날짜는 서버의 오늘이 바뀌어도 그대로 집계 요청에 사용한다', async () => {
  const response = { ...summary, today: '2026-10-08' }
  const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(Response.json(response))
  vi.stubGlobal('fetch', fetchMock)
  expect(
    await loadAttendanceSummary('dojo', { startDate: '2026-09-07', endDate: '2026-10-07' }, 2),
  ).toEqual(response)
  expect(fetchMock.mock.calls[0][0]).toBe(
    '/api/admin/dojos/dojo/attendances/summary?startDate=2026-09-07&endDate=2026-10-07',
  )
})
test('집계 성공이라도 다른 지점이나 다른 적용 기간 응답은 표시하지 않는다', async () => {
  const fetchMock = vi
    .fn<typeof fetch>()
    .mockImplementation(() => Promise.resolve(Response.json(summary)))
  vi.stubGlobal('fetch', fetchMock)
  await expect(loadAttendanceSummary('other-dojo', { period: '1m' }, 2)).rejects.toThrow(
    '집계 범위',
  )
  await expect(
    loadAttendanceSummary('dojo', { startDate: '2026-09-08', endDate: '2026-10-07' }, 2),
  ).rejects.toThrow('집계 범위')
})
test('회원 기간 상세는 인코딩된 회원·같은 기간·권한으로 20건을 넘는 전체 기록을 받는다', async () => {
  const response: AttendanceMemberRange = {
    ...memberRange,
    branchId: '도장/A',
    memberId: '회원/1',
    entries: memberRange.entries.map((entry) => ({ ...entry, memberId: '회원/1' })),
  }
  const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(Response.json(response))
  vi.stubGlobal('fetch', fetchMock)
  const controller = new AbortController()
  expect(
    await loadMemberAttendanceRange(
      '도장/A',
      '회원/1',
      { startDate: '2026-09-07', endDate: '2026-10-07' },
      4,
      controller.signal,
    ),
  ).toEqual(response)
  const [path, options] = fetchMock.mock.calls[0]
  expect(path).toBe(
    '/api/admin/dojos/%EB%8F%84%EC%9E%A5%2FA/members/%ED%9A%8C%EC%9B%90%2F1/attendances/range?startDate=2026-09-07&endDate=2026-10-07',
  )
  expect(options).toMatchObject({
    signal: controller.signal,
    credentials: 'same-origin',
    cache: 'no-store',
  })
  expect(new Headers(options?.headers).get('X-Bjj-Request')).toBe('1')
  expect(new Headers(options?.headers).get('X-Bjj-Admin-Version')).toBe('4')
})
test('회원 기간 상세의 프리셋을 보존하고 응답 회원·행·기간 불일치를 거절한다', async () => {
  const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(Response.json(memberRange))
  vi.stubGlobal('fetch', fetchMock)
  await expect(loadMemberAttendanceRange('dojo', 'member-1', { period: '1m' }, 2)).rejects.toThrow(
    '회원 출석 조회 범위',
  )
  expect(fetchMock.mock.calls[0][0]).toBe(
    '/api/admin/dojos/dojo/members/member-1/attendances/range?period=1m',
  )
  fetchMock.mockResolvedValue(
    Response.json({ ...memberRange, entries: [{ ...memberRange.entries[0], memberId: 'other' }] }),
  )
  await expect(loadMemberAttendanceRange('dojo', 'member-0', { period: '1m' }, 2)).rejects.toThrow(
    '회원 출석 조회 범위',
  )
  fetchMock.mockResolvedValue(Response.json(memberRange))
  await expect(
    loadMemberAttendanceRange(
      'dojo',
      'member-0',
      { startDate: '2026-09-08', endDate: '2026-10-07' },
      2,
    ),
  ).rejects.toThrow('조회 범위')
})
const periodLoaders = [
  { label: '집계', load: () => loadAttendanceSummary('dojo', { period: '1m' }, 2) },
  {
    label: '회원 상세',
    load: () => loadMemberAttendanceRange('dojo', 'member-0', { period: '1m' }, 2),
  },
]
test.each(periodLoaders)(
  '$label 오류는 권한 갱신 코드와 서버 상태를 보존한다',
  async ({ load }) => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn<typeof fetch>()
        .mockResolvedValue(Response.json({ code: 'ADMIN_ACCESS_CHANGED' }, { status: 409 })),
    )
    const failure = await load().catch((error: unknown) => error)
    expect(requiresAdminSessionRefresh(failure)).toBe(true)
    expect(failure).toBeInstanceOf(AdminAuthError)
    expect(failure).toMatchObject({ code: 'ADMIN_ACCESS_CHANGED', status: 409 })
  },
)
test.each(periodLoaders)(
  '$label 네트워크 실패를 출석 없는 정상 결과로 바꾸지 않는다',
  async ({ load }) => {
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockRejectedValue(new Error('연결 실패')))
    await expect(load()).rejects.toBeInstanceOf(ApiUnavailableError)
  },
)
test('저장 성공 본문이 불명확하면 입력 거절로 오인하여 키를 해제하지 않는다', async () => {
  vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(Response.json({})))
  const failure = await saveAdminAttendance(
    'dojo',
    'member',
    { version: 1, checkedInAt: receipt.checkedInAt, reason: '기록' },
    'saved',
    'same-request-key',
    'csrf',
    2,
  ).catch((error: unknown) => error)
  expect(failure).toBeInstanceOf(Error)
  expect(failure).not.toBeInstanceOf(RangeError)
})
test('권한 버전 변경 응답 코드를 보존하여 현재 세션을 다시 확인한다', async () => {
  vi.stubGlobal(
    'fetch',
    vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json({ code: 'ADMIN_ACCESS_CHANGED' }, { status: 409 })),
  )
  const failure = await loadAdminAttendance('dojo', null, '2026-10-07', 2).catch(
    (error: unknown) => error,
  )
  expect(requiresAdminSessionRefresh(failure)).toBe(true)
})
test('정정은 동일 출처 쿠키·CSRF·버전·재시도 키·취소와 정규화 본문을 사용한다', async () => {
  const corrected = { ...receipt, outcome: 'corrected', version: 2 }
  const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(Response.json(corrected))
  vi.stubGlobal('fetch', fetchMock)
  const controller = new AbortController()
  expect(
    await saveAdminAttendance(
      'dojo',
      'member',
      { version: 1, checkedInAt: receipt.checkedInAt, reason: ' 시각 정정 ' },
      'saved',
      'same-request-key',
      'csrf',
      2,
      controller.signal,
    ),
  ).toEqual(corrected)
  const [path, options] = fetchMock.mock.calls[0]
  expect(path).toBe('/api/admin/dojos/dojo/members/member/attendances/saved')
  expect(options).toMatchObject({
    method: 'PATCH',
    signal: controller.signal,
    credentials: 'same-origin',
    cache: 'no-store',
    body: JSON.stringify({ version: 1, checkedInAt: receipt.checkedInAt, reason: '시각 정정' }),
  })
  expect(new Headers(options?.headers).get('Idempotency-Key')).toBe('same-request-key')
  expect(new Headers(options?.headers).get('X-CSRF-Token')).toBe('csrf')
  expect(new Headers(options?.headers).get('X-Bjj-Admin-Version')).toBe('2')
})
test('다른 정정 대상·버전의 성공 응답은 확정하지 않는다', async () => {
  vi.stubGlobal(
    'fetch',
    vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        Response.json({ ...receipt, attendanceId: 'other', outcome: 'corrected', version: 2 }),
      ),
  )
  await expect(
    saveAdminAttendance(
      'dojo',
      'member',
      { version: 1, checkedInAt: receipt.checkedInAt, reason: '정정' },
      'saved',
      'same-request-key',
      'csrf',
      2,
    ),
  ).rejects.toThrow('결과를 확인하지 못했습니다')
})

test('회원 전체 출석과 감사는 페이지 없이 요청하고 구 응답을 거절한다', async () => {
  const attendance: AttendanceList = {
    branchId: 'dojo',
    memberId: 'member-0',
    date: null,
    today: range.today,
    entries: memberRange.entries,
  }
  const changes: AttendanceChanges = { branchId: 'dojo', memberId: 'member-0', entries: [] }
  const fetchMock = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json(attendance))
    .mockResolvedValueOnce(Response.json(changes))
    .mockResolvedValueOnce(
      Response.json({ ...attendance, pagination: { page: 1, pageSize: 20, hasMore: false } }),
    )
    .mockResolvedValueOnce(Response.json({ ...changes, hasMore: false }))
  vi.stubGlobal('fetch', fetchMock)
  expect(await loadAdminAttendance('dojo', 'member-0', null, 2)).toEqual(attendance)
  expect(await loadAttendanceChanges('dojo', 'member-0', 2)).toEqual(changes)
  expect(fetchMock.mock.calls.map(([path]) => path).slice(0, 2)).toEqual([
    '/api/admin/dojos/dojo/members/member-0/attendances',
    '/api/admin/dojos/dojo/members/member-0/attendances/changes',
  ])
  await expect(loadAdminAttendance('dojo', 'member-0', null, 2)).rejects.toThrow()
  await expect(loadAttendanceChanges('dojo', 'member-0', 2)).rejects.toThrow()
})
