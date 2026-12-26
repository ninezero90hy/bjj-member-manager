import { verifyAdminListScroll } from './admin-list-scroll.ts'
import {
  resolveAttendanceRange,
  parseAttendanceRangeSearch,
} from '../../src/domain/adminAttendance.ts'
import { expect, test, type Locator, type Page } from '@playwright/test'
import type { AdminSession } from '../../src/domain/admin.ts'
import type { AdminDashboard } from '../../src/domain/adminDashboard.ts'
import type { ManagedMember, MemberList } from '../../src/domain/memberManagement.ts'
import type { ManagedProduct } from '../../src/domain/productManagement.ts'

const today = '2026-10-07'
const directoryProductId = 'height-product'
const directoryMembers: ManagedMember[] = Array.from({ length: 25 }, (_, index) => ({
  id: `directory-height-${index}`,
  branchId: 'rouge-suwon',
  name: `높이회원 ${String(index).padStart(2, '0')}`,
  phone: `010000000${String(index).padStart(2, '0')}`,
  registeredDate: today,
  note: '',
  belt: 'white',
  stripes: 0,
  version: 1,
  withdrawnAt: null,
  status: 'active',
  currentPeriodVersion: 1,
  membership: {
    id: `directory-height-period-${index}`,
    productName: '높이 검증 상품',
    startDate: today,
    endDate: '2026-11-06',
    status: 'active',
    pauses: [],
  },
}))

const heightProduct: ManagedProduct = {
  id: directoryProductId,
  branchId: 'rouge-suwon',
  name: '높이 검증 상품',
  type: 'months',
  durationMonths: 1,
  weeklyAttendanceDays: 7,
  isActive: true,
  version: 1,
  salesTerms: '',
}

async function memberDirectory(page: Page, includeFilterDecoys = false) {
  await session(page)
  const otherProduct = { ...heightProduct, id: 'other-height-product', name: '다른 검증 상품' }
  const entries = directoryMembers.map((member) => ({ member, productId: heightProduct.id }))
  if (includeFilterDecoys) {
    const decoy = directoryMembers[0]
    entries.unshift(
      { member: { ...decoy, id: 'filter-name', name: '다른이름' }, productId: heightProduct.id },
      {
        member: {
          ...decoy,
          id: 'filter-status',
          name: '높이회원 만료',
          status: 'expired',
          membership: {
            id: 'filter-expired-period',
            productName: heightProduct.name,
            startDate: '2026-09-01',
            endDate: '2026-09-30',
            status: 'active',
            pauses: [],
          },
        },
        productId: heightProduct.id,
      },
      {
        member: {
          ...decoy,
          id: 'filter-product',
          name: '높이회원 다른상품',
          membership: {
            id: 'filter-other-period',
            productName: otherProduct.name,
            startDate: today,
            endDate: '2026-11-06',
            status: 'active',
            pauses: [],
          },
        },
        productId: otherProduct.id,
      },
    )
  }
  await page.route('**/api/admin/dojos/rouge-suwon/products', (route) =>
    route.fulfill({ json: { branchId: 'rouge-suwon', products: [heightProduct, otherProduct] } }),
  )
  await page.route('**/api/admin/dojos/rouge-suwon/members?*', (route) => {
    const parameters = new URL(route.request().url()).searchParams
    const q = parameters.get('q') ?? ''
    const status = parameters.get('status') ?? 'all'
    const productIds = parameters.get('productIds')?.split(',')
    const result: MemberList = {
      branchId: 'rouge-suwon',
      today,
      members: entries
        .filter(
          ({ member, productId }) =>
            (member.name.includes(q) || member.phone.includes(q)) &&
            (status === 'all' || member.status === status) &&
            (!productIds || productIds.includes(productId)),
        )
        .map(({ member }) => member),
      productIds,
    }
    return route.fulfill({ json: { ...result, environment: 'test' } })
  })
  const member = directoryMembers.at(-1)!
  await page.route(`**/api/admin/dojos/rouge-suwon/members/${member.id}`, (route) =>
    route.fulfill({ json: { branchId: member.branchId, member, today, environment: 'test' } }),
  )
  await page.route(`**/members/${member.id}/history`, (route) =>
    route.fulfill({
      json: {
        branchId: member.branchId,
        memberId: member.id,
        periods: [],
        purchases: [],
        payments: [],
        refunds: [],
        pauses: [],
        changes: [],
      },
    }),
  )
  await page.route(`**/members/${member.id}/changes`, (route) =>
    route.fulfill({ json: { branchId: member.branchId, memberId: member.id, entries: [] } }),
  )
  await page.goto('/admin/suwon/members')
  const compact = (page.viewportSize()?.width ?? 0) <= 760
  await expect(page.getByRole(compact ? 'article' : 'row')).toHaveCount(
    entries.length + Number(!compact),
  )
  return page.getByRole('region', { name: '회원 목록 표', exact: true })
}

