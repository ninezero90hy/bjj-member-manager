import { afterEach, expect, it, vi } from 'vitest'
import {
  API_RESPONSE_TIMEOUT_MS,
  connectProtectedNavigationGate,
  connectProtectedRequests,
  ProtectedSessionRejected,
  requestApi,
} from './apiRequest'

afterEach(() => {
  vi.useRealTimers()
  connectProtectedNavigationGate(() => false)
  connectProtectedRequests(() => undefined)
  vi.unstubAllGlobals()
})

it('현재 관리자 보호 요청의 확인된 세션 401만 폐기한다', async () => {
  const reject = vi.fn()
  connectProtectedRequests(() => ({ active: () => true, reject, deny: vi.fn() }))
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue(Response.json({ code: 'SESSION_EXPIRED' }, { status: 401 })),
  )
  await expect(requestApi('/api/admin/dojos/example/members')).rejects.toBeInstanceOf(
    ProtectedSessionRejected,
  )
  expect(reject).toHaveBeenCalledOnce()
})

it('이전 범위의 늦은 401은 현재 세션을 폐기하지 않는다', async () => {
  const reject = vi.fn()
  connectProtectedRequests(() => ({ active: () => false, reject, deny: vi.fn() }))
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue(Response.json({ code: 'AUTH_REQUIRED' }, { status: 401 })),
  )
  await expect(requestApi('/api/admin/dojos/example/members')).rejects.toMatchObject({
    name: 'AbortError',
  })
  expect(reject).not.toHaveBeenCalled()
})

it.each(['/api/preview/branches/kiosk', '/api/preview/branches/example/members/kiosk/history'])(
  'kiosk라는 식별자가 있는 관리자 경로 %s도 현재 세션 401을 처리한다',
  async (path) => {
    const reject = vi.fn()
    connectProtectedRequests(() => ({ active: () => true, reject, deny: vi.fn() }))
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(Response.json({ code: 'SESSION_EXPIRED' }, { status: 401 })),
    )
    await expect(
      requestApi(path, { headers: { 'X-Bjj-Admin-Version': '1' } }),
    ).rejects.toBeInstanceOf(ProtectedSessionRejected)
    expect(reject).toHaveBeenCalledOnce()
  },
)

it.each([
  '/api/admin/auth/challenge',
  '/api/kiosk/check-ins',
  '/api/preview/branches/example/kiosk',
])('공개·인증·키오스크 요청 %s의 401은 관리자 세션에 적용하지 않는다', async (path) => {
  const reject = vi.fn()
  connectProtectedRequests(() => ({ active: () => true, reject, deny: vi.fn() }))
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue(Response.json({ code: 'AUTH_REQUIRED' }, { status: 401 })),
  )
  expect((await requestApi(path)).response.status).toBe(401)
  expect(reject).not.toHaveBeenCalled()
})

it.each([
  [403, 'FORBIDDEN'],
  [409, 'ADMIN_ACCESS_CHANGED'],
])('현재 범위의 권한 거절 %s %s은 세션 확인 없이 닫는다', async (status, code) => {
  const deny = vi.fn()
  const reject = vi.fn()
  connectProtectedRequests(() => ({ active: () => true, reject, deny }))
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ code }, { status })))
  await expect(requestApi('/api/admin/dojos/example/members')).rejects.toMatchObject({
    name: 'ProtectedAccessRejected',
  })
  expect(deny).toHaveBeenCalledOnce()
  expect(reject).not.toHaveBeenCalled()
})

it('업무 충돌 409는 권한 거절로 바꾸지 않는다', async () => {
  const deny = vi.fn()
  connectProtectedRequests(() => ({ active: () => true, reject: vi.fn(), deny }))
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue(Response.json({ code: 'CONFLICT' }, { status: 409 })),
  )
  expect((await requestApi('/api/admin/dojos/example/members')).response.status).toBe(409)
  expect(deny).not.toHaveBeenCalled()
})

it('비 JSON 401은 세션 거절로 확정하지 않는다', async () => {
  const reject = vi.fn()
  const deny = vi.fn()
  connectProtectedRequests(() => ({ active: () => true, reject, deny }))
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue(new Response('<html>unavailable</html>', { status: 401 })),
  )
  await expect(requestApi('/api/admin/dojos/example/members')).rejects.toMatchObject({
    name: 'ApiUnavailableError',
  })
  expect(reject).not.toHaveBeenCalled()
  expect(deny).not.toHaveBeenCalled()
})

it('시간 초과 후 도착한 401은 현재 세션을 폐기하지 않는다', async () => {
  vi.useFakeTimers()
  const reject = vi.fn()
  connectProtectedRequests(() => ({ active: () => true, reject, deny: vi.fn() }))
  let resolve: (response: Response) => void = () => undefined
  vi.stubGlobal(
    'fetch',
    vi.fn().mockReturnValue(
      new Promise<Response>((done) => {
        resolve = done
      }),
    ),
  )
  const result = requestApi('/api/admin/dojos/example/members').catch((error: unknown) => error)
  await vi.advanceTimersByTimeAsync(API_RESPONSE_TIMEOUT_MS)
  expect(await result).toMatchObject({ name: 'ApiUnavailableError' })
  resolve(Response.json({ code: 'AUTH_REQUIRED' }, { status: 401 }))
  await vi.runAllTimersAsync()
  expect(reject).not.toHaveBeenCalled()
  vi.useRealTimers()
})

it('이동 인증 중 시작한 이전 화면의 보호 쓰기는 서버에 전달하지 않는다', async () => {
  const fetch = vi.fn()
  vi.stubGlobal('fetch', fetch)
  connectProtectedRequests(() => ({ active: () => true, reject: vi.fn(), deny: vi.fn() }))
  connectProtectedNavigationGate(() => true)
  await expect(
    requestApi('/api/admin/dojos/example/members', { method: 'POST' }),
  ).rejects.toMatchObject({
    name: 'AbortError',
  })
  expect(fetch).not.toHaveBeenCalled()
})

it('범위가 폐기되기 직전 이동 확인이 시작돼도 이전 쓰기 응답을 소비하지 않는다', async () => {
  let checking = false
  let release: (response: Response) => void = () => undefined
  vi.stubGlobal(
    'fetch',
    vi.fn().mockReturnValue(
      new Promise<Response>((resolve) => {
        release = resolve
      }),
    ),
  )
  connectProtectedRequests(() => ({ active: () => true, reject: vi.fn(), deny: vi.fn() }))
  connectProtectedNavigationGate(() => checking)
  const pending = requestApi('/api/admin/dojos/example/members', { method: 'POST' })
  checking = true
  release(Response.json({ id: 'old' }, { status: 201 }))
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
})
