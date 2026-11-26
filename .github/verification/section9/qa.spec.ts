import { expect, test, type Locator, type Page } from '@playwright/test'
import type { AdminSession } from '../../../src/domain/admin.ts'
import type { AdminDashboard } from '../../../src/domain/adminDashboard.ts'
import type { MemberList } from '../../../src/domain/memberManagement.ts'
import type { ManagedProduct } from '../../../src/domain/productManagement.ts'
import type { KioskDevice } from '../../../src/domain/kioskDevice.ts'

const BRANCH = { id: 'rouge-suwon', slug: 'suwon', name: '수원점' }
const TODAY = '2026-10-07'
const SESSION_TIMEOUT_MS = 15_000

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
      state.status === 200 ? state.session : { code: 'AUTH_FAILURE', message: '가상 인증 실패' }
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

test('메뉴와 뒤로·앞으로 이동은 문서·인증 확인을 반복하지 않고 공통 프레임을 유지한다', async ({
  page,
}) => {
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
  const checks = auth.state.checks
  await page.getByRole('link', { name: '도장 현황', exact: true }).click()
  await expect(page.getByRole('article', { name: '오늘 출석 인원' })).toContainText('7명')
  await page.goBack()
  await expect(page.getByRole('cell', { name: '가상 전환 회원', exact: true })).toBeVisible()
  await page.goForward()
  await expect(page.getByRole('article', { name: '오늘 출석 인원' })).toContainText('7명')
  expect(await shell?.evaluate((element) => element.isConnected)).toBe(true)
  expect(await header?.evaluate((element) => element.isConnected)).toBe(true)
  expect(auth.state.checks).toBe(checks)
  expect(documents).toBe(1)
})

