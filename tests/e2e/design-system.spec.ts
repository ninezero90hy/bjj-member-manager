import { MAINTENANCE_PATH } from '../../src/domain/maintenance.ts'
import { observeKioskSounds } from './kiosk-sound-fixture.ts'
import { deviceStates } from './device-fixtures.ts'
import { contrastRatio } from './colorContrast.js'
import { expect, test, type Locator, type Route } from '@playwright/test'
import type { AdminAuthConfiguration, AdminSession } from '../../src/domain/admin.ts'
import { parseDeviceCredential, type KioskDevice } from '../../src/domain/kioskDevice.ts'
import type { ManagedProduct } from '../../src/domain/productManagement.ts'
import {
  KIOSK_IDLE_MS,
  KIOSK_RESULT_MS,
  type KioskLookup,
  type KioskSelection,
} from '../../src/domain/kioskLookup.ts'
import type { KioskAttendance } from '../../src/domain/kioskAttendance.ts'

const MIN_TEXT_CONTRAST = 4.5
const MIN_ADMIN_CONTROL_HEIGHT = 44
const MAX_ADMIN_FORM_WIDTH = 800
const CHOICE_CONTROL_SIZE = 20
const SECONDARY_TEXT_COLOR = 'rgb(82, 82, 91)'

/** 편집 상태와 관계없이 유지해야 하는 외곽의 가로 위치와 너비를 관측한다. */
async function horizontalBounds(target: Locator) {
  return target.evaluate((element) => {
    const bounds = element.getBoundingClientRect()
    return { x: bounds.x, width: bounds.width }
  })
}

/** 폼을 열고 닫아도 목록과 제목의 가로 배치가 바뀌지 않는지 비교한다. */
async function expectHorizontalBounds(
  target: Locator,
  expected: Awaited<ReturnType<typeof horizontalBounds>>,
) {
  const observed = await horizontalBounds(target)
  expect(observed.x).toBeCloseTo(expected.x, 1)
  expect(observed.width).toBeCloseTo(expected.width, 1)
}

/** 작은 선택 컨트롤 옆에서 연결된 레이블이 줄바꿈과 함께 정렬되는지 관측한다. */
async function expectChoiceLayout(checkbox: Locator) {
  const layout = await checkbox.evaluate((element) => {
    if (!(element instanceof HTMLInputElement)) throw new Error('체크박스 관측 실패')
    const label = element.labels?.[0]
    if (!label) throw new Error('체크박스 레이블 관측 실패')
    const textNodes = document.createTreeWalker(label, NodeFilter.SHOW_TEXT)
    let textNode = textNodes.nextNode()
    while (textNode && !textNode.textContent?.trim()) textNode = textNodes.nextNode()
    if (!textNode) throw new Error('체크박스 안내 문구 관측 실패')
    const textContent = textNode.textContent ?? ''
    const range = document.createRange()
    range.setStart(textNode, textContent.search(/\S/))
    range.setEnd(textNode, textContent.trimEnd().length)
    const textBounds = range.getClientRects()[0]
    if (!textBounds) throw new Error('체크박스 안내 배치 관측 실패')
    const textBlock = range.getBoundingClientRect()
    const controlBounds = element.getBoundingClientRect()
    return {
      width: controlBounds.width,
      height: controlBounds.height,
      textGap: textBounds.left - controlBounds.right,
      textCenterDifference: Math.abs(
        textBlock.top + textBlock.height / 2 - (controlBounds.top + controlBounds.height / 2),
      ),
    }
  })
  expect(layout.width).toBeCloseTo(CHOICE_CONTROL_SIZE)
  expect(layout.height).toBeCloseTo(CHOICE_CONTROL_SIZE)
  expect(layout.textGap).toBeGreaterThanOrEqual(4)
  expect(layout.textCenterDifference).toBeLessThanOrEqual(4)
}

/** 실제 안내 문구가 역할에 맞는 글꼴·크기·색상·행간으로 읽히는지 확인한다. */
async function expectKioskCopy(
  paragraph: Locator,
  fontSize: number,
  color = SECONDARY_TEXT_COLOR,
  lineHeightRatio = 1.65,
) {
  await expect(paragraph).toBeVisible()
  const appearance = await paragraph.evaluate((element) => {
    const style = getComputedStyle(element)
    return {
      fontFamily: style.fontFamily,
      fontSize: style.fontSize,
      color: style.color,
      lineHeight: Number.parseFloat(style.lineHeight),
    }
  })
  expect(appearance.fontFamily).toContain('Pretendard')
  expect(appearance.fontSize).toBe(`${fontSize}px`)
  expect(appearance.color).toBe(color)
  expect(appearance.lineHeight).toBeCloseTo(fontSize * lineHeightRatio, 1)
}

/** 줄바꿈한 안내와 연속 행동이 서로 겹치지 않고 지정 간격으로 떨어지는지 관측한다. */
async function expectVerticalGap(first: Locator, second: Locator, expectedGap: number) {
  const firstBounds = await first.boundingBox()
  const secondBounds = await second.boundingBox()
  if (!firstBounds || !secondBounds) throw new Error('안내 간격 관측 실패')
  expect(secondBounds.y - (firstBounds.y + firstBounds.height)).toBeCloseTo(expectedGap, 1)
}

/** 두 삭제 키의 시각적 역할과 한 자리·전체 삭제의 실제 입력 결과를 함께 확인한다. */
async function expectKioskDeletion(scope: Locator, screenshot: () => Promise<void>) {
  for (const digit of '123')
    await scope.getByRole('button', { name: `숫자 ${digit}`, exact: true }).click()
  await expect(scope.getByLabel('4자리 중 3자리 입력됨', { exact: true })).toHaveText(
    /1\s*2\s*3\s*—/,
  )
  const clear = scope.getByRole('button', { name: '전체 삭제', exact: true })
  const backspace = scope.getByRole('button', { name: '마지막 숫자 지우기', exact: true })
  for (const action of [
    {
      button: clear,
      color: 'rgb(133, 84, 0)',
      background: 'rgb(255, 246, 235)',
      iconSize: 18,
    },
    {
      button: backspace,
      color: 'rgb(63, 63, 70)',
      background: 'rgb(244, 244, 245)',
      iconSize: 22,
    },
  ]) {
    await expect(action.button).toBeEnabled()
    await expect(action.button).toHaveCSS('color', action.color)
    await expect(action.button).toHaveCSS('background-color', action.background)
    const appearance = await action.button.evaluate((element) => ({
      fontSize: getComputedStyle(element).fontSize,
      color: getComputedStyle(element).color,
      background: getComputedStyle(element).backgroundColor,
      height: element.getBoundingClientRect().height,
      direction: getComputedStyle(element).flexDirection,
    }))
    expect(appearance.direction).toBe('row')
    expect(appearance.fontSize).toBe('14px')
    expect(appearance.color).toBe(action.color)
    expect(appearance.background).toBe(action.background)
    expect(appearance.height).toBeGreaterThanOrEqual(48)
    expect(contrastRatio(appearance.color, appearance.background)).toBeGreaterThanOrEqual(4.5)
    const icon = action.button.locator('svg')
    await expect(icon).toHaveCount(1)
    await expect(icon).toHaveAttribute('aria-hidden', 'true')
    expect((await icon.boundingBox())?.width).toBe(action.iconSize)
  }
  await screenshot()
  await backspace.click()
  await expect(scope.getByLabel('4자리 중 2자리 입력됨', { exact: true })).toHaveText(
    /1\s*2\s*—\s*—/,
  )
  await clear.click()
  await expect(scope.getByLabel('4자리 중 0자리 입력됨', { exact: true })).toHaveText(
    /—\s*—\s*—\s*—/,
  )
}

