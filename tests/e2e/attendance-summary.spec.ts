import { test, expect, type Locator, type Page } from '@playwright/test'
import { contrastRatio } from './colorContrast.js'
import type { AttendanceMembersResult } from '../../src/domain/attendanceMembers.ts'
import type { AdminSession } from '../../src/domain/admin.ts'
import {
  parseAttendanceRangeSearch,
  resolveAttendanceRange,
  type AttendanceRange,
  type AttendanceMemberRange,
} from '../../src/domain/adminAttendance.ts'
import {
  CALENDAR_ENTRIES,
  CALENDAR_MEMBERS,
  CALENDAR_RANGE,
  CALENDAR_TODAY,
  LONG_CALENDAR_RANGE,
  NOVEMBER_2025_DAYS,
} from '../../scripts/attendance-calendar-fixtures.ts'

type Requests = {
  all: string[]
  list: string[]
  members: string[]
  directory: string[]
  profiles: string[]
}
const emptyRequests = (): Requests => ({
  all: [],
  list: [],
  members: [],
  directory: [],
  profiles: [],
})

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

function membersResponse(
  url: URL,
  today = CALENDAR_TODAY,
  firstExpiry = '2026-11-24',
): AttendanceMembersResult {
  const rangeUrl = new URL(url)
  rangeUrl.searchParams.delete('q')
  rangeUrl.searchParams.delete('includeExpired')
  rangeUrl.searchParams.delete('selectedMemberId')
  const range = rangeResponse(rangeUrl, today)
  const q = url.searchParams.get('q') ?? ''
  const includeExpired = url.searchParams.get('includeExpired') !== 'false'
  const selectedMemberId = url.searchParams.get('selectedMemberId')
  const firstExpired = today > firstExpiry
  const members = CALENDAR_MEMBERS.flatMap((member) => {
    const expired = member.id === 'calendar-kim-five' && firstExpired
    if (!member.name.includes(q) || (!includeExpired && expired)) return []
    return [
      {
        memberId: member.id,
        name: member.name,
        phoneLast4: member.phone.slice(-4),
        count: range.entries.filter((entry) => entry.memberId === member.id).length,
        expired,
      },
    ]
  })
  return {
    branchId: range.branchId,
    today,
    startDate: range.startDate,
    endDate: range.endDate,
    q,
    includeExpired,
    ...(selectedMemberId === null
      ? {}
      : {
          excludedSelectedMemberId:
            !includeExpired && selectedMemberId === 'calendar-kim-five' && firstExpired
              ? selectedMemberId
              : null,
        }),
    members,
  }
}

function queryConditions(search: string) {
  return Object.fromEntries(new URLSearchParams(search))
}

