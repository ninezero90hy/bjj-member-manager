import { verifyAdminListScroll } from './admin-list-scroll.ts'
import { test, expect, type Locator, type Page, type Request } from '@playwright/test'
import { contrastRatio } from './colorContrast.js'
import type {
  AttendanceMember,
  AttendanceMembersResult,
} from '../../src/domain/attendanceMembers.ts'
import type { AdminSession } from '../../src/domain/admin.ts'
import type { ManagedProduct } from '../../src/domain/productManagement.ts'
import {
  parseAttendanceRangeSearch,
  resolveAttendanceRange,
  type AttendanceRange,
  type AttendanceMemberRange,
  type AttendanceEntry,
} from '../../src/domain/adminAttendance.ts'
import {
  CALENDAR_ENTRIES,
  CALENDAR_MEMBERS,
  CALENDAR_RANGE,
  CALENDAR_TODAY,
  LONG_CALENDAR_RANGE,
  NOVEMBER_2025_DAYS,
} from '../../scripts/attendance-calendar-fixtures.ts'

const LONG_ATTENDANCE_REASON = '가상 출석 사유 전체 확인 내용 '.repeat(30).trim()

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

async function lateResponseOutcome(request: Request) {
  const response = await request.response()
  if (!response) {
    expect(request.failure()?.errorText).toContain('ERR_ABORTED')
    return 'cancelled'
  }
  const failure = await response.finished()
  if (failure) {
    expect(request.failure()?.errorText ?? failure.message).toContain('ERR_ABORTED')
    return 'cancelled'
  }
  expect(response.status()).toBe(200)
  return 'delivered'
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

const BROWSER_ATTENDANCE_ENTRIES: AttendanceEntry[] = [
  ...CALENDAR_ENTRIES,
  ...CALENDAR_MEMBERS.filter((member) => member.id !== 'calendar-long').map((member) => ({
    id: member.id + '-today',
    memberId: member.id,
    name: member.name,
    attendanceDate: CALENDAR_TODAY,
    checkedInAt: CALENDAR_TODAY + 'T03:00:00Z',
    source: 'kiosk' as const,
    reason: '',
    version: 1,
  })),
  {
    id: 'calendar-park-recent',
    memberId: 'calendar-zero',
    name: '박서연',
    attendanceDate: '2026-10-15',
    checkedInAt: '2026-10-15T03:00:00Z',
    source: 'kiosk',
    reason: '',
    version: 1,
  },
]

function rangeResponse(url: URL, today = CALENDAR_TODAY): AttendanceRange {
  const range = resolveAttendanceRange(parseAttendanceRangeSearch(url.searchParams, today), today)
  return {
    branchId: 'rouge-suwon',
    today,
    ...range,
    entries: BROWSER_ATTENDANCE_ENTRIES.filter(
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
    const count = range.entries.filter((entry) => entry.memberId === member.id).length
    if (!count || !member.name.includes(q) || (!includeExpired && expired)) return []
    return [
      {
        memberId: member.id,
        name: member.name,
        phoneLast4: member.phone.slice(-4),
        count,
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

async function expectAttendanceJumpButtonsAbsent(panel: Locator) {
  const name = /달력으로 이동|선택 행으로 돌아가기/
  await expect(panel.locator('.attendance-calendar-go, .attendance-calendar-return')).toHaveCount(0)
  await expect(panel.getByRole('button', { name, includeHidden: true })).toHaveCount(0)
  await expect(panel.getByRole('button', { name })).toHaveCount(0)
}

async function applyRange(panel: Locator, range = CALENDAR_RANGE) {
  await panel.getByLabel('시작일', { exact: true }).fill(range.startDate)
  await panel.getByLabel('종료일', { exact: true }).fill(range.endDate)
  await expect(panel).toHaveAttribute('aria-busy', 'false')
}

async function openCalendar(page: Page, requests = emptyRequests()) {
  await session(page)
  await attendanceRoutes(page, requests)
  await page.goto('/admin/suwon/attendance')
  const panel = attendancePanel(page)
  await expect(panel.getByLabel('시작일', { exact: true })).toHaveValue(CALENDAR_TODAY)
  await panel.getByRole('checkbox', { name: '만료 회원 포함', exact: true }).check()
  await applyRange(panel)
  await expect(
    panel.getByRole('button', { name: '김민준 출석 기록 보기', exact: true }),
  ).toHaveCount(2)
  return panel
}

for (const width of [1280, 390]) {
  test(`${width}px 상품 필터는 선택 즉시 적용하고 메뉴의 상품명 검색은 조회하지 않는다`, async ({
    page,
  }) => {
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
    await expect(panel.getByText(/^회원권 상태 기준일 /)).toHaveCount(0)
    await expect(panel.getByText(/^출석 조회 기간 \d{4}-/)).toHaveCount(0)
    const before = await heading.boundingBox()
    const form = panel.locator('form.attendance-range-filter')
    const field = panel.getByRole('button', { name: '회원권 상품, 전체', exact: true })
    await expect(field).toHaveAccessibleDescription(
      '조회 기간에 선택한 상품으로 출석한 회원을 표시합니다.',
    )
    await expect(panel.getByText('현재 회원권 유형', { exact: true })).toBeVisible()
    await expect(panel.getByText('기간 전체 출석 횟수', { exact: true })).toBeVisible()
    await expect(field).toHaveCSS('font-size', '14px')
    const periodLabel = panel.locator('label').filter({
      has: page.getByRole('combobox', { name: '조회 기간', exact: true }),
    })
    await expect(periodLabel).toHaveCSS('line-height', '18px')
    const fieldBounds = await field.boundingBox()
    const hint = form.locator('.attendance-product-hint')
    await expect(hint).toHaveCount(1)
    const hintBounds = await hint.boundingBox()
    if (!hintBounds || !fieldBounds) throw new Error('상품 안내 배치 좌표가 없습니다.')
    expect(hintBounds.x).toBeCloseTo(fieldBounds.x, 1)
    expect(hintBounds.y).toBeGreaterThan(fieldBounds.y + fieldBounds.height)
    expect(hintBounds.width).toBeLessThanOrEqual(fieldBounds.width)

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
    await expect
      .poll(() => queryConditions(requests.list.at(-1) ?? '').productIds)
      .toBe('month-three')
    const afterFirst = requests.list.length
    await search.fill('10회')
    expect(requests.list).toHaveLength(afterFirst)
    await expect(first).toHaveCount(0)
    const tenVisits = list.getByRole('option', { name: /가상 10회 상품.*판매 중지/ })
    await tenVisits.click()
    const clear = panel.getByRole('button', { name: '전체 해제', exact: true })
    await expect(dropdown.getByText('2개 선택', { exact: true })).toBeVisible()
    await expect(clear).toHaveCSS('border-top-width', '0px')
    await clear.click()
    await expect(search).toBeFocused()
    await expect(search).toHaveValue('10회')
    await expect(tenVisits).toHaveAttribute('aria-selected', 'false')
    await search.clear()
    await expect(first).toHaveAttribute('aria-selected', 'false')
    await first.click()
    await tenVisits.click()
    await search.press('Escape')
    const summary = panel.getByRole('button', { name: '회원권 상품, 가상 주3 상품 외 1개 선택됨' })
    await expect(summary).toBeFocused()
    await expect(heading).toBeVisible()
    await expect(panel.getByText('개월권', { exact: true })).toBeVisible()
    const applied = new URLSearchParams(requests.list.at(-1))
    expect(applied.getAll('productIds')).toEqual(['month-three,session-ten'])
    expect(applied.has('revision')).toBe(false)
    const row = panel.locator('.attendance-calendar-member-choice').filter({ hasText: '개월권' })
    expect((await row.boundingBox())?.height).toBe(44)
    rejectProducts = true
    await panel.getByRole('checkbox', { name: '만료 회원 포함' }).check()
    await expect(panel.getByRole('alert')).toContainText(
      '이 지점의 회원권 상품 조회 조건을 확인해주세요.',
    )
    await expect(row).toHaveCount(0)
    rejectProducts = false
    const beforeOpening = requests.list.length
    await page.goto('/admin/suwon/attendance?productIds=session-ten,month-three')
    await expect(heading).toBeVisible()
    await page.clock.runFor(350)
    await expect(panel).toHaveAttribute('aria-busy', 'false')
    expect(
      requests.list.slice(beforeOpening).map((query) => queryConditions(query).productIds),
    ).toEqual(['session-ten,month-three'])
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
  const records = detail.getByRole('button', { name: '상세 기록 보기' })
  await records.focus()
  await page.keyboard.press('Enter')
  const dialog = page.getByRole('dialog', { name: '상세 출석 기록' })
  await expect(dialog.getByRole('table', { name: '회원 기간 출석 기록' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await expect(records).toBeFocused()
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
  await panel.getByRole('button', { name: '박서연 출석 기록 보기', exact: true }).click()
  await detail.getByRole('combobox', { name: '출석 월' }).selectOption('2026-11')
  await expect(detail.locator('.attendance-calendar-month-heading > span')).toHaveText('0회')
  await expect(detail.locator('.attendance-calendar-month-heading > span')).toHaveCSS(
    'color',
    colors.count,
  )
})

test('동명이인의 5·4회를 분리하고 해당 기간 출석이 없는 회원은 제외한다', async ({ page }) => {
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
  await expect(panel).toHaveAttribute('aria-busy', 'false')
  await expect(choices).toHaveCount(2)
  await expect(choices.first()).toHaveAccessibleDescription('5회 만료')
  await expect(choices.nth(1)).toHaveAccessibleDescription('4회')
  const choicesList = panel.getByRole('group', { name: '회원별 출석 목록' })
  await expect(choicesList.getByRole('link')).toHaveCount(0)
  await choices.first().getByText('김민준', { exact: true }).click()
  await expect(page).toHaveURL(/\/admin\/suwon\/attendance$/)
  const detail = panel.getByRole('region', { name: '선택 회원 출석 기록', exact: true })
  await expect(choices.first()).toHaveAttribute('aria-pressed', 'true')
  await expect(choices.first()).toBeFocused()
  await expect(detail.getByRole('link', { name: '김민준', exact: true })).toHaveCSS(
    'text-decoration-line',
    'underline',
  )
  await expect(detail.getByRole('link', { name: '김민준', exact: true })).toHaveCount(1)
  await expect(choices.locator('svg')).toHaveCount(0)
  await expect(detail).toContainText('기간 전체 총 5회')
  await expect(detail.locator('a[href$="/members/calendar-kim-five"]')).toHaveCount(1)
  await expect(detail).toContainText('5678')
  await expect(detail).not.toContainText('2026-10-01 ~ 2026-11-15')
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
  await detail.getByRole('button', { name: '상세 기록 보기' }).click()
  const detailsDialog = page.getByRole('dialog', { name: '상세 출석 기록' })
  await expect(
    detailsDialog
      .getByRole('table', { name: '회원 기간 출석 기록', exact: true })
      .locator('tbody tr'),
  ).toHaveCount(5)
  await expect(detailsDialog.getByRole('cell', { name: '19:30:00', exact: true })).toHaveCount(5)
  await expect(detailsDialog.getByRole('cell', { name: '관리자', exact: true })).toHaveCount(2)
  await expect(
    detailsDialog.getByRole('cell', { name: '태블릿 이용이 어려워 관리자 등록', exact: true }),
  ).toHaveCount(2)
  const recordList = detailsDialog.getByRole('region', { name: '출석 내역 목록' })
  await expect(recordList).toBeVisible()
  expect(await recordList.evaluate((element) => element.scrollHeight)).toBe(
    await recordList.evaluate((element) => element.clientHeight),
  )
  await detailsDialog.getByRole('button', { name: '닫기', exact: true }).click()
  await choices.nth(1).click()
  await expect(detail).toContainText('기간 전체 총 4회')
  await expect(detail.locator('a[href$="/members/calendar-kim-four"]')).toHaveCount(1)
  await expect(detail.locator('a[href$="/members/calendar-kim-five"]')).toHaveCount(0)
  await expect(detail.getByRole('cell', { name: '2026-11-14, 출석', exact: true })).toBeVisible()
  await expect(detail.getByRole('cell', { name: '2026-11-12, 출석', exact: true })).toHaveCount(0)
  await detail.getByRole('button', { name: '상세 기록 보기' }).click()
  await expect(recordList.locator('tbody tr')).toHaveCount(4)
  expect(await recordList.evaluate((element) => element.scrollHeight)).toBe(
    await recordList.evaluate((element) => element.clientHeight),
  )
  await detailsDialog.getByRole('button', { name: '닫기', exact: true }).click()
  await applyRange(panel, { startDate: '2026-11-01', endDate: '2026-11-15' })
  await panel.getByLabel('이름', { exact: true }).fill('박서연')
  await expect(panel.getByText('검색 결과가 없습니다.', { exact: true })).toBeVisible()
  await expect(panel.getByRole('button', { name: '박서연 출석 기록 보기' })).toHaveCount(0)
  await expect(detail).toHaveCount(0)
  await panel.getByLabel('이름', { exact: true }).fill('없는회원')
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
  await expect(detail).not.toContainText('2024-12-01 ~ 2026-11-25')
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
    await expect(prompt).toHaveCSS('font-size', '13px')
    await expect(prompt).toHaveCSS('line-height', '18px')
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
      expect(metric.fontSize).toBe('13px')
      expect(metric.lineHeight).toBe('18px')
      expect(metric.gap).toBe(labelMetrics[0].gap)
      if (width >= 1280) expect(metric.y).toBe(labelMetrics[0].y)
    }
    await expect(panel.getByRole('heading', { name: '회원별 출석 목록' })).toBeVisible()
    await expect(panel.getByText(/^회원권 상태 기준일 /)).toHaveCount(0)
    await expect(panel.getByText(/^출석 조회 기간 \d{4}-/)).toHaveCount(0)
    const expiredCheckbox = panel.getByRole('checkbox', { name: '만료 회원 포함', exact: true })
    const expiredControl = expiredCheckbox.locator('..')
    await expect(panel.getByText('현재 회원권 상태 기준', { exact: true })).toHaveCount(0)
    await expect(expiredControl).toHaveCSS('height', '44px')
    await expect(expiredControl).toHaveCSS('border-top-width', '0px')
    const expiredBox = await expiredControl.boundingBox()
    expect(expiredBox).not.toBeNull()
    if (expiredBox) {
      expect(expiredBox.x).toBeGreaterThanOrEqual(0)
      expect(expiredBox.x + expiredBox.width).toBeLessThanOrEqual(width)
      if (width >= 1280) {
        const queryBox = await panel
          .getByRole('combobox', { name: '정렬', exact: true })
          .boundingBox()
        expect(queryBox?.y).toBe(expiredBox.y)
        expect(queryBox?.height).toBe(expiredBox.height)
      }
    }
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
      body: JSON.stringify({ ...measurements, labelMetrics }, null, 2),
      contentType: 'application/json',
    })
    await page.screenshot({
      path: testInfo.outputPath(`calendar-${width}-after.png`),
      fullPage: true,
    })
    await panel.getByLabel('시작일', { exact: true }).fill('2026-11-01')
    await panel.getByLabel('종료일', { exact: true }).fill('2026-11-15')
    await expect(panel.getByRole('button', { name: '조회', exact: true })).toHaveCount(0)
    await expect(choice).toHaveAttribute('aria-pressed', 'false')
    await expect(detail).toHaveCount(0)
    await choice.click()
    await expect(detail).toContainText('기간 전체 총 2회')
    await expect(detail).not.toContainText('2026-11-01 ~ 2026-11-15')
    expect(requests.all).toHaveLength(0)
    expect(requests.directory).toHaveLength(0)
  })
}

for (const retryKey of ['Enter', 'Space'] as const) {
  test(`회원 변경 뒤 늦은 상세를 격리하고 ${retryKey} 재시도의 초점을 보존한다`, async ({
    page,
  }, testInfo) => {
    const panel = await openCalendar(page)
    const gate = responseGate()
    const started = responseGate()
    const finished = responseGate()
    const lateRequests: Request[] = []
    let fulfillFailure: unknown
    await page.route('**/members/calendar-kim-four/attendances/range?*', async (route) => {
      lateRequests.push(route.request())
      started.resolve()
      await gate.promise
      const result = rangeResponse(new URL(route.request().url()))
      await route
        .fulfill({
          json: {
            ...result,
            memberId: 'calendar-kim-four',
            entries: result.entries.filter((entry) => entry.memberId === 'calendar-kim-four'),
          } satisfies AttendanceMemberRange,
        })
        .catch((error: unknown) => {
          fulfillFailure = error
        })
      finished.resolve()
    })
    const choices = panel.getByRole('button', { name: '김민준 출석 기록 보기', exact: true })
    const detail = panel.getByRole('region', { name: '선택 회원 출석 기록', exact: true })
    await choices.nth(1).click()
    await started.promise
    await expect(detail).toHaveAttribute('aria-busy', 'true')
    await expect(detail.getByRole('status')).toContainText('출석 기록을 불러오는 중입니다.')
    await expect(detail.getByText(/기간 전체 총/)).toHaveCount(0)
    await expectAttendanceJumpButtonsAbsent(panel)
    await choices.first().click()
    await expect(detail).toContainText('기간 전체 총 5회')
    gate.resolve()
    await finished.promise
    const lateRequest = lateRequests[0]
    if (!lateRequest) throw new Error('지연된 상세 요청이 시작되지 않았습니다.')
    const outcome = await lateResponseOutcome(lateRequest)
    if (outcome === 'delivered') expect(fulfillFailure).toBeUndefined()
    testInfo.annotations.push({ type: 'late-response', description: outcome })
    await expect(detail.locator('a[href$="/members/calendar-kim-five"]')).toHaveCount(1)
    await expect(detail.locator('a[href$="/members/calendar-kim-four"]')).toHaveCount(0)
    await expect(detail).toContainText('기간 전체 총 5회')
    await expect(choices.first()).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(detail.getByRole('link', { name: '김민준' })).toBeFocused()
    await page.route('**/members/calendar-kim-four/attendances/range?*', (route) =>
      route.fulfill({
        status: 503,
        json: { code: 'DATABASE_UNAVAILABLE' } satisfies { code: string },
      }),
    )
    await choices.nth(1).click()
    await expect(detail.getByRole('alert')).toContainText('불러오지 못했습니다')
    await expectAttendanceJumpButtonsAbsent(panel)
    await expect(detail.getByText(/기간 전체 총/)).toHaveCount(0)
    await page.unroute('**/members/calendar-kim-four/attendances/range?*')
    const retryGate = responseGate()
    await page.route('**/members/calendar-kim-four/attendances/range?*', async (route) => {
      await retryGate.promise
      const result = rangeResponse(new URL(route.request().url()))
      await route.fulfill({
        json: {
          ...result,
          memberId: 'calendar-kim-four',
          entries: result.entries.filter((entry) => entry.memberId === 'calendar-kim-four'),
        } satisfies AttendanceMemberRange,
      })
    })
    await choices.nth(1).focus()
    await page.keyboard.press('Tab')
    await expect(detail.getByRole('link', { name: '김민준' })).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(detail.getByRole('button', { name: '출석 기록 다시 불러오기' })).toBeFocused()
    await page.keyboard.press(retryKey)
    await expect(detail.getByRole('link', { name: '김민준' })).toBeFocused()
    await panel.getByLabel('이름', { exact: true }).focus()
    retryGate.resolve()
    await expect(detail).toContainText('기간 전체 총 4회')
    await expect(panel.getByLabel('이름', { exact: true })).toBeFocused()
  })
}

for (const lastMember of [false, true]) {
  test(`상세 재시도 재실패와 ${lastMember ? '문서' : '다음 행'}의 탭 경계를 유지한다`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 761, height: 900 })
    const panel = await openCalendar(page)
    const memberId = lastMember ? 'calendar-long' : 'calendar-kim-four'
    const started = responseGate()
    const gate = responseGate()
    let retryRequested = false
    let initialRequests = 0
    let retryRequests = 0
    await page.route(`**/members/${memberId}/attendances/range?*`, async (route) => {
      if (!retryRequested) initialRequests += 1
      if (retryRequested) {
        retryRequests += 1
        started.resolve()
        await gate.promise
      }
      await route.fulfill({
        status: 503,
        json: { code: 'DATABASE_UNAVAILABLE' } satisfies { code: string },
      })
    })
    await panel.locator('.attendance-calendar-workspace').evaluate((workspace) => {
      const next = document.createElement('button')
      next.textContent = '테스트 문서 다음 조작'
      workspace.after(next)
    })
    const choice = lastMember
      ? panel.getByRole('button', { name: '이하늘 출석 기록 보기' })
      : panel.getByRole('button', { name: '김민준 출석 기록 보기', exact: true }).nth(1)
    await choice.click()
    const detail = panel.getByRole('region', { name: '선택 회원 출석 기록', exact: true })
    const link = detail.getByRole('link', { name: lastMember ? '이하늘' : '김민준' })
    const retry = detail.getByRole('button', { name: '출석 기록 다시 불러오기' })
    await expect(detail.getByRole('alert')).toContainText('불러오지 못했습니다')
    await expect(detail.getByText(/기간 전체 총/)).toHaveCount(0)
    const requestsAfterInitialError = initialRequests
    await choice.focus()
    await page.keyboard.press('Tab')
    await expect(link).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(retry).toBeFocused()
    const retryNode = await retry.elementHandle()
    if (!retryNode) throw new Error('재시도 버튼을 찾지 못했습니다.')
    for (const width of [760, 761]) {
      await page.setViewportSize({ width, height: 900 })
      await expect
        .poll(() =>
          detail.evaluate((element) => Boolean(element.closest('.attendance-calendar-member'))),
        )
        .toBe(width === 760)
      await expect(retry).toBeFocused()
      expect(
        await retryNode.evaluate(
          (element) => element.isConnected && document.activeElement === element,
        ),
      ).toBe(true)
    }
    await page.keyboard.press('Tab')
    const next = lastMember
      ? panel.getByRole('button', { name: '테스트 문서 다음 조작' })
      : panel.getByRole('button', { name: '박서연 출석 기록 보기' })
    await expect(next).toBeFocused()
    await page.keyboard.press('Shift+Tab')
    await expect(retry).toBeFocused()
    expect(initialRequests).toBe(requestsAfterInitialError)
    retryRequested = true
    await page.keyboard.press('Enter')
    await started.promise
    await expect(detail).toHaveAttribute('aria-busy', 'true')
    await expect(link).toBeFocused()
    await expect(detail.getByText(/기간 전체 총/)).toHaveCount(0)
    gate.resolve()
    await expect(detail.getByRole('alert')).toContainText('불러오지 못했습니다')
    await expect(link).toBeFocused()
    await expect(detail.getByText(/기간 전체 총/)).toHaveCount(0)
    await page.keyboard.press('Tab')
    await expect(retry).toBeFocused()
    expect(retryRequests).toBe(1)
  })
}

test('조회가 실패해도 새 이름으로 자동 조회하고 마지막 실패 조건만 재시도한다', async ({
  page,
}) => {
  const panel = await openCalendar(page)
  await panel.getByRole('button', { name: '김민준 출석 기록 보기' }).first().click()
  const detail = panel.getByRole('region', { name: '선택 회원 출석 기록' })
  await expect(detail).toBeVisible()
  const gate = responseGate()
  const requests: string[] = []
  let retryRequested = false
  await page.route('**/api/admin/dojos/rouge-suwon/attendances/members?*', async (route) => {
    const url = new URL(route.request().url())
    requests.push(url.search)
    if (!retryRequested)
      return route.fulfill({ status: 503, json: { code: 'DATABASE_UNAVAILABLE' } })
    await gate.promise
    return route.fulfill({ json: membersResponse(url) })
  })
  const search = panel.getByLabel('이름', { exact: true })
  await search.fill('김민준')
  const error = panel.getByRole('alert').filter({ hasText: '출석 기록을 불러오지 못했습니다.' })
  await expect(error).toBeVisible()
  await expect(detail).toHaveCount(0)
  await expect(panel.getByText('검색 결과가 없습니다.', { exact: true })).toHaveCount(0)
  await search.fill('박서연')
  await expect.poll(() => new URLSearchParams(requests.at(-1)).get('q')).toBe('박서연')
  await expect(error).toBeVisible()
  const failedQuery = requests.at(-1)
  const previousRequests = requests.length
  retryRequested = true
  await error.getByRole('button', { name: '다시 조회', exact: true }).click()
  await expect(error.getByRole('button', { name: '조회 중…', exact: true })).toBeDisabled()
  await expect.poll(() => requests.length).toBe(previousRequests + 1)
  expect(requests.at(-1)).toBe(failedQuery)
  gate.resolve()
  const choice = panel.getByRole('button', { name: '박서연 출석 기록 보기' })
  await expect(choice).toHaveAttribute('aria-pressed', 'false')
  await expect(error).toHaveCount(0)
  await expect(detail).toHaveCount(0)
})

test('날짜 입력 오류에는 기존 상세를 유지하고 유효한 날짜가 적용되면 닫는다', async ({ page }) => {
  const requests = emptyRequests()
  const panel = await openCalendar(page, requests)
  const choice = panel.getByRole('button', { name: '김민준 출석 기록 보기' }).first()
  await choice.click()
  const detail = panel.getByRole('region', { name: '선택 회원 출석 기록' })
  await expect(detail).toContainText('기간 전체 총 5회')
  const previous = requests.list.length
  const end = panel.getByLabel('종료일', { exact: true })
  await end.fill('2026-09-30')
  await expect(panel.getByRole('alert')).toHaveText('종료일은 시작일과 같거나 이후여야 합니다.')
  await expect(detail).toContainText('기간 전체 총 5회')
  expect(requests.list).toHaveLength(previous)
  await end.fill('2026-11-14')
  await expect(choice).toHaveAttribute('aria-pressed', 'false')
  await expect(detail).toHaveCount(0)
  expect(queryConditions(requests.list.at(-1) ?? '')).not.toHaveProperty('selectedMemberId')
})

test('직접 선택한 A 상세는 B 선택 뒤 A 복귀에서 새 HTTP 요청으로 확인한다', async ({ page }) => {
  const requests = emptyRequests()
  const panel = await openCalendar(page, requests)
  const choices = panel.getByRole('button', { name: '김민준 출석 기록 보기', exact: true })
  const detail = panel.getByRole('region', { name: '선택 회원 출석 기록', exact: true })
  await choices.first().click()
  await expect(detail.locator('a[href$="/members/calendar-kim-five"]')).toHaveCount(1)
  await expect(detail).toContainText('기간 전체 총 5회')
  await choices.nth(1).click()
  await expect(detail.locator('a[href$="/members/calendar-kim-four"]')).toHaveCount(1)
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
  await expect(detail.locator('a[href$="/members/calendar-kim-five"]')).toHaveCount(1)
  await expect(detail).toContainText('기간 전체 총 5회')
  await expect(detail.locator('a[href$="/members/calendar-kim-four"]')).toHaveCount(0)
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

for (const { name, clickTarget, focusTarget } of [
  { name: '제거된' },
  { name: '제목 클릭으로 옮긴', clickTarget: '.page-heading h1', focusTarget: '#main-content' },
  { name: '바깥 클릭으로 해제한', clickTarget: '.nav-caption', focusTarget: 'body' },
]) {
  test(`지연 자동 재동기화에서 ${name} 초점을 구분한다`, async ({ page }) => {
    const panel = await openCalendar(page)
    const detailGate = responseGate()
    const detailStarted = responseGate()
    const summaryGate = responseGate()
    const summaryStarted = responseGate()
    await page.route('**/api/admin/dojos/rouge-suwon/attendances/members?*', async (route) => {
      summaryStarted.resolve()
      await summaryGate.promise
      const summary = membersResponse(new URL(route.request().url()))
      const response: AttendanceMembersResult = {
        ...summary,
        members: summary.members.map((member) =>
          member.memberId === 'calendar-kim-five' ? { ...member, count: 6 } : member,
        ),
      }
      await route.fulfill({ json: response })
    })
    await page.route('**/members/calendar-kim-five/attendances/range?*', async (route) => {
      detailStarted.resolve()
      await detailGate.promise
      const range = rangeResponse(new URL(route.request().url()))
      const entries = range.entries.filter((entry) => entry.memberId === 'calendar-kim-five')
      const first = entries[0]
      if (!first) throw new Error('합성 출석 기록이 없습니다.')
      const response: AttendanceMemberRange = {
        ...range,
        memberId: 'calendar-kim-five',
        entries: [
          {
            ...first,
            id: 'delayed-attendance',
            attendanceDate: '2026-11-13',
            checkedInAt: '2026-11-13T10:30:00.000Z',
          },
          ...entries,
        ],
      }
      await route.fulfill({ json: response })
    })
    const selected = panel
      .getByRole('button', { name: '김민준 출석 기록 보기', exact: true })
      .first()
    await selected.click()
    await detailStarted.promise
    await expect(selected).toBeFocused()
    const expectedFocus = focusTarget
      ? page.locator(focusTarget)
      : panel.getByLabel('이름', { exact: true })
    async function expectActiveElement() {
      expect(await expectedFocus.evaluate((element) => document.activeElement === element)).toBe(
        true,
      )
    }
    if (clickTarget) {
      await page.locator(clickTarget).click()
      await expectActiveElement()
    }
    detailGate.resolve()
    await summaryStarted.promise
    await expect(panel).toHaveAttribute('aria-busy', 'true')
    await expectActiveElement()
    summaryGate.resolve()
    await expect(panel.getByRole('region', { name: '선택 회원 출석 기록' })).toContainText(
      '기간 전체 총 6회',
    )
    await expectActiveElement()
  })
}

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
    return route.fulfill({ json: membersResponse(url, today, CALENDAR_TODAY) })
  })
  await panel.getByLabel('이름', { exact: true }).fill('김민준')
  await expect(panel).toHaveAttribute('aria-busy', 'false')
  const selected = panel.getByRole('button', { name: '김민준 출석 기록 보기', exact: true }).first()
  await expect(selected.getByText('만료', { exact: true })).toHaveCount(0)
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
  await selected.click()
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
  await expect(selected.getByText('만료', { exact: true })).toBeVisible()
  const detail = panel.getByRole('region', { name: '선택 회원 출석 기록', exact: true })
  await expect(detail).toContainText('기간 전체 총 5회')
  await expect(
    detail.getByRole('table', { name: '2026년 11월 출석 달력', exact: true }),
  ).toBeVisible()
  await expect(panel.getByRole('alert')).toHaveCount(0)
  await expect(panel.getByLabel('시작일', { exact: true })).toHaveValue(CALENDAR_RANGE.startDate)
  await expect(panel.getByLabel('종료일', { exact: true })).toHaveValue(CALENDAR_RANGE.endDate)
  expect(requests.list).toHaveLength(previousListRequests + 1)
})

for (const change of ['branch', 'permission'] as const) {
  test(`${change} 변경 뒤 늦은 회원 상세와 이전 지점 선택을 제거한다`, async ({
    page,
  }, testInfo) => {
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
    const gwangjuQueries: string[] = []
    await page.route('**/api/admin/dojos/rouge-gwangju/attendances/members?*', (route) => {
      const url = new URL(route.request().url())
      gwangjuQueries.push(url.search)
      const response: AttendanceMembersResult = {
        ...membersResponse(url),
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
    await panel.getByRole('checkbox', { name: '만료 회원 포함', exact: true }).check()
    await applyRange(panel)
    const gate = responseGate()
    const started = responseGate()
    const finished = responseGate()
    const lateRequests: Request[] = []
    let fulfillFailure: unknown
    await page.route('**/members/calendar-kim-five/attendances/range?*', async (route) => {
      lateRequests.push(route.request())
      started.resolve()
      await gate.promise
      const range = rangeResponse(new URL(route.request().url()))
      await route
        .fulfill({
          json: {
            ...range,
            memberId: 'calendar-kim-five',
            entries: range.entries.filter((entry) => entry.memberId === 'calendar-kim-five'),
          } satisfies AttendanceMemberRange,
        })
        .catch((error: unknown) => {
          fulfillFailure = error
        })
      finished.resolve()
    })
    async function verifyLateOutcome() {
      const lateRequest = lateRequests[0]
      if (!lateRequest) throw new Error('지연된 상세 요청이 시작되지 않았습니다.')
      const outcome = await lateResponseOutcome(lateRequest)
      if (outcome === 'delivered') expect(fulfillFailure).toBeUndefined()
      testInfo.annotations.push({ type: 'late-response', description: outcome })
    }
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
      await panel.getByLabel('이름', { exact: true }).fill('새 조건')
      await expect(page).toHaveURL(/\/login$/)
      await expect(page.getByRole('alert')).toContainText('관리 권한을 확인하지 못했습니다')
      gate.resolve()
      await finished.promise
      await verifyLateOutcome()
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
      attendancePanel(page).getByText('검색 결과가 없습니다.', { exact: true }),
    ).toBeVisible()
    await expect(
      attendancePanel(page).getByRole('checkbox', { name: '만료 회원 포함', exact: true }),
    ).not.toBeChecked()
    expect(queryConditions(gwangjuQueries[0])).toMatchObject({ includeExpired: 'false' })
    gate.resolve()
    await finished.promise
    await verifyLateOutcome()
    await expect(
      page.getByRole('button', { name: '김민준 출석 기록 보기', exact: true }),
    ).toHaveCount(0)
    await expect(
      page.getByRole('region', { name: '선택 회원 출석 기록', exact: true }),
    ).toHaveCount(0)
  })
}

test('늦게 도착한 프리셋 응답이 자정 후 새 직접 범위와 결과를 덮어쓰지 않는다', async ({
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
  await started.promise
  await expect(panel.getByRole('status')).toContainText('불러오는 중')
  await expect(panel.getByText('검색 결과가 없습니다.', { exact: true })).toHaveCount(0)
  await panel.getByLabel('시작일', { exact: true }).fill('2026-09-20')
  await panel.getByLabel('종료일', { exact: true }).fill('2026-09-30')
  gate.resolve()
  await expect(panel).toHaveAttribute('aria-busy', 'false')
  await expect(panel.getByLabel('시작일', { exact: true })).toHaveValue('2026-09-20')
  await expect(panel.getByLabel('종료일', { exact: true })).toHaveValue('2026-09-30')
  expect(queryConditions(requests.list.at(-1) ?? '')).toMatchObject({
    startDate: '2026-09-20',
    endDate: '2026-09-30',
    includeExpired: 'true',
  })
  expect(requests.all).toHaveLength(0)
})

test('출석 첫 조회는 만료를 제외하고 체크를 바꾸면 자동으로 결과를 갱신한다', async ({
  page,
}, testInfo) => {
  const requests = emptyRequests()
  await session(page)
  await attendanceRoutes(page, requests)
  await page.goto('/admin/suwon/attendance')
  const panel = attendancePanel(page)
  const checkbox = panel.getByRole('checkbox', { name: '만료 회원 포함', exact: true })
  const sort = panel.getByRole('combobox', { name: '정렬', exact: true })
  const expired = panel.getByText('만료', { exact: true })
  await expect(panel.getByRole('heading', { name: '회원별 출석 목록' })).toBeVisible()
  const checkboxLabel = panel.locator('label.attendance-expired-field')
  await expect(checkbox).not.toBeChecked()
  await expect(checkboxLabel).toHaveCSS('border-top-width', '0px')
  await expect(checkboxLabel).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
  await expect(expired).toHaveCount(0)
  expect(queryConditions(requests.list[0])).toMatchObject({ includeExpired: 'false' })

  await sort.focus()
  await expect(sort).toBeFocused()
  await page.keyboard.press('Shift+Tab')
  await expect(checkbox).toBeFocused()
  await page.keyboard.press('Space')
  await expect(checkbox).toBeChecked()
  await expect(expired).toBeVisible()
  expect(queryConditions(requests.list.at(-1) ?? '').includeExpired).toBe('true')

  await checkbox.uncheck()
  await expect(panel).toHaveAttribute('aria-busy', 'false')
  await expect(expired).toHaveCount(0)
  expect(queryConditions(requests.list.at(-1) ?? '').includeExpired).toBe('false')

  for (const width of [1280, 390, 320]) {
    await page.setViewportSize({ width, height: 844 })
    const bounds = await checkboxLabel.boundingBox()
    expect(bounds?.height).toBeGreaterThanOrEqual(44)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width,
    )
    await checkboxLabel.click({ position: { x: 40, y: 22 } })
    await expect(checkbox).toBeChecked()
    await panel.locator('.attendance-range-filter').screenshot({
      path: testInfo.outputPath(`expired-filter-${width}.png`),
    })
    await checkboxLabel.click({ position: { x: 40, y: 22 } })
    await expect(checkbox).not.toBeChecked()
  }
})

for (const includeExpired of [true, false]) {
  test(`주소에 명시된 만료 포함 ${includeExpired}와 이름을 첫 화면에 유지한다`, async ({
    page,
  }) => {
    const requests = emptyRequests()
    await session(page)
    await attendanceRoutes(page, requests)
    const query = new URLSearchParams({ includeExpired: String(includeExpired), q: '김민준' })
    await page.goto(`/admin/suwon/attendance?${query}`)
    const panel = attendancePanel(page)
    await expect(panel.getByLabel('이름', { exact: true })).toHaveValue('김민준')
    await expect(panel.getByRole('checkbox', { name: '만료 회원 포함', exact: true })).toBeChecked({
      checked: includeExpired,
    })
    await expect(
      panel.getByRole('button', { name: '김민준 출석 기록 보기', exact: true }),
    ).toHaveCount(includeExpired ? 2 : 1)
    expect(requests.list.length).toBeGreaterThan(0)
    for (const request of requests.list)
      expect(queryConditions(request)).toMatchObject({
        includeExpired: String(includeExpired),
        q: '김민준',
      })
  })
}

test('만료를 포함해도 기간 출석이 없으면 검색 결과 없음으로 표시한다', async ({ page }) => {
  const requests = emptyRequests()
  await session(page)
  await attendanceRoutes(page, requests)
  await page.route('**/api/admin/dojos/rouge-suwon/attendances/members?*', (route) => {
    const url = new URL(route.request().url())
    return route.fulfill({ json: { ...membersResponse(url), members: [] } })
  })
  await page.goto('/admin/suwon/attendance')
  const panel = attendancePanel(page)
  await expect(panel.getByText('검색 결과가 없습니다.', { exact: true })).toBeVisible()
  await panel.getByRole('checkbox', { name: '만료 회원 포함', exact: true }).check()
  await expect(panel.getByText('검색 결과가 없습니다.', { exact: true })).toBeVisible()
})

// 이름이 한글 조합 중일 때는 요청하지 않고 조합 종료 후 최신 조건을 함께 적용한다.
test('한글 조합이 끝난 뒤 최신 기간·이름·만료 조건을 적용하고 이름만 해제할 수 있다', async ({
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
    includeExpired: 'false',
  })
  const previousRequests = requests.list.length
  await search.dispatchEvent('compositionstart')
  await search.fill('민준')
  await includeExpired.uncheck()
  await panel.getByLabel('시작일', { exact: true }).fill('2026-11-01')
  await page.clock.runFor(500)
  expect(requests.list).toHaveLength(previousRequests)
  await search.dispatchEvent('compositionend')
  await expect(choices).toHaveCount(1)
  await expect(choices.first()).toHaveAccessibleDescription('2회')
  expect(queryConditions(requests.list.at(-1) ?? '')).toMatchObject({
    startDate: '2026-11-01',
    endDate: CALENDAR_RANGE.endDate,
    q: '민준',
    includeExpired: 'false',
  })
  await search.fill('')
  await expect(choices).toHaveCount(2)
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
  await expect(detail.locator('a[href$="/members/calendar-kim-five"]')).toHaveCount(1)
  const previousListRequests = requests.list.length
  await panel.getByRole('checkbox', { name: '만료 회원 포함', exact: true }).uncheck()
  await expect(
    panel.getByRole('button', { name: '김민준 출석 기록 보기', exact: true }),
  ).toHaveCount(1)
  await expect(detail).toHaveCount(0)
  await expectAttendanceJumpButtonsAbsent(panel)
  const remaining = panel.getByRole('button', { name: '김민준 출석 기록 보기', exact: true })
  await panel.getByRole('combobox', { name: '정렬', exact: true }).focus()
  await page.keyboard.press('Tab')
  await expect(remaining).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(panel.getByRole('button', { name: '박서연 출석 기록 보기' })).toBeFocused()
  await page.keyboard.press('Shift+Tab')
  await expect(remaining).toBeFocused()
  await expect(remaining).toHaveAttribute('aria-pressed', 'false')
  await expect(detail).toHaveCount(0)
  expect(requests.list).toHaveLength(previousListRequests + 1)
  expect(queryConditions(requests.list.at(-1) ?? '')).toMatchObject({
    includeExpired: 'false',
  })
  expect(requests.profiles).toHaveLength(0)
  await panel.getByRole('checkbox', { name: '만료 회원 포함', exact: true }).check()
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

test('이름 조건이 바뀌면 같은 회원이 남아도 닫고 정렬만 바꾸면 유지한다', async ({ page }) => {
  const requests = emptyRequests()
  const panel = await openCalendar(page, requests)
  const choice = panel.getByRole('button', { name: '박서연 출석 기록 보기' })
  const detail = panel.getByRole('region', { name: '선택 회원 출석 기록' })
  await choice.click()
  await expect(detail).toBeVisible()
  await panel.getByRole('combobox', { name: '정렬', exact: true }).selectOption('name')
  await expect(detail).toBeVisible()
  const name = panel.getByLabel('이름', { exact: true })
  await name.fill('박')
  await expect.poll(() => new URLSearchParams(requests.list.at(-1)).get('q')).toBe('박')
  await expect(choice).toHaveAttribute('aria-pressed', 'false')
  await expect(detail).toHaveCount(0)
  await name.fill('')
  await expect.poll(() => new URLSearchParams(requests.list.at(-1)).get('q')).toBe('')
  await expect(choice).toHaveAttribute('aria-pressed', 'false')
  await expect(detail).toHaveCount(0)
})

for (const [scenario, title] of [
  ['restore', '같은 상품에서 이름 검색을 해제해도 원래 회원을 다시 선택한다'],
  ['replace', '같은 상품에서 이름 검색을 해제하면 새로 고른 회원도 닫는다'],
  ['product', '상품에서 제외된 회원은 이름과 상품 조건을 되돌려도 선택하지 않는다'],
] as const) {
  test(`#350 ${title}`, async ({ page }) => {
    const requests = emptyRequests()
    const product: ManagedProduct = {
      id: 'month-three',
      branchId: 'rouge-suwon',
      name: '가상 3개월 상품',
      type: 'months',
      durationMonths: 3,
      weeklyAttendanceDays: 7,
      isActive: true,
      version: 1,
      salesTerms: '',
    }
    const otherProduct: ManagedProduct = { ...product, id: 'month-other', name: '가상 다른 상품' }
    await session(page)
    await attendanceRoutes(page, requests)
    await page.route('**/api/admin/dojos/rouge-suwon/products', (route) =>
      route.fulfill({ json: { branchId: product.branchId, products: [product, otherProduct] } }),
    )
    await page.route('**/api/admin/dojos/rouge-suwon/attendances/members?*', (route) => {
      const url = new URL(route.request().url())
      requests.list.push(url.search)
      const productIds = url.searchParams.get('productIds')?.split(',')
      url.searchParams.delete('productIds')
      const result = membersResponse(url)
      const response: AttendanceMembersResult = {
        ...result,
        members: productIds?.includes(otherProduct.id)
          ? result.members.filter((member) => member.memberId !== 'calendar-zero')
          : result.members,
        ...(productIds ? { productIds } : {}),
      }
      return route.fulfill({ json: response })
    })
    await page.goto('/admin/suwon/attendance')
    const panel = attendancePanel(page)
    async function setProduct(name: string) {
      await panel.getByRole('button', { name: '회원권 상품', exact: false }).click()
      const reset = panel.getByRole('button', { name: '전체 해제', exact: true })
      if (await reset.isVisible()) await reset.click()
      await panel
        .getByRole('listbox', { name: '회원권 상품 목록' })
        .getByRole('option', { name, exact: true })
        .click()
      await page.keyboard.press('Escape')
    }
    await setProduct(product.name)
    await expect(panel).toHaveAttribute('aria-busy', 'false')
    const original = panel.getByRole('button', { name: '박서연 출석 기록 보기', exact: true })
    await original.click()
    const details = panel.getByRole('region', { name: '선택 회원 출석 기록' })
    await expect(details.getByRole('link', { name: '박서연' })).toBeVisible()
    const name = panel.getByLabel('이름', { exact: true })
    const excludesSelection = scenario === 'product'
    await name.fill('김민준')
    if (excludesSelection) await setProduct(otherProduct.name)
    await expect(panel).toHaveAttribute('aria-busy', 'false')
    await expect(original).toHaveCount(0)
    await expect(details).toHaveCount(0)
    if (excludesSelection) {
      await setProduct(product.name)
      await name.fill('')
      await expect(panel).toHaveAttribute('aria-busy', 'false')
      await expect(original).toBeVisible()
      await expect(details).toHaveCount(0)
      expect(queryConditions(requests.list.at(-1) ?? '')).not.toHaveProperty('selectedMemberId')
      return
    }
    if (scenario === 'replace') {
      await panel
        .getByRole('button', { name: '김민준 출석 기록 보기', exact: true })
        .first()
        .click()
      await expect(details.getByRole('link', { name: '김민준' })).toBeVisible()
    }
    await name.fill('')
    await expect(panel).toHaveAttribute('aria-busy', 'false')
    await expect(details).toHaveCount(0)
    expect(queryConditions(requests.list.at(-1) ?? '')).toMatchObject({ productIds: product.id })
  })
}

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
  await expect(detail.locator('a[href$="/members/calendar-kim-five"]')).toHaveCount(1)
  const previousListRequests = requests.list.length
  today = '2026-11-26'
  await panel.getByLabel('이름', { exact: true }).fill('박서연')
  await panel.getByRole('checkbox', { name: '만료 회원 포함', exact: true }).uncheck()
  await expect(
    panel.getByRole('button', { name: '박서연 출석 기록 보기', exact: true }),
  ).toBeVisible()
  await expect(detail).toHaveCount(0)
  expect(requests.list).toHaveLength(previousListRequests + 1)
  expect(queryConditions(requests.list.at(-1) ?? '')).toMatchObject({
    q: '박서연',
    includeExpired: 'false',
  })
  expect(requests.profiles).toHaveLength(0)
  await panel.getByLabel('이름', { exact: true }).fill('')
  await panel.getByRole('checkbox', { name: '만료 회원 포함', exact: true }).check()
  const restored = panel.getByRole('button', { name: '김민준 출석 기록 보기', exact: true }).first()
  await expect(restored).toHaveAttribute('aria-pressed', 'false')
  await expect(restored.getByText('만료', { exact: true })).toBeVisible()
  await expect(detail).toHaveCount(0)
  expect(requests.list).toHaveLength(previousListRequests + 2)
  expect(queryConditions(requests.list.at(-1) ?? '')).not.toHaveProperty('selectedMemberId')
  expect(requests.profiles).toHaveLength(0)
})

function navigationAttendance(memberId: string, day: string): AttendanceEntry {
  return {
    id: `${memberId}-${day}`,
    memberId,
    name: '가상회원',
    attendanceDate: day,
    checkedInAt: day + 'T03:00:00.000Z',
    source: 'kiosk',
    reason: '',
    version: 1,
  }
}

async function openNavigationFixture(
  page: Page,
  requests: Requests,
  options: {
    records?: boolean
    longReason?: string
    recordCount?: number
    rich?: boolean
    memberCount?: number
    status?: AttendanceMember['status']
  } = {},
) {
  await session(page)
  await attendanceRoutes(page, requests)
  const members: AttendanceMember[] = Array.from(
    { length: options.memberCount ?? 35 },
    (_, index) => ({
      memberId: `navigation-${String(index + 1).padStart(2, '0')}`,
      name: `가상회원${String(index + 1).padStart(2, '0')}${index === 17 || (options.rich && index === 34) ? '아주긴이름을가진합성회원' : ''}`,
      phoneLast4: '1234',
      count: options.rich && index === 34 ? 123 : 1,
      expired: Boolean(options.rich && index === 34),
      status: options.status,
      ...(options.rich && index === 34
        ? { contract: { type: 'sessions', remainingSessions: 123456789 } }
        : {}),
    }),
  )
  function entriesFor(url: URL, memberId: string): AttendanceEntry[] {
    if (options.rich && memberId === 'navigation-35') {
      const range = membersResponse(url)
      return Array.from({ length: 123 }, (_, index): AttendanceEntry => {
        const day = new Date(Date.parse(`${range.endDate}T00:00:00Z`) - index * 86_400_000)
          .toISOString()
          .slice(0, 10)
        return {
          id: `rich-entry-${index}`,
          memberId,
          name: '가상회원',
          attendanceDate: day,
          checkedInAt: `${day}T03:00:00.000Z`,
          source: 'kiosk',
          reason: '',
          version: 1,
        }
      }).filter((entry) => entry.attendanceDate >= range.startDate)
    }
    const range = membersResponse(url)
    if (!options.records || range.startDate > CALENDAR_RANGE.endDate)
      return [
        navigationAttendance(
          memberId,
          range.startDate === CALENDAR_RANGE.startDate ? range.startDate : range.endDate,
        ),
      ]
    const recordCount = options.recordCount ?? 45
    return Array.from({ length: recordCount }, (_, index): AttendanceEntry => {
      const kioskName = index === 2 ? null : '가상 입구'
      const manualReason = index === 1 ? '가상 수동 출석' : ''
      const day = options.records
        ? new Date(Date.UTC(2026, 9, 1 + index)).toISOString().slice(0, 10)
        : range.endDate
      return {
        id: `navigation-entry-${index}`,
        memberId,
        name: '가상회원',
        attendanceDate: day,
        checkedInAt: `${day}T03:00:00.000Z`,
        source: index === 1 ? 'admin' : 'kiosk',
        reason: index === recordCount - 1 ? (options.longReason ?? manualReason) : manualReason,
        version: index === 0 ? 2 : 1,
        details: {
          registrantName: index === 1 ? '가상 관리자' : kioskName,
          productName: index === 0 ? '가상 1개월권' : null,
          corrected: index === 0,
        },
      }
    }).filter(
      (entry) => entry.attendanceDate >= range.startDate && entry.attendanceDate <= range.endDate,
    )
  }
  await page.route('**/api/admin/dojos/rouge-suwon/attendances/members?*', (route) => {
    const url = new URL(route.request().url())
    requests.list.push(url.search)
    const count = entriesFor(url, 'navigation-01').length
    function countFor(member: AttendanceMember) {
      if (options.rich && member.memberId === 'navigation-35')
        return entriesFor(url, member.memberId).length
      if (options.records) return count
      return member.count
    }
    const result = membersResponse(url)
    const rows = members
      .filter((member) => result.includeExpired || !member.expired)
      .map((member) => ({ ...member, count: countFor(member) }))
    return route.fulfill({
      json: { ...result, members: rows } satisfies AttendanceMembersResult,
    })
  })
  await page.route('**/api/admin/dojos/rouge-suwon/members/*/attendances/range?*', (route) => {
    const url = new URL(route.request().url())
    const memberId = url.pathname.split('/')[6]
    requests.members.push(`${memberId}${url.search}`)
    return route.fulfill({
      json: {
        ...rangeResponse(url),
        memberId,
        entries: entriesFor(url, memberId),
      } satisfies AttendanceMemberRange,
    })
  })
  await page.goto('/admin/suwon/attendance')
  const panel = attendancePanel(page)
  if (options.rich) {
    await panel.getByRole('checkbox', { name: '만료 회원 포함', exact: true }).check()
  }
  await expect(panel.getByRole('button', { name: /가상회원.* 출석 기록 보기/ })).toHaveCount(
    options.memberCount ?? 35,
  )
  return panel
}

for (const width of [761, 768, 1024, 1280, 1440]) {
  test(`${width}px 가용 높이와 실제 키보드 순서`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 1500 })
    const requests = emptyRequests()
    const panel = await openNavigationFixture(page, requests)
    await applyRange(panel)
    const list = panel.getByRole('group', { name: '회원별 출석 목록' })
    const initial = await list.evaluate((element) => ({
      height: element.clientHeight,
      scrollHeight: element.scrollHeight,
    }))
    expect(initial.height).toBeGreaterThanOrEqual(88)
    expect(initial.scrollHeight).toBeGreaterThan(initial.height)
    await expectAttendanceJumpButtonsAbsent(panel)
    const measureScroll = () =>
      list.evaluate((element) => {
        const workspace = element.closest('.attendance-calendar-workspace')
        if (!workspace) throw new Error('출석 목록과 상세 영역을 찾지 못했습니다.')
        const workspaceBottom = workspace.getBoundingClientRect().bottom + window.scrollY
        return {
          list: element.scrollTop,
          document: window.scrollY,
          heightBelowWorkspace: document.documentElement.scrollHeight - workspaceBottom,
        }
      })
    const middleMemberId = 'navigation-18'
    const middleMemberGate = responseGate()
    await page.route(`**/members/${middleMemberId}/attendances/range?*`, async (route) => {
      await middleMemberGate.promise
      await route.fallback()
    })
    for (const input of ['keyboard', 'pointer'] as const) {
      for (const index of [1, 18, 35]) {
        const number = String(index).padStart(2, '0')
        const memberId = `navigation-${number}`
        const name = `가상회원${number}${index === 18 ? '아주긴이름을가진합성회원' : ''}`
        const choice = panel.getByRole('button', { name: `${name} 출석 기록 보기` })
        await choice.scrollIntoViewIfNeeded()
        if (input === 'keyboard') await choice.focus()
        const beforeSelection = await measureScroll()
        const detail = panel.getByRole('region', { name: '선택 회원 출석 기록' })
        const holdResponse = input === 'keyboard' && memberId === middleMemberId
        try {
          if (input === 'keyboard') await page.keyboard.press('Enter')
          if (input === 'pointer') await choice.click()
          await expect(choice).toBeFocused()
          if (holdResponse) {
            await expect(detail).toHaveAttribute('aria-busy', 'true')
            await expect(detail.getByRole('status')).toContainText('출석 기록을 불러오는 중입니다.')
            expect(beforeSelection.document).toBe(0)
            const whileLoading = await measureScroll()
            expect(whileLoading.list).toBe(beforeSelection.list)
            expect(whileLoading.document).toBe(beforeSelection.document)
          }
        } finally {
          if (holdResponse) middleMemberGate.resolve()
        }
        await expect(detail.locator(`a[href$="/members/${memberId}"]`)).toHaveCount(1)
        await expect(detail).toContainText('기간 전체 총 1회')
        await expect(detail.getByRole('columnheader')).toHaveCount(7)
        await expectAttendanceJumpButtonsAbsent(panel)
        await expect(detail.locator('.attendance-calendar-period')).toHaveCount(0)
        if (holdResponse) {
          await expect
            .poll(async () =>
              Math.abs(
                (await measureScroll()).heightBelowWorkspace - beforeSelection.heightBelowWorkspace,
              ),
            )
            .toBeLessThanOrEqual(1)
        }
        const afterSelection = await measureScroll()
        await testInfo.attach(`${memberId}-${input}-selection-scroll.json`, {
          body: JSON.stringify({ beforeSelection, afterSelection }),
          contentType: 'application/json',
        })
        expect(afterSelection.document).toBe(beforeSelection.document)
        await detail.getByRole('combobox', { name: '출석 월' }).selectOption('2026-10')
        const stableUrl = page.url()
        const stableRequests = JSON.stringify(requests)
        const boxes = await list.evaluate((element) => {
          const detail = document.querySelector('.attendance-calendar-selection')
          return {
            listBottom: element.getBoundingClientRect().bottom,
            detailBottom: detail?.getBoundingClientRect().bottom,
            nested: element.contains(detail),
          }
        })
        expect(boxes.nested).toBe(false)
        expect(boxes.detailBottom).toBeLessThanOrEqual(boxes.listBottom + 1)
        await page.keyboard.press('Tab')
        const link = detail.getByRole('link', { name })
        await expect(link).toBeFocused()
        await expect(link).toBeInViewport()
        await page.keyboard.press('Shift+Tab')
        await expect(choice).toBeFocused()
        await expect(choice).toBeInViewport({ ratio: 1 })
        expect((await choice.boundingBox())?.height).toBe(44)
        await page.keyboard.press('Tab')
        await page.keyboard.press('Tab')
        await expect(detail.getByRole('combobox', { name: '출석 월' })).toBeFocused()
        await page.keyboard.press('Tab')
        await expect(detail.getByRole('button', { name: '상세 기록 보기' })).toBeFocused()
        if (index < 35) {
          await page.keyboard.press('Tab')
          await expect(
            panel.getByRole('button', {
              name: `가상회원${String(index + 1).padStart(2, '0')}${index === 17 ? '아주긴이름을가진합성회원' : ''} 출석 기록 보기`,
            }),
          ).toBeFocused()
          await page.keyboard.press('Shift+Tab')
          await expect(detail.getByRole('button', { name: '상세 기록 보기' })).toBeFocused()
        }
        expect(page.url()).toBe(stableUrl)
        expect(JSON.stringify(requests)).toBe(stableRequests)
        await expect(detail.getByRole('combobox', { name: '출석 월' })).toHaveValue('2026-10')
      }
    }
    const last = panel.getByRole('button', { name: '가상회원35 출석 기록 보기', exact: true })
    await verifyAdminListScroll(page, 'attendance-members', last, 'list')
    await page.screenshot({ path: testInfo.outputPath(`attendance-${width}.png`) })
  })
}

