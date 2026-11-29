import { expect, test, type Locator, type Page } from '@playwright/test'
import type { AdminAuthConfiguration, AdminSession } from '../../src/domain/admin.ts'
import type { AdminDashboard } from '../../src/domain/adminDashboard.ts'
import type { AttendanceMembersResult } from '../../src/domain/attendanceMembers.ts'
import type { MemberList } from '../../src/domain/memberManagement.ts'
import type { ManagedProduct } from '../../src/domain/productManagement.ts'
import type { KioskDevice } from '../../src/domain/kioskDevice.ts'

const BRANCH = { id: 'rouge-suwon', slug: 'suwon', name: '수원점' }
const TODAY = '2026-10-07'
const SESSION_TIMEOUT_MS = 15_000

test('로그인에서 보호 이동을 Back으로 취소해도 빈 화면에 남지 않는다', async ({ page }) => {
  const initial = gate()
  const navigation = gate()
  let checks = 0
  const configuration: AdminAuthConfiguration = {
    enabled: true,
    configured: true,
    previewEnabled: false,
    clientId: 'synthetic',
  }
  const session: AdminSession = {
    admin: {
      id: 'synthetic-pop-admin',
      name: '가상 복귀 관리자',
      email: 'pop@example.test',
      role: 'branch_admin',
      version: 1,
    },
    dojos: [BRANCH],
    csrfToken: 'synthetic-pop-csrf',
    expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
  }
  await page.route('**/api/admin/auth/config', (route) => route.fulfill({ json: configuration }))
  await page.route('**/api/admin/me', async (route) => {
    checks += 1
    if (checks === 1) await initial.waiting
    if (checks === 2) await navigation.waiting
    await route.fulfill({ json: session }).catch(() => undefined)
  })
  await page.route('**/api/admin/dojos/rouge-suwon/dashboard', (route) =>
    route.fulfill({ json: dashboard }),
  )
  try {
    await page.goto('/login')
    await expect.poll(() => checks).toBe(1)
    await page.evaluate(() => {
      history.pushState({}, '', '/login#prior')
      history.pushState({}, '', '/login#current')
    })
    initial.release()
    await expect.poll(() => checks).toBe(2)
    const visited: string[] = []
    page.on('framenavigated', (frame) => {
      if (frame === page.mainFrame()) visited.push(frame.url())
    })
    await page.goBack()
    navigation.release()
    await expect.poll(() => visited.some((url) => url.endsWith('/login#prior'))).toBe(true)
    await expect(page.locator('main')).toBeVisible()
    await expect(page).toHaveURL(/\/admin\/suwon$/)
  } finally {
    initial.release()
    navigation.release()
  }
})

const dashboard: AdminDashboard = {
  branchId: BRANCH.id,
  today: TODAY,
  expiryThrough: '2026-10-14',
  attendanceCount: 7,
  activeCount: 11,
  expiringCount: 0,
  members: [],
}

function directory(name: string): MemberList & { environment: 'test' } {
  return {
    branchId: BRANCH.id,
    today: TODAY,
    environment: 'test',
    members: [
      {
        id: 'synthetic-navigation-member',
        branchId: BRANCH.id,
        name,
        phone: '01000001234',
        belt: 'white',
        stripes: 0,
        registeredDate: TODAY,
        note: '',
        withdrawnAt: null,
        version: 1,
        status: 'none',
      },
    ],
  }
}

async function generalMenuBoxes(menu: Locator) {
  const names = ['도장 현황', '회원 관리', '출석 기록', '기본 설정']
  return Promise.all(
    names.map((name) => menu.getByRole('link', { name, exact: true }).boundingBox()),
  )
}

function gate() {
  let release: () => void = () => undefined
  const waiting = new Promise<void>((resolve) => {
    release = resolve
  })
  return { waiting, release }
}

async function authentication(page: Page) {
  const pending = gate()
  const session: AdminSession = {
    admin: {
      id: 'synthetic-navigation-admin',
      name: '가상 전환 관리자',
      email: 'navigation@example.test',
      role: 'branch_admin',
      version: 1,
    },
    dojos: [BRANCH],
    csrfToken: 'synthetic-navigation-csrf',
    expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
  }
  const state = { checks: 0, completed: 0, hold: false, abort: false, status: 200, session }
  await page.route('**/api/admin/auth/config', (route) =>
    route.fulfill({
      json: {
        enabled: true,
        configured: true,
        previewEnabled: false,
        clientId: 'synthetic-navigation-client',
      },
    }),
  )
  await page.route('**/api/admin/me', async (route) => {
    state.checks += 1
    if (state.hold) await pending.waiting
    if (state.abort) {
      await route.abort('internetdisconnected').catch(() => undefined)
      state.completed += 1
      return
    }
    const json: AdminSession | { code: string; message: string } =
      state.status === 200
        ? state.session
        : {
            code: state.status === 401 ? 'SESSION_EXPIRED' : 'AUTH_FAILURE',
            message: '가상 인증 실패',
          }
    await route.fulfill({ status: state.status, json }).catch(() => undefined)
    state.completed += 1
  })
  return { state, release: pending.release }
}

async function settingsFixtures(page: Page) {
  const requests = { count: 0 }
  const products: { branchId: string; products: ManagedProduct[] } = {
    branchId: BRANCH.id,
    products: [],
  }
  const devices: { branchId: string; devices: KioskDevice[] } = {
    branchId: BRANCH.id,
    devices: [],
  }
  await page.route('**/api/admin/dojos/rouge-suwon/products', (route) => {
    requests.count += 1
    return route.fulfill({ json: products })
  })
  await page.route('**/api/admin/dojos/rouge-suwon/kiosk-devices', (route) => {
    requests.count += 1
    return route.fulfill({ json: devices })
  })
  return requests
}

test('공개 키오스크는 설정만 확인하고 관리자 세션을 조회하지 않는다', async ({ page }) => {
  const auth = await authentication(page)
  await page.route('**/api/kiosk/session?*', (route) =>
    route.fulfill({ status: 401, json: { code: 'AUTH_REQUIRED' } }),
  )
  await page.goto('/kiosk/suwon')
  await expect(page.getByRole('heading', { name: '수원점 태블릿 연결' })).toBeVisible()
  expect(auth.state.checks).toBe(0)
  await page.goto('/login')
  await expect.poll(() => auth.state.checks).toBeGreaterThanOrEqual(1)
})

