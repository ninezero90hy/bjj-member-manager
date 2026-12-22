import { MAINTENANCE_PATH } from '../../src/domain/maintenance.ts'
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
          button.style.width = '240px';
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
  await expect(page.getByRole('link', { name: '키오스크 지점 선택' })).toHaveCount(0)
  await page.keyboard.press('Tab')
  await expect(page.getByRole('button', { name: '로그인 다시 시도' })).toBeFocused()
})

test('Google UI 대역: 승인 대기 신청 번호를 보여주고 관리자 접근을 허용하지 않는다', async ({
  page,
}) => {
  await mockGoogleLogin(page)
  await page.setViewportSize({ width: 390, height: 844 })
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
  await expect(page.getByText('synthetic-ui-request', { exact: true })).toBeInViewport()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  await expect(page.getByRole('link', { name: '키오스크 지점 선택' })).toHaveCount(0)
  await expect(page).toHaveURL(/\/login$/)
})

test('Google 응답 지연은 안내로 끝내고 늦은 성공으로 세션을 열지 않는다', async ({ page }) => {
  await mockGoogleLogin(page)
  let release: () => void = () => undefined
  const delayed = new Promise<void>((resolve) => {
    release = resolve
  })
  let requests = 0
  await page.route('**/api/admin/auth/google', async (route) => {
    requests += 1
    await delayed
    return route.fulfill({ json: syntheticSession() })
  })
  try {
    await page.goto('/login')
    await page.getByRole('button', { name: '가상 Google 로그인' }).click()
    await expect(page.getByRole('alert')).toContainText('로그인 결과를 확인할 수 없습니다', {
      timeout: 20_000,
    })
    await expect(page.getByRole('heading', { name: '관리자 로그인' })).toBeFocused()
    await expect(page.getByRole('button', { name: '가상 Google 로그인' })).toHaveCount(0)
    await expect(page.getByRole('progressbar')).toHaveCount(0)
    release()
    await page.waitForTimeout(500)
    await expect(page).toHaveURL(/\/login$/)
    await expect(page.getByText('가상 승인 관리자', { exact: true })).toHaveCount(0)
    await expect(page.getByRole('button', { name: '가상 Google 로그인' })).toHaveCount(0)
    await expect(page.getByRole('alert')).toContainText('로그인 결과를 확인할 수 없습니다')
    expect(requests).toBe(1)
  } finally {
    release()
  }
})

test('Google UI 대역: 승인 세션 표시·CSRF 로그아웃·비민감 회차 저장', async ({ page }) => {
  await mockGoogleLogin(page)
  const initial = syntheticSession()
  const session: AdminSession = {
    ...initial,
    dojos: [{ id: '10thplanet-seongnam', slug: 'seongnam', name: '성남점' }, ...initial.dojos],
  }
  let signedIn = false
  await page.route('**/api/admin/me', (route) => {
    if (signedIn) return route.fulfill({ json: session })
    return route.fulfill({ status: 401, json: { code: 'AUTH_REQUIRED' } })
  })
  await page.route('**/api/admin/auth/google', (route) => {
    signedIn = true
    return route.fulfill({ json: session })
  })
  await page.route('**/api/admin/auth/logout', async (route) => {
    expect(route.request().method()).toBe('POST')
    expect(route.request().headers()['x-csrf-token']).toBe('synthetic-ui-csrf')
    signedIn = false
    await route.fulfill({ status: 204 })
  })
  await page.goto('/login')
  await expect(page.getByRole('combobox', { name: '관리 지점' })).toHaveCount(0)
  await page.getByRole('button', { name: '가상 Google 로그인' }).click()
  await expect(page).toHaveURL(/\/admin\/suwon$/)
  await expect(page.getByText('가상 승인 관리자', { exact: true })).toBeVisible()
  await page.getByRole('combobox', { name: '관리 지점' }).selectOption('seongnam')
  await expect(page).toHaveURL(/\/admin\/seongnam$/)
  const tabletLink = page.getByRole('link', { name: '태블릿 화면', exact: true })
  await tabletLink.click()
  await expect(page).toHaveURL(/\/kiosk\/seongnam$/)
  await page.goBack()
  await expect(page).toHaveURL(/\/admin\/seongnam$/)
  const storage = await page.evaluate(() => ({
    local: Object.entries(localStorage),
    session: sessionStorage.length,
  }))
  expect(storage.session).toBe(0)
  expect(storage.local.map(([key]) => key).sort()).toEqual([
    'bjj.admin.cookie-generation',
    'bjj.admin.logout.guard',
    'bjj.admin.logout.last-revoked',
    'bjj.admin.logout.storage-probe',
  ])
  expect(storage.local.find(([key]) => key === 'bjj.admin.cookie-generation')?.[1]).toMatch(
    /^[0-9a-f-]{36}$/u,
  )
  await page.getByRole('button', { name: '로그아웃', exact: true }).click()
  await expect(page).toHaveURL(/\/login$/)
  await expect(page.getByRole('heading', { name: '관리자 로그인' })).toBeFocused()
  await expect(page.getByText('가상 승인 관리자', { exact: true })).toHaveCount(0)

  await expect(page.getByRole('combobox', { name: '관리 지점' })).toHaveCount(0)
  await page.getByRole('button', { name: '가상 Google 로그인' }).click()
  await expect(page).toHaveURL(/\/admin\/suwon$/)
})

