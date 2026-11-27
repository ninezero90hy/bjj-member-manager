import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import type { AdminSession } from '../../src/domain/admin.ts'
import type { AdminDirectory, ManagedAdmin } from '../../src/domain/adminManagement.ts'

const dojos = [
  { id: 'rouge-suwon', slug: 'suwon', name: '수원점' },
  { id: 'rouge-gwangju', slug: 'gwangju', name: '광주점' },
]
const superAdmin: ManagedAdmin = {
  id: 'synthetic-super',
  name: '가상 총관리자',
  email: 'super@example.test',
  role: 'super_admin',
  enabled: true,
  version: 1,
  dojoIds: [],
}
const branchAdmin: ManagedAdmin = {
  id: 'synthetic-branch',
  name: '가상 지점 관리자',
  email: 'branch@example.test',
  role: 'branch_admin',
  enabled: true,
  version: 1,
  dojoIds: ['rouge-suwon'],
}

function initialDirectory(): AdminDirectory {
  return {
    admins: [superAdmin, branchAdmin],
    requests: [
      {
        id: 'synthetic-request',
        name: '가상 신청자',
        email: 'request@example.test',
        requestedAt: '2026-10-05T00:00:00.000Z',
        expiresAt: '2026-10-12T00:00:00.000Z',
      },
    ],
    dojos,
  }
}

/** 관리 API의 화면 계약을 검증한다. 서버 권한·원자적 저장은 별도 Workers 통합 검증 대상이다. */
async function mockSession(page: Page, currentAdmin: () => ManagedAdmin = () => superAdmin) {
  await page.route('**/api/admin/auth/config', (route) =>
    route.fulfill({
      json: {
        enabled: true,
        configured: true,
        previewEnabled: false,
        clientId: 'synthetic-client',
      },
    }),
  )
  await page.route('**/api/admin/me', (route) => {
    const admin = currentAdmin()
    const session: AdminSession = {
      admin,
      dojos:
        admin.role === 'super_admin'
          ? dojos
          : dojos.filter((dojo) => admin.dojoIds.includes(dojo.id)),
      csrfToken: 'synthetic-management-csrf',
      expiresAt: new Date(Date.now() + 60 * 60 * 1_000).toISOString(),
    }
    return route.fulfill({ json: session })
  })
}

test('승인 대기 Google 계정에 여러 지점을 배정하고 서버 성공 후 목록을 갱신한다', async ({
  page,
}) => {
  await mockSession(page)
  let directory = initialDirectory()
  await page.route('**/api/admin/admins', async (route) => {
    if (route.request().method() === 'GET') return route.fulfill({ json: directory })
    expect(route.request().method()).toBe('POST')
    expect(route.request().headers()['x-csrf-token']).toBe('synthetic-management-csrf')
    expect(route.request().postDataJSON()).toEqual({
      requestId: 'synthetic-request',
      role: 'branch_admin',
      dojoIds: ['rouge-suwon', 'rouge-gwangju'],
    })
    const approved: ManagedAdmin = {
      ...branchAdmin,
      id: 'synthetic-approved',
      name: '가상 신청자',
      email: 'request@example.test',
      dojoIds: ['rouge-suwon', 'rouge-gwangju'],
    }
    directory = { ...directory, requests: [], admins: [...directory.admins, approved] }
    await route.fulfill({ status: 201, json: { admin: approved } })
  })
  await page.goto('/admin/accounts')
  await page.getByRole('button', { name: '가상 신청자 승인 설정' }).click()
  const form = page.getByRole('form', { name: '관리자 승인', exact: true })
  await form.getByRole('checkbox', { name: '수원점' }).check()
  await form.getByRole('checkbox', { name: '광주점' }).check()
  await form.getByRole('button', { name: '관리자 승인 저장' }).click()
  await expect(
    page.getByRole('status').filter({ hasText: '관리자 권한을 저장했습니다' }),
  ).toBeVisible()
  await expect(page.getByRole('button', { name: '가상 신청자 권한 설정' })).toBeVisible()
  await expect(page.getByText('승인을 기다리는 신청이 없습니다.')).toBeVisible()
})