test('대상 조회 중 현재 경로의 해시 이동은 임시 승인을 폐기하고 대기에 갇히지 않는다', async ({
  page,
}) => {
  const auth = await authentication(page)
  const target = gate()
  const targetFinished = gate()
  let requests = 0
  await page.route('**/api/admin/dojos/rouge-suwon/dashboard', (route) =>
    route.fulfill({ json: dashboard }),
  )
  await page.route('**/api/admin/dojos/rouge-suwon/members?*', async (route) => {
    requests += 1
    await target.waiting
    await route.fulfill({ json: directory('가상 취소된 회원') }).catch(() => undefined)
    targetFinished.release()
  })
  try {
    await page.goto('/admin/suwon')
    await expect(page.getByRole('article', { name: '오늘 출석 인원' })).toBeVisible()
    await page.getByRole('link', { name: '회원 관리', exact: true }).click()
    await expect.poll(() => requests).toBe(1)
    await expect(page.locator('main .page-skeleton[aria-hidden="true"]')).toBeAttached()
    await page.evaluate(() => {
      history.pushState({}, '', '/admin/suwon#here')
      window.dispatchEvent(new PopStateEvent('popstate'))
    })
    await expect(page).toHaveURL(/\/admin\/suwon#here$/)
    await expect(page.locator('.admin-title-skeleton')).toHaveCount(0)
    await expect(page.getByRole('article', { name: '오늘 출석 인원' })).toBeVisible()
    await expect(page.getByRole('heading', { name: '로그인 상태 확인' })).toHaveCount(0)
    target.release()
    await targetFinished.waiting
    await expect(page).toHaveURL(/\/admin\/suwon#here$/)
    await expect(page.getByRole('heading', { name: '도장 현황', exact: true })).toBeVisible()
    await expect(page.locator('.admin-title-skeleton')).toHaveCount(0)
    await expect(page.getByText('가상 취소된 회원')).toHaveCount(0)
    await expect(page.getByRole('article', { name: '오늘 출석 인원' })).toBeVisible()
    await expect(page.getByRole('link', { name: '도장 현황', exact: true })).toHaveAttribute(
      'aria-current',
      'page',
    )
    expect(auth.state.checks).toBe(2)
  } finally {
    target.release()
  }
})

test('이동 확인 후 대상 보호 401은 재확인 없이 로그인으로 이동한다', async ({ page }) => {
  const auth = await authentication(page)
  let requests = 0
  await page.route('**/api/admin/dojos/rouge-suwon/dashboard', (route) =>
    route.fulfill({ json: dashboard }),
  )
  await page.route('**/api/admin/dojos/rouge-suwon/members?*', (route) => {
    requests += 1
    return route.fulfill({ status: 401, json: { code: 'SESSION_EXPIRED', message: '세션 만료' } })
  })
  await page.goto('/admin/suwon')
  await page.getByRole('link', { name: '회원 관리', exact: true }).click()
  await expect(page).toHaveURL(/\/login$/)
  await expect(page.locator('.admin-title-skeleton')).toHaveCount(0)
  await expect(page.getByRole('article', { name: '오늘 출석 인원' })).toHaveCount(0)
  expect(auth.state.checks).toBe(2)
  expect(requests).toBe(1)
})

for (const target of ['/AdMiN/suwon/members', '/%61dmin/suwon/members']) {
  test(`Router가 매칭한 보호 경로 ${target}은 확인 중 업무 본문을 숨긴다`, async ({ page }) => {
    const auth = await authentication(page)
    let memberRequests = 0
    await page.route('**/api/admin/dojos/rouge-suwon/dashboard', (route) =>
      route.fulfill({ json: dashboard }),
    )
    await page.route('**/api/admin/dojos/rouge-suwon/members?*', (route) => {
      memberRequests += 1
      return route.fulfill({ json: directory('가상 경로 회원') })
    })
    try {
      await page.goto('/admin/suwon')
      await expect(page.getByRole('article', { name: '오늘 출석 인원' })).toBeVisible()
      auth.state.hold = true
      const checks = auth.state.checks
      await page.evaluate((path) => {
        history.pushState({}, '', path)
        window.dispatchEvent(new PopStateEvent('popstate'))
      }, target)
      await expect.poll(() => auth.state.checks).toBe(checks + 1)
      await expect(page.locator('main .page-skeleton[aria-hidden="true"]')).toBeAttached()
      await expect(page.getByRole('article', { name: '오늘 출석 인원' })).toHaveCount(0)
      expect(memberRequests).toBe(0)
      auth.release()
      await expect(page.getByRole('cell', { name: '가상 경로 회원', exact: true })).toBeVisible()
    } finally {
      auth.release()
    }
  })
}

for (const current of ['/ADMIN/suwon/MEMBERS', '/admin/suwon/%6dembers']) {
  test(`현재 경로 ${current}의 회원 제목은 보호 이동 확인 중 자리표시로 바뀐다`, async ({
    page,
  }) => {
    const auth = await authentication(page)
    await page.route('**/api/admin/dojos/rouge-suwon/members?*', (route) =>
      route.fulfill({ json: directory('가상 제목 회원') }),
    )
    await page.route('**/api/admin/dojos/rouge-suwon/dashboard', (route) =>
      route.fulfill({ json: dashboard }),
    )
    try {
      await page.goto(current)
      await expect(page.getByText('가상 제목 회원', { exact: true })).toBeVisible()
      auth.state.hold = true
      const checks = auth.state.checks
      await page.getByRole('link', { name: '도장 현황', exact: true }).click()
      await expect.poll(() => auth.state.checks).toBe(checks + 1)
      await expect(page.locator('main .page-skeleton[aria-hidden="true"]')).toBeVisible()
      await expect(page.locator('main h1')).toHaveCount(0)
      await expect(page.locator('main .admin-title-skeleton[aria-hidden="true"]')).toBeVisible()
      await expect(page.getByText('가상 제목 회원', { exact: true })).toHaveCount(0)
      auth.release()
      await expect(page.getByRole('article', { name: '오늘 출석 인원' })).toBeVisible()
    } finally {
      auth.release()
    }
  })
}

test('지점 미배정 총관리자의 보호 이동은 기존 조작을 숨긴다', async ({ page }) => {
  const auth = await authentication(page)
  auth.state.session.admin.role = 'super_admin'
  auth.state.session = { ...auth.state.session, dojos: [] }
  const accountsResponse = gate()
  let requests = 0
  await page.route('**/api/admin/admins', async (route) => {
    requests += 1
    await accountsResponse.waiting
    return route.fulfill({ json: { admins: [], requests: [], dojos: [] } })
  })
  try {
    await page.goto('/admin')
    const title = page.getByRole('heading', { name: '배정된 지점이 없습니다' })
    await expect(title).toBeVisible()
    auth.state.hold = true
    const checks = auth.state.checks
    const link = page.getByRole('link', { name: '관리자 계정 관리' })
    await link.focus()
    await page.keyboard.press('Enter')
    await expect.poll(() => auth.state.checks).toBe(checks + 1)
    await expect(page.getByRole('button', { name: '권한 다시 확인' })).toHaveCount(0)
    await expect(page.getByRole('button', { name: '로그아웃' })).toHaveCount(0)
    await expect(page.locator('main .page-skeleton[aria-hidden="true"]')).toBeVisible()
    await expect(title).toBeFocused()
    expect(requests).toBe(0)
    auth.release()
    await expect.poll(() => requests).toBe(1)
    await expect(title).toBeFocused()
    accountsResponse.release()
    await expect(page).toHaveURL(/\/admin\/accounts$/)
    await expect(page.getByRole('heading', { name: '관리자 계정 관리' })).toBeFocused()
    expect(requests).toBe(1)
  } finally {
    auth.release()
    accountsResponse.release()
  }
})

test('접근 제한 화면은 보호 이동 중 제목과 안전한 포커스를 유지한다', async ({ page }) => {
  const auth = await authentication(page)
  let requests = 0
  await page.route('**/api/admin/dojos/rouge-suwon/dashboard', (route) => {
    requests += 1
    return route.fulfill({ json: dashboard })
  })
  try {
    await page.goto('/admin/gwangju')
    const title = page.getByRole('heading', { name: '이 지점에 접근할 수 없습니다' })
    await expect(title).toBeVisible()
    auth.state.hold = true
    const checks = auth.state.checks
    await page.getByRole('link', { name: '수원점 열기' }).focus()
    await page.keyboard.press('Enter')
    await expect.poll(() => auth.state.checks).toBe(checks + 1)
    await expect(title).toBeFocused()
    await expect(page.locator('main .page-skeleton[aria-hidden="true"]')).toBeVisible()
    await expect(page.getByRole('button', { name: '로그아웃' })).toHaveCount(0)
    expect(requests).toBe(0)
    auth.release()
    await expect(page).toHaveURL(/\/admin\/suwon$/)
    await expect(page.getByRole('article', { name: '오늘 출석 인원' })).toBeVisible()
    await expect(page.locator('#main-content')).toBeFocused()
    expect(requests).toBe(1)
  } finally {
    auth.release()
  }
})

test('계정에서 첫 지점으로 이동은 단일 확인과 포커스·스크롤을 유지한다', async ({ page }) => {
  const auth = await authentication(page)
  auth.state.session.admin.role = 'super_admin'
  const target = gate()
  let dashboardRequests = 0
  await page.route('**/api/admin/admins', (route) =>
    route.fulfill({
      json: {
        admins: Array.from({ length: 25 }, (_, index) => ({
          id: `synthetic-${index}`,
          name: `가상 관리자 ${index}`,
          email: `admin${index}@example.test`,
          role: 'branch_admin',
          enabled: true,
          version: 1,
          dojoIds: [BRANCH.id],
        })),
        requests: [],
        dojos: [BRANCH],
      },
    }),
  )
  await page.route('**/api/admin/dojos/rouge-suwon/dashboard', async (route) => {
    dashboardRequests += 1
    await target.waiting
    await route.fulfill({ json: dashboard }).catch(() => undefined)
  })
  try {
    await page.goto('/admin/accounts')
    await expect(page.getByRole('heading', { name: '관리자 계정 관리' })).toBeVisible()
    await expect(page.getByText('가상 관리자 24', { exact: true })).toBeVisible()
    const link = page.getByRole('link', { name: '도장 관리로' })
    await expect(link).toHaveAttribute('href', '/admin/suwon')
    await link.focus()
    await page.evaluate(() => window.scrollTo(0, 600))
    const beforeScroll = await page.evaluate(() => window.scrollY)
    expect(beforeScroll).toBeGreaterThan(0)
    const checks = auth.state.checks
    auth.state.hold = true
    await page.keyboard.press('Enter')
    await expect.poll(() => auth.state.checks).toBe(checks + 1)
    expect(dashboardRequests).toBe(0)
    await expect(page).toHaveURL(/\/admin\/accounts$/)
    await expect(link).toBeFocused()
    expect(await page.evaluate(() => window.scrollY)).toBe(beforeScroll)
    auth.release()
    await expect.poll(() => dashboardRequests).toBe(1)
    await expect(page.getByRole('heading', { name: '관리자 계정 관리' })).toBeVisible()
    await expect(page.locator('main .page-skeleton[aria-hidden="true"]')).toBeVisible()
    await expect(page.getByRole('button', { name: '로그아웃' })).toHaveCount(0)
    await expect(link).toBeFocused()
    await expect(page).toHaveURL(/\/admin\/accounts$/)
    expect(await page.evaluate(() => window.scrollY)).toBe(beforeScroll)
    expect(auth.state.checks).toBe(checks + 1)
    target.release()
    await expect(page.getByRole('article', { name: '오늘 출석 인원' })).toBeVisible()
    await expect(page).toHaveURL(/\/admin\/suwon$/)
    expect(dashboardRequests).toBe(1)
    expect(auth.state.checks).toBe(checks + 1)
  } finally {
    auth.release()
    target.release()
  }
})

test('보호 이동 전에 세션을 확인하고 승인 전 본문과 대상 조회를 숨긴다', async ({ page }) => {
  const apiRequests: string[] = []
  page.on('request', (request) => {
    if (new URL(request.url()).pathname.startsWith('/api/')) apiRequests.push(request.url())
  })
  const auth = await authentication(page)
  let memberRequests = 0
  await page.route('**/api/admin/dojos/rouge-suwon/dashboard', (route) =>
    route.fulfill({ json: dashboard }),
  )
  await page.route('**/api/admin/dojos/rouge-suwon/members?*', (route) => {
    memberRequests += 1
    return route.fulfill({ json: directory('가상 이동 회원') })
  })
  try {
    await page.goto('/admin/suwon')
    const current = page.getByRole('article', { name: '오늘 출석 인원' })
    await expect(current).toBeVisible()
    const original = await current.elementHandle()
    const beforeSignals = apiRequests.length
    const before = auth.state.checks
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await page.waitForTimeout(500)
    expect(apiRequests).toHaveLength(beforeSignals)
    expect(auth.state.checks).toBe(before)
    await expect(current).toBeVisible()
    expect(await original?.evaluate((element) => element.isConnected)).toBe(true)
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
    await page.waitForTimeout(500)
    expect(apiRequests).toHaveLength(beforeSignals)
    expect(auth.state.checks).toBe(before)
    await expect(current).toBeVisible()
    expect(await original?.evaluate((element) => element.isConnected)).toBe(true)
    auth.state.hold = true
    await page.getByRole('link', { name: '회원 관리', exact: true }).click()
    await expect.poll(() => auth.state.checks).toBe(before + 1)
    await expect(page.locator('main .page-skeleton[aria-hidden="true"]')).toBeVisible()
    await expect(page.getByRole('article', { name: '오늘 출석 인원' })).toHaveCount(0)
    expect(memberRequests).toBe(0)
    await page.waitForTimeout(250)
    await expect(page.getByRole('progressbar', { name: '페이지 로딩' })).toHaveCount(0)
    auth.release()
    await expect(page).toHaveURL(/\/admin\/suwon\/members$/)
    await expect(page.getByRole('cell', { name: '가상 이동 회원', exact: true })).toBeVisible()
    expect(memberRequests).toBe(1)
    expect(auth.state.checks).toBe(before + 1)
  } finally {
    auth.release()
  }
})

test('도장 현황의 권한 409는 자동 확인 없이 닫고 명시적 재확인 뒤 최신 집계를 표시한다', async ({
  page,
}) => {
  const auth = await authentication(page)
  const denied = gate()
  let configurations = 0
  let dashboardRequests = 0
  let responseMode: 'first' | 'deny' | 'recovered' = 'first'
  page.on('request', (request) => {
    if (new URL(request.url()).pathname === '/api/admin/auth/config') configurations += 1
  })
  await page.route('**/api/admin/dojos/rouge-suwon/dashboard', async (route) => {
    dashboardRequests += 1
    if (responseMode === 'deny') {
      await denied.waiting
      return route.fulfill({ status: 409, json: { code: 'ADMIN_ACCESS_CHANGED' } })
    }
    return route.fulfill({
      json: { ...dashboard, attendanceCount: responseMode === 'first' ? 7 : 9 },
    })
  })
  const attendance = page.getByRole('article', { name: '오늘 출석 인원' })
  try {
    await page.goto('/admin/suwon')
    await expect(attendance).toContainText('7명')
    const before = auth.state.checks
    responseMode = 'deny'
    await page.getByRole('link', { name: '도장 현황', exact: true }).click()
    await expect.poll(() => dashboardRequests).toBe(2)
    await expect(page.locator('main .page-skeleton[aria-hidden="true"]')).toBeVisible()
    await expect(attendance).toHaveCount(0)
    denied.release()
    await expect(page).toHaveURL(/\/login$/)
    await expect(attendance).toHaveCount(0)
    const retry = page.getByRole('button', { name: '다시 확인', exact: true })
    await expect(retry).toBeVisible()
    await page.waitForTimeout(500)
    expect(auth.state.checks).toBe(before + 1)
    expect(configurations).toBe(1)
    expect(dashboardRequests).toBe(2)
    responseMode = 'recovered'
    await retry.click()
    await expect(page).toHaveURL(/\/admin\/suwon$/)
    await expect(attendance).toContainText('9명')
    await expect(attendance).not.toContainText('7명')
    expect(auth.state.checks).toBe(before + 2)
    expect(configurations).toBe(2)
    expect(dashboardRequests).toBe(3)
  } finally {
    denied.release()
  }
})

test('현재 보호 조회의 세션 401은 추가 확인 없이 로그인으로 이동한다', async ({ page }) => {
  const auth = await authentication(page)
  await page.route('**/api/admin/dojos/rouge-suwon/dashboard', (route) =>
    route.fulfill({ json: dashboard }),
  )
  await page.route('**/api/admin/dojos/rouge-suwon/members?*', (route) =>
    route.fulfill({ status: 401, json: { code: 'SESSION_EXPIRED', message: '가상 세션 종료' } }),
  )
  await page.goto('/admin/suwon')
  await expect(page.getByRole('article', { name: '오늘 출석 인원' })).toBeVisible()
  const before = auth.state.checks
  await page.getByRole('link', { name: '회원 관리', exact: true }).click()
  await expect(page).toHaveURL(/\/login$/)
  expect(auth.state.checks).toBe(before + 1)
  await expect(page.getByRole('article', { name: '오늘 출석 인원' })).toHaveCount(0)
})

test('관리자 진입의 첫 지점 내부 이동은 세션 확인을 반복하지 않는다', async ({ page }) => {
  const auth = await authentication(page)
  await page.route('**/api/admin/dojos/rouge-suwon/dashboard', (route) =>
    route.fulfill({ json: dashboard }),
  )
  await page.goto('/admin')
  await expect(page).toHaveURL(/\/admin\/suwon$/)
  await expect(page.getByRole('article', { name: '오늘 출석 인원' })).toBeVisible()
  expect(auth.state.checks).toBe(1)
})

test('모바일 보호 이동은 메뉴 입력 후 업무 영역만 감춘다', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const auth = await authentication(page)
  await page.route('**/api/admin/dojos/rouge-suwon/dashboard', (route) =>
    route.fulfill({ json: dashboard }),
  )
  await page.route('**/api/admin/dojos/rouge-suwon/members?*', (route) =>
    route.fulfill({ json: directory('가상 모바일 회원') }),
  )
  try {
    await page.goto('/admin/suwon')
    await expect(page.getByRole('article', { name: '오늘 출석 인원' })).toBeVisible()
    const before = auth.state.checks
    auth.state.hold = true
    await page.getByRole('button', { name: '관리자 메뉴 열기' }).click()
    await page.getByRole('link', { name: '회원 관리', exact: true }).click()
    await expect.poll(() => auth.state.checks).toBe(before + 1)
    await expect(page.locator('main .page-skeleton[aria-hidden="true"]')).toBeVisible()
    await expect(page.getByRole('article', { name: '오늘 출석 인원' })).toHaveCount(0)
    auth.release()
    await expect(page.getByRole('cell', { name: '가상 모바일 회원', exact: true })).toBeVisible()
  } finally {
    auth.release()
  }
})

test('승인 뒤 대상 조회가 늦어도 이전 본문 대신 고정 자리표시를 유지한다', async ({ page }) => {
  const auth = await authentication(page)
  const waiting = gate()
  let memberRequests = 0
  await page.route('**/api/admin/dojos/rouge-suwon/dashboard', (route) =>
    route.fulfill({ json: dashboard }),
  )
  await page.route('**/api/admin/dojos/rouge-suwon/members?*', async (route) => {
    memberRequests += 1
    await waiting.waiting
    await route.fulfill({ json: directory('가상 지연 회원') }).catch(() => undefined)
  })
  try {
    await page.goto('/admin/suwon')
    await expect(page.getByRole('article', { name: '오늘 출석 인원' })).toBeVisible()
    const before = auth.state.checks
    await page.getByRole('link', { name: '회원 관리', exact: true }).click()
    await expect.poll(() => memberRequests).toBe(1)
    expect(auth.state.checks).toBe(before + 1)
    await expect(page.locator('main .page-skeleton[aria-hidden="true"]')).toBeVisible()
    await expect(page.getByRole('article', { name: '오늘 출석 인원' })).toHaveCount(0)
    waiting.release()
    await expect(page.getByRole('cell', { name: '가상 지연 회원', exact: true })).toBeVisible()
  } finally {
    waiting.release()
  }
})

test('스크롤된 화면의 키보드 이동은 확인 중 스크롤과 메뉴 포커스를 유지한다', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 500 })
  const auth = await authentication(page)
  const sample = directory('가상 회원')
  const member = sample.members[0]
  if (!member) throw new Error('가상 회원이 필요합니다.')
  const many = {
    ...sample,
    members: Array.from({ length: 30 }, (_, index) => ({
      ...member,
      id: `synthetic-scroll-member-${index}`,
      name: `가상 회원 ${index}`,
    })),
  }
  await page.route('**/api/admin/dojos/rouge-suwon/members?*', (route) =>
    route.fulfill({ json: many }),
  )
  await page.route('**/api/admin/dojos/rouge-suwon/dashboard', (route) =>
    route.fulfill({ json: dashboard }),
  )
  try {
    await page.goto('/admin/suwon/members')
    await expect(page.getByRole('cell', { name: '가상 회원 29', exact: true })).toBeVisible()
    const menu = page.getByRole('link', { name: '도장 현황', exact: true })
    await menu.focus()
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight))
    const before = await page.evaluate(() => window.scrollY)
    expect(before).toBeGreaterThan(0)
    auth.state.hold = true
    await page.keyboard.press('Enter')
    await expect(page.locator('main .page-skeleton[aria-hidden="true"]')).toBeAttached()
    expect(Math.abs((await page.evaluate(() => window.scrollY)) - before)).toBeLessThanOrEqual(1)
    await expect(menu).toBeFocused()
    auth.release()
    await expect(page.getByRole('article', { name: '오늘 출석 인원' })).toBeVisible()
  } finally {
    auth.release()
  }
})

