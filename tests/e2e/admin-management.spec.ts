import { verifyAdminListScroll } from './admin-list-scroll.ts'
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
  await expect(
    form.getByText('승인하면 이 계정으로 로그인하고 관리자 기능을 사용할 수 있습니다.'),
  ).toBeVisible()
  await form.getByRole('checkbox', { name: '수원점' }).check()
  await form.getByRole('button', { name: '취소' }).click()
  await page.getByRole('button', { name: '가상 신청자 승인 설정' }).click()
  await expect(form.getByRole('checkbox', { name: '수원점' })).not.toBeChecked()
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
  const row = page
    .locator('.account-registered-table tbody tr')
    .filter({ hasText: '가상 지점 관리자' })
  await expect(row.getByText('사용 허용', { exact: true })).toHaveAttribute('data-slot', 'badge')
  await page.getByRole('button', { name: '가상 지점 관리자 권한 설정' }).click()
  const form = page.getByRole('form', { name: '관리자 권한 변경' })
  await form.getByRole('checkbox', { name: '수원점' }).uncheck()
  await form.getByRole('checkbox', { name: '계정 사용 허용' }).uncheck()
  await form.getByRole('button', { name: '취소' }).click()
  await page.getByRole('button', { name: '가상 지점 관리자 권한 설정' }).click()
  await expect(form.getByRole('checkbox', { name: '수원점' })).toBeChecked()
  await expect(form.getByRole('checkbox', { name: '계정 사용 허용' })).toBeChecked()
  await form.getByRole('checkbox', { name: '수원점' }).uncheck()
  await form.getByRole('checkbox', { name: '계정 사용 허용' }).uncheck()
  await form.getByRole('button', { name: '권한 변경 저장' }).click()
  await expect(row.getByText('배정된 지점 없음', { exact: true })).toBeVisible()
  await expect(row.getByText('사용 중지', { exact: true })).toHaveAttribute('data-slot', 'badge')
})

test('버전 충돌은 저장 성공으로 표시하지 않고 새로고침 후 목록을 확인한다', async ({ page }) => {
  await mockSession(page)
  const directory = initialDirectory()
  await page.route('**/api/admin/admins', (route) => route.fulfill({ json: directory }))
  await page.route('**/api/admin/admins/synthetic-branch', (route) =>
    route.fulfill({
      status: 409,
      json: { code: 'ADMIN_CONFLICT', message: '다른 관리자가 먼저 변경했습니다.' },
    }),
  )
  await page.goto('/admin/accounts')
  await page.getByRole('button', { name: '가상 지점 관리자 권한 설정' }).click()
  await page.getByRole('button', { name: '권한 변경 저장' }).click()
  const alert = page.getByRole('alertdialog', { name: '이번 변경은 저장되지 않았어요.' })
  await expect(alert).toContainText('다른 화면에서 먼저 저장한 내용이 있으니')
  await expect(alert.getByRole('button', { name: '최신 정보 확인', exact: true })).toBeFocused()
  await alert.getByRole('button', { name: '최신 정보 확인', exact: true }).click()
  await expect(alert).toHaveCount(0)
  await expect(page.getByRole('alert')).toHaveCount(0)
  await expect(page.getByText('관리자 권한을 저장했습니다.')).toHaveCount(0)
  await page
    .getByRole('dialog', { name: '관리자 권한 변경' })
    .getByRole('button', { name: '목록 다시 조회' })
    .click()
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
  const roleControl = page.getByRole('combobox', { name: '관리자 역할' })
  await roleControl.selectOption('branch_admin')
  await expect(roleControl).toHaveAccessibleDescription(
    '저장하면 관리자 계정 관리 권한이 해제됩니다. 선택한 지점만 조회할 수 있습니다.',
  )
  const branchChoices = page.getByRole('group', { name: '관리 지점 배정' })
  await expect(branchChoices).toHaveAccessibleDescription(
    '선택한 지점만 관리할 수 있습니다. 선택하지 않으면 모든 지점 접근 권한이 해제됩니다.',
  )
  const roleNotice = page.locator('[data-notice-tone=info]').filter({
    hasText: '저장하면 관리자 계정 관리 권한이 해제됩니다.',
  })
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 900 })
    const [roleBounds, branchBounds, noticeBounds] = await Promise.all([
      roleControl.boundingBox(),
      branchChoices.boundingBox(),
      roleNotice.boundingBox(),
    ])
    if (!roleBounds || !branchBounds || !noticeBounds)
      throw new Error('권한 안내의 배치를 확인할 수 없습니다.')
    expect(noticeBounds.x).toBeCloseTo(roleBounds.x)
    expect(noticeBounds.y).toBeGreaterThanOrEqual(roleBounds.y + roleBounds.height)
    if (width === 1280) expect(branchBounds.x).toBeGreaterThan(roleBounds.x)
    if (width === 390)
      expect(branchBounds.y).toBeGreaterThanOrEqual(noticeBounds.y + noticeBounds.height)
  }
  await page.getByRole('button', { name: '권한 변경 저장' }).click()
  await expect(page.getByRole('heading', { name: '총관리자 권한이 필요합니다' })).toBeFocused()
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