test('기존 관리자의 모든 지점 권한과 계정 사용 허용을 해제한다', async ({ page }) => {
  await mockSession(page)
  let directory = initialDirectory()
  await page.route('**/api/admin/admins', (route) => route.fulfill({ json: directory }))
  await page.route('**/api/admin/admins/synthetic-branch', async (route) => {
    expect(route.request().method()).toBe('PATCH')
    expect(route.request().postDataJSON()).toEqual({
      version: 1,
      role: 'branch_admin',
      enabled: false,
      dojoIds: [],
    })
    const updated: ManagedAdmin = { ...branchAdmin, version: 2, enabled: false, dojoIds: [] }
    directory = { ...directory, admins: [superAdmin, updated] }
    await route.fulfill({ json: { admin: updated } })
  })
  await page.goto('/admin/accounts')
  await page.getByRole('button', { name: '가상 지점 관리자 권한 설정' }).click()
  const form = page.getByRole('form', { name: '관리자 권한 변경' })
  await form.getByRole('checkbox', { name: '수원점' }).uncheck()
  await form.getByRole('checkbox', { name: '계정 사용 허용' }).uncheck()
  await form.getByRole('button', { name: '권한 변경 저장' }).click()
  await expect(page.getByText('지점 관리자 · 0개 지점 · 사용 중지')).toBeVisible()
})

test('버전 충돌은 저장 성공으로 표시하지 않고 새로고침 후 목록을 확인한다', async ({ page }) => {
  await mockSession(page)
  const directory = initialDirectory()
  await page.route('**/api/admin/admins', (route) => route.fulfill({ json: directory }))
  await page.route('**/api/admin/admins/synthetic-branch', (route) =>
    route.fulfill({
      status: 409,
      json: { code: 'VERSION_CONFLICT', message: '다른 관리자가 먼저 변경했습니다.' },
    }),
  )
  await page.goto('/admin/accounts')
  await page.getByRole('button', { name: '가상 지점 관리자 권한 설정' }).click()
  await page.getByRole('button', { name: '권한 변경 저장' }).click()
  await expect(page.getByRole('alert')).toContainText('목록을 다시 확인한 뒤 변경해주세요')
  await expect(page.getByText('관리자 권한을 저장했습니다.')).toHaveCount(0)
  await page.reload()
  await expect(page.getByRole('button', { name: '가상 지점 관리자 권한 설정' })).toBeVisible()
})