test('마지막 비선택 행 다음 Tab은 상세를 다시 방문하지 않는다', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  const requests = emptyRequests()
  const panel = await openNavigationFixture(page, requests)
  await panel.getByRole('button', { name: '가상회원01 출석 기록 보기' }).click()
  const detail = panel.getByRole('region', { name: '선택 회원 출석 기록' })
  await expect(detail).toContainText('기간 전체 총 1회')
  await panel.locator('.attendance-calendar-workspace').evaluate((workspace) => {
    const next = document.createElement('button')
    next.textContent = '테스트 문서 다음 조작'
    workspace.after(next)
  })
  const last = panel.getByRole('button', { name: '가상회원35 출석 기록 보기' })
  const next = panel.getByRole('button', { name: '테스트 문서 다음 조작' })
  await next.click()
  await expect(next).toBeFocused()
  await page.keyboard.press('Shift+Tab')
  await expect(last).toBeFocused()
  await last.focus()
  const count = requests.members.length
  await page.keyboard.press('Tab')
  await expect(next).toBeFocused()
  await page.keyboard.press('Shift+Tab')
  await expect(last).toBeFocused()
  expect(requests.members).toHaveLength(count)
  await expect(detail.locator('a[href$="/members/navigation-01"]')).toHaveCount(1)
})