test('독립 디자인 미리보기의 실제 폰트·대비·검색·테마와 업무 API 미호출', async ({
  page,
}, testInfo) => {
  const apiRequests: string[] = []
  const pageErrors: string[] = []
  const assetResponses: string[] = []
  page.on('response', (response) => {
    const path = new URL(response.url()).pathname
    if (path === '/design-system/sample.css' || path === '/design-system/sample.js') {
      assetResponses.push(`${path}:${response.status()}`)
    }
  })
  page.on('request', (request) => {
    if (new URL(request.url()).pathname.startsWith('/api/')) apiRequests.push(request.method())
  })
  page.on('pageerror', (error) => pageErrors.push(error.message))
  await page.goto('/design-system/')
  await expect(page.getByRole('heading', { name: /관리에는 명확함/ })).toBeVisible()
  const fontLoaded = await page.evaluate(async () => {
    await document.fonts.load('600 16px Pretendard', '수련')
    return Array.from(document.fonts).some(
      (font) => font.family === 'Pretendard' && font.status === 'loaded',
    )
  })
  expect(fontLoaded).toBe(true)
  await page.getByRole('searchbox', { name: '이름·전화번호 검색' }).fill('김수련')
  await expect(page.locator('#member-table tbody tr:visible')).toHaveCount(1)
  await page.getByRole('searchbox', { name: '이름·전화번호 검색' }).fill('없는 예시')
  await expect(page.locator('#search-empty')).toBeVisible()
  await page.getByRole('searchbox', { name: '이름·전화번호 검색' }).clear()
  const lightBackground = await page
    .locator('body')
    .evaluate((body) => getComputedStyle(body).backgroundColor)
  const themeToggle = page.locator('#theme-toggle')
  await expect(page.getByRole('button', { name: '어두운 테마' })).toBeVisible()
  await expect(themeToggle).toHaveAttribute('aria-pressed', 'false')
  for (const theme of ['light', 'dark']) {
    if (theme === 'dark') {
      await themeToggle.click()
      await expect(themeToggle).toHaveAttribute('aria-pressed', 'true')
      expect(
        await page.locator('body').evaluate((body) => getComputedStyle(body).backgroundColor),
      ).not.toBe(lightBackground)
    }
    const samples = page.locator('.badge, .primary')
    expect(await samples.count()).toBeGreaterThan(0)
    const colors = await samples.evaluateAll((elements) =>
      elements.map((element) => ({
        foreground: getComputedStyle(element).color,
        background: getComputedStyle(element).backgroundColor,
      })),
    )
    for (const color of colors)
      expect(contrastRatio(color.foreground, color.background)).toBeGreaterThanOrEqual(
        MIN_TEXT_CONTRAST,
      )
    await expect(page.locator('[data-digit="1"]')).toHaveCSS('border-color', 'rgb(113, 113, 122)')
    const digitColors = await page.locator('[data-digit="1"]').evaluate((button) => ({
      border: getComputedStyle(button).borderColor,
      background: getComputedStyle(button).backgroundColor,
    }))
    expect(digitColors.border).toBe('rgb(113, 113, 122)')
    expect(contrastRatio(digitColors.border, digitColors.background)).toBeGreaterThanOrEqual(3)
    await page.screenshot({ path: testInfo.outputPath(`mat-${theme}.png`), fullPage: true })
  }
  const lookup = page.getByRole('button', { name: '미리보기 조회' })
  await expect(lookup).toBeDisabled()
  for (const digit of '123') {
    await page.locator(`[data-digit="${digit}"]`).click()
    await expect(lookup).toBeDisabled()
  }
  await expect(page.locator('#demo-digits .filled')).toHaveCount(3)
  await page.locator('[data-digit="4"]').click()
  await expect(lookup).toBeEnabled()
  await expect(page.locator('[data-digit="4"]')).toBeDisabled()
  await expect(page.locator('[data-digit="4"]')).toHaveCSS('background-color', 'rgb(242, 247, 255)')
  await expect(page.locator('[data-digit="4"]')).toHaveCSS('color', 'rgb(39, 39, 42)')
  await page.getByRole('button', { name: '삭제', exact: true }).click()
  await expect(lookup).toBeDisabled()
  await expect(page.locator('#demo-digits .filled')).toHaveCount(3)
  await page.locator('[data-digit="4"]').click()
  await expect(lookup).toBeEnabled()
  await lookup.click()
  await expect(page.locator('#demo-message')).toContainText('조회와 저장은 실행하지 않았습니다')
  await page.getByRole('button', { name: '밝은 테마' }).click()
  await expect(themeToggle).toHaveAttribute('aria-pressed', 'false')
  await page.reload()
  await expect(page.getByRole('heading', { name: /관리에는 명확함/ })).toBeVisible()
  await expect(page.getByRole('button', { name: '어두운 테마' })).toHaveAttribute(
    'aria-pressed',
    'false',
  )
  expect(
    await page.evaluate(() => ({ local: localStorage.length, session: sessionStorage.length })),
  ).toEqual({ local: 0, session: 0 })
  expect(await page.evaluate(async () => (await indexedDB.databases()).length)).toBe(0)
  expect(await page.evaluate(async () => (await caches.keys()).length)).toBe(0)
  expect(await page.context().cookies()).toEqual([])
  expect(assetResponses).toContain('/design-system/sample.css:200')
  expect(assetResponses).toContain('/design-system/sample.js:200')
  expect(apiRequests).toEqual([])
  expect(pageErrors).toEqual([])
})