async function attendanceRoutes(page: Page, requests: Requests) {
  page.on('request', (request) => {
    const url = new URL(request.url())
    if (/^\/api\/admin\/dojos\/rouge-suwon\/members\/[^/]+$/.test(url.pathname))
      requests.profiles.push(url.pathname)
  })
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
  await page.route('**/api/admin/dojos/rouge-suwon/attendances/members?*', (route) => {
    const url = new URL(route.request().url())
    requests.list.push(url.search)
    return route.fulfill({ json: membersResponse(url) })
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

for (const width of [1280, 390]) {
  test(`${width}px 상품 필터는 오버레이 초안을 조회 시 적용한다`, async ({ page }) => {
    const requests = emptyRequests()
    let rejectProducts = false
    await session(page)
    await attendanceRoutes(page, requests)
    await page.setViewportSize({ width, height: 900 })
    await page.route('**/api/admin/dojos/rouge-suwon/products', (route) =>
      route.fulfill({
        json: {
          branchId: 'rouge-suwon',
          products: [
            {
              id: 'month-three',
              branchId: 'rouge-suwon',
              name: '가상 주3 상품',
              type: 'months',
              durationMonths: 3,
              weeklyAttendanceDays: 3,
              isActive: true,
              version: 1,
              salesTerms: '',
            },
            {
              id: 'session-ten',
              branchId: 'rouge-suwon',
              name: '가상 10회 상품',
              type: 'sessions',
              totalSessions: 10,
              isActive: false,
              version: 1,
              salesTerms: '',
            },
          ],
        },
      }),
    )
    await page.route('**/api/admin/dojos/rouge-suwon/attendances/members?*', (route) => {
      const url = new URL(route.request().url())
      const productIds = url.searchParams.get('productIds')
      if (!productIds) return route.fallback()
      requests.list.push(url.search)
      if (rejectProducts)
        return route.fulfill({ status: 400, json: { code: 'INVALID_ATTENDANCE_PRODUCT' } })
      url.searchParams.delete('productIds')
      const response = membersResponse(url)
      return route.fulfill({
        json: {
          ...response,
          productIds: productIds.split(','),
          members: response.members.slice(0, 1).map((member) => ({
            ...member,
            contract: { type: 'months', weeklyAttendanceDays: 3 },
          })),
        },
      })
    })
    await page.goto('/admin/suwon/attendance')
    const panel = attendancePanel(page)
    const heading = panel.getByRole('heading', { name: '회원별 출석 목록', exact: true })
    await expect(heading).toBeVisible()
    const queryCount = requests.list.length
    const before = await heading.boundingBox()
    const form = panel.locator('form.attendance-range-filter')
    const field = panel.getByRole('button', { name: '회원권 상품, 전체', exact: true })
    const fieldBounds = await field.boundingBox()
    const formBounds = await form.boundingBox()
    if (!before || !fieldBounds || !formBounds) throw new Error('상품 필터 배치 좌표가 없습니다.')
    expect(before.y - (formBounds.y + formBounds.height)).toBeCloseTo(24, 1)
    await field.click()
    const dropdown = panel.locator('.attendance-product-popover')
    const list = panel.getByRole('listbox', { name: '회원권 상품 목록' })
    await expect(list).toHaveAttribute('aria-multiselectable', 'true')
    await expect(dropdown).toHaveCSS('background-color', 'rgb(255, 255, 255)')
    const overlay = await dropdown.boundingBox()
    if (!overlay) throw new Error('상품 패널 좌표가 없습니다.')
    expect(overlay.x).toBeCloseTo(fieldBounds.x, 1)
    expect(overlay.width).toBeCloseTo(fieldBounds.width, 1)
    expect(overlay.y - (fieldBounds.y + fieldBounds.height)).toBeCloseTo(4, 1)
    expect((await heading.boundingBox())?.y).toBeCloseTo(before.y, 1)
    const search = panel.getByRole('searchbox', { name: '상품명 검색', exact: true })
    await search.press('ArrowDown')
    const first = list.getByRole('option', { name: '가상 주3 상품', exact: true })
    await expect(first).toBeFocused()
    await first.press('Space')
    await expect(first).toHaveAttribute('aria-selected', 'true')
    await search.fill('10회')
    await expect(first).toHaveCount(0)
    await list.getByRole('option', { name: /가상 10회 상품.*판매 중지/ }).click()
    await search.press('Escape')
    const summary = panel.getByRole('button', { name: '회원권 상품, 가상 주3 상품 외 1개 선택됨' })
    await expect(summary).toBeFocused()
    expect((await heading.boundingBox())?.y).toBeCloseTo(before.y, 1)
    expect(requests.list.length).toBe(queryCount)
    await panel.getByRole('button', { name: '조회', exact: true }).click()
    await expect(panel.getByText('개월권 주3', { exact: true })).toBeVisible()
    const applied = new URLSearchParams(requests.list.at(-1))
    expect(applied.getAll('productIds')).toEqual(['month-three,session-ten'])
    expect(applied.has('revision')).toBe(false)
    const row = panel
      .locator('.attendance-calendar-member-choice')
      .filter({ hasText: '개월권 주3' })
    expect((await row.boundingBox())?.height).toBe(44)
    rejectProducts = true
    await panel.getByRole('button', { name: '조회', exact: true }).click()
    await expect(panel.getByRole('alert')).toContainText(
      '이 지점의 회원권 상품 조회 조건을 확인해주세요.',
    )
    await expect(row).toBeVisible()
  })
}

test('달력 월 전환과 상세 토글은 요청 없이 D1 색과 기간을 유지한다', async ({ page }, info) => {
  const requests = emptyRequests()
  const apiRequests: string[] = []
  page.on('request', (request) => {
    const url = new URL(request.url())
    if (url.pathname.startsWith('/api/')) apiRequests.push(`${request.method()} ${url.pathname}`)
  })
  const panel = await openCalendar(page, requests)
  await panel.getByRole('button', { name: '김민준 출석 기록 보기', exact: true }).first().click()
  const detail = panel.getByRole('region', { name: '선택 회원 출석 기록', exact: true })
  await expect(detail).toContainText('기간 전체 총 5회')
  const month = detail.getByRole('combobox', { name: '출석 월', exact: true })
  const beforeURL = page.url()
  const beforeRequests = [...apiRequests]
  await month.focus()
  await month.selectOption('2026-10')
  await expect(detail.locator('.attendance-calendar-month-heading')).toContainText('3회')
  const records = detail.getByText('상세 기록 펼치기', { exact: true })
  await records.focus()
  await page.keyboard.press('Enter')
  await expect(
    detail.getByRole('table', { name: '회원 기간 출석 기록', exact: true }),
  ).toBeVisible()
  await page.keyboard.press('Enter')
  await expect(detail.getByRole('table', { name: '회원 기간 출석 기록', exact: true })).toBeHidden()
  expect(page.url()).toBe(beforeURL)
  expect(apiRequests).toEqual(beforeRequests)
  await expect(detail).toContainText('기간 전체 총 5회')

  const colors = await detail.evaluate((element) => {
    const count = element.querySelector('.attendance-calendar-month-heading > span')
    const attended = element.querySelector('.attendance-calendar-attended')
    if (!(count instanceof HTMLElement) || !(attended instanceof HTMLElement))
      throw new Error('달력 색상 관측 대상을 찾지 못했습니다.')
    let background: HTMLElement | null = count.parentElement
    while (background && getComputedStyle(background).backgroundColor === 'rgba(0, 0, 0, 0)')
      background = background.parentElement
    if (!background) throw new Error('달력 배경을 찾지 못했습니다.')
    return {
      count: getComputedStyle(count).color,
      circle: getComputedStyle(attended).backgroundColor,
      date: getComputedStyle(attended).color,
      background: getComputedStyle(background).backgroundColor,
    }
  })
  await info.attach('calendar-colors', {
    body: JSON.stringify(colors),
    contentType: 'application/json',
  })
  expect(colors.count).toBe('rgb(0, 94, 235)')
  expect(colors.circle).toBe(colors.count)
  expect(contrastRatio(colors.count, colors.background)).toBeGreaterThanOrEqual(4.5)
  expect(contrastRatio(colors.circle, colors.background)).toBeGreaterThanOrEqual(3)
  expect(contrastRatio(colors.date, colors.circle)).toBeGreaterThanOrEqual(4.5)
  for (const width of [320, 390, 1280]) {
    await page.setViewportSize({ width, height: width === 1280 ? 900 : 844 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await detail.screenshot({ path: info.outputPath(`calendar-${width}.png`) })
  }
  await panel.getByLabel('이름', { exact: true }).fill('박서연')
  await panel.getByRole('button', { name: '조회', exact: true }).click()
  await panel.getByRole('button', { name: '박서연 출석 기록 보기', exact: true }).click()
  await expect(detail.locator('.attendance-calendar-month-heading > span')).toHaveText('0회')
  await expect(detail.locator('.attendance-calendar-month-heading > span')).toHaveCSS(
    'color',
    colors.count,
  )
})

test('회원별 출석이 기본이며 직접 선택한 동명이인의 5·4회와 0회 회원을 구분한다', async ({
  page,
}) => {
  const requests = emptyRequests()
  const panel = await openCalendar(page, requests)
  await expect(panel.getByRole('tablist', { name: '출석 보기', exact: true })).toHaveCount(0)
  await expect(panel.getByRole('link', { name: '전체 출석 기록', exact: true })).toHaveCount(0)
  await expect(
    panel.getByText('출석 기록을 확인할 회원을 선택해주세요.', { exact: true }),
  ).toBeVisible()
  expect(requests.members).toHaveLength(0)
  expect(requests.all).toHaveLength(0)
  const choices = panel.getByRole('button', { name: '김민준 출석 기록 보기', exact: true })
  await panel.getByLabel('이름', { exact: true }).fill('김민준')
  await panel.getByRole('button', { name: '조회', exact: true }).click()
  await expect(panel).toHaveAttribute('aria-busy', 'false')
  await expect(choices).toHaveCount(2)
  await expect(choices.first()).toHaveAccessibleDescription('5회 만료')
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
  await panel.getByLabel('이름', { exact: true }).fill('박서연')
  await panel.getByRole('button', { name: '조회', exact: true }).click()
  await panel.getByRole('button', { name: '박서연 출석 기록 보기', exact: true }).click()
  await expect(detail).toContainText('기간 전체 총 0회')
  await expect(detail.locator('.attendance-calendar-month-heading')).toContainText('0회')
  await expect(detail).toContainText('1003')
  await expect(detail.getByRole('cell', { name: /, 출석$/ })).toHaveCount(0)
  await panel.getByLabel('이름', { exact: true }).fill('없는회원')
  await panel.getByRole('button', { name: '조회', exact: true }).click()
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

for (const width of [320, 390, 1280, 1440]) {
  test(`${width}px에서 기간 필터·일곱 달력 열·44px 회원 행과 기간 적용을 확인한다`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width, height: width >= 1280 ? 900 : 844 })
    const requests = emptyRequests()
    const panel = await openCalendar(page, requests)
    const prompt = panel.getByText('출석 기록을 확인할 회원을 선택해주세요.', { exact: true })
    await expect(prompt).toHaveCSS('font-size', '14px')
    await expect(prompt).toHaveCSS('line-height', '20px')
    const labelMetrics = []
    for (const field of [
      panel.getByRole('combobox', { name: '조회 기간', exact: true }),
      panel.getByLabel('시작일', { exact: true }),
      panel.getByLabel('종료일', { exact: true }),
      panel.getByLabel('이름', { exact: true }),
    ]) {
      labelMetrics.push(
        await field.evaluate((element) => {
          const label = element.closest('label')
          if (!label) throw new Error('출석 필터 라벨을 찾을 수 없습니다.')
          const style = getComputedStyle(label)
          return {
            fontSize: style.fontSize,
            lineHeight: style.lineHeight,
            gap: style.gap,
            y: label.getBoundingClientRect().y,
          }
        }),
      )
    }
    if (width <= 390) {
      await expect(panel.getByLabel('이름', { exact: true })).toHaveCSS('font-size', '16px')
      await expect(panel.getByLabel('시작일', { exact: true })).toHaveCSS('font-size', '16px')
    }
    for (const metric of labelMetrics) {
      expect(metric.fontSize).toBe('14px')
      expect(metric.lineHeight).toBe('20px')
      expect(metric.gap).toBe(labelMetrics[0].gap)
      if (width >= 1280) expect(metric.y).toBe(labelMetrics[0].y)
    }
    await expect(
      panel.getByText(`회원권 상태 기준일 ${CALENDAR_TODAY} (한국 시간)`, { exact: true }),
    ).toBeVisible()
    await expect(
      panel.getByRole('checkbox', { name: '만료 회원 포함', exact: true }),
    ).toHaveAccessibleDescription('현재 회원권 상태 기준')
    const choice = panel.getByRole('button', { name: '김민준 출석 기록 보기', exact: true }).first()
    await expect(choice).toHaveCSS('font-size', '14px')
    await expect(choice).toHaveCSS('line-height', '20px')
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
    if (width >= 1280)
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
      panel.getByLabel('이름', { exact: true }),
      panel.getByRole('checkbox', { name: '만료 회원 포함', exact: true }),
      panel.getByRole('button', { name: '조회', exact: true }),
    ]) {
      await expect(control).toBeVisible()
      const box = await control.boundingBox()
      expect(box?.x).toBeGreaterThanOrEqual(0)
      expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(width)
    }
    if (width >= 1280) {
      const controls = [
        panel.getByRole('combobox', { name: '조회 기간', exact: true }),
        panel.getByLabel('시작일', { exact: true }),
        panel.getByLabel('종료일', { exact: true }),
        panel.getByLabel('이름', { exact: true }),
        panel.getByRole('checkbox', { name: '만료 회원 포함', exact: true }),
        panel.getByRole('button', { name: '조회', exact: true }),
      ]
      const boxes = await Promise.all(controls.map((control) => control.boundingBox()))
      for (const [index, box] of boxes.entries()) {
        if (index === 0) continue
        const previous = boxes[index - 1]
        expect(box?.x).toBeGreaterThanOrEqual((previous?.x ?? 0) + (previous?.width ?? 0))
      }
    }
    const headers = detail.getByRole('columnheader')
    await expect(headers).toHaveCount(7)
    const lastHeader = await headers.last().boundingBox()
    expect((lastHeader?.x ?? 0) + (lastHeader?.width ?? 0)).toBeLessThanOrEqual(width)
    await testInfo.attach(`calendar-widths-${width}.json`, {
      body: JSON.stringify({ ...measurements, labelMetrics }, null, 2),
      contentType: 'application/json',
    })
    await page.screenshot({
      path: testInfo.outputPath(`calendar-${width}-after.png`),
      fullPage: true,
    })
    const listRequests = requests.list.length
    await panel.getByLabel('시작일', { exact: true }).fill('2026-11-01')
    await panel.getByLabel('종료일', { exact: true }).fill('2026-11-15')
    await expect(detail).toContainText('기간 전체 총 5회')
    await expect(detail).toContainText('2026-10-01 ~ 2026-11-15')
    expect(requests.list).toHaveLength(listRequests)
    await panel.getByLabel('종료일', { exact: true }).focus()
    for (let segment = 0; segment < 7; segment += 1) {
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
    expect(requests.all).toHaveLength(0)
    expect(requests.directory).toHaveLength(0)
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
  await expect(panel.getByRole('button', { name: '달력으로 이동' })).toBeDisabled()
  await expect(panel.getByRole('button', { name: '선택 행으로 돌아가기' })).toBeDisabled()
  await choices.first().click()
  const detail = panel.getByRole('region', { name: '선택 회원 출석 기록', exact: true })
  await expect(detail).toContainText('기간 전체 총 5회')
  gate.resolve()
  await finished.promise
  await expect(detail).toContainText('calendar-kim-five')
  await expect(detail).not.toContainText('calendar-kim-four')
  await expect(panel.getByRole('button', { name: '달력으로 이동' })).toBeEnabled()
  await panel.getByRole('button', { name: '달력으로 이동' }).click()
  await expect(detail.locator('h3')).toBeFocused()
  await expect(detail.locator('h3')).toHaveAttribute('data-member-id', 'calendar-kim-five')
  await page.route('**/members/calendar-kim-four/attendances/range?*', (route) =>
    route.fulfill({ status: 503, json: { code: 'DATABASE_UNAVAILABLE' } }),
  )
  await choices.nth(1).click()
  await expect(detail.getByRole('alert')).toContainText('불러오지 못했습니다')
  await expect(panel.getByRole('button', { name: '달력으로 이동' })).toBeDisabled()
  await expect(detail.getByRole('button', { name: '선택 행으로 돌아가기' })).toBeDisabled()
  await expect(detail.getByText(/기간 전체 총/)).toHaveCount(0)
  await page.unroute('**/members/calendar-kim-four/attendances/range?*')
  await detail.getByRole('button', { name: '출석 기록 다시 불러오기', exact: true }).click()
  await expect(detail).toContainText('기간 전체 총 4회')
})

test('회원 목록 조회 실패를 0회로 표시하지 않고 명시적으로 재시도한다', async ({ page }) => {
  const panel = await openCalendar(page)
  await page.route('**/api/admin/dojos/rouge-suwon/attendances/members?*', (route) =>
    route.fulfill({ status: 503, json: { code: 'DATABASE_UNAVAILABLE' } }),
  )
  await panel.getByRole('button', { name: '조회', exact: true }).click()
  await expect(panel.getByRole('alert')).toContainText('불러오지 못했습니다')
  await expect(panel.getByRole('button', { name: /출석 기록 보기$/ })).toHaveCount(0)
  await expect(panel.getByText(/기간 전체 총 0회/)).toHaveCount(0)
  await expect(panel.getByText('검색 결과가 없습니다.', { exact: true })).toHaveCount(0)
  await page.unroute('**/api/admin/dojos/rouge-suwon/attendances/members?*')
  await page.route('**/api/admin/dojos/rouge-suwon/attendances/members?*', (route) =>
    route.fulfill({ json: membersResponse(new URL(route.request().url())) }),
  )
  await panel.getByRole('button', { name: '조회', exact: true }).click()
  await expect(
    panel.getByRole('button', { name: '김민준 출석 기록 보기', exact: true }),
  ).toHaveCount(2)
})

for (const outcome of ['success', 'failure'] as const) {
  const outcomeLabel =
    outcome === 'success'
      ? '지연 뒤 함께 성공한다'
      : '실패를 전체 오류로 표시하고 명시 조회로 회복한다'
  test(`선택을 유지한 새 필터 조회는 목록·상세가 ${outcomeLabel}`, async ({ page }, testInfo) => {
    const requests = emptyRequests()
    const panel = await openCalendar(page, requests)
    await panel.getByRole('button', { name: '김민준 출석 기록 보기', exact: true }).nth(1).click()
    const detail = panel.getByRole('region', { name: '선택 회원 출석 기록', exact: true })
    await expect(detail).toContainText('calendar-kim-four')
    await expect(detail).toContainText('기간 전체 총 4회')
    await expect(
      panel.getByText(`회원권 상태 기준일 ${CALENDAR_TODAY} (한국 시간)`, { exact: true }),
    ).toBeVisible()
    const previousListRequests = requests.list.length
    const gate = responseGate()
    const detailStarted = responseGate()
    let failDetails = outcome === 'failure'
    await page.route('**/api/admin/dojos/rouge-suwon/attendances/members?*', (route) => {
      const url = new URL(route.request().url())
      requests.list.push(url.search)
      return route.fulfill({ json: membersResponse(url, '2026-11-26') })
    })
    await page.route('**/members/calendar-kim-four/attendances/range?*', async (route) => {
      const url = new URL(route.request().url())
      requests.members.push(`calendar-kim-four${url.search}`)
      detailStarted.resolve()
      await gate.promise
      if (failDetails) return route.fulfill({ status: 503, json: { code: 'DATABASE_UNAVAILABLE' } })
      const range = rangeResponse(url, '2026-11-26')
      const response: AttendanceMemberRange = {
        ...range,
        memberId: 'calendar-kim-four',
        entries: range.entries.filter((entry) => entry.memberId === 'calendar-kim-four'),
      }
      return route.fulfill({ json: response })
    })
    await panel.getByLabel('이름', { exact: true }).fill('민준')
    await panel.getByRole('checkbox', { name: '만료 회원 포함', exact: true }).uncheck()
    await panel.getByLabel('시작일', { exact: true }).fill('2026-11-01')
    await panel.getByRole('button', { name: '조회', exact: true }).click()
    await detailStarted.promise
    const newPeriod = panel.getByText('출석 조회 기간 2026-11-01 ~ 2026-11-15', { exact: true })
    const newToday = panel.getByText('회원권 상태 기준일 2026-11-26 (한국 시간)', { exact: true })
    const newListCount = panel
      .locator('.attendance-calendar-member-count')
      .filter({ hasText: /^2회$/ })
    try {
      await expect(panel).toHaveAttribute('aria-busy', 'true')
      await expect(panel.getByRole('status')).toContainText('불러오는 중')
      await expect(newPeriod).toHaveCount(0)
      await expect(newToday).toHaveCount(0)
      await expect(newListCount).toHaveCount(0)
      await expect(panel.getByText('기간 전체 총 2회', { exact: true })).toHaveCount(0)
      expect(requests.list).toHaveLength(previousListRequests + 1)
      expect(queryConditions(requests.list.at(-1) ?? '')).toMatchObject({
        startDate: '2026-11-01',
        endDate: '2026-11-15',
        q: '민준',
        includeExpired: 'false',
        selectedMemberId: 'calendar-kim-four',
      })
      expect(requests.members.at(-1)).toBe(
        'calendar-kim-four?startDate=2026-11-01&endDate=2026-11-15',
      )
      await page.screenshot({
        path: testInfo.outputPath(`retained-selection-${outcome}-pending.png`),
        fullPage: true,
      })
    } finally {
      gate.resolve()
    }
    if (outcome === 'failure') {
      await expect(panel).toHaveAttribute('aria-busy', 'false')
      await expect(panel.getByRole('alert')).toContainText('불러오지 못했습니다')
      await expect(panel.getByRole('button', { name: /출석 기록 보기$/ })).toHaveCount(0)
      await expect(detail).toHaveCount(0)
      await expect(newPeriod).toHaveCount(0)
      await expect(newToday).toHaveCount(0)
      await expect(newListCount).toHaveCount(0)
      await expect(panel.getByText(/기간 전체 총/)).toHaveCount(0)
      expect(requests.list).toHaveLength(previousListRequests + 1)
      failDetails = false
      await panel.getByRole('button', { name: '조회', exact: true }).click()
    }
    await expect(panel).toHaveAttribute('aria-busy', 'false')
    await expect(newPeriod).toBeVisible()
    await expect(newToday).toBeVisible()
    const selected = panel.getByRole('button', { name: '김민준 출석 기록 보기', exact: true })
    await expect(selected).toHaveCount(1)
    await expect(selected).toHaveAttribute('aria-pressed', 'true')
    await expect(selected).toHaveAccessibleDescription('2회')
    await expect(detail).toContainText('calendar-kim-four')
    await expect(detail).toContainText('2026-11-01 ~ 2026-11-15')
    await expect(detail).toContainText('기간 전체 총 2회')
    await expect(detail.getByRole('cell', { name: /, 출석$/ })).toHaveCount(2)
    await expect(panel.getByRole('alert')).toHaveCount(0)
    expect(requests.list).toHaveLength(previousListRequests + (outcome === 'failure' ? 2 : 1))
    expect(requests.profiles).toHaveLength(0)
    await page.screenshot({
      path: testInfo.outputPath(`retained-selection-${outcome}-complete.png`),
      fullPage: true,
    })
  })
}

test('조회로 준비한 A 상세는 B 선택 뒤 A 복귀에서 새 HTTP 요청으로 확인한다', async ({ page }) => {
  const requests = emptyRequests()
  const panel = await openCalendar(page, requests)
  const choices = panel.getByRole('button', { name: '김민준 출석 기록 보기', exact: true })
  const detail = panel.getByRole('region', { name: '선택 회원 출석 기록', exact: true })
  await choices.first().click()
  await expect(detail).toContainText('calendar-kim-five')
  await expect(detail).toContainText('기간 전체 총 5회')
  const initialARequests = requests.members.filter((request) =>
    request.startsWith('calendar-kim-five?'),
  ).length
  await panel.getByRole('button', { name: '조회', exact: true }).click()
  await expect(panel).toHaveAttribute('aria-busy', 'false')
  await expect(detail).toContainText('기간 전체 총 5회')
  await expect
    .poll(
      () => requests.members.filter((request) => request.startsWith('calendar-kim-five?')).length,
    )
    .toBe(initialARequests + 1)
  expect(queryConditions(requests.list.at(-1) ?? '')).toMatchObject({
    startDate: CALENDAR_RANGE.startDate,
    endDate: CALENDAR_RANGE.endDate,
    q: '',
    includeExpired: 'true',
    selectedMemberId: 'calendar-kim-five',
  })
  await choices.nth(1).click()
  await expect(detail).toContainText('calendar-kim-four')
  await expect(detail).toContainText('기간 전체 총 4회')
  const preparedARequests = requests.members.filter((request) =>
    request.startsWith('calendar-kim-five?'),
  ).length
  await choices.first().click()
  await expect
    .poll(
      () => requests.members.filter((request) => request.startsWith('calendar-kim-five?')).length,
    )
    .toBe(preparedARequests + 1)
  await expect(detail).toContainText('calendar-kim-five')
  await expect(detail).toContainText('기간 전체 총 5회')
  await expect(detail).not.toContainText('calendar-kim-four')
})

test('상세와 집계 횟수가 다르면 같은 확정 기간으로 집계를 다시 맞춘다', async ({ page }) => {
  const requests = emptyRequests()
  const panel = await openCalendar(page, requests)
  let changed = false
  await page.route('**/api/admin/dojos/rouge-suwon/attendances/members?*', (route) => {
    const url = new URL(route.request().url())
    requests.list.push(url.search)
    const summary = membersResponse(url)
    if (!changed) return route.fulfill({ json: summary })
    return route.fulfill({
      json: {
        ...summary,
        members: summary.members.map((member) =>
          member.memberId === 'calendar-kim-five' ? { ...member, count: 6 } : member,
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
  await expect
    .poll(() => queryConditions(requests.list.at(-1) ?? ''))
    .toMatchObject({ startDate: '2026-10-01', endDate: '2026-11-15', includeExpired: 'true' })
  await expect(
    panel.getByRole('button', { name: '김민준 출석 기록 보기', exact: true }).first(),
  ).toContainText('6회')
  await expect(detail.getByRole('cell', { name: /, 출석$/ })).toHaveCount(3)
})

test('상세 기준일만 자정을 넘으면 달력을 숨기고 같은 이름·만료 조건과 확정 기간으로 목록을 다시 조회한다', async ({
  page,
}) => {
  const requests = emptyRequests()
  const panel = await openCalendar(page, requests)
  const gate = responseGate()
  const refreshStarted = responseGate()
  let today = CALENDAR_TODAY
  await page.route('**/api/admin/dojos/rouge-suwon/attendances/members?*', async (route) => {
    const url = new URL(route.request().url())
    requests.list.push(url.search)
    if (today !== CALENDAR_TODAY) {
      refreshStarted.resolve()
      await gate.promise
    }
    return route.fulfill({ json: membersResponse(url, today) })
  })
  await panel.getByLabel('이름', { exact: true }).fill('김민준')
  await panel.getByRole('button', { name: '조회', exact: true }).click()
  await expect(panel).toHaveAttribute('aria-busy', 'false')
  const previousListRequests = requests.list.length
  await page.route('**/members/calendar-kim-five/attendances/range?*', (route) => {
    today = '2026-11-26'
    const range = rangeResponse(new URL(route.request().url()), today)
    return route.fulfill({
      json: {
        ...range,
        memberId: 'calendar-kim-five',
        entries: range.entries.filter((entry) => entry.memberId === 'calendar-kim-five'),
      },
    })
  })
  await panel.getByRole('button', { name: '김민준 출석 기록 보기', exact: true }).first().click()
  await refreshStarted.promise
  await expect(panel).toHaveAttribute('aria-busy', 'true')
  await expect(panel.getByRole('table', { name: /출석 달력$/ })).toHaveCount(0)
  expect(requests.list).toHaveLength(previousListRequests + 1)
  expect(queryConditions(requests.list.at(-1) ?? '')).toMatchObject({
    startDate: CALENDAR_RANGE.startDate,
    endDate: CALENDAR_RANGE.endDate,
    q: '김민준',
    includeExpired: 'true',
  })
  gate.resolve()
  await expect(
    panel.getByText('회원권 상태 기준일 2026-11-26 (한국 시간)', { exact: true }),
  ).toBeVisible()
  const detail = panel.getByRole('region', { name: '선택 회원 출석 기록', exact: true })
  await expect(detail).toContainText('기간 전체 총 5회')
  await expect(
    detail.getByRole('table', { name: '2026년 11월 출석 달력', exact: true }),
  ).toBeVisible()
  await expect(panel.getByRole('alert')).toHaveCount(0)
  expect(requests.list).toHaveLength(previousListRequests + 1)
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
    await page.route('**/api/admin/dojos/rouge-gwangju/attendances/members?*', (route) => {
      const response: AttendanceMembersResult = {
        ...membersResponse(new URL(route.request().url())),
        branchId: 'rouge-gwangju',
        members: [],
      }
      return route.fulfill({ json: response })
    })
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
      await page.route('**/api/admin/dojos/rouge-suwon/attendances/members?*', (route) =>
        route.fulfill({
          status: 403,
          json: {
            code: 'BRANCH_FORBIDDEN',
            message: '이 지점의 관리 권한이 없습니다.',
          },
        }),
      )
      await panel.getByRole('button', { name: '조회', exact: true }).click()
      await expect(page).toHaveURL(/\/login$/)
      await expect(page.getByRole('alert')).toContainText('관리 권한을 확인하지 못했습니다')
      gate.resolve()
      await finished.promise
      await expect(
        page.getByRole('button', { name: '김민준 출석 기록 보기', exact: true }),
      ).toHaveCount(0)
      await expect(
        page.getByRole('region', { name: '선택 회원 출석 기록', exact: true }),
      ).toHaveCount(0)
      return
    }
    await expect(page).toHaveURL(/\/admin\/gwangju/)
    await page.getByRole('link', { name: '출석 기록', exact: true }).click()
    await expect(
      attendancePanel(page).getByText('등록된 회원과 출석 기록이 없습니다.', { exact: true }),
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

test('조회 중에는 확정 제출을 막고 서버 자정 이후 응답은 새 날짜 초안을 덮어쓰지 않는다', async ({
  page,
}) => {
  const requests = emptyRequests()
  const panel = await openCalendar(page, requests)
  const gate = responseGate()
  const started = responseGate()
  await page.route('**/attendances/members?*', async (route) => {
    const url = new URL(route.request().url())
    requests.list.push(url.search)
    if (url.searchParams.get('period') === '1m') {
      started.resolve()
      await gate.promise
    }
    return route.fulfill({ json: membersResponse(url, '2026-11-26') })
  })
  await panel.getByRole('combobox', { name: '조회 기간', exact: true }).selectOption('1m')
  const apply = panel.getByRole('button', { name: '조회', exact: true })
  await apply.click()
  await started.promise
  await expect(apply).toBeDisabled()
  await expect(panel.getByRole('status')).toContainText('불러오는 중')
  await expect(panel.getByText('검색 결과가 없습니다.', { exact: true })).toHaveCount(0)
  await panel.getByLabel('시작일', { exact: true }).fill('2026-09-20')
  await panel.getByLabel('종료일', { exact: true }).fill('2026-09-30')
  gate.resolve()
  await expect(panel).toHaveAttribute('aria-busy', 'false')
  await expect(panel.getByLabel('시작일', { exact: true })).toHaveValue('2026-09-20')
  await expect(panel.getByLabel('종료일', { exact: true })).toHaveValue('2026-09-30')
  expect(queryConditions(requests.list.at(-1) ?? '')).toMatchObject({
    period: '1m',
    includeExpired: 'true',
  })
  expect(requests.all).toHaveLength(0)
})

// 이름·만료 여부는 서버 조회의 확정 조건이며 입력 중에는 이전 성공 결과를 유지한다.
test('이름 입력과 지우기는 이전 결과를 유지하고 조회에서 기간·이름·만료 조건을 함께 확정한다', async ({
  page,
}) => {
  const requests = emptyRequests()
  const panel = await openCalendar(page, requests)
  const search = panel.getByLabel('이름', { exact: true })
  const includeExpired = panel.getByRole('checkbox', { name: '만료 회원 포함', exact: true })
  const choices = panel.getByRole('button', { name: /출석 기록 보기$/ })
  await expect(includeExpired).toBeChecked()
  expect(queryConditions(requests.list[0])).toMatchObject({
    period: 'today',
    includeExpired: 'true',
  })
  const previousRequests = requests.list.length
  await search.fill('민준')
  await includeExpired.uncheck()
  await panel.getByLabel('시작일', { exact: true }).fill('2026-11-01')
  await expect(choices).toHaveCount(4)
  expect(requests.list).toHaveLength(previousRequests)
  await panel.getByRole('button', { name: '조회', exact: true }).click()
  await expect(choices).toHaveCount(1)
  await expect(choices.first()).toHaveAccessibleDescription('2회')
  expect(queryConditions(requests.list.at(-1) ?? '')).toMatchObject({
    startDate: '2026-11-01',
    endDate: CALENDAR_RANGE.endDate,
    q: '민준',
    includeExpired: 'false',
  })
  const appliedRequests = requests.list.length
  await search.fill('')
  await expect(choices).toHaveCount(1)
  expect(requests.list).toHaveLength(appliedRequests)
  await panel.getByRole('button', { name: '조회', exact: true }).click()
  await expect(choices).toHaveCount(3)
  const cleared = queryConditions(requests.list.at(-1) ?? '')
  expect(cleared.q ?? '').toBe('')
  expect(cleared.includeExpired).toBe('false')
})

test('만료 제외로 사라진 선택과 상세를 초기화하고 재포함해도 자동 선택하지 않는다', async ({
  page,
}) => {
  const requests = emptyRequests()
  const panel = await openCalendar(page, requests)
  const expired = panel.getByRole('button', { name: '김민준 출석 기록 보기', exact: true }).first()
  await expect(expired.getByText('만료', { exact: true })).toBeVisible()
  await expect(expired).toHaveAccessibleDescription('5회 만료')
  await expired.click()
  const detail = panel.getByRole('region', { name: '선택 회원 출석 기록', exact: true })
  await expect(detail).toContainText('calendar-kim-five')
  const previousListRequests = requests.list.length
  await panel.getByRole('checkbox', { name: '만료 회원 포함', exact: true }).uncheck()
  await expect(detail).toContainText('calendar-kim-five')
  await panel.getByRole('button', { name: '조회', exact: true }).click()
  await expect(
    panel.getByRole('button', { name: '김민준 출석 기록 보기', exact: true }),
  ).toHaveCount(1)
  await expect(detail).toHaveCount(0)
  await expect(panel.getByRole('button', { name: '달력으로 이동' })).toHaveCount(0)
  await expect(panel.getByRole('button', { name: '선택 행으로 돌아가기' })).toHaveCount(0)
  await expect(panel.getByRole('status')).toContainText('만료 회원 제외 조건')
  expect(requests.list).toHaveLength(previousListRequests + 1)
  expect(queryConditions(requests.list.at(-1) ?? '')).toMatchObject({
    selectedMemberId: 'calendar-kim-five',
    includeExpired: 'false',
  })
  expect(requests.profiles).toHaveLength(0)
  await panel.getByRole('checkbox', { name: '만료 회원 포함', exact: true }).check()
  await panel.getByRole('button', { name: '조회', exact: true }).click()
  const restored = panel.getByRole('button', { name: '김민준 출석 기록 보기', exact: true })
  await expect(restored).toHaveCount(2)
  await expect(restored.first()).toHaveAttribute('aria-pressed', 'false')
  await expect(detail).toHaveCount(0)
  await expect(
    panel.getByText('출석 기록을 확인할 회원을 선택해주세요.', { exact: true }),
  ).toBeVisible()
  expect(requests.list).toHaveLength(previousListRequests + 2)
  expect(queryConditions(requests.list.at(-1) ?? '')).not.toHaveProperty('selectedMemberId')
  expect(requests.profiles).toHaveLength(0)
  expect(requests.directory).toHaveLength(0)
})

// 이름 검색은 기존 선택 복원을 유지하지만 만료 제외는 선택을 폐기한다.
test('확정 이름 조건 밖 선택은 숨기고 이름 조건을 지워 조회하면 기존 선택을 복원한다', async ({
  page,
}) => {
  const requests = emptyRequests()
  const panel = await openCalendar(page, requests)
  const zero = panel.getByRole('button', { name: '박서연 출석 기록 보기', exact: true })
  await zero.click()
  const detail = panel.getByRole('region', { name: '선택 회원 출석 기록', exact: true })
  await expect(detail).toContainText('calendar-zero')
  await panel.getByLabel('이름', { exact: true }).fill('김민준')
  await expect(detail).toContainText('calendar-zero')
  await panel.getByRole('button', { name: '조회', exact: true }).click()
  await expect(zero).toHaveCount(0)
  await expect(detail).toHaveCount(0)
  expect(queryConditions(requests.list.at(-1) ?? '')).toMatchObject({
    selectedMemberId: 'calendar-zero',
  })
  expect(requests.profiles).toHaveLength(0)
  await panel.getByLabel('이름', { exact: true }).fill('')
  await panel.getByRole('button', { name: '조회', exact: true }).click()
  await expect(zero).toHaveAttribute('aria-pressed', 'true')
  await expect(detail).toContainText('calendar-zero')
  await expect(detail).toContainText('기간 전체 총 0회')
  expect(queryConditions(requests.list.at(-1) ?? '')).toMatchObject({
    selectedMemberId: 'calendar-zero',
  })
  expect(requests.profiles).toHaveLength(0)
})

test('서버 자정 뒤 이름과 만료 제외를 함께 적용해 사라진 만료 선택은 재포함해도 복원하지 않는다', async ({
  page,
}) => {
  const requests = emptyRequests()
  await session(page)
  await attendanceRoutes(page, requests)
  let today = CALENDAR_TODAY
  await page.route('**/api/admin/dojos/rouge-suwon/attendances/members?*', (route) => {
    const url = new URL(route.request().url())
    requests.list.push(url.search)
    return route.fulfill({ json: membersResponse(url, today, CALENDAR_TODAY) })
  })
  await page.goto('/admin/suwon/attendance')
  const panel = attendancePanel(page)
  await expect(panel.getByLabel('시작일', { exact: true })).toHaveValue(CALENDAR_TODAY)
  await applyRange(panel)
  await panel.getByRole('button', { name: '김민준 출석 기록 보기', exact: true }).first().click()
  const detail = panel.getByRole('region', { name: '선택 회원 출석 기록', exact: true })
  await expect(detail).toContainText('calendar-kim-five')
  const previousListRequests = requests.list.length
  today = '2026-11-26'
  await panel.getByLabel('이름', { exact: true }).fill('박서연')
  await panel.getByRole('checkbox', { name: '만료 회원 포함', exact: true }).uncheck()
  await panel.getByRole('button', { name: '조회', exact: true }).click()
  await expect(
    panel.getByRole('button', { name: '박서연 출석 기록 보기', exact: true }),
  ).toBeVisible()
  await expect(detail).toHaveCount(0)
  await expect(panel.getByRole('status')).toContainText('만료 회원 제외 조건')
  expect(requests.list).toHaveLength(previousListRequests + 1)
  expect(queryConditions(requests.list.at(-1) ?? '')).toMatchObject({
    q: '박서연',
    includeExpired: 'false',
    selectedMemberId: 'calendar-kim-five',
  })
  expect(requests.profiles).toHaveLength(0)
  await expect(
    panel.getByText('회원권 상태 기준일 2026-11-26 (한국 시간)', { exact: true }),
  ).toBeVisible()
  await panel.getByLabel('이름', { exact: true }).fill('')
  await panel.getByRole('checkbox', { name: '만료 회원 포함', exact: true }).check()
  await panel.getByRole('button', { name: '조회', exact: true }).click()
  const restored = panel.getByRole('button', { name: '김민준 출석 기록 보기', exact: true }).first()
  await expect(restored).toHaveAttribute('aria-pressed', 'false')
  await expect(restored.getByText('만료', { exact: true })).toBeVisible()
  await expect(detail).toHaveCount(0)
  expect(requests.list).toHaveLength(previousListRequests + 2)
  expect(queryConditions(requests.list.at(-1) ?? '')).not.toHaveProperty('selectedMemberId')
  expect(requests.profiles).toHaveLength(0)
})

async function openNavigationFixture(page: Page, requests: Requests) {
  await session(page)
  await attendanceRoutes(page, requests)
  const members = Array.from({ length: 35 }, (_, index) => ({
    memberId: `navigation-${String(index + 1).padStart(2, '0')}`,
    name: `가상회원${String(index + 1).padStart(2, '0')}${index === 17 ? '아주긴이름을가진합성회원' : ''}`,
    phoneLast4: '1234',
    count: 0,
    expired: false,
  }))
  await page.route('**/api/admin/dojos/rouge-suwon/attendances/members?*', (route) => {
    const url = new URL(route.request().url())
    requests.list.push(url.search)
    return route.fulfill({ json: { ...membersResponse(url), members } })
  })
  await page.route('**/api/admin/dojos/rouge-suwon/members/*/attendances/range?*', (route) => {
    const url = new URL(route.request().url())
    const memberId = url.pathname.split('/')[6]
    requests.members.push(`${memberId}${url.search}`)
    return route.fulfill({ json: { ...rangeResponse(url), memberId, entries: [] } })
  })
  await page.goto('/admin/suwon/attendance')
  const panel = attendancePanel(page)
  await expect(panel.getByRole('button', { name: /가상회원.* 출석 기록 보기/ })).toHaveCount(35)
  return panel
}

for (const width of [1280, 1440]) {
  test(`${width}px 긴 목록에서 선택 회원 달력과 행 사이를 명시적으로 이동한다`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width, height: 900 })
    const requests = emptyRequests()
    const panel = await openNavigationFixture(page, requests)
    await applyRange(panel)
    for (const index of [1, 18, 35]) {
      for (const input of ['keyboard', 'pointer'] as const) {
        const number = String(index).padStart(2, '0')
        const id = `navigation-${number}`
        const name = `가상회원${number}${index === 18 ? '아주긴이름을가진합성회원' : ''}`
        const choice = panel.getByRole('button', { name: `${name} 출석 기록 보기` })
        await choice.scrollIntoViewIfNeeded()
        await choice.focus()
        const scrollBeforeSelection = await page.evaluate(() => scrollY)
        if (input === 'keyboard') await page.keyboard.press('Enter')
        if (input === 'pointer') await choice.click()
        const detail = panel.getByRole('region', { name: '선택 회원 출석 기록' })
        await expect(detail).toContainText(`ID ${id}`)
        await expect(detail).toContainText('기간 전체 총 0회')
        const go = panel.getByRole('button', { name: '달력으로 이동' })
        await expect(go).toBeEnabled()
        expect(await page.evaluate(() => scrollY)).toBe(scrollBeforeSelection)
        await detail.getByRole('combobox', { name: '출석 월' }).selectOption('2026-10')
        const url = page.url()
        const requestCounts = JSON.stringify(requests)
        const period = await detail.locator('.attendance-calendar-period').innerText()
        const month = await detail.getByRole('combobox', { name: /월/ }).inputValue()
        await page.screenshot({ path: testInfo.outputPath(`${number}-${input}-before.png`) })
        if (input === 'keyboard') {
          await go.focus()
          await page.keyboard.press('Enter')
        }
        if (input === 'pointer') await go.click()
        const heading = detail.locator('h3')
        await expect(heading).toBeFocused()
        await expect(heading).toHaveAttribute('data-member-id', id)
        const afterGo = await page.evaluate(() => scrollY)
        const headingBox = await heading.boundingBox()
        expect(headingBox?.y).toBeGreaterThanOrEqual(0)
        expect(headingBox?.y).toBeLessThan(900)
        await page.screenshot({ path: testInfo.outputPath(`${number}-${input}-calendar.png`) })
        const back = detail.getByRole('button', { name: '선택 행으로 돌아가기' })
        if (input === 'keyboard') {
          await back.focus()
          await page.keyboard.press('Enter')
        }
        if (input === 'pointer') await back.click()
        await expect(choice).toBeFocused()
        const afterBack = await page.evaluate(() => scrollY)
        const rowBox = await choice.boundingBox()
        expect(rowBox?.height).toBe(44)
        expect(rowBox?.y).toBeGreaterThanOrEqual(0)
        expect(rowBox?.y).toBeLessThan(900)
        if (index === 35) expect(afterBack).toBeGreaterThan(afterGo)
        expect(page.url()).toBe(url)
        expect(JSON.stringify(requests)).toBe(requestCounts)
        expect(await detail.locator('.attendance-calendar-period').innerText()).toBe(period)
        expect(await detail.getByRole('combobox', { name: /월/ }).inputValue()).toBe(month)
        await testInfo.attach(`${number}-${input}-movement.json`, {
          body: JSON.stringify({
            id,
            url,
            requests,
            period,
            month,
            scrollBeforeSelection,
            afterGo,
            afterBack,
          }),
          contentType: 'application/json',
        })
      }
    }
  })
}

for (const width of [320, 390, 760, 761]) {
  test(`${width}px에서 기존 배치와 이동 제어 경계를 유지한다`, async ({ browser }, testInfo) => {
    const context = await browser.newContext({ viewport: { width, height: 844 }, hasTouch: true })
    const page = await context.newPage()
    try {
      const panel = await openNavigationFixture(page, emptyRequests())
      const choice = panel.getByRole('button', { name: '가상회원01 출석 기록 보기' })
      await choice.tap()
      const detail = panel.getByRole('region', { name: '선택 회원 출석 기록' })
      await expect(detail).toContainText('기간 전체 총 0회')
      const go = panel.getByRole('button', { name: '달력으로 이동', includeHidden: true })
      const row = await choice.boundingBox()
      const detailBox = await detail.boundingBox()
      expect(row?.height).toBe(44)
      if (width <= 760) {
        await expect(go).toBeHidden()
        expect(detailBox?.y).toBeGreaterThanOrEqual((row?.y ?? 0) + 44)
        await expect(detail.getByRole('columnheader')).toHaveCount(7)
      }
      if (width > 760) {
        await expect(go).toBeVisible()
        await expect(go).toBeEnabled()
        await go.tap()
        await expect(detail.locator('h3')).toBeFocused()
        await detail.getByRole('button', { name: '선택 행으로 돌아가기' }).tap()
        await expect(choice).toBeFocused()
      }
      await page.screenshot({
        path: testInfo.outputPath(`navigation-${width}.png`),
        fullPage: true,
      })
    } finally {
      await context.close()
    }
  })
}

test('복귀할 선택 행이 사라지면 현재 목록 제목에 초점을 옮긴다', async ({ page }) => {
  const panel = await openNavigationFixture(page, emptyRequests())
  const choice = panel.getByRole('button', { name: '가상회원35 출석 기록 보기' })
  await choice.click()
  const detail = panel.getByRole('region', { name: '선택 회원 출석 기록' })
  await expect(detail.getByRole('button', { name: '선택 행으로 돌아가기' })).toBeEnabled()
  await choice.evaluate((element) => element.remove())
  await detail.getByRole('button', { name: '선택 행으로 돌아가기' }).click()
  await expect(panel.getByRole('heading', { name: '회원별 출석 목록' })).toBeFocused()
})