test('필터 변경으로 상세를 닫는 동안 목록 재조회는 위치를 복원하고 비선택 행 탐색은 선택 행으로 되감지 않는다', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  const requests = emptyRequests()
  const panel = await openNavigationFixture(page, requests)
  const list = panel.getByRole('group', { name: '회원별 출석 목록' })
  const selected = panel.getByRole('button', {
    name: '가상회원18아주긴이름을가진합성회원 출석 기록 보기',
  })
  await selected.click()
  await expect(panel.getByRole('region', { name: '선택 회원 출석 기록' })).toContainText(
    '기간 전체 총 1회',
  )
  const saved = await list.evaluate((element) => element.scrollTop)
  expect(saved).toBeGreaterThan(0)
  const gate = responseGate()
  const started = responseGate()
  await page.route('**/api/admin/dojos/rouge-suwon/attendances/members?*', async (route) => {
    started.resolve()
    await gate.promise
    await route.fallback()
  })
  const priorRequests = requests.list.length
  await panel.getByRole('checkbox', { name: '만료 회원 포함', exact: true }).check()
  await started.promise
  await expect(list).toHaveCount(0)
  gate.resolve()
  await expect.poll(() => requests.list.length).toBeGreaterThan(priorRequests)
  await expect(panel).toHaveAttribute('aria-busy', 'false')
  await expect(selected).toHaveAttribute('aria-pressed', 'false')
  await expect(panel.getByRole('region', { name: '선택 회원 출석 기록' })).toHaveCount(0)
  await expect.poll(() => list.evaluate((element) => element.scrollTop)).toBe(saved)
  const other = panel.getByRole('button', { name: '가상회원35 출석 기록 보기' })
  await other.focus()
  const explored = await list.evaluate((element) => element.scrollTop)
  expect(explored).toBeGreaterThan(saved)
  await page.keyboard.press('Shift+Tab')
  await expect(panel.getByRole('button', { name: '가상회원34 출석 기록 보기' })).toBeFocused()
  expect(await list.evaluate((element) => element.scrollTop)).toBeGreaterThan(saved)
  await expect(selected).toHaveAttribute('aria-pressed', 'false')
})

