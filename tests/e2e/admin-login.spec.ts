import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import type { AdminSession } from '../../src/domain/admin.ts'

const MOCK_GOOGLE_CLIENT = 'synthetic-ui-client.apps.googleusercontent.com'
const MOCK_NONCE = 'synthetic-ui-nonce'

function syntheticSession(): AdminSession {
  return {
    admin: {
      id: 'synthetic-ui-admin',
      name: '가상 승인 관리자',
      email: 'synthetic-ui@example.test',
      role: 'branch_admin',
      version: 1,
    },
    dojos: [{ id: 'rouge-suwon', slug: 'suwon', name: '수원점' }],
    csrfToken: 'synthetic-ui-csrf',
    expiresAt: new Date(Date.now() + 60 * 60 * 1_000).toISOString(),
  }
}

/** Google SDK와 인증 응답의 화면 계약만 검증한다. 실제 서명 검증은 Workers 테스트가 담당한다. */
async function mockGoogleLogin(page: Page) {
  await page.route('**/api/admin/auth/config', (route) =>
    route.fulfill({
      json: {
        enabled: true,
        configured: true,
        previewEnabled: false,
        clientId: MOCK_GOOGLE_CLIENT,
      },
    }),
  )
  await page.route('**/api/admin/me', (route) =>
    route.fulfill({
      status: 401,
      json: { code: 'AUTH_REQUIRED', message: '로그인이 필요합니다.' },
    }),
  )
  await page.route('**/api/admin/auth/challenge', (route) =>
    route.fulfill({
      json: { nonce: MOCK_NONCE, clientId: MOCK_GOOGLE_CLIENT },
    }),
  )
  await page.route('https://accounts.google.com/gsi/client', (route) =>
    route.fulfill({
      contentType: 'application/javascript',
      body: `
      let configuration;
      window.google = { accounts: { id: {
        initialize(options) { configuration = options; },
        renderButton(container) {
          const button = document.createElement('button');
          button.textContent = '가상 Google 로그인';
          button.addEventListener('click', () => {
            if (configuration.nonce !== '${MOCK_NONCE}' || configuration.auto_select !== false) {
              throw new Error('Google nonce 또는 수동 로그인 설정 불일치');
            }
            configuration.callback({ credential: 'synthetic-ui-credential' });
          });
          container.append(button);
        },
        disableAutoSelect() {}
      } } };
    `,
    }),
  )
}

test('인증 미설정 환경에서는 관리자 화면 대신 설정 안내를 표시한다', async ({ page }) => {
  await page.route('**/api/admin/auth/config', (route) =>
    route.fulfill({
      json: { enabled: true, configured: false, previewEnabled: true },
    }),
  )
  await page.goto('/admin/suwon/members')
  await expect(page).toHaveURL(/\/login$/)
  await expect(
    page.getByText('이 환경에는 관리자 로그인이 아직 설정되지 않았습니다.', { exact: false }),
  ).toBeVisible()
  await expect(page.getByRole('textbox', { name: '회원 이름 또는 전화번호 검색' })).toHaveCount(0)
})

test('인증 설정 조회 실패를 개발 미리보기로 대체하지 않는다', async ({ page }) => {
  await page.route('**/api/admin/auth/config', (route) =>
    route.fulfill({ status: 503, body: 'unavailable' }),
  )
  await page.goto('/admin/suwon/members')
  await expect(page).toHaveURL(/\/login$/)
  await expect(page.getByRole('alert')).toContainText('관리자 로그인 상태를 확인하지 못했습니다')
  await expect(page.getByRole('link', { name: '미리보기 열기' })).toHaveCount(0)
})

test('세션 없는 관리자 접근과 Google SDK 실패는 로그인 재시도를 안내한다', async ({ page }) => {
  await mockGoogleLogin(page)
  await page.route('https://accounts.google.com/gsi/client', (route) => route.abort())
  await page.goto('/admin/suwon')
  await expect(page).toHaveURL(/\/login$/)
  await expect(page.getByRole('button', { name: '로그인 다시 시도' })).toBeVisible()
  await expect(page.getByRole('alert')).toContainText('Google 로그인 화면을 불러오지 못했습니다')
})

