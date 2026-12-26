import { verifyAdminListScroll } from './admin-list-scroll.ts'
import { mockSettingsLists } from './settings-fixtures.ts'
import { addDays } from '../../src/domain/membership.ts'
import { test, expect, type Page } from '@playwright/test'
import type { AdminSession } from '../../src/domain/admin.ts'
import type { AdminDashboard } from '../../src/domain/adminDashboard.ts'
import type { ManagedMember } from '../../src/domain/memberManagement.ts'
const today = '2026-10-07'
const empty: AdminDashboard = {
  branchId: 'rouge-suwon',
  today,
  expiryThrough: '2026-10-14',
  attendanceCount: 0,
  activeCount: 0,
  expiringCount: 0,
  members: [],
}
const allExpiryMembers: AdminDashboard = {
  ...empty,
  activeCount: 21,
  expiringCount: 21,
  members: Array.from({ length: 21 }, (_, index) => ({
    id: `synthetic-expiring-${index}`,
    name: `가상 만료 회원 ${index}`,
    endDate: today,
  })),
}
async function session(
  page: Page,
  twoBranches = false,
  role: AdminSession['admin']['role'] = 'branch_admin',
) {
  await page.clock.install({ time: new Date('2026-10-07T00:00:00.000Z') })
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
  const current: AdminSession = {
    admin: {
      id: 'admin',
      name: '관리자',
      email: 'dashboard@example.test',
      role,
      version: 1,
    },
    dojos: [{ id: 'rouge-suwon', slug: 'suwon', name: '수원점' }],
    csrfToken: 'synthetic-csrf',
    expiresAt: '2026-10-08T00:00:00.000Z',
  }
  if (twoBranches) current.dojos.push({ id: 'rouge-gwangju', slug: 'gwangju', name: '광주점' })
  await page.route('**/api/admin/me', (route) => route.fulfill({ json: current }))
}
test('말줄임된 도장 현황 이름은 길게 눌러 읽고 짧게 눌러 상세를 연다', async ({ browser }) => {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
  })
  try {
    const page = await context.newPage()
    await session(page)
    const name = '가상 출석 확인용 아주 긴 회원 이름'.repeat(4)
    await page.route('**/dashboard', (route) =>
      route.fulfill({
        json: {
          branchId: 'rouge-suwon',
          today: '2026-10-07',
          expiryThrough: '2026-10-14',
          attendanceCount: 0,
          activeCount: 1,
          expiringCount: 1,
          members: [{ id: 'long-name', name, endDate: '2026-10-07' }],
        },
      }),
    )
    await page.goto('/admin/suwon')
    const link = page.getByRole('link', { name, exact: true })
    const text = link.locator('.truncated-text')
    await expect(text).toBeVisible()
    expect(await text.evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(true)
    await text.dispatchEvent('pointerdown', { pointerType: 'touch' })
    await page.clock.runFor(500)
    await expect(page.getByRole('tooltip')).toHaveText(name)
    await text.dispatchEvent('pointerup', { pointerType: 'touch' })
    await text.dispatchEvent('click')
    expect(new URL(page.url()).pathname).toBe('/admin/suwon')
    await page.getByRole('heading', { name: '만료 예정 회원' }).tap()
    await expect(page.getByRole('tooltip')).toHaveCount(0)
    await text.tap()
    await expect.poll(() => new URL(page.url()).pathname).toBe('/admin/suwon/members/long-name')
  } finally {
    await context.close()
  }
})

