import { expect, test, type Locator, type Page } from '@playwright/test'
import type { AdminSession } from '../../src/domain/admin.ts'
import type { AdminDashboard } from '../../src/domain/adminDashboard.ts'
import type { MemberList } from '../../src/domain/memberManagement.ts'

const ADMIN_NAME = '가상 모바일 관리자 전체 이름'
const DOJOS = [
  { id: 'rouge-suwon', slug: 'suwon', name: '수원점' },
  { id: 'rouge-gwangju', slug: 'gwangju', name: '광주점' },
]
const BASE_MENU = ['도장 현황', '회원 관리', '출석 기록', '기본 설정']

/** 외부 계정 없이 서버 세션의 화면 계약만 연다. 서버 권한·저장은 별도 통합 검증 대상이다. */
async function prepareAdmin(page: Page, role: AdminSession['admin']['role'] = 'branch_admin') {
  const session: AdminSession = {
    admin: {
      id: 'synthetic-mobile-header-admin',
      name: ADMIN_NAME,
      email: 'mobile-header@example.test',
      role,
      version: 1,
    },
    dojos: DOJOS,
    csrfToken: 'synthetic-mobile-header-csrf',
    expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
  }
  await page.route('**/api/admin/auth/config', (route) =>
    route.fulfill({
      json: {
        enabled: true,
        configured: true,
        previewEnabled: false,
        clientId: 'synthetic-mobile-header-client',
      },
    }),
  )
  await page.route('**/api/admin/me', (route) => route.fulfill({ json: session }))
  await page.route('**/api/admin/dojos/*/members?*', (route) => {
    const result: MemberList & { environment: 'test' } = {
      branchId: new URL(route.request().url()).pathname.split('/')[4],
      today: '2026-10-15',
      environment: 'test',
      members: [],
    }
    return route.fulfill({ json: result })
  })
  await page.route('**/api/admin/dojos/*/dashboard', (route) => {
    const result: AdminDashboard = {
      branchId: new URL(route.request().url()).pathname.split('/')[4],
      today: '2026-10-15',
      expiryThrough: '2026-10-22',
      attendanceCount: 0,
      activeCount: 0,
      expiringCount: 0,
      members: [],
    }
    return route.fulfill({ json: result })
  })
  await page.goto('/admin/suwon/members')
  await expect(page.getByRole('button', { name: '회원 등록', exact: true })).toBeEnabled()
}

