import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import type { Branch } from '../../src/config/branches.ts'
import type { AdminSession } from '../../src/domain/admin.ts'
import type { BranchPreviewData } from '../../src/domain/types.ts'

const suwon: Branch = { id: 'rouge-suwon', slug: 'suwon', name: '서버 수원점' }
const gwangju: Branch = { id: 'rouge-gwangju', slug: 'gwangju', name: '서버 광주점' }
const busan: Branch = { id: 'synthetic-busan', slug: 'busan', name: '서버 부산점' }

function session(dojos: Branch[], version = 1): AdminSession {
  return {
    admin: {
      id: 'synthetic-permission-admin',
      name: '가상 권한 관리자',
      email: 'permission@example.test',
      role: 'branch_admin',
      version,
    },
    dojos,
    csrfToken: 'synthetic-permission-csrf',
    expiresAt: new Date(Date.now() + 60 * 60 * 1_000).toISOString(),
  }
}

function snapshot(branchId: string, name: string): BranchPreviewData {
  return {
    branchId,
    members: [
      {
        id: `synthetic-member-${branchId}`,
        branchId,
        name,
        phone: '01000001234',
        belt: 'white',
        stripes: 0,
        note: '권한 UI 검증용 가상 자료',
      },
    ],
    products: [],
    metadata: {
      source: 'd1',
      environment: 'test',
      dataset: 'synthetic-v1',
      loadedAt: '2026-10-05T00:00:00.000Z',
      referenceDate: '2026-10-05',
      today: '2026-10-05',
    },
  }
}

function directory(branchId: string, name: string) {
  return {
    branchId,
    members: snapshot(branchId, name).members.map((member) => ({
      ...member,
      registeredDate: '2026-10-05',
      withdrawnAt: null,
      version: 1,
      status: 'none',
    })),
    today: '2026-10-05',
    environment: 'test',
  }
}

/** 서버 세션·조회 응답의 화면 계약을 검증한다. 실제 D1 권한 판정은 Workers 통합 검증 대상이다. */
async function mockSession(page: Page, currentSession: () => AdminSession | undefined) {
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
    const account = currentSession()
    if (!account)
      return route.fulfill({
        status: 401,
        json: { code: 'AUTH_REQUIRED', message: '로그인이 필요합니다.' },
      })
    return route.fulfill({ json: account })
  })
  await page.route('**/api/admin/auth/challenge', (route) =>
    route.fulfill({
      status: 503,
      json: {
        code: 'TEST_LOGIN_DISABLED',
        message: 'UI 검증에서 실제 Google 로그인을 시작하지 않습니다.',
      },
    }),
  )
}

test('기본 관리자 경로와 지점 선택은 서버에서 허용한 지점만 사용한다', async ({ page }) => {
  await mockSession(page, () => session([busan, gwangju]))
  const requestedBranches: string[] = []
  // #15 이후 인증 홈은 가상 회원 조회가 아니라 실제 집계 API를 사용한다.
  await page.route('**/api/admin/dojos/*/dashboard', (route) => {
    const id = new URL(route.request().url()).pathname.split('/').at(-2) ?? ''
    requestedBranches.push(id)
    expect(route.request().headers()['x-bjj-admin-version']).toBe('1')
    return route.fulfill({
      json: {
        branchId: id,
        today: '2026-10-07',
        expiryThrough: '2026-10-14',
        attendanceCount: 0,
        activeCount: 0,
        expiringCount: 0,
        members: [],
      },
    })
  })
  await page.goto('/admin')
  await expect(page).toHaveURL(/\/admin\/busan$/)
  const selector = page.getByRole('combobox', { name: '관리 지점' })
  await expect(selector.getByRole('option')).toHaveText(['서버 부산점', '서버 광주점'])
  await expect.poll(() => requestedBranches.includes(busan.id)).toBe(true)
  await selector.selectOption('gwangju')
  await expect(page).toHaveURL(/\/admin\/gwangju$/)
  await expect.poll(() => requestedBranches.includes(gwangju.id)).toBe(true)
  expect(requestedBranches).toContain(busan.id)
  expect(requestedBranches).not.toContain(suwon.id)
})