for (const viewport of [
  { width: 1920, height: 929 },
  { width: 1280, height: 800 },
]) {
  test(`회원 표 가용높이·고정헤더·25행·키보드 ${viewport.width}`, async ({ page }, testInfo) => {
    await page.setViewportSize(viewport)
    const list = await memberDirectory(page)
    const metrics = await list.evaluate((element) => {
      const panel = element.closest('.panel')!
      const main = element.closest('main')!
      const footer = main.parentElement!.querySelector('footer')!
      const style = getComputedStyle(panel)
      const after =
        Number.parseFloat(style.paddingBottom) +
        Number.parseFloat(style.borderBottomWidth) +
        Number.parseFloat(style.marginBottom) +
        Number.parseFloat(getComputedStyle(main).paddingBottom)
      return {
        available:
          innerHeight -
          (element.getBoundingClientRect().top + scrollY) -
          after -
          footer.getBoundingClientRect().height,
        height: element.getBoundingClientRect().height,
        scrollHeight: element.scrollHeight,
        clientHeight: element.clientHeight,
        footerTop: footer.getBoundingClientRect().top,
        panelBottom: panel.getBoundingClientRect().bottom,
        gap:
          Number.parseFloat(style.marginBottom) +
          Number.parseFloat(getComputedStyle(main).paddingBottom),
      }
    })
    expect(Math.abs(metrics.height - Math.max(88, metrics.available))).toBeLessThan(2)
    expect(Math.abs(metrics.footerTop - metrics.panelBottom - metrics.gap)).toBeLessThan(2)
    expect(metrics.scrollHeight).toBeGreaterThan(metrics.clientHeight)
    if (viewport.height === 929) expect(metrics.clientHeight).toBeGreaterThan(44 * 8)
    const header = list.getByRole('columnheader').first()
    const top = await header.evaluate((element) => element.getBoundingClientRect().top)
    const windowY = await page.evaluate(() => scrollY)
    await list.focus()
    await list.press('End')
    const last = list.getByRole('link', { name: '높이회원 24', exact: true })
    await expect(last).toBeInViewport()
    await last.focus()
    await verifyAdminListScroll(page, 'member-directory', last, 'list')
    expect(await list.evaluate((element) => element.scrollTop)).toBeGreaterThan(0)
    expect(await page.evaluate(() => scrollY)).toBe(windowY)
    expect(
      Math.abs((await header.evaluate((element) => element.getBoundingClientRect().top)) - top),
    ).toBeLessThan(2)
    await page.keyboard.press('Shift+Tab')
    await expect(list.getByRole('link', { name: '높이회원 23', exact: true })).toBeFocused()
    await expect(
      page.getByRole('textbox', { name: '회원 이름 또는 전화번호 검색' }),
    ).toBeInViewport()
    await testInfo.attach('member-height-metrics.json', {
      body: JSON.stringify(metrics),
      contentType: 'application/json',
    })
    await page.screenshot({ path: testInfo.outputPath('members.png'), fullPage: true })
  })
}

for (const width of [1280, 820]) {
  test(`회원 상품·상태·검색 조합 상세→Back 표 위치와 초점 ${width}`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 900 })
    const list = await memberDirectory(page, true)
    await page.getByRole('textbox', { name: '회원 이름 또는 전화번호 검색' }).fill('높이회원')
    await page.getByRole('combobox', { name: '회원권 상태' }).selectOption('active')
    const filters = new URLSearchParams({ q: '높이회원', status: 'active' })
    const matchesFilters = ({ searchParams }: URL) =>
      searchParams.size === filters.size &&
      [...filters].every(([key, value]) => searchParams.get(key) === value)
    await expect(page).toHaveURL(matchesFilters)
    await page.getByRole('button', { name: /회원권 상품/ }).click()
    filters.set('productIds', directoryProductId)
    await Promise.all([
      page.waitForResponse((response) => {
        const url = new URL(response.url())
        return (
          url.pathname === '/api/admin/dojos/rouge-suwon/members' &&
          response.ok() &&
          matchesFilters(url)
        )
      }),
      page.getByRole('option', { name: '높이 검증 상품', exact: true }).click(),
    ])
    await page.getByRole('searchbox', { name: '상품명 검색' }).press('Escape')
    await expect(page).toHaveURL(matchesFilters)
    await expect(page.getByRole('row')).toHaveCount(26)
    await expect(
      page.getByRole('row', { name: /다른이름|높이회원 만료|높이회원 다른상품/ }),
    ).toHaveCount(0)
    const last = list.getByRole('link', { name: '높이회원 24', exact: true })
    await last.focus()
    await list.evaluate((element) => {
      element.scrollLeft = element.scrollWidth
    })
    const before = await list.evaluate((element) => ({
      top: element.scrollTop,
      left: element.scrollLeft,
    }))
    await last.press('Enter')
    await expect(page.getByRole('heading', { name: '높이회원 24', exact: true })).toBeVisible()
    await page.goBack()
    await expect(page).toHaveURL(matchesFilters)
    await expect(page.getByRole('row')).toHaveCount(26)
    await expect(last).toBeFocused()
    await expect
      .poll(() =>
        list.evaluate((element) => ({ top: element.scrollTop, left: element.scrollLeft })),
      )
      .toEqual(before)
    await expect(page.getByRole('textbox', { name: '회원 이름 또는 전화번호 검색' })).toHaveValue(
      '높이회원',
    )
    await expect(page.getByRole('combobox', { name: '회원권 상태' })).toHaveValue('active')
    await testInfo.attach('member-back-scroll.json', {
      body: JSON.stringify(before),
      contentType: 'application/json',
    })
  })
}