test('빈 결과 다음 조회에는 이전 목록 스크롤 위치를 사용하지 않는다', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  const requests = emptyRequests()
  const panel = await openNavigationFixture(page, requests)
  const list = panel.getByRole('group', { name: '회원별 출석 목록' })
  const saved = await list.evaluate((element) => {
    element.scrollTop = element.scrollHeight
    return element.scrollTop
  })
  expect(saved).toBeGreaterThan(0)
  await page.route('**/api/admin/dojos/rouge-suwon/attendances/members?*', async (route) => {
    const url = new URL(route.request().url())
    if (url.searchParams.get('q') !== '결과없음') return route.fallback()
    requests.list.push(url.search)
    return route.fulfill({
      json: { ...membersResponse(url), members: [] } satisfies AttendanceMembersResult,
    })
  })
  const search = panel.getByLabel('이름', { exact: true })
  await search.fill('결과없음')
  await expect(panel.getByText('검색 결과가 없습니다.', { exact: true })).toBeVisible()
  await expect(list).toHaveCount(0)
  await search.fill('')
  const priorRequests = requests.list.length
  await expect.poll(() => requests.list.length).toBeGreaterThan(priorRequests)
  await expect(panel).toHaveAttribute('aria-busy', 'false')
  await expect(panel.getByRole('button', { name: /가상회원.* 출석 기록 보기/ })).toHaveCount(35)
  expect(await list.evaluate((element) => element.scrollTop)).toBe(0)
})

