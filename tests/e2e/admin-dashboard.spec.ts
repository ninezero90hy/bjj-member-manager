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
  pagination: { page: 1, pageSize: 20, hasMore: false },
}
const firstExpiryPage: AdminDashboard = {
  ...empty,
  activeCount: 21,
  expiringCount: 21,
  members: Array.from({ length: 20 }, (_, index) => ({
    id: `synthetic-expiring-${index}`,
    name: `가상 만료 회원 ${index}`,
    endDate: today,
  })),
  pagination: { page: 1, pageSize: 20, hasMore: true },
}
async function session(page: Page, twoBranches = false) {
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
      role: 'branch_admin',
      version: 1,
    },
    dojos: [{ id: 'rouge-suwon', slug: 'suwon', name: '수원점' }],
    csrfToken: 'synthetic-csrf',
    expiresAt: '2026-10-08T00:00:00.000Z',
  }
  if (twoBranches) current.dojos.push({ id: 'rouge-gwangju', slug: 'gwangju', name: '광주점' })
  await page.route('**/api/admin/me', (route) => route.fulfill({ json: current }))
}
test('서버 한국 날짜·집계·포함 경계와 상세/연장 경로를 표시한다', async ({ page }, testInfo) => {
  await session(page)
  await page.route('**/dashboard?*', (route) =>
    route.fulfill({
      json: {
        ...empty,
        attendanceCount: 3,
        activeCount: 4,
        expiringCount: 2,
        members: [
          { id: 'today', name: '오늘회원', endDate: today },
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
  await expect(page.getByText('2026-10-07 · 한국 시간')).toBeVisible()
  await expect(page.locator('.page-heading .page-description')).toHaveCount(0)
  await expect(page.getByText('만료일 2026-10-07~2026-10-14 포함')).toBeVisible()
  const help = page
    .locator('details')
    .filter({ has: page.locator('summary', { hasText: '집계 기준' }) })
  const attendanceRule = help.getByText(
    '오늘 출석은 회원당 하루 한 건이며, 환불 후에도 기존 출석 기록을 포함합니다.',
  )
  await expect(attendanceRule).toBeHidden()
  await help.locator('summary').focus()
  await page.keyboard.press('Enter')
  await expect(attendanceRule).toBeVisible()
  await expect(help).toContainText('양끝 날짜를 포함합니다')
  await page.keyboard.press('Space')
  await expect(attendanceRule).toBeHidden()
  await expect(page.getByLabel('오늘 출석 인원')).toContainText('3명')
  await expect(page.getByLabel('이용 중 회원 수')).toContainText('4명')
  await expect(page.getByLabel('만료 예정 회원 수')).toContainText('2명')
  await expect(page.getByText('종료일 2026-10-07 · 오늘 만료')).toBeVisible()
  await expect(page.getByText('종료일 2026-10-14 · D-7')).toBeVisible()
  await expect(page.getByRole('link', { name: '오늘회원', exact: true })).toHaveAttribute(
    'href',
    '/admin/suwon/members/today',
  )
  await expect(page.getByRole('link', { name: /^회원권 연장 · 경계회원/ })).toHaveAttribute(
    'href',
    '/admin/suwon/members/boundary?purchase=1',
  )
  await expect(page.getByText('샘플 회원', { exact: true })).toHaveCount(0)
  for (const viewport of [
    { width: 1280, height: 900 },
    { width: 390, height: 844 },
    { width: 820, height: 1180 },
  ]) {
    await page.setViewportSize(viewport)
    for (const row of await page.locator('.member-summary').all()) {
      const name = await row.locator('a').nth(0).boundingBox()
      const renewal = await row.locator('a').nth(1).boundingBox()
      if (!name || !renewal) throw new Error('만료 회원의 상세/연장 링크가 표시되지 않았습니다')
      for (const target of [name, renewal]) {
        expect(target.width).toBeGreaterThanOrEqual(44)
        expect(target.height).toBeGreaterThanOrEqual(44)
      }
      const overlapX =
        Math.min(name.x + name.width, renewal.x + renewal.width) - Math.max(name.x, renewal.x)
      const overlapY =
        Math.min(name.y + name.height, renewal.y + renewal.height) - Math.max(name.y, renewal.y)
      expect(overlapX <= 0 || overlapY <= 0).toBe(true)
    }
    await help.locator('summary').click()
    await expect(attendanceRule).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await page.screenshot({
      path: testInfo.outputPath(`guidance-dashboard-${viewport.width}.png`),
      fullPage: true,
    })
    await help.locator('summary').click()
    await expect(attendanceRule).toBeHidden()
  }
})
test('전체 만료 수는 페이지에 따라 줄지 않고 이전 페이지로 돌아갈 수 있다', async ({ page }) => {
  await session(page)
  const requested: string[] = []
  await page.route('**/dashboard?*', (route) => {
    const selected = Number(new URL(route.request().url()).searchParams.get('page'))
    requested.push(String(selected))
    const members = Array.from({ length: selected === 1 ? 20 : 1 }, (_, index) => ({
      id: `${selected}-${index}`,
      name: `만료회원${selected}-${index}`,
      endDate: today,
    }))
    return route.fulfill({
      json: {
        ...empty,
        activeCount: 25,
        expiringCount: 21,
        members,
        pagination: { page: selected, pageSize: 20, hasMore: selected === 1 },
      },
    })
  })
  await page.goto('/admin/suwon')
  await expect(page.getByRole('link', { name: '만료회원1-0', exact: true })).toBeVisible()
  const initialRequests = requested.length
  await page.getByRole('button', { name: '다음 만료 페이지' }).click()
  await expect(page.getByRole('link', { name: '만료회원2-0', exact: true })).toBeVisible()
  await expect(page.getByLabel('만료 예정 회원 수')).toContainText('21명')
  await page.getByRole('button', { name: '이전 만료 페이지' }).click()
  await expect(page.getByRole('link', { name: '만료회원1-0', exact: true })).toBeVisible()
  expect(requested.slice(initialRequests)).toEqual(['2', '1'])
})

test('만료 페이지 조회 중 현재 URL·집계를 유지하고 완료 뒤 페이지와 브라우저 기록을 함께 복원한다', async ({
  page,
}) => {
  await session(page)
  let release: (() => void) | undefined
  const waiting = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route('**/dashboard?*', async (route) => {
    const selected = Number(new URL(route.request().url()).searchParams.get('page'))
    if (selected === 1) return route.fulfill({ json: firstExpiryPage })
    await waiting
    return route.fulfill({
      json: {
        ...firstExpiryPage,
        members: [{ id: 'synthetic-last-member', name: '가상 마지막 만료 회원', endDate: today }],
        pagination: { page: 2, pageSize: 20, hasMore: false },
      },
    })
  })
  try {
    await page.goto('/admin/suwon')
    await expect(page.getByRole('link', { name: '가상 만료 회원 0', exact: true })).toBeVisible()
    const request = page.waitForRequest('**/dashboard?page=2')
    await page.getByRole('button', { name: '다음 만료 페이지' }).click()
    await request
    await expect(page).toHaveURL(/\/admin\/suwon$/)
    await expect(page.getByLabel('만료 예정 회원 수')).toContainText('21명')
    await expect(page.getByRole('link', { name: '가상 만료 회원 0', exact: true })).toBeVisible()
    await expect(page.getByText('1 페이지', { exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: '다음 만료 페이지' })).toBeDisabled()
    await expect(page.getByRole('button', { name: '이전 만료 페이지' })).toBeDisabled()
    release?.()
    await expect(page).toHaveURL(/\/admin\/suwon\?page=2$/)
    await expect(page.getByText('2 페이지', { exact: true })).toBeVisible()
    await expect(
      page.getByRole('link', { name: '가상 마지막 만료 회원', exact: true }),
    ).toBeVisible()
    await expect(page.getByLabel('만료 예정 회원 수')).toContainText('21명')
    await page.goBack()
    await expect(page).toHaveURL(/\/admin\/suwon$/)
    await expect(page.getByText('1 페이지', { exact: true })).toBeVisible()
    await expect(page.getByRole('link', { name: '가상 만료 회원 0', exact: true })).toBeVisible()
    await page.goForward()
    await expect(page).toHaveURL(/\/admin\/suwon\?page=2$/)
    await expect(page.getByText('2 페이지', { exact: true })).toBeVisible()
    await expect(
      page.getByRole('link', { name: '가상 마지막 만료 회원', exact: true }),
    ).toBeVisible()
  } finally {
    release?.()
  }
})
test('DB 실패와 빈 목록을 구분하고 새로고침으로 회복한다', async ({ page }) => {
  await session(page)
  let failed = true
  await page.route('**/dashboard?*', (route) =>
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
test('연장 링크는 현재 회원을 다시 조회한 뒤 해당 회원 구매 폼을 연다', async ({ page }) => {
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
  await page.route('**/dashboard?*', (route) =>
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
  await page.route('**/products?*', (route) =>
    route.fulfill({
      json: {
        branchId: 'rouge-suwon',
        products: [],
        pagination: { page: 1, pageSize: 20, hasMore: false },
      },
    }),
  )
  await page.goto('/admin/suwon')
  await page.getByRole('link', { name: '회원권 연장 · 연장회원' }).click()
  await expect(page).toHaveURL(/members\/member\?purchase=1$/)
  await expect(page.getByRole('tab', { name: '회원권', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  )
  // 승인된 시안 3에서는 연장 링크가 현재 회원에 대한 구매 모달을 직접 연다.
  await expect(page.getByRole('dialog', { name: '회원권 추가 구매', exact: true })).toBeVisible()
  await expect(page.getByRole('region', { name: '회원권 구매', exact: true })).toBeVisible()
  await expect(page.getByRole('heading', { name: '회원권 추가 구매', exact: true })).toBeVisible()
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
  await page.route('**/api/admin/dojos/rouge-suwon/dashboard?*', async (route) => {
    if (!delayed) return route.fulfill({ json: { ...firstExpiryPage, attendanceCount: 1 } })
    await waiting
    await route.fulfill({ json: { ...empty, attendanceCount: 999 } }).catch(() => undefined)
    completed?.()
  })
  await page.route('**/api/admin/dojos/rouge-gwangju/dashboard?*', async (route) => {
    await nextBranch
    return route.fulfill({ json: { ...empty, branchId: 'rouge-gwangju', attendanceCount: 7 } })
  })
  await page.goto('/admin/suwon')
  await expect(page.getByLabel('오늘 출석 인원')).toContainText('1명')
  delayed = true
  const oldRequest = page.waitForRequest('**/api/admin/dojos/rouge-suwon/dashboard?*')
  await page.getByRole('button', { name: '다음 만료 페이지' }).click()
  await oldRequest
  await expect(page.getByLabel('오늘 출석 인원')).toContainText('1명')
  const nextRequest = page.waitForRequest('**/api/admin/dojos/rouge-gwangju/dashboard?*')
  await page.getByLabel('관리 지점').selectOption('gwangju')
  await nextRequest
  await expect(page.getByLabel('오늘 출석 인원')).toHaveCount(0)
  await expect(page.getByRole('link', { name: '가상 만료 회원 0', exact: true })).toHaveCount(0)
  releaseNextBranch?.()
  await expect(page.getByLabel('오늘 출석 인원')).toContainText('7명')
  release?.()
  await completion
  await expect(page.getByLabel('오늘 출석 인원')).toContainText('7명')
  await expect(page.getByText('999명')).toHaveCount(0)
  await expect(page.getByRole('link', { name: '출석 기록 확인' })).toHaveAttribute(
    'href',
    '/admin/gwangju/attendance',
  )
})

test('현재 권한 버전이 달라지면 세션을 갱신하고 이전 집계를 폐기한다', async ({ page }) => {
  await session(page)
  let denied = false
  await page.route('**/dashboard?*', (route) =>
    denied
      ? route.fulfill({ status: 409, json: { code: 'ADMIN_ACCESS_CHANGED' } })
      : route.fulfill({ json: { ...firstExpiryPage, attendanceCount: 9 } }),
  )
  await page.goto('/admin/suwon')
  await expect(page.getByLabel('오늘 출석 인원')).toContainText('9명')
  await page.route('**/api/admin/me', (route) =>
    route.fulfill({ status: 401, json: { code: 'UNAUTHORIZED' } }),
  )
  denied = true
  await page.getByRole('button', { name: '다음 만료 페이지' }).click()
  await expect(page.getByRole('heading', { name: '관리자 로그인' })).toBeVisible()
  await expect(page.getByLabel('오늘 출석 인원')).toHaveCount(0)
})
