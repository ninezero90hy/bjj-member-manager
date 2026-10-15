import { test, expect, type Page } from '@playwright/test'
import { contrastRatio } from './colorContrast.js'
import type { AdminSession } from '../../src/domain/admin.ts'
import {
  parseAttendanceRangeSearch,
  resolveAttendanceRange,
  type AttendanceEntry,
  type AttendanceRange,
  type AttendanceSummary,
} from '../../src/domain/adminAttendance.ts'

const TODAY = '2026-10-14'
const MONTH_QUERY = '?startDate=2026-09-14&endDate=2026-10-14'
const MEMBERS = [
  { memberId: 'member-one', name: '김민수', count: 6, lastAttendanceDate: TODAY },
  { memberId: 'member-two', name: '김민수', count: 4, lastAttendanceDate: '2026-10-13' },
  { memberId: 'member-three', name: '이서연', count: 2, lastAttendanceDate: '2026-10-11' },
]
const MEMBER_DATES: Record<string, string[]> = {
  'member-one': [TODAY, '2026-10-12', '2026-10-09', '2026-10-06', '2026-09-28', '2026-09-14'],
  'member-two': ['2026-10-13', '2026-10-10', '2026-10-03', '2026-09-20'],
  'member-three': ['2026-10-11', '2026-09-22'],
}
const ENTRIES: AttendanceEntry[] = MEMBERS.flatMap((member) =>
  MEMBER_DATES[member.memberId].map((date, index): AttendanceEntry => ({
    id: `${member.memberId}-${date}`,
    memberId: member.memberId,
    name: member.name,
    attendanceDate: date,
    checkedInAt: `${date}T10:30:00.000Z`,
    source: index === 1 ? 'admin' : 'kiosk',
    reason: index === 1 ? '태블릿 이용이 어려워 관리자 등록' : '',
    version: 1,
  })),
).sort((first, second) => second.attendanceDate.localeCompare(first.attendanceDate))

type Requests = { all: string[]; summary: string[]; members: string[] }

async function session(page: Page) {
  await page.clock.install({ time: new Date('2026-10-14T00:00:00.000Z') })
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
      email: 'attendance-summary@example.test',
      role: 'branch_admin',
      version: 1,
    },
    dojos: [{ id: 'rouge-suwon', slug: 'suwon', name: '수원점' }],
    csrfToken: 'synthetic-csrf',
    expiresAt: '2026-10-16T00:00:00.000Z',
  }
  await page.route('**/api/admin/me', (route) => route.fulfill({ json: currentSession }))
}

function rangeResponse(url: URL, today = TODAY): AttendanceRange {
  const dates = resolveAttendanceRange(parseAttendanceRangeSearch(url.searchParams, today), today)
  return {
    branchId: 'rouge-suwon',
    today,
    ...dates,
    entries: ENTRIES.filter(
      (entry) => entry.attendanceDate >= dates.startDate && entry.attendanceDate <= dates.endDate,
    ),
  }
}

function summaryResponse(url: URL, today = TODAY): AttendanceSummary {
  const range = rangeResponse(url, today)
  return {
    branchId: range.branchId,
    today,
    startDate: range.startDate,
    endDate: range.endDate,
    members: MEMBERS,
    totalAttendances: 12,
  }
}

