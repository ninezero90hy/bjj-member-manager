import { test, expect, type Locator, type Page } from '@playwright/test'
import type { AdminSession } from '../../src/domain/admin.ts'
import {
  parseAttendanceRangeSearch,
  resolveAttendanceRange,
  type AttendanceRange,
  type AttendanceSummary,
} from '../../src/domain/adminAttendance.ts'
import {
  CALENDAR_ENTRIES,
  CALENDAR_MEMBERS,
  CALENDAR_RANGE,
  CALENDAR_TODAY,
  LONG_CALENDAR_RANGE,
  NOVEMBER_2025_DAYS,
} from '../../scripts/attendance-calendar-fixtures.ts'

type Requests = { all: string[]; summary: string[]; members: string[]; directory: string[] }
const emptyRequests = (): Requests => ({ all: [], summary: [], members: [], directory: [] })

function responseGate() {
  let release: (() => void) | undefined
  const promise = new Promise<void>((resolve) => {
    release = resolve
  })
  return { promise, resolve: () => release?.() }
}

async function session(page: Page, includeGwangju = false) {
  await page.clock.install({ time: new Date(`${CALENDAR_TODAY}T00:00:00.000Z`) })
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
  const currentSession: AdminSession = {
    admin: {
      id: 'synthetic-admin',
      name: '가상 관리자',
      email: 'attendance-calendar@example.test',
      role: 'branch_admin',
      version: 1,
    },
    dojos: [
      { id: 'rouge-suwon', slug: 'suwon', name: '수원점' },
      ...(includeGwangju ? [{ id: 'rouge-gwangju', slug: 'gwangju', name: '광주점' }] : []),
    ],
    csrfToken: 'synthetic-csrf',
    expiresAt: '2026-11-26T00:00:00.000Z',
  }
  await page.route('**/api/admin/me', (route) => route.fulfill({ json: currentSession }))
  return currentSession
}

function rangeResponse(url: URL, today = CALENDAR_TODAY): AttendanceRange {
  const range = resolveAttendanceRange(parseAttendanceRangeSearch(url.searchParams, today), today)
  return {
    branchId: 'rouge-suwon',
    today,
    ...range,
    entries: CALENDAR_ENTRIES.filter(
      (entry) => entry.attendanceDate >= range.startDate && entry.attendanceDate <= range.endDate,
    ),
  }
}

function summaryResponse(url: URL, today = CALENDAR_TODAY): AttendanceSummary {
  const range = rangeResponse(url, today)
  const members = CALENDAR_MEMBERS.flatMap((member) => {
    const entries = range.entries.filter((entry) => entry.memberId === member.id)
    if (entries.length === 0) return []
    return [
      {
        memberId: member.id,
        name: member.name,
        count: entries.length,
        lastAttendanceDate: entries[0].attendanceDate,
      },
    ]
  }).sort(
    (first, second) => second.count - first.count || first.memberId.localeCompare(second.memberId),
  )
  return {
    branchId: range.branchId,
    today,
    startDate: range.startDate,
    endDate: range.endDate,
    members,
    totalAttendances: range.entries.length,
  }
}

async function attendanceRoutes(page: Page, requests: Requests) {
  await page.route('**/api/admin/dojos/rouge-suwon/members?*', (route) => {
    requests.directory.push(new URL(route.request().url()).search)
    return route.fulfill({
      json: {
        branchId: 'rouge-suwon',
        today: CALENDAR_TODAY,
        environment: 'test',
        members: CALENDAR_MEMBERS,
      },
    })
  })
  await page.route('**/api/admin/dojos/rouge-suwon/attendances?*', (route) => {
    const url = new URL(route.request().url())
    requests.all.push(url.search)
    return route.fulfill({ json: rangeResponse(url) })
  })
  await page.route('**/api/admin/dojos/rouge-suwon/attendances/summary?*', (route) => {
    const url = new URL(route.request().url())
    requests.summary.push(url.search)
    return route.fulfill({ json: summaryResponse(url) })
  })
  await page.route('**/api/admin/dojos/rouge-suwon/members/*/attendances/range?*', (route) => {
    const url = new URL(route.request().url())
    const memberId = url.pathname.split('/')[6]
    requests.members.push(`${memberId}${url.search}`)
    const response = rangeResponse(url)
    return route.fulfill({
      json: {
        ...response,
        memberId,
        entries: response.entries.filter((entry) => entry.memberId === memberId),
      },
    })
  })
}