for (const { width, height } of [
  { width: 320, height: 568 },
  { width: 390, height: 844 },
  { width: 1280, height: 900 },
]) {
  test(`${width}px 긴 목록에서 동일 이름의 선택과 취소 초점을 유지한다`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width, height })
    await mockSession(page)
    const directory = initialDirectory()
    directory.requests = Array.from({ length: 22 }, (_, index) => ({
      ...directory.requests[0],
      id: `request-${index}`,
      name: '동명이인',
      email: `${'long'.repeat(12)}-${index}@example.test`,
    }))
    directory.admins = Array.from({ length: 22 }, (_, index) => ({
      ...branchAdmin,
      id: `admin-${index}`,
      name: '동명이인',
      email: `admin-${index}@example.test`,
      version: index + 1,
    }))
    const writes: string[] = []
    page.on('request', (request) => {
      if (
        new URL(request.url()).pathname.startsWith('/api/admin/admins') &&
        request.method() !== 'GET'
      )
        writes.push(request.method())
    })
    await page.route('**/api/admin/admins', (route) => route.fulfill({ json: directory }))
    await page.goto('/admin/accounts')
    const openers = page.getByRole('button', { name: '동명이인 승인 설정' })
    const registered = page.getByRole('button', { name: '동명이인 권한 설정' })
    const flow = width === 1280 ? 'list' : 'page'
    await verifyAdminListScroll(page, 'account-requests', openers.last(), flow)
    await verifyAdminListScroll(page, 'account-registered', registered.last(), flow)
    if (width === 1280) {
      await page.setViewportSize({ width, height: 320 })
      await verifyAdminListScroll(page, 'account-requests', openers.last(), 'page-and-list')
      await verifyAdminListScroll(page, 'account-registered', registered.last(), 'page-and-list')
      await page.setViewportSize({ width, height })
    }

    await openers.first().focus()
    await page.keyboard.press('Enter')
    const dialog = page.getByRole('dialog', { name: '관리자 승인' })
    await expect(dialog).toBeVisible()
    await expect(dialog).toContainText('신청 번호: request-0')
    await expect(dialog.getByRole('combobox', { name: '관리자 역할' })).toBeFocused()
    await dialog.getByRole('button', { name: '닫기' }).focus()
    await page.keyboard.press('Shift+Tab')
    await expect(dialog.getByRole('button', { name: '관리자 승인 저장' })).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(dialog.getByRole('button', { name: '닫기' })).toBeFocused()
    await page.screenshot({ path: testInfo.outputPath(`approval-${width}.png`) })
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    await expect(openers.first()).toBeFocused()
    await openers.last().click()
    await expect(dialog).toContainText('신청 번호: request-21')
    await dialog.getByRole('button', { name: '취소' }).click()
    await expect(openers.last()).toBeFocused()
    const accountOpeners = page.getByRole('button', { name: '동명이인 권한 설정' })
    await accountOpeners.first().click()
    const accountDialog = page.getByRole('dialog', { name: '관리자 권한 변경' })
    await expect(accountDialog).toContainText('admin-0@example.test')
    await expect(accountDialog.getByRole('checkbox', { name: '계정 사용 허용' })).toBeFocused()
    await accountDialog.getByRole('button', { name: '닫기' }).focus()
    await page.keyboard.press('Shift+Tab')
    await expect(accountDialog.getByRole('button', { name: '권한 변경 저장' })).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(accountDialog.getByRole('button', { name: '닫기' })).toBeFocused()
    await page.screenshot({ path: testInfo.outputPath(`account-${width}.png`) })
    await accountDialog.getByRole('button', { name: '닫기' }).click()
    await expect(accountOpeners.first()).toBeFocused()
    await accountOpeners.last().click()
    await expect(accountDialog).toContainText('admin-21@example.test')
    await page.keyboard.press('Escape')
    await expect(accountOpeners.last()).toBeFocused()
    expect(writes).toEqual([])
  })
}