async function attendanceRoutes(page: Page, requests: Requests) {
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

async function monthSummary(page: Page) {
  await page.goto('/admin/suwon/attendance')
  const panel = page.getByRole('region', { name: '기간별 출석 기록', exact: true })
  await expect(panel.getByLabel('시작일', { exact: true })).toHaveValue(TODAY)
  await panel.getByRole('combobox', { name: '조회 기간', exact: true }).selectOption('1m')
  await panel.getByRole('button', { name: '조회', exact: true }).click()
  await expect(
    panel.getByRole('region', { name: '출석 기록 표', exact: true }).locator('tbody tr'),
  ).toHaveCount(12)
  await panel.getByRole('tab', { name: '회원별 요약', exact: true }).click()
  await expect(
    panel.getByRole('region', { name: '회원별 출석 요약 표', exact: true }).locator('tbody tr'),
  ).toHaveCount(3)
  return panel
}

test('전체 기록을 기본 유지하고 적용한 기간의 서버 집계·동명이인·6건 상세를 조회한다', async ({
  page,
}, testInfo) => {
  await session(page)
  const requests: Requests = { all: [], summary: [], members: [] }
  await attendanceRoutes(page, requests)
  await page.goto('/admin/suwon/attendance')
  const panel = page.getByRole('region', { name: '기간별 출석 기록', exact: true })
  const tabs = panel.getByRole('tablist', { name: '출석 보기', exact: true }).getByRole('tab')
  await expect(tabs).toHaveText(['전체 출석 기록', '회원별 요약'])
  await expect(tabs.nth(0)).toHaveAttribute('aria-selected', 'true')
  const allPanel = panel.getByRole('tabpanel', { name: '전체 출석 기록', exact: true })
  await expect(allPanel.getByRole('columnheader')).toHaveText([
    '회원',
    '출석일 (한국 시간)',
    '출석 시각',
    '등록 경로',
    '사유',
  ])
  await expect(allPanel.locator('tbody tr')).toHaveCount(1)
  expect(requests.summary).toHaveLength(0)
  expect(requests.members).toHaveLength(0)
  await panel.getByRole('combobox', { name: '조회 기간', exact: true }).selectOption('1m')
  await panel.getByRole('button', { name: '조회', exact: true }).click()
  await expect(allPanel.locator('tbody tr')).toHaveCount(12)
  await expect(allPanel.getByRole('navigation')).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath('attendance-all-desktop.png'), fullPage: true })
  for (const width of [1280, 1200, 1101, 820, 390]) {
    await page.setViewportSize({ width, height: 900 })
    const reason = allPanel
      .getByRole('cell', { name: '태블릿 이용이 어려워 관리자 등록', exact: true })
      .first()
    expect((await reason.boundingBox())?.width).toBeGreaterThanOrEqual(160)
    const row = reason.locator('..')
    expect((await row.boundingBox())?.height).toBeLessThanOrEqual(68)
    await expect(reason).toHaveText('태블릿 이용이 어려워 관리자 등록')
    expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false)
  }
  await page.setViewportSize({ width: 1280, height: 900 })
  const allRequests = requests.all.length
  await panel.getByRole('combobox', { name: '조회 기간', exact: true }).selectOption('3m')
  await tabs.nth(0).focus()
  await tabs.nth(0).press('ArrowRight')
  await expect(tabs.nth(1)).toBeFocused()
  const summaryPanel = panel.getByRole('tabpanel', { name: '회원별 요약', exact: true })
  const list = summaryPanel.getByRole('region', { name: '회원별 출석 요약 표', exact: true })
  await expect(list.getByRole('table', { name: '회원별 출석 횟수', exact: true })).toBeVisible()
  await expect(list.locator('tbody tr')).toHaveCount(3)
  await expect(list.getByRole('columnheader')).toHaveText(['회원', '출석 횟수', '마지막 출석'])
  for (const count of ['6회', '4회', '2회'])
    await expect(list.getByRole('cell', { name: count, exact: true })).toBeVisible()
  await tabs.nth(1).press('Tab')
  await expect(summaryPanel).toBeFocused()
  await expect(summaryPanel).toHaveCSS('outline-width', '3px')
  await summaryPanel.press('Tab')
  await expect(list).toBeFocused()
  await expect(list).toHaveCSS('outline-style', 'solid')
  await expect(list).toHaveCSS('outline-width', '3px')
  const focusColor = await list.evaluate((element) => getComputedStyle(element).outlineColor)
  const surface = await panel.evaluate((element) => getComputedStyle(element).backgroundColor)
  expect(contrastRatio(focusColor, surface)).toBeGreaterThanOrEqual(3)
  const memberChoices = list.getByRole('button')
  await expect(list.getByRole('columnheader').first()).toHaveCSS('line-height', '18px')
  await expect(list.getByRole('cell', { name: '6회', exact: true })).toHaveCSS('font-size', '14px')
  await expect(list.getByRole('cell', { name: '6회', exact: true })).toHaveCSS(
    'line-height',
    '20px',
  )
  for (const row of await list.locator('tbody tr').all()) {
    const height = await row.evaluate((element) => element.getBoundingClientRect().height)
    expect(height).toBeGreaterThanOrEqual(44)
    expect(height).toBeLessThanOrEqual(48)
  }
  await expect(memberChoices.locator('svg')).toHaveCount(1)
  await expect(memberChoices.first().locator('svg')).toBeVisible()
  await expect(memberChoices.first().locator('svg')).toHaveAttribute('aria-hidden', 'true')
  await expect(
    list.getByRole('button', { name: '김민수 출석 기록 보기', exact: true }),
  ).toHaveCount(2)
  expect(requests.summary).toEqual([MONTH_QUERY])
  expect(requests.all).toHaveLength(allRequests)
  await expect(panel.getByRole('combobox', { name: '조회 기간', exact: true })).toHaveValue('3m')
  await expect(panel.getByLabel('시작일', { exact: true })).toHaveValue('2026-07-14')
  await expect(summaryPanel.getByText('출석 회원 3명', { exact: true })).toBeVisible()
  await expect(panel.getByText(/조회 기간: /)).toHaveCount(0)
  await expect(panel.getByText(/총 출석/)).toHaveCount(0)
  const detail = summaryPanel.getByRole('region', { name: '선택 회원 출석 기록', exact: true })
  await expect(
    detail.getByRole('table', { name: '회원 기간 출석 기록', exact: true }),
  ).toBeVisible()
  await expect(detail.locator('tbody tr')).toHaveCount(6)
  const dateHeader = detail.getByRole('columnheader', { name: '출석일 (한국 시간)', exact: true })
  for (const width of [1280, 1200, 1101, 820, 390]) {
    await page.setViewportSize({ width, height: 900 })
    await expect(dateHeader).toHaveCSS('white-space', 'nowrap')
    const height = await dateHeader.evaluate((element) => element.getBoundingClientRect().height)
    expect(height).toBeGreaterThanOrEqual(38)
    expect(height).toBeLessThanOrEqual(42)
    const reason = detail.getByRole('cell', {
      name: '태블릿 이용이 어려워 관리자 등록',
      exact: true,
    })
    expect((await reason.boundingBox())?.width).toBeGreaterThanOrEqual(160)
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
      ),
    ).toBe(true)
  }
  await page.setViewportSize({ width: 1280, height: 900 })
  await expect(detail.getByRole('cell', { name: '2026-09-14', exact: true })).toBeVisible()
  await expect(detail.getByRole('cell', { name: '19:30:00', exact: true })).toHaveCount(6)
  const reasonCell = detail.getByRole('cell', {
    name: '태블릿 이용이 어려워 관리자 등록',
    exact: true,
  })
  await expect(reasonCell).toBeVisible()
  expect(await reasonCell.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
    true,
  )
  const detailTable = detail.getByRole('region', { name: '회원 기간 출석 기록 표', exact: true })
  expect(await detailTable.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
    true,
  )
  await expect(
    list.getByRole('button', { name: '김민수 출석 기록 보기', exact: true }).first(),
  ).toHaveAttribute('aria-pressed', 'true')
  // 최초 상세 마운트의 취소·재요청과 별개로 ID와 적용 기간은 모두 같아야 한다.
  expect(requests.members.length).toBeGreaterThan(0)
  for (const request of requests.members) expect(request).toBe(`member-one${MONTH_QUERY}`)
  const initialMemberRequests = requests.members.length
  await expect(
    panel.getByText('기간을 선택하거나 날짜를 입력한 뒤 조회를 눌러주세요.', { exact: true }),
  ).toHaveCount(0)
  await expect(panel.locator('.helper-text')).toHaveCount(0)
  // 이미지에서는 적용한 기간과 입력 초안을 같게 표시하고 조회를 새로 실행하지 않는다.
  await panel.getByRole('combobox', { name: '조회 기간', exact: true }).selectOption('1m')
  await page.screenshot({
    path: testInfo.outputPath('attendance-summary-desktop.png'),
    fullPage: true,
  })
  const sameNameSecond = list
    .getByRole('button', { name: '김민수 출석 기록 보기', exact: true })
    .nth(1)
  await sameNameSecond.hover()
  await expect(memberChoices.first().locator('svg')).toBeVisible()
  await expect(sameNameSecond.locator('svg')).toHaveCount(0)
  await sameNameSecond.focus()
  await sameNameSecond.press('Enter')
  await expect(sameNameSecond).toHaveAttribute('aria-pressed', 'true')
  await expect(memberChoices.locator('svg')).toHaveCount(1)
  await expect(sameNameSecond.locator('svg')).toBeVisible()
  await expect(memberChoices.first().locator('svg')).toHaveCount(0)
  await expect(detail.locator('tbody tr')).toHaveCount(4)
  await expect(detail.getByRole('link', { name: '김민수', exact: true })).toHaveAttribute(
    'href',
    '/admin/suwon/members/member-two',
  )
  expect(requests.members).toHaveLength(initialMemberRequests + 1)
  expect(requests.members.at(-1)).toBe(`member-two${MONTH_QUERY}`)
  const summaries = requests.summary.length
  await tabs.nth(1).focus()
  await tabs.nth(1).press('ArrowLeft')
  await expect(tabs.nth(0)).toBeFocused()
  await expect(allPanel.locator('tbody tr')).toHaveCount(12)
  expect(requests.summary).toHaveLength(summaries)
  for (const query of requests.all.slice(allRequests)) expect(query).toBe(MONTH_QUERY)
  await expect(panel).toHaveAttribute('aria-busy', 'false')
})

