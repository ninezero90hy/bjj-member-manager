import { describe, expect, it, vi } from 'vitest'
import type { AuthState } from './adminSession'
import { createAdminNavigationCheck } from './adminNavigationCheck'

function deferred<Value>() {
  let resolve: (value: Value) => void = () => undefined
  const promise = new Promise<Value>((complete) => {
    resolve = complete
  })
  return { promise, resolve }
}

const APPROVED: AuthState = { mode: 'authenticated', epoch: 3 }

describe('보호 loader의 이동별 확인', () => {
  it('같은 요청의 loader는 한 확인이 끝날 때까지 동일한 결과를 기다린다', async () => {
    const response = deferred<AuthState>()
    const verify = vi.fn(() => response.promise)
    const check = createAdminNavigationCheck(verify)
    const request = new Request('http://localhost/admin/suwon/members')
    const parent = check(request)
    const child = check(request)
    expect(parent).toBe(child)
    await vi.waitFor(() => expect(verify).toHaveBeenCalledOnce())
    expect(verify).toHaveBeenCalledWith(request.signal)
    response.resolve(APPROVED)
    await expect(parent).resolves.toEqual(APPROVED)
  })

  it('같은 주소라도 새로운 이동은 이전 확인을 재사용하지 않는다', async () => {
    const verify = vi.fn().mockResolvedValue(APPROVED)
    const check = createAdminNavigationCheck(verify)
    const url = 'http://localhost/admin/suwon/members'
    await Promise.all([check(new Request(url)), check(new Request(url))])
    expect(verify).toHaveBeenCalledTimes(2)
  })

  it('취소된 이동의 늦은 성공은 승인으로 반환하지 않는다', async () => {
    const response = deferred<AuthState>()
    const verify = vi.fn(() => response.promise)
    const check = createAdminNavigationCheck(verify)
    const controller = new AbortController()
    const request = new Request('http://localhost/admin/suwon/members', {
      signal: controller.signal,
    })
    const pending = check(request)
    await vi.waitFor(() => expect(verify).toHaveBeenCalledOnce())
    controller.abort()
    response.resolve(APPROVED)
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('이미 취소된 이동은 확인을 시작하지 않는다', async () => {
    const verify = vi.fn().mockResolvedValue(APPROVED)
    const check = createAdminNavigationCheck(verify)
    const controller = new AbortController()
    controller.abort()
    const request = new Request('http://localhost/admin/suwon/members', {
      signal: controller.signal,
    })
    await expect(check(request)).rejects.toMatchObject({ name: 'AbortError' })
    expect(verify).not.toHaveBeenCalled()
  })
})

it('Router 부모와 자식은 이동의 인증을 공유하고 fetcher는 부모를 실행하지 않는다', async () => {
  const { createMemoryRouter } = await import('react-router')
  const response = deferred<AuthState>()
  let hold = false
  let loads = 0
  const verify = vi.fn(async () => {
    if (hold) return response.promise
    return APPROVED
  })
  const check = createAdminNavigationCheck(verify)
  const router = createMemoryRouter(
    [
      {
        id: 'admin-auth',
        loader: ({ request }) => check(request),
        shouldRevalidate: ({ currentUrl, nextUrl, defaultShouldRevalidate }) =>
          currentUrl.pathname !== nextUrl.pathname ||
          currentUrl.search !== nextUrl.search ||
          defaultShouldRevalidate,
        children: [
          { path: '/admin/suwon', loader: () => null },
          {
            id: 'members',
            path: '/admin/suwon/members',
            loader: async ({ request }) => {
              await check.lookup(request)
              loads += 1
              return null
            },
          },
        ],
      },
    ],
    { initialEntries: ['/admin/suwon'] },
  )
  try {
    await vi.waitFor(() => expect(router.state.initialized).toBe(true))
    verify.mockClear()
    hold = true
    const moving = router.navigate('/admin/suwon/members')
    await vi.waitFor(() => expect(verify).toHaveBeenCalledOnce())
    expect(loads).toBe(0)
    response.resolve(APPROVED)
    await moving
    expect(loads).toBe(1)
    expect(verify).toHaveBeenCalledOnce()
    hold = false
    verify.mockClear()
    await router.fetch('members-fetch', 'members', '/admin/suwon/members')
    await vi.waitFor(() => expect(loads).toBe(2))
    expect(verify).not.toHaveBeenCalled()
    await router.navigate('/admin/suwon/members')
    expect(verify).toHaveBeenCalledOnce()
    verify.mockClear()
    await router.navigate('/admin/suwon')
    expect(verify).toHaveBeenCalledOnce()
    verify.mockClear()
    await router.navigate(-1)
    expect(verify).toHaveBeenCalledOnce()
    expect(router.state.location.pathname).toBe('/admin/suwon/members')
  } finally {
    router.dispose()
  }
})

it('이동 확인 중 시작한 다른 보호 fetcher도 승인 전 조회를 시작하지 않는다', async () => {
  const { adminSession } = await import('./adminSession')
  const { beginAdminNavigation, readyForAdminRoute } = await import('./adminNavigationCheck')
  const response = deferred<AuthState>()
  const verify = vi.spyOn(adminSession, 'verifyNavigation').mockReturnValue(response.promise)
  const committed = vi
    .spyOn(adminSession, 'waitForCommitted')
    .mockImplementation(async (state) => state)
  try {
    const navigation = beginAdminNavigation(new Request('http://localhost/admin/suwon/members'))
    const fetcher = readyForAdminRoute(new Request('http://localhost/admin/suwon/settings'))
    const load = vi.fn()
    void fetcher.then(load)
    await vi.waitFor(() => expect(verify).toHaveBeenCalledOnce())
    expect(load).not.toHaveBeenCalled()
    response.resolve(APPROVED)
    await Promise.all([navigation, fetcher])
    expect(load).toHaveBeenCalledWith(APPROVED)
    expect(verify).toHaveBeenCalledOnce()
  } finally {
    verify.mockRestore()
    committed.mockRestore()
  }
})

it('독립 fetcher는 확인 완료 뒤에도 해당 이동의 커밋을 기다린다', async () => {
  const { adminSession } = await import('./adminSession')
  const { beginAdminNavigation, readyForAdminRoute } = await import('./adminNavigationCheck')
  const commit = deferred<AuthState>()
  const verify = vi.spyOn(adminSession, 'verifyNavigation').mockResolvedValue(APPROVED)
  const committed = vi.spyOn(adminSession, 'waitForCommitted').mockReturnValue(commit.promise)
  try {
    await beginAdminNavigation(new Request('http://localhost/admin/one'))
    const fetcher = readyForAdminRoute(new Request('http://localhost/admin/settings'))
    const loaded = vi.fn()
    void fetcher.then(loaded)
    await vi.waitFor(() => expect(committed).toHaveBeenCalled())
    expect(loaded).not.toHaveBeenCalled()
    commit.resolve(APPROVED)
    await expect(fetcher).resolves.toEqual(APPROVED)
  } finally {
    verify.mockRestore()
    committed.mockRestore()
  }
})

it('취소된 이동에 종속된 독립 fetcher는 살아 있는 최신 이동의 확인을 기다린다', async () => {
  const { adminSession } = await import('./adminSession')
  const { beginAdminNavigation, readyForAdminRoute } = await import('./adminNavigationCheck')
  const old = deferred<AuthState>()
  const next = deferred<AuthState>()
  const verify = vi
    .spyOn(adminSession, 'verifyNavigation')
    .mockReturnValueOnce(old.promise)
    .mockReturnValueOnce(next.promise)
  const committed = vi
    .spyOn(adminSession, 'waitForCommitted')
    .mockImplementation(async (state) => state)
  const controller = new AbortController()
  try {
    const first = beginAdminNavigation(
      new Request('http://localhost/admin/one', { signal: controller.signal }),
    )
    const fetcher = readyForAdminRoute(new Request('http://localhost/admin/settings'))
    await vi.waitFor(() => expect(verify).toHaveBeenCalledOnce())
    controller.abort()
    const second = beginAdminNavigation(new Request('http://localhost/admin/two'))
    old.resolve(APPROVED)
    await expect(first).rejects.toMatchObject({ name: 'AbortError' })
    await vi.waitFor(() => expect(verify).toHaveBeenCalledTimes(2))
    const resolved = vi.fn()
    void fetcher.then(resolved)
    expect(resolved).not.toHaveBeenCalled()
    next.resolve(APPROVED)
    await expect(second).resolves.toEqual(APPROVED)
    await expect(fetcher).resolves.toEqual(APPROVED)
  } finally {
    verify.mockRestore()
    committed.mockRestore()
  }
})

it('독립 fetcher 취소는 이동 확인을 취소하지 않고 즉시 종료한다', async () => {
  const { adminSession } = await import('./adminSession')
  const { beginAdminNavigation, readyForAdminRoute } = await import('./adminNavigationCheck')
  const response = deferred<AuthState>()
  const verify = vi.spyOn(adminSession, 'verifyNavigation').mockReturnValue(response.promise)
  const committed = vi
    .spyOn(adminSession, 'waitForCommitted')
    .mockImplementation(async (state) => state)
  const controller = new AbortController()
  try {
    const navigation = beginAdminNavigation(new Request('http://localhost/admin/one'))
    const fetcher = readyForAdminRoute(
      new Request('http://localhost/admin/settings', { signal: controller.signal }),
    )
    controller.abort()
    await expect(fetcher).rejects.toMatchObject({ name: 'AbortError' })
    response.resolve(APPROVED)
    await expect(navigation).resolves.toEqual(APPROVED)
  } finally {
    verify.mockRestore()
    committed.mockRestore()
  }
})

it('같은 Router context의 fetcher 취소도 상위 확인을 취소하지 않는다', async () => {
  const { adminSession } = await import('./adminSession')
  const { beginAdminNavigation, readyForAdminRoute } = await import('./adminNavigationCheck')
  const response = deferred<AuthState>()
  const verify = vi.spyOn(adminSession, 'verifyNavigation').mockReturnValue(response.promise)
  const committed = vi
    .spyOn(adminSession, 'waitForCommitted')
    .mockImplementation(async (state) => state)
  const context = {}
  const controller = new AbortController()
  try {
    const navigation = beginAdminNavigation(new Request('http://localhost/admin/one'), context)
    const fetcher = readyForAdminRoute(
      new Request('http://localhost/admin/settings', { signal: controller.signal }),
      context,
    )
    controller.abort()
    await expect(fetcher).rejects.toMatchObject({ name: 'AbortError' })
    response.resolve(APPROVED)
    await expect(navigation).resolves.toEqual(APPROVED)
  } finally {
    verify.mockRestore()
    committed.mockRestore()
  }
})

it('Router에서 이동 교체는 독립 fetcher에 이전 이동의 AbortError를 표시하지 않는다', async () => {
  const { createMemoryRouter } = await import('react-router')
  const { adminSession } = await import('./adminSession')
  const { beginAdminNavigation, readyForAdminRoute } = await import('./adminNavigationCheck')
  const old = deferred<AuthState>()
  const next = deferred<AuthState>()
  const verify = vi
    .spyOn(adminSession, 'verifyNavigation')
    .mockReturnValueOnce(old.promise)
    .mockReturnValueOnce(next.promise)
  const committed = vi
    .spyOn(adminSession, 'waitForCommitted')
    .mockImplementation(async (state) => state)
  let initialized = false
  let fetcherLoads = 0
  const router = createMemoryRouter(
    [
      {
        id: 'auth',
        loader: ({ request }) => (initialized ? beginAdminNavigation(request) : APPROVED),
        shouldRevalidate: ({ currentUrl, nextUrl, defaultShouldRevalidate }) =>
          currentUrl.pathname !== nextUrl.pathname || defaultShouldRevalidate,
        children: [
          { id: 'home', path: '/admin/home', loader: () => null },
          {
            id: 'members',
            path: '/admin/members',
            loader: ({ request }) => readyForAdminRoute(request),
          },
          {
            id: 'reports',
            path: '/admin/reports',
            loader: ({ request }) => readyForAdminRoute(request),
          },
          {
            id: 'settings',
            path: '/admin/settings',
            loader: async ({ request }) => {
              await readyForAdminRoute(request)
              fetcherLoads += 1
              return 'settings'
            },
          },
        ],
      },
    ],
    { initialEntries: ['/admin/home'] },
  )
  try {
    await vi.waitFor(() => expect(router.state.initialized).toBe(true))
    initialized = true
    const first = router.navigate('/admin/members')
    await vi.waitFor(() => expect(verify).toHaveBeenCalledTimes(1))
    void router.fetch('independent', 'home', '/admin/settings')
    expect(fetcherLoads).toBe(0)
    const second = router.navigate('/admin/reports')
    await vi.waitFor(() => expect(verify).toHaveBeenCalledTimes(2))
    old.resolve(APPROVED)
    expect(fetcherLoads).toBe(0)
    next.resolve(APPROVED)
    await Promise.all([first, second])
    await vi.waitFor(() => expect(fetcherLoads).toBe(1))
    expect(router.state.location.pathname).toBe('/admin/reports')
    expect(router.state.errors).toBeNull()
  } finally {
    old.resolve(APPROVED)
    next.resolve(APPROVED)
    router.dispose()
    verify.mockRestore()
    committed.mockRestore()
  }
})

it('Router 재검증 fetcher는 같은 이동 승인 뒤 완료되어 커밋 순환 대기를 만들지 않는다', async () => {
  const { createMemoryRouter } = await import('react-router')
  const { adminSession } = await import('./adminSession')
  const { beginAdminNavigation, readyForAdminRoute } = await import('./adminNavigationCheck')
  const response = deferred<AuthState>()
  const commit = deferred<AuthState>()
  const verify = vi.spyOn(adminSession, 'verifyNavigation').mockReturnValue(response.promise)
  const committed = vi.spyOn(adminSession, 'waitForCommitted').mockReturnValue(commit.promise)
  let initialized = false
  let fetches = 0
  let targetLoads = 0
  const router = createMemoryRouter(
    [
      {
        id: 'auth',
        loader: ({ request, context }) =>
          initialized ? beginAdminNavigation(request, context) : APPROVED,
        shouldRevalidate: ({ currentUrl, nextUrl, defaultShouldRevalidate }) =>
          currentUrl.pathname !== nextUrl.pathname || defaultShouldRevalidate,
        children: [
          { id: 'home', path: '/admin/home', loader: () => null },
          {
            id: 'members',
            path: '/admin/members',
            loader: async ({ request, context }) => {
              await readyForAdminRoute(request, context)
              targetLoads += 1
              return null
            },
          },
          {
            id: 'settings',
            path: '/admin/settings',
            loader: async ({ request, context }) => {
              await readyForAdminRoute(request, context)
              fetches += 1
              return null
            },
          },
        ],
      },
    ],
    { initialEntries: ['/admin/home'] },
  )
  try {
    await vi.waitFor(() => expect(router.state.initialized).toBe(true))
    router.getFetcher('settings-fetch')
    await router.fetch('settings-fetch', 'auth', '/admin/settings')
    await vi.waitFor(() => expect(fetches).toBe(1))
    initialized = true
    const moving = router.navigate('/admin/members')
    await vi.waitFor(() => expect(verify).toHaveBeenCalledOnce())
    void router.revalidate()
    expect(fetches).toBe(1)
    expect(targetLoads).toBe(0)
    response.resolve(APPROVED)
    await moving
    await vi.waitFor(() => expect(router.state.navigation.state).toBe('idle'))
    expect(router.state.revalidation).toBe('idle')
    expect(targetLoads).toBe(1)
    expect(fetches).toBe(2)
    expect(router.state.errors).toBeNull()
  } finally {
    response.resolve(APPROVED)
    commit.resolve(APPROVED)
    router.dispose()
    verify.mockRestore()
    committed.mockRestore()
  }
})