for (const dojos of [
  [],
  [{ id: '10thplanet-seongnam', slug: 'seongnam', name: '성남점' }],
  [
    { id: '10thplanet-seongnam', slug: 'seongnam', name: '성남점' },
    { id: 'rouge-gwangju', slug: 'gwangju', name: '광주점' },
  ],
]) {
  test(`#286 수원점 배정이 없을 때 로그인 결과 · 허용 지점 ${dojos.length}곳`, async ({ page }) => {
    await mockGoogleLogin(page)
    const session: AdminSession = { ...syntheticSession(), dojos }
    let signedIn = false
    await page.route('**/api/admin/me', (route) => {
      if (signedIn) return route.fulfill({ json: session })
      return route.fulfill({ status: 401, json: { code: 'AUTH_REQUIRED' } })
    })
    await page.route('**/api/admin/auth/google', (route) => {
      signedIn = true
      return route.fulfill({ json: session })
    })
    await page.goto('/login')
    await page.getByRole('button', { name: '가상 Google 로그인' }).click()
    if (dojos.length) {
      await expect(page).toHaveURL(/\/admin\/seongnam$/)
      return
    }
    await expect(page.getByText('배정된 지점이 없습니다', { exact: false })).toBeVisible()
    await expect(page).toHaveURL(/\/admin$/)
  })
}

for (const width of [320, 390, 760, 761, 1280, 1918]) {
  test(`#328 ${width}px 로그인 카드와 승인 안내가 맞춰진다`, async ({ page }, testInfo) => {
    await mockGoogleLogin(page)
    await page.setViewportSize({ width, height: 800 })
    await page.goto('/login')
    const heading = page.getByRole('heading', { name: '관리자 로그인', exact: true })
    const signIn = page.getByRole('button', { name: '가상 Google 로그인' })
    const notice = page.getByText('첫 로그인은 승인 신청으로 접수됩니다.', { exact: true })
    await expect(heading).toBeFocused()
    await expect(signIn).toBeVisible()
    await expect(notice).toBeVisible()
    await expect(page.getByRole('combobox')).toHaveCount(0)
    await expect(page.locator('.login-kiosk-navigation')).toHaveCount(0)
    await expect(page.getByRole('link', { name: '키오스크 지점 선택' })).toHaveCount(0)

    const [brand, card, title, button, info] = await Promise.all([
      page.locator('.login-brand').boundingBox(),
      page.locator('.login-card').boundingBox(),
      heading.boundingBox(),
      signIn.boundingBox(),
      page.locator('.login-approval-hint').boundingBox(),
    ])
    if (!brand || !card || !title || !button || !info) throw new Error('로그인 요소가 없습니다.')
    const areaStart = width > 760 ? brand.x + brand.width : 0
    const leftGap = card.x - areaStart
    const rightGap = width - card.x - card.width
    expect(leftGap).toBeGreaterThanOrEqual(15)
    expect(Math.abs(leftGap - rightGap)).toBeLessThanOrEqual(1)
    if (width > 760) expect(Math.abs(card.y * 2 + card.height - 800)).toBeLessThanOrEqual(1)
    if (width <= 760) expect(card.y).toBeGreaterThanOrEqual(brand.y + brand.height)

    expect(title.x).toBeCloseTo(button.x, 0)
    expect(info.x).toBeCloseTo(button.x, 0)
    expect(button.y).toBeGreaterThan(title.y)
    expect(info.y).toBeGreaterThan(button.y)
    expect(button.x + button.width).toBeLessThan(card.x + card.width)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width,
    )
    await page.keyboard.press('Tab')
    await expect(signIn).toBeFocused()

    if (width === 390) {
      await page.setViewportSize({ width, height: 180 })
      await notice.scrollIntoViewIfNeeded()
      await expect(notice).toBeInViewport()
      expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBeGreaterThan(180)
    }

    if (width === 1918 || width === 390) {
      await page.setViewportSize({ width, height: 800 })
      const capturePath = testInfo.outputPath(`admin-login-${width}.png`)
      await page.screenshot({ path: capturePath })
      await testInfo.attach(`admin-login-${width}`, { path: capturePath, contentType: 'image/png' })
    }
  })
}