for (const width of [320, 390, 760]) {
  test(`${width}px 선택 행 아래에 단일 인라인 상세`, async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width, height: 844 }, hasTouch: true })
    try {
      const page = await context.newPage()
      const requests = emptyRequests()
      const panel = await openNavigationFixture(page, requests)
      await expect(panel.getByRole('button', { name: '조회', exact: true })).toHaveCount(0)
      await expectAttendanceJumpButtonsAbsent(panel)
      const choice = panel.getByRole('button', { name: '가상회원01 출석 기록 보기' })
      await choice.tap()
      const detail = panel.getByRole('region', { name: '선택 회원 출석 기록' })
      await expect(detail).toHaveCount(1)
      await expect(detail.locator('a[href$="/members/navigation-01"]')).toHaveCount(1)
      await expect(detail).toContainText('기간 전체 총 1회')
      await expect(detail.getByRole('columnheader')).toHaveCount(7)
      const list = panel.getByRole('group', { name: '회원별 출석 목록' })
      expect(
        await list.evaluate((element) => element.scrollHeight - element.clientHeight),
      ).toBeLessThanOrEqual(1)
      const row = await choice.boundingBox()
      const detailBox = await detail.boundingBox()
      expect(row?.height).toBe(44)
      expect(detailBox?.y).toBeGreaterThanOrEqual((row?.y ?? 0) + 44)
      expect(
        await choice.evaluate((element) =>
          Boolean(
            element
              .closest('.attendance-calendar-member')
              ?.querySelector('.attendance-calendar-selection'),
          ),
        ),
      ).toBe(true)
      await expectAttendanceJumpButtonsAbsent(panel)
      await choice.focus()
      await page.keyboard.press('Tab')
      await expect(detail.getByRole('link', { name: '가상회원01' })).toBeFocused()
    } finally {
      await context.close()
    }
  })
}

test('목록 휠과 문서 스크롤은 독립적으로 움직인다', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  const requests = emptyRequests()
  const panel = await openNavigationFixture(page, requests)
  await panel.getByRole('button', { name: '가상회원01 출석 기록 보기' }).click()
  const detail = panel.getByRole('region', { name: '선택 회원 출석 기록' })
  await expect(detail).toContainText('기간 전체 총 1회')
  const list = panel.getByRole('group', { name: '회원별 출석 목록' })
  // hover가 목록을 화면에 넣은 뒤 휠 입력의 이동량만 비교한다.
  await list.hover()
  const before = await list.evaluate((element) => ({
    top: element.scrollTop,
    y: window.scrollY,
  }))
  const detailTop = await detail.evaluate((element) => element.getBoundingClientRect().top)
  await page.mouse.wheel(0, 500)
  await expect.poll(() => list.evaluate((element) => element.scrollTop)).toBeGreaterThan(before.top)
  expect(await page.evaluate(() => window.scrollY)).toBe(before.y)
  expect(await detail.evaluate((element) => element.getBoundingClientRect().top)).toBe(detailTop)
})