test('Google UI 대역: 승인 대기 신청 번호를 보여주고 관리자 접근을 허용하지 않는다', async ({
  page,
}) => {
  await mockGoogleLogin(page)
  await page.route('**/api/admin/auth/google', async (route) => {
    expect(route.request().postDataJSON()).toEqual({
      credential: 'synthetic-ui-credential',
      nonce: MOCK_NONCE,
    })
    await route.fulfill({
      status: 403,
      json: {
        code: 'ADMIN_APPROVAL_REQUIRED',
        message: '총관리자의 승인이 필요합니다.',
        requestId: 'synthetic-ui-request',
      },
    })
  })
  await page.goto('/login')
  await page.getByRole('button', { name: '가상 Google 로그인' }).click()
  await expect(page.getByRole('alert')).toContainText('승인이 필요합니다')
  await expect(page.getByText('synthetic-ui-request', { exact: true })).toBeVisible()
  await expect(page).toHaveURL(/\/login$/)
})

test('Google UI 대역: 승인 세션 표시·CSRF 로그아웃·브라우저 영구 저장 없음', async ({ page }) => {
  await mockGoogleLogin(page)
  let signedIn = false
  await page.route('**/api/admin/me', (route) => {
    if (signedIn) return route.fulfill({ json: syntheticSession() })
    return route.fulfill({ status: 401, json: { code: 'AUTH_REQUIRED' } })
  })
  await page.route('**/api/admin/auth/google', (route) => {
    signedIn = true
    return route.fulfill({ json: syntheticSession() })
  })
  await page.route('**/api/admin/auth/logout', async (route) => {
    expect(route.request().method()).toBe('POST')
    expect(route.request().headers()['x-csrf-token']).toBe('synthetic-ui-csrf')
    signedIn = false
    await route.fulfill({ status: 204 })
  })
  await page.goto('/login')
  await page.getByRole('button', { name: '가상 Google 로그인' }).click()
  await expect(page).toHaveURL(/\/admin\/suwon$/)
  await expect(page.getByText('가상 승인 관리자', { exact: true })).toBeVisible()
  expect(
    await page.evaluate(() => ({ local: localStorage.length, session: sessionStorage.length })),
  ).toEqual({ local: 0, session: 0 })
  await page.getByRole('button', { name: '로그아웃', exact: true }).click()
  await expect(page).toHaveURL(/\/login$/)
  await expect(page.getByText('가상 승인 관리자', { exact: true })).toHaveCount(0)
})

test('로그아웃 요청이 실패해도 현재 관리자 정보를 화면에서 제거한다', async ({ page }) => {
  await mockGoogleLogin(page)
  await page.route('**/api/admin/me', (route) => route.fulfill({ json: syntheticSession() }))
  await page.route('**/api/admin/auth/logout', (route) =>
    route.fulfill({
      status: 503,
      json: { code: 'DATABASE_UNAVAILABLE', message: '잠시 후 다시 시도해주세요.' },
    }),
  )
  await page.goto('/admin/suwon')
  await page.getByRole('button', { name: '로그아웃', exact: true }).click()
  await expect(page).toHaveURL(/\/login$/)
  await expect(page.getByRole('alert')).toContainText('잠시 후 다시 시도해주세요')
  await expect(page.getByText('가상 승인 관리자', { exact: true })).toHaveCount(0)
})

test('브라우저가 이미 만료로 판단한 세션은 네트워크 재확인 없이 닫는다', async ({ page }) => {
  const serverSession = syntheticSession()
  const clientClock = new Date(Date.parse(serverSession.expiresAt) + 60 * 60 * 1_000)
  await page.clock.install({ time: clientClock })
  await page.clock.pauseAt(clientClock)
  await mockGoogleLogin(page)
  let sessionChecks = 0
  await page.route('**/api/admin/me', (route) => {
    sessionChecks += 1
    return route.fulfill({ json: serverSession })
  })
  await page.goto('/admin/suwon')
  await expect(page).toHaveURL(/\/login$/)
  await expect(page.getByText('가상 승인 관리자', { exact: true })).toHaveCount(0)
  expect(sessionChecks).toBe(1)
  await page.clock.fastForward(120_000)
  expect(sessionChecks).toBe(1)
})