test('메뉴와 뒤로·앞으로 이동은 이동마다 확인하고 공통 프레임을 유지한다', async ({ page }) => {
  const auth = await authentication(page)
  let documents = 0
  page.on('request', (request) => {
    if (request.resourceType() === 'document') documents += 1
  })
  await page.route('**/api/admin/dojos/rouge-suwon/members?*', (route) =>
    route.fulfill({ json: directory('가상 전환 회원') }),
  )
  await page.route('**/api/admin/dojos/rouge-suwon/dashboard', (route) =>
    route.fulfill({
      json: dashboard,
    }),
  )
  await page.goto('/admin/suwon/members')
  await expect(page.getByRole('cell', { name: '가상 전환 회원', exact: true })).toBeVisible()
  const shell = await page.locator('.admin-shell').elementHandle()
  const header = await page.locator('.topbar').elementHandle()
  async function expectOriginalFrameConnected() {
    expect(await shell?.evaluate((element) => element.isConnected)).toBe(true)
    expect(await header?.evaluate((element) => element.isConnected)).toBe(true)
  }
  const checks = auth.state.checks
  await page.getByRole('link', { name: '도장 현황', exact: true }).click()
  await expect(page.getByRole('article', { name: '오늘 출석 인원' })).toContainText('7명')
  await expectOriginalFrameConnected()
  await page.goBack()
  await expect(page.getByRole('cell', { name: '가상 전환 회원', exact: true })).toBeVisible()
  await expectOriginalFrameConnected()
  await page.goForward()
  await expect(page.getByRole('article', { name: '오늘 출석 인원' })).toContainText('7명')
  await expectOriginalFrameConnected()
  expect(auth.state.checks).toBe(checks + 3)
  expect(documents).toBe(1)
})

test('탭 복귀 첫 메뉴 입력은 한 번 확인한 뒤 이동한다', async ({ page }) => {
  const auth = await authentication(page)
  let memberRequests = 0
  await page.route('**/api/admin/dojos/rouge-suwon/dashboard', (route) =>
    route.fulfill({
      json: dashboard,
    }),
  )
  await page.route('**/api/admin/dojos/rouge-suwon/members?*', (route) => {
    memberRequests += 1
    return route.fulfill({ json: directory('가상 복귀 회원') })
  })
  try {
    await page.goto('/admin/suwon')
    await expect(page.getByRole('article', { name: '오늘 출석 인원' })).toBeVisible()
    const link = page.getByRole('link', { name: '회원 관리', exact: true })
    const original = await link.elementHandle()
    const bounds = await link.boundingBox()
    if (!bounds) throw new Error('회원 메뉴 위치를 찾지 못했습니다.')
    await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2)
    await page.mouse.down()
    const checks = auth.state.checks
    auth.state.hold = true
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    expect(auth.state.checks).toBe(checks)
    await expect(page.getByRole('article', { name: '오늘 출석 인원' })).toBeVisible()
    expect(await original?.evaluate((element) => element.isConnected)).toBe(true)
    await page.mouse.up()
    await expect.poll(() => auth.state.checks).toBe(checks + 1)
    await expect(page.getByText('가상 전환 관리자', { exact: true })).toHaveCount(0)
    await expect(page.getByRole('article', { name: '오늘 출석 인원' })).toHaveCount(0)
    await expect(page.locator('main .page-skeleton[aria-hidden="true"]')).toBeAttached()
    expect(memberRequests).toBe(0)
    await expect(page).toHaveURL(/\/admin\/suwon$/)
    auth.release()
    await expect(page).toHaveURL(/\/admin\/suwon\/members$/)
    await expect(page.getByRole('cell', { name: '가상 복귀 회원', exact: true })).toBeVisible()
    expect(memberRequests).toBe(1)
  } finally {
    auth.release()
  }
})

test('진행 중인 이동은 탭 복귀만으로 다시 조회하지 않는다', async ({ page }) => {
  const auth = await authentication(page)
  const previous = gate()
  const previousFinished = gate()
  let memberRequests = 0
  await page.route('**/api/admin/dojos/rouge-suwon/dashboard', (route) =>
    route.fulfill({
      json: dashboard,
    }),
  )
  await page.route('**/api/admin/dojos/rouge-suwon/members?*', async (route) => {
    memberRequests += 1
    const name = memberRequests === 1 ? '가상 이전 응답' : '가상 확인된 목적지'
    if (memberRequests === 1) await previous.waiting
    await route.fulfill({ json: directory(name) }).catch(() => undefined)
    if (name === '가상 이전 응답') previousFinished.release()
  })
  try {
    await page.goto('/admin/suwon')
    await page.getByRole('link', { name: '회원 관리', exact: true }).click()
    await expect.poll(() => memberRequests).toBe(1)
    const checks = auth.state.checks
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    expect(auth.state.checks).toBe(checks)
    await expect(page).toHaveURL(/\/admin\/suwon$/)
    expect(memberRequests).toBe(1)
    previous.release()
    await previousFinished.waiting
    await expect(page).toHaveURL(/\/admin\/suwon\/members$/)
    await expect(page.getByRole('cell', { name: '가상 이전 응답', exact: true })).toBeVisible()
    expect(memberRequests).toBe(1)
    await expect(page.getByRole('link', { name: '회원 관리', exact: true })).toHaveAttribute(
      'aria-current',
      'page',
    )
  } finally {
    previous.release()
    auth.release()
  }
})