test('모바일 미리보기의 가로 넘침·48px 터치와 동작 감소', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 740 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/design-system/')
  const overflowing = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)
  expect(overflowing).toBe(false)
  const keys = page.locator('.keypad button')
  await expect(keys).toHaveCount(12)
  for (const key of await keys.all()) {
    const bounds = await key.boundingBox()
    expect(bounds?.height).toBeGreaterThanOrEqual(48)
    expect(bounds?.width).toBeGreaterThanOrEqual(48)
  }
  const search = page.getByRole('searchbox', { name: '이름·전화번호 검색' })
  const memberTableRegion = page.getByRole('region', { name: '가상 회원 목록', exact: true })
  const firstDigit = page.getByRole('button', { name: '1', exact: true })
  const lookup = page.getByRole('button', { name: '미리보기 조회' })
  await search.click()
  await expect(search).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(memberTableRegion).toBeFocused()
  const scroll = await memberTableRegion.evaluate((region) => ({
    left: region.scrollLeft,
    width: region.clientWidth,
    content: region.scrollWidth,
  }))
  expect(scroll.content).toBeGreaterThan(scroll.width)
  await page.keyboard.press('ArrowRight')
  await expect
    .poll(() => memberTableRegion.evaluate((region) => region.scrollLeft))
    .toBeGreaterThan(scroll.left)
  await page.keyboard.press('Tab')
  await expect(firstDigit).toBeFocused()
  await expect(firstDigit).toHaveCSS('outline-style', 'none')
  await expect(firstDigit).toHaveCSS(
    'box-shadow',
    'rgb(255, 255, 255) 0px 0px 0px 2px, rgb(0, 102, 255) 0px 0px 0px 4px',
  )
  const transition = await firstDigit.evaluate((button) =>
    Number.parseFloat(getComputedStyle(button).transitionDuration),
  )
  expect(transition).toBeLessThanOrEqual(0.001)
  for (const digit of ['1', '2', '3', '4']) {
    const key = page.getByRole('button', { name: digit, exact: true })
    await expect(key).toBeFocused()
    await page.keyboard.press(digit === '1' ? 'Space' : 'Enter')
    if (digit !== '4') {
      await expect(lookup).toBeDisabled()
      await page.keyboard.press('Tab')
    }
  }
  await expect(page.locator('#demo-digits')).toHaveText('1 2 3 4')
  await expect(lookup).toBeEnabled()
  await search.click()
  await expect(search).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(memberTableRegion).toBeFocused()
  await page.keyboard.press('Tab')
  const clear = page.getByRole('button', { name: '전체 삭제', exact: true })
  const back = page.getByRole('button', { name: '삭제', exact: true })
  await expect(clear).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(back).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(lookup).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.locator('#demo-message')).toContainText('조회와 저장은 실행하지 않았습니다')
  await page.keyboard.press('Shift+Tab')
  await expect(back).toBeFocused()
  await page.keyboard.press('Space')
  await expect(page.locator('#demo-digits')).toHaveText('1 2 3 —')
  await expect(lookup).toBeDisabled()
  await page.keyboard.press('Shift+Tab')
  await page.keyboard.press('Shift+Tab')
  await expect(clear).toBeFocused()
  await page.keyboard.press('Space')
  await expect(page.locator('#demo-digits')).toHaveText('— — — —')
  await expect(clear).toBeDisabled()
  await page.emulateMedia({ forcedColors: 'active', reducedMotion: 'reduce' })
  const highlightColor = await page.evaluate(() => {
    const probe = document.createElement('span')
    probe.style.color = 'Highlight'
    document.body.append(probe)
    const color = getComputedStyle(probe).color
    probe.remove()
    return color
  })
  async function expectForcedFocus(target: Locator) {
    await expect(target).toBeFocused()
    await expect(target).toHaveCSS('outline-style', 'solid')
    await expect(target).toHaveCSS('outline-width', '2px')
    await expect(target).toHaveCSS('outline-offset', '2px')
    await expect(target).toHaveCSS('outline-color', highlightColor)
  }
  await search.click()
  await expect(search).toBeFocused()
  await page.keyboard.press('Shift+Tab')
  await expect(page.getByRole('button', { name: '어두운 테마' })).toBeFocused()
  await page.keyboard.press('Shift+Tab')
  await expectForcedFocus(page.getByRole('link', { name: '키오스크', exact: true }))
  await page.keyboard.press('Tab')
  await expect(page.getByRole('button', { name: '어두운 테마' })).toBeFocused()
  await page.keyboard.press('Tab')
  await expectForcedFocus(search)
  await page.keyboard.press('Tab')
  await expectForcedFocus(memberTableRegion)
  await page.keyboard.press('Tab')
  await expect(firstDigit).toBeFocused()
  await expect(firstDigit).toHaveCSS('outline-style', 'solid')
  await expect(firstDigit).toHaveCSS('outline-width', '2px')
  await expect(firstDigit).toHaveCSS('outline-offset', '2px')
  await expect(firstDigit).toHaveCSS('outline-color', highlightColor)
})

test('앱 전체의 공통 폰트·입력·상태와 디자인 미리보기 연결', async ({ page }, testInfo) => {
  for (const path of [
    '/login',
    '/admin/suwon',
    '/admin/suwon/members',
    '/admin/suwon/attendance',
    '/admin/suwon/settings',
    '/admin/suwon/development',
    '/kiosk/suwon',
  ]) {
    await page.goto(path)
    await expect(page.locator('body')).not.toBeEmpty()
    await expect
      .poll(() => page.locator('body').evaluate((body) => getComputedStyle(body).fontFamily))
      .toContain('Pretendard')
    const foreground = await page.locator('body').evaluate((body) => getComputedStyle(body).color)
    expect(foreground).toBe('rgb(23, 23, 25)')
  }
  await page.goto('/admin/suwon/members')
  await expect(page.locator('tbody tr')).toHaveCount(13)
  const fieldHeight = await page
    .getByRole('textbox', { name: '회원 이름 또는 전화번호 검색' })
    .evaluate((field) => field.getBoundingClientRect().height)
  expect(fieldHeight).toBeGreaterThanOrEqual(44)
  const activeBadge = page.locator('.business-status-positive:visible').first()
  await expect(activeBadge).toBeVisible()
  await expect(activeBadge).toHaveCSS('border-radius', '16px')
  const badgeColors = await activeBadge.evaluate((badge) => ({
    foreground: getComputedStyle(badge).color,
    background: getComputedStyle(badge).backgroundColor,
  }))
  expect(badgeColors.foreground).toBe('rgb(22, 101, 52)')
  expect(contrastRatio(badgeColors.foreground, badgeColors.background)).toBeGreaterThanOrEqual(
    MIN_TEXT_CONTRAST,
  )
  const sidebarColors = await page
    .locator(
      '.topbar .brand-caption, .topbar .branch-selector-label, .sidebar .nav-caption, .sidebar-bottom, .sidebar-bottom span',
    )
    .evaluateAll((elements) =>
      elements.map((element) => {
        const sidebar = element.closest('.sidebar, .topbar')
        if (!sidebar) throw new Error('사이드바 표면 관측 실패')
        return {
          foreground: getComputedStyle(element).color,
          background: getComputedStyle(sidebar).backgroundColor,
        }
      }),
    )
  for (const color of sidebarColors)
    expect(contrastRatio(color.foreground, color.background)).toBeGreaterThanOrEqual(
      MIN_TEXT_CONTRAST,
    )
  await page.screenshot({ path: testInfo.outputPath('mat-app-admin.png') })
  await page.goto('/admin/suwon/development')
  const sampleLink = page.getByRole('link', { name: 'MAT 공용 UI 샘플' })
  await expect(sampleLink).toHaveAttribute('href', '/design-system/')
  await expect(sampleLink).toHaveAttribute('target', '_blank')
  const [popup] = await Promise.all([page.waitForEvent('popup'), sampleLink.click()])
  await expect(popup).toHaveURL(/\/design-system\/$/)
  await expect(popup).toHaveTitle('MAT 공용 UI 샘플')
  await expect(popup.getByRole('heading', { name: /관리에는 명확함/ })).toBeVisible()
  const sampleSearch = popup.getByRole('searchbox', { name: '이름·전화번호 검색' })
  await expect(sampleSearch).toHaveCSS('border-radius', '16px')
  await expect(sampleSearch).toHaveCSS('background-color', 'rgb(240, 240, 240)')
  for (const theme of ['light', 'dark']) {
    if (theme === 'dark') await popup.getByRole('button', { name: '어두운 테마' }).click()
    const appearance = await sampleSearch.evaluate((field) => {
      const style = getComputedStyle(field)
      return { border: style.borderTopColor, background: style.backgroundColor, color: style.color }
    })
    expect(contrastRatio(appearance.border, appearance.background)).toBeGreaterThanOrEqual(3)
    expect(contrastRatio(appearance.color, appearance.background)).toBeGreaterThanOrEqual(4.5)
    await popup.emulateMedia({ contrast: 'more' })
    await expect(sampleSearch).toHaveCSS(
      'border-top-color',
      theme === 'dark' ? 'rgb(212, 212, 216)' : 'rgb(82, 82, 91)',
    )
    await popup.emulateMedia({ contrast: 'no-preference' })
  }
  await expect(popup.locator('#kiosk .card')).toHaveCSS('border-radius', '12px')
  await popup.close()
})