test('배정되지 않은 지점의 직접 URL은 회원 조회 전에 차단한다', async ({ page }) => {
  await mockSession(page, () => session([gwangju]))
  const memberRequests: string[] = []
  page.on('request', (request) => {
    if (
      request.url().includes('/api/preview/branches/') ||
      request.url().includes('/api/admin/dojos/')
    )
      memberRequests.push(request.url())
  })
  await page.goto('/admin/suwon/members')
  await expect(page.getByRole('heading', { name: '이 지점에 접근할 수 없습니다' })).toBeVisible()
  await expect(page.getByRole('link', { name: '서버 광주점 열기' })).toBeVisible()
  await expect(page.getByRole('button', { name: '로그아웃', exact: true })).toBeVisible()
  expect(memberRequests).toEqual([])
})

test('배정 지점이 없는 관리자는 기본 경로에서 안내와 로그아웃을 사용한다', async ({ page }) => {
  await mockSession(page, () => session([]))
  const memberRequests: string[] = []
  page.on('request', (request) => {
    if (
      request.url().includes('/api/preview/branches/') ||
      request.url().includes('/api/admin/dojos/')
    )
      memberRequests.push(request.url())
  })
  await page.goto('/admin')
  await expect(page.getByRole('heading', { name: '배정된 지점이 없습니다' })).toBeVisible()
  await expect(page.getByRole('button', { name: '권한 다시 확인' })).toBeVisible()
  await expect(page.getByRole('button', { name: '로그아웃', exact: true })).toBeVisible()
  expect(memberRequests).toEqual([])
})

test('지점 없는 총관리자는 지점 안내에서 관리자 계정 관리로 이동할 수 있다', async ({ page }) => {
  const account = session([])
  await mockSession(page, () => ({ ...account, admin: { ...account.admin, role: 'super_admin' } }))
  await page.goto('/admin')
  await expect(page.getByRole('link', { name: '관리자 계정 관리', exact: true })).toHaveAttribute(
    'href',
    '/admin/accounts',
  )
})

test('조회 403은 재확인 없이 이전 회원을 제거하고 권한 오류를 표시한다', async ({ page }) => {
  let checks = 0
  page.on('request', (request) => {
    if (new URL(request.url()).pathname === '/api/admin/me') checks += 1
  })
  let account = session([suwon, gwangju])
  await mockSession(page, () => account)
  let denied = false
  await page.route('**/api/admin/dojos/rouge-gwangju/members?*', (route) => {
    if (denied) {
      account = session([suwon], 2)
      return route.fulfill({
        status: 403,
        json: { code: 'BRANCH_FORBIDDEN', message: '이 지점의 관리 권한이 없습니다.' },
      })
    }
    return route.fulfill({ json: directory(gwangju.id, '가상 회수 대상 회원') })
  })
  await page.route('**/api/admin/dojos/rouge-suwon/members?*', (route) =>
    route.fulfill({ json: directory(suwon.id, '가상 허용 회원') }),
  )
  await page.goto('/admin/gwangju/members')
  await expect(page.getByText('가상 회수 대상 회원', { exact: true })).toBeVisible()
  denied = true
  const before = checks
  await page.getByRole('textbox', { name: '회원 이름 또는 전화번호 검색' }).fill('가상')
  await expect(page).toHaveURL(/\/login$/)
  await expect(page.getByRole('alert')).toContainText('관리 권한을 확인하지 못했습니다')
  await expect(page.getByText('가상 회수 대상 회원', { exact: true })).toHaveCount(0)
  expect(checks).toBe(before)
})