test('복귀 재확인 중 첫 메뉴 활성화는 보호 화면을 숨기고 승인 후 한 번 이동한다', async ({
  page,
}) => {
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
    await expect.poll(() => auth.state.checks).toBeGreaterThan(checks)
    await expect(page.getByText('가상 전환 관리자', { exact: true })).toHaveCount(0)
    await expect(page.getByRole('article', { name: '오늘 출석 인원' })).toHaveCount(0)
    expect(await original?.evaluate((element) => element.isConnected)).toBe(true)
    await page.mouse.up()
    await expect(page.getByText('권한 확인 후 선택한 화면으로 이동합니다.')).toBeInViewport({
      ratio: 1,
    })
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

test('복귀 전 수신한 목적지는 다시 선택하지 않아도 확인 뒤 완료된다', async ({ page }) => {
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
    auth.state.hold = true
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await expect.poll(() => auth.state.checks).toBeGreaterThan(checks)
    await expect(page).toHaveURL(/\/admin\/suwon$/)
    expect(memberRequests).toBe(1)
    auth.release()
    await expect(page).toHaveURL(/\/admin\/suwon\/members$/)
    await expect(page.getByRole('cell', { name: '가상 확인된 목적지', exact: true })).toBeVisible()
    expect(memberRequests).toBe(2)
    previous.release()
    await previousFinished.waiting
    await expect(page).toHaveURL(/\/admin\/suwon\/members$/)
    await expect(page.getByText('가상 이전 응답')).toHaveCount(0)
    await expect(page.getByRole('cell', { name: '가상 확인된 목적지', exact: true })).toBeVisible()
    await expect(page.getByRole('link', { name: '회원 관리', exact: true })).toHaveAttribute(
      'aria-current',
      'page',
    )
  } finally {
    previous.release()
    auth.release()
  }
})

test('복귀 전에 시작한 이동보다 확인 중 최신 메뉴가 우선한다', async ({ page }) => {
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
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await expect.poll(() => auth.state.checks).toBeGreaterThan(checks)
    await page.getByRole('link', { name: '도장 현황', exact: true }).click()
    await expect(page.getByText('권한 확인 후 선택한 화면으로 이동합니다.')).toBeVisible()
    auth.release()
    await expect(page.getByRole('article', { name: '오늘 출석 인원' })).toBeVisible()
    await expect(page).toHaveURL(/\/admin\/suwon$/)
    expect(memberRequests).toBe(1)
    previous.release()
    await previousFinished.waiting
    await expect(page).toHaveURL(/\/admin\/suwon$/)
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

test('PC 복귀 중 현재 메뉴 Enter는 승인 뒤 같은 history 항목을 교체한다', async ({ page }) => {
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
    await expect.poll(() => auth.state.checks).toBeGreaterThan(checks)
    await expect(current).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(page.locator('.admin-return-status')).toContainText('권한 확인 후 선택한 화면')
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
    await expect.poll(() => auth.state.checks).toBeGreaterThan(checks)
    await page.getByRole('link', { name: '도장 현황', exact: true }).click()
    await expect(page.locator('.admin-return-status')).toContainText('권한 확인 후 선택한 화면')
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
    await expect(page.getByText('가상 오래된 응답')).toHaveCount(0)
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
      await expect.poll(() => auth.state.checks).toBeGreaterThan(checks)
      await expect(page.getByRole('link', { name: '관리자 계정', exact: true })).toHaveCount(0)
      await expect(page.getByText(auth.state.session.admin.name, { exact: true })).toHaveCount(0)
      expect(await topbar.boundingBox()).toEqual(headerBox)
      expect(await original?.evaluate((element) => element.isConnected)).toBe(true)
      expect(await generalMenuBoxes(menu)).toEqual(menuBoxes)
      await page.mouse.up()
      await expect(page.locator('.admin-return-status')).toBeVisible()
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
  await page
    .context()
    .route('**/admin/suwon/members', (route) =>
      route.fulfill({ contentType: 'text/html', body: '<title>가상 새 탭</title>' }),
    )
  try {
    await page.goto('/admin/suwon')
    await expect(page.getByRole('article', { name: '오늘 출석 인원' })).toBeVisible()
    auth.state.hold = true
    const checks = auth.state.checks
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await expect.poll(() => auth.state.checks).toBeGreaterThan(checks)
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
    const opened = page.context().waitForEvent('page')
    await link.click({
      modifiers: [process.platform === 'darwin' ? 'Meta' : 'Control'],
    })
    await expect(link).toHaveAttribute('data-test-modifier', 'true')
    await expect(link).toHaveAttribute('data-test-prevented', 'false')
    const popup = await opened
    await expect(popup).toHaveURL(/\/admin\/suwon\/members$/)
    await expect(page).toHaveURL(/\/admin\/suwon$/)
    await expect(page.locator('.admin-return-status')).toHaveCount(0)
    expect(memberRequests).toBe(0)
    await popup.close()
  } finally {
    auth.release()
  }
})

test.describe('총관리자 복귀 포커스', () => {
  for (const width of [1280, 390]) {
    test(`보호 관리자 계정 링크 제거 시 안전한 메뉴로 이동한다 ${width}`, async ({ page }) => {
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
        await expect(link).toHaveCount(0)
        if (width === 390) {
          await expect(page.getByRole('button', { name: '관리자 메뉴 닫기' })).toBeFocused()
          return
        }
        await expect(page.getByRole('link', { name: '도장 현황', exact: true })).toBeFocused()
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
    await expect.poll(() => auth.state.checks).toBeGreaterThan(checks)
    await expect(page.getByText('가상 스크롤 회원 0', { exact: true })).toHaveCount(0)
    await expect(page.getByRole('link', { name: '관리자 계정', exact: true })).toHaveCount(0)
    expect(await page.evaluate(() => window.scrollY)).toBe(scroll)
    expect(await link.boundingBox()).toEqual(bounds)
    await page.mouse.up()
    await expect(page.locator('.admin-return-status')).toBeInViewport({ ratio: 1 })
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
      await expect.poll(() => auth.state.checks).toBeGreaterThan(checks)
      await expect(dialog.getByRole('link', { name: '관리자 계정', exact: true })).toHaveCount(0)
      await expect(dialog.getByRole('link', { name: '태블릿 화면', exact: true })).toHaveCount(0)
      expect(await original?.evaluate((element) => element.isConnected)).toBe(true)
      expect(await panel.evaluate((element) => element.scrollTop)).toBe(scroll)
      expect(await link.boundingBox()).toEqual(bounds)
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      await expect(page.locator('.admin-return-status')).toBeInViewport({ ratio: 1 })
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
        await expect.poll(() => auth.state.checks).toBeGreaterThan(checks)
        await expect(dialog.getByRole('link', { name: '관리자 계정', exact: true })).toHaveCount(0)
        expect(await original?.evaluate((element) => element.isConnected)).toBe(true)
        expect(await generalMenuBoxes(menu)).toEqual(menuBoxes)
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
        await expect(page.locator('.admin-return-status')).toBeVisible()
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

  test('320 닫힌 메뉴는 복귀 확인 중 열어 한 번 선택한다', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 844 })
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
      await expect.poll(() => auth.state.checks).toBe(checks + 1)
      await expect(page.getByRole('article', { name: '오늘 출석 인원' })).toHaveCount(0)
      await page.getByRole('button', { name: '관리자 메뉴 열기' }).tap()
      await page.getByRole('link', { name: '회원 관리', exact: true }).tap()
      await expect(page.locator('.admin-return-status')).toBeInViewport({ ratio: 1 })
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

  test('320 모바일에서 이미 수신한 이동은 복귀 확인 뒤 재선택 없이 완료된다', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 844 })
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
      await expect.poll(() => auth.state.checks).toBeGreaterThan(checks)
      expect(memberRequests).toBe(1)
      await expect(page).toHaveURL(/\/admin\/suwon$/)
      auth.release()
      await expect(
        page.getByRole('cell', { name: '가상 확인된 모바일 회원', exact: true }),
      ).toBeVisible()
      previous.release()
      await previousFinished.waiting
      await expect(page).toHaveURL(/\/admin\/suwon\/members$/)
      await expect(page.getByText('가상 늦은 모바일 회원')).toHaveCount(0)
      await expect(
        page.getByRole('cell', { name: '가상 확인된 모바일 회원', exact: true }),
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
        const notice = page.getByRole('status').filter({ hasText: '권한 확인 후 선택한 화면' })
        await expect(notice).toBeInViewport({ ratio: 1 })
        await page.getByRole('button', { name: '관리자 메뉴 열기' }).click()
        const dialog = page.getByRole('dialog', { name: '관리자 메뉴' })
        await expect(dialog.getByRole('status')).toBeInViewport({ ratio: 1 })
        await expect(page.locator('.admin-return-status')).toBeHidden()
        await page.keyboard.press('Escape')
        await expect(dialog).not.toBeVisible()
        await expect(page.getByRole('button', { name: '관리자 메뉴 열기' })).toBeFocused()
        await expect(notice).toBeInViewport({ ratio: 1 })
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
  test(`PC 복귀는 제거된 ${name} 포커스를 안전한 메뉴로 옮긴다`, async ({ page }) => {
    const auth = await authentication(page)
    try {
      await focusDashboard(page)
      const control =
        name === '관리 지점'
          ? page.getByRole('combobox', { name })
          : page.getByRole('button', { name })
      await control.focus()
      await expect(control).toBeFocused()
      auth.state.hold = true
      await page.evaluate(() => window.dispatchEvent(new Event('focus')))
      await expect(control).toHaveCount(0)
      await expect(page.getByRole('link', { name: '도장 현황', exact: true })).toBeFocused()
    } finally {
      auth.release()
    }
  })
}

test('복귀 전 이미 포커스를 잃은 보호 컨트롤은 메뉴 포커스를 빼앗지 않는다', async ({ page }) => {
  const auth = await authentication(page)
  try {
    await focusDashboard(page)
    const control = page.getByRole('combobox', { name: '관리 지점' })
    await control.focus()
    await control.blur()
    expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true)
    auth.state.hold = true
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await expect(control).toHaveCount(0)
    expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true)
  } finally {
    auth.release()
  }
})

test.describe('복귀 중 모바일 포커스', () => {
  test.use({ hasTouch: true })
  for (const width of [320, 390]) {
    for (const name of ['관리 지점', '계정 메뉴 열기']) {
      test(`열린 일반 메뉴의 제거된 ${name} 포커스를 복원한다 ${width}`, async ({ page }) => {
        await page.setViewportSize({ width, height: 844 })
        const auth = await authentication(page)
        try {
          await focusDashboard(page)
          await page.getByRole('button', { name: '관리자 메뉴 열기' }).click()
          const dialog = page.getByRole('dialog', { name: '관리자 메뉴' })
          const control =
            name === '관리 지점'
              ? dialog.getByRole('combobox', { name })
              : dialog.getByRole('button', { name })
          await control.focus()
          await expect(control).toBeFocused()
          auth.state.hold = true
          await page.evaluate(() => window.dispatchEvent(new Event('focus')))
          await expect(control).toHaveCount(0)
          await expect(dialog).toBeVisible()
          await expect(dialog.getByRole('button', { name: '관리자 메뉴 닫기' })).toBeFocused()
          await page.keyboard.press('Tab')
          await expect(dialog.getByRole('link', { name: '도장 현황', exact: true })).toBeFocused()
          await page.keyboard.press('Escape')
          await expect(page.getByRole('button', { name: '관리자 메뉴 열기' })).toBeFocused()
          expect(await page.evaluate(() => document.body.style.overflow)).not.toBe('hidden')
        } finally {
          auth.release()
        }
      })
    }
  }
  test('일반 메뉴 링크의 포커스와 DOM은 복귀 중 유지된다', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    const auth = await authentication(page)
    try {
      await focusDashboard(page)
      await page.getByRole('button', { name: '관리자 메뉴 열기' }).click()
      const link = page.getByRole('link', { name: '회원 관리', exact: true })
      await link.focus()
      const original = await link.elementHandle()
      auth.state.hold = true
      await page.evaluate(() => window.dispatchEvent(new Event('focus')))
      await expect(page.getByRole('combobox', { name: '관리 지점' })).toHaveCount(0)
      expect(await original?.evaluate((element) => element.isConnected)).toBe(true)
      await expect(link).toBeFocused()
    } finally {
      auth.release()
    }
  })
  test('열린 계정 서랍은 정보를 제거하고 안전한 버튼에 포커스를 둔다', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    const auth = await authentication(page)
    try {
      await focusDashboard(page)
      await page.getByRole('button', { name: '계정 메뉴 열기' }).click()
      await expect(page.getByText('가상 전환 관리자', { exact: true })).toBeVisible()
      auth.state.hold = true
      await page.evaluate(() => window.dispatchEvent(new Event('focus')))
      await expect(page.getByText('가상 전환 관리자', { exact: true })).toHaveCount(0)
      await expect(page.getByRole('button', { name: '관리자 메뉴 열기' })).toBeFocused()
      expect(await page.evaluate(() => document.body.style.overflow)).not.toBe('hidden')
    } finally {
      auth.release()
    }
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
      await page.evaluate(() => window.dispatchEvent(new Event('focus')))
      await expect.poll(() => auth.state.checks).toBe(checks + 1)
      await page.getByRole('link', { name: '회원 관리', exact: true }).click()
      await expect(page.getByRole('article', { name: '오늘 출석 인원' })).toHaveCount(0)
      expect(memberRequests).toBe(0)
      if (outcome === 'offline') {
        auth.state.abort = true
        auth.release()
      }
      if (outcome === 'timeout') await page.clock.runFor(SESSION_TIMEOUT_MS + 1)
      await expect(page).toHaveURL(/\/login$/)
      await expect(page.getByRole('alert')).toContainText('관리자 로그인 상태를 확인하지 못했습니다. 다시 시도해주세요.')
      await expect(page.locator('.auth-loading-frame')).toHaveCount(0)
      await expect(page.getByText('가상 폐기된 오프라인 목적지')).toHaveCount(0)
      expect(memberRequests).toBe(0)
      expect(auth.state.checks).toBe(checks + 1)
      auth.release()
      await expect.poll(() => auth.state.completed).toBeGreaterThan(completed)
      await expect(page).toHaveURL(/\/login$/)
      await expect(page.getByRole('alert')).toContainText('관리자 로그인 상태를 확인하지 못했습니다. 다시 시도해주세요.')
      await expect(page.locator('.auth-loading-frame')).toHaveCount(0)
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
      await page.evaluate(() => window.dispatchEvent(new Event('focus')))
      await expect.poll(() => auth.state.checks).toBeGreaterThan(checks)
      await page.getByRole('link', { name: '회원 관리', exact: true }).click()
      await expect(page.getByText('권한 확인 후 선택한 화면으로 이동합니다.')).toBeInViewport({
        ratio: 1,
      })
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
      if (outcome === 'expired' || outcome === 'failure') {
        await expect(page).toHaveURL(/\/login$/)
        await expect(page.locator('.auth-loading-frame')).toHaveCount(0)
      }
      if (outcome === 'expired') await expect(page.getByText('Google로 로그인해주세요. 첫 로그인은 승인 신청으로 접수됩니다.', { exact: true })).toBeVisible()
      if (outcome === 'failure') await expect(page.getByRole('alert')).toContainText('가상 인증 실패')
      if (outcome === 'branch')
        await expect(
          page.getByRole('heading', { name: '이 지점에 접근할 수 없습니다' }),
        ).toBeVisible()
      if (outcome === 'version')
        await expect(page.getByRole('article', { name: '오늘 출석 인원' })).toBeVisible()
      expect(memberRequests).toBe(0)
      await expect(page.getByText('가상 폐기 목적지')).toHaveCount(0)
    } finally {
      auth.release()
    }
  })
}

test('동일 권한 버전의 재확인도 이전 조회와 개인정보를 폐기하고 새 응답만 표시한다', async ({
  page,
}) => {
  const auth = await authentication(page)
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
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await expect.poll(() => auth.state.checks).toBeGreaterThan(checks)
    await expect(page.getByText('가상 전환 관리자', { exact: true })).toHaveCount(0)
    await expect(page.getByRole('combobox', { name: '관리 지점' })).toHaveCount(0)
    await expect(page.getByRole('table')).toHaveCount(0)
    state.phase = 'fresh'
    auth.release()
    await expect(page.getByRole('cell', { name: '가상 현재 회원', exact: true })).toBeVisible()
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
  try {
    await page.goto('/admin/suwon/members')
    await page.getByRole('button', { name: '회원 등록', exact: true }).click()
    await page.getByRole('textbox', { name: '이름', exact: true }).fill('가상 비공개 초안')
    auth.state.hold = true
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    const dialog = page.getByRole('dialog', { name: '회원 등록', exact: true })
    await expect(dialog).toHaveCount(0)
    await expect(page.getByRole('textbox')).toHaveCount(0)
    await expect(dialog.getByRole('button', { name: '저장', exact: true })).toHaveCount(0)
    await expect(page.getByRole('heading', { name: '로그인 상태 확인' })).toBeVisible()
    auth.release()
    await expect(page.getByRole('cell', { name: '가상 전환 회원', exact: true })).toBeVisible()
    await expect(page.getByRole('dialog')).toHaveCount(0)
  } finally {
    auth.release()
  }
})

test('같은 지점의 회원 메뉴는 결과 준비까지 현재 URL·활성 메뉴·본문을 유지한다', async ({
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
    await expect(page.getByRole('article', { name: '오늘 출석 인원' })).toContainText('7명')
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
  await authentication(page)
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
  await page.goBack()
  await expect(input).toHaveValue('가상')
  await expect(status).toHaveValue('none')
  await expect(page).toHaveURL(/page=2/)
  await page.goForward()
  await expect(input).toHaveValue('가상 이름')
  await expect(status).toHaveValue('all')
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
  expect(requests).toBe(2)
  expect(auth.state.checks).toBe(2)
  await page.clock.runFor(30_000)
  expect(requests).toBe(2)
  expect(auth.state.checks).toBe(2)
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
  test(`모바일 메뉴 선택은 응답 전에 닫히고 목적·본문·포커스를 유지한다 ${width}`, async ({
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
      const contentHeight = await page
        .locator('.page-content')
        .evaluate((element) => element.getBoundingClientRect().height)
      await page.getByRole('button', { name: '관리자 메뉴 열기', exact: true }).click()
      await expect(page.getByRole('dialog', { name: '관리자 메뉴', exact: true })).toBeVisible()
      await page.getByRole('link', { name: '도장 현황', exact: true }).click()
      await expect.poll(() => held).toBe(true)
      await expect(page.getByRole('dialog')).toHaveCount(0)
      await expect(page).toHaveURL(/\/admin\/suwon\/members$/)
      await expect(
        page.getByRole('cell', { name: '가상 모바일 전환 회원', exact: true }),
      ).toBeVisible()
      await expect(
        page.getByRole('button', { name: '관리자 메뉴 열기', exact: true }),
      ).toBeFocused()
      expect(await page.evaluate(() => document.body.style.overflow)).not.toBe('hidden')
      const destination = page.getByRole('status').filter({ hasText: '도장 현황 화면으로 이동 중' })
      await expect(destination).toBeVisible()
      const bounds = await destination.boundingBox()
      const heading = await page.locator('.page-heading').boundingBox()
      const header = await page.locator('.topbar').boundingBox()
      if (!bounds || !heading || !header)
        throw new Error('전환 상태의 실제 위치를 확인하지 못했습니다.')
      expect(header.height).toBe(64)
      expect(bounds.y).toBeGreaterThanOrEqual(header.y + header.height)
      expect(bounds.y + bounds.height).toBeLessThanOrEqual(heading.y)
      expect(bounds.x).toBeGreaterThanOrEqual(0)
      expect(bounds.x + bounds.width).toBeLessThanOrEqual(width)
      expect(
        await page
          .locator('.page-content')
          .evaluate((element) => element.getBoundingClientRect().height),
      ).toBe(contentHeight)
      pending.release()
      await expect(page.getByRole('article', { name: '오늘 출석 인원' })).toContainText('7명')
      await expect(page).toHaveURL(/\/admin\/suwon$/)
      await expect(destination).toHaveCount(0)
      await expect(page.getByRole('dialog')).toHaveCount(0)
    } finally {
      pending.release()
    }
  })
}

test('추가: 다른 허용 목적지 Enter는 승인 후 PUSH와 Back Forward를 보존한다', async ({ page }) => {
  const auth = await authentication(page)
  let count = 0
  await page.route('**/api/admin/dojos/rouge-suwon/members?*', (route) => {
    count += 1
    return route.fulfill({ json: directory('가상 Enter 회원') })
  })
  try {
    await focusDashboard(page)
    const length = await page.evaluate(() => history.length)
    const link = page.getByRole('link', { name: '회원 관리', exact: true })
    await link.focus()
    auth.state.hold = true
    const checks = auth.state.checks
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await expect.poll(() => auth.state.checks).toBe(checks + 1)
    await page.keyboard.press('Enter')
    expect(count).toBe(0)
    await expect(page).toHaveURL(/\/admin\/suwon$/)
    expect(await page.evaluate(() => history.length)).toBe(length)
    auth.release()
    await expect(page.getByRole('cell', { name: '가상 Enter 회원', exact: true })).toBeVisible()
    await expect(link).toHaveAttribute('aria-current', 'page')
    expect(await page.evaluate(() => history.length)).toBe(length + 1)
    await page.goBack()
    await expect(page).toHaveURL(/\/admin\/suwon$/)
    await page.goForward()
    await expect(page.getByRole('cell', { name: '가상 Enter 회원', exact: true })).toBeVisible()
  } finally { auth.release() }
})

test('추가: PC 문서 바닥의 스크롤은 보호 영역 제거 때 유지된다', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 180 })
  const auth = await authentication(page)
  await page.route('**/api/admin/dojos/rouge-suwon/members?*', (route) => {
    const result = directory('가상 바닥 회원')
    const members = Array.from({ length: 20 }, (_, index) => ({ ...result.members[0], id: `synthetic-bottom-${index}`, name: `가상 바닥 회원 ${index}` }))
    return route.fulfill({ json: { ...result, members } })
  })
  try {
    await page.goto('/admin/suwon/members')
    await expect(page.getByRole('cell', { name: '가상 바닥 회원 0', exact: true })).toBeVisible()
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))
    const metrics = await page.evaluate(() => ({ y: scrollY, max: document.documentElement.scrollHeight - innerHeight }))
    expect(metrics.y).toBeGreaterThan(0)
    expect(Math.abs(metrics.max - metrics.y)).toBeLessThanOrEqual(1)
    auth.state.hold = true
    const checks = auth.state.checks
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await expect.poll(() => auth.state.checks).toBe(checks + 1)
    await expect(page.getByText('가상 바닥 회원 0', { exact: true })).toHaveCount(0)
    expect(await page.evaluate(() => scrollY)).toBe(metrics.y)
    const mode = await page.evaluate(async () => {
      const modulePath = '/src/services/adminSession.ts'
      const module = await import(/* @vite-ignore */ modulePath)
      return module.adminSession.getSnapshot().mode
    })
    expect(mode).toBe('loading')
    auth.release()
    await expect(page.getByRole('cell', { name: '가상 바닥 회원 0', exact: true })).toBeAttached()
  } finally { auth.release() }
})
