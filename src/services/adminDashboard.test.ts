import { afterEach, expect, it, vi } from 'vitest'
import { loadAdminDashboard } from './adminDashboard'
import { requiresAdminSessionRefresh } from './adminAuth'
afterEach(() => vi.unstubAllGlobals())
const empty = {
  branchId: 'rouge-suwon',
  today: '2026-10-07',
  expiryThrough: '2026-10-14',
  attendanceCount: 0,
  activeCount: 0,
  expiringCount: 0,
  members: [],
}
it('쿠키·현재 버전·취소 신호·no-store로 조회하고 서버 날짜를 사용한다', async () => {
  const request = vi.fn<typeof fetch>().mockResolvedValue(Response.json(empty))
  vi.stubGlobal('fetch', request)
  const signal = new AbortController().signal
  expect(await loadAdminDashboard('rouge-suwon', 3, signal)).toEqual(empty)
  expect(request).toHaveBeenCalledWith(
    '/api/admin/dojos/rouge-suwon/dashboard',
    expect.objectContaining({
      credentials: 'same-origin',
      cache: 'no-store',
      signal: expect.any(AbortSignal),
      headers: { 'X-Bjj-Request': '1', 'X-Bjj-Admin-Version': '3' },
    }),
  )
})
it.each([403, 409])('권한 오류 %s를 세션 갱신 대상으로 보존한다', async (status) => {
  vi.stubGlobal(
    'fetch',
    vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json({ code: 'ADMIN_ACCESS_CHANGED' }, { status })),
  )
  try {
    await loadAdminDashboard('rouge-suwon', 3)
    throw new Error('실패해야 합니다.')
  } catch (error) {
    expect(requiresAdminSessionRefresh(error)).toBe(true)
  }
})
it('확인되지 않은 401은 세션 재확인을 시작하지 않는다', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue(Response.json({ code: 'OTHER' }, { status: 401 })),
  )
  const error = await loadAdminDashboard('rouge-suwon', 3).catch((failure: unknown) => failure)
  expect(requiresAdminSessionRefresh(error)).toBe(false)
})
it.each([
  Response.json({ ...empty, branchId: 'rouge-gwangju' }),
  Response.json({ code: 'DATABASE_UNAVAILABLE' }, { status: 503 }),
])('실패나 다른 지점 성공을 빈 데이터로 바꾸지 않는다', async (response) => {
  vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(response))
  await expect(loadAdminDashboard('rouge-suwon', 1)).rejects.toThrow()
})