function attendancePanel(page: Page) {
  return page.getByRole('region', { name: '기간별 출석 기록', exact: true })
}

async function applyRange(panel: Locator, range = CALENDAR_RANGE) {
  await panel.getByLabel('시작일', { exact: true }).fill(range.startDate)
  await panel.getByLabel('종료일', { exact: true }).fill(range.endDate)
  await panel.getByRole('button', { name: '조회', exact: true }).click()
  await expect(panel).toHaveAttribute('aria-busy', 'false')
}

async function openCalendar(page: Page, requests = emptyRequests()) {
  await session(page)
  await attendanceRoutes(page, requests)
  await page.goto('/admin/suwon/attendance')
  const panel = attendancePanel(page)
  await expect(panel.getByLabel('시작일', { exact: true })).toHaveValue(CALENDAR_TODAY)
  await applyRange(panel)
  await expect(
    panel.getByRole('button', { name: '김민준 출석 기록 보기', exact: true }),
  ).toHaveCount(2)
  return panel
}

test('회원별 출석이 기본이며 직접 선택한 동명이인의 5·4회와 0회 회원을 구분한다', async ({
  page,
}) => {
  const requests = emptyRequests()
  const panel = await openCalendar(page, requests)
  const tabs = panel.getByRole('tablist', { name: '출석 보기', exact: true }).getByRole('tab')
  await expect(tabs).toHaveText(['회원별 출석', '전체 출석 기록'])
  await expect(tabs.first()).toHaveAttribute('aria-selected', 'true')
  await expect(
    panel.getByText('출석 기록을 확인할 회원을 선택해주세요.', { exact: true }),
  ).toBeVisible()
  expect(requests.members).toHaveLength(0)
  expect(requests.all).toHaveLength(0)
  const choices = panel.getByRole('button', { name: '김민준 출석 기록 보기', exact: true })
  await panel.getByLabel('회원 이름 검색', { exact: true }).fill('김민준')
  await expect(choices).toHaveCount(2)
  await expect(choices.first()).toHaveAccessibleDescription('5회')
  await expect(choices.nth(1)).toHaveAccessibleDescription('4회')
  await choices.first().focus()
  await choices.first().press('Enter')
  const detail = panel.getByRole('region', { name: '선택 회원 출석 기록', exact: true })
  await expect(choices.first()).toHaveAttribute('aria-pressed', 'true')
  await expect(choices.first()).toBeFocused()
  await expect(choices.first()).toHaveCSS('outline-style', 'solid')
  await expect(choices.locator('svg')).toHaveCount(0)
  await expect(detail).toContainText('기간 전체 총 5회')
  await expect(detail).toContainText('calendar-kim-five')
  await expect(detail).toContainText('5678')
  await expect(detail).toContainText('2026-10-01 ~ 2026-11-15')
  const month = detail.getByRole('combobox', { name: '출석 월', exact: true })
  await expect(month).toHaveValue('2026-11')
  const november = detail.getByRole('table', { name: '2026년 11월 출석 달력', exact: true })
  await expect(november.getByRole('columnheader')).toHaveText([
    '일',
    '월',
    '화',
    '수',
    '목',
    '금',
    '토',
  ])
  await expect(november.getByRole('cell', { name: /, 출석$/ })).toHaveCount(2)
  await expect(
    november.getByRole('cell', { name: '2026-11-16, 조회 기간 밖', exact: true }),
  ).toBeVisible()
  await month.selectOption('2026-10')
  await expect(detail.getByRole('cell', { name: /, 출석$/ })).toHaveCount(3)
  for (const date of ['2026-10-01', '2026-10-13', '2026-10-27'])
    await expect(detail.getByRole('cell', { name: `${date}, 출석`, exact: true })).toBeVisible()
  await detail.getByText('상세 기록 펼치기', { exact: true }).click()
  await expect(
    detail.getByRole('table', { name: '회원 기간 출석 기록', exact: true }).locator('tbody tr'),
  ).toHaveCount(5)
  await expect(detail.getByRole('cell', { name: '19:30:00', exact: true })).toHaveCount(5)
  await expect(detail.getByRole('cell', { name: '관리자', exact: true })).toHaveCount(2)
  await expect(
    detail.getByRole('cell', { name: '태블릿 이용이 어려워 관리자 등록', exact: true }),
  ).toHaveCount(2)
  await choices.nth(1).click()
  await expect(detail).toContainText('기간 전체 총 4회')
  await expect(detail).toContainText('calendar-kim-four')
  await expect(detail).not.toContainText('calendar-kim-five')
  await expect(detail.getByRole('cell', { name: '2026-11-14, 출석', exact: true })).toBeVisible()
  await expect(detail.getByRole('cell', { name: '2026-11-12, 출석', exact: true })).toHaveCount(0)
  await panel.getByLabel('회원 이름 검색', { exact: true }).fill('박서연')
  await panel.getByRole('button', { name: '박서연 출석 기록 보기', exact: true }).click()
  await expect(detail).toContainText('기간 전체 총 0회')
  await expect(detail.locator('.attendance-calendar-month-heading')).toContainText('0회')
  await expect(detail).toContainText('1003')
  await expect(detail.getByRole('cell', { name: /, 출석$/ })).toHaveCount(0)
  await panel.getByLabel('회원 이름 검색', { exact: true }).fill('없는회원')
  await expect(panel.getByText('검색 결과가 없습니다.', { exact: true })).toBeVisible()
  await expect(panel.getByText('기간 전체 총 0회', { exact: true })).toHaveCount(0)
})

