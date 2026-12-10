import {
  resolveAttendanceRange,
  parseAttendanceRangeSearch,
} from '../../src/domain/adminAttendance.ts'
import { expect, test, type Page } from '@playwright/test'
import type { AdminSession } from '../../src/domain/admin.ts'
import type { AdminDashboard } from '../../src/domain/adminDashboard.ts'

const today = '2026-10-07'
const dashboard: AdminDashboard = {
  branchId: 'rouge-suwon',
  today,
  expiryThrough: '2026-10-14',
  attendanceCount: 3,
  activeCount: 40,
  expiringCount: 40,
  members: Array.from({ length: 40 }, (_, index) => ({
    id: `height-member-${index}`,
    name: `가상회원 ${String(index).padStart(2, '0')}`,
    endDate: index === 0 ? today : '2026-10-14',
    phoneLast4: '0000',
    registeredDate: '2024-02-29',
    productName: index === 0 ? null : '가상 1개월권',
  })),
}
async function session(page: Page) {
  const current: AdminSession = {
    admin: {
      id: 'height-admin',
      name: '가상관리자',
      email: 'height@example.test',
      role: 'branch_admin',
      version: 1,
    },
    dojos: [{ id: 'rouge-suwon', slug: 'suwon', name: '수원점' }],
    csrfToken: 'synthetic-height-csrf',
    expiresAt: '2099-01-01T00:00:00.000Z',
  }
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
  await page.route('**/api/admin/me', (route) => route.fulfill({ json: current }))
}

for (const viewport of [
  { width: 1920, height: 929 },
  { width: 1280, height: 800 },
]) {
  test(`현황 가용높이·고정 제목·7열·밀도·키보드 마지막행 ${viewport.width}`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize(viewport)
    await session(page)
    await page.route('**/dashboard', (route) => route.fulfill({ json: dashboard }))
    await page.goto('/admin/suwon')
    const panel = page.getByRole('region', { name: '만료 예정 회원', exact: true })
    const list = panel.locator('.dashboard-expiry-scroll')
    await expect(panel.getByRole('columnheader')).toHaveCount(7)
    await expect(panel.getByRole('columnheader', { name: '상태', exact: true })).toHaveCount(0)
    await expect(panel.getByRole('columnheader').last()).toHaveText('회원권 연장')
    await expect(panel.getByRole('columnheader').last().locator('.sr-only')).toBeAttached()
    await expect(panel.getByRole('row').nth(1)).toContainText('0000')
    await expect(panel.getByRole('row').nth(1)).toContainText('—')
    const metrics = await panel.evaluate((element) => {
      const list = element.querySelector('.dashboard-expiry-scroll')!
      const main = element.closest('main')!
      const footer = main.parentElement!.querySelector('footer')!
      const style = getComputedStyle(element)
      const row = element.querySelector('tbody tr')!
      return {
        bottom: element.getBoundingClientRect().bottom,
        footerTop: footer.getBoundingClientRect().top,
        after:
          Number.parseFloat(style.marginBottom) +
          Number.parseFloat(getComputedStyle(main).paddingBottom),
        listHeight: list.clientHeight,
        scrollHeight: list.scrollHeight,
        rowHeight: row.getBoundingClientRect().height,
        fontSize: getComputedStyle(row).fontSize,
      }
    })
    expect(Math.abs(metrics.footerTop - metrics.bottom - metrics.after)).toBeLessThan(2)
    expect(metrics.listHeight).toBeGreaterThanOrEqual(88)
    expect(metrics.scrollHeight).toBeGreaterThan(metrics.listHeight)
    expect(metrics.rowHeight).toBe(44)
    expect(metrics.fontSize).toBe('14px')
    const y = await page.evaluate(() => scrollY)
    const titleTop = await panel
      .getByRole('heading')
      .evaluate((element) => element.getBoundingClientRect().top)
    const last = panel.getByRole('link', { name: '회원권 연장 · 가상회원 39', exact: true })
    await last.focus()
    await expect(last).toBeFocused()
    expect(await list.evaluate((element) => element.scrollTop)).toBeGreaterThan(0)
    expect(await page.evaluate(() => scrollY)).toBe(y)
    expect(
      await panel.getByRole('heading').evaluate((element) => element.getBoundingClientRect().top),
    ).toBe(titleTop)
    await expect(panel.getByRole('link', { name: '회원 목록', exact: true })).toBeInViewport()
    await expect(last).toHaveAttribute('href', '/admin/suwon/members/height-member-39?purchase=1')
    await page.keyboard.press('Shift+Tab')
    await expect(panel.getByRole('link', { name: '가상회원 39', exact: true })).toBeFocused()
    for (const target of [last, panel.getByRole('link', { name: '가상회원 39', exact: true })]) {
      const bounds = await target.boundingBox()
      expect(bounds?.width).toBeGreaterThanOrEqual(44)
      expect(bounds?.height).toBeGreaterThanOrEqual(44)
    }
    await testInfo.attach('layout-metrics.json', {
      body: JSON.stringify(metrics),
      contentType: 'application/json',
    })
    await page.screenshot({ path: testInfo.outputPath('dashboard.png'), fullPage: true })
  })
}