test('요약 재조회는 서버 자정의 프리셋을 반영하고 전체 기록을 같이 조회하지 않는다', async ({
  page,
}, testInfo) => {
  await session(page)
  const requests: Requests = { all: [], summary: [], members: [] }
  await attendanceRoutes(page, requests)
  const panel = await monthSummary(page)
  const allRequests = requests.all.length
  await page.route('**/api/admin/dojos/rouge-suwon/attendances/summary?*', (route) => {
    const url = new URL(route.request().url())
    requests.summary.push(url.search)
    return route.fulfill({
      json: { ...summaryResponse(url, '2026-10-15'), members: [], totalAttendances: 0 },
    })
  })
  await panel.getByRole('button', { name: '조회', exact: true }).click()
  await expect(panel.getByLabel('시작일', { exact: true })).toHaveValue('2026-09-15')
  await expect(panel.getByLabel('종료일', { exact: true })).toHaveValue('2026-10-15')
  expect(requests.summary).toEqual([MONTH_QUERY, '?period=1m'])
  expect(requests.all).toHaveLength(allRequests)
  await expect(panel.getByRole('region', { name: '회원별 출석 요약 표', exact: true })).toHaveCount(
    0,
  )
  await expect(panel.getByRole('region', { name: '선택 회원 출석 기록', exact: true })).toHaveCount(
    0,
  )
  await expect(panel.getByText('출석 회원 0명', { exact: true })).toBeVisible()
  await expect(panel.getByText(/조회 기간: /)).toHaveCount(0)
  await expect(panel.getByText(/총 출석/)).toHaveCount(0)
  await expect(
    panel.getByText('조회 기간에 출석한 회원이 없습니다.', { exact: true }),
  ).toBeVisible()
  await page.screenshot({
    path: testInfo.outputPath('attendance-summary-empty.png'),
    fullPage: true,
  })
})

