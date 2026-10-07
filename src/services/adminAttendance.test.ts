import type { AttendanceReceipt } from '../domain/adminAttendance'
import { afterEach, expect, test, vi } from 'vitest'
import { saveAdminAttendance, loadAdminAttendance } from './adminAttendance'
import { requiresAdminSessionRefresh } from './adminAuth'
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
test('저장 성공 본문이 불명확하면 입력 거절로 오인하여 키를 해제하지 않는다', async () => {
  vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(Response.json({})))
  const failure = await saveAdminAttendance(
    'dojo',
    'member',
    { reason: '기록' },
    null,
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
  const failure = await loadAdminAttendance('dojo', null, '2026-10-07', 1, 2).catch(
    (error: unknown) => error,
  )
  expect(requiresAdminSessionRefresh(failure)).toBe(true)
})
test('수동 출석은 동일 출처 쿠키·CSRF·버전·재시도 키·취소를 사용하고 날짜 예외를 전송하지 않는다', async () => {
  const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(Response.json(receipt))
  vi.stubGlobal('fetch', fetchMock)
  const controller = new AbortController()
  expect(
    await saveAdminAttendance(
      'dojo',
      'member',
      { reason: ' 대체 기록 ' },
      null,
      'same-request-key',
      'csrf',
      2,
      controller.signal,
    ),
  ).toEqual(receipt)
  const [path, options] = fetchMock.mock.calls[0]
  expect(path).toBe('/api/admin/dojos/dojo/members/member/attendances')
  expect(options).toMatchObject({
    method: 'POST',
    signal: controller.signal,
    credentials: 'same-origin',
    cache: 'no-store',
    body: JSON.stringify({ reason: '대체 기록' }),
  })
  expect(new Headers(options?.headers).get('Idempotency-Key')).toBe('same-request-key')
  expect(new Headers(options?.headers).get('X-CSRF-Token')).toBe('csrf')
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
