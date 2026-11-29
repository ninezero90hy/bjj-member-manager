import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { expect, it } from 'vitest'
import { ADMIN_BRANCH_ROUTE_ID } from '../config/adminNavigation'
import { configureAdminRouteNavigation } from '../services/adminRouteNavigation'
import type { AdminSession } from '../domain/admin'
import { AuthContext } from '../hooks/useAdminAuth'
import { AdminAuthGate } from '../pages/LoginPage'
import { AdminLayout } from './AdminLayout'

const session: AdminSession = {
  admin: {
    id: 'synthetic',
    name: 'Synthetic administrator',
    email: 'admin@example.test',
    role: 'super_admin',
    version: 1,
  },
  dojos: [{ id: 'synthetic-dojo', slug: 'suwon', name: 'Synthetic dojo' }],
  csrfToken: 'synthetic',
  expiresAt: '2099-01-01T00:00:00.000Z',
}

function renderAdminRoute({
  pathname = '/admin/suwon',
  committedEpoch = 1,
  dojos = session.dojos,
  navigationApproval = true,
} = {}) {
  const router = createMemoryRouter(
    [
      {
        id: 'admin-auth',
        element: createElement(AdminAuthGate),
        children: [
          {
            id: ADMIN_BRANCH_ROUTE_ID,
            path: '/admin/:branchSlug',
            element: createElement(AdminLayout),
            children: [{ index: true, element: createElement('p', null, 'Protected branch data') }],
          },
          { path: '/admin/accounts', element: createElement('p', null, 'Protected account data') },
        ],
      },
    ],
    {
      initialEntries: [pathname],
      hydrationData: { loaderData: { 'admin-auth': { epoch: committedEpoch } } },
    },
  )
  const value = {
    mode: 'authenticated' as const,
    epoch: 2,
    session: { ...session, dojos },
    navigationApproval: navigationApproval ? (true as const) : undefined,
    refreshSession: async () => undefined,
    loginGoogle: async () => undefined,
    logout: async () => undefined,
  }
  try {
    return renderToStaticMarkup(
      createElement(AuthContext.Provider, { value }, createElement(RouterProvider, { router })),
    )
  } finally {
    router.dispose()
  }
}

it('이동 승인 epoch가 먼저 게시돼도 공통 프레임을 남기고 이전 보호 데이터를 가린다', () => {
  const html = renderAdminRoute()
  expect(html).toContain('class="admin-shell"')
  expect(html).toContain('class="topbar"')
  expect(html).toContain('aria-busy="true"')
  expect(html).not.toContain('Protected branch data')
  expect(html).not.toContain(session.admin.name)
  expect(html).not.toContain('data-return-protected')
})

it('라우터 epoch가 일치하면 보호 업무 화면을 표시한다', () => {
  const html = renderAdminRoute({ committedEpoch: 2 })
  expect(html).toContain('class="admin-shell"')
  expect(html).toContain('Protected branch data')
  expect(html).toContain(session.admin.name)
})

it.each([{ pathname: '/admin/accounts' }, { dojos: [] }, { navigationApproval: false }])(
  '별도 화면 또는 이동 승인 범위가 아니면 기존 인증 대기를 사용한다 %j',
  (options) => {
    const html = renderAdminRoute(options)
    expect(html).toContain('class="auth-loading-frame"')
    expect(html).not.toContain('class="admin-shell"')
    expect(html).not.toContain('Protected account data')
    expect(html).not.toContain(session.admin.name)
  },
)

it.each([
  { target: '/%61dmin/%67wangju', expected: 'gwangju' },
  { target: '/admin/unassigned', expected: 'suwon' },
  { target: '/admin/accounts', expected: 'suwon' },
])('대기 지점 $target은 배정된 지점만 메뉴에 반영한다', async ({ target, expected }) => {
  let release: () => void = () => undefined
  const waiting = new Promise<void>((resolve) => {
    release = resolve
  })
  const router = createMemoryRouter(
    [
      {
        id: 'admin-auth',
        children: [
          { path: '/admin/accounts', loader: () => waiting },
          {
            id: ADMIN_BRANCH_ROUTE_ID,
            path: '/admin/:branchSlug',
            element: createElement(AdminLayout),
            children: [{ id: 'dashboard', index: true, loader: () => waiting }],
          },
        ],
      },
    ],
    { initialEntries: ['/admin/suwon'], hydrationData: { loaderData: { dashboard: null } } },
  )
  configureAdminRouteNavigation(router.routes)
  const value = {
    mode: 'authenticated' as const,
    epoch: 1,
    session: {
      ...session,
      dojos: [...session.dojos, { id: 'synthetic-gwangju', slug: 'gwangju', name: '광주점' }],
    },
    navigationApproval: true as const,
    refreshSession: async () => undefined,
    loginGoogle: async () => undefined,
    logout: async () => undefined,
  }
  const navigation = router.navigate(target)
  try {
    expect(router.state.navigation.state).toBe('loading')
    const html = renderToStaticMarkup(
      createElement(AuthContext.Provider, { value }, createElement(RouterProvider, { router })),
    )
    expect(html).toContain(`href="/admin/${expected}/attendance"`)
  } finally {
    release()
    await navigation
    router.dispose()
  }
})