for (const width of [761, 768]) {
  test(`${width}px 가용 높이와 여덟 행·한 줄 유형 배지`, async ({ page }) => {
    await page.setViewportSize({ width, height: 1300 })
    const panel = await openNavigationFixture(page, emptyRequests(), { rich: true })
    await applyRange(panel, LONG_CALENDAR_RANGE)
    const list = panel.getByRole('group', { name: '회원별 출석 목록' })
    const measurement = await list.evaluate((element) => {
      const style = getComputedStyle(element)
      const contentHeight =
        element.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom)
      const bounds = element.getBoundingClientRect()
      const rows = Array.from(element.querySelectorAll('.attendance-calendar-member-choice')).slice(
        0,
        8,
      )
      const panel = element.closest('.panel')!
      const main = panel.closest('main')!
      const footer = main.parentElement!.querySelector('footer')!
      const afterList =
        panel.getBoundingClientRect().bottom -
        bounds.bottom +
        parseFloat(getComputedStyle(panel).marginBottom) +
        parseFloat(getComputedStyle(main).paddingBottom)
      return {
        contentHeight,
        availableHeight:
          innerHeight - (bounds.top + scrollY) - footer.getBoundingClientRect().height - afterList,
        rows: rows.map((row) => {
          const box = row.getBoundingClientRect()
          return { height: box.height, top: box.top - bounds.top, bottom: box.bottom - bounds.top }
        }),
      }
    })
    expect(measurement.contentHeight).toBeGreaterThanOrEqual(352)
    expect(Math.abs(measurement.contentHeight - measurement.availableHeight)).toBeLessThanOrEqual(1)
    expect(measurement.rows).toHaveLength(8)
    for (const row of measurement.rows) {
      expect(row.height).toBe(44)
      expect(row.top).toBeGreaterThanOrEqual(0)
      expect(row.bottom).toBeLessThanOrEqual(measurement.contentHeight)
    }
    const last = panel.getByRole('button', {
      name: '가상회원35아주긴이름을가진합성회원 출석 기록 보기',
    })
    await last.scrollIntoViewIfNeeded()
    await expect(last).toContainText('만료')
    await expect(last).toContainText('123회')
    const badge = last.locator('.truncated-text').first()
    const size = await badge.evaluate((element) => ({
      height: element.getBoundingClientRect().height,
      width: element.clientWidth,
      scrollWidth: element.scrollWidth,
      whiteSpace: getComputedStyle(element).whiteSpace,
      overflow: getComputedStyle(element).textOverflow,
    }))
    expect(size.whiteSpace).toBe('nowrap')
    expect(size.overflow).toBe('ellipsis')
    expect(size.scrollWidth).toBeGreaterThan(size.width)
    expect(await last.evaluate((element) => element.getBoundingClientRect().height)).toBe(44)
  })
}

test('761px 터치에서 긴 이름·만료·세 자리 횟수·긴 배지가 한 행에 유지된다', async ({ browser }) => {
  const context = await browser.newContext({
    viewport: { width: 761, height: 900 },
    hasTouch: true,
  })
  try {
    const page = await context.newPage()
    const panel = await openNavigationFixture(page, emptyRequests(), { rich: true })
    await applyRange(panel, LONG_CALENDAR_RANGE)
    const choice = panel.getByRole('button', {
      name: '가상회원35아주긴이름을가진합성회원 출석 기록 보기',
    })
    await choice.scrollIntoViewIfNeeded()
    await expect(choice).toHaveAccessibleDescription('123회 횟수권 남은 123456789회 만료')
    await expect(choice).toContainText('만료')
    await expect(choice).toContainText('123회')
    const badge = choice.locator('.truncated-text').first()
    const measurement = await badge.evaluate((element) => ({
      width: element.clientWidth,
      scrollWidth: element.scrollWidth,
      whiteSpace: getComputedStyle(element).whiteSpace,
      textOverflow: getComputedStyle(element).textOverflow,
    }))
    expect(measurement.whiteSpace).toBe('nowrap')
    expect(measurement.textOverflow).toBe('ellipsis')
    expect(measurement.scrollWidth).toBeGreaterThan(measurement.width)
    expect(await choice.evaluate((element) => element.getBoundingClientRect().height)).toBe(44)
    await choice.tap()
    await expect(choice).toHaveAttribute('aria-pressed', 'true')
    const detail = panel.getByRole('region', { name: '선택 회원 출석 기록' })
    await expect(detail.locator('a[href$="/members/navigation-35"]')).toHaveCount(1)
    await expect(detail).toContainText('기간 전체 총 123회')
    await expect(detail.getByRole('columnheader')).toHaveCount(7)
    await expectAttendanceJumpButtonsAbsent(panel)
    const list = panel.getByRole('group', { name: '회원별 출석 목록' })
    const listBox = await list.boundingBox()
    const detailBox = await detail.boundingBox()
    if (!listBox || !detailBox) throw new Error('목록과 상세 영역을 찾지 못했습니다.')
    expect(detailBox.x).toBeGreaterThanOrEqual(listBox.x + listBox.width)
  } finally {
    await context.close()
  }
})

test('출석 모달의 5행 스크롤과 회원 목록 및 문서 스크롤을 분리한다', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  const requests = emptyRequests()
  const apiRequests: string[] = []
  page.on('request', (request) => {
    const url = new URL(request.url())
    if (url.pathname.startsWith('/api/')) apiRequests.push(`${request.method()} ${url.pathname}`)
  })
  const panel = await openNavigationFixture(page, requests, { records: true, memberCount: 100 })
  await applyRange(panel)
  const choice = panel.getByRole('button', { name: '가상회원01 출석 기록 보기' })
  await choice.click()
  const detail = panel.getByRole('region', { name: '선택 회원 출석 기록' })
  await expect(detail).toContainText('기간 전체 총 45회')
  const url = page.url()
  const apiCount = apiRequests.length
  const toggle = detail.getByRole('button', { name: '상세 기록 보기' })
  const dialog = page.getByRole('dialog', { name: '상세 출석 기록' })
  const records = dialog.getByRole('region', { name: '출석 내역 목록' })
  const summaryTotal = detail.locator('.attendance-calendar-total')
  const collapsedHeight = await detail.evaluate((element) => element.getBoundingClientRect().height)
  const list = panel.getByRole('group', { name: '회원별 출석 목록' })
  const measureLayout = () =>
    list.evaluate((element) => {
      const detail = element
        .closest('.attendance-calendar-workspace')
        ?.querySelector('.attendance-calendar-selection')
      if (!detail) throw new Error('선택 회원의 상세 영역을 찾지 못했습니다.')
      return {
        listHeight: element.clientHeight,
        listY: element.scrollTop,
        detailHeight: detail.getBoundingClientRect().height,
      }
    })
  const beforeModal = await measureLayout()
  await expect(choice.locator('.truncated-text').first()).toHaveCSS('font-size', '14px')
  await expect(choice.locator('.attendance-calendar-member-count')).toHaveCSS('line-height', '20px')
  await expect(panel.getByText('현재 회원권 유형', { exact: true })).toHaveCSS('font-size', '13px')
  await expect(detail.locator('h3')).toHaveCSS('line-height', '24px')
  await expect(detail.locator('.attendance-calendar-grid th').first()).toHaveCSS(
    'font-size',
    '13px',
  )
  await toggle.click()
  await expect(records).toBeVisible()
  await expect(dialog.locator('.attendance-details-facts dt').first()).toHaveCSS(
    'font-size',
    '13px',
  )
  await expect(dialog.locator('.attendance-details-facts dd').first()).toHaveCSS(
    'font-size',
    '14px',
  )
  await expect(records.getByRole('columnheader').first()).toHaveCSS('line-height', '18px')
  await expect(records.getByRole('cell').first()).toHaveCSS('line-height', '20px')
  await expect(records.getByRole('columnheader')).toHaveText([
    '출석일',
    '출석 시각',
    '정정 여부',
    '등록 경로',
    '등록자·기기',
    '당시 회원권',
    '사유',
  ])
  await expect(records.getByRole('row').nth(1).getByRole('cell')).toHaveText([
    '2026-10-01',
    '12:00:00',
    '정정됨',
    '태블릿',
    '가상 입구',
    '가상 1개월권',
    '—',
  ])
  await expect(records.getByRole('row').nth(2).getByRole('cell')).toHaveText([
    '2026-10-02',
    '12:00:00',
    '—',
    '관리자',
    '가상 관리자',
    '—',
    '가상 수동 출석',
  ])
  await expect(records.getByRole('row').nth(3).getByRole('cell').nth(4)).toHaveText('—')
  const fullRows = () =>
    records.evaluate((area) => {
      const bounds = area.getBoundingClientRect()
      return Array.from(area.querySelectorAll('tbody tr')).filter(
        (row) => row.getBoundingClientRect().bottom <= bounds.bottom,
      ).length
    })
  await expect.poll(fullRows).toBe(5)
  await records.hover()
  const modalTop = await dialog.evaluate((element) => element.scrollTop)
  const documentTop = await page.evaluate(() => window.scrollY)
  const beforeWheel = await records.evaluate((element) => element.scrollTop)
  await page.mouse.wheel(0, 150)
  await expect.poll(() => records.evaluate((element) => element.scrollTop)).toBe(beforeWheel + 150)
  expect(await dialog.evaluate((element) => element.scrollTop)).toBe(modalTop)
  expect(await page.evaluate(() => window.scrollY)).toBe(documentTop)
  await records.focus()
  await page.keyboard.press('End')
  await expect(records.getByRole('row').last()).toBeInViewport()
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await expect(toggle).toBeFocused()
  await expectAttendanceJumpButtonsAbsent(panel)
  await expect.poll(measureLayout).toEqual(beforeModal)
  expect(await list.evaluate((element) => element.scrollHeight)).toBeGreaterThan(
    await list.evaluate((element) => element.clientHeight),
  )
  await expect(detail.locator('h3 a')).toBeVisible()
  await expect(summaryTotal).toBeVisible()
  await list.hover()
  const initial = await list.evaluate((element) => ({
    top: element.scrollTop,
    y: window.scrollY,
    detailTop: document.querySelector('.attendance-calendar-selection')?.getBoundingClientRect()
      .top,
  }))
  await page.mouse.wheel(0, 500)
  await expect
    .poll(() => list.evaluate((element) => element.scrollTop))
    .toBeGreaterThan(initial.top)
  expect(await page.evaluate(() => window.scrollY)).toBe(initial.y)
  expect(await detail.evaluate((element) => element.getBoundingClientRect().top)).toBe(
    initial.detailTop,
  )
  await list.evaluate((element) => {
    element.scrollTop = element.scrollHeight
  })
  const atEnd = await page.evaluate(() => window.scrollY)
  await page.mouse.wheel(0, 400)
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  )
  expect(await page.evaluate(() => window.scrollY)).toBe(atEnd)
  const positions = await detail.evaluate((element) => ({
    panel: element.getBoundingClientRect().top,
    link: element.querySelector('h3 a')?.getBoundingClientRect().top,
    total: element.querySelector('.attendance-calendar-total')?.getBoundingClientRect().top,
    y: window.scrollY,
  }))
  await page.mouse.move(1260, 700)
  await page.mouse.wheel(0, 500)
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(positions.y)
  const moved = await detail.evaluate((element) => ({
    panel: element.getBoundingClientRect().top,
    link: element.querySelector('h3 a')?.getBoundingClientRect().top,
    total: element.querySelector('.attendance-calendar-total')?.getBoundingClientRect().top,
    y: window.scrollY,
  }))
  const distance = moved.y - positions.y
  expect(Math.abs(moved.panel - positions.panel + distance)).toBeLessThanOrEqual(1)
  expect(Math.abs((moved.link ?? 0) - (positions.link ?? 0) + distance)).toBeLessThanOrEqual(1)
  expect(Math.abs((moved.total ?? 0) - (positions.total ?? 0) + distance)).toBeLessThanOrEqual(1)
  await expect
    .poll(() => detail.evaluate((element) => element.getBoundingClientRect().height))
    .toBe(collapsedHeight)
  await expect.poll(async () => (await measureLayout()).listHeight).toBe(beforeModal.listHeight)
  expect(page.url()).toBe(url)
  expect(apiRequests).toHaveLength(apiCount)
  await expect(choice).toHaveAttribute('aria-pressed', 'true')
  await expect(detail.locator('a[href$="/members/navigation-01"]')).toHaveCount(1)
})

test('가로 스크롤바가 공간을 차지해도 출석 내역의 첫 다섯 행을 전부 표시한다', async ({
  playwright,
}) => {
  const browser = await playwright.chromium.launch({
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined,
    ignoreDefaultArgs: ['--hide-scrollbars'],
    args: ['--disable-features=OverlayScrollbar,FluentOverlayScrollbar'],
  })
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } })
    const panel = await openNavigationFixture(page, emptyRequests(), {
      records: true,
      longReason: LONG_ATTENDANCE_REASON,
      recordCount: 5,
    })
    await applyRange(panel)
    await panel.getByRole('button', { name: '가상회원01 출석 기록 보기' }).click()
    await page.addStyleTag({
      content: '.attendance-details-scroll::-webkit-scrollbar { width: 15px; height: 15px; }',
    })
    await panel.getByRole('button', { name: '상세 기록 보기' }).click()
    const records = page.getByRole('region', { name: '출석 내역 목록' })
    await expect(records.locator('tbody tr')).toHaveCount(5)
    await expect
      .poll(() =>
        records.evaluate((list) => ({
          hasHorizontalScrollbar:
            Math.round(list.getBoundingClientRect().height) - list.clientHeight > 2 &&
            list.scrollWidth > list.clientWidth,
          hasVerticalOverflow: list.scrollHeight > list.clientHeight,
        })),
      )
      .toEqual({ hasHorizontalScrollbar: true, hasVerticalOverflow: false })
    await expect(records.locator('tbody tr').last().getByRole('cell').first()).toBeInViewport({
      ratio: 1,
    })
  } finally {
    await browser.close()
  }
})