test('진행 중인 이동보다 새로 선택한 메뉴가 우선한다', async ({ page }) => {
  const auth = await authentication(page)
  const previous = gate()
  const previousFinished = gate()
  let memberRequests = 0
  await page.route('**/api/admin/dojos/rouge-suwon/dashboard', (route) =>
    route.fulfill({
      json: dashboard,
    }),
  )
  await page.route('**/api/admin/dojos/rouge-suwon/members?*', async (route) => {
    memberRequests += 1
    await previous.waiting
    await route.fulfill({ json: directory('가상 오래된 목적지') }).catch(() => undefined)
    previousFinished.release()
  })
  try {
    await page.goto('/admin/suwon')
    await page.getByRole('link', { name: '회원 관리', exact: true }).click()
    await expect.poll(() => memberRequests).toBe(1)
    const checks = auth.state.checks
    auth.state.hold = true
    await page.getByRole('link', { name: '도장 현황', exact: true }).click()
    await expect.poll(() => auth.state.checks).toBe(checks + 1)
    await expect(page.locator('main .page-skeleton[aria-hidden="true"]')).toBeAttached()
    auth.release()
    await expect(page.getByRole('article', { name: '오늘 출석 인원' })).toBeVisible()
    await expect(page).toHaveURL(/\/admin\/suwon$/)
    expect(memberRequests).toBe(1)
    previous.release()
    await previousFinished.waiting
    await expect(page).toHaveURL(/\/admin\/suwon$/)
    await expect(page.getByRole('heading', { name: '도장 현황', exact: true })).toBeVisible()
    await expect(page.locator('.admin-title-skeleton')).toHaveCount(0)
    await expect(page.getByText('가상 오래된 목적지')).toHaveCount(0)
    await expect(page.getByRole('article', { name: '오늘 출석 인원' })).toBeVisible()
    await expect(page.getByRole('link', { name: '도장 현황', exact: true })).toHaveAttribute(
      'aria-current',
      'page',
    )
  } finally {
    previous.release()
    auth.release()
  }
})

test('현재 메뉴 Enter는 확인 뒤 같은 history 항목을 유지한다', async ({ page }) => {
  const auth = await authentication(page)
  let dashboardRequests = 0
  await page.route('**/api/admin/dojos/rouge-suwon/dashboard', (route) => {
    dashboardRequests += 1
    return route.fulfill({
      json: dashboard,
    })
  })
  await page.route('**/api/admin/dojos/rouge-suwon/members?*', (route) =>
    route.fulfill({ json: directory('가상 이전 회원') }),
  )
  try {
    await page.goto('/admin/suwon/members')
    await expect(page.getByRole('cell', { name: '가상 이전 회원', exact: true })).toBeVisible()
    const current = page.getByRole('link', { name: '도장 현황', exact: true })
    await current.click()
    await expect(page.getByRole('article', { name: '오늘 출석 인원' })).toBeVisible()
    const historyLength = await page.evaluate(() => history.length)
    const requests = dashboardRequests
    await current.focus()
    auth.state.hold = true
    const checks = auth.state.checks
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    expect(auth.state.checks).toBe(checks)
    await expect(current).toBeFocused()
    await page.keyboard.press('Enter')
    await expect.poll(() => auth.state.checks).toBe(checks + 1)
    await expect(page.locator('main .page-skeleton[aria-hidden="true"]')).toBeAttached()
    await expect(page.getByRole('article', { name: '오늘 출석 인원' })).toHaveCount(0)
    await expect(page).toHaveURL(/\/admin\/suwon$/)
    expect(dashboardRequests).toBe(requests)
    expect(await page.evaluate(() => history.length)).toBe(historyLength)
    auth.release()
    await expect(page.getByRole('article', { name: '오늘 출석 인원' })).toBeVisible()
    await expect(page).toHaveURL(/\/admin\/suwon$/)
    expect(await page.evaluate(() => history.length)).toBe(historyLength)
    await page.goBack()
    await expect(page.getByRole('cell', { name: '가상 이전 회원', exact: true })).toBeVisible()
    await page.goForward()
    await expect(page.getByRole('article', { name: '오늘 출석 인원' })).toBeVisible()
  } finally {
    auth.release()
  }
})

test('동일 권한 복귀에서 최신 POP은 이전 GET과 보류 메뉴보다 우선한다', async ({ page }) => {
  const auth = await authentication(page)
  const previous = gate()
  const previousFinished = gate()
  let memberRequests = 0
  await page.route('**/api/admin/dojos/rouge-suwon/dashboard', (route) =>
    route.fulfill({
      json: dashboard,
    }),
  )
  await page.route('**/api/admin/dojos/rouge-suwon/members?*', async (route) => {
    memberRequests += 1
    const request = memberRequests
    if (request === 2) await previous.waiting
    const name = request === 2 ? '가상 오래된 응답' : '가상 POP 회원'
    await route.fulfill({ json: directory(name) }).catch(() => undefined)
    if (request === 2) previousFinished.release()
  })
  try {
    await page.goto('/admin/suwon/members')
    await expect(page.getByRole('cell', { name: '가상 POP 회원', exact: true })).toBeVisible()
    await page.getByRole('link', { name: '도장 현황', exact: true }).click()
    await expect(page.getByRole('article', { name: '오늘 출석 인원' })).toBeVisible()
    await page.getByRole('link', { name: '회원 관리', exact: true }).click()
    await expect.poll(() => memberRequests).toBe(2)
    auth.state.hold = true
    const checks = auth.state.checks
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    expect(auth.state.checks).toBe(checks)
    await page.getByRole('link', { name: '도장 현황', exact: true }).click()
    await expect.poll(() => auth.state.checks).toBe(checks + 1)
    await expect(page.locator('main .page-skeleton[aria-hidden="true"]')).toBeAttached()
    await page.evaluate(
      () =>
        new Promise<void>((resolve) => {
          window.addEventListener('popstate', () => resolve(), { once: true })
          history.back()
        }),
    )
    await expect(page).toHaveURL(/\/admin\/suwon\/members$/)
    expect(memberRequests).toBe(2)
    auth.release()
    await expect(page.getByRole('cell', { name: '가상 POP 회원', exact: true })).toBeVisible()
    await expect.poll(() => memberRequests).toBeGreaterThan(2)
    previous.release()
    await previousFinished.waiting
    await expect(page).toHaveURL(/\/admin\/suwon\/members$/)
    await expect(page.getByRole('heading', { name: '회원 관리', exact: true })).toBeVisible()
    await expect(page.locator('.admin-title-skeleton')).toHaveCount(0)
    await expect(page.getByText('가상 오래된 응답')).toHaveCount(0)
    await expect(page.getByRole('article', { name: '오늘 출석 인원' })).toHaveCount(0)
    await expect(page.getByRole('cell', { name: '가상 POP 회원', exact: true })).toBeVisible()
    await expect(page.getByRole('link', { name: '회원 관리', exact: true })).toHaveAttribute(
      'aria-current',
      'page',
    )
  } finally {
    previous.release()
    auth.release()
  }
})

for (const width of [1280, 1024, 761]) {
  test(`총관리자 PC 첫 입력에서 보호 링크는 사라지고 일반 메뉴 좌표가 유지된다 ${width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 })
    const auth = await authentication(page)
    auth.state.session.admin.role = 'super_admin'
    if (width === 761)
      auth.state.session.admin.name = '가상 총관리자 이름이 긴 경우의 줄바꿈을 위한 관리자'
    let memberRequests = 0
    await page.route('**/api/admin/dojos/rouge-suwon/dashboard', (route) =>
      route.fulfill({ json: dashboard }),
    )
    await page.route('**/api/admin/dojos/rouge-suwon/members?*', (route) => {
      memberRequests += 1
      return route.fulfill({ json: directory('가상 총관리자 회원') })
    })
    try {
      await page.goto('/admin/suwon')
      await expect(page.getByRole('article', { name: '오늘 출석 인원' })).toBeVisible()
      await expect(page.getByRole('link', { name: '관리자 계정', exact: true })).toBeVisible()
      const topbar = page.locator('.admin-shell > .topbar')
      const headerBox = await topbar.boundingBox()
      const menu = page.getByRole('navigation', { name: '관리자 메뉴' })
      const menuBoxes = await generalMenuBoxes(menu)
      expect(menuBoxes.every(Boolean)).toBe(true)
      const link = menu.getByRole('link', { name: '회원 관리', exact: true })
      const original = await link.elementHandle()
      const bounds = await link.boundingBox()
      if (!bounds) throw new Error('회원 메뉴 위치를 찾지 못했습니다.')
      await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2)
      await page.mouse.down()
      auth.state.hold = true
      const checks = auth.state.checks
      await page.evaluate(() => window.dispatchEvent(new Event('focus')))
      expect(auth.state.checks).toBe(checks)
      await page.mouse.up()
      await expect.poll(() => auth.state.checks).toBe(checks + 1)
      await expect(page.getByRole('link', { name: '관리자 계정', exact: true })).toHaveCount(0)
      await expect(page.getByText(auth.state.session.admin.name, { exact: true })).toHaveCount(0)
      expect(await topbar.boundingBox()).toEqual(headerBox)
      expect(await original?.evaluate((element) => element.isConnected)).toBe(true)
      expect(await generalMenuBoxes(menu)).toEqual(menuBoxes)
      await expect(page.locator('main .page-skeleton[aria-hidden="true"]')).toBeAttached()
      await expect(page).toHaveURL(/\/admin\/suwon$/)
      expect(memberRequests).toBe(0)
      auth.release()
      await expect(
        page.getByRole('cell', { name: '가상 총관리자 회원', exact: true }),
      ).toBeVisible()
      await expect(page.getByRole('link', { name: '회원 관리', exact: true })).toHaveAttribute(
        'aria-current',
        'page',
      )
    } finally {
      auth.release()
    }
  })
}

test('복귀 확인 중 수정키 선택은 새 탭의 기본 링크 동작을 유지한다', async ({ page }) => {
  const auth = await authentication(page)
  let memberRequests = 0
  await page.route('**/api/admin/dojos/rouge-suwon/dashboard', (route) =>
    route.fulfill({ json: dashboard }),
  )
  await page.route('**/api/admin/dojos/rouge-suwon/members?*', (route) => {
    memberRequests += 1
    return route.fulfill({ json: directory('가상 새 탭 회원') })
  })
  const documentGate = gate()
  const documentRequested = gate()
  await page.context().route('**/admin/suwon/members', async (route) => {
    documentRequested.release()
    await documentGate.waiting
    await route.fulfill({ contentType: 'text/html', body: '<title>가상 새 탭</title>' })
  })
  try {
    await page.goto('/admin/suwon')
    await expect(page.getByRole('article', { name: '오늘 출석 인원' })).toBeVisible()
    auth.state.hold = true
    const checks = auth.state.checks
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    expect(auth.state.checks).toBe(checks)
    const link = page.getByRole('link', { name: '회원 관리', exact: true })
    await link.evaluate((element) => {
      document.addEventListener(
        'click',
        (event) => {
          if (!(event.target instanceof Node) || !element.contains(event.target)) return
          element.setAttribute('data-test-modifier', String(event.ctrlKey || event.metaKey))
          element.setAttribute('data-test-prevented', String(event.defaultPrevented))
        },
        { once: true },
      )
    })
    const [popup] = await Promise.all([
      page.context().waitForEvent('page'),
      link.click({ modifiers: [process.platform === 'darwin' ? 'Meta' : 'Control'] }),
      Promise.all([
        expect(link).toHaveAttribute('data-test-modifier', 'true'),
        expect(link).toHaveAttribute('data-test-prevented', 'false'),
        documentRequested.waiting,
      ]).then(() => documentGate.release()),
    ])
    await expect(popup).toHaveURL(/\/admin\/suwon\/members$/)
    await expect(page).toHaveURL(/\/admin\/suwon$/)
    await expect(page.locator('.admin-return-status')).toHaveCount(0)
    expect(auth.state.checks).toBe(checks)
    expect(memberRequests).toBe(0)
    await popup.close()
  } finally {
    documentGate.release()
    auth.release()
  }
})

test.describe('총관리자 복귀 포커스', () => {
  for (const width of [1280, 390]) {
    test(`탭 복귀만으로 관리자 계정 링크와 포커스를 유지한다 ${width}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 844 })
      const auth = await authentication(page)
      auth.state.session.admin.role = 'super_admin'
      try {
        await focusDashboard(page)
        if (width === 390) await page.getByRole('button', { name: '관리자 메뉴 열기' }).click()
        const link = page.getByRole('link', { name: '관리자 계정', exact: true })
        await link.focus()
        await expect(link).toBeFocused()
        auth.state.hold = true
        await page.evaluate(() => window.dispatchEvent(new Event('focus')))
        await expect(link).toBeVisible()
        await expect(link).toBeFocused()
      } finally {
        auth.release()
      }
    })
  }
})

