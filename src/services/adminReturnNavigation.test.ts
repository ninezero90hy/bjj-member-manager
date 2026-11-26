import { createMemoryRouter } from 'react-router'
import { expect, it, vi } from 'vitest'
import type { AdminSession } from '../domain/admin'
import { adminAuth } from './adminAuth'
import { adminSession } from './adminSession'
import {
  beginAdminReturn,
  confirmAdminReturn,
  connectAdminReturn,
  deferAdminMenu,
} from './adminReturnNavigation'

function deferred<Value>() {
  let resolve: (value: Value) => void = () => undefined
  const promise = new Promise<Value>((complete) => {
    resolve = complete
  })
  return { promise, resolve }
}

it('복귀 중 최신 메뉴를 먼저 승인해 이미 진행 중인 이전 조회가 재시작되지 않는다', async () => {
  const session: AdminSession = {
    admin: {
      id: 'synthetic-admin',
      name: '가상 관리자',
      email: 'admin@example.test',
      role: 'branch_admin',
      version: 1,
    },
    dojos: [{ id: 'synthetic-dojo', slug: 'suwon', name: '가상 지점' }],
    csrfToken: 'synthetic-csrf',
    expiresAt: '2099-01-01T00:00:00.000Z',
  }
  const nextSession = deferred<AdminSession>()
  const sameUrlSession = deferred<AdminSession>()
  const querySession = deferred<AdminSession>()
  const previous = deferred<void>()
  const nextMember = deferred<void>()
  const changedSession = deferred<AdminSession>()
  const popSession = deferred<AdminSession>()
  const earlierPopSession = deferred<AdminSession>()
  const exitSession = deferred<AdminSession>()
  const earlierPop = deferred<void>()
  let settingsResponse: ReturnType<typeof deferred<void>> | undefined
  let memberResponse = previous
  vi.spyOn(adminAuth, 'configuration').mockResolvedValue({
    enabled: true,
    configured: true,
    previewEnabled: false,
  })
  vi.spyOn(adminAuth, 'session').mockResolvedValueOnce(session).mockReturnValue(nextSession.promise)
  await adminSession.ready()
  const requests: string[] = []
  const router = createMemoryRouter(
    [
      {
        id: 'admin-auth',
        loader: async ({ request }) => ({
          epoch: (await adminSession.ready(request.signal)).epoch,
        }),
        children: [
          { path: '/admin/suwon', loader: () => null },
          {
            path: '/admin/suwon/members',
            loader: async ({ request }) => {
              await adminSession.ready(request.signal)
              requests.push('members')
              await memberResponse.promise
              return null
            },
          },
          {
            path: '/admin/suwon/settings',
            loader: async ({ request }) => {
              await adminSession.ready(request.signal)
              requests.push('settings')
              await settingsResponse?.promise
              return null
            },
          },
        ],
      },
      { path: '/kiosk', loader: () => null },
    ],
    { initialEntries: ['/admin/suwon'] },
  )
  const disconnect = connectAdminReturn(router)
  let epoch = adminSession.getSnapshot().epoch
  const unsubscribe = adminSession.subscribe(() => {
    const state = adminSession.getSnapshot()
    if (state.mode === 'loading' || state.epoch === epoch) return
    epoch = state.epoch
    confirmAdminReturn(state)
    void router.revalidate()
  })
  try {
    await vi.waitFor(() => expect(router.state.initialized).toBe(true))
    void router.navigate('/admin/suwon/members')
    await vi.waitFor(() => expect(requests).toEqual(['members']))
    beginAdminReturn()
    const refresh = adminSession.refreshSession()
    expect(deferAdminMenu('/admin/suwon/settings')).toBe(true)
    expect(requests).toEqual(['members'])
    nextSession.resolve(session)
    await refresh
    await vi.waitFor(() => expect(router.state.location.pathname).toBe('/admin/suwon/settings'))
    expect(requests).toEqual(['members', 'settings'])
    previous.resolve()
    await vi.waitFor(() => expect(router.state.navigation.state).toBe('idle'))
    expect(router.state.location.pathname).toBe('/admin/suwon/settings')

    vi.mocked(adminAuth.session).mockReturnValue(sameUrlSession.promise)
    beginAdminReturn()
    const sameUrlRefresh = adminSession.refreshSession()
    expect(deferAdminMenu('/admin/suwon/settings')).toBe(true)
    sameUrlSession.resolve(session)
    await sameUrlRefresh
    await vi.waitFor(() => expect(router.state.navigation.state).toBe('idle'))
    expect(router.state.historyAction).toBe('REPLACE')
    await router.navigate(-1)
    expect(router.state.location.pathname).toBe('/admin/suwon')
    await router.navigate(1)
    expect(router.state.location.pathname).toBe('/admin/suwon/settings')

    await router.navigate('/admin/suwon/settings?view=all#details', { replace: true })
    vi.mocked(adminAuth.session).mockReturnValue(querySession.promise)
    beginAdminReturn()
    const queryRefresh = adminSession.refreshSession()
    expect(deferAdminMenu('/admin/suwon/settings')).toBe(true)
    querySession.resolve(session)
    await queryRefresh
    await vi.waitFor(() => expect(router.state.navigation.state).toBe('idle'))
    expect(router.state.historyAction).toBe('PUSH')
    await router.navigate(-1)
    expect(router.state.location.search).toBe('?view=all')
    expect(router.state.location.hash).toBe('#details')
    await router.navigate(1)

    await router.navigate('/admin/suwon/settings', { replace: true, state: { source: 'test' } })
    memberResponse = nextMember
    void router.navigate('/admin/suwon/members')
    await vi.waitFor(() => expect(requests.filter((item) => item === 'members')).toHaveLength(2))
    vi.mocked(adminAuth.session).mockReturnValue(changedSession.promise)
    beginAdminReturn()
    const changedRefresh = adminSession.refreshSession()
    changedSession.resolve({ ...session, admin: { ...session.admin, version: 2 } })
    await changedRefresh
    await vi.waitFor(() => expect(router.state.navigation.state).toBe('idle'))
    expect(router.state.location.pathname).toBe('/admin/suwon/settings')
    expect(router.state.location.state).toEqual({ source: 'test' })
    expect(requests.filter((item) => item === 'members')).toHaveLength(2)
    nextMember.resolve()
    expect(router.state.location.pathname).toBe('/admin/suwon/settings')

    const originalPopKey = router.state.location.key
    await router.navigate('/admin/suwon')
    vi.mocked(adminAuth.session).mockReturnValue(popSession.promise)
    beginAdminReturn()
    const popRefresh = adminSession.refreshSession()
    expect(deferAdminMenu('/admin/suwon/members')).toBe(true)
    void router.navigate(-1)
    await vi.waitFor(() =>
      expect(router.state.navigation.location?.pathname).toBe('/admin/suwon/settings'),
    )
    expect(router.state.navigation.historyAction).toBe('POP')
    expect(deferAdminMenu('/admin/suwon/members')).toBe(true)
    popSession.resolve({ ...session, admin: { ...session.admin, version: 3 } })
    await popRefresh
    await vi.waitFor(() => expect(router.state.location.pathname).toBe('/admin/suwon/settings'))
    expect(router.state.historyAction).toBe('POP')
    expect(router.state.location.key).toBe(originalPopKey)
    expect(router.state.location.state).toEqual({ source: 'test' })
    expect(requests.filter((item) => item === 'members')).toHaveLength(2)
    await router.navigate(1)
    expect(router.state.location.pathname).toBe('/admin/suwon')
    await router.navigate(-1)
    expect(router.state.location.pathname).toBe('/admin/suwon/settings')
    expect(router.state.location.state).toEqual({ source: 'test' })

    await router.navigate('/admin/suwon')
    settingsResponse = earlierPop
    void router.navigate(-1)
    await vi.waitFor(() => expect(router.state.navigation.historyAction).toBe('POP'))
    vi.mocked(adminAuth.session).mockReturnValue(earlierPopSession.promise)
    beginAdminReturn()
    const earlierRefresh = adminSession.refreshSession()
    earlierPopSession.resolve({ ...session, admin: { ...session.admin, version: 4 } })
    await earlierRefresh
    settingsResponse = undefined
    earlierPop.resolve()
    await vi.waitFor(() => expect(router.state.location.pathname).toBe('/admin/suwon/settings'))
    await router.navigate(1)
    expect(router.state.location.pathname).toBe('/admin/suwon')
    await router.navigate(-1)
    expect(router.state.location.pathname).toBe('/admin/suwon/settings')
    expect(router.state.location.state).toEqual({ source: 'test' })

    vi.mocked(adminAuth.session).mockReturnValue(exitSession.promise)
    beginAdminReturn()
    const exitRefresh = adminSession.refreshSession()
    expect(deferAdminMenu('/admin/suwon/members')).toBe(true)
    await router.navigate('/kiosk')
    expect(deferAdminMenu('/admin/suwon/members')).toBe(false)
    exitSession.resolve({ ...session, admin: { ...session.admin, version: 4 } })
    await exitRefresh
    expect(router.state.location.pathname).toBe('/kiosk')
  } finally {
    previous.resolve()
    nextMember.resolve()
    changedSession.resolve(session)
    popSession.resolve(session)
    earlierPopSession.resolve(session)
    exitSession.resolve(session)
    earlierPop.resolve()
    nextSession.resolve(session)
    sameUrlSession.resolve(session)
    querySession.resolve(session)
    unsubscribe()
    disconnect()
    router.dispose()
    vi.restoreAllMocks()
  }
})