test('낮은 화면에서 마지막 출석 행과 긴 사유 및 닫기 버튼에 접근한다', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 400 })
  const panel = await openNavigationFixture(page, emptyRequests(), {
    records: true,
    longReason: LONG_ATTENDANCE_REASON,
  })
  await applyRange(panel)
  await panel.getByRole('button', { name: '가상회원01 출석 기록 보기' }).click()
  const trigger = panel.getByRole('button', { name: '상세 기록 보기' })
  await trigger.click()
  const dialog = page.getByRole('dialog', { name: '상세 출석 기록' })
  const records = dialog.getByRole('region', { name: '출석 내역 목록' })
  const close = dialog.getByRole('button', { name: '닫기', exact: true })
  await expect(close).toBeInViewport({ ratio: 1 })
  await page.keyboard.press('Tab')
  await expect(records).toBeFocused()
  const verticalScroll = await records.evaluateHandle((list) => ({
    finished: new Promise<void>((resolve) => {
      list.addEventListener('scrollend', () => resolve(), { once: true })
    }),
  }))
  await page.keyboard.press('End')
  await verticalScroll.evaluate(({ finished }) => finished)
  await verticalScroll.dispose()
  await expect
    .poll(() =>
      records.evaluate((list) => {
        const lastRow = list.querySelector('tbody tr:last-child')
        const heading = list.querySelector('thead')
        const body = list.closest('.admin-action-dialog-body')
        if (!lastRow || !heading || !body) return false
        const row = lastRow.getBoundingClientRect()
        const visibleBottom = Math.min(
          list.getBoundingClientRect().bottom,
          body.getBoundingClientRect().bottom,
        )
        return (
          row.top >= heading.getBoundingClientRect().bottom - 1 && row.bottom <= visibleBottom + 1
        )
      }),
    )
    .toBe(true)
  const reason = records.getByRole('cell', { name: LONG_ATTENDANCE_REASON, exact: true })
  expect(await reason.evaluate((cell) => cell.scrollWidth <= cell.clientWidth)).toBe(true)
  await page.keyboard.press('ArrowRight')
  await expect.poll(() => records.evaluate((element) => element.scrollLeft)).toBeGreaterThan(0)
  await page.keyboard.press('Tab')
  await expect(reason.locator('.truncated-text')).toBeFocused()
  await expect(page.getByRole('tooltip')).toHaveText(LONG_ATTENDANCE_REASON)
  await page.keyboard.press('Escape')
  await expect(page.getByRole('tooltip')).toHaveCount(0)
  await expect(dialog).toBeVisible()
  await close.focus()
  await page.keyboard.press('Enter')
  await expect(dialog).toBeHidden()
  await expect(trigger).toBeFocused()
})

test('팝오버 API 없이 좁은 출석 상세에서 긴 사유의 마지막 줄에 접근한다', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(HTMLElement.prototype, 'showPopover', {
      configurable: true,
      value: undefined,
    })
  })
  await page.setViewportSize({ width: 390, height: 400 })
  const longReason = LONG_ATTENDANCE_REASON.repeat(6).slice(0, 2_000).trim()
  const panel = await openNavigationFixture(page, emptyRequests(), {
    records: true,
    longReason,
  })
  await applyRange(panel)
  await panel.getByRole('button', { name: '가상회원01 출석 기록 보기' }).click()
  await panel.getByRole('button', { name: '상세 기록 보기' }).click()
  const dialog = page.getByRole('dialog', { name: '상세 출석 기록' })
  const reason = dialog
    .getByRole('cell', { name: longReason, exact: true })
    .locator('.truncated-text')
  await reason.scrollIntoViewIfNeeded()
  await reason.focus()
  const tooltip = dialog.getByRole('tooltip')
  await expect(tooltip).toHaveText(longReason)
  await expect(tooltip).not.toHaveAttribute('popover', 'manual')
  await expect(tooltip).toBeInViewport({ ratio: 1 })
  expect(await tooltip.evaluate((element) => element.scrollHeight > element.clientHeight)).toBe(
    true,
  )
  await reason.press('End')
  await expect
    .poll(() =>
      tooltip.evaluate((element) => {
        const text = element.firstChild
        if (!(text instanceof Text)) return false
        const range = document.createRange()
        range.setStart(text, text.length - 1)
        range.setEnd(text, text.length)
        const lastCharacter = range.getBoundingClientRect()
        const bounds = element.getBoundingClientRect()
        const frame = element.closest('[role="dialog"]')?.getBoundingClientRect()
        return (
          lastCharacter.top >= bounds.top &&
          lastCharacter.bottom <= Math.min(bounds.bottom, frame?.bottom ?? innerHeight)
        )
      }),
    )
    .toBe(true)
  await reason.press('Escape')
  await expect(tooltip).toHaveCount(0)
  await expect(dialog).toBeVisible()
})

test('상세 모달을 닫은 뒤 마지막 행과 문서 끝에서 상세를 다시 방문하지 않는다', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  const panel = await openNavigationFixture(page, emptyRequests(), { records: true })
  await applyRange(panel)
  const last = panel.getByRole('button', { name: '가상회원35 출석 기록 보기' })
  await last.click()
  const detail = panel.getByRole('region', { name: '선택 회원 출석 기록' })
  await expect(detail).toContainText('기간 전체 총 45회')
  await detail.getByRole('button', { name: '상세 기록 보기' }).click()
  const dialog = page.getByRole('dialog', { name: '상세 출석 기록' })
  await expect(dialog.getByRole('region', { name: '출석 내역 목록' })).toBeVisible()
  await dialog.getByRole('button', { name: '상세 출석 기록 닫기', exact: true }).click()
  await panel.locator('.attendance-calendar-workspace').evaluate((workspace) => {
    const next = document.createElement('button')
    next.textContent = '기록 다음 조작'
    workspace.after(next)
  })
  await detail.getByRole('button', { name: '상세 기록 보기' }).focus()
  await page.keyboard.press('Tab')
  const next = panel.getByRole('button', { name: '기록 다음 조작' })
  await expect(next).toBeFocused()
  await page.keyboard.press('Shift+Tab')
  await expect(detail.getByRole('button', { name: '상세 기록 보기' })).toBeFocused()
  await page.keyboard.press('Shift+Tab')
  await expect(detail.getByRole('combobox', { name: '출석 월' })).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(detail.getByRole('button', { name: '상세 기록 보기' })).toBeFocused()
  await last.focus()
  await next.click()
  await expect(next).toBeFocused()
  await page.keyboard.press('Shift+Tab')
  await expect(detail.getByRole('button', { name: '상세 기록 보기' })).toBeFocused()
  await page.keyboard.press('Shift+Tab')
  await expect(detail.getByRole('combobox', { name: '출석 월' })).toBeFocused()
  await panel
    .getByRole('button', { name: '기록 다음 조작' })
    .evaluate((element) => element.remove())
  const first = panel.getByRole('button', { name: '가상회원01 출석 기록 보기' })
  await first.click()
  await expect(detail.locator('a[href$="/members/navigation-01"]')).toHaveCount(1)
  await expect(detail).toContainText('기간 전체 총 45회')
  await page.evaluate(() => {
    const workspace = document.querySelector('.attendance-calendar-workspace')
    if (!workspace) return
    for (const element of document.querySelectorAll<HTMLElement>(
      'a[href], button, input, select, [tabindex]',
    )) {
      if (
        workspace.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING &&
        !workspace.contains(element)
      )
        element.tabIndex = -1
    }
  })
  await last.focus()
  await page.keyboard.press('Tab')
  expect(await detail.evaluate((element) => element.contains(document.activeElement))).toBe(false)
})

test('#355 중간 화면 폭에서도 목록과 오른쪽 상세에 공간을 충분히 나눈다', async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 900 })
  const panel = await openNavigationFixture(page, emptyRequests(), { status: 'refunded' })
  const list = panel.getByRole('group', { name: '회원별 출석 목록' })
  const row = panel.getByRole('button', { name: '가상회원01 출석 기록 보기' })
  await row.click()
  const detail = panel.getByRole('region', { name: '선택 회원 출석 기록' })
  await expect(detail.getByRole('link', { name: '가상회원01' })).toBeVisible()
  for (const width of [820, 900, 1023]) {
    await page.setViewportSize({ width, height: 900 })
    await page.evaluate(() => document.fonts.ready.then(() => undefined))
    const layout = await list.evaluate((element) => {
      const workspace = element.closest('.attendance-calendar-workspace')
      const bounds = element.getBoundingClientRect()
      const status = element
        .querySelector('.attendance-member-status .business-status')
        ?.getBoundingClientRect()
      const detail = workspace?.querySelector('.attendance-calendar-detail-slot')
      if (!status || !detail) throw new Error('상태 태그와 오른쪽 상세가 필요합니다.')
      return {
        listWidth: element.clientWidth,
        listRight: bounds.left + element.clientWidth,
        statusRight: status.right,
        detailWidth: detail.getBoundingClientRect().width,
        overflow: element.scrollWidth - element.clientWidth,
      }
    })
    expect(layout.detailWidth).toBeGreaterThanOrEqual(310)
    if (width === 820) expect(layout.listWidth).toBeGreaterThan(260)
    if (width >= 900) expect(layout.statusRight).toBeLessThanOrEqual(layout.listRight)
    if (width === 1023) expect(layout.overflow).toBeLessThanOrEqual(1)
    await list.evaluate((element) => {
      element.scrollLeft = element.scrollWidth
    })
    const count = row.locator('.attendance-calendar-member-count')
    const countRight = await count.evaluate((element) => element.getBoundingClientRect().right)
    expect(countRight).toBeLessThanOrEqual(layout.listRight)
    await list.evaluate((element) => {
      element.scrollLeft = 0
    })
  }
})

test('#355 좁은 화면에서 목록을 가로로 끝까지 이동해도 상세를 조작할 수 있다', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 900 })
  const panel = await openNavigationFixture(page, emptyRequests())
  const selected = panel.getByRole('button', {
    name: '가상회원18아주긴이름을가진합성회원 출석 기록 보기',
  })
  await selected.focus()
  await page.keyboard.press('Enter')
  const detail = panel.getByRole('region', { name: '선택 회원 출석 기록' })
  await expect(detail).toContainText('기간 전체 총 1회')
  const list = panel.getByRole('group', { name: '회원별 출석 목록' })
  const detailsButton = detail.getByRole('button', { name: '상세 기록 보기' })
  const left = (await detail.boundingBox())?.x
  expect(left).toBeDefined()
  const scroll = await list.evaluate((element) => {
    element.scrollLeft = element.scrollWidth
    return element.scrollLeft
  })
  expect(scroll).toBeGreaterThan(0)
  expect((await detail.boundingBox())?.x).toBe(left)
  const count = selected.locator('.attendance-calendar-member-count')
  const countRight = await count.evaluate((element) => element.getBoundingClientRect().right)
  const listRight = await list.evaluate((element) => element.getBoundingClientRect().right)
  expect(countRight).toBeLessThanOrEqual(listRight)
  await detailsButton.focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('dialog', { name: '상세 출석 기록' })).toBeVisible()
})

test('760↔761 전환은 이전 목록 위치를 폐기하고 단일 상세를 유지한다', async ({ page }) => {
  await page.setViewportSize({ width: 761, height: 1450 })
  const requests = emptyRequests()
  const panel = await openNavigationFixture(page, requests)
  const selected = panel.getByRole('button', {
    name: '가상회원18아주긴이름을가진합성회원 출석 기록 보기',
  })
  await selected.click()
  const detail = panel.getByRole('region', { name: '선택 회원 출석 기록' })
  await expect(detail).toContainText('기간 전체 총 1회')
  const list = panel.getByRole('group', { name: '회원별 출석 목록' })
  const before = await list.evaluate((element) => {
    element.scrollTop = element.scrollHeight
    return element.scrollTop
  })
  expect(before).toBeGreaterThan(0)
  const count = requests.members.length
  await page.setViewportSize({ width: 760, height: 1450 })
  expect(
    await list.evaluate((element) => element.scrollHeight - element.clientHeight),
  ).toBeLessThanOrEqual(1)
  await expect(detail).toHaveCount(1)
  expect(
    await selected.evaluate((element) =>
      Boolean(
        element
          .closest('.attendance-calendar-member')
          ?.querySelector('.attendance-calendar-selection'),
      ),
    ),
  ).toBe(true)
  await page.setViewportSize({ width: 761, height: 1450 })
  await expect(list).toHaveCSS('overflow-y', 'auto')
  await expect(detail).toHaveCount(1)
  expect(requests.members).toHaveLength(count)
  const bounds = await selected.evaluate((row) => {
    const list = row.closest('.attendance-calendar-members')
    if (!list) throw new Error('목록 없음')
    const rowBox = row.getBoundingClientRect()
    const box = list.getBoundingClientRect()
    return {
      rowTop: rowBox.top,
      rowBottom: rowBox.bottom,
      top: box.top,
      bottom: box.bottom,
      scrollTop: list.scrollTop,
    }
  })
  expect(bounds.rowTop).toBeGreaterThanOrEqual(bounds.top)
  expect(bounds.rowBottom).toBeLessThanOrEqual(bounds.bottom)
  expect(bounds.scrollTop).not.toBe(before)
})