test('계정 저장의 분류되지 않은 401은 세션을 재확인하지 않는다', async ({ page }) => {
  let checks = 0
  page.on('request', (request) => {
    if (new URL(request.url()).pathname === '/api/admin/me') checks += 1
  })
  await mockSession(page)
  await page.route('**/api/admin/admins', (route) => route.fulfill({ json: initialDirectory() }))
  await page.route('**/api/admin/admins/synthetic-branch', (route) =>
    route.fulfill({ status: 401, json: { code: 'UNAUTHORIZED', message: '가상 요청 거절' } }),
  )
  await page.goto('/admin/accounts')
  await page.getByRole('button', { name: '가상 지점 관리자 권한 설정' }).click()
  const before = checks
  await page.getByRole('button', { name: '권한 변경 저장', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText('가상 요청 거절')
  await expect(page).toHaveURL(/\/admin\/accounts$/)
  await expect(page.getByText('관리자 권한을 저장했습니다.')).toHaveCount(0)
  expect(checks).toBe(before)
})

test('자신을 지점 관리자로 변경하면 계정 관리 목록을 즉시 제거한다', async ({ page }) => {
  let currentAdmin = superAdmin
  await mockSession(page, () => currentAdmin)
  await page.route('**/api/admin/admins', (route) => route.fulfill({ json: initialDirectory() }))
  await page.route('**/api/admin/admins/synthetic-super', async (route) => {
    expect(route.request().postDataJSON()).toEqual({
      version: 1,
      role: 'branch_admin',
      enabled: true,
      dojoIds: [],
    })
    currentAdmin = { ...superAdmin, role: 'branch_admin', version: 2 }
    await route.fulfill({ json: { admin: currentAdmin } })
  })
  await page.goto('/admin/accounts')
  await page.getByRole('button', { name: '가상 총관리자 권한 설정' }).click()
  await page.getByRole('combobox', { name: '관리자 역할' }).selectOption('branch_admin')
  await expect(
    page.getByText('저장하면 관리자 계정 관리 권한이 해제되고, 선택한 지점만 조회할 수 있습니다.'),
  ).toBeVisible()
  await page.getByRole('button', { name: '권한 변경 저장' }).click()
  await expect(page.getByRole('heading', { name: '총관리자 권한이 필요합니다' })).toBeVisible()
  await expect(page.getByText('request@example.test', { exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: '로그아웃', exact: true })).toBeVisible()
})

test('배정 지점 없는 일반 관리자는 관리자 목록을 요청하지 않는다', async ({ page }) => {
  await mockSession(page, () => ({ ...branchAdmin, dojoIds: [] }))
  const listRequests: string[] = []
  page.on('request', (request) => {
    if (request.url().includes('/api/admin/admins')) listRequests.push(request.url())
  })
  await page.goto('/admin/accounts')
  await expect(page.getByRole('heading', { name: '총관리자 권한이 필요합니다' })).toBeVisible()
  await expect(page.getByRole('button', { name: '로그아웃', exact: true })).toBeVisible()
  expect(listRequests).toEqual([])
})

test('목록 재조회에서 권한 거부를 받으면 이전 정보를 제거한다', async ({ page }) => {
  let currentAdmin = superAdmin
  let forbidden = false
  await mockSession(page, () => currentAdmin)
  await page.route('**/api/admin/admins', (route) => {
    if (forbidden)
      return route.fulfill({
        status: 403,
        json: { code: 'FORBIDDEN', message: '권한이 없습니다.' },
      })
    return route.fulfill({ json: initialDirectory() })
  })
  await page.goto('/admin/accounts')
  await expect(page.getByText('request@example.test', { exact: true })).toBeVisible()
  await page.route('**/api/admin/admins/synthetic-branch', (route) => {
    currentAdmin = { ...superAdmin, role: 'branch_admin', version: 2 }
    forbidden = true
    return route.fulfill({
      json: { admin: { ...branchAdmin, version: 2 } } satisfies { admin: ManagedAdmin },
    })
  })
  await page.getByRole('button', { name: '가상 지점 관리자 권한 설정' }).click()
  await page.getByRole('button', { name: '권한 변경 저장', exact: true }).click()
  await expect(page).toHaveURL(/\/login$/)
  await expect(page.getByRole('alert')).toContainText('관리 권한을 확인하지 못했습니다')
  await expect(page.getByText('request@example.test', { exact: true })).toHaveCount(0)
})

test('지점 없는 총관리자의 기존 URL과 기록은 전체 목록을 연다', async ({ page }) => {
  await mockSession(page)
  const session: AdminSession = {
    admin: superAdmin,
    dojos: [],
    csrfToken: 'synthetic-management-csrf',
    expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
  }
  await page.route('**/api/admin/me', (route) => route.fulfill({ json: session }))
  const requests: string[] = []
  await page.route('**/api/admin/admins', (route) => {
    requests.push(route.request().url())
    return route.fulfill({ json: initialDirectory() })
  })
  await page.goto('/admin/accounts?page=2')
  await expect(page.getByText('request@example.test', { exact: true })).toBeVisible()
  await expect(page.getByRole('navigation', { name: '관리자 목록 페이지' })).toHaveCount(0)
  await page.goto('/admin/accounts?page=1000')
  await page.goBack()
  await expect(page).toHaveURL(/page=2$/)
  await expect(page.getByText('request@example.test', { exact: true })).toBeVisible()
  await page.goForward()
  await expect(page).toHaveURL(/page=1000$/)
  expect(requests.length).toBeGreaterThan(0)
  expect(requests.every((url) => new URL(url).search === '')).toBe(true)
})

test('저장 확정 후 재조회 중에는 이전 목록과 변경 폼을 숨긴다', async ({ page }) => {
  await mockSession(page)
  let saved = false
  let releaseRefresh: () => void = () => undefined
  let markRefresh: () => void = () => undefined
  const waitingRefresh = new Promise<void>((resolve) => {
    releaseRefresh = resolve
  })
  const refreshStarted = new Promise<void>((resolve) => {
    markRefresh = resolve
  })
  await page.route('**/api/admin/admins', async (route) => {
    if (saved) {
      markRefresh()
      await waitingRefresh
    }
    return route.fulfill({ json: initialDirectory() })
  })
  await page.route('**/api/admin/admins/synthetic-branch', (route) => {
    saved = true
    return route.fulfill({
      json: { admin: { ...branchAdmin, version: 2 } } satisfies { admin: ManagedAdmin },
    })
  })
  try {
    await page.goto('/admin/accounts')
    await page.getByRole('button', { name: '가상 지점 관리자 권한 설정' }).click()
    await page.getByRole('button', { name: '권한 변경 저장', exact: true }).click()
    await refreshStarted
    await expect(
      page.getByRole('status').filter({ hasText: '관리자 목록을 불러오는 중' }),
    ).toBeVisible()
    await expect(page.getByRole('button', { name: '가상 지점 관리자 권한 설정' })).toHaveCount(0)
    await expect(page.getByRole('form', { name: '관리자 권한 변경' })).toHaveCount(0)
    releaseRefresh()
    await expect(page.getByRole('button', { name: '가상 지점 관리자 권한 설정' })).toBeVisible()
  } finally {
    releaseRefresh()
  }
})

test('권한 저장 후 목록 재조회 실패는 이전 목록을 최신 권한처럼 표시하지 않는다', async ({
  page,
}) => {
  await mockSession(page)
  let saved = false
  let recovered = false
  let writes = 0
  await page.route('**/api/admin/admins', (route) => {
    if (saved && !recovered)
      return route.fulfill({
        status: 503,
        json: { code: 'DATABASE_UNAVAILABLE', message: '목록 확인 실패' },
      })
    return route.fulfill({ json: initialDirectory() })
  })
  await page.route('**/api/admin/admins/synthetic-branch', (route) => {
    writes += 1
    saved = true
    return route.fulfill({ json: { admin: { ...branchAdmin, version: 2 } } })
  })
  await page.goto('/admin/accounts')
  await page.getByRole('button', { name: '가상 지점 관리자 권한 설정' }).click()
  await page.getByRole('button', { name: '권한 변경 저장', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText('목록 확인 실패')
  await expect(page.getByText('request@example.test', { exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: '가상 지점 관리자 권한 설정' })).toHaveCount(0)
  await expect(page.getByText('등록된 관리자가 없습니다.')).toHaveCount(0)
  await expect(page.getByRole('form', { name: '관리자 권한 변경' })).toHaveCount(0)
  await expect(
    page.getByRole('status').filter({ hasText: '관리자 권한을 저장했습니다.' }),
  ).toBeVisible()
  recovered = true
  await page.getByRole('button', { name: '목록 다시 조회' }).click()
  await expect(page.getByRole('button', { name: '가상 지점 관리자 권한 설정' })).toBeVisible()
  expect(writes).toBe(1)
})