test('서버 한국 날짜·집계·포함 경계와 회원 상세 경로를 표시한다', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1920, height: 960 })
  await session(page)
  await page.route('**/dashboard', (route) =>
    route.fulfill({
      json: {
        ...empty,
        attendanceCount: 3,
        activeCount: 4,
        expiringCount: 2,
        members: [
          {
            id: 'today',
            name: '오늘회원',
            endDate: today,
            phone: '01012340000',
            registeredDate: '2026-09-01',
            productName: '5회권',
          },
          {
            id: 'boundary',
            name: '경계회원 · 이름이 길어도 전체 내용을 표시하는 합성 회원',
            endDate: '2026-10-14',
          },
        ],
      },
    }),
  )
  await page.goto('/admin/suwon')
  await expect(page.getByText('만료일 2026-10-07~2026-10-14 포함')).toBeVisible()
  await expect(page.getByText('2026-10-07 · 한국 시간')).toHaveCount(0)
  await expect(page.locator('.page-heading .page-description')).toHaveCount(0)
  await expect(page.getByText('집계 기준', { exact: true })).toHaveCount(0)
  await expect(page.getByText('오늘 출석은 회원당 하루 한 건이며', { exact: false })).toHaveCount(0)
  await expect(page.getByRole('link', { name: '출석 기록 확인', exact: true })).toHaveCount(0)
  await expect(page.getByRole('link', { name: '출석 기록', exact: true })).toHaveAttribute(
    'href',
    '/admin/suwon/attendance',
  )
  await expect(page.getByLabel('오늘 출석 인원')).toContainText('3명')
  await expect(page.getByLabel('이용 중 회원 수')).toContainText('4명')
  await expect(page.getByLabel('만료 예정 회원 수')).toContainText('2명')
  await expect(
    page.getByRole('row').filter({ hasText: '오늘회원' }).getByText('오늘 만료', { exact: true }),
  ).toBeVisible()
  await expect(page.getByText('D-7', { exact: true })).toBeVisible()
  await expect(
    page
      .getByRole('row')
      .filter({ hasText: '오늘회원' })
      .getByRole('cell', { name: '2026-10-07', exact: true }),
  ).toBeVisible()
  await expect(
    page
      .getByRole('row')
      .filter({ hasText: '경계회원' })
      .getByRole('cell', { name: '2026-10-14', exact: true }),
  ).toBeVisible()
  await expect(page.getByRole('link', { name: '오늘회원', exact: true })).toHaveAttribute(
    'href',
    '/admin/suwon/members/today',
  )
  await expect(page.getByRole('link', { name: /^경계회원/ })).toHaveAttribute(
    'href',
    '/admin/suwon/members/boundary',
  )
  const expiryTable = page.getByRole('table', { name: '만료 예정 회원 목록' })
  await expect(expiryTable.getByRole('columnheader')).toHaveText([
    '회원',
    '남은 기간',
    '회원권',
    '종료일',
    '전화번호',
    '등록일',
  ])
  const todayRow = expiryTable.getByRole('row').filter({ hasText: '오늘회원' })
  const fullPhone = todayRow.getByText('010-1234-0000', { exact: true })
  await expect(fullPhone).toBeVisible()
  await expect(todayRow.locator('a[href^="tel:"]')).toHaveCount(0)
  expect(
    await todayRow
      .locator('td')
      .evaluateAll((cells) => cells.map((cell) => cell.getAttribute('data-label'))),
  ).toEqual(['회원', '남은 기간', '회원권', '종료일', '전화번호', '등록일'])
  await expect(
    expiryTable.getByRole('row').filter({ hasText: '오늘회원' }).getByRole('link'),
  ).toHaveCount(1)
  await expect(expiryTable.getByRole('link', { name: '오늘회원', exact: true })).toHaveCSS(
    'text-decoration-line',
    'underline',
  )
  await expect(page.getByText('샘플 회원', { exact: true })).toHaveCount(0)
  const expiry = page.getByRole('region', { name: '만료 예정 회원', exact: true })
  const sort = await expiry.getByRole('combobox', { name: '정렬', exact: true }).boundingBox()
  const link = await expiry
    .getByRole('link', { name: '회원 목록으로 이동', exact: true })
    .boundingBox()
  if (!sort || !link) throw new Error('만료 예정 회원의 정렬과 링크가 표시되지 않았습니다.')
  expect(sort.x + sort.width).toBeCloseTo(link.x + link.width, 0)
  expect(sort.y).toBeGreaterThan(link.y + link.height)
  for (const viewport of [
    { width: 1280, height: 900 },
    { width: 390, height: 844 },
    { width: 820, height: 1180 },
  ]) {
    await page.setViewportSize(viewport)
    for (const row of await page.locator('.dashboard-expiry-table tbody tr').all()) {
      const links = row.getByRole('link')
      await expect(links).toHaveCount(1)
      const name = await links.first().boundingBox()
      if (!name) throw new Error('만료 회원의 상세 링크가 표시되지 않았습니다')
      expect(name.width).toBeGreaterThanOrEqual(44)
      expect(name.height).toBeGreaterThanOrEqual(44)
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await page.screenshot({
      path: testInfo.outputPath(`guidance-dashboard-${viewport.width}.png`),
      fullPage: true,
    })
  }
})
test('기존 페이지 URL과 history에서 21명 전체를 표시하고 새 요청에 page를 보내지 않는다', async ({
  page,
}) => {
  await session(page)
  const requests: string[] = []
  await page.route('**/dashboard', (route) => {
    requests.push(new URL(route.request().url()).search)
    return route.fulfill({ json: allExpiryMembers })
  })
  await page.goto('/admin/suwon?page=2')
  await expect(page.getByLabel('만료 예정 회원 수')).toContainText('21명')
  await expect(page.locator('.dashboard-expiry-table tbody tr')).toHaveCount(21)
  await expect(page.getByRole('link', { name: '가상 만료 회원 20', exact: true })).toBeVisible()
  await expect(page.getByRole('navigation', { name: '만료 예정 회원 목록 페이지' })).toHaveCount(0)
  await page.goto('/admin/suwon?page=10000')
  await expect(page.locator('.dashboard-expiry-table tbody tr')).toHaveCount(21)
  await page.goBack()
  await expect(page).toHaveURL(/page=2$/)
  await expect(page.locator('.dashboard-expiry-table tbody tr')).toHaveCount(21)
  await page.goForward()
  await expect(page.locator('.dashboard-expiry-table tbody tr')).toHaveCount(21)
  expect(requests.length).toBeGreaterThan(0)
  expect(requests.every((search) => search === '')).toBe(true)
})