test('현황 짧은/빈/구응답·긴이름·같은뒤4·반응형 경계를 보존한다', async ({ page }, testInfo) => {
  await session(page)
  let response: AdminDashboard = {
    ...dashboard,
    activeCount: 2,
    expiringCount: 2,
    members: [
      {
        id: 'long-name',
        name: '동명회원 길이가 매우 길어도 다른 열과 겹치지 않는 합성 이름',
        endDate: today,
        phoneLast4: '0000',
        registeredDate: '2024-02-29',
        productName: '아주 긴 가상 회원권 이름과 판매 당시 스냅샷',
      },
      { id: 'legacy', name: '동명회원', endDate: today },
    ],
  }
  await page.route('**/dashboard', (route) => route.fulfill({ json: response }))
  await page.goto('/admin/suwon')
  const panel = page.getByRole('region', { name: '만료 예정 회원', exact: true })
  await expect(panel.getByRole('row').last()).toContainText('—')
  for (const viewport of [
    { width: 1280, height: 500 },
    { width: 761, height: 800 },
    { width: 760, height: 800 },
    { width: 390, height: 844 },
    { width: 320, height: 640 },
  ]) {
    await page.setViewportSize(viewport)
    await expect(
      panel.getByRole('link', { name: '회원권 연장 · 동명회원', exact: true }),
    ).toBeVisible()
    await panel.getByRole('link', { name: '회원권 연장 · 동명회원', exact: true }).focus()
    const dimensions = await panel.locator('.dashboard-expiry-scroll').evaluate((element) => ({
      client: element.clientHeight,
      scroll: element.scrollHeight,
      overflow: getComputedStyle(element).overflowY,
      documentWidth: document.documentElement.scrollWidth,
      width: innerWidth,
    }))
    expect(dimensions.documentWidth).toBeLessThanOrEqual(dimensions.width)
    if (viewport.width <= 760) {
      expect(dimensions.overflow).toBe('visible')
      expect(dimensions.scroll).toBe(dimensions.client)
    }
    await page.screenshot({
      path: testInfo.outputPath(`dashboard-${viewport.width}-${viewport.height}.png`),
      fullPage: true,
    })
  }
  response = { ...dashboard, activeCount: 0, expiringCount: 0, members: [] }
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.reload()
  await expect(
    panel.getByRole('heading', { name: '7일 이내 만료 예정 회원이 없습니다' }),
  ).toBeVisible()
  expect(
    await panel
      .locator('.dashboard-expiry-scroll')
      .evaluate((element) => element.scrollHeight === element.clientHeight),
  ).toBe(true)
  for (const height of [500, 450]) {
    await page.setViewportSize({ width: 1280, height })
    const empty = panel.locator('.dashboard-expiry-scroll')
    await expect(empty).toHaveCSS('overflow-y', 'visible')
    expect(await empty.evaluate((element) => element.scrollHeight === element.clientHeight)).toBe(
      true,
    )
    const titleBottom = await panel
      .getByRole('heading', { name: '7일 이내 만료 예정 회원이 없습니다' })
      .evaluate((element) => element.getBoundingClientRect().bottom)
    const footerTop = await page
      .locator('footer')
      .evaluate((element) => element.getBoundingClientRect().top)
    expect(titleBottom).toBeLessThan(footerTop)
  }
})