test('스크롤된 긴 PC 목록의 첫 입력은 복귀 중 같은 좌표에서 완료된다', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 180 })
  const auth = await authentication(page)
  auth.state.session.admin.role = 'super_admin'
  const settings = await settingsFixtures(page)
  await page.route('**/api/admin/dojos/rouge-suwon/members?*', (route) => {
    const result = directory('가상 스크롤 회원')
    const first = result.members[0]
    const members = Array.from({ length: 20 }, (_, index) => ({
      ...first,
      id: `synthetic-scroll-${index}`,
      name: `가상 스크롤 회원 ${index}`,
    }))
    const response: MemberList & { environment: 'test' } = { ...result, members }
    return route.fulfill({ json: response })
  })
  try {
    await page.goto('/admin/suwon/members')
    await expect(page.getByRole('cell', { name: '가상 스크롤 회원 0', exact: true })).toBeVisible()
    const link = page.getByRole('link', { name: '기본 설정', exact: true })
    const initial = await link.boundingBox()
    if (!initial) throw new Error('설정 메뉴 위치를 찾지 못했습니다.')
    await page.evaluate((y) => window.scrollTo(0, y), initial.y + initial.height / 2 - 90)
    const scroll = await page.evaluate(() => window.scrollY)
    expect(scroll).toBeGreaterThan(180)
    const bounds = await link.boundingBox()
    if (!bounds) throw new Error('스크롤된 설정 메뉴 위치를 찾지 못했습니다.')
    expect(bounds.y).toBeGreaterThanOrEqual(0)
    expect(bounds.y + bounds.height).toBeLessThanOrEqual(180)
    await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2)
    await page.mouse.down()
    auth.state.hold = true
    const checks = auth.state.checks
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    expect(auth.state.checks).toBe(checks)
    await page.mouse.up()
    await expect.poll(() => auth.state.checks).toBe(checks + 1)
    await expect(page.getByText('가상 스크롤 회원 0', { exact: true })).toHaveCount(0)
    await expect(page.getByRole('link', { name: '관리자 계정', exact: true })).toHaveCount(0)
    expect(Math.abs((await page.evaluate(() => window.scrollY)) - scroll)).toBeLessThanOrEqual(1)
    expect(await link.boundingBox()).toEqual(bounds)
    await expect(page.locator('main .page-skeleton[aria-hidden="true"]')).toBeAttached()
    expect(settings.count).toBe(0)
    await expect(page).toHaveURL(/\/admin\/suwon\/members$/)
    auth.release()
    await expect(page).toHaveURL(/\/admin\/suwon\/settings$/)
    await expect(page.getByRole('heading', { name: '기본 설정' })).toBeVisible()
    await expect(link).toHaveAttribute('aria-current', 'page')
  } finally {
    auth.release()
  }
})

test.describe('복귀 중 모바일 일반 메뉴', () => {
  test.use({ hasTouch: true })

  test('낮은 화면의 스크롤된 열린 서랍은 첫 터치 위치를 유지한다', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 250 })
    const auth = await authentication(page)
    auth.state.session.admin.role = 'super_admin'
    const settings = await settingsFixtures(page)
    await page.route('**/api/admin/dojos/rouge-suwon/dashboard', (route) =>
      route.fulfill({ json: dashboard }),
    )
    const cdp = await page.context().newCDPSession(page)
    try {
      await page.goto('/admin/suwon')
      await page.getByRole('button', { name: '관리자 메뉴 열기' }).tap()
      const dialog = page.getByRole('dialog', { name: '관리자 메뉴' })
      const panel = dialog.getByRole('navigation', { name: '관리자 메뉴' })
      const panelBox = await panel.boundingBox()
      if (!panelBox) throw new Error('모바일 메뉴 위치를 찾지 못했습니다.')
      await page.mouse.move(panelBox.x + 100, panelBox.y + panelBox.height / 2)
      await page.mouse.wheel(0, 1000)
      await expect
        .poll(() =>
          panel.evaluate(
            (element) => element.scrollHeight - element.clientHeight - element.scrollTop,
          ),
        )
        .toBe(0)
      const scroll = await panel.evaluate((element) => element.scrollTop)
      expect(scroll).toBeGreaterThan(0)
      const link = panel.getByRole('link', { name: '기본 설정', exact: true })
      const original = await link.elementHandle()
      const bounds = await link.boundingBox()
      if (!bounds) throw new Error('스크롤된 모바일 설정 메뉴 위치를 찾지 못했습니다.')
      expect(bounds.y).toBeGreaterThanOrEqual(panelBox.y)
      expect(bounds.y + bounds.height).toBeLessThanOrEqual(panelBox.y + panelBox.height)
      const point = { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 }
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] })
      auth.state.hold = true
      const checks = auth.state.checks
      await page.evaluate(() => window.dispatchEvent(new Event('focus')))
      expect(auth.state.checks).toBe(checks)
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      await expect.poll(() => auth.state.checks).toBe(checks + 1)
      await expect(dialog.getByRole('link', { name: '관리자 계정', exact: true })).toHaveCount(0)
      await expect(dialog.getByRole('link', { name: '태블릿 화면', exact: true })).toHaveCount(0)
      expect(await original?.evaluate((element) => element.isConnected)).toBe(true)
      expect(await panel.evaluate((element) => element.scrollTop)).toBe(scroll)
      expect(await link.boundingBox()).toEqual(bounds)
      expect(settings.count).toBe(0)
      await expect(page).toHaveURL(/\/admin\/suwon$/)
      auth.release()
      await expect(page).toHaveURL(/\/admin\/suwon\/settings$/)
      await expect(page.getByRole('heading', { name: '기본 설정' })).toBeVisible()
      await page.getByRole('button', { name: '관리자 메뉴 열기' }).tap()
      await expect(page.getByRole('link', { name: '기본 설정', exact: true })).toHaveAttribute(
        'aria-current',
        'page',
      )
    } finally {
      auth.release()
      await cdp.detach()
    }
  })

  for (const width of [320, 390]) {
    test(`총관리자 열린 메뉴의 터치 좌표를 복귀 중 유지한다 ${width}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 844 })
      const auth = await authentication(page)
      auth.state.session.admin.role = 'super_admin'
      let memberRequests = 0
      await page.route('**/api/admin/dojos/rouge-suwon/dashboard', (route) =>
        route.fulfill({ json: dashboard }),
      )
      await page.route('**/api/admin/dojos/rouge-suwon/members?*', (route) => {
        memberRequests += 1
        return route.fulfill({ json: directory('가상 총관리자 모바일 회원') })
      })
      const cdp = await page.context().newCDPSession(page)
      try {
        await page.goto('/admin/suwon')
        await page.getByRole('button', { name: '관리자 메뉴 열기' }).tap()
        const dialog = page.getByRole('dialog', { name: '관리자 메뉴' })
        await expect(dialog.getByRole('link', { name: '관리자 계정', exact: true })).toBeVisible()
        const menu = dialog.getByRole('navigation', { name: '관리자 메뉴' })
        const menuBoxes = await generalMenuBoxes(menu)
        expect(menuBoxes.every(Boolean)).toBe(true)
        const link = menu.getByRole('link', { name: '회원 관리', exact: true })
        const original = await link.elementHandle()
        const bounds = await link.boundingBox()
        if (!bounds) throw new Error('회원 메뉴 위치를 찾지 못했습니다.')
        const point = { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 }
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] })
        auth.state.hold = true
        const checks = auth.state.checks
        await page.evaluate(() => window.dispatchEvent(new Event('focus')))
        expect(auth.state.checks).toBe(checks)
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
        await expect.poll(() => auth.state.checks).toBe(checks + 1)
        await expect(dialog.getByRole('link', { name: '관리자 계정', exact: true })).toHaveCount(0)
        expect(await original?.evaluate((element) => element.isConnected)).toBe(true)
        expect(await generalMenuBoxes(menu)).toEqual(menuBoxes)
        await expect(page.locator('main .page-skeleton[aria-hidden="true"]')).toBeAttached()
        await expect(page).toHaveURL(/\/admin\/suwon$/)
        expect(memberRequests).toBe(0)
        auth.release()
        await expect(
          page.getByRole('cell', { name: '가상 총관리자 모바일 회원', exact: true }),
        ).toBeVisible()
        await page.getByRole('button', { name: '관리자 메뉴 열기' }).tap()
        await expect(page.getByRole('link', { name: '회원 관리', exact: true })).toHaveAttribute(
          'aria-current',
          'page',
        )
      } finally {
        auth.release()
        await cdp.detach()
      }
    })
  }

  test('닫힌 메뉴는 복귀 확인 중 열어 한 번 선택한다', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    const auth = await authentication(page)
    let memberRequests = 0
    await page.route('**/api/admin/dojos/rouge-suwon/dashboard', (route) =>
      route.fulfill({ json: dashboard }),
    )
    await page.route('**/api/admin/dojos/rouge-suwon/members?*', (route) => {
      memberRequests += 1
      return route.fulfill({ json: directory('가상 닫힌 메뉴 회원') })
    })
    try {
      await page.goto('/admin/suwon')
      await expect(page.getByRole('article', { name: '오늘 출석 인원' })).toBeVisible()
      auth.state.hold = true
      const checks = auth.state.checks
      await page.evaluate(() => {
        window.dispatchEvent(new Event('focus'))
        window.dispatchEvent(new Event('focus'))
        document.dispatchEvent(new Event('visibilitychange'))
      })
      expect(auth.state.checks).toBe(checks)
      await expect(page.getByRole('article', { name: '오늘 출석 인원' })).toBeVisible()
      await page.getByRole('button', { name: '관리자 메뉴 열기' }).tap()
      await page.getByRole('link', { name: '회원 관리', exact: true }).tap()
      await expect.poll(() => auth.state.checks).toBe(checks + 1)
      await expect(page.locator('main .page-skeleton[aria-hidden="true"]')).toBeAttached()
      await expect(page).toHaveURL(/\/admin\/suwon$/)
      expect(memberRequests).toBe(0)
      expect(auth.state.checks).toBe(checks + 1)
      auth.release()
      await expect(
        page.getByRole('cell', { name: '가상 닫힌 메뉴 회원', exact: true }),
      ).toBeVisible()
      await page.getByRole('button', { name: '관리자 메뉴 열기' }).tap()
      await expect(page.getByRole('link', { name: '회원 관리', exact: true })).toHaveAttribute(
        'aria-current',
        'page',
      )
    } finally {
      auth.release()
    }
  })

  test('모바일에서 이미 수신한 이동은 복귀 확인 뒤 재선택 없이 완료된다', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    const auth = await authentication(page)
    const previous = gate()
    const previousFinished = gate()
    let memberRequests = 0
    await page.route('**/api/admin/dojos/rouge-suwon/dashboard', (route) =>
      route.fulfill({ json: dashboard }),
    )
    await page.route('**/api/admin/dojos/rouge-suwon/members?*', async (route) => {
      memberRequests += 1
      const first = memberRequests === 1
      if (first) await previous.waiting
      await route
        .fulfill({ json: directory(first ? '가상 늦은 모바일 회원' : '가상 확인된 모바일 회원') })
        .catch(() => undefined)
      if (first) previousFinished.release()
    })
    try {
      await page.goto('/admin/suwon')
      await page.getByRole('button', { name: '관리자 메뉴 열기' }).tap()
      await page.getByRole('link', { name: '회원 관리', exact: true }).tap()
      await expect.poll(() => memberRequests).toBe(1)
      auth.state.hold = true
      const checks = auth.state.checks
      await page.evaluate(() => window.dispatchEvent(new Event('focus')))
      expect(auth.state.checks).toBe(checks)
      expect(memberRequests).toBe(1)
      await expect(page).toHaveURL(/\/admin\/suwon$/)
      auth.release()
      previous.release()
      await previousFinished.waiting
      await expect(page).toHaveURL(/\/admin\/suwon\/members$/)
      await expect(page.getByText('가상 늦은 모바일 회원')).toBeVisible()
      await expect(
        page.getByRole('cell', { name: '가상 늦은 모바일 회원', exact: true }),
      ).toBeVisible()
      await page.getByRole('button', { name: '관리자 메뉴 열기' }).tap()
      await expect(page.getByRole('link', { name: '회원 관리', exact: true })).toHaveAttribute(
        'aria-current',
        'page',
      )
    } finally {
      previous.release()
      auth.release()
    }
  })

  for (const width of [320, 390])
    test(`열린 메뉴의 터치 한 번으로 확인 뒤 선택한 화면에 도달한다 ${width}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 844 })
      const auth = await authentication(page)
      let memberRequests = 0
      await page.route('**/api/admin/dojos/rouge-suwon/dashboard', (route) =>
        route.fulfill({
          json: dashboard,
        }),
      )
      await page.route('**/api/admin/dojos/rouge-suwon/members?*', (route) => {
        memberRequests += 1
        return route.fulfill({ json: directory('가상 모바일 회원') })
      })
      try {
        await page.goto('/admin/suwon')
        await page.getByRole('button', { name: '관리자 메뉴 열기' }).click()
        const link = page.getByRole('link', { name: '회원 관리', exact: true })
        await link.evaluate((element) => {
          element.addEventListener('pointerdown', () => window.dispatchEvent(new Event('focus')), {
            once: true,
          })
        })
        const checks = auth.state.checks
        auth.state.hold = true
        await link.tap()
        await expect.poll(() => auth.state.checks).toBeGreaterThan(checks)
        await expect(page.getByRole('combobox', { name: '관리 지점' })).toHaveCount(0)
        await expect(page.getByRole('article', { name: '오늘 출석 인원' })).toHaveCount(0)
        const skeleton = page.locator('main .page-skeleton[aria-hidden="true"]')
        await expect(skeleton).toBeAttached()
        const dialog = page.getByRole('dialog', { name: '관리자 메뉴' })
        await expect(dialog).toBeVisible()
        await expect(dialog.getByRole('status')).toHaveCount(0)
        await page.keyboard.press('Escape')
        await expect(dialog).not.toBeVisible()
        await expect(page.getByRole('button', { name: '관리자 메뉴 열기' })).toBeFocused()
        await expect(skeleton).toBeVisible()
        expect(await page.evaluate(() => document.body.style.overflow)).not.toBe('hidden')
        expect(memberRequests).toBe(0)
        await expect(page).toHaveURL(/\/admin\/suwon$/)
        auth.release()
        await expect(page).toHaveURL(/\/admin\/suwon\/members$/)
        await expect(
          page.getByRole('cell', { name: '가상 모바일 회원', exact: true }),
        ).toBeVisible()
        expect(memberRequests).toBe(1)
      } finally {
        auth.release()
      }
    })
})