test('조회 응답 전 탭 이동을 막고 서버 자정에 확정된 기간으로만 요약을 조회한다', async ({
  page,
}) => {
  await session(page)
  const requests: Requests = { all: [], summary: [], members: [] }
  await attendanceRoutes(page, requests)
  await page.goto('/admin/suwon/attendance')
  const panel = page.getByRole('region', { name: '기간별 출석 기록', exact: true })
  await expect(panel.getByLabel('시작일', { exact: true })).toHaveValue(TODAY)
  await panel.getByRole('combobox', { name: '조회 기간', exact: true }).selectOption('1m')
  const apply = panel.getByRole('button', { name: '조회', exact: true })
  await apply.click()
  await expect(panel.locator('tbody tr')).toHaveCount(12)
  let release: (() => void) | undefined
  const delayed = new Promise<void>((resolve) => {
    release = resolve
  })
  let markStarted: (() => void) | undefined
  const started = new Promise<void>((resolve) => {
    markStarted = resolve
  })
  let releaseSummary: (() => void) | undefined
  const summaryDelayed = new Promise<void>((resolve) => {
    releaseSummary = resolve
  })
  let markSummaryStarted: (() => void) | undefined
  const summaryStarted = new Promise<void>((resolve) => {
    markSummaryStarted = resolve
  })
  await page.route('**/api/admin/dojos/rouge-suwon/attendances?*', async (route) => {
    const url = new URL(route.request().url())
    requests.all.push(url.search)
    markStarted?.()
    await delayed
    return route.fulfill({ json: rangeResponse(url, '2026-10-15') })
  })
  await page.route('**/api/admin/dojos/rouge-suwon/attendances/summary?*', async (route) => {
    const url = new URL(route.request().url())
    requests.summary.push(url.search)
    markSummaryStarted?.()
    await summaryDelayed
    return route.fulfill({
      json: { ...summaryResponse(url, '2026-10-16'), members: [], totalAttendances: 0 },
    })
  })
  const previousAllRequests = requests.all.length
  await apply.click()
  await started
  const allTab = panel.getByRole('tab', { name: '전체 출석 기록', exact: true })
  const summaryTab = panel.getByRole('tab', { name: '회원별 요약', exact: true })
  await expect(allTab).toBeDisabled()
  await expect(summaryTab).toBeDisabled()
  await expect(apply).toBeDisabled()
  await expect(panel.getByRole('status')).toContainText('불러오는 중')
  await expect(panel.locator('tbody tr')).toHaveCount(0)
  await allTab.focus()
  await allTab.press('ArrowRight')
  await expect(allTab).toBeFocused()
  await expect(allTab).toHaveAttribute('aria-selected', 'true')
  await expect(summaryTab).toHaveAttribute('aria-selected', 'false')
  expect(requests.all).toHaveLength(previousAllRequests + 1)
  expect(requests.all.at(-1)).toBe('?period=1m')
  expect(requests.summary).toHaveLength(0)
  release?.()
  await expect(panel.locator('tbody tr')).toHaveCount(11)
  await expect(panel.getByLabel('시작일', { exact: true })).toHaveValue('2026-09-15')
  await expect(panel.getByLabel('종료일', { exact: true })).toHaveValue('2026-10-15')
  await expect(allTab).toBeEnabled()
  await expect(summaryTab).toBeEnabled()
  await allTab.press('ArrowRight')
  await summaryStarted
  await expect(summaryTab).toBeFocused()
  await expect(summaryTab).toBeDisabled()
  await expect(summaryTab).toHaveAttribute('aria-selected', 'true')
  expect(requests.summary).toEqual(['?startDate=2026-09-15&endDate=2026-10-15'])
  releaseSummary?.()
  await expect(panel.getByText('출석 회원 0명', { exact: true })).toBeVisible()
  await expect(summaryTab).toBeFocused()
  await expect(summaryTab).toBeEnabled()
  expect(requests.all).toHaveLength(previousAllRequests + 1)
})