test('요청 대기와 응답 유실은 중복 저장을 막고 목록만 명시 재조회한다', async ({ page }) => {
  await mockSession(page)
  let writes = 0
  let release: () => void = () => undefined
  let started: () => void = () => undefined
  const waiting = new Promise<void>((resolve) => {
    release = resolve
  })
  const requestStarted = new Promise<void>((resolve) => {
    started = resolve
  })
  await page.route('**/api/admin/admins', (route) => route.fulfill({ json: initialDirectory() }))
  await page.route('**/api/admin/admins/synthetic-branch', async (route) => {
    writes += 1
    expect(route.request().postDataJSON()).toEqual({
      version: 1,
      role: 'branch_admin',
      enabled: true,
      dojoIds: ['rouge-suwon'],
    })
    expect(route.request().headers()['x-csrf-token']).toBe('synthetic-management-csrf')
    started()
    await waiting
    await route.abort('connectionreset')
  })
  try {
    await page.goto('/admin/accounts')
    const returnLink = page.getByRole('link', { name: '도장 관리로', exact: true })
    await expect(returnLink).toHaveAttribute('href', '/admin/suwon')
    expect((await returnLink.boundingBox())?.height).toBeGreaterThanOrEqual(44)
    await page.getByRole('button', { name: '가상 지점 관리자 권한 설정' }).click()
    const dialog = page.getByRole('dialog', { name: '관리자 권한 변경' })
    await dialog.getByRole('button', { name: '권한 변경 저장' }).click()
    await requestStarted
    await expect(dialog.getByRole('button', { name: '닫기' })).toBeDisabled()
    await expect(dialog.getByRole('button', { name: '취소' })).toBeDisabled()
    await expect(dialog.getByRole('button', { name: '저장 중…' })).toBeDisabled()
    await page.keyboard.press('Escape')
    await expect(dialog).toBeVisible()
    release()
    await expect(dialog.getByRole('alert')).toContainText('저장 결과를 확인하지 못했습니다')
    await expect(dialog.getByRole('button', { name: '권한 변경 저장' })).toBeDisabled()
    await dialog.getByRole('button', { name: '취소' }).click()
    await expect(page.getByRole('button', { name: '가상 지점 관리자 권한 설정' })).toBeDisabled()
    await expect(page.getByRole('button', { name: '목록 다시 조회' })).toBeFocused()
    await page.getByRole('button', { name: '목록 다시 조회' }).click()
    await expect(page.getByRole('button', { name: '가상 지점 관리자 권한 설정' })).toBeEnabled()
    expect(writes).toBe(1)
  } finally {
    release()
  }
})