test('로그아웃 요청이 실패해도 현재 관리자 정보를 화면에서 제거한다', async ({ page }) => {
  await mockGoogleLogin(page)
  let configRequests = 0
  page.on('request', (request) => {
    if (new URL(request.url()).pathname === '/api/admin/auth/config') configRequests += 1
  })
  let sessionChecks = 0
  await page.route('**/api/admin/me', (route) => {
    sessionChecks += 1
    return route.fulfill({ json: syntheticSession() })
  })
  let release: () => void = () => undefined
  const firstResponse = new Promise<void>((resolve) => {
    release = resolve
  })
  let releaseSecond: () => void = () => undefined
  const secondResponse = new Promise<void>((resolve) => {
    releaseSecond = resolve
  })
  let releaseThird: () => void = () => undefined
  const thirdResponse = new Promise<void>((resolve) => {
    releaseThird = resolve
  })
  let logoutRequests = 0
  await page.route('**/api/admin/auth/logout', async (route) => {
    logoutRequests += 1
    expect(route.request().method()).toBe('POST')
    expect(route.request().headers()['x-csrf-token']).toBe(syntheticSession().csrfToken)
    if (logoutRequests <= 2) {
      await (logoutRequests === 1 ? firstResponse : secondResponse)
      return route.fulfill({
        status: 503,
        json: { code: 'DATABASE_UNAVAILABLE', message: '잠시 후 다시 시도해주세요.' },
      })
    }
    await thirdResponse
    return route.fulfill({ status: 204 })
  })
  await page.goto('/admin/suwon')
  await expect(page.getByText('가상 승인 관리자', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: '로그아웃', exact: true })).toBeVisible()
  expect(sessionChecks).toBe(1)
  expect(configRequests).toBe(1)
  const checksBefore = sessionChecks
  await page.getByRole('button', { name: '로그아웃', exact: true }).click()
  await expect.poll(() => logoutRequests).toBe(1)
  await expect(page).toHaveURL(/\/login$/)
  await expect(page.getByRole('heading', { name: '관리자 로그인' })).toBeFocused()
  await expect(page.getByText('가상 승인 관리자', { exact: true })).toHaveCount(0)
  await expect(page.getByRole('progressbar')).toHaveCount(0)
  await expect(page.locator('.page-skeleton')).toHaveCount(0)
  await expect(page.getByText('로그아웃 상태를 확인하고 있습니다.')).toBeVisible()
  expect(sessionChecks).toBe(checksBefore)
  expect(configRequests).toBe(1)
  await expect(page.getByRole('button', { name: '가상 Google 로그인' })).toHaveCount(0)
  release()
  await expect(page.getByRole('alert')).toContainText('로그아웃을 완료하지 못했습니다')
  expect(logoutRequests).toBe(1)
  const heading = page.getByRole('heading', { name: '관리자 로그인' })
  const retry = page.getByRole('button', { name: '로그아웃 다시 시도' })
  await expect(page.getByRole('link', { name: '키오스크 지점 선택' })).toHaveCount(0)
  await expect(heading).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(retry).toBeFocused()
  await page.keyboard.press('Enter')
  await expect.poll(() => logoutRequests).toBe(2)
  await expect(heading).toBeFocused()
  expect(sessionChecks).toBe(checksBefore)
  expect(configRequests).toBe(1)
  releaseSecond()
  await expect(page.getByRole('alert')).toContainText('로그아웃을 완료하지 못했습니다')
  await expect(heading).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(retry).toBeFocused()
  await page.keyboard.press('Enter')
  await expect.poll(() => logoutRequests).toBe(3)
  await expect(heading).toBeFocused()
  releaseThird()
  const google = page.getByRole('button', { name: '가상 Google 로그인' })
  await expect(google).toBeVisible()
  await expect(heading).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(google).toBeFocused()
  await expect(page.getByText('가상 승인 관리자', { exact: true })).toHaveCount(0)
  expect(sessionChecks).toBe(checksBefore)
  expect(configRequests).toBe(1)
  expect(logoutRequests).toBe(3)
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
      const loadingBrand = page.locator('.auth-loading-brand')
      await expect(loadingBrand).toHaveText('MAT')
      await expect(loadingBrand).toHaveAttribute('aria-hidden', 'true')
      await expect(loadingBrand.locator('img')).toHaveAttribute('alt', '')
      if (entryPath === '/login')
        await expect(page.getByRole('link', { name: '키오스크 지점 선택' })).toHaveCount(0)
      releaseConfiguration()
      await expect(progress).toHaveCount(0)
      await expect(page.getByRole('button', { name: '가상 Google 로그인' })).toBeVisible()
      await expect(page).toHaveURL(/\/login$/)
      await expect(page.locator('.login-brand')).toHaveText(/MAT\s*주짓수 도장 관리/)
      await expect(page.locator('.login-brand img')).toHaveAttribute('src', '/mat-brand.png')
      await expect(page.getByRole('heading', { name: '관리자 로그인', exact: true })).toBeFocused()
      await expect(page.getByRole('link', { name: '키오스크 지점 선택' })).toHaveCount(0)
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
    const path = new URL(request.url()).pathname
    if (path.startsWith('/api/') && path !== MAINTENANCE_PATH) apiRequests.push(request.url())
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