/** 좁은 헤더에서도 실제 조작 대상이 44px 이상이고 같은 줄 안에 있는지 확인한다. */
async function expectCompactHeader(page: Page, controls: Locator[]) {
  await expect(page.locator('.topbar')).toHaveCount(1)
  const header = page.locator('.topbar.mobile-admin-header')
  await expect(header).toBeVisible()
  const bounds = await header.boundingBox()
  if (!bounds) throw new Error('모바일 헤더 위치를 관측하지 못했습니다.')
  expect(bounds.height).toBe(64)
  let previousRight = bounds.x
  for (const control of controls) {
    await expect(control).toBeVisible()
    const target = await control.boundingBox()
    if (!target) throw new Error('모바일 헤더 조작 대상을 관측하지 못했습니다.')
    expect(target.width).toBeGreaterThanOrEqual(44)
    expect(target.height).toBeGreaterThanOrEqual(44)
    expect(target.y).toBeGreaterThanOrEqual(bounds.y)
    expect(target.y + target.height).toBeLessThanOrEqual(bounds.y + bounds.height)
    expect(target.x).toBeGreaterThanOrEqual(previousRight)
    previousRight = target.x + target.width
    expect(previousRight).toBeLessThanOrEqual(bounds.x + bounds.width)
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
}

test('320·360·390·430px 헤더는 한 줄이며 지점·탐색·계정 조작을 유지한다', async ({
  page,
}, info) => {
  await prepareAdmin(page)
  await page.addStyleTag({
    content: 'html { overflow-y: scroll; } html::-webkit-scrollbar { width: 15px; }',
  })
  const missingGutter = await page.evaluate(() =>
    Math.max(0, 15 - (innerWidth - document.documentElement.clientWidth)),
  )
  if (missingGutter) {
    await page.addStyleTag({
      content: `.mobile-header-slot { padding-right: ${missingGutter}px; }`,
    })
  }
  for (const width of [320, 360, 390, 430]) {
    await page.setViewportSize({ width, height: 844 })
    const brand = page.getByRole('link', { name: 'MAT', exact: true })
    await expect(brand).toHaveAttribute('href', '/admin/suwon')
    await expect(brand.locator('img')).toHaveCSS('width', '24px')
    await expect(brand.locator('img')).toHaveCSS('height', '24px')
    await expect(brand.locator('img')).toHaveAttribute('alt', '')
    await expectCompactHeader(page, [
      page.getByRole('button', { name: '관리자 메뉴 열기', exact: true }),
      brand,
      page.getByRole('combobox', { name: '관리 지점', exact: true }),
      page.getByRole('button', { name: '계정 메뉴 열기', exact: true }),
      page.getByRole('button', { name: '만료 예정 기간 설정', exact: true }),
    ])
    await expect(
      page.getByRole('combobox', { name: '관리 지점', exact: true }).getByRole('option'),
    ).toHaveText(DOJOS.map((dojo) => dojo.name))
    await expect(page.getByRole('navigation', { name: '관리자 메뉴', exact: true })).toHaveCount(0)
    await expect(page.getByRole('button', { name: '로그아웃', exact: true })).toHaveCount(0)
    await page.screenshot({ path: info.outputPath(`mobile-header-closed-${width}.png`) })
  }
  const brand = page.getByRole('link', { name: 'MAT', exact: true })
  await brand.focus()
  await expect(brand).toBeFocused()
  await brand.press('Enter')
  await expect(page).toHaveURL(/\/admin\/suwon$/)
  await page.setViewportSize({ width: 1280, height: 900 })
  const menu = page.getByRole('navigation', { name: '관리자 메뉴', exact: true })
  await expect(menu).toBeVisible()
  await expect(menu.locator('.brand-mark')).toHaveCount(0)
  const desktopBrand = page.locator('.admin-brand')
  await expect(desktopBrand).toHaveAttribute('href', '/admin/suwon')
  await expect(desktopBrand.locator('.brand-caption')).toHaveText('주짓수 도장 관리')
  await expect(desktopBrand.locator('img')).toHaveCSS('width', '32px')
  await expect(desktopBrand.locator('img')).toHaveCSS('height', '32px')
  await page.screenshot({ path: info.outputPath('mobile-header-desktop-1280.png') })
})

for (const role of ['branch_admin', 'super_admin'] as const) {
  test(`모바일 메뉴는 ${role}의 기존 순서·권한·현재 위치와 태블릿 경로를 유지한다`, async ({
    page,
  }, info) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await prepareAdmin(page, role)
    await page.getByRole('button', { name: '관리자 메뉴 열기', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: '관리자 메뉴', exact: true })
    await expect(dialog).toHaveJSProperty('tagName', 'DIALOG')
    const close = dialog.getByRole('button', { name: '관리자 메뉴 닫기', exact: true })
    await expect(close).toHaveAttribute('aria-expanded', 'true')
    await close.hover()
    await expect(close).toHaveCSS('background-color', 'rgb(245, 245, 245)')
    await expect(close.locator('svg')).toHaveCSS('stroke', 'rgb(23, 23, 23)')
    const menu = dialog.getByRole('navigation', { name: '관리자 메뉴', exact: true })
    const expected = role === 'super_admin' ? ['관리자 계정', ...BASE_MENU] : BASE_MENU
    await expect(menu.getByRole('link')).toHaveText([...expected, '태블릿 화면'])
    await expect(menu.locator('.brand-mark')).toHaveCount(0)
    await expect(menu.getByRole('link', { name: '개발 기능', exact: true })).toHaveCount(0)
    const active = menu.getByRole('link', { name: '회원 관리', exact: true })
    await expect(active).toHaveAttribute('aria-current', 'page')
    await expect(active).toHaveCSS('color', 'rgb(23, 23, 23)')
    await expect(dialog.getByRole('link', { name: '태블릿 화면', exact: true })).toHaveAttribute(
      'href',
      '/kiosk/suwon',
    )
    await expectCompactHeader(page, [
      dialog.getByRole('button', { name: '관리자 메뉴 닫기', exact: true }),
      dialog.getByRole('combobox', { name: '관리 지점', exact: true }),
      dialog.getByRole('button', { name: '계정 메뉴 열기', exact: true }),
    ])
    await page.screenshot({ path: info.outputPath(`mobile-header-navigation-${role}.png`) })
    await menu.getByRole('link', { name: '도장 현황', exact: true }).click()
    await expect(page).toHaveURL(/\/admin\/suwon$/)
    await expect(dialog).not.toBeVisible()
    await expect(page.getByRole('heading', { name: '도장 현황', exact: true })).toBeVisible()
  })
}