for (const entryPath of ['/login', '/admin/suwon']) {
  test(`${entryPath}의 초기 인증 확인은 진행률을 추정하지 않는 로딩바를 표시한다`, async ({
    page,
  }) => {
    await mockGoogleLogin(page)
    let releaseConfiguration: () => void = () => undefined
    const configurationWait = new Promise<void>((resolve) => {
      releaseConfiguration = resolve
    })
    await page.route('**/api/admin/auth/config', async (route) => {
      await configurationWait
      await route
        .fulfill({
          json: {
            enabled: true,
            configured: true,
            previewEnabled: false,
            clientId: MOCK_GOOGLE_CLIENT,
          },
        })
        .catch(() => undefined)
    })
    try {
      await page.goto(entryPath)
      const progress = page.getByRole('progressbar', { name: '페이지 로딩' })
      await expect(progress).toBeVisible()
      expect(await progress.getAttribute('aria-valuenow')).toBeNull()
      releaseConfiguration()
      await expect(progress).toHaveCount(0)
      await expect(page.getByRole('button', { name: '가상 Google 로그인' })).toBeVisible()
      await expect(page).toHaveURL(/\/login$/)
    } finally {
      releaseConfiguration()
    }
  })
}

test('포커스 복귀는 화면을 유지하고 보호 이동에서만 세션을 확인한다', async ({
  page,
}, testInfo) => {
  await mockGoogleLogin(page)
  const serverSession = syntheticSession()
  let sessionChecks = 0
  let memberRequests = 0
  const apiRequests: string[] = []
  page.on('request', (request) => {
    if (new URL(request.url()).pathname.startsWith('/api/')) apiRequests.push(request.url())
  })
  let releaseSession: () => void = () => undefined
  const sessionWait = new Promise<void>((resolve) => {
    releaseSession = resolve
  })
  await page.route('**/api/admin/me', async (route) => {
    sessionChecks += 1
    if (sessionChecks > 1) await sessionWait
    await route.fulfill({ json: serverSession }).catch(() => undefined)
  })
  await page.route('**/api/admin/dojos/rouge-suwon/dashboard', (route) =>
    route.fulfill({
      json: {
        branchId: 'rouge-suwon',
        today: '2026-10-07',
        expiryThrough: '2026-10-14',
        attendanceCount: 0,
        activeCount: 0,
        expiringCount: 0,
        members: [],
      },
    }),
  )
  await page.route('**/api/admin/dojos/rouge-suwon/members?*', (route) => {
    memberRequests += 1
    return route.fulfill({
      json: { branchId: 'rouge-suwon', today: '2026-10-07', environment: 'test', members: [] },
    })
  })
  try {
    await page.goto('/admin/suwon')
    const administrator = page.getByText(serverSession.admin.name, { exact: true })
    await expect(administrator).toBeVisible()
    await expect(page.getByRole('article', { name: '오늘 출석 인원' })).toBeVisible()
    const beforeSignals = apiRequests.length
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await page.waitForTimeout(500)
    expect(apiRequests).toHaveLength(beforeSignals)
    expect(sessionChecks).toBe(1)
    await expect(administrator).toBeVisible()
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
    await page.waitForTimeout(500)
    expect(apiRequests).toHaveLength(beforeSignals)
    expect(sessionChecks).toBe(1)
    expect(memberRequests).toBe(0)
    await expect(administrator).toBeVisible()
    await page.getByRole('link', { name: '회원 관리', exact: true }).click()
    await expect.poll(() => sessionChecks).toBe(2)
    expect(memberRequests).toBe(0)
    await expect(administrator).toHaveCount(0)
    await expect(page.getByRole('combobox', { name: '관리 지점' })).toHaveCount(0)
    await expect(page.locator('main .page-skeleton[aria-hidden="true"]')).toBeAttached()
    await page.waitForTimeout(250)
    await expect(page.getByRole('progressbar', { name: '페이지 로딩' })).toHaveCount(0)
    await page.screenshot({ path: testInfo.outputPath('auth-navigation-loading.png') })
    releaseSession()
    await expect(page).toHaveURL(/\/admin\/suwon\/members$/)
    await expect(administrator).toBeVisible()
    expect(sessionChecks).toBe(2)
    expect(memberRequests).toBe(1)
  } finally {
    releaseSession()
  }
})