test('긴 기간 395회와 2025년 11월 16일을 월 직접 선택으로 읽고 추가 조회하지 않는다', async ({
  page,
}, testInfo) => {
  const requests = emptyRequests()
  const panel = await openCalendar(page, requests)
  await applyRange(panel, LONG_CALENDAR_RANGE)
  await panel.getByRole('button', { name: '이하늘 출석 기록 보기', exact: true }).click()
  const detail = panel.getByRole('region', { name: '선택 회원 출석 기록', exact: true })
  await expect(detail).toContainText('기간 전체 총 395회')
  const month = detail.getByRole('combobox', { name: '출석 월', exact: true })
  await expect(month).toHaveValue('2026-11')
  await expect(month.locator('option')).toHaveCount(24)
  await expect(month.locator('option').first()).toHaveAttribute('value', '2026-11')
  const requestCount = requests.members.length
  await month.focus()
  await month.selectOption('2025-11')
  await expect(month).toBeFocused()
  await expect(detail.locator('.attendance-calendar-month-heading')).toContainText('16회')
  await expect(detail).toContainText('기간 전체 총 395회')
  await expect(detail).toContainText('2024-12-01 ~ 2026-11-25')
  const cells = detail
    .getByRole('table', { name: '2025년 11월 출석 달력', exact: true })
    .locator('tbody td')
  await expect(cells).toHaveCount(42)
  await expect(cells.first()).toHaveAttribute('aria-hidden', 'true')
  await expect(cells.last()).toHaveAttribute('aria-hidden', 'true')
  await expect(cells.first()).toHaveCSS('border-top-width', '1px')
  await expect(cells.last()).toHaveCSS('border-bottom-style', 'solid')
  const attended = detail.getByRole('cell', { name: /, 출석$/ })
  await expect(attended).toHaveCount(16)
  expect(
    await attended.evaluateAll((cells) => cells.map((cell) => cell.getAttribute('aria-label'))),
  ).toEqual(NOVEMBER_2025_DAYS.map((day) => `2025-11-${String(day).padStart(2, '0')}, 출석`))
  await page.screenshot({ path: testInfo.outputPath('calendar-395-desktop.png'), fullPage: true })
  await month.pressSequentially('2024')
  await expect(month).toHaveValue('2024-12')
  await expect(detail.locator('.attendance-calendar-month-heading')).toContainText('17회')
  await expect(detail).toContainText('기간 전체 총 395회')
  expect(requests.members).toHaveLength(requestCount)
})