test('미리보기 메뉴는 개발 기능을 유지하고 계정·로그아웃을 만들지 않는다', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 844 })
  await page.goto('/admin/suwon/members')
  await expect(page.locator('tbody tr')).toHaveCount(13)
  await expect(page.getByRole('button', { name: '계정 메뉴 열기', exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: '관리자 메뉴 열기', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '관리자 메뉴', exact: true })
  const menu = dialog.getByRole('navigation', { name: '관리자 메뉴', exact: true })
  await expect(menu.getByRole('link')).toHaveText([...BASE_MENU, '개발 기능', '태블릿 화면'])
  await expect(dialog.getByRole('button', { name: '로그아웃', exact: true })).toHaveCount(0)
  await menu.getByRole('link', { name: '개발 기능', exact: true }).click()
  await expect(page).toHaveURL(/\/admin\/suwon\/development$/)
  await expect(dialog).not.toBeVisible()
  await expect(page.getByRole('heading', { name: '개발 기능', exact: true })).toBeVisible()
})

test('닫기·Escape·배경 닫기는 포커스와 스크롤을 복원하고 키보드는 열린 메뉴 안에 머문다', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await prepareAdmin(page)
  const trigger = page.getByRole('button', { name: '관리자 메뉴 열기', exact: true })
  const priorOverflow = await page.locator('body').evaluate((element) => element.style.overflow)
  for (const method of ['close', 'escape', 'background']) {
    await trigger.click()
    const dialog = page.getByRole('dialog', { name: '관리자 메뉴', exact: true })
    await expect(dialog).toBeVisible()
    await expect(page.locator('body')).toHaveCSS('overflow', 'hidden')
    for (const key of ['Tab', 'Shift+Tab']) {
      for (let index = 0; index < 12; index += 1) {
        await page.keyboard.press(key)
        expect(
          await dialog.evaluate((element) => element.contains(document.activeElement)),
          `${method}: ${key} ${index + 1}회 후 메뉴 안에 포커스가 남아야 합니다.`,
        ).toBe(true)
      }
    }
    if (method === 'close')
      await dialog.getByRole('button', { name: '관리자 메뉴 닫기', exact: true }).click()
    if (method === 'escape') await page.keyboard.press('Escape')
    if (method === 'background') {
      const background = dialog.getByRole('button', { name: '메뉴 배경 닫기', exact: true })
      const bounds = await background.boundingBox()
      if (!bounds) throw new Error('메뉴 바깥 닫기 영역을 관측하지 못했습니다.')
      await background.click({ position: { x: bounds.width - 16, y: 100 } })
    }
    await expect(dialog).not.toBeVisible()
    await expect(trigger).toBeFocused()
    await expect
      .poll(() => page.locator('body').evaluate((element) => element.style.overflow))
      .toBe(priorOverflow)
  }
})