async function focusDashboard(page: Page) {
  await page.route('**/api/admin/dojos/rouge-suwon/dashboard', (route) =>
    route.fulfill({
      json: dashboard,
    }),
  )
  await page.goto('/admin/suwon')
  await expect(page.getByRole('article', { name: '오늘 출석 인원' })).toBeVisible()
}

for (const name of ['관리 지점', '로그아웃']) {
  test(`PC 탭 복귀는 ${name}과 포커스를 유지한다`, async ({ page }) => {
    const auth = await authentication(page)
    await focusDashboard(page)
    const control =
      name === '관리 지점'
        ? page.getByRole('combobox', { name })
        : page.getByRole('button', { name })
    await control.focus()
    const checks = auth.state.checks
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    expect(auth.state.checks).toBe(checks)
    await expect(control).toBeFocused()
    await expect(page.getByRole('article', { name: '오늘 출석 인원' })).toBeVisible()
  })
}

test('탭 복귀는 기존에 포커스가 없을 때 메뉴 포커스를 빼앗지 않는다', async ({ page }) => {
  const auth = await authentication(page)
  await focusDashboard(page)
  const control = page.getByRole('combobox', { name: '관리 지점' })
  await control.focus()
  await control.blur()
  expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true)
  const checks = auth.state.checks
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  expect(auth.state.checks).toBe(checks)
  await expect(control).toBeVisible()
  expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true)
})

test.describe('탭 복귀 중 모바일 포커스', () => {
  test.use({ hasTouch: true })
  for (const width of [320, 390]) {
    for (const name of ['관리 지점', '계정 메뉴 열기']) {
      test(`열린 일반 메뉴의 ${name} 포커스를 유지한다 ${width}`, async ({ page }) => {
        await page.setViewportSize({ width, height: 844 })
        const auth = await authentication(page)
        await focusDashboard(page)
        await page.getByRole('button', { name: '관리자 메뉴 열기' }).click()
        const dialog = page.getByRole('dialog', { name: '관리자 메뉴' })
        const control =
          name === '관리 지점'
            ? dialog.getByRole('combobox', { name })
            : dialog.getByRole('button', { name })
        await control.focus()
        const checks = auth.state.checks
        await page.evaluate(() => window.dispatchEvent(new Event('focus')))
        expect(auth.state.checks).toBe(checks)
        await expect(control).toBeFocused()
        await expect(dialog).toBeVisible()
        await page.keyboard.press('Escape')
        await expect(page.getByRole('button', { name: '관리자 메뉴 열기' })).toBeFocused()
        expect(await page.evaluate(() => document.body.style.overflow)).not.toBe('hidden')
      })
    }
  }
  test('일반 메뉴 링크의 포커스와 DOM은 탭 복귀 중 유지된다', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    const auth = await authentication(page)
    await focusDashboard(page)
    await page.getByRole('button', { name: '관리자 메뉴 열기' }).click()
    const link = page.getByRole('link', { name: '회원 관리', exact: true })
    await link.focus()
    const original = await link.elementHandle()
    const checks = auth.state.checks
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    expect(auth.state.checks).toBe(checks)
    expect(await original?.evaluate((element) => element.isConnected)).toBe(true)
    await expect(link).toBeFocused()
  })
  test('열린 계정 서랍은 탭 복귀 시 유지된다', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    const auth = await authentication(page)
    await focusDashboard(page)
    await page.getByRole('button', { name: '계정 메뉴 열기' }).click()
    await expect(page.getByText('가상 전환 관리자', { exact: true })).toBeVisible()
    const checks = auth.state.checks
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    expect(auth.state.checks).toBe(checks)
    await expect(page.getByText('가상 전환 관리자', { exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: '로그아웃' })).toBeFocused()
  })
})

for (const outcome of ['offline', 'timeout'] as const) {
  test(`복귀 중 세션 ${outcome}은 보류 목적지를 폐기하고 재시도하지 않는다`, async ({ page }) => {
    await page.clock.install()
    const auth = await authentication(page)
    let memberRequests = 0
    await page.route('**/api/admin/dojos/rouge-suwon/members?*', (route) => {
      memberRequests += 1
      return route.fulfill({ json: directory('가상 폐기된 오프라인 목적지') })
    })
    try {
      await focusDashboard(page)
      const checks = auth.state.checks
      const completed = auth.state.completed
      auth.state.hold = true
      await page.getByRole('link', { name: '회원 관리', exact: true }).click()
      await expect.poll(() => auth.state.checks).toBe(checks + 1)
      await expect(page.getByRole('article', { name: '오늘 출석 인원' })).toHaveCount(0)
      expect(memberRequests).toBe(0)
      if (outcome === 'offline') {
        auth.state.abort = true
        auth.release()
      }
      if (outcome === 'timeout') await page.clock.runFor(SESSION_TIMEOUT_MS + 1)
      await expect(page).toHaveURL(/\/login$/)
      await expect(page.getByRole('alert')).toBeVisible()
      await expect(page.getByText('가상 폐기된 오프라인 목적지')).toHaveCount(0)
      expect(memberRequests).toBe(0)
      expect(auth.state.checks).toBe(checks + 1)
      auth.release()
      await expect.poll(() => auth.state.completed).toBeGreaterThan(completed)
      await expect(page).toHaveURL(/\/login$/)
      await expect(page.getByRole('alert')).toBeVisible()
      expect(memberRequests).toBe(0)
      await page.clock.runFor(30_000)
      expect(auth.state.checks).toBe(checks + 1)
    } finally {
      auth.release()
    }
  })
}

for (const outcome of ['version', 'branch', 'expired', 'failure'] as const) {
  test(`복귀 중 ${outcome}은 보류 목적지를 폐기한다`, async ({ page }) => {
    const auth = await authentication(page)
    let memberRequests = 0
    await page.route('**/api/admin/dojos/rouge-suwon/members?*', (route) => {
      memberRequests += 1
      return route.fulfill({ json: directory('가상 폐기 목적지') })
    })
    try {
      await focusDashboard(page)
      auth.state.hold = true
      const checks = auth.state.checks
      await page.getByRole('link', { name: '회원 관리', exact: true }).click()
      await expect.poll(() => auth.state.checks).toBe(checks + 1)
      await expect(page.locator('main .page-skeleton[aria-hidden="true"]')).toBeAttached()
      await expect(page.getByRole('article', { name: '오늘 출석 인원' })).toHaveCount(0)
      expect(memberRequests).toBe(0)
      if (outcome === 'version')
        auth.state.session = {
          ...auth.state.session,
          admin: { ...auth.state.session.admin, version: 2 },
        }
      if (outcome === 'branch') auth.state.session = { ...auth.state.session, dojos: [] }
      if (outcome === 'expired') auth.state.status = 401
      if (outcome === 'failure') auth.state.status = 500
      auth.release()
      if (outcome === 'expired' || outcome === 'failure') await expect(page).toHaveURL(/\/login$/)
      if (outcome === 'branch')
        await expect(
          page.getByRole('heading', { name: '이 지점에 접근할 수 없습니다' }),
        ).toBeVisible()
      if (outcome === 'version') await expect(page).toHaveURL(/\/login$/)
      expect(memberRequests).toBe(0)
      await expect(page.getByText('가상 폐기 목적지')).toHaveCount(0)
    } finally {
      auth.release()
    }
  })
}