for (const width of [320, 390, 1280]) {
  test(`${width}px에서 기간 필터·일곱 달력 열·44px 회원 행과 기간 적용을 확인한다`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width, height: width === 1280 ? 900 : 844 })
    const requests = emptyRequests()
    const panel = await openCalendar(page, requests)
    const choice = panel.getByRole('button', { name: '김민준 출석 기록 보기', exact: true }).first()
    await choice.click()
    const detail = panel.getByRole('region', { name: '선택 회원 출석 기록', exact: true })
    await expect(detail).toContainText('기간 전체 총 5회')
    const rowBox = await choice.boundingBox()
    expect(rowBox?.height).toBe(44)
    const memberLink = await detail.getByRole('link', { name: '김민준', exact: true }).boundingBox()
    expect(memberLink?.width).toBeGreaterThanOrEqual(44)
    expect(memberLink?.height).toBeGreaterThanOrEqual(44)
    const detailBox = await detail.boundingBox()
    if (width <= 390) {
      const rowBottom = (rowBox?.y ?? 0) + (rowBox?.height ?? 0)
      expect(detailBox?.y).toBeGreaterThanOrEqual(rowBottom)
      expect(detailBox?.y).toBeLessThanOrEqual(rowBottom + 24)
      const nextRow = await panel
        .getByRole('button', { name: '김민준 출석 기록 보기', exact: true })
        .nth(1)
        .boundingBox()
      expect(nextRow?.y).toBeGreaterThanOrEqual((detailBox?.y ?? 0) + (detailBox?.height ?? 0))
    }
    if (width === 1280)
      expect(detailBox?.x).toBeGreaterThanOrEqual((rowBox?.x ?? 0) + (rowBox?.width ?? 0))
    const measurements = await page.evaluate(() => {
      const root = document.documentElement
      const filter = document.querySelector('.attendance-range-filter')
      if (!(filter instanceof HTMLElement)) throw new Error('기간 필터를 찾을 수 없습니다.')
      return {
        viewport: innerWidth,
        page: { client: root.clientWidth, scroll: root.scrollWidth },
        filter: { client: filter.clientWidth, scroll: filter.scrollWidth },
      }
    })
    expect(measurements.page.scroll).toBeLessThanOrEqual(measurements.page.client)
    expect(measurements.filter.scroll).toBeLessThanOrEqual(measurements.filter.client)
    for (const control of [
      panel.getByRole('combobox', { name: '조회 기간', exact: true }),
      panel.getByLabel('시작일', { exact: true }),
      panel.getByLabel('종료일', { exact: true }),
      panel.getByRole('button', { name: '조회', exact: true }),
    ]) {
      await expect(control).toBeVisible()
      const box = await control.boundingBox()
      expect(box?.x).toBeGreaterThanOrEqual(0)
      expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(width)
    }
    const headers = detail.getByRole('columnheader')
    await expect(headers).toHaveCount(7)
    const lastHeader = await headers.last().boundingBox()
    expect((lastHeader?.x ?? 0) + (lastHeader?.width ?? 0)).toBeLessThanOrEqual(width)
    await testInfo.attach(`calendar-widths-${width}.json`, {
      body: JSON.stringify(measurements, null, 2),
      contentType: 'application/json',
    })
    await page.screenshot({
      path: testInfo.outputPath(`calendar-${width}-after.png`),
      fullPage: true,
    })
    const summaryRequests = requests.summary.length
    await panel.getByLabel('시작일', { exact: true }).fill('2026-11-01')
    await panel.getByLabel('종료일', { exact: true }).fill('2026-11-15')
    await expect(detail).toContainText('기간 전체 총 5회')
    await expect(detail).toContainText('2026-10-01 ~ 2026-11-15')
    expect(requests.summary).toHaveLength(summaryRequests)
    await panel.getByLabel('종료일', { exact: true }).focus()
    for (let segment = 0; segment < 4; segment += 1) {
      if (
        await panel
          .getByRole('button', { name: '조회', exact: true })
          .evaluate((button) => button === document.activeElement)
      )
        break
      await page.keyboard.press('Tab')
    }
    await expect(panel.getByRole('button', { name: '조회', exact: true })).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(choice).toHaveAttribute('aria-pressed', 'true')
    await expect(detail).toContainText('기간 전체 총 2회')
    await expect(detail).toContainText('2026-11-01 ~ 2026-11-15')
    await panel.getByRole('tab', { name: '전체 출석 기록', exact: true }).click()
    await expect(
      panel.getByRole('tabpanel', { name: '전체 출석 기록', exact: true }).locator('tbody tr'),
    ).toHaveCount(11)
    expect(requests.all.at(-1)).toBe('?startDate=2026-11-01&endDate=2026-11-15')
    await panel.getByRole('tab', { name: '회원별 출석', exact: true }).click()
    await expect(detail).toContainText('기간 전체 총 2회')
    await expect(choice).toHaveAttribute('aria-pressed', 'true')
  })
}