test('불완전한 구 페이지 응답은 빈 목록이나 성공으로 표시하지 않는다', async ({ page }) => {
  await session(page)
  await page.route('**/dashboard', (route) =>
    route.fulfill({
      json: {
        ...allExpiryMembers,
        activeCount: 20,
        expiringCount: 20,
        members: allExpiryMembers.members.slice(0, 20),
        pagination: { page: 1, pageSize: 20, hasMore: false },
      },
    }),
  )
  await page.goto('/admin/suwon')
  await expect(page.getByRole('alert')).toBeVisible()
  await expect(page.getByLabel('만료 예정 회원 수')).toHaveCount(0)
  await expect(page.locator('.dashboard-expiry-table tbody tr')).toHaveCount(0)
})
test('DB 실패와 빈 목록을 구분하고 새로고침으로 회복한다', async ({ page }) => {
  await session(page)
  let failed = true
  await page.route('**/dashboard', (route) =>
    failed
      ? route.fulfill({ status: 503, json: { code: 'DATABASE_UNAVAILABLE' } })
      : route.fulfill({ json: empty }),
  )
  await page.goto('/admin/suwon')
  await expect(page.getByRole('alert')).toContainText('도장 현황을 불러오지 못했습니다')
  await expect(
    page.getByRole('heading', { name: '7일 이내 만료 예정 회원이 없습니다', exact: true }),
  ).toHaveCount(0)
  await expect(page.getByLabel('오늘 출석 인원')).toHaveCount(0)
  failed = false
  await page.reload()
  await expect(
    page.getByRole('heading', { name: '7일 이내 만료 예정 회원이 없습니다', exact: true }),
  ).toBeVisible()
  await expect(
    page.getByText('전체 회원권 상태는 회원 목록에서 확인할 수 있습니다.', { exact: true }),
  ).toBeVisible()
  await expect(page.getByRole('alert')).toHaveCount(0)
  await expect(page.getByLabel('오늘 출석 인원')).toContainText('0명')
})
test('#317 만료 예정 회원의 상세를 열고 마지막 이용일에는 추가 구매를 막는다', async ({ page }) => {
  await session(page)
  const member: ManagedMember = {
    id: 'member',
    branchId: 'rouge-suwon',
    name: '연장회원',
    phone: '01011112222',
    registeredDate: today,
    note: '',
    belt: 'white',
    stripes: 0,
    version: 1,
    withdrawnAt: null,
    status: 'active',
    currentPeriodVersion: 1,
    membership: {
      id: 'period',
      productName: null,
      startDate: today,
      endDate: today,
      status: 'active',
      pauses: [],
    },
  }
  await page.route('**/dashboard', (route) =>
    route.fulfill({
      json: {
        ...empty,
        activeCount: 1,
        expiringCount: 1,
        members: [{ id: member.id, name: member.name, endDate: today }],
      },
    }),
  )
  await page.route('**/members/member', (route) =>
    route.fulfill({ json: { branchId: 'rouge-suwon', member, today, environment: 'test' } }),
  )
  await page.route('**/products', (route) =>
    route.fulfill({
      json: {
        branchId: 'rouge-suwon',
        products: [],
      },
    }),
  )
  await page.goto('/admin/suwon')
  await page.getByRole('link', { name: '연장회원' }).click()
  await expect(page).toHaveURL(/members\/member$/)
  await expect(page.getByRole('tab', { name: '회원권', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  )
  await expect(page.getByRole('button', { name: '회원권 추가 구매', exact: true })).toBeDisabled()
  await expect(page.getByRole('dialog', { name: '회원권 추가 구매', exact: true })).toHaveCount(0)
})

test('지점 전환 후 늦게 온 이전 지점 응답은 현재 집계에 섞이지 않는다', async ({ page }) => {
  await session(page, true)
  let release: (() => void) | undefined
  const waiting = new Promise<void>((resolve) => {
    release = resolve
  })
  let completed: (() => void) | undefined
  const completion = new Promise<void>((resolve) => {
    completed = resolve
  })
  let releaseNextBranch: (() => void) | undefined
  const nextBranch = new Promise<void>((resolve) => {
    releaseNextBranch = resolve
  })
  let delayed = false
  await page.route('**/api/admin/dojos/rouge-suwon/dashboard', async (route) => {
    if (!delayed)
      return route.fulfill({
        json: { ...allExpiryMembers, attendanceCount: 1, recentlyExpiredMembers },
      })
    await waiting
    await route
      .fulfill({ json: { ...empty, attendanceCount: 999, recentlyExpiredMembers } })
      .catch(() => undefined)
    completed?.()
  })
  await page.route('**/api/admin/dojos/rouge-gwangju/dashboard', async (route) => {
    await nextBranch
    return route.fulfill({
      json: { ...empty, branchId: 'rouge-gwangju', attendanceCount: 7, recentlyExpiredMembers: [] },
    })
  })
  await page.goto('/admin/suwon')
  await expect(page.getByLabel('오늘 출석 인원')).toContainText('1명')
  await expect(page.getByRole('link', { name: '가상 개월 만료', exact: true })).toBeVisible()
  delayed = true
  const oldRequest = page.waitForRequest('**/api/admin/dojos/rouge-suwon/dashboard')
  await page.evaluate(() => {
    history.pushState({}, '', '/admin/suwon?page=2')
    window.dispatchEvent(new PopStateEvent('popstate'))
  })
  await oldRequest
  await expect(page.getByLabel('오늘 출석 인원')).toHaveCount(0)
  await expect(page.locator('main .page-skeleton[aria-hidden="true"]')).toBeAttached()
  const nextRequest = page.waitForRequest('**/api/admin/dojos/rouge-gwangju/dashboard')
  await page.evaluate(() => {
    history.pushState({}, '', '/admin/gwangju')
    window.dispatchEvent(new PopStateEvent('popstate'))
  })
  await nextRequest
  await expect(page.getByLabel('오늘 출석 인원')).toHaveCount(0)
  await expect(page.getByRole('link', { name: '가상 만료 회원 0', exact: true })).toHaveCount(0)
  releaseNextBranch?.()
  await expect(page.getByLabel('오늘 출석 인원')).toContainText('7명')
  release?.()
  await completion
  await expect(page.getByLabel('오늘 출석 인원')).toContainText('7명')
  await expect(page.getByText('999명')).toHaveCount(0)
  await expect(page.getByRole('link', { name: '가상 개월 만료', exact: true })).toHaveCount(0)
  await expect(
    page
      .getByRole('region', { name: '최근 만료', exact: true })
      .getByText('최근 30일 내 만료된 회원이 없습니다'),
  ).toBeVisible()
  await expect(page.getByRole('link', { name: '출석 기록', exact: true })).toHaveAttribute(
    'href',
    '/admin/gwangju/attendance',
  )
})

test('보호 이동의 세션 확인 거절은 이전 집계를 폐기하고 대상 조회를 차단한다', async ({ page }) => {
  await session(page)
  let dashboardRequests = 0
  await page.route('**/dashboard', (route) => {
    dashboardRequests += 1
    return route.fulfill({ json: { ...allExpiryMembers, attendanceCount: 9 } })
  })
  await page.goto('/admin/suwon')
  await expect(page.getByLabel('오늘 출석 인원')).toContainText('9명')
  await page.route('**/api/admin/me', (route) =>
    route.fulfill({ status: 401, json: { code: 'UNAUTHORIZED' } }),
  )
  const before = dashboardRequests
  await page.evaluate(() => {
    history.pushState({}, '', '/admin/suwon?page=2')
    window.dispatchEvent(new PopStateEvent('popstate'))
  })
  await expect(page.getByRole('heading', { name: '관리자 로그인' })).toBeVisible()
  await expect(page.getByLabel('오늘 출석 인원')).toHaveCount(0)
  expect(dashboardRequests).toBe(before)
})

test('정렬과 뒤로 앞으로 이동은 기존 집계와 조회 결과를 유지한다', async ({ page }) => {
  await session(page)
  let reads = 0
  await page.route('**/dashboard', (route) => {
    reads += 1
    return route.fulfill({
      json: {
        ...empty,
        activeCount: 2,
        expiringCount: 2,
        members: [
          {
            id: 'one',
            name: '가상 하나',
            endDate: today,
            registeredDate: '2020-01-01',
            updatedAt: '2026-10-01T00:00:00Z',
            lastAttendanceDate: null,
            attendanceCount: 0,
          },
          {
            id: 'two',
            name: '가상 둘',
            endDate: today,
            registeredDate: '2026-01-01',
            updatedAt: '2026-10-02T00:00:00Z',
            lastAttendanceDate: '2026-10-06',
            attendanceCount: 3,
          },
        ],
      },
    })
  })
  await page.goto('/admin/suwon')
  const rows = page.locator('.dashboard-expiry-table tbody tr')
  const sort = page.getByLabel('정렬')
  await expect(rows.nth(0)).toContainText('가상 하나')
  const initialReads = reads
  await sort.selectOption('registered')
  await expect(rows.nth(0)).toContainText('가상 둘')
  await expect(page).toHaveURL(/sort=registered/)
  await sort.selectOption('recent')
  await expect(rows.nth(0).getByRole('link', { name: '가상 둘', exact: true })).toBeVisible()
  await expect(rows.nth(1).getByRole('link', { name: '가상 하나', exact: true })).toBeVisible()
  await expect(rows.nth(0).getByRole('cell', { name: '2026-01-01', exact: true })).toBeVisible()
  await expect(rows.nth(0).getByRole('cell', { name: '오늘 만료', exact: true })).toBeVisible()
  await expect(rows.nth(0).getByRole('link')).toHaveCount(1)
  await expect(rows.nth(1)).not.toContainText('출석 기록 없음')
  await page.goBack()
  await expect(sort).toHaveValue('registered')
  await expect(rows.nth(0)).toContainText('가상 둘')
  const movedMember = rows.nth(0).locator('a').first()
  await movedMember.focus()
  await page.goBack()
  await expect(page.getByRole('link', { name: '가상 둘', exact: true })).toBeFocused()
  await expect(sort).toHaveValue('default')
  await expect(rows.nth(0)).toContainText('가상 하나')
  await page.goForward()
  await expect(rows.nth(0)).toContainText('가상 둘')
  expect(reads).toBe(initialReads)
  await expect(page.getByLabel('만료 예정 회원 수')).toContainText('2명')
})

test('구 응답에서 출석 데이터가 없으면 출석 없음으로 표시하지 않는다', async ({ page }) => {
  await session(page)
  await page.route('**/dashboard', (route) => route.fulfill({ json: allExpiryMembers }))
  await page.goto('/admin/suwon?sort=recent')
  await expect(page.getByLabel('정렬')).toHaveValue('default')
  await expect(
    page.getByText('이 정렬에 필요한 정보가 없어 기본 순서를 표시합니다.', { exact: false }),
  ).toBeVisible()
  await expect(page.getByText('출석 기록 없음')).toHaveCount(0)
  await expect(page.locator('.dashboard-expiry-table tbody tr')).toHaveCount(21)
})

const recentlyExpiredMembers: NonNullable<AdminDashboard['recentlyExpiredMembers']> = [
  {
    id: 'recent-month',
    name: '가상 개월 만료',
    membershipType: 'months',
    endDate: '2026-10-06',
    productName: '1개월권 · 주 3일',
    phone: '01000000361',
    registeredDate: '2026-09-07',
  },
  {
    id: 'recent-sessions',
    name: '가상 마지막 횟수',
    membershipType: 'sessions',
    endDate: '2026-10-06',
    productName: '5회 횟수권',
    phone: '01000000362',
    registeredDate: '2026-09-18',
  },
]

for (const viewport of [
  { width: 1600, height: 940 },
  { width: 1480, height: 900 },
  { width: 390, height: 844 },
]) {
  test(`#363 최근 만료 탭과 레이아웃 ${viewport.width}`, async ({ page }, testInfo) => {
    await page.setViewportSize(viewport)
    await session(page)
    const upcomingName = '가상 아주 긴 만료 예정 회원'
    const response: AdminDashboard = {
      ...empty,
      activeCount: 1,
      expiringCount: 1,
      members: [{ id: 'soon', name: upcomingName, endDate: today, registeredDate: today }],
      recentlyExpiredMembers,
    }
    await page.route('**/dashboard', (route) => route.fulfill({ json: response }))
    await page.route('**/api/admin/dojos/rouge-suwon/members/recent-sessions', (route) =>
      route.fulfill({ status: 404, json: { code: 'MEMBER_NOT_FOUND' } }),
    )
    await page.goto('/admin/suwon')
    const upcoming = page.getByRole('region', { name: '만료 예정 회원', exact: true })
    const recent = page.getByRole('region', { name: '최근 만료', exact: true })
    const months = recent.getByRole('tab', { name: '개월권', exact: true })
    const sessions = recent.getByRole('tab', { name: '횟수권', exact: true })
    await expect(upcoming.getByRole('tab')).toHaveCount(0)
    await expect(upcoming.getByText('2026-10-07 ~ 2026-10-14')).toBeVisible()
    await expect(recent.getByText('2026-09-07 ~ 2026-10-06 · 최근 30일')).toBeVisible()
    await expect(months).toHaveAttribute('aria-selected', 'true')
    await expect(recent.getByRole('link', { name: '가상 개월 만료' })).toHaveAttribute(
      'href',
      '/admin/suwon/members/recent-month',
    )
    await expect(recent.getByRole('link', { name: '가상 마지막 횟수' })).toHaveCount(0)
    const leftBefore = await upcoming.innerText()
    const bounds = await Promise.all([upcoming.boundingBox(), recent.boundingBox()])
    const [left, right] = bounds
    if (!left || !right) throw new Error('두 목록의 배치가 필요합니다.')
    if (viewport.width >= 1480) {
      expect(left.width).toBeCloseTo(right.width, 1)
      expect(left.y).toBeCloseTo(right.y, 1)
      expect(left.x + left.width).toBeLessThan(right.x)
      const headers = await Promise.all(
        [upcoming, recent].map((panel) =>
          panel.getByRole('columnheader', { name: '회원', exact: true }).boundingBox(),
        ),
      )
      expect(headers[0]?.y).toBe(headers[1]?.y)
      await page.screenshot({ path: testInfo.outputPath('default-months.png'), fullPage: true })
    }
    if (viewport.width === 390) expect(left.y + left.height).toBeLessThan(right.y)
    const widths = await page.evaluate(() => ({
      scroll: document.documentElement.scrollWidth,
      viewport: document.documentElement.clientWidth,
    }))
    expect(widths.scroll).toBe(widths.viewport)
    await months.focus()
    await months.press('ArrowRight')
    await expect(sessions).toBeFocused()
    await expect(sessions).toHaveAttribute('aria-selected', 'true')
    const sessionLink = recent.getByRole('link', { name: '가상 마지막 횟수', exact: true })
    await expect(sessionLink).toHaveAttribute('href', '/admin/suwon/members/recent-sessions')
    await page.evaluate(() => document.fonts.ready)
    for (const link of [
      upcoming.getByRole('link', { name: upcomingName, exact: true }),
      sessionLink,
    ]) {
      const name = link.locator('.person-name')
      await expect(name).toBeVisible()
      expect(
        await name.evaluate(
          (element) =>
            element.scrollWidth <= element.clientWidth &&
            element.scrollHeight <= element.clientHeight,
        ),
      ).toBe(true)
    }
    await expect(recent.getByText('1일 경과', { exact: true })).toBeVisible()
    await expect(recent.getByText('2026-10-06', { exact: true })).toBeVisible()
    await expect(recent.getByText('010-0000-0362', { exact: true })).toBeVisible()
    expect(await upcoming.innerText()).toBe(leftBefore)
    const labels = await recent
      .locator('tbody tr td')
      .evaluateAll((cells) => cells.map((cell) => cell.getAttribute('data-label')))
    expect(labels).toEqual(['회원', '만료 후', '회원권', '마지막 이용일', '전화번호', '등록일'])
    await sessions.press('Home')
    await expect(months).toBeFocused()
    await sessions.click()
    await page.screenshot({ path: testInfo.outputPath('sessions.png'), fullPage: true })
    if (viewport.width === 390) await sessionLink.click()
    if (viewport.width !== 390) await sessionLink.press('Enter')
    await expect(page).toHaveURL(/\/admin\/suwon\/members\/recent-sessions$/)
  })
}

test('#366 화면 높이에 따라 두 목록이 따로 스크롤되고 작은 화면에서는 마지막 행에 닿는다', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1792, height: 950 })
  await session(page)
  let upcoming = allExpiryMembers.members.slice(0, 2)
  let recent = Array.from({ length: 24 }, (_, index) => ({
    ...recentlyExpiredMembers[0],
    id: `long-recent-${index}`,
    name: `가상 최근 만료 ${index}`,
    membershipType: 'months' as const,
  }))
  await page.route('**/dashboard', (route) =>
    route.fulfill({
      json: {
        ...allExpiryMembers,
        members: upcoming,
        expiringCount: upcoming.length,
        recentlyExpiredMembers: [...recent, recentlyExpiredMembers[1]],
      },
    }),
  )
  await page.goto('/admin/suwon')
  const past = page.getByRole('region', { name: '최근 만료', exact: true })
  const left = page.locator('[data-admin-list="dashboard-upcoming"]')
  const right = page.locator('[data-admin-list="dashboard-recent"]')
  const title = page.getByRole('heading', { name: '도장 현황', exact: true })
  const tabs = past.getByRole('tablist')
  const lastPast = right.getByRole('link').last()
  await expect(left.getByRole('link')).toHaveCount(2)
  expect(await left.evaluate((element) => element.scrollHeight - element.clientHeight)).toBe(0)
  await expect(right.getByRole('link')).toHaveCount(24)
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollHeight)).toBe(950)
  const titleTop = (await title.boundingBox())?.y
  const tabsTop = (await tabs.boundingBox())?.y
  await right.hover()
  await page.mouse.wheel(0, 300)
  await expect.poll(() => right.evaluate((element) => element.scrollTop)).toBeGreaterThan(0)
  expect((await title.boundingBox())?.y).toBe(titleTop)
  expect((await tabs.boundingBox())?.y).toBe(tabsTop)
  expect(await left.evaluate((element) => element.scrollTop)).toBe(0)
  await verifyAdminListScroll(page, 'dashboard-recent', lastPast, 'list')
  await past.getByRole('tab', { name: '횟수권', exact: true }).click()
  await expect(right.getByRole('link')).toHaveCount(1)
  expect(await right.evaluate((element) => element.scrollHeight - element.clientHeight)).toBe(0)
  expect(await page.evaluate(() => scrollY)).toBe(0)

  upcoming = allExpiryMembers.members
  await page.reload()
  await verifyAdminListScroll(page, 'dashboard-upcoming', left.getByRole('link').last(), 'list')
  expect(await right.evaluate((element) => element.scrollTop)).toBe(0)
  const listHeights = () =>
    Promise.all([left, right].map((list) => list.evaluate((element) => element.clientHeight)))
  const roomyListHeights = await listHeights()
  const roomyPageHeight = await page.evaluate(() => document.documentElement.scrollHeight)
  await page.setViewportSize({ width: 1792, height: 600 })
  await expect.poll(listHeights).toEqual(roomyListHeights)
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollHeight))
    .toBe(roomyPageHeight)
  const lastUpcoming = left.getByRole('link').last()
  await verifyAdminListScroll(page, 'dashboard-upcoming', lastUpcoming, 'page-and-list')
  expect(await right.evaluate((element) => element.scrollTop)).toBe(0)
  const leftScroll = await left.evaluate((element) => element.scrollTop)
  await verifyAdminListScroll(page, 'dashboard-recent', lastPast, 'page-and-list')
  expect(await left.evaluate((element) => element.scrollTop)).toBe(leftScroll)
  const footer = page.locator('footer')
  await expect(footer).toBeInViewport()
  const outerScroll = await page.evaluate(() => scrollY)
  const rightScroll = await right.evaluate((element) => element.scrollTop)
  await right.hover()
  await page.mouse.wheel(0, -240)
  await expect.poll(() => right.evaluate((element) => element.scrollTop)).toBeLessThan(rightScroll)
  expect(await page.evaluate(() => scrollY)).toBe(outerScroll)
  expect(await left.evaluate((element) => element.scrollTop)).toBe(leftScroll)

  const pageHeight = () => page.evaluate(() => document.documentElement.scrollHeight)
  const shortWindowHeight = await pageHeight()
  recent = recent.slice(0, 12)
  await page.reload()
  await expect(right.getByRole('link')).toHaveCount(12)
  await expect.poll(pageHeight).toBe(shortWindowHeight)
  await expect.poll(listHeights).toEqual(roomyListHeights)
  await verifyAdminListScroll(page, 'dashboard-recent', lastPast, 'page-and-list')

  await page.setViewportSize({ width: 390, height: 844 })
  await verifyAdminListScroll(page, 'dashboard-upcoming', lastUpcoming, 'page')
  await verifyAdminListScroll(page, 'dashboard-recent', lastPast, 'page')

  await page.setViewportSize({ width: 1100, height: 450 })
  const lastCard = right.locator('tbody tr').last()
  await verifyAdminListScroll(page, 'dashboard-recent', lastCard, 'page-and-list')
  await expect(lastCard).toBeInViewport({ ratio: 0.99 })
  expect(await left.evaluate((element) => element.scrollTop)).toBe(0)
  const cardListHeight = await pageHeight()

  recent = recent.slice(0, 1)
  upcoming = upcoming.slice(0, 1)
  await page.reload()
  for (const list of [left, right]) {
    await expect(list.getByRole('link')).toHaveCount(1)
    await expect
      .poll(() => list.evaluate((element) => element.scrollHeight - element.clientHeight))
      .toBe(0)
  }
  await expect.poll(pageHeight).toBeLessThanOrEqual(cardListHeight)
})