test('실패한 재조회 뒤 탭 이동은 마지막 성공 기간을 유지하고 새 날짜 초안을 적용하지 않는다', async ({
  page,
}) => {
  await session(page)
  const requests: Requests = { all: [], summary: [], members: [] }
  await attendanceRoutes(page, requests)
  await page.goto('/admin/suwon/attendance')
  const panel = page.getByRole('region', { name: '기간별 출석 기록', exact: true })
  await expect(panel.getByLabel('시작일', { exact: true })).toHaveValue(TODAY)
  const period = panel.getByRole('combobox', { name: '조회 기간', exact: true })
  const apply = panel.getByRole('button', { name: '조회', exact: true })
  await period.selectOption('1m')
  await apply.click()
  await expect(panel.locator('tbody tr')).toHaveCount(12)
  await page.route('**/api/admin/dojos/rouge-suwon/attendances?*', (route) => {
    const url = new URL(route.request().url())
    requests.all.push(url.search)
    if (url.searchParams.get('period') === '3m')
      return route.fulfill({ status: 503, json: { code: 'DATABASE_UNAVAILABLE' } })
    return route.fulfill({ json: rangeResponse(url, '2026-10-15') })
  })
  await page.route('**/api/admin/dojos/rouge-suwon/attendances/summary?*', (route) => {
    const url = new URL(route.request().url())
    requests.summary.push(url.search)
    return route.fulfill({ json: summaryResponse(url, '2026-10-15') })
  })
  const previousAllRequests = requests.all.length
  await period.selectOption('3m')
  await apply.click()
  await expect(panel.getByRole('alert')).toContainText('불러오지 못했습니다')
  await expect(panel.locator('tbody tr')).toHaveCount(0)
  expect(requests.all).toHaveLength(previousAllRequests + 1)
  expect(requests.all.at(-1)).toBe('?period=3m')
  await panel.getByLabel('시작일', { exact: true }).fill('2026-09-20')
  await panel.getByLabel('종료일', { exact: true }).fill('2026-09-30')
  await panel.getByRole('tab', { name: '회원별 요약', exact: true }).click()
  await expect(
    panel.getByRole('region', { name: '회원별 출석 요약 표', exact: true }).locator('tbody tr'),
  ).toHaveCount(3)
  await expect(panel.getByText('출석 회원 3명', { exact: true })).toBeVisible()
  expect(requests.summary).toEqual([MONTH_QUERY])
  expect(requests.all).toHaveLength(previousAllRequests + 1)
  await expect(period).toHaveValue('custom')
  await expect(panel.getByLabel('시작일', { exact: true })).toHaveValue('2026-09-20')
  await expect(panel.getByLabel('종료일', { exact: true })).toHaveValue('2026-09-30')
  await panel.getByRole('tab', { name: '전체 출석 기록', exact: true }).click()
  await expect(
    panel.getByRole('tabpanel', { name: '전체 출석 기록', exact: true }).locator('tbody tr'),
  ).toHaveCount(12)
  await expect(panel).toHaveAttribute('aria-busy', 'false')
  expect(requests.all.at(-1)).toBe(MONTH_QUERY)
  expect(requests.summary).toEqual([MONTH_QUERY])
  await expect(period).toHaveValue('custom')
  await expect(panel.getByLabel('시작일', { exact: true })).toHaveValue('2026-09-20')
  await expect(panel.getByLabel('종료일', { exact: true })).toHaveValue('2026-09-30')
})