test('지점 전환 확인 중 배정이 제거되면 보류 메뉴가 보호 조회를 시작하지 않는다', async ({
  page,
}) => {
  const auth = await authentication(page)
  const gwangju = { id: 'rouge-gwangju', slug: 'gwangju', name: '광주점' }
  auth.state.session = { ...auth.state.session, dojos: [BRANCH, gwangju] }
  const protectedReads: string[] = []
  page.on('request', (request) => {
    const url = new URL(request.url())
    if (request.method() === 'GET' && url.pathname.startsWith('/api/admin/dojos/rouge-gwangju/'))
      protectedReads.push(url.pathname)
  })
  try {
    await focusDashboard(page)
    auth.state.hold = true
    const checks = auth.state.checks
    await page.getByLabel('관리 지점').selectOption('gwangju')
    await expect.poll(() => auth.state.checks).toBe(checks + 1)
    const attendance = page.getByRole('link', { name: '출석 기록', exact: true })
    await expect(attendance).toHaveAttribute('href', '/admin/gwangju/attendance')
    await attendance.click()
    expect(protectedReads).toEqual([])
    auth.state.session = { ...auth.state.session, dojos: [BRANCH] }
    auth.release()
    await expect(page.getByRole('heading', { name: '이 지점에 접근할 수 없습니다' })).toBeVisible()
    expect(protectedReads).toEqual([])
  } finally {
    auth.release()
  }
})

test('동일 권한 버전의 재확인도 이전 조회와 개인정보를 폐기하고 새 응답만 표시한다', async ({
  page,
}) => {
  const auth = await authentication(page)
  await page.route('**/api/admin/dojos/rouge-suwon/dashboard', (route) =>
    route.fulfill({ json: dashboard }),
  )
  const previous = gate()
  const state = { phase: 'ready', held: 0, finished: 0 }
  await page.route('**/api/admin/dojos/rouge-suwon/members?*', async (route) => {
    const phase = state.phase
    if (phase === 'held') {
      state.held += 1
      await previous.waiting
    }
    const name = phase === 'held' ? '가상 폐기할 회원' : '가상 현재 회원'
    await route.fulfill({ json: directory(name) }).catch(() => undefined)
    if (phase === 'held') state.finished += 1
  })
  try {
    await page.goto('/admin/suwon/members')
    await expect(page.getByRole('cell', { name: '가상 현재 회원', exact: true })).toBeVisible()
    state.phase = 'held'
    await page.getByRole('textbox', { name: '회원 이름 또는 전화번호 검색' }).fill('가상')
    await expect.poll(() => state.held).toBeGreaterThan(0)
    auth.state.hold = true
    const checks = auth.state.checks
    await page.getByRole('link', { name: '도장 현황', exact: true }).click()
    await expect.poll(() => auth.state.checks).toBe(checks + 1)
    await expect(page.getByText('가상 전환 관리자', { exact: true })).toHaveCount(0)
    await expect(page.getByRole('combobox', { name: '관리 지점' })).toHaveCount(0)
    await expect(page.getByRole('table')).toHaveCount(0)
    state.phase = 'fresh'
    auth.release()
    await expect(page.getByRole('article', { name: '오늘 출석 인원' })).toBeVisible()
    previous.release()
    await expect.poll(() => state.finished).toBe(state.held)
    await expect(page.getByText('가상 폐기할 회원', { exact: true })).toHaveCount(0)
    await expect(page.getByRole('progressbar', { name: '페이지 로딩' })).toHaveCount(0)
  } finally {
    previous.release()
    auth.release()
  }
})

test('인증 재확인은 열린 등록 초안과 업무 조작을 즉시 숨긴다', async ({ page }) => {
  const auth = await authentication(page)
  await page.route('**/api/admin/dojos/rouge-suwon/members?*', (route) =>
    route.fulfill({ json: directory('가상 전환 회원') }),
  )
  await page.route('**/api/admin/dojos/rouge-suwon/dashboard', (route) =>
    route.fulfill({ json: dashboard }),
  )
  try {
    await page.goto('/admin/suwon/members')
    await page.getByRole('button', { name: '회원 등록', exact: true }).click()
    await page.getByRole('textbox', { name: '이름', exact: true }).fill('가상 비공개 초안')
    auth.state.hold = true
    await page.evaluate(() => {
      history.pushState({}, '', '/admin/suwon')
      window.dispatchEvent(new PopStateEvent('popstate'))
    })
    const dialog = page.getByRole('dialog', { name: '회원 등록', exact: true })
    await expect(dialog).toHaveCount(0)
    await expect(page.getByRole('textbox')).toHaveCount(0)
    await expect(dialog.getByRole('button', { name: '저장', exact: true })).toHaveCount(0)
    await expect(page.locator('main .page-skeleton[aria-hidden="true"]')).toBeAttached()
    auth.release()
    await expect(page.getByRole('article', { name: '오늘 출석 인원' })).toBeVisible()
    await expect(page.getByRole('dialog')).toHaveCount(0)
  } finally {
    auth.release()
  }
})

test('이동 중 이전 회원 등록의 늦은 성공은 이전 상세로 이동하지 않는다', async ({ page }) => {
  const auth = await authentication(page)
  const response = gate()
  let writes = 0
  let details = 0
  await page.route('**/api/admin/dojos/rouge-suwon/members?*', (route) =>
    route.fulfill({ json: directory('가상 기존 회원') }),
  )
  await page.route('**/api/admin/dojos/rouge-suwon/members', async (route) => {
    writes += 1
    await response.waiting
    await route
      .fulfill({ status: 201, json: { member: directory('가상 등록 회원').members[0] } })
      .catch(() => undefined)
  })
  page.on('request', (request) => {
    if (new URL(request.url()).pathname.endsWith('/members/synthetic-navigation-member'))
      details += 1
  })
  await page.route('**/api/admin/dojos/rouge-suwon/dashboard', (route) =>
    route.fulfill({ json: dashboard }),
  )
  try {
    await page.goto('/admin/suwon/members')
    await page.getByRole('button', { name: '회원 등록', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: '회원 등록', exact: true })
    await dialog.getByLabel('이름', { exact: true }).fill('가상 등록 회원')
    await dialog.getByLabel('전화번호', { exact: true }).fill('010-0000-1234')
    await dialog.getByRole('button', { name: '저장', exact: true }).click()
    await expect.poll(() => writes).toBe(1)
    auth.state.hold = true
    const checks = auth.state.checks
    await page.evaluate(() => {
      history.pushState({}, '', '/admin/suwon')
      window.dispatchEvent(new PopStateEvent('popstate'))
    })
    await expect.poll(() => auth.state.checks).toBe(checks + 1)
    await expect(dialog).toHaveCount(0)
    response.release()
    auth.release()
    await expect(page).toHaveURL(/\/admin\/suwon$/)
    await expect(page.getByRole('article', { name: '오늘 출석 인원' })).toBeVisible()
    expect(writes).toBe(1)
    expect(details).toBe(0)
    await expect(page.getByRole('heading', { name: '가상 등록 회원' })).toHaveCount(0)
  } finally {
    response.release()
    auth.release()
  }
})

test('같은 지점의 회원 메뉴는 결과 준비까지 현재 URL·활성 메뉴와 자리표시를 유지한다', async ({
  page,
}) => {
  await authentication(page)
  const pending = gate()
  let requested = false
  await page.route('**/api/admin/dojos/rouge-suwon/dashboard', (route) =>
    route.fulfill({
      json: dashboard,
    }),
  )
  await page.route('**/api/admin/dojos/rouge-suwon/members?*', async (route) => {
    requested = true
    await pending.waiting
    await route.fulfill({ json: directory('가상 준비된 회원') }).catch(() => undefined)
  })
  try {
    await page.goto('/admin/suwon')
    await expect(page.getByRole('article', { name: '오늘 출석 인원' })).toContainText('7명')
    const shell = await page.locator('.admin-shell').elementHandle()
    await page.getByRole('link', { name: '회원 관리', exact: true }).click()
    await expect.poll(() => requested).toBe(true)
    await expect(page).toHaveURL(/\/admin\/suwon$/)
    await expect(page.getByRole('link', { name: '도장 현황', exact: true })).toHaveAttribute(
      'aria-current',
      'page',
    )
    await expect(page.getByRole('link', { name: '회원 관리', exact: true })).toHaveClass(/pending/)
    await expect(page.getByRole('article', { name: '오늘 출석 인원' })).toHaveCount(0)
    await expect(page.locator('main .page-skeleton[aria-hidden="true"]')).toBeAttached()
    await expect(page.getByRole('progressbar', { name: '페이지 로딩' })).toHaveCount(1)
    pending.release()
    await expect(page).toHaveURL(/\/admin\/suwon\/members$/)
    await expect(page.getByRole('cell', { name: '가상 준비된 회원', exact: true })).toBeVisible()
    await expect(page.getByRole('link', { name: '회원 관리', exact: true })).toHaveAttribute(
      'aria-current',
      'page',
    )
    await expect(page.getByRole('link', { name: '회원 관리', exact: true })).not.toHaveClass(
      /pending/,
    )
    await expect(page.getByRole('article', { name: '오늘 출석 인원' })).toHaveCount(0)
    await expect(page.getByRole('progressbar', { name: '페이지 로딩' })).toHaveCount(0)
    expect(await shell?.evaluate((element) => element.isConnected)).toBe(true)
  } finally {
    pending.release()
  }
})

test('회원 검색 URL은 이전 페이지 링크와 검색 상태 history를 복원한다', async ({ page }) => {
  const auth = await authentication(page)
  const queries: string[] = []
  await page.route('**/api/admin/dojos/rouge-suwon/members?*', (route) => {
    queries.push(new URL(route.request().url()).search)
    return route.fulfill({ json: directory('가상 URL 회원') })
  })
  await page.goto('/admin/suwon/members?q=가상&status=none&page=2')
  const input = page.getByRole('textbox', { name: '회원 이름 또는 전화번호 검색' })
  const status = page.getByRole('combobox', { name: '회원권 상태' })
  await expect(input).toHaveValue('가상')
  await expect(status).toHaveValue('none')
  await expect(page.getByRole('cell', { name: '가상 URL 회원', exact: true })).toBeVisible()
  expect(queries.every((query) => !new URLSearchParams(query).has('page'))).toBe(true)
  await status.selectOption('all')
  await expect(page).not.toHaveURL(/page=/)
  const length = await page.evaluate(() => history.length)
  await input.fill('가상 ')
  await expect.poll(() => new URL(page.url()).searchParams.get('q')).toBe('가상 ')
  await expect(input).toHaveValue('가상 ')
  await input.pressSequentially('이름')
  await expect.poll(() => new URL(page.url()).searchParams.get('q')).toBe('가상 이름')
  expect(await page.evaluate(() => history.length)).toBe(length)
  expect(auth.state.checks).toBe(1)
  await page.goBack()
  await expect(input).toHaveValue('가상')
  await expect(status).toHaveValue('none')
  await expect(page).toHaveURL(/page=2/)
  expect(auth.state.checks).toBe(2)
  await page.goForward()
  await expect(input).toHaveValue('가상 이름')
  await expect(status).toHaveValue('all')
  expect(auth.state.checks).toBe(3)
})