test('회원 짧음·빈결과·760↔761·320/390·낮은창·확대 흐름', async ({ page }, testInfo) => {
  const pageErrors: string[] = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  await page.addInitScript(() => {
    const messages: string[] = []
    window.addEventListener('error', (event) => messages.push(event.message))
    Object.defineProperty(window, '__memberHeightWindowErrors', { value: messages })
  })
  const list = await memberDirectory(page)
  const input = page.getByRole('textbox', { name: '회원 이름 또는 전화번호 검색' })
  for (const viewport of [
    { width: 761, height: 800 },
    { width: 760, height: 800 },
    { width: 320, height: 640 },
    { width: 390, height: 844 },
    { width: 1280, height: 450 },
  ]) {
    await page.setViewportSize(viewport)
    const last = list.getByRole('link', { name: '높이회원 24', exact: true })
    const previous = list.getByRole('link', { name: '높이회원 23', exact: true })
    await previous.focus()
    await previous.press('Tab')
    await expect(last).toBeFocused()
    await expect(last).toBeInViewport()
    await expectNoDocumentHorizontalOverflow(page)
    const flow = await list.evaluate((element) => ({
      height: element.clientHeight,
      scroll: element.scrollHeight,
      horizontal: element.scrollWidth > element.clientWidth,
      lastPosition: getComputedStyle(element.querySelector('td:last-child') ?? element).position,
      firstPosition: getComputedStyle(element.querySelector('td:first-child') ?? element).position,
    }))
    if (viewport.width <= 760) {
      expect(flow.height).toBe(flow.scroll)
      expect(flow.horizontal).toBe(false)
      await expect(list.getByRole('article')).toHaveCount(25)
    }
    if (viewport.width > 760 && viewport.width <= 1024) expect(flow.lastPosition).toBe('sticky')
    if (viewport.width === 761) expect(flow.firstPosition).toBe('sticky')
    if (viewport.height === 450)
      await verifyAdminListScroll(page, 'member-directory', last, 'page-and-list')
    if (viewport.width <= 760) await verifyAdminListScroll(page, 'member-directory', last, 'page')
    await testInfo.attach(`member-flow-${viewport.width}.json`, {
      body: JSON.stringify(flow),
      contentType: 'application/json',
    })
  }
  await page.setViewportSize({ width: 1280, height: 800 })
  await input.fill('높이회원 00')
  await expect(page.getByRole('row')).toHaveCount(2)
  const shortHeight = await page
    .locator('.member-results')
    .evaluate((element) => element.getBoundingClientRect().height)
  await input.fill('없는회원')
  await expect(
    page.getByRole('heading', { name: '검색 결과가 없습니다', exact: true }),
  ).toBeVisible()
  await expect
    .poll(() =>
      page.locator('.member-results').evaluate((element) => element.getBoundingClientRect().height),
    )
    .toBe(shortHeight)
  for (const height of [800, 450]) {
    await page.setViewportSize({ width: 1280, height })
    await page.locator('.member-directory').evaluate((element) => {
      element.style.zoom = '2'
    })
    await input.focus()
    await expect(input).toBeInViewport()
    await page.locator('footer').scrollIntoViewIfNeeded()
    await expect(page.locator('footer')).toBeInViewport()
    await input.fill('높이회원')
    await expect(page.getByRole('row')).toHaveCount(26)
    const last = list.getByRole('link', { name: '높이회원 24', exact: true })
    await list.getByRole('link', { name: '높이회원 23', exact: true }).focus()
    await page.keyboard.press('Tab')
    await expect(last).toBeFocused()
    await expect(last).toBeInViewport()
    await page.screenshot({
      path: testInfo.outputPath(`members-css-zoom-${height}.png`),
      fullPage: true,
    })
  }
  await testInfo.attach('member-resize-page-errors.json', {
    body: JSON.stringify(pageErrors),
    contentType: 'application/json',
  })
  const windowErrors = await page.evaluate(() => {
    const messages: unknown = Reflect.get(window, '__memberHeightWindowErrors')
    if (!Array.isArray(messages)) throw new Error('브라우저 오류 수집을 확인할 수 없습니다.')
    return messages.map((message: unknown) => {
      if (typeof message !== 'string') throw new Error('브라우저 오류 형식을 확인해주세요.')
      return message
    })
  })
  await testInfo.attach('member-resize-window-errors.json', {
    body: JSON.stringify(windowErrors),
    contentType: 'application/json',
  })
  expect(pageErrors).toEqual([])
  expect(windowErrors).toEqual([])
})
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
async function session(page: Page, twoBranches = false) {
  const current: AdminSession = {
    admin: {
      id: 'height-admin',
      name: '가상관리자',
      email: 'height@example.test',
      role: 'branch_admin',
      version: 1,
    },
    dojos: [
      { id: 'rouge-suwon', slug: 'suwon', name: '수원점' },
      ...(twoBranches ? [{ id: 'rouge-gwangju', slug: 'gwangju', name: '광주점' }] : []),
    ],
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
  test(`현황 가용높이·고정 제목·6열·밀도·키보드 마지막행 ${viewport.width}`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize(viewport)
    await session(page)
    await page.route('**/dashboard', (route) => route.fulfill({ json: dashboard }))
    await page.goto('/admin/suwon')
    const panel = page.getByRole('region', { name: '만료 예정 회원', exact: true })
    const list = panel.locator('.dashboard-expiry-scroll')
    await expect(panel.getByRole('columnheader')).toHaveCount(6)
    await expect(panel.getByRole('columnheader', { name: '상태', exact: true })).toHaveCount(0)
    await expect(panel.getByRole('columnheader')).toHaveText([
      '회원',
      '남은 기간',
      '회원권',
      '종료일',
      '전화번호',
      '등록일',
    ])
    await expect(panel.getByRole('columnheader', { name: '남은 기간' })).toBeVisible()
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
    const last = panel.getByRole('link', { name: '가상회원 39', exact: true })
    await last.focus()
    await expect(last).toBeFocused()
    expect(await list.evaluate((element) => element.scrollTop)).toBeGreaterThan(0)
    expect(await page.evaluate(() => scrollY)).toBe(y)
    expect(
      await panel.getByRole('heading').evaluate((element) => element.getBoundingClientRect().top),
    ).toBe(titleTop)
    await expect(
      panel.getByRole('link', { name: '회원 목록으로 이동', exact: true }),
    ).toBeInViewport()
    await expect(last).toHaveAttribute('href', '/admin/suwon/members/height-member-39')
    await page.keyboard.press('Shift+Tab')
    await expect(panel.getByRole('link', { name: '가상회원 38', exact: true })).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(last).toBeFocused()
    const bounds = await last.boundingBox()
    expect(bounds?.width).toBeGreaterThanOrEqual(44)
    expect(bounds?.height).toBeGreaterThanOrEqual(44)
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
    await expect(panel.getByRole('link', { name: '동명회원', exact: true }).first()).toBeVisible()
    await panel.getByRole('link', { name: '동명회원', exact: true }).first().focus()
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

async function attendance(page: Page, products: ManagedProduct[] = []) {
  await session(page)
  await page.route('**/api/admin/dojos/rouge-suwon/products', (route) =>
    route.fulfill({ json: { branchId: 'rouge-suwon', products } }),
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
            count: 1,
            expired: false,
          })),
      },
    })
  })
  await page.route('**/api/admin/dojos/rouge-suwon/members/*/attendances/range?*', (route) => {
    const url = new URL(route.request().url())
    const memberId = url.pathname.split('/')[6]
    const range = rangeFor(url)
    return route.fulfill({
      json: {
        branchId: 'rouge-suwon',
        today,
        ...range,
        memberId,
        entries: [
          {
            id: memberId + '-entry',
            memberId,
            name: dashboard.members.find((member) => member.id === memberId)?.name ?? '가상회원',
            attendanceDate: range.endDate,
            checkedInAt: range.endDate + 'T03:00:00.000Z',
            source: 'kiosk',
            reason: '',
            version: 1,
          },
        ],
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
  test(`출석 가용높이·44px 행·빈 결과 ${viewport.width}`, async ({ page }, testInfo) => {
    await page.setViewportSize(viewport)
    const panel = await attendance(page)
    const list = panel.getByRole('group', { name: '회원별 출석 목록', exact: true })
    const minimumListHeight = 88
    const budget = await list.evaluate((element, minimumHeight) => {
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
        minimumHeight,
        innerHeight - (bounds.top + scrollY) - footer.getBoundingClientRect().height - after,
      )
    }, minimumListHeight)
    await expect
      .poll(async () => Math.abs((await list.evaluate((element) => element.clientHeight)) - budget))
      .toBeLessThanOrEqual(1)
    expect(await list.evaluate((element) => element.clientHeight)).toBeGreaterThanOrEqual(
      minimumListHeight,
    )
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
    await verifyAdminListScroll(page, 'attendance-members', last, 'list')
    await last.focus()
    await page.keyboard.press('Enter')
    await expect(last).toHaveAttribute('aria-pressed', 'true')
    const detail = panel.getByRole('region', { name: '선택 회원 출석 기록', exact: true })
    await expect(detail).toContainText('기간 전체 총 1회')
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
      .toBeGreaterThanOrEqual(minimumListHeight)
    expect(await page.evaluate(() => document.documentElement.scrollHeight > innerHeight)).toBe(
      true,
    )
    await panel.getByLabel('이름', { exact: true }).fill('없는회원')
    await expect(panel.getByText('검색 결과가 없습니다.', { exact: true })).toBeVisible()
    const emptyResult = panel.getByText('검색 결과가 없습니다.', { exact: true })
    await emptyResult.scrollIntoViewIfNeeded()
    await expect(emptyResult).toBeInViewport()
  })
}

test('출석 760↔761·320/390·긴달력·문서 흐름과 선택/초점', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  const panel = await attendance(page)
  await panel.getByLabel('시작일', { exact: true }).fill('2025-10-08')
  await panel.getByLabel('종료일', { exact: true }).fill(today)
  const selected = panel.getByRole('button', { name: '가상회원 20 출석 기록 보기', exact: true })
  await selected.click()
  const detail = panel.getByRole('region', { name: '선택 회원 출석 기록', exact: true })
  await expect(detail).toContainText('기간 전체 총 1회')
  const records = detail.getByRole('button', { name: '상세 기록 보기', exact: true })
  await records.click()
  const dialog = page.getByRole('dialog', { name: '상세 출석 기록' })
  await expect(dialog.getByText('전체 1건')).toBeVisible()
  await dialog.getByRole('button', { name: '닫기', exact: true }).click()
  await expect(records).toBeFocused()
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

function searchResponseGate() {
  let resolve: (() => void) | undefined
  const promise = new Promise<void>((release) => {
    resolve = release
  })
  return { promise, release: () => resolve?.() }
}

async function searchBoundaries(page: Page, card: Locator, filters: Locator) {
  await page.evaluate(async () => {
    await document.fonts.ready
  })
  const heading = page.locator('main').getByRole('heading', { level: 1 })
  return Promise.all(
    [heading, filters, card].map((element) =>
      element.evaluate((node) => {
        const { x, width } = node.getBoundingClientRect()
        return { x, width }
      }),
    ),
  )
}

async function expectNoDocumentHorizontalOverflow(page: Page) {
  const width = await page.evaluate(() => {
    const root = document.documentElement
    return { content: root.scrollWidth, visible: root.clientWidth }
  })
  expect(width.content).toBeLessThanOrEqual(width.visible)
}

const visibleScrollbarTest = test.extend({
  context: async ({ playwright, baseURL, isMobile, hasTouch }, runTest) => {
    const browser = await playwright.chromium.launch({
      executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined,
      ignoreDefaultArgs: ['--hide-scrollbars'],
    })
    try {
      const context = await browser.newContext({ baseURL, isMobile, hasTouch })
      await runTest(context)
    } finally {
      await browser.close()
    }
  },
})

visibleScrollbarTest.describe('검색 레이아웃 #216 · 폭을 차지하는 스크롤바', () => {
  visibleScrollbarTest.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      document.addEventListener('DOMContentLoaded', () => {
        const style = document.createElement('style')
        style.textContent = 'html::-webkit-scrollbar { width: 15px; height: 15px; }'
        document.head.append(style)
      })
    })
  })

  for (const viewport of [
    { width: 1916, height: 929 },
    { width: 1280, height: 800 },
    { width: 390, height: 844 },
    { width: 320, height: 844 },
  ]) {
    visibleScrollbarTest(
      `회원 관리 이름·전화번호·상품·상태·오류 조회에서 너비 유지 ${viewport.width}`,
      async ({ page }) => {
        await page.setViewportSize(viewport)
        await memberDirectory(page)
        const directory = page.locator('.member-directory')
        const card = directory.locator('.panel')
        const memberRows =
          viewport.width <= 760 ? card.getByRole('article') : card.locator('tbody tr')
        const filters = card.locator('.member-filters')
        const results = card.locator('.member-results')
        const input = filters.getByRole('textbox', { name: '회원 이름 또는 전화번호 검색' })
        const status = filters.getByRole('combobox', { name: '회원권 상태' })
        const product = filters.getByRole('button', { name: /회원권 상품/ })
        let response: Promise<void> | undefined
        await page.route('**/api/admin/dojos/rouge-suwon/members?*', async (route) => {
          const q = new URL(route.request().url()).searchParams.get('q')
          if (response) await response
          if (q === '가상오류') {
            await route.fulfill({ status: 503, json: { code: 'DATABASE_UNAVAILABLE' } })
            return
          }
          await route.fallback()
        })

        const initial = await searchBoundaries(page, card, filters)
        async function expectAligned() {
          expect(await searchBoundaries(page, card, filters)).toEqual(initial)
          await expectNoDocumentHorizontalOverflow(page)
        }
        async function search(
          changeQuery: () => Promise<unknown>,
          expectResult: () => Promise<void>,
        ) {
          const gate = searchResponseGate()
          response = gate.promise
          try {
            await changeQuery()
            await expect(results).toHaveAttribute('aria-busy', 'true')
            await expectAligned()
            if (viewport.width >= 1280) {
              const overflow = await page.evaluate(
                () => document.documentElement.scrollHeight - innerHeight,
              )
              expect(overflow).toBe(0)
            }
          } finally {
            gate.release()
            response = undefined
          }
          await expect(results).toHaveAttribute('aria-busy', 'false')
          await expectResult()
          await expectAligned()
        }

        await search(
          () => input.fill('높이회원 00'),
          () => expect(memberRows).toHaveCount(1),
        )
        await search(
          () => input.fill('01000000024'),
          () => expect(page.getByRole('link', { name: '높이회원 24' })).toBeVisible(),
        )
        await search(
          () => status.selectOption('active'),
          async () => {
            await expect(page).toHaveURL(/[?&]status=active(?:&|$)/)
            await expect(memberRows).toHaveCount(1)
          },
        )
        await product.click()
        const productSearch = filters.getByRole('searchbox', { name: '상품명 검색' })
        await productSearch.fill('존재하지 않는 상품')
        await expect(filters.getByText('일치하는 상품이 없습니다.')).toBeVisible()
        await expectAligned()
        await productSearch.fill('')
        await search(
          () => filters.getByRole('option', { name: '높이 검증 상품', exact: true }).click(),
          () => expect(page).toHaveURL(/productIds=height-product/),
        )
        await search(
          () => filters.getByRole('button', { name: '전체 해제', exact: true }).click(),
          () => expect(page).not.toHaveURL(/productIds=/),
        )
        await productSearch.press('Escape')
        await expect(product).toBeFocused()
        await search(
          () => input.fill('없는 회원'),
          () => expect(card.getByRole('heading', { name: '검색 결과가 없습니다' })).toBeVisible(),
        )
        await search(
          () => input.fill('가상오류'),
          () => expect(card.getByRole('alert')).toContainText('회원 목록을 불러오지 못했습니다'),
        )
        await search(
          () => input.fill(''),
          () => expect(memberRows).toHaveCount(25),
        )
      },
    )
  }

  for (const width of [390, 1280]) {
    visibleScrollbarTest(
      `회원 목록 재조회는 최신 실패 조건을 유지한다 ${width}px`,
      async ({ page }) => {
        await page.setViewportSize({ width, height: 844 })
        await memberDirectory(page)
        const input = page.getByRole('textbox', { name: '회원 이름 또는 전화번호 검색' })
        const alert = page
          .getByRole('alert')
          .filter({ hasText: '회원 목록을 불러오지 못했습니다.' })
        const requests: string[] = []
        const retryGate = searchResponseGate()
        let retryRequested = false
        await page.route('**/api/admin/dojos/rouge-suwon/members?*', async (route) => {
          const url = new URL(route.request().url())
          const name = url.searchParams.get('q')
          if (!name) return route.fallback()
          requests.push(url.search)
          if (name === '높이회원 24' && retryRequested) {
            await retryGate.promise
            return route.fallback()
          }
          return route.fulfill({ status: 503, json: { code: 'DATABASE_UNAVAILABLE' } })
        })
        await input.fill('높이회원 00')
        await expect(alert).toBeVisible()
        const button = alert.getByRole('button', { name: '다시 조회', exact: true })
        const messageBox = await alert.getByText('회원 목록을 불러오지 못했습니다.').boundingBox()
        const buttonBox = await button.boundingBox()
        if (!messageBox || !buttonBox) throw new Error('오류 안내 배치를 확인할 수 없습니다.')
        if (width <= 560) expect(buttonBox.y).toBeGreaterThan(messageBox.y + messageBox.height)
        if (width > 560) expect(buttonBox.x).toBeGreaterThan(messageBox.x + messageBox.width)
        await expect(page.getByRole('link', { name: '높이회원 00' })).toHaveCount(0)
        await input.fill('높이회원 24')
        await expect.poll(() => new URLSearchParams(requests.at(-1)).get('q')).toBe('높이회원 24')
        await expect(alert).toBeVisible()
        await expect(input).toHaveValue('높이회원 24')
        const failedQuery = requests.at(-1)
        const previousRequests = requests.length
        retryRequested = true
        await alert.getByRole('button', { name: '다시 조회', exact: true }).click()
        try {
          await expect(alert.getByRole('button', { name: '조회 중…', exact: true })).toBeDisabled()
          await expect.poll(() => requests.length).toBe(previousRequests + 1)
          expect(requests.at(-1)).toBe(failedQuery)
        } finally {
          retryGate.release()
        }
        await expect(page.getByRole('link', { name: '높이회원 24' })).toBeVisible()
        await expect(alert).toHaveCount(0)
      },
    )
  }

  visibleScrollbarTest(
    '최초 회원 조회 실패 뒤 재실패와 새 필터 경합을 분리한다',
    async ({ page }) => {
      await session(page)
      const held = searchResponseGate()
      const started = searchResponseGate()
      const finished = searchResponseGate()
      const requests: string[] = []
      let delayRetry = false
      await page.route('**/api/admin/dojos/rouge-suwon/members?*', async (route) => {
        const url = new URL(route.request().url())
        requests.push(url.search)
        if (url.searchParams.get('status') === 'active')
          return route.fulfill({
            json: { branchId: 'rouge-suwon', today, members: [], environment: 'test' },
          })
        if (!delayRetry)
          return route.fulfill({ status: 503, json: { code: 'DATABASE_UNAVAILABLE' } })
        started.release()
        await held.promise
        try {
          await route.fulfill({ status: 503, json: { code: 'DATABASE_UNAVAILABLE' } })
        } finally {
          finished.release()
        }
      })
      await page.goto('/admin/suwon/members?q=가상&sort=name')
      const error = page.getByRole('alert').filter({ hasText: '회원 목록을 불러오지 못했습니다.' })
      const retry = error.getByRole('button', { name: '다시 조회', exact: true })
      const name = page.getByRole('textbox', { name: '회원 이름 또는 전화번호 검색' })
      await expect(error).toBeVisible()
      await expect(name).toHaveValue('가상')
      await expect(page).toHaveURL(/sort=name/)
      const initialQuery = requests.at(-1)
      const initialRequests = requests.length
      await retry.focus()
      await retry.press('Enter')
      await expect.poll(() => requests.length).toBe(initialRequests + 1)
      await expect(retry).toBeEnabled()
      expect(requests.at(-1)).toBe(initialQuery)
      delayRetry = true
      try {
        await retry.click()
        await expect(error.getByRole('button', { name: '조회 중…', exact: true })).toBeDisabled()
        await started.promise
        await page.getByRole('combobox', { name: '회원권 상태' }).selectOption('active')
        await expect(page.getByRole('heading', { name: '검색 결과가 없습니다' })).toBeVisible()
      } finally {
        held.release()
      }
      await finished.promise
      await expect(error).toHaveCount(0)
      await expect(name).toHaveValue('가상')
      await expect(page).toHaveURL(/sort=name/)
      expect(new URLSearchParams(requests.at(-1)).get('status')).toBe('active')
    },
  )

  visibleScrollbarTest(
    '잘못된 상품은 입력 오류로 안내하고 제거하면 목록을 다시 조회한다',
    async ({ page }) => {
      await session(page)
      await page.route('**/api/admin/dojos/rouge-suwon/products', (route) =>
        route.fulfill({ json: { branchId: 'rouge-suwon', products: [heightProduct] } }),
      )
      await page.route('**/api/admin/dojos/rouge-suwon/members?*', (route) => {
        const url = new URL(route.request().url())
        if (url.searchParams.has('productIds'))
          return route.fulfill({ status: 400, json: { code: 'INVALID_INPUT' } })
        return route.fulfill({
          json: { branchId: 'rouge-suwon', today, members: [], environment: 'test' },
        })
      })
      await page.goto('/admin/suwon/members?productIds=unknown-product')
      await expect(page.getByRole('alert')).toHaveText('회원 검색 조건을 확인해주세요.')
      await expect(page.getByRole('button', { name: '다시 조회', exact: true })).toHaveCount(0)
      await page.getByRole('button', { name: /회원권 상품/ }).click()
      await page.getByRole('button', { name: '전체 해제', exact: true }).click()
      await expect(page.getByRole('heading', { name: '검색 결과가 없습니다' })).toBeVisible()
    },
  )

  visibleScrollbarTest(
    '회원 재조회 중 지점을 바꿔도 이전 오류가 새 지점에 나타나지 않는다',
    async ({ page }) => {
      await session(page, true)
      const held = searchResponseGate()
      const started = searchResponseGate()
      const finished = searchResponseGate()
      let delayRetry = false
      await page.route('**/api/admin/dojos/rouge-suwon/members?*', async (route) => {
        if (!delayRetry)
          return route.fulfill({ status: 503, json: { code: 'DATABASE_UNAVAILABLE' } })
        started.release()
        await held.promise
        try {
          await route.fulfill({ status: 503, json: { code: 'DATABASE_UNAVAILABLE' } })
        } finally {
          finished.release()
        }
      })
      await page.route('**/api/admin/dojos/rouge-gwangju/dashboard', (route) =>
        route.fulfill({ json: { ...dashboard, branchId: 'rouge-gwangju' } }),
      )
      await page.route('**/api/admin/dojos/rouge-gwangju/members?*', (route) =>
        route.fulfill({
          json: { branchId: 'rouge-gwangju', today, members: [], environment: 'test' },
        }),
      )
      await page.goto('/admin/suwon/members')
      const error = page.getByRole('alert').filter({ hasText: '회원 목록을 불러오지 못했습니다.' })
      await expect(error).toBeVisible()
      delayRetry = true
      await error.getByRole('button', { name: '다시 조회', exact: true }).click()
      await started.promise
      try {
        await page.getByLabel('관리 지점').selectOption('gwangju')
        await expect(page).toHaveURL(/\/admin\/gwangju/)
        await page.getByRole('link', { name: '회원 관리', exact: true }).click()
        await expect(page.getByRole('heading', { name: '검색 결과가 없습니다' })).toBeVisible()
      } finally {
        held.release()
      }
      await finished.promise
      await expect(error).toHaveCount(0)
    },
  )

  for (const width of [320, 390]) {
    visibleScrollbarTest(
      `출석 기록의 이름·상품명 검색과 문서 가로 넘침 ${width}`,
      async ({ page }) => {
        await page.setViewportSize({ width, height: 844 })
        const card = await attendance(page, [heightProduct])
        const filters = card.locator('.attendance-range-filter')
        const initial = await searchBoundaries(page, card, filters)
        const name = filters.getByRole('searchbox', { name: '이름', exact: true })
        const product = filters.getByRole('button', { name: /회원권 상품/ })
        expect(await page.evaluate(() => innerWidth - document.body.clientWidth)).toBeGreaterThan(0)
        await expectNoDocumentHorizontalOverflow(page)
        const pending = searchResponseGate()
        await page.route('**/api/admin/dojos/rouge-suwon/attendances/members?*', async (route) => {
          if (new URL(route.request().url()).searchParams.get('q') === '없는 가상 회원')
            await pending.promise
          await route.fallback()
        })
        try {
          await name.fill('없는 가상 회원')
          await expect(card).toHaveAttribute('aria-busy', 'true')
          expect(await searchBoundaries(page, card, filters)).toEqual(initial)
          await expectNoDocumentHorizontalOverflow(page)
        } finally {
          pending.release()
        }
        await expect(card.getByText('검색 결과가 없습니다.', { exact: true })).toBeVisible()
        expect(await searchBoundaries(page, card, filters)).toEqual(initial)
        await expectNoDocumentHorizontalOverflow(page)

        await product.click()
        const productSearch = filters.getByRole('searchbox', { name: '상품명 검색' })
        await productSearch.fill('존재하지 않는 상품')
        await expect(filters.getByText('일치하는 상품이 없습니다.')).toBeVisible()
        expect(await searchBoundaries(page, card, filters)).toEqual(initial)
        await productSearch.press('Escape')
        await expect(product).toBeFocused()
        await name.fill('')
        await expect(card.getByRole('button', { name: /가상회원.*출석 기록 보기/ })).toHaveCount(40)
        expect(await searchBoundaries(page, card, filters)).toEqual(initial)
        await expectNoDocumentHorizontalOverflow(page)
      },
    )
  }

  visibleScrollbarTest(
    '미리보기 회원 관리에서 검색 결과가 비어도 본문이 이동하지 않는다',
    async ({ page }) => {
      await page.setViewportSize({ width: 1916, height: 700 })
      await page.route('**/api/admin/auth/config', (route) =>
        route.fulfill({ json: { enabled: false, configured: false, previewEnabled: true } }),
      )
      await page.goto('/admin/suwon/members')
      const card = page.locator('.member-directory .panel')
      const filters = card.locator('.toolbar')
      const input = filters.getByRole('textbox', { name: '회원 이름 또는 전화번호 검색' })
      await expect(card.locator('tbody tr').first()).toBeVisible()
      const initial = await searchBoundaries(page, card, filters)
      await input.fill('미리보기에서 검색 결과가 없는 회원')
      await expect(card.getByRole('heading', { name: '검색 결과가 없습니다' })).toBeVisible()
      expect(await searchBoundaries(page, card, filters)).toEqual(initial)
      await expectNoDocumentHorizontalOverflow(page)
    },
  )
})

visibleScrollbarTest.describe('검색 레이아웃 #216 · 오버레이 스크롤바', () => {
  visibleScrollbarTest.use({ isMobile: true, hasTouch: true })

  visibleScrollbarTest('회원 관리의 검색 결과가 달라져도 본문 폭 유지', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await memberDirectory(page)
    const card = page.locator('.member-directory .panel')
    const filters = card.locator('.member-filters')
    const initial = await searchBoundaries(page, card, filters)
    const viewport = await page.evaluate(() => ({
      reserved: innerWidth - document.body.clientWidth,
      overflow: document.documentElement.scrollHeight - innerHeight,
    }))
    expect(viewport.reserved).toBe(0)
    expect(viewport.overflow).toBeGreaterThan(0)
    await filters.getByRole('textbox', { name: '회원 이름 또는 전화번호 검색' }).fill('없는 회원')
    await expect(card.getByRole('heading', { name: '검색 결과가 없습니다' })).toBeVisible()
    expect(await searchBoundaries(page, card, filters)).toEqual(initial)
    await expectNoDocumentHorizontalOverflow(page)
  })
})