test('계정 중지 401은 이전 회원 정보를 지우고 로그인 화면으로 이동한다', async ({ page }) => {
  let account: AdminSession | undefined = session([suwon])
  await mockSession(page, () => account)
  let disabled = false
  await page.route('**/api/admin/dojos/rouge-suwon/members?*', (route) => {
    if (disabled) {
      account = undefined
      return route.fulfill({
        status: 401,
        json: { code: 'AUTH_REQUIRED', message: '로그인이 필요합니다.' },
      })
    }
    return route.fulfill({ json: directory(suwon.id, '가상 비공개 회원') })
  })
  await page.goto('/admin/suwon/members')
  await expect(page.getByText('가상 비공개 회원', { exact: true })).toBeVisible()
  disabled = true
  await page.getByRole('textbox', { name: '회원 이름 또는 전화번호 검색' }).fill('가상')
  await expect(page).toHaveURL(/\/login$/)
  await expect(page.getByText('가상 비공개 회원', { exact: true })).toHaveCount(0)
})

test('권한 버전 409는 자동 재조회 없이 권한 오류를 표시한다', async ({ page }) => {
  let checks = 0
  page.on('request', (request) => {
    if (new URL(request.url()).pathname === '/api/admin/me') checks += 1
  })
  let account = session([suwon])
  await mockSession(page, () => account)
  await page.route('**/api/admin/dojos/rouge-suwon/members?*', (route) => {
    if (route.request().headers()['x-bjj-admin-version'] === '1') {
      account = session([suwon], 2)
      return route.fulfill({
        status: 409,
        json: { code: 'ADMIN_ACCESS_CHANGED', message: '관리 권한이 변경되었습니다.' },
      })
    }
    expect(route.request().headers()['x-bjj-admin-version']).toBe('2')
    return route.fulfill({ json: directory(suwon.id, '가상 최신 권한 회원') })
  })
  await page.goto('/admin/suwon/members')
  await expect(page).toHaveURL(/\/login$/)
  await expect(page.getByRole('alert')).toContainText('관리 권한을 확인하지 못했습니다')
  await expect(page.getByText('가상 최신 권한 회원')).toHaveCount(0)
  expect(checks).toBe(1)
})

for (const retry of [false, true]) {
  test(`새 이동에서 권한이 바뀌면 이전 ${retry ? '재조회' : '검색'} 응답을 표시하지 않는다`, async ({
    page,
  }) => {
    let account = session([suwon])
    await mockSession(page, () => account)
    let releaseOld: () => void = () => undefined
    const oldRequestWait = new Promise<void>((resolve) => {
      releaseOld = resolve
    })
    let retryRequested = false
    let oldRequests = 0
    let oldResponsesFinished = 0
    await page.route('**/api/admin/dojos/rouge-suwon/members?*', async (route) => {
      if (new URL(route.request().url()).searchParams.get('q') === '가상') {
        if (retry && !retryRequested)
          return route.fulfill({ status: 503, json: { code: 'DATABASE_UNAVAILABLE' } })
        oldRequests += 1
        await oldRequestWait
        await route
          .fulfill({ json: directory(suwon.id, '가상 이전 권한 회원') })
          .catch(() => undefined)
        oldResponsesFinished += 1
        return
      }
      await route.fulfill({ json: directory(suwon.id, '가상 최초 회원') })
    })
    try {
      await page.goto('/admin/suwon/members')
      await expect(page.getByText('가상 최초 회원', { exact: true })).toBeVisible()
      await page.getByRole('textbox', { name: '회원 이름 또는 전화번호 검색' }).fill('가상')
      if (retry) {
        const button = page.getByRole('button', { name: '다시 조회', exact: true })
        await expect(button).toBeEnabled()
        retryRequested = true
        await button.click()
      }
      await expect.poll(() => oldRequests).toBeGreaterThan(0)
      account = session([suwon], 2)
      await page.getByRole('link', { name: '도장 현황', exact: true }).click()
      await expect(page).toHaveURL(/\/login$/)
      releaseOld()
      await expect.poll(() => oldResponsesFinished).toBe(oldRequests)
      await expect(page.getByText('가상 이전 권한 회원', { exact: true })).toHaveCount(0)
      await expect(page.getByRole('alert')).toBeVisible()
    } finally {
      releaseOld()
    }
  })
}