test('회원 변경 뒤 늦은 상세는 새 선택을 덮어쓰지 않고 실패는 이전 기록으로 표시하지 않는다', async ({
  page,
}) => {
  await session(page)
  const requests: Requests = { all: [], summary: [], members: [] }
  await attendanceRoutes(page, requests)
  const panel = await monthSummary(page)
  const detail = panel.getByRole('region', { name: '선택 회원 출석 기록', exact: true })
  await expect(detail.locator('tbody tr')).toHaveCount(6)
  let release: (() => void) | undefined
  const delayed = new Promise<void>((resolve) => {
    release = resolve
  })
  let markStarted: (() => void) | undefined
  const started = new Promise<void>((resolve) => {
    markStarted = resolve
  })
  let markCompleted: (() => void) | undefined
  const completed = new Promise<void>((resolve) => {
    markCompleted = resolve
  })
  await page.route('**/members/member-two/attendances/range?*', async (route) => {
    markStarted?.()
    await delayed
    const response = rangeResponse(new URL(route.request().url()))
    await route
      .fulfill({
        json: {
          ...response,
          memberId: 'member-two',
          entries: response.entries.filter((entry) => entry.memberId === 'member-two'),
        },
      })
      .catch(() => undefined)
    markCompleted?.()
  })
  await panel.getByRole('button', { name: '김민수 출석 기록 보기', exact: true }).nth(1).click()
  await started
  await expect(detail.getByRole('status')).toContainText('불러오는 중')
  await expect(detail.locator('tbody tr')).toHaveCount(0)
  await panel.getByRole('button', { name: '이서연 출석 기록 보기', exact: true }).click()
  await expect(detail.locator('tbody tr')).toHaveCount(2)
  await expect(detail.getByRole('link', { name: '이서연', exact: true })).toHaveAttribute(
    'href',
    '/admin/suwon/members/member-three',
  )
  release?.()
  await completed
  await expect(detail.locator('tbody tr')).toHaveCount(2)
  await expect(detail.getByRole('cell', { name: '2026-10-11', exact: true })).toBeVisible()
  await expect(detail.getByRole('cell', { name: '2026-10-13', exact: true })).toHaveCount(0)
  await page.route('**/members/member-two/attendances/range?*', (route) =>
    route.fulfill({ status: 503, json: { code: 'DATABASE_UNAVAILABLE' } }),
  )
  await panel.getByRole('button', { name: '김민수 출석 기록 보기', exact: true }).nth(1).click()
  await expect(detail.getByRole('alert')).toContainText('불러오지 못했습니다')
  await expect(detail.locator('tbody tr')).toHaveCount(0)
  await expect(detail.getByText('저장된 출석이 없습니다', { exact: true })).toHaveCount(0)
})