test('동명이인의 마지막 행을 ID와 버전으로 저장하고 사라진 신청 뒤 성공 안내에 초점을 둔다', async ({
  page,
}) => {
  await mockSession(page)
  let directory = initialDirectory()
  directory = {
    ...directory,
    requests: [
      { ...directory.requests[0], id: 'first', name: '동명이인', email: 'first@example.test' },
      { ...directory.requests[0], id: 'last', name: '동명이인', email: 'last@example.test' },
    ],
    admins: [superAdmin, { ...branchAdmin, id: 'last-admin', name: '동명이인', version: 7 }],
  }
  const writes: string[] = []
  await page.route('**/api/admin/admins', (route) => {
    if (route.request().method() === 'GET') return route.fulfill({ json: directory })
    expect(route.request().method()).toBe('POST')
    writes.push(route.request().method())
    expect(route.request().postDataJSON()).toEqual({
      requestId: 'last',
      role: 'branch_admin',
      dojoIds: [],
    })
    directory = {
      ...directory,
      requests: directory.requests.filter((request) => request.id !== 'last'),
    }
    return route.fulfill({ status: 201, json: { admin: { ...branchAdmin, id: 'approved' } } })
  })
  await page.route('**/api/admin/admins/last-admin', (route) => {
    expect(route.request().method()).toBe('PATCH')
    writes.push(route.request().method())
    expect(route.request().postDataJSON()).toEqual({
      version: 7,
      role: 'branch_admin',
      enabled: false,
      dojoIds: ['rouge-suwon'],
    })
    const updated = { ...directory.admins[1], version: 8, enabled: false }
    directory = { ...directory, admins: [directory.admins[0], updated] }
    return route.fulfill({ json: { admin: updated } })
  })
  await page.goto('/admin/accounts')
  await page.getByRole('button', { name: '동명이인 승인 설정' }).last().click()
  await page.getByRole('button', { name: '관리자 승인 저장' }).click()
  const notice = page.getByRole('status').filter({ hasText: '관리자 권한을 저장했습니다' })
  await expect(notice).toBeFocused()
  await expect(page.getByText('last@example.test', { exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: '동명이인 권한 설정' }).click()
  await page.getByRole('checkbox', { name: '계정 사용 허용' }).uncheck()
  await page.getByRole('button', { name: '권한 변경 저장' }).click()
  await expect.poll(() => writes).toEqual(['POST', 'PATCH'])
  const row = page.locator('.account-registered-table tbody tr').filter({ hasText: '동명이인' })
  await expect(row.getByText('수원점', { exact: true })).toBeVisible()
  await expect(row.getByText('사용 중지', { exact: true })).toHaveAttribute('data-slot', 'badge')
})

for (const rejection of [
  { status: 401, code: 'SESSION_EXPIRED' },
  { status: 403, code: 'FORBIDDEN' },
]) {
  test(`저장 중 확인된 ${rejection.status} 거절은 보호 목록을 폐기하고 재전송하지 않는다`, async ({
    page,
  }) => {
    await mockSession(page)
    let writes = 0
    await page.route('**/api/admin/admins', (route) => route.fulfill({ json: initialDirectory() }))
    await page.route('**/api/admin/admins/synthetic-branch', (route) => {
      writes += 1
      return route.fulfill({
        status: rejection.status,
        json: { code: rejection.code, message: '접근 거절' },
      })
    })
    await page.goto('/admin/accounts')
    await page.getByRole('button', { name: '가상 지점 관리자 권한 설정' }).click()
    await page.getByRole('button', { name: '권한 변경 저장' }).click()
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(page.getByText('request@example.test', { exact: true })).toHaveCount(0)
    expect(writes).toBe(1)
  })
}

test('자기 계정 저장 응답이 유실되면 명시 재조회에서 세션 버전도 갱신한다', async ({ page }) => {
  let currentAdmin = superAdmin
  await mockSession(page, () => currentAdmin)
  let checks = 0
  let writes = 0
  page.on('request', (request) => {
    if (new URL(request.url()).pathname === '/api/admin/me') checks += 1
  })
  await page.route('**/api/admin/admins', (route) =>
    route.fulfill({ json: { ...initialDirectory(), admins: [currentAdmin, branchAdmin] } }),
  )
  await page.route('**/api/admin/admins/synthetic-super', (route) => {
    writes += 1
    if (writes === 1) {
      currentAdmin = { ...superAdmin, version: 2 }
      return route.abort('connectionreset')
    }
    expect(route.request().postDataJSON().version).toBe(2)
    currentAdmin = { ...superAdmin, version: 3 }
    return route.fulfill({ json: { admin: currentAdmin } })
  })
  await page.goto('/admin/accounts')
  await page.getByRole('button', { name: '가상 총관리자 권한 설정' }).click()
  const before = checks
  await page.getByRole('button', { name: '권한 변경 저장' }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.getByText('request@example.test', { exact: true })).toHaveCount(0)
  await expect(page.getByRole('alert')).toContainText('저장 결과를 확인하지 못했습니다')
  expect(checks).toBe(before)
  await page.getByRole('button', { name: '목록 다시 조회' }).click()
  await expect.poll(() => checks).toBe(before + 1)
  await expect(page.getByRole('link', { name: '도장 관리로' })).toBeVisible()
  await expect(page.getByRole('button', { name: '로그아웃' })).toBeVisible()
  expect(writes).toBe(1)
  await page.getByRole('button', { name: '가상 총관리자 권한 설정' }).click()
  await page.getByRole('button', { name: '권한 변경 저장' }).click()
  await expect.poll(() => writes).toBe(2)
})

test.describe('터치 화면의 모달', () => {
  test.use({ hasTouch: true, viewport: { width: 320, height: 568 } })
  test('배경을 조작하지 않고 모달의 취소에 도달한다', async ({ page }) => {
    await mockSession(page)
    await page.route('**/api/admin/admins', (route) => route.fulfill({ json: initialDirectory() }))
    await page.goto('/admin/accounts')
    const opener = page.getByRole('button', { name: '가상 신청자 승인 설정' })
    await opener.tap()
    const dialog = page.getByRole('dialog', { name: '관리자 승인' })
    await expect(dialog).toBeVisible()
    await page.touchscreen.tap(2, 2)
    await expect(dialog).toBeVisible()
    await dialog.getByRole('button', { name: '취소' }).tap()
    await expect(opener).toBeFocused()
  })
})

for (const outcome of ['demoted', 'disabled'] as const) {
  test(`자기 계정 ${outcome} 저장 응답 유실은 명시 확인 전 보호 정보를 숨긴다`, async ({
    page,
  }) => {
    let committed = false
    let checks = 0
    let writes = 0
    let releaseCheck: () => void = () => undefined
    let startedCheck: () => void = () => undefined
    const waiting = new Promise<void>((resolve) => {
      releaseCheck = resolve
    })
    const started = new Promise<void>((resolve) => {
      startedCheck = resolve
    })
    await mockSession(page)
    await page.route('**/api/admin/me', async (route) => {
      checks += 1
      if (!committed)
        return route.fulfill({
          json: {
            admin: superAdmin,
            dojos,
            csrfToken: 'synthetic-management-csrf',
            expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
          },
        })
      startedCheck()
      await waiting
      if (outcome === 'disabled')
        return route.fulfill({
          status: 401,
          json: { code: 'SESSION_EXPIRED', message: '세션이 만료되었습니다.' },
        })
      return route.fulfill({
        json: {
          admin: { ...superAdmin, role: 'branch_admin', version: 2 },
          dojos: [],
          csrfToken: 'synthetic-management-csrf',
          expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
        },
      })
    })
    await page.route('**/api/admin/admins', (route) => route.fulfill({ json: initialDirectory() }))
    await page.route('**/api/admin/admins/synthetic-super', (route) => {
      expect(route.request().method()).toBe('PATCH')
      expect(route.request().headers()['x-csrf-token']).toBe('synthetic-management-csrf')
      expect(route.request().postDataJSON()).toEqual({
        version: 1,
        role: outcome === 'demoted' ? 'branch_admin' : 'super_admin',
        enabled: outcome !== 'disabled',
        dojoIds: [],
      })
      writes += 1
      committed = true
      return route.abort('connectionreset')
    })
    try {
      await page.goto('/admin/accounts')
      await page.getByRole('button', { name: '가상 총관리자 권한 설정' }).click()
      if (outcome === 'demoted')
        await page.getByRole('combobox', { name: '관리자 역할' }).selectOption('branch_admin')
      if (outcome === 'disabled')
        await page.getByRole('checkbox', { name: '계정 사용 허용' }).uncheck()
      const before = checks
      await page.getByRole('button', { name: '권한 변경 저장' }).click()
      await expect(page.getByRole('dialog')).toHaveCount(0)
      await expect(page.getByText('request@example.test', { exact: true })).toHaveCount(0)
      await expect(page.getByText('super@example.test', { exact: true })).toHaveCount(0)
      await expect(page.getByRole('link', { name: '도장 관리로' })).toHaveCount(0)
      await expect(page.getByRole('button', { name: '로그아웃' })).toHaveCount(0)
      await expect(page.getByRole('button', { name: '목록 다시 조회' })).toBeFocused()
      expect(checks).toBe(before)
      expect(writes).toBe(1)
      await page.getByRole('button', { name: '목록 다시 조회' }).click()
      await started
      expect(checks).toBe(before + 1)
      expect(writes).toBe(1)
      releaseCheck()
      if (outcome === 'demoted')
        await expect(
          page.getByRole('heading', { name: '총관리자 권한이 필요합니다' }),
        ).toBeFocused()
      if (outcome === 'disabled') await expect(page).toHaveURL(/\/login$/)
      await expect(page.getByText('request@example.test', { exact: true })).toHaveCount(0)
      expect(writes).toBe(1)
    } finally {
      releaseCheck()
    }
  })
}

test('미확정 뒤 목록 재조회 대기·실패에서는 중복 조회와 쓰기를 막고 성공한 목록만 연다', async ({
  page,
}) => {
  await mockSession(page)
  let writes = 0
  let recovering = false
  let attempts = 0
  let release: () => void = () => undefined
  let started: () => void = () => undefined
  const waiting = new Promise<void>((resolve) => {
    release = resolve
  })
  const startedRefresh = new Promise<void>((resolve) => {
    started = resolve
  })
  await page.route('**/api/admin/admins', async (route) => {
    if (!recovering) return route.fulfill({ json: initialDirectory() })
    attempts += 1
    if (attempts === 1) {
      started()
      await waiting
      return route.fulfill({
        status: 503,
        json: { code: 'DATABASE_UNAVAILABLE', message: '목록 확인 실패' },
      })
    }
    return route.fulfill({ json: initialDirectory() })
  })
  await page.route('**/api/admin/admins/synthetic-branch', (route) => {
    writes += 1
    recovering = true
    return route.abort('connectionreset')
  })
  try {
    await page.goto('/admin/accounts')
    await page.getByRole('button', { name: '가상 지점 관리자 권한 설정' }).click()
    await page.getByRole('button', { name: '권한 변경 저장' }).click()
    const dialog = page.getByRole('dialog', { name: '관리자 권한 변경' })
    await expect(dialog.getByRole('alert')).toBeVisible()
    await dialog.getByRole('button', { name: '취소' }).click()
    const retry = page.getByRole('button', { name: '목록 다시 조회' })
    await retry.click()
    await startedRefresh
    await expect(retry).toBeDisabled()
    expect(attempts).toBe(1)
    release()
    await expect(page.getByRole('alert')).toContainText('목록 확인 실패')
    await expect(retry).toBeEnabled()
    await expect(page.getByRole('button', { name: '가상 지점 관리자 권한 설정' })).toHaveCount(0)
    await retry.click()
    await expect(page.getByRole('button', { name: '가상 지점 관리자 권한 설정' })).toBeEnabled()
    expect(attempts).toBe(2)
    expect(writes).toBe(1)
  } finally {
    release()
  }
})

test.describe('작은 권한 모달 입력 접근', () => {
  test.use({ hasTouch: true })
  for (const { width, height } of [
    { width: 320, height: 568 },
    { width: 568, height: 320 },
  ]) {
    test(`${width}×${height}에서 활성 영향과 지점·취소·저장에 접근한다`, async ({
      page,
    }, testInfo) => {
      await page.setViewportSize({ width, height })
      await mockSession(page)
      await page.route('**/api/admin/admins', (route) =>
        route.fulfill({ json: initialDirectory() }),
      )
      let writes = 0
      await page.route('**/api/admin/admins/synthetic-branch', (route) => {
        writes += 1
        return route.fulfill({ json: { admin: { ...branchAdmin, version: 2 } } })
      })
      await page.goto('/admin/accounts')
      await page.getByRole('button', { name: '가상 지점 관리자 권한 설정' }).tap()
      const dialog = page.getByRole('dialog', { name: '관리자 권한 변경' })
      const enabled = dialog.getByRole('checkbox', { name: '계정 사용 허용' })
      const impact = dialog.getByText('사용 허용을 해제하면 로그인과 관리자 접근을 중지합니다.')
      await expect(enabled).toBeFocused()
      await expect(enabled).toHaveAccessibleDescription(
        '사용 허용을 해제하면 로그인과 관리자 접근을 중지합니다.',
      )
      await expect(enabled).toBeInViewport({ ratio: 1 })
      if (width === 320) await expect(impact).toBeInViewport({ ratio: 1 })
      await impact.scrollIntoViewIfNeeded()
      await expect(impact).toBeInViewport({ ratio: 1 })
      await page.screenshot({ path: testInfo.outputPath('account-impact.png') })
      await enabled.tap()
      await dialog.getByRole('combobox', { name: '관리자 역할' }).focus()
      await page.keyboard.press('Tab')
      await expect(dialog.getByRole('checkbox', { name: '수원점' })).toBeFocused()
      await dialog.getByRole('checkbox', { name: '광주점' }).tap()
      await expect(dialog.getByRole('checkbox', { name: '광주점' })).toBeChecked()
      await dialog.getByRole('button', { name: '취소' }).focus()
      await page.keyboard.press('Tab')
      await expect(dialog.getByRole('button', { name: '권한 변경 저장' })).toBeFocused()
      await dialog.getByRole('button', { name: '취소' }).tap()
      await expect(dialog).toHaveCount(0)
      expect(writes).toBe(0)
      await page.getByRole('button', { name: '가상 지점 관리자 권한 설정' }).tap()
      await dialog.getByRole('button', { name: '권한 변경 저장' }).tap()
      await expect.poll(() => writes).toBe(1)
    })
  }
})

test('확정 입력 오류를 취소하면 다른 대상과 재열기에 오류를 넘기지 않는다', async ({ page }) => {
  await mockSession(page)
  await page.route('**/api/admin/admins', (route) => route.fulfill({ json: initialDirectory() }))
  await page.route('**/api/admin/admins/synthetic-branch', (route) =>
    route.fulfill({ status: 400, json: { code: 'INVALID_INPUT', message: '이 대상의 입력 오류' } }),
  )
  await page.goto('/admin/accounts')
  const opener = page.getByRole('button', { name: '가상 지점 관리자 권한 설정' })
  await opener.click()
  await page.getByRole('button', { name: '권한 변경 저장' }).click()
  await expect(page.getByRole('dialog').getByRole('alert')).toContainText('이 대상의 입력 오류')
  await page.getByRole('dialog').getByRole('button', { name: '취소' }).click()
  await page.getByRole('button', { name: '가상 신청자 승인 설정' }).click()
  await expect(page.getByRole('dialog').getByRole('alert')).toHaveCount(0)
  await page.getByRole('dialog').getByRole('button', { name: '취소' }).click()
  await opener.click()
  await expect(page.getByRole('dialog').getByRole('alert')).toHaveCount(0)
})

test('관리자 승인 불가와 별도 같은 이메일 계정은 기존 안내를 표시한다', async ({ page }) => {
  await mockSession(page)
  let directory = initialDirectory()
  let writes = 0
  await page.route('**/api/admin/admins', (route) => {
    if (route.request().method() === 'GET') return route.fulfill({ json: directory })
    writes += 1
    const [request] = directory.requests
    directory = {
      ...directory,
      requests: [],
      admins: [
        ...directory.admins,
        {
          ...branchAdmin,
          id: 'synthetic-same-email',
          name: '별도 가상 계정',
          email: request.email,
        },
      ],
    }
    return route.fulfill({
      status: 409,
      json: { code: 'REQUEST_UNAVAILABLE', message: '승인할 수 없는 신청입니다.' },
    })
  })
  await page.goto('/admin/accounts')
  await page.getByRole('button', { name: '가상 신청자 승인 설정' }).click()
  const form = page.getByRole('form', { name: '관리자 승인', exact: true })
  await form.getByRole('button', { name: '관리자 승인 저장', exact: true }).click()
  const warning = page.getByRole('alertdialog', { name: '이번 변경은 저장되지 않았어요.' })
  await expect(form.getByRole('alert')).toContainText('승인할 수 없는 신청입니다.')
  await expect(warning).toHaveCount(0)
  expect(writes).toBe(1)
})

test('확정 관리자 버전 충돌 뒤 목록 조회 실패는 B안에서 안내하고 저장을 차단한다', async ({
  page,
}) => {
  await mockSession(page)
  const directory = initialDirectory()
  let writes = 0
  let rejectNextRead = false
  await page.route('**/api/admin/admins', (route) => {
    if (rejectNextRead) {
      rejectNextRead = false
      return route.fulfill({ status: 503, json: { code: 'DATABASE_UNAVAILABLE' } })
    }
    return route.fulfill({ json: directory })
  })
  await page.route('**/api/admin/admins/synthetic-branch', (route) => {
    writes += 1
    rejectNextRead = true
    return route.fulfill({
      status: 409,
      json: { code: 'ADMIN_CONFLICT', message: '관리자 정보가 변경되었습니다.' },
    })
  })
  await page.goto('/admin/accounts')
  await page.getByRole('button', { name: '가상 지점 관리자 권한 설정' }).click()
  const form = page.getByRole('form', { name: '관리자 권한 변경', exact: true })
  await form.getByRole('checkbox', { name: '수원점' }).uncheck()
  await form.getByRole('button', { name: '권한 변경 저장', exact: true }).click()
  const notice = page.getByRole('alertdialog', { name: '이번 변경은 저장되지 않았어요.' })
  await expect(notice).toHaveAccessibleDescription(
    '최신 내용을 불러오지 못했어요. 잠시 후 다시 조회해 주세요.',
  )
  await notice.getByRole('button', { name: '확인', exact: true }).click()
  await expect(form.getByRole('checkbox', { name: '수원점' })).not.toBeChecked()
  await expect(form.getByRole('button', { name: '권한 변경 저장', exact: true })).toBeDisabled()
  await expect(form.getByRole('button', { name: '목록 다시 조회', exact: true })).toBeFocused()
  expect(writes).toBe(1)
})
