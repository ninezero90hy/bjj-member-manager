import { expect, test } from '@playwright/test'

const MIN_TEXT_CONTRAST = 4.5

/** 브라우저의 RGB 색상으로 일반 글자 대비를 계산한다. */
function contrastRatio(foreground: string, background: string): number {
  const luminance = (color: string) => {
    const channels = color
      .match(/[\d.]+/g)
      ?.slice(0, 3)
      .map(Number)
    if (!channels || channels.length !== 3) throw new Error('색상 관측 실패')
    const linear = channels.map((channel) => {
      const value = channel / 255
      if (value <= 0.04045) return value / 12.92
      return ((value + 0.055) / 1.055) ** 2.4
    })
    return linear[0] * 0.2126 + linear[1] * 0.7152 + linear[2] * 0.0722
  }
  const first = luminance(foreground)
  const second = luminance(background)
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05)
}

test('독립 디자인 미리보기의 실제 폰트·대비·검색·테마와 업무 API 미호출', async ({
  page,
}, testInfo) => {
  const apiRequests: string[] = []
  const pageErrors: string[] = []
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
  for (const theme of ['light', 'dark']) {
    if (theme === 'dark') await page.getByRole('button', { name: '어두운 테마' }).click()
    const colors = await page.locator('.mat-badge, .mat-button-primary').evaluateAll((elements) =>
      elements.map((element) => ({
        foreground: getComputedStyle(element).color,
        background: getComputedStyle(element).backgroundColor,
      })),
    )
    for (const color of colors)
      expect(contrastRatio(color.foreground, color.background)).toBeGreaterThanOrEqual(
        MIN_TEXT_CONTRAST,
      )
    await page.screenshot({ path: testInfo.outputPath(`mat-${theme}.png`), fullPage: true })
  }
  await page.getByRole('button', { name: '미리보기 조회' }).click()
  await expect(page.locator('#demo-message')).toContainText('저장은 실행하지 않았습니다')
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
  for (const key of await keys.all()) {
    const bounds = await key.boundingBox()
    expect(bounds?.height).toBeGreaterThanOrEqual(48)
    expect(bounds?.width).toBeGreaterThanOrEqual(48)
  }
  await keys.filter({ hasText: /^1$/ }).click()
  await keys.filter({ hasText: /^2$/ }).click()
  await expect(page.locator('#demo-digits')).toHaveText('1 2 ― ―')
  await page.getByRole('button', { name: '초기화', exact: true }).click()
  await expect(page.locator('#demo-digits')).toHaveText('― ― ― ―')
  await page.getByRole('button', { name: '미리보기 조회' }).focus()
  const outline = await page
    .getByRole('button', { name: '미리보기 조회' })
    .evaluate((button) => getComputedStyle(button).outlineWidth)
  expect(outline).toBe('3px')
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
  const activeBadge = page.locator('.status-active').first()
  await expect(activeBadge).toBeVisible()
  expect(await activeBadge.evaluate((badge) => getComputedStyle(badge).color)).toBe(
    'rgb(11, 112, 85)',
  )
  await page.screenshot({ path: testInfo.outputPath('mat-app-admin.png') })
  await page.goto('/admin/suwon/development')
  await expect(page.getByRole('link', { name: 'MAT 디자인 시스템 미리보기' })).toHaveAttribute(
    'href',
    '/design-system/',
  )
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
    expect(bounds?.height).toBeGreaterThanOrEqual(73)
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.screenshot({ path: testInfo.outputPath('mat-app-kiosk.png'), fullPage: true })
})