test('적용된 관리자·키오스크의 모바일 넘침·키보드 포커스·터치 크기', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/admin/suwon/members')
  await expect(page.locator('tbody tr')).toHaveCount(13)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  const search = page.getByRole('textbox', { name: '회원 이름 또는 전화번호 검색' })
  await search.focus()
  expect(await search.evaluate((field) => getComputedStyle(field).outlineWidth)).toBe('3px')
  await page.goto('/kiosk/suwon')
  const numberKeys = page.getByRole('button', { name: /^숫자 \d$/ })
  await expect(numberKeys).toHaveCount(10)
  for (const key of await numberKeys.all()) {
    const bounds = await key.boundingBox()
    expect(bounds?.width).toBeGreaterThanOrEqual(48)
    expect(bounds?.height).toBeGreaterThanOrEqual(48)
  }
  await expectKioskDeletion(page.getByRole('main'), () =>
    page
      .screenshot({
        path: testInfo.outputPath('mat-preview-kiosk-delete-controls-mobile.png'),
        fullPage: true,
      })
      .then(() => undefined),
  )
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.screenshot({ path: testInfo.outputPath('mat-app-kiosk.png'), fullPage: true })
})

test('인증된 설정의 공통 버튼과 체크박스 배치·레이블·키보드·필수 확인·처리 중 잠금', async ({
  page,
}, testInfo) => {
  const branch = { id: 'rouge-suwon', slug: 'suwon', name: '수원점' }
  const authConfiguration: AdminAuthConfiguration = {
    enabled: true,
    configured: true,
    previewEnabled: false,
    clientId: 'synthetic-design-client',
  }
  const session: AdminSession = {
    admin: {
      id: 'synthetic-design-admin',
      name: '가상 디자인 관리자',
      email: 'design@example.test',
      role: 'branch_admin',
      version: 1,
    },
    dojos: [branch],
    csrfToken: 'synthetic-design-csrf',
    expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
  }
  const product: ManagedProduct = {
    id: 'synthetic-design-product',
    branchId: branch.id,
    name: '가상 디자인 회원권',
    type: 'months',
    durationMonths: 1,
    weeklyAttendanceDays: 7,
    isActive: true,
    salesTerms: '디자인 검증용 가상 상품',
    version: 1,
  }
  const device: KioskDevice = {
    id: 'synthetic-design-device',
    branchId: branch.id,
    name: '가상 디자인 태블릿',
    version: 1,
    createdAt: '2026-10-07T00:00:00.000Z',
    lastUsedAt: null,
    revokedAt: null,
    credentialExpiresAt: null,
  }
  const unexpectedApiRequests: string[] = []
  const saveRequests: string[] = []
  let issuedCredential = ''
  let releaseSave: () => void = () => undefined
  const pendingSave = new Promise<void>((resolve) => {
    releaseSave = resolve
  })
  await page.route('**/api/**', (route) => {
    if (new URL(route.request().url()).pathname === MAINTENANCE_PATH) return route.continue()
    unexpectedApiRequests.push(
      `${route.request().method()} ${new URL(route.request().url()).pathname}`,
    )
    return route.fulfill({ status: 404, json: { code: 'SYNTHETIC_ROUTE_REQUIRED' } })
  })
  await page.route('**/api/admin/auth/config', (route) =>
    route.fulfill({ json: authConfiguration }),
  )
  await page.route('**/api/admin/me', (route) => route.fulfill({ json: session }))
  await page.route('**/api/admin/dojos/rouge-suwon/products', (route) =>
    route.fulfill({
      json: {
        branchId: branch.id,
        products: [product],
      },
    }),
  )
  await page.route('**/api/admin/dojos/rouge-suwon/kiosk-devices', (route) =>
    route.fulfill({
      json: {
        branchId: branch.id,
        devices: [device],
        deviceStates: deviceStates([device]),
        persistenceEnabled: true,
      },
    }),
  )
  await page.route('**/api/admin/dojos/rouge-suwon/kiosk-devices', async (route) => {
    if (route.request().method() === 'GET') return route.fallback()
    expect(route.request().method()).toBe('POST')
    saveRequests.push(route.request().postData() ?? '')
    await pendingSave
    await route
      .fulfill({ status: 400, json: { code: 'SYNTHETIC_REJECTION' } })
      .catch(() => undefined)
  })
  await page.route('**/kiosk-devices/synthetic-design-device/credentials', async (route) => {
    expect(route.request().method()).toBe('PUT')
    const payload: unknown = route.request().postDataJSON()
    const credentialInput = parseDeviceCredential(payload)
    expect(credentialInput.version).toBe(device.version)
    issuedCredential = credentialInput.credential
    await route.fulfill({ json: { branchId: branch.id, targetId: device.id, version: 2 } })
  })
  try {
    await page.goto('/admin/suwon/settings')
    await expect(page.getByRole('button', { name: '상품 등록', exact: true })).toBeEnabled()
    await expect(page.getByRole('button', { name: `${product.name} 수정` })).toBeVisible()
    await expect(page.getByRole('link', { name: '기본 설정', exact: true })).toBeVisible()
    await expect(page.getByRole('link', { name: '개발 기능', exact: true })).toHaveCount(0)
    await expect(page.getByText('D1', { exact: false })).toHaveCount(0)
    await expect(page.getByText('Workers', { exact: false })).toHaveCount(0)
    await expect(
      page.getByText(
        '회원·상품·회원권 관리와 출석 조회·수동 처리·실제 도장 현황 집계가 연결되었습니다.',
        { exact: true },
      ),
    ).toHaveCount(0)
    await expect(page.getByRole('tab', { name: '회원권 상품', exact: true })).toHaveCSS(
      'border-radius',
      '16px',
    )
    const appearances = {
      primary: { background: 'rgb(23, 23, 23)', foreground: 'rgb(250, 250, 250)', radius: '16px' },
      outline: { background: 'rgb(255, 255, 255)', foreground: 'rgb(23, 23, 23)', radius: '16px' },
      danger: { background: 'rgb(248, 233, 235)', foreground: 'rgb(180, 35, 50)', radius: '16px' },
    }
    const buttons = [
      { name: '상품 등록', appearance: 'primary', tab: '회원권 상품' },
      { name: '태블릿 등록', appearance: 'primary', tab: '출석 태블릿' },
      { name: `${product.name} 수정`, appearance: 'outline', tab: '회원권 상품' },
      { name: `${device.name} 연결 코드 발급`, appearance: 'outline', tab: '출석 태블릿' },
      { name: `${device.name} 해제`, appearance: 'danger', tab: '출석 태블릿' },
    ] as const
    await expect(page.getByRole('button', { name: '다시 불러오기', exact: true })).toHaveCount(0)
    await expect(
      page.getByRole('button', { name: '기기 목록 다시 불러오기', exact: true }),
    ).toHaveCount(0)
    for (const button of buttons) {
      await page.getByRole('tab', { name: button.tab, exact: true }).click()
      const control = page.getByRole('button', { name: button.name, exact: true })
      expect((await control.boundingBox())?.height).toBeGreaterThanOrEqual(MIN_ADMIN_CONTROL_HEIGHT)
      // 조회 완료로 활성화될 때의 색상 전환이 끝난 실제 MAT 상태를 확인한다.
      await expect
        .poll(() =>
          control.evaluate((element) => ({
            background: getComputedStyle(element).backgroundColor,
            foreground: getComputedStyle(element).color,
            radius: getComputedStyle(element).borderRadius,
          })),
        )
        .toEqual({
          ...appearances[button.appearance],
        })
      expect(
        contrastRatio(
          appearances[button.appearance].foreground,
          appearances[button.appearance].background,
        ),
      ).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST)
    }
    await page.getByRole('tab', { name: '회원권 상품', exact: true }).click()
    await page.screenshot({
      path: testInfo.outputPath('mat-settings-authenticated.png'),
      fullPage: true,
    })
    const productList = page.locator('.settings-list.settings-products-list')
    const devicesPanel = page.locator('.settings-list.settings-devices-list')
    const outlinesByTab = {
      '회원권 상품': [
        productList,
        productList.locator('.settings-list-heading'),
        productList.locator('.table-scroll'),
      ],
      '출석 태블릿': [
        devicesPanel,
        devicesPanel.locator('.settings-list-heading'),
        devicesPanel.locator('.table-scroll'),
      ],
    }
    type SettingsTab = keyof typeof outlinesByTab
    let activeSettingsTab: SettingsTab = '회원권 상품'
    const settingsBounds = new Map<string, Awaited<ReturnType<typeof horizontalBounds>>[]>()
    async function selectSettingsTab(tab: SettingsTab) {
      await page.getByRole('tab', { name: tab, exact: true }).click()
      activeSettingsTab = tab
    }
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 900 })
      for (const tab of ['회원권 상품', '출석 태블릿'] satisfies SettingsTab[]) {
        await selectSettingsTab(tab)
        settingsBounds.set(
          `${tab}:${width}`,
          await Promise.all(outlinesByTab[tab].map(horizontalBounds)),
        )
      }
    }
    async function expectSettingsOutlines(width: number) {
      const expected = settingsBounds.get(`${activeSettingsTab}:${width}`)
      if (!expected) throw new Error('기본 설정의 초기 가로 배치 관측 실패')
      for (const [index, outline] of outlinesByTab[activeSettingsTab].entries())
        await expectHorizontalBounds(outline, expected[index])
    }
    async function expectSettingsDialog(dialog: Locator) {
      const bounds = await dialog.boundingBox()
      if (!bounds) throw new Error('기본 설정 작업 창 관측 실패')
      const viewport = page.viewportSize()
      if (!viewport) throw new Error('기본 설정 화면 크기 관측 실패')
      expect(bounds.width).toBeLessThanOrEqual(MAX_ADMIN_FORM_WIDTH)
      expect(bounds.x).toBeGreaterThanOrEqual(12)
      expect(bounds.x + bounds.width).toBeLessThanOrEqual(viewport.width - 12)
    }
    // 승인한 시안 1: 작업 창은 독립 폭을 쓰고 뒤의 목록·제목 배치는 유지한다.
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 900 })
      await selectSettingsTab('회원권 상품')
      await page.getByRole('button', { name: '상품 등록', exact: true }).click()
      const productCreation = page.getByRole('dialog', { name: '상품 등록', exact: true })
      await expect(productCreation).toBeVisible()
      await expectSettingsDialog(productCreation)
      expect((await horizontalBounds(productCreation.locator('form'))).width).toBeLessThanOrEqual(
        MAX_ADMIN_FORM_WIDTH,
      )
      await expectSettingsOutlines(width)
      await productCreation.getByRole('button', { name: '닫기', exact: true }).click()
      await expect(productCreation).not.toBeVisible()
      await expectSettingsOutlines(width)
      await selectSettingsTab('출석 태블릿')
      for (const editor of [
        {
          button: '태블릿 등록',
          dialog: page.getByRole('dialog', { name: '태블릿 등록', exact: true }),
          control: page.getByRole('textbox', { name: '기기 이름', exact: true }),
        },
        {
          button: `${device.name} 해제`,
          dialog: page.getByRole('alertdialog', { name: `${device.name} 해제`, exact: true }),
          control: page.getByRole('checkbox', { name: '기기 해제를 확인했습니다' }),
        },
        {
          button: `${device.name} 연결 코드 발급`,
          dialog: page.getByRole('dialog', {
            name: `${device.name} 연결 코드 발급·교체`,
            exact: true,
          }),
          control: page.getByRole('form', { name: '기기 자격 증명 발급' }),
        },
      ]) {
        await devicesPanel.getByRole('button', { name: editor.button, exact: true }).click()
        await expect(editor.control).toBeVisible()
        await expectSettingsOutlines(width)
        await editor.dialog.getByRole('button', { name: '닫기', exact: true }).click()
        await expect(editor.control).not.toBeVisible()
        await expectSettingsOutlines(width)
      }
    }
    await selectSettingsTab('회원권 상품')
    await page.getByRole('button', { name: `${product.name} 수정`, exact: true }).click()
    const productEditor = page.getByRole('dialog', { name: '상품 수정', exact: true })
    const saleCheckbox = productEditor.getByRole('checkbox', { name: '판매 중', exact: true })
    await expect(saleCheckbox).toBeChecked()
    await productEditor.getByText('판매 중', { exact: true }).click()
    await expect(saleCheckbox).not.toBeChecked()
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 900 })
      await expectSettingsDialog(productEditor)
      await expectSettingsOutlines(width)
      const fields = [
        productEditor.getByLabel('상품명', { exact: true }),
        productEditor.getByRole('combobox', { name: '상품 유형', exact: true }),
        productEditor.getByLabel('이용 개월 수', { exact: true }),
        productEditor.getByRole('combobox', { name: /^주 출석 가능일/ }),
        productEditor.getByRole('textbox', { name: '별도 약정 혜택·판매 조건', exact: true }),
      ]
      const layouts = await Promise.all(
        fields.map((field) =>
          field.evaluate((element) => {
            if (!(element instanceof HTMLInputElement || element instanceof HTMLSelectElement))
              throw new Error('상품 입력 필드 관측 실패')
            const label = element.labels?.[0]
            if (!label || !element.form) throw new Error('상품 입력 폼·레이블 관측 실패')
            const controlBounds = element.getBoundingClientRect()
            const labelBounds = label.getBoundingClientRect()
            const labelStyle = getComputedStyle(label)
            return {
              x: controlBounds.x,
              y: controlBounds.y,
              width: controlBounds.width,
              height: controlBounds.height,
              labelY: labelBounds.y,
              labelHeight: labelBounds.height,
              labelFontSize: labelStyle.fontSize,
              labelGap: labelStyle.rowGap,
              fontFamily: getComputedStyle(element).fontFamily,
              tagName: element.tagName,
              formWidth: element.form.getBoundingClientRect().width,
            }
          }),
        ),
      )
      const [name, type, months, weeklyDays, terms] = layouts
      const weeklyGuide = productEditor.locator('[data-notice-tone=info]').filter({
        hasText: '한국 시간 월요일~일요일 기준',
      })
      const weeklyGuideBounds = await weeklyGuide.boundingBox()
      if (!weeklyGuideBounds) throw new Error('주 출석 가능일 안내를 찾지 못했습니다.')
      expect(weeklyGuideBounds.x).toBeCloseTo(weeklyDays.x, 1)
      expect(weeklyGuideBounds.y - weeklyDays.y - weeklyDays.height).toBeCloseTo(4, 1)
      const weeklyFieldBottom = weeklyGuideBounds.y + weeklyGuideBounds.height

      for (const field of layouts) {
        expect(field.labelFontSize).toBe('14px')
        expect(field.labelGap).toBe('8px')
        expect(field.fontFamily).toContain('Pretendard')
        expect(field.height).toBeGreaterThanOrEqual(MIN_ADMIN_CONTROL_HEIGHT)
        expect(field.formWidth).toBeLessThanOrEqual(MAX_ADMIN_FORM_WIDTH)
      }
      expect(name.width).toBeCloseTo(name.formWidth, 1)
      expect(terms.width).toBeCloseTo(name.width, 1)
      expect(terms.x).toBeCloseTo(name.x, 1)
      expect(terms.height).toBeCloseTo(name.height, 1)
      expect(terms.tagName).toBe('INPUT')
      if (width === 1280) {
        expect(name.width).toBeGreaterThan(500)
        expect(type.width).toBeCloseTo(name.width, 1)
        for (const field of [months, weeklyDays])
          expect(field.width * 2 + 24).toBeCloseTo(name.width, 1)
        expect(type.labelY - (name.labelY + name.labelHeight)).toBeCloseTo(20, 1)
        expect(months.labelY - (type.labelY + type.labelHeight)).toBeCloseTo(20, 1)
        expect(months.labelY).toBeCloseTo(weeklyDays.labelY, 1)
        expect(weeklyDays.x - (months.x + months.width)).toBeCloseTo(24, 1)
        expect(terms.labelY - weeklyFieldBottom).toBeCloseTo(20, 1)
      }
      if (width === 390) {
        for (const field of layouts) {
          expect(field.x).toBeCloseTo(name.x, 1)
          expect(field.width).toBeCloseTo(name.width, 1)
        }
        for (let index = 1; index < layouts.length; index += 1) {
          const previous = layouts[index - 1]
          const previousBottom =
            previous === weeklyDays ? weeklyFieldBottom : previous.labelY + previous.labelHeight
          expect(layouts[index].labelY - previousBottom).toBeCloseTo(20, 1)
        }
      }
      const saveBounds = await productEditor
        .getByRole('button', { name: '저장', exact: true })
        .boundingBox()
      const closeBounds = await productEditor
        .getByRole('button', { name: '취소', exact: true })
        .boundingBox()
      if (!saveBounds || !closeBounds) throw new Error('상품 폼 행동 배치 관측 실패')
      expect(saveBounds.x + saveBounds.width).toBeCloseTo(name.x + name.width, 1)
      expect(closeBounds.y).toBeCloseTo(saveBounds.y, 1)
      expect(saveBounds.x - (closeBounds.x + closeBounds.width)).toBeCloseTo(12, 1)
      await expectChoiceLayout(saleCheckbox)
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      )
      await productEditor.screenshot({
        path: testInfo.outputPath(`mat-product-edit-${width === 1280 ? 'desktop' : 'mobile'}.png`),
      })
    }
    await productEditor.getByRole('button', { name: '닫기', exact: true }).click()
    await expectSettingsOutlines(390)
    await page.setViewportSize({ width: 1280, height: 900 })
    await selectSettingsTab('출석 태블릿')
    await page.getByRole('button', { name: `${device.name} 연결 코드 발급` }).click()
    const credentialForm = page.getByRole('form', { name: '기기 자격 증명 발급' })
    await expect(credentialForm).toBeVisible()
    await expectSettingsOutlines(1280)
    const credentialConfirmation = credentialForm.getByRole('checkbox', {
      name: '기기와 기존 코드 교체를 확인했습니다',
    })
    await expectChoiceLayout(credentialConfirmation)
    await credentialForm.getByText('기기와 기존 코드 교체를 확인했습니다', { exact: true }).click()
    await expect(credentialConfirmation).toBeChecked()
    await page.screenshot({
      path: testInfo.outputPath('mat-device-connection-confirmation.png'),
      fullPage: true,
    })
    await page.setViewportSize({ width: 390, height: 900 })
    await expectSettingsOutlines(390)
    await expectChoiceLayout(credentialConfirmation)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await page.screenshot({
      path: testInfo.outputPath('mat-device-connection-confirmation-mobile.png'),
      fullPage: true,
    })
    await credentialForm.getByRole('button', { name: '연결 코드 발급 확정' }).click()
    const credentialReceipt = page.getByRole('region', { name: '기기 자격 증명 전달' })
    const connectionCode = credentialReceipt.getByRole('textbox', { name: '태블릿 연결 코드' })
    await expect(connectionCode).toBeVisible()
    await expectSettingsOutlines(390)
    expect(issuedCredential).toHaveLength(43)
    await expect(connectionCode).toHaveValue(issuedCredential)
    await expect(connectionCode).not.toBeEditable()
    await expect(connectionCode).toBeEnabled()
    await page.setViewportSize({ width: 390, height: 900 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await expect(connectionCode).toHaveValue(issuedCredential)
    await page.setViewportSize({ width: 1280, height: 900 })
    await expectSettingsOutlines(1280)
    await page.setViewportSize({ width: 390, height: 900 })
    await expectSettingsOutlines(390)
    await page.screenshot({
      path: testInfo.outputPath('mat-device-connection-code-mobile.png'),
      fullPage: true,
    })
    await credentialReceipt.getByRole('button', { name: '코드 전달 완료·닫기' }).click()
    await expect(connectionCode).toHaveCount(0)
    await expectSettingsOutlines(390)
    await page.getByRole('button', { name: `${device.name} 해제` }).click()
    const revokeConfirmation = page.getByRole('checkbox', { name: '기기 해제를 확인했습니다' })
    await expectChoiceLayout(revokeConfirmation)
    await expectSettingsOutlines(390)
    await revokeConfirmation.check()
    await page.screenshot({
      path: testInfo.outputPath('mat-device-revoke-mobile.png'),
      fullPage: true,
    })
    await page.getByRole('button', { name: '닫기', exact: true }).click()
    await expect(revokeConfirmation).not.toBeVisible()
    await expectSettingsOutlines(390)
    await page.setViewportSize({ width: 1280, height: 900 })
    await page.getByRole('button', { name: '태블릿 등록', exact: true }).click()
    const confirmationText = '등록할 지점과 기기 이름을 확인했습니다'
    const confirmation = devicesPanel.getByRole('checkbox', { name: confirmationText })
    const deviceName = devicesPanel.getByRole('textbox', { name: '기기 이름', exact: true })
    const save = page
      .getByRole('dialog', { name: '태블릿 등록', exact: true })
      .getByRole('button', { name: '저장', exact: true })
    await deviceName.fill('가상 확인 태블릿')
    await expectSettingsOutlines(1280)
    expect(
      await confirmation.evaluate((element) => {
        if (!(element instanceof HTMLInputElement)) throw new Error('필수 확인 관측 실패')
        return { required: element.required, valueMissing: element.validity.valueMissing }
      }),
    ).toEqual({ required: true, valueMissing: true })
    await expect(save).toBeDisabled()
    expect(saveRequests).toEqual([])
    await devicesPanel.getByText(confirmationText, { exact: true }).click()
    await expect(confirmation).toBeChecked()
    await deviceName.focus()
    await page.keyboard.press('Tab')
    await expect(confirmation).toBeFocused()
    expect(
      await confirmation.evaluate((element) => ({
        keyboardFocus: element.matches(':focus-visible'),
        outlineWidth: getComputedStyle(element).outlineWidth,
      })),
    ).toEqual({ keyboardFocus: true, outlineWidth: '3px' })
    await page.keyboard.press('Space')
    await expect(confirmation).not.toBeChecked()
    await page.keyboard.press('Space')
    await expect(confirmation).toBeChecked()
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 900 })
      await expectSettingsOutlines(width)
      await expectChoiceLayout(confirmation)
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      )
    }
    await page.screenshot({
      path: testInfo.outputPath('mat-tablet-registration-mobile.png'),
      fullPage: true,
    })
    await save.click()
    await expect.poll(() => saveRequests.length).toBe(1)
    expect(JSON.parse(saveRequests[0])).toEqual({ name: '가상 확인 태블릿' })
    await expect(confirmation).toBeDisabled()
    await expect(deviceName).toBeDisabled()
    await expect(devicesPanel.getByRole('button', { name: '저장', exact: true })).toBeDisabled()
    releaseSave()
    await expect(confirmation).toBeEnabled()
    const registrationError = devicesPanel.getByRole('alert')
    await expect(registrationError).toBeVisible()
    expect(await registrationError.evaluate((element) => getComputedStyle(element).color)).toBe(
      'rgb(180, 35, 50)',
    )
    expect(unexpectedApiRequests).toEqual([])
  } finally {
    releaseSave()
  }
})