test('계정 메뉴와 탐색 메뉴는 하나씩 열리고 계정 이름 전체·기존 로그아웃을 유지한다', async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await prepareAdmin(page)
  await page.getByRole('button', { name: '관리자 메뉴 열기', exact: true }).click()
  await page.getByRole('button', { name: '계정 메뉴 열기', exact: true }).click()
  const account = page.getByRole('dialog', { name: '계정 메뉴', exact: true })
  await expect(account).toBeVisible()
  await expect(page.getByRole('dialog')).toHaveCount(1)
  await expect(account.getByText(ADMIN_NAME, { exact: true })).toBeVisible()
  await expect(account.getByRole('button', { name: '로그아웃', exact: true })).toBeVisible()
  await expect(account.getByRole('navigation', { name: '관리자 메뉴', exact: true })).toHaveCount(0)
  await page.screenshot({ path: info.outputPath('mobile-header-account.png') })
  await account.getByRole('button', { name: '관리자 메뉴 열기', exact: true }).click()
  await expect(page.getByRole('dialog', { name: '관리자 메뉴', exact: true })).toBeVisible()
  await expect(page.getByRole('dialog')).toHaveCount(1)
  await page.getByRole('button', { name: '계정 메뉴 열기', exact: true }).click()
  await account.getByRole('button', { name: '계정 메뉴 닫기', exact: true }).click()
  await expect(page.getByRole('button', { name: '계정 메뉴 열기', exact: true })).toBeFocused()
  const logoutRequests: { method: string; csrf: string | undefined }[] = []
  await page.route('**/api/admin/auth/logout', (route) => {
    logoutRequests.push({
      method: route.request().method(),
      csrf: route.request().headers()['x-csrf-token'],
    })
    return route.fulfill({ status: 204 })
  })
  await page.getByRole('button', { name: '계정 메뉴 열기', exact: true }).click()
  await account.getByRole('button', { name: '로그아웃', exact: true }).click()
  await expect(page).toHaveURL(/\/login$/)
  await expect
    .poll(() => logoutRequests)
    .toEqual([{ method: 'POST', csrf: 'synthetic-mobile-header-csrf' }])
  await expect
    .poll(() => page.locator('body').evaluate((element) => element.style.overflow))
    .toBe('')
})

test('열린 메뉴의 지점 변경·데스크톱 전환은 메뉴와 스크롤 잠금을 남기지 않는다', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await prepareAdmin(page)
  await page.getByRole('button', { name: '관리자 메뉴 열기', exact: true }).click()
  await page.getByRole('combobox', { name: '관리 지점', exact: true }).selectOption('gwangju')
  await expect(page).toHaveURL(/\/admin\/gwangju$/)
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await page.getByRole('button', { name: '계정 메뉴 열기', exact: true }).click()
  await expect(page.getByRole('dialog', { name: '계정 메뉴', exact: true })).toBeVisible()
  await page.setViewportSize({ width: 1280, height: 900 })
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.getByRole('button', { name: '관리자 메뉴 열기', exact: true })).toHaveCount(0)
  await expect(page.getByRole('navigation', { name: '관리자 메뉴', exact: true })).toBeVisible()
  await expect(page.getByText(ADMIN_NAME, { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: '로그아웃', exact: true })).toBeVisible()
  await expect(page.getByRole('link', { name: '태블릿 화면', exact: true })).toHaveAttribute(
    'href',
    '/kiosk/gwangju',
  )
  await expect
    .poll(() => page.locator('body').evaluate((element) => element.style.overflow))
    .toBe('')
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.getByRole('button', { name: '관리자 메뉴 열기', exact: true })).toBeVisible()
})

test('메뉴 열기·닫기는 검색·필터를 유지하고 닫은 등록 창은 기본값으로 다시 열린다', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await prepareAdmin(page)
  const writes: string[] = []
  page.on('request', (request) => {
    if (request.method() !== 'GET') writes.push(request.method())
  })
  const search = page.getByRole('textbox', { name: '회원 이름 또는 전화번호 검색' })
  const status = page.getByRole('combobox', { name: '회원권 상태', exact: true })
  await search.fill('가상 초안')
  await status.selectOption('none')
  const registrationTrigger = page.getByRole('button', { name: '회원 등록', exact: true })
  await registrationTrigger.click()
  const registration = page.getByRole('dialog', { name: '회원 등록', exact: true })
  await registration.getByLabel('이름', { exact: true }).fill('가상 등록 초안')
  await registration
    .getByRole('textbox', { name: '메모', exact: true })
    .fill('아직 저장하지 않은 내용')
  await registration.press('Escape')
  await page.getByRole('button', { name: '관리자 메뉴 열기', exact: true }).click()
  await page.getByRole('dialog', { name: '관리자 메뉴', exact: true }).press('Escape')
  await expect(search).toHaveValue('가상 초안')
  await expect(status).toHaveValue('none')
  await registrationTrigger.click()
  await expect(registration.getByLabel('이름', { exact: true })).toHaveValue('')
  await expect(registration.getByRole('textbox', { name: '메모', exact: true })).toHaveValue('')
  await registration.press('Escape')
  await expect(registrationTrigger).toBeFocused()
  expect(writes).toEqual([])
})