test('회원 변경 뒤 늦은 상세는 새 선택을 덮어쓰지 않으며 실패·재시도에 0회를 표시하지 않는다', async ({
  page,
}) => {
  const panel = await openCalendar(page)
  const gate = responseGate()
  const started = responseGate()
  const finished = responseGate()
  await page.route('**/members/calendar-kim-four/attendances/range?*', async (route) => {
    started.resolve()
    await gate.promise
    const result = rangeResponse(new URL(route.request().url()))
    await route
      .fulfill({
        json: {
          ...result,
          memberId: 'calendar-kim-four',
          entries: result.entries.filter((entry) => entry.memberId === 'calendar-kim-four'),
        },
      })
      .catch(() => undefined)
    finished.resolve()
  })
  const choices = panel.getByRole('button', { name: '김민준 출석 기록 보기', exact: true })
  await choices.nth(1).click()
  await started.promise
  await choices.first().click()
  const detail = panel.getByRole('region', { name: '선택 회원 출석 기록', exact: true })
  await expect(detail).toContainText('기간 전체 총 5회')
  gate.resolve()
  await finished.promise
  await expect(detail).toContainText('calendar-kim-five')
  await expect(detail).not.toContainText('calendar-kim-four')
  await page.route('**/members/calendar-kim-four/attendances/range?*', (route) =>
    route.fulfill({ status: 503, json: { code: 'DATABASE_UNAVAILABLE' } }),
  )
  await choices.nth(1).click()
  await expect(detail.getByRole('alert')).toContainText('불러오지 못했습니다')
  await expect(detail.getByText(/기간 전체 총/)).toHaveCount(0)
  await page.unroute('**/members/calendar-kim-four/attendances/range?*')
  await detail.getByRole('button', { name: '출석 기록 다시 불러오기', exact: true }).click()
  await expect(detail).toContainText('기간 전체 총 4회')
})

test('회원 목록·기간 집계 실패를 0회로 표시하지 않고 명시적으로 재시도한다', async ({ page }) => {
  const panel = await openCalendar(page)
  await page.route('**/api/admin/dojos/rouge-suwon/members?*', (route) =>
    route.fulfill({ status: 503, json: { code: 'DATABASE_UNAVAILABLE' } }),
  )
  await panel.getByRole('button', { name: '조회', exact: true }).click()
  await expect(panel.getByRole('alert')).toContainText('회원 목록')
  await expect(panel.getByRole('button', { name: /출석 기록 보기$/ })).toHaveCount(0)
  await expect(panel.getByText(/기간 전체 총 0회/)).toHaveCount(0)
  await page.unroute('**/api/admin/dojos/rouge-suwon/members?*')
  await page.route('**/api/admin/dojos/rouge-suwon/members?*', (route) =>
    route.fulfill({
      json: {
        branchId: 'rouge-suwon',
        today: CALENDAR_TODAY,
        environment: 'test',
        members: CALENDAR_MEMBERS,
      },
    }),
  )
  await panel.getByRole('button', { name: '회원 목록 다시 불러오기', exact: true }).click()
  await expect(
    panel.getByRole('button', { name: '박서연 출석 기록 보기', exact: true }),
  ).toBeVisible()
  await page.route('**/api/admin/dojos/rouge-suwon/attendances/summary?*', (route) =>
    route.fulfill({ status: 503, json: { code: 'DATABASE_UNAVAILABLE' } }),
  )
  await panel.getByRole('button', { name: '조회', exact: true }).click()
  await expect(panel.getByRole('alert')).toContainText('불러오지 못했습니다')
  await expect(panel.getByText(/기간 전체 총 0회/)).toHaveCount(0)
  await expect(panel.getByRole('button', { name: /출석 기록 보기$/ })).toHaveCount(0)
  await page.unroute('**/api/admin/dojos/rouge-suwon/attendances/summary?*')
  await page.route('**/api/admin/dojos/rouge-suwon/attendances/summary?*', (route) =>
    route.fulfill({ json: summaryResponse(new URL(route.request().url())) }),
  )
  await panel.getByRole('button', { name: '조회', exact: true }).click()
  await expect(
    panel.getByRole('button', { name: '김민준 출석 기록 보기', exact: true }),
  ).toHaveCount(2)
})