test('최신 세션에서도 반복되는 권한 거절은 자동 재확인 루프 없이 개인정보를 닫는다', async ({
  page,
}) => {
  await page.clock.install()
  const auth = await authentication(page)
  let requests = 0
  await page.route('**/api/admin/dojos/rouge-suwon/members?*', (route) => {
    requests += 1
    return route.fulfill({ status: 403, json: { code: 'DOJO_FORBIDDEN' } })
  })
  await page.goto('/admin/suwon/members')
  await expect(page).toHaveURL(/\/login$/)
  await expect(page.getByRole('alert')).toBeVisible()
  await expect(page.getByRole('button', { name: '다시 확인', exact: true })).toBeVisible()
  await expect(page.getByText('가상 전환 관리자', { exact: true })).toHaveCount(0)
  await expect(page.getByRole('combobox', { name: '관리 지점' })).toHaveCount(0)
  expect(requests).toBe(1)
  expect(auth.state.checks).toBe(1)
  await page.clock.runFor(30_000)
  expect(requests).toBe(1)
  expect(auth.state.checks).toBe(1)
})

for (const width of [1280, 390, 820]) {
  test(`회원 검색 대기는 이전 결과를 숨기면서 높이·스크롤·입력 포커스를 유지한다 ${width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: width === 820 ? 1180 : 844 })
    await authentication(page)
    const pending = gate()
    let held = false
    await page.route('**/api/admin/dojos/rouge-suwon/members?*', async (route) => {
      const searching = Boolean(new URL(route.request().url()).searchParams.get('q'))
      if (searching) {
        held = true
        await pending.waiting
      }
      const result = directory('가상 높이 회원')
      const first = result.members[0]
      const members = Array.from({ length: 20 }, (_, index) => ({
        ...first,
        id: `synthetic-height-${index}`,
        name: `가상 높이 회원 ${index}`,
      }))
      await route.fulfill({ json: { ...result, members } }).catch(() => undefined)
    })
    try {
      await page.goto('/admin/suwon/members')
      await expect(page.getByRole('row')).toHaveCount(21)
      const input = page.getByRole('textbox', { name: '회원 이름 또는 전화번호 검색' })
      await input.focus()
      await page.evaluate(() => scrollTo(0, 80))
      const height = await page
        .locator('.panel')
        .evaluate((element) => element.getBoundingClientRect().height)
      const scroll = await page.evaluate(() => scrollY)
      await input.fill('가상')
      await expect.poll(() => held).toBe(true)
      await expect(page.getByRole('table')).toHaveCount(0)
      await expect(page.getByRole('status')).toContainText('회원 정보를 불러오는 중입니다.')
      await expect(input).toBeFocused()
      expect(await page.evaluate(() => scrollY)).toBe(scroll)
      expect(
        await page.locator('.panel').evaluate((element) => element.getBoundingClientRect().height),
      ).toBeGreaterThanOrEqual(height - 1)
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)
      pending.release()
      await expect(page.getByRole('row')).toHaveCount(21)
      await expect(input).toBeFocused()
      expect(await page.evaluate(() => scrollY)).toBe(scroll)
    } finally {
      pending.release()
    }
  })
}

for (const width of [320, 390]) {
  test(`모바일 메뉴 선택은 응답 전 서랍·포커스와 자리표시를 유지한다 ${width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 })
    await authentication(page)
    const pending = gate()
    let held = false
    await page.route('**/api/admin/dojos/rouge-suwon/members?*', (route) =>
      route.fulfill({ json: directory('가상 모바일 전환 회원') }),
    )
    await page.route('**/api/admin/dojos/rouge-suwon/dashboard', async (route) => {
      held = true
      await pending.waiting
      await route
        .fulfill({
          json: dashboard,
        })
        .catch(() => undefined)
    })
    try {
      await page.goto('/admin/suwon/members')
      await expect(
        page.getByRole('cell', { name: '가상 모바일 전환 회원', exact: true }),
      ).toBeVisible()
      await expect(page.locator('.mobile-admin-header')).toBeVisible()
      await page.evaluate(() => document.fonts.ready)
      await page.getByRole('button', { name: '관리자 메뉴 열기', exact: true }).click()
      await expect(page.getByRole('dialog', { name: '관리자 메뉴', exact: true })).toBeVisible()
      await page.getByRole('link', { name: '도장 현황', exact: true }).click()
      await expect.poll(() => held).toBe(true)
      await expect(page.getByRole('dialog', { name: '관리자 메뉴', exact: true })).toBeVisible()
      await expect(page).toHaveURL(/\/admin\/suwon\/members$/)
      await expect(
        page.getByRole('cell', { name: '가상 모바일 전환 회원', exact: true }),
      ).toHaveCount(0)
      await expect(page.locator('main .page-skeleton[aria-hidden="true"]')).toBeAttached()
      await expect(page.getByRole('link', { name: '도장 현황', exact: true })).toBeFocused()
      pending.release()
      await expect(page.getByRole('article', { name: '오늘 출석 인원' })).toContainText('7명')
      await expect(page).toHaveURL(/\/admin\/suwon$/)
      await expect(page.getByRole('dialog')).toHaveCount(0)
    } finally {
      pending.release()
    }
  })
}

for (const scenario of [
  { name: 'PC 클릭', width: 1280, height: 900, input: 'click' },
  { name: 'PC Enter', width: 1280, height: 900, input: 'keyboard' },
  { name: '320 터치', width: 320, height: 800, input: 'touch' },
  { name: '390 터치', width: 390, height: 844, input: 'touch' },
] as const) {
  test.describe(`제목 자리표시 ${scenario.name}`, () => {
    test.use({
      viewport: { width: scenario.width, height: scenario.height },
      hasTouch: scenario.input === 'touch',
    })
    test('인증과 대상 조회 대기 동안 제목과 본문을 숨긴다', async ({ page }, testInfo) => {
      const auth = await authentication(page)
      const target = gate()
      const requests: string[] = []
      let members = 0
      const attendance: AttendanceMembersResult = {
        branchId: BRANCH.id,
        today: TODAY,
        startDate: TODAY,
        endDate: TODAY,
        q: '',
        includeExpired: true,
        members: [
          {
            memberId: 'synthetic-attendance-member',
            name: '가상 이전 출석 회원',
            phoneLast4: '4321',
            count: 1,
            expired: false,
          },
        ],
      }
      await page.route('**/api/admin/dojos/rouge-suwon/attendances/members?*', (route) =>
        route.fulfill({ json: attendance }),
      )
      await page.route('**/api/admin/dojos/rouge-suwon/members?*', async (route) => {
        members += 1
        await target.waiting
        await route.fulfill({ json: directory('가상 대기 회원') }).catch(() => undefined)
      })
      page.on('request', (request) => {
        const url = new URL(request.url())
        if (url.pathname.startsWith('/api/')) requests.push(`${request.method()} ${url.pathname}`)
      })
      async function capture(name: string) {
        const main = page.locator('#main-content')
        const file = testInfo.outputPath(`${name}.png`)
        await page.screenshot({ path: file })
        await testInfo.attach(`${name}-screenshot`, { path: file, contentType: 'image/png' })
        await testInfo.attach(`${name}-dom`, {
          body: await main.evaluate((element) => element.outerHTML),
          contentType: 'text/html',
        })
        await testInfo.attach(`${name}-accessibility`, {
          body: await main.ariaSnapshot(),
          contentType: 'text/plain',
        })
      }
      async function expectPending() {
        const main = page.locator('#main-content')
        await expect(main.locator('[aria-busy="true"]')).toHaveCount(1)
        await expect(main.locator('.admin-title-skeleton[aria-hidden="true"]')).toHaveCount(1)
        await expect(main.locator('.page-skeleton[aria-hidden="true"] > span')).toHaveCount(3)
        await expect(main.locator('h1')).toHaveCount(0)
        await expect(main).not.toContainText('출석 기록')
        await expect(main).not.toContainText('회원 관리')
        await expect(main).not.toContainText('가상 대기 회원')
        await expect(main).not.toContainText('가상 이전 출석 회원')
        const tree = await main.ariaSnapshot()
        expect(tree).not.toContain('출석 기록')
        expect(tree).not.toContain('회원 관리')
        expect(tree).not.toContain('가상 이전 출석 회원')
        expect(tree).not.toContain('가상 대기 회원')
      }
      try {
        await page.goto('/admin/suwon/attendance')
        await expect(page.getByRole('heading', { name: '출석 기록', exact: true })).toBeVisible()
        await expect(page.getByText('가상 이전 출석 회원', { exact: true })).toBeVisible()
        await capture('initial')
        const before = auth.state.checks
        const requestStart = requests.length
        auth.state.hold = true
        if (scenario.input === 'touch')
          await page.getByRole('button', { name: '관리자 메뉴 열기' }).tap()
        const menu = page.getByRole('link', { name: '회원 관리', exact: true })
        if (scenario.input === 'keyboard') {
          await menu.focus()
          await page.keyboard.press('Enter')
        }
        if (scenario.input === 'click') await menu.click()
        if (scenario.input === 'touch') await menu.tap()
        await expect.poll(() => auth.state.checks).toBe(before + 1)
        await expect(page).toHaveURL(/\/admin\/suwon\/attendance$/)
        await expect(menu).toBeFocused()
        await expect(page.getByRole('link', { name: '출석 기록', exact: true })).toHaveAttribute(
          'aria-current',
          'page',
        )
        expect(members).toBe(0)
        await expectPending()
        await expect(page.getByRole('progressbar', { name: '페이지 로딩' })).toHaveCount(0)
        if (scenario.input === 'touch') {
          await page.keyboard.press('Escape')
          await expect(page.getByRole('button', { name: '관리자 메뉴 열기' })).toBeFocused()
        }
        const firstBar = await page
          .locator('#main-content .page-skeleton > span')
          .first()
          .boundingBox()
        expect(firstBar).not.toBeNull()
        // #114의 같은 viewport 기준 캡처에서 측정한 본문 시작 위치다.
        expect(firstBar?.y).toBeCloseTo(scenario.input === 'touch' ? 147.25 : 161, 1)
        await capture('me-pending')
        auth.release()
        await expect.poll(() => members).toBe(1)
        await expectPending()
        await capture('target-pending')
        target.release()
        await expect(page).toHaveURL(/\/admin\/suwon\/members$/)
        await expect(page.getByRole('heading', { name: '회원 관리', exact: true })).toBeVisible()
        await expect(page.getByRole('cell', { name: '가상 대기 회원', exact: true })).toBeVisible()
        if (scenario.input === 'touch')
          await page.getByRole('button', { name: '관리자 메뉴 열기' }).tap()
        await expect(menu).toHaveAttribute('aria-current', 'page')
        if (scenario.input === 'touch') await page.keyboard.press('Escape')
        await expect(page.locator('.admin-title-skeleton')).toHaveCount(0)
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
          scenario.width,
        )
        expect(auth.state.checks).toBe(before + 1)
        expect(members).toBe(1)
        expect(requests.slice(requestStart)).toEqual([
          'GET /api/admin/me',
          'GET /api/admin/dojos/rouge-suwon/members',
        ])
        await capture('complete')
        await testInfo.attach('request-order', {
          body: requests.slice(requestStart).join('\n'),
          contentType: 'text/plain',
        })
      } finally {
        auth.release()
        target.release()
      }
    })
  })
}