async function attendance(page: Page) {
  await session(page)
  await page.route('**/api/admin/dojos/rouge-suwon/products', (route) =>
    route.fulfill({ json: { branchId: 'rouge-suwon', products: [] } }),
  )
  const rangeFor = (url: URL) =>
    resolveAttendanceRange(parseAttendanceRangeSearch(url.searchParams, today), today)
  await page.route('**/api/admin/dojos/rouge-suwon/attendances?*', (route) =>
    route.fulfill({
      json: {
        branchId: 'rouge-suwon',
        today,
        ...rangeFor(new URL(route.request().url())),
        entries: [],
      },
    }),
  )
  await page.route('**/api/admin/dojos/rouge-suwon/attendances/members?*', (route) => {
    const url = new URL(route.request().url())
    const rangeUrl = new URL(url)
    for (const key of ['q', 'includeExpired', 'selectedMemberId', 'productIds'])
      rangeUrl.searchParams.delete(key)
    const q = url.searchParams.get('q') ?? ''
    return route.fulfill({
      json: {
        branchId: 'rouge-suwon',
        today,
        ...rangeFor(rangeUrl),
        q,
        includeExpired: url.searchParams.get('includeExpired') !== 'false',
        ...(url.searchParams.has('selectedMemberId') ? { excludedSelectedMemberId: null } : {}),
        members: dashboard.members
          .filter((member) => member.name.includes(q))
          .map((member) => ({
            memberId: member.id,
            name: member.name,
            phoneLast4: '0000',
            count: 0,
            expired: false,
          })),
      },
    })
  })
  await page.route('**/api/admin/dojos/rouge-suwon/members/*/attendances/range?*', (route) => {
    const url = new URL(route.request().url())
    return route.fulfill({
      json: {
        branchId: 'rouge-suwon',
        today,
        ...rangeFor(url),
        memberId: url.pathname.split('/')[6],
        entries: [],
      },
    })
  })
  await page.goto('/admin/suwon/attendance')
  const panel = page.getByRole('region', { name: '기간별 출석 기록', exact: true })
  await expect(panel.getByRole('button', { name: /가상회원.*출석 기록 보기/ })).toHaveCount(40)
  return panel
}