test('#363 비어 있는 개월권부터 열고 같은 지점 조회 실패와 구분한다', async ({ page }) => {
  await session(page)
  let offline = false
  await page.route('**/dashboard', (route) => {
    if (offline) return route.fulfill({ status: 503, json: { code: 'DATABASE_UNAVAILABLE' } })
    return route.fulfill({
      json: {
        ...empty,
        recentlyExpiredMembers: recentlyExpiredMembers.filter(
          (member) => member.membershipType === 'sessions',
        ),
      },
    })
  })
  await page.goto('/admin/suwon')
  const recent = page.getByRole('region', { name: '최근 만료', exact: true })
  await expect(recent.getByRole('tab', { name: '개월권', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  )
  await expect(recent.getByText('최근 30일 내 만료된 회원이 없습니다')).toBeVisible()
  await recent.getByRole('tab', { name: '횟수권', exact: true }).click()
  await expect(recent.getByRole('link', { name: '가상 마지막 횟수' })).toBeVisible()
  offline = true
  await page.reload()
  await expect(page.getByRole('alert')).toHaveText('도장 현황을 불러오지 못했습니다.')
  await expect(recent.getByText('최근 30일 내 만료된 회원이 없습니다')).toHaveCount(0)
})

for (const viewport of [
  { width: 1792, height: 950 },
  { width: 761, height: 950 },
  { width: 390, height: 844 },
]) {
  test(`#368 ${viewport.width}px에서 지점 기간을 선택하고 집계와 명단을 함께 갱신한다`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize(viewport)
    await session(page, true)
    await mockSettingsLists(page)
    const settings = new Map<string, number>()
    const changes: string[] = []
    let rejectLookup = true
    const date = '2026-12-26'
    await page.route('**/api/admin/dojos/*/dashboard/expiry-settings', async (route) => {
      const branchId = new URL(route.request().url()).pathname.split('/')[4]
      if (route.request().method() === 'GET' && rejectLookup) {
        await route.fulfill({ status: 503, json: { code: 'DATABASE_UNAVAILABLE' } })
        return
      }
      if (route.request().method() === 'PUT') {
        const update: unknown = route.request().postDataJSON()
        if (
          !update ||
          typeof update !== 'object' ||
          !('days' in update) ||
          typeof update.days !== 'number'
        )
          throw new Error('만료 일수 fixture 오류')
        settings.set(branchId, update.days)
        changes.push(branchId)
      }
      await route.fulfill({ json: { branchId, days: settings.get(branchId) ?? 7 } })
    })
    await page.route('**/api/admin/dojos/*/dashboard', (route) => {
      const branchId = new URL(route.request().url()).pathname.split('/')[4]
      const expiryThrough = addDays(date, settings.get(branchId) ?? 7)
      const members = [0, 7, 14, 15]
        .map((offset) => ({
          id: `synthetic-expiry-${offset}`,
          name: `가상 만료 D${offset}`,
          endDate: addDays(date, offset),
        }))
        .filter(({ endDate }) => endDate <= expiryThrough)
      return route.fulfill({
        json: {
          ...empty,
          branchId,
          today: date,
          expiryThrough,
          members,
          activeCount: 4,
          expiringCount: members.length,
        },
      })
    })
    const trigger = page.getByRole('button', { name: '만료 예정 기간 설정', exact: true })
    const dialog = page.getByRole('dialog', { name: '만료 예정 기간 설정', exact: true })
    const days = dialog.getByLabel('만료 예정 기간', { exact: true })
    const card = page.getByLabel('만료 예정 회원 수')
    const list = page.getByRole('region', { name: '만료 예정 회원', exact: true })

    await page.goto('/admin/suwon')
    await expect(card).toContainText('7일 이내 만료')
    await expect(card).toContainText('2명')
    await expect(list.getByRole('link', { name: '가상 만료 D14', exact: true })).toHaveCount(0)
    expect(
      await trigger.evaluate((button) => {
        const rect = button.getBoundingClientRect()
        const icon = button.querySelector('svg')?.getBoundingClientRect()
        const previous = button.previousElementSibling
        const previousBounds = previous?.getBoundingClientRect()
        const sameRow =
          previousBounds &&
          Math.abs(previousBounds.y + previousBounds.height / 2 - rect.y - rect.height / 2) < 1
        const nearCenter =
          icon &&
          Math.abs(icon.x + icon.width / 2 - rect.x - rect.width / 2) < 1 &&
          Math.abs(icon.y + icon.height / 2 - rect.y - rect.height / 2) < 1
        return Boolean(
          nearCenter &&
          sameRow &&
          !button.nextElementSibling &&
          previous &&
          (previous.textContent?.includes('로그아웃') ||
            previous.getAttribute('aria-label') === '계정 메뉴 열기'),
        )
      }),
    ).toBe(true)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)

    await trigger.click()
    await expect(dialog).toContainText('수원점 도장 현황에 적용됩니다.')
    await expect(dialog.getByRole('alert')).toHaveText('만료 예정 기간을 불러오지 못했습니다.')
    await expect(days).toBeDisabled()
    await expect(dialog.getByRole('button', { name: '저장', exact: true })).toBeDisabled()
    rejectLookup = false
    await dialog.getByRole('button', { name: '다시 불러오기', exact: true }).click()
    await expect(days).toHaveValue('7')
    await expect(days.getByRole('option')).toHaveText(
      Array.from({ length: 30 }, (_, index) => `${index + 1}일`),
    )
    await page.screenshot({ path: testInfo.outputPath('expiry-settings.png') })
    await days.selectOption('14')
    await dialog.getByRole('button', { name: '저장', exact: true }).click()
    await expect(dialog).toHaveCount(0)
    await expect(page).toHaveURL(/\/admin\/suwon$/)
    await expect(card).toContainText('14일 이내 만료')
    await expect(card).toContainText('3명')
    await expect(card).toContainText('2026-12-26~2027-01-09')
    await expect(list.getByRole('link', { name: '가상 만료 D14', exact: true })).toHaveCount(1)
    await expect(list.getByRole('link', { name: '가상 만료 D15', exact: true })).toHaveCount(0)
    await page.screenshot({ path: testInfo.outputPath('expiry-dashboard.png') })
    await page.reload()
    await expect(card).toContainText('14일 이내 만료')

    await page.getByLabel('관리 지점', { exact: true }).selectOption('gwangju')
    await expect(card).toContainText('7일 이내 만료')
    await trigger.click()
    await expect(dialog).toContainText('광주점 도장 현황에 적용됩니다.')
    await expect(days).toHaveValue('7')
    await days.selectOption('1')
    await dialog.getByRole('button', { name: '취소', exact: true }).click()
    await trigger.click()
    await expect(days).toHaveValue('7')
    await dialog.getByRole('button', { name: '취소', exact: true }).click()
    expect(changes).toEqual(['rouge-suwon'])

    await page.goto('/admin/gwangju/settings')
    await trigger.click()
    await expect(days).toHaveValue('7')
    await days.selectOption('30')
    await dialog.getByRole('button', { name: '저장', exact: true }).click()
    await expect(dialog).toHaveCount(0)
    await expect(page).toHaveURL(/\/admin\/gwangju\/settings$/)
    await page.goto('/admin/gwangju')
    await expect(card).toContainText('30일 이내 만료')
    await page.getByLabel('관리 지점', { exact: true }).selectOption('suwon')
    await expect(card).toContainText('14일 이내 만료')
    expect(changes).toEqual(['rouge-suwon', 'rouge-gwangju'])
  })
}