test('상세와 집계 횟수가 다르면 같은 확정 기간으로 집계를 다시 맞춘다', async ({ page }) => {
  const requests = emptyRequests()
  const panel = await openCalendar(page, requests)
  let changed = false
  await page.route('**/api/admin/dojos/rouge-suwon/attendances/summary?*', (route) => {
    const url = new URL(route.request().url())
    requests.summary.push(url.search)
    const summary = summaryResponse(url)
    if (!changed) return route.fulfill({ json: summary })
    return route.fulfill({
      json: {
        ...summary,
        totalAttendances: summary.totalAttendances + 1,
        members: summary.members.map((member) =>
          member.memberId === 'calendar-kim-five'
            ? { ...member, count: 6, lastAttendanceDate: '2026-11-13' }
            : member,
        ),
      },
    })
  })
  await page.route('**/members/calendar-kim-five/attendances/range?*', (route) => {
    changed = true
    const range = rangeResponse(new URL(route.request().url()))
    const entries = range.entries.filter((entry) => entry.memberId === 'calendar-kim-five')
    return route.fulfill({
      json: {
        ...range,
        memberId: 'calendar-kim-five',
        entries: [
          {
            ...entries[0],
            id: 'new-attendance',
            attendanceDate: '2026-11-13',
            checkedInAt: '2026-11-13T10:30:00.000Z',
          },
          ...entries,
        ],
      },
    })
  })
  await panel.getByRole('button', { name: '김민준 출석 기록 보기', exact: true }).first().click()
  const detail = panel.getByRole('region', { name: '선택 회원 출석 기록', exact: true })
  await expect(detail).toContainText('기간 전체 총 6회')
  await expect.poll(() => requests.summary.at(-1)).toBe('?startDate=2026-10-01&endDate=2026-11-15')
  await expect(
    panel.getByRole('button', { name: '김민준 출석 기록 보기', exact: true }).first(),
  ).toContainText('6회')
  await expect(detail.getByRole('cell', { name: /, 출석$/ })).toHaveCount(3)
})

for (const change of ['branch', 'permission'] as const) {
  test(`${change} 변경 뒤 늦은 회원 상세와 이전 지점 선택을 제거한다`, async ({ page }) => {
    const currentSession = await session(page, true)
    await attendanceRoutes(page, emptyRequests())
    await page.route('**/api/admin/dojos/rouge-gwangju/dashboard', (route) =>
      route.fulfill({
        json: {
          branchId: 'rouge-gwangju',
          today: CALENDAR_TODAY,
          expiryThrough: '2026-12-02',
          attendanceCount: 0,
          activeCount: 0,
          expiringCount: 0,
          members: [],
        },
      }),
    )
    await page.route('**/api/admin/dojos/rouge-gwangju/attendances/summary?*', (route) =>
      route.fulfill({
        json: {
          branchId: 'rouge-gwangju',
          today: CALENDAR_TODAY,
          ...resolveAttendanceRange(
            parseAttendanceRangeSearch(new URL(route.request().url()).searchParams, CALENDAR_TODAY),
            CALENDAR_TODAY,
          ),
          members: [],
          totalAttendances: 0,
        },
      }),
    )
    await page.route('**/api/admin/dojos/rouge-gwangju/members?*', (route) =>
      route.fulfill({
        json: {
          branchId: 'rouge-gwangju',
          today: CALENDAR_TODAY,
          environment: 'test',
          members: [],
        },
      }),
    )
    await page.goto('/admin/suwon/attendance')
    const panel = attendancePanel(page)
    await expect(panel.getByLabel('시작일', { exact: true })).toHaveValue(CALENDAR_TODAY)
    await applyRange(panel)
    const gate = responseGate()
    const started = responseGate()
    const finished = responseGate()
    await page.route('**/members/calendar-kim-five/attendances/range?*', async (route) => {
      started.resolve()
      await gate.promise
      const range = rangeResponse(new URL(route.request().url()))
      await route
        .fulfill({
          json: {
            ...range,
            memberId: 'calendar-kim-five',
            entries: range.entries.filter((entry) => entry.memberId === 'calendar-kim-five'),
          },
        })
        .catch(() => undefined)
      finished.resolve()
    })
    await panel.getByRole('button', { name: '김민준 출석 기록 보기', exact: true }).first().click()
    await started.promise
    if (change === 'branch') {
      await page.getByLabel('관리 지점', { exact: true }).selectOption('gwangju')
    }
    if (change === 'permission') {
      await page.route('**/api/admin/me', (route) =>
        route.fulfill({
          json: {
            ...currentSession,
            admin: { ...currentSession.admin, version: 2 },
            dojos: [{ id: 'rouge-gwangju', slug: 'gwangju', name: '광주점' }],
          },
        }),
      )
      await page.route('**/members/calendar-kim-four/attendances/range?*', (route) =>
        route.fulfill({
          status: 403,
          json: {
            code: 'BRANCH_FORBIDDEN',
            message: '이 지점의 관리 권한이 없습니다.',
          },
        }),
      )
      await panel.getByRole('button', { name: '김민준 출석 기록 보기', exact: true }).nth(1).click()
      await expect(
        page.getByRole('heading', { name: '이 지점에 접근할 수 없습니다', exact: true }),
      ).toBeVisible()
      await page.getByRole('link', { name: '광주점 열기', exact: true }).click()
    }
    await expect(page).toHaveURL(/\/admin\/gwangju/)
    await page.getByRole('link', { name: '출석 기록', exact: true }).click()
    await expect(
      attendancePanel(page).getByText('검색 결과가 없습니다.', { exact: true }),
    ).toBeVisible()
    gate.resolve()
    await finished.promise
    await expect(
      page.getByRole('button', { name: '김민준 출석 기록 보기', exact: true }),
    ).toHaveCount(0)
    await expect(
      page.getByRole('region', { name: '선택 회원 출석 기록', exact: true }),
    ).toHaveCount(0)
  })
}