test('집계 조회 실패를 0회로 숨기지 않으며 사용자의 재조회로만 갱신한다', async ({
  page,
}, testInfo) => {
  await session(page)
  const requests: Requests = { all: [], summary: [], members: [] }
  await attendanceRoutes(page, requests)
  const panel = await monthSummary(page)
  await expect(
    panel.getByRole('region', { name: '선택 회원 출석 기록', exact: true }).locator('tbody tr'),
  ).toHaveCount(6)
  const allRequests = requests.all.length
  const memberRequests = requests.members.length
  await page.route('**/api/admin/dojos/rouge-suwon/attendances/summary?*', (route) => {
    requests.summary.push(new URL(route.request().url()).search)
    return route.fulfill({ status: 503, json: { code: 'DATABASE_UNAVAILABLE' } })
  })
  await panel.getByRole('button', { name: '조회', exact: true }).click()
  await expect(panel.getByRole('alert')).toContainText('불러오지 못했습니다')
  await expect(panel.getByRole('region', { name: '회원별 출석 요약 표', exact: true })).toHaveCount(
    0,
  )
  await expect(panel.getByRole('region', { name: '선택 회원 출석 기록', exact: true })).toHaveCount(
    0,
  )
  await expect(panel.getByText(/출석 회원 [0-9]+명/)).toHaveCount(0)
  await expect(panel.getByText('조회 기간에 출석한 회원이 없습니다.', { exact: true })).toHaveCount(
    0,
  )
  await page.screenshot({
    path: testInfo.outputPath('attendance-summary-error.png'),
    fullPage: true,
  })
  expect(requests.summary).toEqual([MONTH_QUERY, '?period=1m'])
  expect(requests.all).toHaveLength(allRequests)
  expect(requests.members).toHaveLength(memberRequests)
  await page.route('**/api/admin/dojos/rouge-suwon/attendances/summary?*', (route) => {
    const url = new URL(route.request().url())
    requests.summary.push(url.search)
    return route.fulfill({ json: summaryResponse(url) })
  })
  await panel.getByRole('button', { name: '조회', exact: true }).click()
  await expect(
    panel.getByRole('region', { name: '회원별 출석 요약 표', exact: true }).locator('tbody tr'),
  ).toHaveCount(3)
  await expect(
    panel.getByRole('region', { name: '선택 회원 출석 기록', exact: true }).locator('tbody tr'),
  ).toHaveCount(6)
  expect(requests.summary).toEqual([MONTH_QUERY, '?period=1m', '?period=1m'])
})