test('#368 저장 응답 대기 중 화면 폭을 바꿔도 같은 요청으로 재확인한다', async ({ page }) => {
  await page.setViewportSize({ width: 761, height: 950 })
  await session(page, true)
  const branchId = 'rouge-suwon'
  const today = '2026-12-26'
  const attempts: { key: string | null; body: string | null }[] = []
  let releaseSave = () => {}
  const pendingSave = new Promise<void>((resolve) => {
    releaseSave = resolve
  })
  let savedDays = 7
  await page.route('**/api/admin/dojos/rouge-suwon/dashboard/expiry-settings', async (route) => {
    const request = route.request()
    if (request.method() !== 'PUT') {
      await route.fulfill({ json: { branchId, days: savedDays } })
      return
    }
    attempts.push({ key: await request.headerValue('Idempotency-Key'), body: request.postData() })
    savedDays = 14
    if (attempts.length === 1) {
      await pendingSave
      await route.abort('failed')
      return
    }
    await route.fulfill({ json: { branchId, days: savedDays } })
  })
  await page.route('**/api/admin/dojos/rouge-suwon/dashboard', (route) =>
    route.fulfill({
      json: { ...empty, branchId, today, expiryThrough: addDays(today, savedDays) },
    }),
  )
  const trigger = page.getByRole('button', { name: '만료 예정 기간 설정', exact: true })
  const dialog = page.getByRole('dialog', { name: '만료 예정 기간 설정', exact: true })
  const days = dialog.getByLabel('만료 예정 기간', { exact: true })
  await page.goto('/admin/suwon')
  await expect(page.getByLabel('만료 예정 회원 수')).toContainText('7일 이내 만료')
  await trigger.click()
  await expect(days).toHaveValue('7')
  await days.selectOption('14')
  await dialog.getByRole('button', { name: '저장', exact: true }).click()
  await expect.poll(() => attempts.length).toBe(1)
  try {
    await page.setViewportSize({ width: 760, height: 844 })
    await expect(dialog.getByRole('button', { name: '저장 중…', exact: true })).toBeDisabled()
  } finally {
    releaseSave()
  }
  const retry = page.getByRole('alertdialog', { name: '저장 결과를 확인하지 못했습니다' })
  await expect(retry).toBeVisible()
  await page.setViewportSize({ width: 761, height: 950 })
  await expect(retry).toBeVisible()
  await retry.getByRole('button', { name: '같은 요청 다시 보내기' }).click()
  await expect(dialog).toHaveCount(0)
  await expect(page.getByLabel('만료 예정 회원 수')).toContainText('14일 이내 만료')
  await expect(trigger).toBeFocused()
  expect(attempts).toHaveLength(2)
  expect(attempts[0].key).toBeTruthy()
  expect(attempts[1]).toEqual(attempts[0])
})