test('태블릿 연결 입력창과 두 버튼은 모바일·세로·가로 화면에서 같은 폭으로 정렬된다', async ({
  page,
}, testInfo) => {
  const configuration: AdminAuthConfiguration = {
    enabled: true,
    configured: true,
    previewEnabled: false,
    clientId: 'synthetic-connection-design-client',
  }
  await page.route('**/api/admin/auth/config', (route) => route.fulfill({ json: configuration }))
  await page.route('**/api/admin/me', (route) =>
    route.fulfill({ status: 401, json: { code: 'AUTH_REQUIRED' } }),
  )
  await page.route('**/api/kiosk/session?branchId=rouge-suwon', (route) =>
    route.fulfill({ status: 401, json: { code: 'DEVICE_UNAUTHORIZED' } }),
  )
  await page.goto('/kiosk/suwon')
  await expect(page.getByRole('heading', { name: '수원점 태블릿 연결' })).toBeVisible()
  const initialGuide = page.locator('#kiosk-connection-notice')
  await expect(initialGuide).toHaveAttribute('data-notice-tone', 'info')
  await expect(page.getByRole('alert')).toHaveCount(0)
  const code = page.getByLabel('태블릿 연결 코드', { exact: true })
  await expect(code).toHaveAccessibleDescription(
    '관리자가 발급한 이 지점의 연결 코드를 입력해주세요.',
  )
  const connect = page.getByRole('button', { name: '기기 연결', exact: true })
  const retry = page.getByRole('button', { name: '현재 기기 권한 다시 확인', exact: true })
  for (const viewport of [
    { width: 1280, height: 900 },
    { width: 768, height: 1024 },
    { width: 1024, height: 768 },
    { width: 390, height: 844 },
  ]) {
    await page.setViewportSize(viewport)
    await page.screenshot({
      path: testInfo.outputPath(`mat-kiosk-connection-${viewport.width}.png`),
      fullPage: true,
    })
    const appearance = await code.evaluate((element) => {
      const style = getComputedStyle(element)
      return {
        border: style.borderColor,
        borderWidth: style.borderWidth,
        background: style.backgroundColor,
        color: style.color,
        radius: style.borderRadius,
      }
    })
    expect(appearance.border).toBe('rgb(113, 113, 122)')
    expect(appearance.borderWidth).toBe('1px')
    expect(appearance.background).toBe('rgb(255, 255, 255)')
    expect(appearance.color).toBe('rgb(24, 24, 27)')
    expect(appearance.radius).toBe('6px')
    expect(contrastRatio(appearance.border, appearance.background)).toBeGreaterThanOrEqual(3)
    const expected = await horizontalBounds(retry)
    for (const control of [code, connect, retry]) {
      await expect(control).toBeVisible()
      await expectHorizontalBounds(control, expected)
      expect((await control.boundingBox())?.height).toBeGreaterThanOrEqual(48)
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  }
})

test('등록 키오스크 상태별 안내의 읽기 스타일·간격과 미확정 저장·5초 완료 초기화', async ({
  page,
}, testInfo) => {
  const referenceTime = new Date('2026-10-07T03:00:00.000Z')
  await page.clock.install({ time: referenceTime })
  await page.clock.pauseAt(referenceTime)
  const token = 'a'.repeat(43)
  const authConfiguration: AdminAuthConfiguration = {
    enabled: true,
    configured: true,
    previewEnabled: false,
    clientId: 'synthetic-kiosk-design-client',
  }
  const identity: {
    id: string
    branchId: string
    name: string
    version: number
    expiresAt: string
  } = {
    id: 'synthetic-kiosk-design-device',
    branchId: 'rouge-suwon',
    name: '가상 안내 태블릿',
    version: 1,
    expiresAt: '2027-01-01T00:00:00.000Z',
  }
  let lookup: KioskLookup = { outcome: 'manager_required', candidates: [] }
  const selection: KioskSelection = {
    displayName: '가상회원',
    today: '2026-10-07',
    status: 'active',
    productName: '가상 1개월권',
    endDate: '2026-11-06',
    remainingDays: 31,
  }
  const receipt: KioskAttendance = {
    attendanceId: 'synthetic-kiosk-design-attendance',
    attendanceDate: selection.today,
    checkedInAt: '2026-10-07T03:00:00.000Z',
    outcome: 'created',
    replayed: false,
    displayName: selection.displayName,
    productName: selection.productName,
    startDate: selection.today,
    endDate: '2026-11-06',
    remainingDays: 31,
  }
  const unexpectedApiRequests: string[] = []
  const saves: Route[] = []
  await page.route('**/api/**', (route) => {
    if (new URL(route.request().url()).pathname === MAINTENANCE_PATH) return route.continue()
    unexpectedApiRequests.push(
      `${route.request().method()} ${new URL(route.request().url()).pathname}`,
    )
    return route.fulfill({ status: 404, json: { code: 'SYNTHETIC_ROUTE_REQUIRED' } })
  })
  await page.route('**/api/admin/auth/config', (route) =>
    route.fulfill({ json: authConfiguration }),
  )
  await page.route('**/api/admin/me', (route) =>
    route.fulfill({ status: 401, json: { code: 'AUTH_REQUIRED' } }),
  )
  await observeKioskSounds(page)
  await page.route('**/api/kiosk/session?branchId=rouge-suwon', (route) =>
    route.fulfill({ json: identity }),
  )
  await page.route('**/api/kiosk/member-lookups?branchId=rouge-suwon', (route) => {
    expect(route.request().postDataJSON()).toEqual({ lastFour: '1001' })
    return route.fulfill({ json: lookup })
  })
  await page.route('**/api/kiosk/member-selections?branchId=rouge-suwon', (route) => {
    expect(route.request().postDataJSON()).toEqual({ selectionToken: token })
    return route.fulfill({ json: selection })
  })
  await page.route('**/api/kiosk/check-ins?branchId=rouge-suwon', (route) => {
    expect(route.request().method()).toBe('POST')
    saves.push(route)
  })
  const kiosk = page.getByRole('region', { name: '등록 기기 회원 조회' })
  const idleText = '30초간 입력이 없으면 처음 화면으로 돌아갑니다.'
  const idleGuide = kiosk.locator('[data-notice-tone=info]').filter({ hasText: idleText })
  const uncertainGuide = kiosk.locator('[data-notice-tone=warning]').filter({
    hasText: '이미 저장됐을 수 있습니다.',
  })
  const expectNoOverflow = async () => {
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  }
  const enterMember = async () => {
    for (const digit of '1001')
      await kiosk.getByRole('button', { name: `숫자 ${digit}`, exact: true }).click()
    await kiosk.getByRole('button', { name: '회원 확인', exact: true }).click()
  }
  try {
    await page.goto('/kiosk/suwon')
    await expect(kiosk).toBeVisible()
    await expect(
      kiosk.getByRole('heading', { name: '출석 · 회원권 확인', exact: true }),
    ).toBeVisible()
    await expect(page.getByText('기기 인증을 확인했습니다', { exact: false })).toHaveCount(0)
    await expect(
      page.getByRole('button', { name: '현재 기기 권한 다시 확인', exact: true }),
    ).toHaveCount(0)
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 900 })
      await expectKioskCopy(
        kiosk.getByText('수원점 · 휴대폰 번호 뒤 4자리를 입력해주세요.', { exact: true }),
        16,
      )
      await expectKioskCopy(idleGuide, 14, SECONDARY_TEXT_COLOR, 20 / 14)
      await expect(kiosk.getByText('출석 저장을 눌러주세요.', { exact: false })).toHaveCount(0)
      const guidanceAppearance = await idleGuide.evaluate((paragraph) => {
        const guidance = paragraph.parentElement
        if (!guidance) throw new Error('입력 안내 영역 관측 실패')
        const style = getComputedStyle(guidance)
        return {
          background: style.backgroundColor,
          padding: style.padding,
          radius: style.borderRadius,
          paragraphMargin: getComputedStyle(paragraph).margin,
        }
      })
      expect(guidanceAppearance).toEqual({
        background: 'rgb(247, 247, 248)',
        padding: '16px',
        radius: '8px',
        paragraphMargin: '0px',
      })
      await expectNoOverflow()
      await page.screenshot({
        path: testInfo.outputPath(`mat-registered-kiosk-input-${width}.png`),
        fullPage: true,
      })
    }
    await expectKioskDeletion(kiosk, () =>
      page
        .screenshot({
          path: testInfo.outputPath('mat-registered-kiosk-delete-controls-mobile.png'),
          fullPage: true,
        })
        .then(() => undefined),
    )
    expect(saves).toHaveLength(0)
    await kiosk.getByRole('button', { name: '숫자 1', exact: true }).click()
    await page.clock.fastForward(KIOSK_IDLE_MS - 1)
    await expect(kiosk.getByLabel('4자리 중 1자리 입력됨', { exact: true })).toBeVisible()
    await page.clock.fastForward(1)
    await expect(kiosk.getByLabel('4자리 중 0자리 입력됨', { exact: true })).toBeVisible()
    await enterMember()
    await expect(kiosk.getByRole('heading', { name: '안내 데스크에 확인해주세요' })).toBeVisible()
    const managerGuide = kiosk.locator('[data-notice-tone=warning]').filter({
      hasText: '같은 이름의 회원이 있거나 후보가 많습니다.',
    })
    await expect(managerGuide).toContainText('안내 데스크에서 관리자에게 확인해주세요.')
    await expect(managerGuide.locator('br')).toHaveCount(1)
    await expectKioskCopy(managerGuide, 14, 'rgb(154, 52, 18)', 20 / 14)
    await expectNoOverflow()
    await kiosk.getByRole('button', { name: '다시 입력', exact: true }).click()
    lookup = {
      outcome: 'choose',
      candidates: [
        { displayName: selection.displayName, selectionToken: token },
        { displayName: '가상가족', selectionToken: 'b'.repeat(43) },
      ],
    }
    await enterMember()
    await expect(kiosk.getByRole('heading', { name: '본인을 선택해주세요' })).toBeVisible()
    await expectVerticalGap(
      kiosk.getByRole('button', { name: '가상회원 선택', exact: true }),
      kiosk.getByRole('button', { name: '가상가족 선택', exact: true }),
      12,
    )
    await expectNoOverflow()
    await page.screenshot({
      path: testInfo.outputPath('mat-registered-kiosk-candidates-mobile.png'),
      fullPage: true,
    })
    await kiosk.getByRole('button', { name: '가상회원 선택', exact: true }).click()
    await expect(
      kiosk.getByText('회원권 조회만 완료됐습니다. 출석 저장을 눌러주세요.', { exact: true }),
    ).toHaveCount(0)
    const saveButton = kiosk.getByRole('button', { name: '출석 저장', exact: true })
    const resetInput = kiosk.getByRole('button', { name: '다시 입력', exact: true })
    const restart = kiosk.getByRole('button', { name: '처음으로', exact: true })
    await expectVerticalGap(saveButton, resetInput, 12)
    await expectKioskCopy(idleGuide, 14, SECONDARY_TEXT_COLOR, 20 / 14)
    await expectVerticalGap(resetInput, idleGuide, 12)
    expect(saves).toHaveLength(0)
    await expectNoOverflow()
    await page.screenshot({
      path: testInfo.outputPath('mat-registered-kiosk-selected-mobile.png'),
      fullPage: true,
    })
    await saveButton.click()
    await expect.poll(() => saves.length).toBe(1)
    await expect(kiosk.getByRole('button', { name: '저장 확인 중…', exact: true })).toBeDisabled()
    await expectKioskCopy(kiosk.getByText('저장 여부를 확인해주세요.', { exact: true }), 16)
    await saves[0].fulfill({ status: 503, json: { code: 'DATABASE_UNAVAILABLE' } })
    const retry = kiosk.getByRole('button', { name: '같은 요청으로 다시 확인', exact: true })
    await expect(retry).toBeEnabled()
    const failure = kiosk.getByRole('alert')
    await expect(failure).toContainText('출석 저장 결과를 확인하지 못했습니다')
    await expectKioskCopy(failure, 14, 'rgb(180, 35, 50)')
    await expectKioskCopy(uncertainGuide, 14, 'rgb(154, 52, 18)', 20 / 14)
    await expect(uncertainGuide.locator('br')).toHaveCount(1)
    await expectVerticalGap(retry, restart, 12)
    await expectVerticalGap(restart, uncertainGuide, 12)
    await expect(
      kiosk.getByRole('heading', { name: '출석이 저장되었습니다', exact: true }),
    ).toHaveCount(0)
    await expect(kiosk.getByRole('heading', { name: `${selection.displayName}님` })).toHaveCount(0)
    await expectNoOverflow()
    await page.screenshot({
      path: testInfo.outputPath('mat-registered-kiosk-unconfirmed-mobile.png'),
      fullPage: true,
    })
    await page.clock.fastForward(KIOSK_IDLE_MS)
    await expect(retry).toBeEnabled()
    expect(saves).toHaveLength(1)
    await retry.click()
    await expect.poll(() => saves.length).toBe(2)
    const originalRequest = saves[0].request()
    const retryRequest = saves[1].request()
    expect(originalRequest.headers()['idempotency-key']).toMatch(/^[a-f0-9-]{36}$/)
    expect(retryRequest.headers()['idempotency-key']).toBe(
      originalRequest.headers()['idempotency-key'],
    )
    expect(retryRequest.postDataJSON()).toEqual({ selectionToken: token })
    expect(retryRequest.postData()).toBe(originalRequest.postData())
    await saves[1].fulfill({
      json: receipt,
      headers: { 'X-Bjj-Kiosk-Receipt-Format': 'full-name-v1' },
    })
    const completed = kiosk.getByRole('heading', { name: '출석이 저장되었습니다', exact: true })
    await expect(completed).toBeVisible()
    const completionGuide = kiosk.locator('[data-notice-tone=info]').filter({
      hasText: '5초 후 처음 화면으로 돌아갑니다.',
    })
    await expectKioskCopy(completionGuide, 14, SECONDARY_TEXT_COLOR, 20 / 14)
    await expectVerticalGap(restart, completionGuide, 12)
    await expectNoOverflow()
    await page.screenshot({
      path: testInfo.outputPath('mat-registered-kiosk-completed-mobile.png'),
      fullPage: true,
    })
    await page.clock.fastForward(KIOSK_RESULT_MS - 1)
    await expect(completed).toBeVisible()
    await page.clock.fastForward(1)
    await expect(completed).toHaveCount(0)
    await expect(kiosk.getByLabel('4자리 중 0자리 입력됨', { exact: true })).toBeVisible()
    await expectKioskCopy(idleGuide, 14, SECONDARY_TEXT_COLOR, 20 / 14)
    expect(unexpectedApiRequests).toEqual([])
  } finally {
    for (const save of saves) await save.abort().catch(() => undefined)
  }
})