test('기간 조회 중 탭 이동을 막고 서버 자정 이후에도 확정된 기간을 공유한다', async ({ page }) => {
  const requests = emptyRequests()
  const panel = await openCalendar(page, requests)
  const gate = responseGate()
  const started = responseGate()
  await page.route('**/attendances/summary?period=1m', async (route) => {
    started.resolve()
    await gate.promise
    return route.fulfill({ json: summaryResponse(new URL(route.request().url()), '2026-11-26') })
  })
  await panel.getByRole('combobox', { name: '조회 기간', exact: true }).selectOption('1m')
  const apply = panel.getByRole('button', { name: '조회', exact: true })
  await apply.click()
  await started.promise
  const members = panel.getByRole('tab', { name: '회원별 출석' })
  const all = panel.getByRole('tab', { name: '전체 출석 기록' })
  await expect(apply).toBeDisabled()
  await expect(all).toBeDisabled()
  await members.focus()
  await members.press('ArrowRight')
  await expect(members).toBeFocused()
  await expect(members).toHaveAttribute('aria-selected', 'true')
  expect(requests.all).toHaveLength(0)
  gate.resolve()
  await expect(panel.getByLabel('종료일', { exact: true })).toHaveValue('2026-11-26')
  await members.press('ArrowRight')
  await expect(all).toBeFocused()
  await expect(panel).toHaveAttribute('aria-busy', 'false')
  expect(requests.all.at(-1)).toBe('?startDate=2026-10-26&endDate=2026-11-26')
})

test('재조회 실패 뒤 탭을 왕복해도 마지막 성공 기간과 새 날짜 초안을 구분한다', async ({
  page,
}) => {
  const requests = emptyRequests()
  const panel = await openCalendar(page, requests)
  await page.route('**/attendances/summary?period=3m', (route) =>
    route.fulfill({ status: 503, json: { code: 'DATABASE_UNAVAILABLE' } }),
  )
  await panel.getByRole('combobox', { name: '조회 기간', exact: true }).selectOption('3m')
  await panel.getByRole('button', { name: '조회', exact: true }).click()
  await expect(panel.getByRole('alert')).toContainText('불러오지 못했습니다')
  const start = panel.getByLabel('시작일', { exact: true })
  const end = panel.getByLabel('종료일', { exact: true })
  await start.fill('2026-09-20')
  await end.fill('2026-09-30')
  const expected = `?startDate=${CALENDAR_RANGE.startDate}&endDate=${CALENDAR_RANGE.endDate}`
  await panel.getByRole('tab', { name: '전체 출석 기록' }).click()
  await expect(panel).toHaveAttribute('aria-busy', 'false')
  expect(requests.all.at(-1)).toBe(expected)
  await panel.getByRole('tab', { name: '회원별 출석' }).click()
  await expect(panel).toHaveAttribute('aria-busy', 'false')
  expect(requests.summary.at(-1)).toBe(expected)
  await expect(start).toHaveValue('2026-09-20')
  await expect(end).toHaveValue('2026-09-30')
})