test('#368 휴대폰 관리자 계정에서도 선택한 지점의 설정을 연다', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await session(page, true, 'super_admin')
  await page.route('**/api/admin/dojos/rouge-gwangju/dashboard', (route) =>
    route.fulfill({ json: { ...empty, branchId: 'rouge-gwangju' } }),
  )
  await page.route('**/api/admin/admins', (route) =>
    route.fulfill({ json: { admins: [], requests: [], dojos: [] } }),
  )
  await page.route('**/api/admin/dojos/rouge-gwangju/dashboard/expiry-settings', (route) =>
    route.fulfill({ json: { branchId: 'rouge-gwangju', days: 14 } }),
  )
  await page.goto('/admin/gwangju')
  await expect(page.getByLabel('만료 예정 회원 수')).toContainText('7일 이내 만료')
  await page.getByRole('button', { name: '관리자 메뉴 열기', exact: true }).click()
  await page.getByRole('link', { name: '관리자 계정', exact: true }).click()
  await expect(page).toHaveURL(/\/admin\/accounts$/)
  await expect(page.getByRole('link', { name: '도장 관리로', exact: true })).toHaveAttribute(
    'href',
    '/admin/gwangju',
  )
  await page.getByRole('button', { name: '만료 예정 기간 설정', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '만료 예정 기간 설정', exact: true })
  await expect(dialog).toContainText('광주점 도장 현황에 적용됩니다.')
  await expect(dialog.getByLabel('만료 예정 기간', { exact: true })).toHaveValue('14')
})