for (const viewport of [
  { width: 1920, height: 929 },
  { width: 1280, height: 800 },
]) {
  test(`출석 가용높이·352하한·44행·빈 결과 ${viewport.width}`, async ({ page }, testInfo) => {
    await page.setViewportSize(viewport)
    const panel = await attendance(page)
    const list = panel.getByRole('group', { name: '회원별 출석 목록', exact: true })
    const budget = await list.evaluate((element) => {
      const panel = element.closest('.panel')!
      const main = panel.closest('main')!
      const footer = main.parentElement!.querySelector('footer')!
      const bounds = element.getBoundingClientRect()
      const after =
        panel.getBoundingClientRect().bottom -
        bounds.bottom +
        Number.parseFloat(getComputedStyle(panel).marginBottom) +
        Number.parseFloat(getComputedStyle(main).paddingBottom)
      return Math.max(
        352,
        innerHeight - (bounds.top + scrollY) - footer.getBoundingClientRect().height - after,
      )
    })
    await expect
      .poll(async () => Math.abs((await list.evaluate((element) => element.clientHeight)) - budget))
      .toBeLessThanOrEqual(1)
    expect(await list.evaluate((element) => element.clientHeight)).toBeGreaterThanOrEqual(352)
    if (viewport.height === 929) expect(budget).toBeGreaterThan(352)
    const before = await list.evaluate((element) => ({
      y: scrollY,
      top: element.scrollTop,
      height: element.clientHeight,
    }))
    expect(
      await panel
        .getByRole('button', { name: '가상회원 00 출석 기록 보기', exact: true })
        .evaluate((element) => element.getBoundingClientRect().height),
    ).toBe(44)
    await list.hover({ position: { x: 20, y: 20 } })
    const wheelStart = await list.evaluate((element) => ({ y: scrollY, top: element.scrollTop }))
    await page.mouse.wheel(0, 600)
    await expect
      .poll(() => list.evaluate((element) => element.scrollTop))
      .toBeGreaterThan(wheelStart.top)
    expect(await page.evaluate(() => scrollY)).toBe(wheelStart.y)
    const last = panel.getByRole('button', { name: '가상회원 39 출석 기록 보기', exact: true })
    await last.focus()
    await page.keyboard.press('Enter')
    await expect(last).toHaveAttribute('aria-pressed', 'true')
    const detail = panel.getByRole('region', { name: '선택 회원 출석 기록', exact: true })
    await expect(detail).toContainText('기간 전체 총 0회')
    await page.keyboard.press('Tab')
    await expect(detail.getByRole('link', { name: '가상회원 39', exact: true })).toBeFocused()
    await page.keyboard.press('Shift+Tab')
    await expect(last).toBeFocused()
    await testInfo.attach('attendance-initial.json', {
      body: JSON.stringify(before),
      contentType: 'application/json',
    })
    await page.screenshot({ path: testInfo.outputPath('attendance.png'), fullPage: true })
    await page.setViewportSize({ width: 1280, height: 450 })
    await expect
      .poll(() => list.evaluate((element) => element.clientHeight))
      .toBeGreaterThanOrEqual(352)
    expect(await page.evaluate(() => document.documentElement.scrollHeight > innerHeight)).toBe(
      true,
    )
    await panel.getByLabel('이름', { exact: true }).fill('없는회원')
    await panel.getByRole('button', { name: '조회', exact: true }).click()
    await expect(panel.getByText('검색 결과가 없습니다.', { exact: true })).toBeVisible()
    expect(
      await panel
        .locator('.attendance-calendar-space')
        .evaluate((element) => element.getBoundingClientRect().height),
    ).toBeGreaterThanOrEqual(352)
  })
}

test('출석 760↔761·320/390·긴달력·문서 흐름과 선택/초점', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  const panel = await attendance(page)
  await panel.getByLabel('시작일', { exact: true }).fill('2025-10-08')
  await panel.getByLabel('종료일', { exact: true }).fill(today)
  await panel.getByRole('button', { name: '조회', exact: true }).click()
  const selected = panel.getByRole('button', { name: '가상회원 20 출석 기록 보기', exact: true })
  await selected.click()
  const detail = panel.getByRole('region', { name: '선택 회원 출석 기록', exact: true })
  await expect(detail).toContainText('기간 전체 총 0회')
  await detail.locator('summary').click()
  const link = detail.getByRole('link', { name: '가상회원 20', exact: true })
  await link.focus()
  for (const width of [761, 760, 390, 320, 761]) {
    await page.setViewportSize({ width, height: 800 })
    await expect(link).toBeFocused()
    await expect(selected).toHaveAttribute('aria-pressed', 'true')
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    const flow = await detail.evaluate((element) => ({
      overflow: getComputedStyle(element).overflowY,
      inline: Boolean(element.closest('.attendance-calendar-member')),
      height: element.getBoundingClientRect().height,
    }))
    expect(flow.overflow).toBe('visible')
    expect(flow.inline).toBe(width <= 760)
    await testInfo.attach(`flow-${width}.json`, {
      body: JSON.stringify(flow),
      contentType: 'application/json',
    })
    await page.screenshot({ path: testInfo.outputPath(`attendance-${width}.png`), fullPage: true })
  }
})