for (const control of ['link', 'month', 'summary'] as const) {
  test(`760↔761 전환에서 활성 상세 ${control}의 같은 DOM 초점을 유지한다`, async ({ page }) => {
    await page.setViewportSize({ width: 761, height: 1450 })
    const panel = await openNavigationFixture(page, emptyRequests())
    await panel.getByRole('button', { name: '가상회원01 출석 기록 보기' }).click()
    const detail = panel.getByRole('region', { name: '선택 회원 출석 기록' })
    await expect(detail).toContainText('기간 전체 총 1회')
    function target() {
      if (control === 'link') return detail.getByRole('link', { name: '가상회원01' })
      if (control === 'month') return detail.getByRole('combobox', { name: '출석 월' })
      return detail.getByRole('button', { name: '상세 기록 보기' })
    }
    const focused = target()
    await focused.focus()
    const original = await focused.elementHandle()
    if (!original) throw new Error('상세 조작을 찾지 못했습니다.')
    for (const width of [760, 761]) {
      await page.setViewportSize({ width, height: 1450 })
      const list = panel.getByRole('group', { name: '회원별 출석 목록' })
      await expect(list).toHaveCSS('position', width === 760 ? 'static' : 'absolute')
      if (width === 760) {
        expect(
          await list.evaluate((element) => element.scrollHeight - element.clientHeight),
        ).toBeLessThanOrEqual(1)
      }
      await expect(focused).toBeFocused()
      expect(
        await original.evaluate(
          (element) => element.isConnected && document.activeElement === element,
        ),
      ).toBe(true)
    }
  })
}

test('폭 전환은 상세 밖에 있는 사용자 초점을 옮기지 않는다', async ({ page }) => {
  await page.setViewportSize({ width: 761, height: 1450 })
  const panel = await openNavigationFixture(page, emptyRequests())
  await panel.getByRole('button', { name: '가상회원01 출석 기록 보기' }).click()
  await expect(panel.getByRole('region', { name: '선택 회원 출석 기록' })).toContainText(
    '기간 전체 총 1회',
  )
  const search = panel.getByLabel('이름', { exact: true })
  await search.focus()
  for (const width of [760, 761]) {
    await page.setViewportSize({ width, height: 1450 })
    const list = panel.getByRole('group', { name: '회원별 출석 목록' })
    await expect(list).toHaveCSS('position', width === 760 ? 'static' : 'absolute')
    if (width === 760) {
      expect(
        await list.evaluate((element) => element.scrollHeight - element.clientHeight),
      ).toBeLessThanOrEqual(1)
    }
    await expect(search).toBeFocused()
  }
})

test('지연 성공 때 가시 행은 유지하고 1px 잘린 행만 보정한다', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  const panel = await openNavigationFixture(page, emptyRequests())
  const list = panel.getByRole('group', { name: '회원별 출석 목록' })
  for (const clipped of [0, 1]) {
    const gate = responseGate()
    const started = responseGate()
    await page.route('**/members/navigation-18/attendances/range?*', async (route) => {
      started.resolve()
      await gate.promise
      await route.fallback()
    })
    await panel.getByRole('button', { name: '가상회원01 출석 기록 보기' }).click()
    const choice = panel.getByRole('button', {
      name: '가상회원18아주긴이름을가진합성회원 출석 기록 보기',
    })
    await choice.click()
    await started.promise
    await expect(panel.getByRole('region', { name: '선택 회원 출석 기록' })).toHaveAttribute(
      'aria-busy',
      'true',
    )
    const before = await choice.evaluate((row, clipping) => {
      const list = row.closest('.attendance-calendar-members')
      if (!(list instanceof HTMLElement)) throw new Error('목록 없음')
      list.scrollTop +=
        row.getBoundingClientRect().top - list.getBoundingClientRect().top + clipping
      return { scroll: list.scrollTop, y: window.scrollY }
    }, clipped)
    gate.resolve()
    await expect(panel.getByRole('region', { name: '선택 회원 출석 기록' })).toContainText(
      '기간 전체 총 1회',
    )
    await expect
      .poll(() => list.evaluate((element) => element.scrollTop))
      .toBe(before.scroll - clipped)
    expect(await page.evaluate(() => window.scrollY)).toBe(before.y)
    await page.unroute('**/members/navigation-18/attendances/range?*')
  }
})

test('지연 상세 중 사용자가 목록을 탐색하면 성공 뒤 선택 행으로 되감지 않는다', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  const panel = await openNavigationFixture(page, emptyRequests())
  const gate = responseGate()
  const started = responseGate()
  await page.route('**/members/navigation-18/attendances/range?*', async (route) => {
    started.resolve()
    await gate.promise
    await route.fallback()
  })
  await panel
    .getByRole('button', { name: '가상회원18아주긴이름을가진합성회원 출석 기록 보기' })
    .click()
  await started.promise
  const list = panel.getByRole('group', { name: '회원별 출석 목록' })
  const before = await list.evaluate((element) => element.scrollTop)
  await list.hover()
  await page.mouse.wheel(0, -300)
  await expect.poll(() => list.evaluate((element) => element.scrollTop)).toBeLessThan(before)
  const explored = await list.evaluate((element) => element.scrollTop)
  const documentY = await page.evaluate(() => window.scrollY)
  gate.resolve()
  await expect(panel.getByRole('region', { name: '선택 회원 출석 기록' })).toContainText(
    '기간 전체 총 1회',
  )
  expect(await list.evaluate((element) => element.scrollTop)).toBe(explored)
  expect(await page.evaluate(() => window.scrollY)).toBe(documentY)
})

test('축소된 재조회는 스크롤 상한을 지키고 사용자가 옮긴 초점을 보존한다', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  const panel = await openNavigationFixture(page, emptyRequests())
  const selected = panel.getByRole('button', {
    name: '가상회원18아주긴이름을가진합성회원 출석 기록 보기',
  })
  await selected.click()
  await expect(panel.getByRole('region', { name: '선택 회원 출석 기록' })).toContainText(
    '기간 전체 총 1회',
  )
  const list = panel.getByRole('group', { name: '회원별 출석 목록' })
  const saved = await list.evaluate((element) => {
    element.scrollTop = element.scrollHeight
    return element.scrollTop
  })
  const gate = responseGate()
  const started = responseGate()
  await page.route('**/api/admin/dojos/rouge-suwon/attendances/members?*', async (route) => {
    started.resolve()
    await gate.promise
    const url = new URL(route.request().url())
    const members: AttendanceMember[] = Array.from({ length: 6 }, (_, index) => ({
      memberId: `navigation-${String(index + 1).padStart(2, '0')}`,
      name: `가상회원${String(index + 1).padStart(2, '0')}`,
      phoneLast4: '1234',
      count: 1,
      expired: false,
    }))
    await route.fulfill({
      json: { ...membersResponse(url), members } satisfies AttendanceMembersResult,
    })
  })
  await panel.getByLabel('이름', { exact: true }).fill('가상회원')
  await started.promise
  const search = panel.getByLabel('이름', { exact: true })
  await search.focus()
  gate.resolve()
  await expect(panel).toHaveAttribute('aria-busy', 'false')
  await expect(panel.getByRole('button', { name: /가상회원.* 출석 기록 보기/ })).toHaveCount(6)
  await expect(search).toBeFocused()
  await expect(panel.getByRole('region', { name: '선택 회원 출석 기록' })).toHaveCount(0)
  const scroll = await list.evaluate((element) => ({
    top: element.scrollTop,
    max: element.scrollHeight - element.clientHeight,
  }))
  expect(saved).toBeGreaterThan(scroll.max)
  expect(scroll.top).toBe(scroll.max)
  await panel.getByRole('button', { name: '가상회원01 출석 기록 보기' }).focus()
  await page.keyboard.press('Enter')
  await expect(
    panel
      .getByRole('region', { name: '선택 회원 출석 기록' })
      .getByRole('link', { name: '가상회원01' }),
  ).toBeVisible()
})

test('목록 끝의 터치 이동이 문서로 전파되지 않는다', async ({ browser }) => {
  const context = await browser.newContext({
    viewport: { width: 768, height: 900 },
    hasTouch: true,
  })
  try {
    const page = await context.newPage()
    const panel = await openNavigationFixture(page, emptyRequests())
    await panel.getByRole('button', { name: '가상회원01 출석 기록 보기' }).tap()
    await expect(panel.getByRole('region', { name: '선택 회원 출석 기록' })).toContainText(
      '기간 전체 총 1회',
    )
    const list = panel.getByRole('group', { name: '회원별 출석 목록' })
    await list.scrollIntoViewIfNeeded()
    await list.evaluate((element) => {
      element.scrollTop = element.scrollHeight
    })
    const box = await list.boundingBox()
    if (!box) throw new Error('목록 좌표 없음')
    const y = await page.evaluate(() => window.scrollY)
    const atEnd = await list.evaluate((element) => {
      element.addEventListener('touchmove', () => element.setAttribute('data-touch-seen', 'yes'), {
        once: true,
        passive: true,
      })
      return element.scrollTop
    })
    const cdp = await context.newCDPSession(page)
    const x = Math.round(box.x + box.width / 2)
    const startY = Math.round(Math.min(box.y + box.height - 20, 850))
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [{ x, y: startY }],
    })
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [{ x, y: startY - 200 }],
    })
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await expect(list).toHaveAttribute('data-touch-seen', 'yes')
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    )
    expect(await list.evaluate((element) => element.scrollTop)).toBe(atEnd)
    expect(await page.evaluate(() => window.scrollY)).toBe(y)
  } finally {
    await context.close()
  }
})

for (const width of [320, 390, 430, 1440]) {
  test(`출석 목록이 조회일 기준 상태를 공통 태그로 표시한다 ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    await session(page)
    const states: {
      status: NonNullable<AttendanceMember['status']>
      label: string
      tone: string
    }[] = [
      { status: 'active', label: '이용 중', tone: 'positive' },
      { status: 'paused', label: '휴회', tone: 'warning' },
      { status: 'expired', label: '만료', tone: 'warning' },
      { status: 'upcoming', label: '이용 예정', tone: 'info' },
      { status: 'refunded', label: '환불 · 이용 중지', tone: 'negative' },
      { status: 'none', label: '회원권 없음', tone: 'neutral' },
      { status: 'withdrawn', label: '탈퇴', tone: 'neutral' },
    ]
    await page.route('**/api/admin/dojos/rouge-suwon/attendances/members?*', (route) => {
      const url = new URL(route.request().url())
      const result = membersResponse(url)
      const rows = states
        .filter(({ status }) => result.includeExpired || status !== 'expired')
        .map(({ status }, index) => ({
          memberId: status,
          name: '가상 상태 ' + status,
          phoneLast4: '1000',
          count: index + 1,
          status,
          expired: status === 'expired',
        }))
      return route.fulfill({ json: { ...result, members: rows } satisfies AttendanceMembersResult })
    })
    await page.goto('/admin/suwon/attendance')
    const panel = attendancePanel(page)
    const expired = panel.getByRole('button', { name: '가상 상태 expired 출석 기록 보기' })
    await expect(expired).toHaveCount(0)
    await panel.getByRole('checkbox', { name: '만료 회원 포함' }).check()
    for (const { status, label, tone } of states) {
      const row = panel.getByRole('button', { name: `가상 상태 ${status} 출석 기록 보기` })
      const badge = row.locator('[data-slot="badge"]')
      await expect(badge).toHaveText(label)
      await expect(badge).toHaveClass(new RegExp('business-status-' + tone))
      await expect(row).toHaveAccessibleDescription(new RegExp(label))
      const badgeBounds = await badge.boundingBox()
      const rowBounds = await row.boundingBox()
      if (!badgeBounds || !rowBounds) throw new Error('상태 태그의 위치를 확인할 수 없습니다.')
      const text = await badge.evaluate((element) => {
        const range = document.createRange()
        range.selectNodeContents(element)
        return { lines: range.getClientRects().length, width: range.getBoundingClientRect().width }
      })
      expect(text.lines).toBe(1)
      expect(text.width).toBeLessThanOrEqual(badgeBounds.width)
      const statusCell = await badge.locator('..').boundingBox()
      if (!statusCell) throw new Error('상태 열을 확인할 수 없습니다.')
      expect(badgeBounds.x).toBeGreaterThanOrEqual(statusCell.x - 1)
      expect(badgeBounds.x + badgeBounds.width).toBeLessThanOrEqual(
        statusCell.x + statusCell.width + 1,
      )
      expect(rowBounds.height).toBe(44)
      expect(badgeBounds.y).toBeGreaterThanOrEqual(rowBounds.y - 1)
      expect(badgeBounds.y + badgeBounds.height).toBeLessThanOrEqual(
        rowBounds.y + rowBounds.height + 1,
      )
    }
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true)
    if (width === 320) {
      const list = panel.getByRole('group', { name: '회원별 출석 목록' })
      const horizontalScroll = await list.evaluate((element) => {
        element.scrollLeft = element.scrollWidth
        return element.scrollLeft
      })
      expect(horizontalScroll).toBeGreaterThan(0)
    }
    const refunded = panel.getByRole('button', { name: '가상 상태 refunded 출석 기록 보기' })
    await refunded.focus()
    await page.keyboard.press('Enter')
    await expect(refunded).toHaveAttribute('aria-pressed', 'true')
  })
}

test('#366 낮은 데스크톱의 목록 내부와 휴대폰의 페이지에서 마지막 출석 회원에 접근한다', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 450 })
  const panel = await openNavigationFixture(page, emptyRequests())
  const last = panel.getByRole('button', { name: '가상회원35 출석 기록 보기', exact: true })
  await verifyAdminListScroll(page, 'attendance-members', last, 'page-and-list')
  await last.press('Enter')
  await expect(last).toHaveAttribute('aria-pressed', 'true')
  await page.setViewportSize({ width: 390, height: 844 })
  await verifyAdminListScroll(page, 'attendance-members', last, 'page')
  await last.press('Enter')
  await expect(last).toHaveAttribute('aria-pressed', 'true')
})
