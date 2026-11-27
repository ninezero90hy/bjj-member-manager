import { afterEach, expect, it, vi } from 'vitest'
import { createMemoryRouter } from 'react-router'
import { adminAuth } from './adminAuth'
import { adminSession, createAdminSession } from './adminSession'
import {
  beginAdminNavigation,
  createAdminNavigationCheck,
  readyForAdminRoute,
} from './adminNavigationCheck'

const session = {
  admin: {
    id: 'synthetic',
    name: '가상 관리자',
    email: 'admin@example.test',
    role: 'branch_admin' as const,
    version: 1,
  },
  dojos: [{ id: 'synthetic', slug: 'suwon', name: '가상 지점' }],
  csrfToken: 'synthetic',
  expiresAt: '2099-01-01T00:00:00.000Z',
}

afterEach(() => vi.restoreAllMocks())

it('대상 조회 중 해시 이동으로 취소하면 임시 승인이 게시되지 않고 현재 경로가 대기에 갇히지 않는다', async () => {
  vi.spyOn(adminAuth, 'configuration').mockResolvedValue({
    enabled: true,
    configured: true,
    previewEnabled: false,
  })
  vi.spyOn(adminAuth, 'session').mockResolvedValue(session)
  const auth = createAdminSession()
  const check = createAdminNavigationCheck(auth.verifyNavigation)
  let release: () => void = () => undefined
  const target = new Promise<void>((resolve) => {
    release = resolve
  })
  let targetStarted = false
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
            path: '/admin/suwon/members',
            loader: async ({ request }) => {
              await check.lookup(request)
              targetStarted = true
              await target
              request.signal.throwIfAborted()
              return 'old result'
            },
          },
        ],
      },
    ],
    { initialEntries: ['/admin/suwon'] },
  )
  const unsubscribe = router.subscribe((state) => {
    const data = state.loaderData['admin-auth']
    if (
      state.navigation.state === 'idle' &&
      data &&
      typeof data === 'object' &&
      'epoch' in data &&
      typeof data.epoch === 'number'
    )
      auth.commitNavigation(data.epoch)
  })
  try {
    await vi.waitFor(() => expect(router.state.initialized).toBe(true))
    const before = auth.getSnapshot()
    const moving = router.navigate('/admin/suwon/members')
    await vi.waitFor(() => expect(targetStarted).toBe(true))
    expect(auth.getSnapshot()).toBe(before)
    await router.navigate('/admin/suwon#here')
    expect(router.state.navigation.state).toBe('idle')
    expect(router.state.location.hash).toBe('#here')
    expect(auth.getSnapshot()).toBe(before)
    expect(router.state.loaderData['admin-auth']).toBe(before)
    release()
    await moving
    expect(router.state.location.pathname).toBe('/admin/suwon')
    expect(router.state.errors).toBeNull()
  } finally {
    release()
    unsubscribe()
    router.dispose()
  }
})

it('실제 세션 승인과 Router 재검증 fetcher가 서로 커밋을 기다리지 않는다', async () => {
  vi.spyOn(adminAuth, 'configuration').mockResolvedValue({
    enabled: true,
    configured: true,
    previewEnabled: false,
  })
  let release: (value: typeof session) => void = () => undefined
  const response = new Promise<typeof session>((resolve) => {
    release = resolve
  })
  const verify = vi
    .spyOn(adminAuth, 'session')
    .mockResolvedValueOnce(session)
    .mockReturnValue(response)
  await adminSession.refreshSession()
  let initialized = false
  let fetches = 0
  let targetLoads = 0
  const router = createMemoryRouter(
    [
      {
        id: 'admin-auth',
        loader: ({ request, context }) =>
          initialized ? beginAdminNavigation(request, context) : adminSession.getSnapshot(),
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
  const unsubscribe = router.subscribe((state) => {
    const loaded = state.loaderData['admin-auth']
    if (
      state.navigation.state === 'idle' &&
      loaded &&
      typeof loaded === 'object' &&
      'epoch' in loaded &&
      typeof loaded.epoch === 'number'
    )
      adminSession.commitNavigation(loaded.epoch)
  })
  try {
    await vi.waitFor(() => expect(router.state.initialized).toBe(true))
    router.getFetcher('settings-fetch')
    await router.fetch('settings-fetch', 'admin-auth', '/admin/settings')
    expect(fetches).toBe(1)
    initialized = true
    const previousEpoch = adminSession.getSnapshot().epoch
    const moving = router.navigate('/admin/members')
    await vi.waitFor(() => expect(verify).toHaveBeenCalledTimes(2))
    void router.revalidate()
    expect(fetches).toBe(1)
    expect(targetLoads).toBe(0)
    release(session)
    await moving
    await vi.waitFor(() => expect(router.state.revalidation).toBe('idle'))
    expect(router.state.navigation.state).toBe('idle')
    expect(targetLoads).toBe(1)
    expect(fetches).toBe(2)
    expect(adminSession.getSnapshot().epoch).toBe(previousEpoch + 1)
    expect(router.state.errors).toBeNull()
  } finally {
    release(session)
    unsubscribe()
    router.dispose()
  }
})