for (const viewport of [
  { width: 768, height: 1024, name: 'tablet' },
  { width: 390, height: 844, name: 'mobile' },
]) {
  test(`회원 목록과 6건 상세는 ${viewport.width}px에서 조작하고 본문 가로 넘침이 없다`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize(viewport)
    await session(page)
    await attendanceRoutes(page, { all: [], summary: [], members: [] })
    const panel = await monthSummary(page)
    const list = panel.getByRole('region', { name: '회원별 출석 요약 표', exact: true })
    const detail = panel.getByRole('region', { name: '선택 회원 출석 기록', exact: true })
    await expect(detail.locator('tbody tr')).toHaveCount(6)
    const overflow = await page.evaluate(() => ({
      content: document.documentElement.scrollWidth,
      viewport: document.documentElement.clientWidth,
    }))
    expect(overflow.content).toBeLessThanOrEqual(overflow.viewport)
    if (viewport.width === 390) {
      const listBox = await list.boundingBox()
      const detailBox = await detail.boundingBox()
      expect(listBox).not.toBeNull()
      expect(detailBox).not.toBeNull()
      expect(detailBox?.y).toBeGreaterThanOrEqual((listBox?.y ?? 0) + (listBox?.height ?? 0))
    }
    await page.screenshot({
      path: testInfo.outputPath(`attendance-summary-${viewport.name}.png`),
      fullPage: true,
    })
  })
}

for (const width of [1280, 390]) {
  test(`긴 회원 이름과 여러 줄 사유는 ${width}px에서 전체 내용을 표시하고 본문을 넘치지 않는다`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width, height: 900 })
    await session(page)
    await attendanceRoutes(page, { all: [], summary: [], members: [] })
    const name = 'SyntheticLongMemberName'.repeat(5)
    const reason = `태블릿 이용이 어려워 관리자 등록\n${'LongAttendanceReasonWithoutSpaces'.repeat(5)}`
    const entry: AttendanceEntry = {
      ...ENTRIES[0],
      name,
      source: 'admin',
      reason,
    }
    await page.route('**/api/admin/dojos/rouge-suwon/attendances?*', (route) =>
      route.fulfill({
        json: { ...rangeResponse(new URL(route.request().url())), entries: [entry] },
      }),
    )
    await page.route('**/api/admin/dojos/rouge-suwon/attendances/summary?*', (route) =>
      route.fulfill({
        json: {
          ...summaryResponse(new URL(route.request().url())),
          members: [{ memberId: entry.memberId, name, count: 1, lastAttendanceDate: TODAY }],
          totalAttendances: 1,
        },
      }),
    )
    await page.route('**/members/member-one/attendances/range?*', (route) =>
      route.fulfill({
        json: {
          ...rangeResponse(new URL(route.request().url())),
          memberId: entry.memberId,
          entries: [entry],
        },
      }),
    )
    await page.goto('/admin/suwon/attendance')
    const panel = page.getByRole('region', { name: '기간별 출석 기록', exact: true })
    await expect(panel.locator('tbody tr')).toHaveCount(1)
    const memberLink = panel.getByRole('link', { name, exact: true })
    const memberLinkBounds = await memberLink.boundingBox()
    expect(memberLinkBounds?.width).toBeGreaterThanOrEqual(44)
    expect(memberLinkBounds?.width).toBeLessThanOrEqual(160)
    expect(await memberLink.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
      true,
    )
    await panel.getByRole('tab', { name: '회원별 요약', exact: true }).click()
    const choice = panel.getByRole('button', { name: `${name} 출석 기록 보기`, exact: true })
    const detail = panel.getByRole('region', { name: '선택 회원 출석 기록', exact: true })
    await expect(choice).toHaveText(name)
    await expect(choice).toHaveAttribute('aria-pressed', 'true')
    expect(await choice.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
      true,
    )
    const heading = detail.getByRole('heading', { level: 3 })
    await expect(heading.getByRole('link', { name, exact: true })).toHaveAttribute(
      'href',
      '/admin/suwon/members/member-one',
    )
    expect(await heading.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
      true,
    )
    const reasonCell = detail.getByRole('cell', { name: reason, exact: true })
    await expect(reasonCell).toHaveText(reason)
    const reasonSize = await reasonCell.evaluate((element) => {
      const textRange = document.createRange()
      textRange.selectNodeContents(element)
      return {
        content: element.scrollWidth,
        width: element.clientWidth,
        lines: new Set([...textRange.getClientRects()].map((rectangle) => rectangle.top)).size,
      }
    })
    expect(reasonSize.content).toBeLessThanOrEqual(reasonSize.width)
    expect(reasonSize.lines).toBeGreaterThan(2)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await page.screenshot({
      path: testInfo.outputPath(`attendance-summary-long-content-${width}.png`),
      fullPage: true,
    })
  })
}
