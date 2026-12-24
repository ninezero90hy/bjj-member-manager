import { expectMissingReason, expectRequiredReason } from './required-reason.ts'
import { adminSaveRetryDialog, expectDialogActions } from './dialog-actions.ts'
import type { AttendanceMembersResult } from '../../src/domain/attendanceMembers.ts'
import type { ManagedMember } from '../../src/domain/memberManagement.ts'
import {
  parseAttendanceRangeSearch,
  parseAttendanceSearch,
  resolveAttendanceRange,
  type AttendanceEntry,
  type AttendanceMemberRange,
  type AttendanceRange,
} from '../../src/domain/adminAttendance.ts'
import type { AdminSession } from '../../src/domain/admin.ts'
import type { AdminDashboard } from '../../src/domain/adminDashboard.ts'
import type { ManagedProduct } from '../../src/domain/productManagement.ts'
import { test, expect, type Page, type Request } from '@playwright/test'
const date = '2026-10-07'
const suwon = { id: 'rouge-suwon', slug: 'suwon', name: '수원점' }
const gwangju = { id: 'rouge-gwangju', slug: 'gwangju', name: '광주점' }
const gwangjuDashboard: AdminDashboard = {
  branchId: gwangju.id,
  today: date,
  expiryThrough: '2026-10-14',
  attendanceCount: 0,
  activeCount: 0,
  expiringCount: 0,
  members: [],
}

function requestGate() {
  let release: () => void = () => undefined
  let markStarted: () => void = () => undefined
  let markFinished: () => void = () => undefined
  let active = false
  const waiting = new Promise<void>((resolve) => {
    release = resolve
  })
  const started = new Promise<void>((resolve) => {
    markStarted = resolve
  })
  const finished = new Promise<void>((resolve) => {
    markFinished = resolve
  })
  return {
    started,
    async hold() {
      active = true
      markStarted()
      await waiting
    },
    release,
    finish: markFinished,
    async settle() {
      if (active) await finished
    },
  }
}

async function session(page: Page, dojos: AdminSession['dojos'] = [suwon]) {
  await page.clock.install({ time: new Date('2026-10-07T00:00:00Z') })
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
      email: 'attendance@example.test',
      role: 'branch_admin',
      version: 1,
    },
    dojos,
    csrfToken: 'synthetic-csrf',
    expiresAt: '2026-10-08T00:00:00.000Z',
  }
  await page.route('**/api/admin/me', (route) => route.fulfill({ json: currentSession }))
  await page.route('**/api/admin/dojos/*/attendances/members?*', (route) =>
    route.fulfill({ json: attendanceMembers(new URL(route.request().url())) }),
  )
  await page.route('**/api/admin/dojos/*/members?*', (route) =>
    route.fulfill({
      json: {
        branchId: new URL(route.request().url()).pathname.split('/')[4],
        today: date,
        environment: 'test',
        members: [],
      },
    }),
  )
}
/** 실제 범위 계약을 제공하는 가상 API이며 목록의 페이지 제한은 적용하지 않는다. */
function attendanceRange(url: URL, today = date, entries: AttendanceEntry[] = []): AttendanceRange {
  const selection = parseAttendanceRangeSearch(url.searchParams, today)
  return {
    branchId: url.pathname.split('/')[4],
    today,
    ...resolveAttendanceRange(selection, today),
    entries,
  }
}

function attendanceMembers(
  url: URL,
  today = date,
  entries: AttendanceEntry[] = [],
): AttendanceMembersResult {
  const rangeUrl = new URL(url)
  rangeUrl.searchParams.delete('q')
  rangeUrl.searchParams.delete('includeExpired')
  rangeUrl.searchParams.delete('selectedMemberId')
  const range = attendanceRange(rangeUrl, today, entries)
  return {
    branchId: range.branchId,
    today,
    startDate: range.startDate,
    endDate: range.endDate,
    q: url.searchParams.get('q') ?? '',
    includeExpired: url.searchParams.get('includeExpired') !== 'false',
    ...(url.searchParams.has('selectedMemberId') ? { excludedSelectedMemberId: null } : {}),
    members: entries.map((entry) => ({
      memberId: entry.memberId,
      name: entry.name,
      phoneLast4: '2222',
      count: 1,
      expired: false,
    })),
  }
}

function queryConditions(search: string) {
  return Object.fromEntries(new URLSearchParams(search))
}

test('기간별 조회는 프리셋과 직접 날짜를 자동 적용하고 25명의 출석 회원을 표시한다', async ({
  page,
}, testInfo) => {
  await session(page)
  // 브라우저 시계가 서버 한국 날짜와 달라도 서버가 반환한 오늘을 사용한다.
  await page.clock.setFixedTime(new Date('2026-10-06T03:00:00.000Z'))
  const queries: string[] = []
  const entries: AttendanceEntry[] = Array.from({ length: 25 }, (_, index) => ({
    id: `saved-${index}`,
    memberId: `member-${index}`,
    name: `가상 출석 회원 ${index}`,
    attendanceDate: date,
    checkedInAt: '2026-10-07T00:00:00.000Z',
    version: 1,
    source: 'kiosk',
    reason: '',
  }))
  await page.route('**/api/admin/dojos/rouge-suwon/attendances/members?*', (route) => {
    const url = new URL(route.request().url())
    queries.push(url.search)
    return route.fulfill({ json: attendanceMembers(url, date, entries) })
  })
  await page.goto('/admin/suwon/attendance')
  const panel = page.getByRole('region', { name: '기간별 출석 기록', exact: true })
  const period = panel.getByRole('combobox', { name: '조회 기간', exact: true })
  const start = panel.getByLabel('시작일', { exact: true })
  const end = panel.getByLabel('종료일', { exact: true })
  await expect(panel.getByRole('button', { name: /출석 기록 보기$/ })).toHaveCount(25)
  await expect(
    panel.getByRole('button', { name: '가상 출석 회원 24 출석 기록 보기', exact: true }),
  ).toBeVisible()
  await expect(panel.getByText('1회', { exact: true })).toHaveCount(25)
  await expect(start).toHaveValue(date)
  await expect(end).toHaveValue(date)
  await expect(panel.getByText(/조회 기간: /)).toHaveCount(0)
  await expect(panel.getByText(/총 출석/)).toHaveCount(0)
  await expect(panel.getByRole('navigation')).toHaveCount(0)
  // 개발 StrictMode의 취소된 초기 요청 수와 별개로 모든 초기 조건은 오늘이어야 한다.
  expect(queries.length).toBeGreaterThan(0)
  for (const query of queries)
    expect(queryConditions(query)).toMatchObject({ period: 'today', includeExpired: 'false' })
  for (const [preset, firstDate] of [
    ['1m', '2026-09-07'],
    ['3m', '2026-07-07'],
    ['6m', '2026-04-07'],
    ['12m', '2025-10-07'],
    ['today', date],
  ]) {
    const count = queries.length
    await period.selectOption(preset)
    await expect(start).toHaveValue(firstDate)
    await expect(end).toHaveValue(date)
    await expect
      .poll(() => queryConditions(queries.at(-1) ?? ''))
      .toMatchObject({ period: preset, includeExpired: 'false' })
    expect(queries).toHaveLength(count + 1)
    await expect(panel).toHaveAttribute('aria-busy', 'false')
    await expect(panel.getByRole('button', { name: /출석 기록 보기$/ })).toHaveCount(25)
  }
  const countBeforeModeChange = queries.length
  await period.selectOption('custom')
  await expect(start).toHaveValue(date)
  await expect(end).toHaveValue(date)
  await page.clock.runFor(350)
  expect(queries).toHaveLength(countBeforeModeChange)
  const count = queries.length
  await end.fill('')
  await start.fill('2026-10-01')
  await end.fill('2026-10-08')
  await expect(period).toHaveValue('custom')
  await expect
    .poll(() => queryConditions(queries.at(-1) ?? ''))
    .toMatchObject({ startDate: '2026-10-01', endDate: '2026-10-08', includeExpired: 'false' })
  expect(queries).toHaveLength(count + 1)
  await expect(panel).toHaveAttribute('aria-busy', 'false')
  await expect(panel.getByRole('button', { name: /출석 기록 보기$/ })).toHaveCount(25)
  await page.screenshot({
    path: testInfo.outputPath('attendance-range-members-25-desktop.png'),
    fullPage: true,
  })

  const name = panel.getByRole('searchbox', { name: '이름', exact: true })
  const validName = '가'.repeat(100)
  const countBeforeNameChange = queries.length
  await name.fill(validName + '나')
  await expect(name).toHaveAttribute('aria-invalid', 'true')
  await expect(name).toHaveAccessibleDescription('이름 검색은 100자까지 입력할 수 있습니다.')
  await page.clock.runFor(350)
  expect(queries).toHaveLength(countBeforeNameChange)
  await name.fill(' ' + validName + ' ')
  await expect(name).toHaveAttribute('aria-invalid', 'false')
  await expect.poll(() => queryConditions(queries.at(-1) ?? '').q).toBe(validName)
  expect(queries).toHaveLength(countBeforeNameChange + 1)
})

test('직접 범위의 역전·빈 날짜는 요청하지 않고 실패한 재조회에 기존 성공 결과를 남기지 않는다', async ({
  page,
}, info) => {
  const pageErrors: string[] = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  await page.addInitScript(() => {
    const messages: string[] = []
    window.addEventListener('error', (event) => messages.push(event.message))
    Object.defineProperty(window, '__attendanceRangeWindowErrors', { value: messages })
  })
  await session(page)
  const queries: string[] = []
  let failRefresh = false
  await page.route('**/api/admin/dojos/rouge-suwon/attendances/members?*', (route) => {
    const url = new URL(route.request().url())
    queries.push(url.search)
    if (failRefresh) return route.fulfill({ status: 503, json: { code: 'DATABASE_UNAVAILABLE' } })
    return route.fulfill({ json: attendanceMembers(url, date, [storedEntry]) })
  })
  await page.goto('/admin/suwon/attendance')
  const panel = page.getByRole('region', { name: '기간별 출석 기록', exact: true })
  await expect(panel.getByRole('button', { name: /출석 기록 보기$/ })).toHaveCount(1)
  const initialRequests = queries.length
  expect(initialRequests).toBeGreaterThan(0)
  await panel.getByLabel('시작일', { exact: true }).fill('2026-10-08')
  await expect(panel.getByRole('alert')).toContainText('종료일은 시작일과 같거나 이후여야 합니다')
  await expect(panel.getByLabel('종료일', { exact: true })).toHaveAttribute('aria-invalid', 'true')
  await expect(panel.getByLabel('종료일', { exact: true })).toHaveCSS(
    'border-top-color',
    await panel.getByRole('alert').evaluate((element) => getComputedStyle(element).color),
  )
  expect(queries).toHaveLength(initialRequests)
  await panel.getByLabel('시작일', { exact: true }).fill('')
  await expect(panel.getByRole('alert')).toContainText('시작일을 입력해주세요.')
  expect(queries).toHaveLength(initialRequests)
  await panel.getByLabel('시작일', { exact: true }).fill(date)
  await expect(panel.getByRole('alert')).toHaveCount(0)
  await expect(panel.getByRole('button', { name: /출석 기록 보기$/ })).toHaveCount(1)
  await page.clock.runFor(350)
  expect(queries).toHaveLength(initialRequests)
  failRefresh = true
  await panel.getByLabel('시작일', { exact: true }).fill('2026-10-06')
  await expect(panel.getByRole('alert')).toContainText('출석 기록을 불러오지 못했습니다')
  await expect(panel.getByRole('button', { name: /출석 기록 보기$/ })).toHaveCount(0)
  await expect(panel.getByText('검색 결과가 없습니다.', { exact: true })).toHaveCount(0)
  await expect(panel.getByText(/조회 기간: /)).toHaveCount(0)
  expect(queries).toHaveLength(initialRequests + 1)
  const windowErrors: unknown = await page.evaluate(async () => {
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    )
    return Reflect.get(window, '__attendanceRangeWindowErrors')
  })
  await info.attach('attendance-range-errors.json', {
    body: JSON.stringify({ pageErrors, windowErrors }),
    contentType: 'application/json',
  })
  expect(pageErrors).toEqual([])
  expect(windowErrors).toEqual([])
})

test('프리셋 재조회는 서버 자정을 반영하고 지연 응답은 새 날짜 초안을 덮어쓰지 않는다', async ({
  page,
}) => {
  await session(page)
  const queries: string[] = []
  let release: (() => void) | undefined
  const delayed = new Promise<void>((resolve) => {
    release = resolve
  })
  let markStarted: (() => void) | undefined
  const started = new Promise<void>((resolve) => {
    markStarted = resolve
  })
  await page.route('**/api/admin/dojos/rouge-suwon/attendances/members?*', async (route) => {
    const url = new URL(route.request().url())
    queries.push(url.search)
    const requestedPeriod = url.searchParams.get('period')
    if (requestedPeriod === '3m') {
      markStarted?.()
      await delayed
    }
    const responseToday = requestedPeriod === '1m' || requestedPeriod === '3m' ? '2026-10-08' : date
    return route.fulfill({ json: attendanceMembers(url, responseToday) })
  })
  await page.goto('/admin/suwon/attendance')
  const panel = page.getByRole('region', { name: '기간별 출석 기록', exact: true })
  const period = panel.getByRole('combobox', { name: '조회 기간', exact: true })
  const start = panel.getByLabel('시작일', { exact: true })
  const end = panel.getByLabel('종료일', { exact: true })
  await expect(start).toHaveValue(date)
  await period.selectOption('1m')
  await expect(start).toHaveValue('2026-09-08')
  await expect(end).toHaveValue('2026-10-08')
  await period.selectOption('3m')
  await started
  await expect(panel.getByRole('status')).toContainText('불러오는 중')
  await expect(panel.getByText('검색 결과가 없습니다.', { exact: true })).toHaveCount(0)
  await start.fill('2026-09-01')
  await end.fill('2026-09-30')
  release?.()
  await expect(panel).toHaveAttribute('aria-busy', 'false')
  await expect(panel.getByText('검색 결과가 없습니다.', { exact: true })).toBeVisible()
  await expect(period).toHaveValue('custom')
  await expect(start).toHaveValue('2026-09-01')
  await expect(end).toHaveValue('2026-09-30')
  expect(queryConditions(queries.at(-1) ?? '')).toMatchObject({
    startDate: '2026-09-01',
    endDate: '2026-09-30',
    includeExpired: 'false',
  })
})
for (const switchToCustom of [false, true]) {
  test(`자정을 넘긴 선택 회원의 프리셋 적용은 확정 범위와 맞춘다 (직접 지정 ${switchToCustom})`, async ({
    page,
  }) => {
    await session(page)
    const requests: URLSearchParams[] = []
    const response = requestGate()
    const tomorrow = '2026-10-08'
    let nextToday = date
    await page.route('**/api/admin/dojos/rouge-suwon/attendances/members?*', async (route) => {
      const url = new URL(route.request().url())
      requests.push(url.searchParams)
      if (url.searchParams.get('period') !== '1m')
        return route.fulfill({ json: attendanceMembers(url, nextToday, [storedEntry]) })
      await response.hold()
      nextToday = tomorrow
      const responseToday = switchToCustom ? tomorrow : date
      return route.fulfill({ json: attendanceMembers(url, responseToday, [storedEntry]) })
    })
    await page.route(`**/members/${storedEntry.memberId}/attendances/range?*`, (route) => {
      const url = new URL(route.request().url())
      return route.fulfill({
        json: {
          ...attendanceRange(url, nextToday, [storedEntry]),
          memberId: storedEntry.memberId,
        } satisfies AttendanceMemberRange,
      })
    })
    await page.goto('/admin/suwon/attendance')
    const panel = page.getByRole('region', { name: '기간별 출석 기록', exact: true })
    const period = panel.getByRole('combobox', { name: '조회 기간', exact: true })
    await panel.getByRole('button', { name: `${storedEntry.name} 출석 기록 보기` }).click()
    const detail = panel.getByRole('region', { name: '선택 회원 출석 기록', exact: true })
    await expect(detail).toContainText('기간 전체 총 1회')
    const initialCount = requests.length
    await period.selectOption('1m')
    await response.started
    if (switchToCustom) await period.selectOption('custom')
    response.release()
    await expect(panel).toHaveAttribute('aria-busy', 'false')
    await expect(detail).toContainText('기간 전체 총 1회')
    const from = switchToCustom ? '2026-09-08' : '2026-09-07'
    const through = switchToCustom ? tomorrow : date
    await expect(panel.getByLabel('시작일', { exact: true })).toHaveValue(from)
    await expect(panel.getByLabel('종료일', { exact: true })).toHaveValue(through)
    await expect(
      detail.getByRole('cell', {
        name: `${through}, 출석` + (switchToCustom ? ' 없음' : ''),
        exact: true,
      }),
    ).toBeVisible()
    await detail.getByRole('combobox', { name: '출석 월', exact: true }).selectOption('2026-09')
    await expect(
      detail.getByRole('cell', { name: `${from}, 출석 없음`, exact: true }),
    ).toBeVisible()
    expect(requests).toHaveLength(initialCount + (switchToCustom ? 1 : 2))
    if (!switchToCustom) {
      expect(requests.at(-1)?.get('startDate')).toBe(from)
      expect(requests.at(-1)?.get('endDate')).toBe(through)
    }
  })
}

test('회원 목록 최초 조회 실패는 자동 재시도나 빈 출석으로 표시하지 않고 명시 조회로 회복한다', async ({
  page,
}) => {
  await session(page)
  const queries: string[] = []
  let failed = true
  await page.route('**/api/admin/dojos/rouge-suwon/attendances/members?*', (route) => {
    const url = new URL(route.request().url())
    queries.push(url.search)
    if (failed) return route.fulfill({ status: 503, json: { code: 'DATABASE_UNAVAILABLE' } })
    return route.fulfill({ json: attendanceMembers(url, date, [storedEntry]) })
  })
  await page.goto('/admin/suwon/attendance')
  await expect(page.getByRole('alert')).toContainText('출석 기록을 불러오지 못했습니다')
  await expect(page.getByText('검색 결과가 없습니다.', { exact: true })).toHaveCount(0)
  const failedRequests = queries.length
  expect(failedRequests).toBeGreaterThan(0)
  await page.clock.runFor(30_000)
  expect(queries).toHaveLength(failedRequests)
  failed = false
  await page.getByRole('button', { name: '다시 조회', exact: true }).click()
  await expect(
    page.getByRole('button', { name: `${storedEntry.name} 출석 기록 보기`, exact: true }),
  ).toBeVisible()
  await expect(page.getByRole('alert')).toHaveCount(0)
  expect(queries).toHaveLength(failedRequests + 1)
  expect(queryConditions(queries.at(-1) ?? '')).toMatchObject({
    period: 'today',
    includeExpired: 'false',
  })
  await expect(page).toHaveURL(/\/admin\/suwon\/attendance$/)
})

const profile: ManagedMember = {
  id: 'member',
  branchId: 'rouge-suwon',
  name: '가상 출석 회원',
  phone: '01011112222',
  registeredDate: date,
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
    startDate: date,
    endDate: date,
    status: 'active',
    pauses: [],
  },
}
const storedEntry: AttendanceEntry = {
  id: 'saved',
  memberId: 'member',
  name: profile.name,
  attendanceDate: date,
  checkedInAt: '2026-10-07T00:00:00.000Z',
  source: 'admin',
  reason: '수동 기록',
  version: 1,
}
async function memberDetail(page: Page) {
  await session(page)
  await page.clock.setFixedTime(new Date('2026-10-07T01:00:00.000Z'))
  await page.route('**/api/admin/dojos/rouge-suwon/members/member', (route) =>
    route.fulfill({
      json: { branchId: 'rouge-suwon', member: profile, today: date, environment: 'test' },
    }),
  )
  await page.route('**/members/member/history', (route) =>
    route.fulfill({
      json: {
        branchId: 'rouge-suwon',
        memberId: 'member',
        periods: [],
        purchases: [],
        payments: [],
        refunds: [],
        pauses: [],
        changes: [],
      },
    }),
  )
  await page.route('**/members/member/changes', (route) =>
    route.fulfill({
      json: {
        branchId: 'rouge-suwon',
        memberId: 'member',
        entries: [],
      },
    }),
  )
  await page.route('**/members/member/attendances/changes', (route) =>
    route.fulfill({
      json: {
        branchId: 'rouge-suwon',
        memberId: 'member',
        entries: [],
      },
    }),
  )
  await page.route('**/members/member/attendances', (route) =>
    route.fulfill({
      json: {
        branchId: 'rouge-suwon',
        memberId: 'member',
        date: null,
        today: date,
        entries: [],
      },
    }),
  )
}
test('정정은 불명확한 저장의 입력·키를 보존하고 과거 확인을 이용 승인과 구분한다', async ({
  page,
}) => {
  await memberDetail(page)
  const requests: { key: string | undefined; body: string | null }[] = []
  await page.route('**/members/member/attendances', (route) =>
    route.fulfill({
      json: {
        branchId: 'rouge-suwon',
        memberId: 'member',
        date: null,
        today: date,
        entries: [storedEntry],
      },
    }),
  )
  await page.route('**/members/member/attendances/saved', (route) => {
    expect(route.request().method()).toBe('PATCH')
    expect(route.request().headers()['x-csrf-token']).toBe('synthetic-csrf')
    requests.push({
      key: route.request().headers()['idempotency-key'],
      body: route.request().postData(),
    })
    if (requests.length === 1)
      return route.fulfill({ status: 422, json: { code: 'UNEXPECTED_RESPONSE' } })
    if (requests.length === 2)
      return route.fulfill({ status: 503, json: { code: 'DATABASE_UNAVAILABLE' } })
    if (requests.length === 3)
      return route.fulfill({
        status: 403,
        contentType: 'text/html',
        body: 'private platform failure',
      })
    if (requests.length === 4) return route.fulfill({ json: { attendanceId: 'incomplete' } })
    return route.fulfill({
      json: {
        branchId: 'rouge-suwon',
        attendanceId: 'saved',
        attendanceDate: date,
        checkedInAt: storedEntry.checkedInAt,
        version: 2,
        outcome: 'corrected',
        replayed: true,
      },
    })
  })
  await page.goto('/admin/suwon/members/member')
  await page.getByRole('tab', { name: '출석', exact: true }).click()
  const attendanceTable = page.getByRole('table', { name: '출석 기록', exact: true })
  await expect(
    attendanceTable.getByRole('link', { name: storedEntry.name, exact: true }),
  ).toHaveCount(0)
  await expect(
    attendanceTable.getByRole('cell', { name: storedEntry.name, exact: true }),
  ).toBeVisible()
  await page.getByRole('button', { name: `${date} 출석 시각 정정`, exact: true }).click()
  const form = page.getByRole('dialog', { name: '출석 시각 정정', exact: true })
  await expectDialogActions(page, form, false)
  await expect(form.getByRole('button', { name: '저장', exact: true })).toBeDisabled()
  await form.getByLabel('출석 정정 사유').fill('시각 정정')
  await form.getByRole('button', { name: '저장', exact: true }).click()
  await expect(adminSaveRetryDialog(page)).toBeVisible()
  await expect(form.getByLabel('출석 정정 사유')).toBeDisabled()
  await expect(form.getByRole('button', { name: '닫기', exact: true })).toBeDisabled()
  await expect(form.getByRole('button', { name: '취소', exact: true })).toBeDisabled()
  await page.keyboard.press('Escape')
  await expect(form).toBeVisible()
  for (const attempt of [2, 3, 4, 5]) {
    await adminSaveRetryDialog(page)
      .getByRole('button', { name: '같은 요청 다시 보내기', exact: true })
      .click()
    await expect.poll(() => requests.length).toBe(attempt)
    if (attempt < 5) {
      await expect(adminSaveRetryDialog(page).getByRole('status')).toHaveText(
        '아직 저장 결과를 확인하지 못했습니다.',
      )
      await expect(form.getByLabel('출석 정정 사유')).toBeDisabled()
    }
    if (attempt === 2) {
      const parentTab = page
        .locator('[role="tablist"][aria-label="회원 상세 보기"] [role="tab"]')
        .first()
      const box = await parentTab.boundingBox()
      if (!box) throw new Error('회원 상세 탭 위치를 확인할 수 없습니다.')
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
      await expect(form).toBeVisible()
      const dialogBounds = await form.boundingBox()
      if (!dialogBounds) throw new Error('출석 정정 창 위치를 확인할 수 없습니다.')
      expect(dialogBounds.x > 2 || dialogBounds.y > 2).toBe(true)
      await page.mouse.click(2, 2)
      await expect(form).toBeVisible()
      await expect(parentTab).toHaveAttribute('aria-selected', 'false')
      await expect(form.getByRole('button', { name: '닫기', exact: true })).toBeDisabled()
    }
  }
  await expect(form.getByRole('status')).toContainText('현재 이용 가능 승인이 아닙니다')
  expect(requests).toHaveLength(5)
  for (const request of requests) expect(request).toEqual(requests[0])
  await form.getByRole('button', { name: '닫기', exact: true }).last().click()
  await expect(form).toHaveCount(0)
  expect(requests).toHaveLength(5)
})
test('회원 출석 시각 정정은 같은 날짜의 한국 시각·버전·사유를 전송하고 조회를 갱신한다', async ({
  page,
}, testInfo) => {
  await memberDetail(page)
  let entry = { ...storedEntry }
  let collectionPosts = 0
  let corrections = 0
  await page.route('**/members/member/attendances', (route) => {
    if (route.request().method() === 'POST') collectionPosts += 1
    return route.fulfill({
      json: {
        branchId: 'rouge-suwon',
        memberId: 'member',
        date: null,
        today: date,
        entries: [entry],
      },
    })
  })
  await page.route('**/members/member/attendances/saved', (route) => {
    expect(route.request().method()).toBe('PATCH')
    corrections += 1
    expect(route.request().postDataJSON()).toEqual({
      version: 1,
      checkedInAt: '2026-10-07T00:05:00.000Z',
      reason: '시각 오기',
    })
    entry = { ...entry, checkedInAt: '2026-10-07T00:05:00.000Z', version: 2, reason: '시각 오기' }
    return route.fulfill({
      json: {
        branchId: 'rouge-suwon',
        attendanceId: entry.id,
        attendanceDate: date,
        checkedInAt: entry.checkedInAt,
        version: 2,
        outcome: 'corrected',
        replayed: false,
      },
    })
  })
  await page.goto('/admin/suwon/members/member')
  await expect(page.getByRole('button', { name: '관리자 수동 출석' })).toHaveCount(0)
  await expect(page.getByRole('dialog', { name: '관리자 수동 출석' })).toHaveCount(0)
  await page.getByRole('tab', { name: '출석', exact: true }).click()
  await page.getByRole('button', { name: `${date} 출석 시각 정정`, exact: true }).click()
  const form = page.getByRole('dialog', { name: '출석 시각 정정', exact: true })
  await expect(form.locator('dt')).toHaveText(['출석일', '현재 출석 시각'])
  await expect(form.locator('dd')).toHaveText([date, '09:00:00'])
  await form.getByLabel('정정할 한국 시각').fill('09:05:00')
  await form.getByLabel('출석 정정 사유').fill('시각 오기')
  for (const width of [320, 390, 1440]) {
    await page.setViewportSize({ width, height: 900 })
    await expect(form).toBeVisible()
    expect(await form.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true)
    await form.screenshot({ path: testInfo.outputPath(`attendance-correction-${width}.png`) })
  }
  await form.getByRole('button', { name: '저장', exact: true }).click()
  await expect(form.getByRole('status')).toContainText('출석 시각을 정정했습니다.')
  expect(corrections).toBe(1)
  await form.getByRole('button', { name: '닫기' }).last().click()
  expect(corrections).toBe(1)
  const corrected = page.getByRole('cell', { name: '09:05:00', exact: true }).locator('..')
  await expect(corrected.getByText('정정됨', { exact: true })).toHaveClass(/business-status-info/)
  expect(collectionPosts).toBe(0)
})

test('회원 출석 감사는 관리자·사유·한국 시각의 변경 전후를 표시한다', async ({ page }) => {
  await memberDetail(page)
  await page.route('**/members/member/attendances/changes', (route) =>
    route.fulfill({
      json: {
        branchId: 'rouge-suwon',
        memberId: 'member',
        entries: [
          {
            id: 'audit',
            attendanceId: 'saved',
            operation: 'attendance.corrected',
            beforeJson: JSON.stringify({
              id: 'saved',
              memberId: 'member',
              checkedInAt: '2026-10-07T00:00:00.000Z',
            }),
            afterJson: JSON.stringify({
              id: 'saved',
              memberId: 'member',
              checkedInAt: '2026-10-07T00:05:00.000Z',
            }),
            reason: '입력 오류 정정',
            recordedById: 'synthetic-admin',
            recordedBy: '가상 처리자',
            recordedAt: '2026-10-07T00:10:00.000Z',
          },
        ],
      },
    }),
  )
  await page.goto('/admin/suwon/members/member')
  await page.getByRole('tab', { name: '출석', exact: true }).click()
  await page.getByRole('tab', { name: '출석 변경 이력', exact: true }).click()
  const history = page.getByRole('region', { name: '출석 변경 이력', exact: true })
  const row = history.locator('tbody tr').first()
  await expect(row).toContainText('출석 정정')
  await expect(row).toContainText('2026년 10월 07일 09:10:00')
  await expect(row.getByText('가상 처리자', { exact: true })).toBeVisible()
  await expect(row).not.toContainText('입력 오류 정정')
  const open = row.getByRole('button', { name: '상세 보기', exact: true })
  await open.focus()
  await open.press('Enter')
  const detail = page.getByRole('dialog', { name: '출석 변경 상세', exact: true })
  await expect(detail.locator('dt')).toHaveText([
    '변경 종류',
    '변경 전 시각',
    '변경 후 시각',
    '사유',
    '처리 관리자',
    '기록 시각',
  ])
  await expect(detail.locator('dd')).toHaveText([
    '출석 정정',
    '2026년 10월 07일 09:00:00',
    '2026년 10월 07일 09:05:00',
    '입력 오류 정정',
    '가상 처리자',
    '2026년 10월 07일 09:10:00',
  ])
  await expect(detail.locator('pre')).toHaveCount(0)
  await expect(detail).not.toContainText(/기록 정보|audit|saved|synthetic-admin/)
  await detail.getByRole('button', { name: '닫기', exact: true }).last().click()
  await expect(open).toBeFocused()
})
for (const mode of ['취소', '늦은 성공'] as const) {
  const title =
    mode === '늦은 성공'
      ? '지점 이동 후 늦은 출석 조회 응답은 새 지점의 기록을 덮어쓰지 않는다'
      : '지점 이동 후 취소된 출석 조회는 새 지점의 기록을 바꾸지 않는다'
  test(title, async ({ page }) => {
    await session(page, [suwon, gwangju])
    if (mode === '늦은 성공') {
      await page.addInitScript(() => {
        const reads: { status: number; aborted: boolean; body: unknown }[] = []
        Object.defineProperty(window, '__lateBranchReads', { value: reads })
        const originalFetch = window.fetch.bind(window)
        window.fetch = async (input, init) => {
          if (
            typeof input !== 'string' ||
            new URL(input, location.origin).pathname !==
              '/api/admin/dojos/rouge-suwon/attendances/members' ||
            (init?.method ?? 'GET').toUpperCase() !== 'GET'
          )
            return originalFetch(input, init)
          const signal = init?.signal
          const response = await originalFetch(input, { ...init, signal: undefined })
          const readJson = response.json.bind(response)
          response.json = async () => {
            const body: unknown = await readJson()
            reads.push({ status: response.status, aborted: signal?.aborted ?? false, body })
            return body
          }
          return response
        }
      })
    }
    let release: (() => void) | undefined
    let markStarted: (() => void) | undefined
    let markFinished: (() => void) | undefined
    let fulfillError: unknown
    let suwonRequests = 0
    const delayed = new Promise<void>((resolve) => {
      release = resolve
    })
    const started = new Promise<void>((resolve) => {
      markStarted = resolve
    })
    const finished = new Promise<void>((resolve) => {
      markFinished = resolve
    })
    const failedRequests: string[] = []
    const gwangjuResponses: number[] = []
    page.on('response', (response) => {
      if (
        new URL(response.url()).pathname === '/api/admin/dojos/rouge-gwangju/attendances/members' &&
        response.request().method() === 'GET'
      )
        gwangjuResponses.push(response.status())
    })
    page.on('requestfailed', (request) => {
      if (new URL(request.url()).pathname === '/api/admin/dojos/rouge-suwon/attendances/members')
        failedRequests.push(request.failure()?.errorText ?? '')
    })
    await page.route('**/api/admin/dojos/rouge-suwon/attendances/members?*', async (route) => {
      suwonRequests += 1
      markStarted?.()
      await delayed
      if (mode === '취소') {
        markFinished?.()
        return
      }
      try {
        await route.fulfill({
          json: attendanceMembers(new URL(route.request().url()), date, [storedEntry]),
        })
      } catch (error) {
        fulfillError = error
      } finally {
        markFinished?.()
      }
    })
    await page.route('**/api/admin/dojos/rouge-gwangju/attendances/members?*', (route) =>
      route.fulfill({ json: attendanceMembers(new URL(route.request().url())) }),
    )
    await page.route('**/api/admin/dojos/rouge-gwangju/dashboard', (route) =>
      route.fulfill({ json: gwangjuDashboard }),
    )
    try {
      await page.goto('/admin/suwon/attendance')
      await started
      await page.getByLabel('관리 지점').selectOption('gwangju')
      await expect(page).toHaveURL(/\/admin\/gwangju$/)
      await expect(page.getByLabel('관리 지점')).toHaveValue('gwangju')
      const menu = page.getByRole('link', { name: '출석 기록', exact: true })
      await expect(menu).toHaveAttribute('href', '/admin/gwangju/attendance')
      await page
        .locator('a[href="/admin/gwangju/attendance"]')
        .getByText('출석 기록', { exact: true })
        .click()
      await expect.poll(() => gwangjuResponses).toEqual([200])
      await expect(page).toHaveURL(/\/admin\/gwangju\/attendance$/)
      const empty = page.getByText('검색 결과가 없습니다.', { exact: true })
      await expect(empty).toBeVisible()
      expect(suwonRequests).toBe(1)
      if (mode === '취소') await expect.poll(() => failedRequests).toEqual(['net::ERR_ABORTED'])
      release?.()
      await finished
      if (mode === '늦은 성공') {
        expect(fulfillError).toBeUndefined()
        await expect
          .poll(() => page.evaluate(() => Reflect.get(window, '__lateBranchReads')))
          .toEqual([
            {
              status: 200,
              aborted: true,
              body: expect.objectContaining({
                branchId: 'rouge-suwon',
                members: [
                  expect.objectContaining({
                    memberId: storedEntry.memberId,
                    name: storedEntry.name,
                  }),
                ],
              }),
            },
          ])
      }
      await page.evaluate(
        () =>
          new Promise<void>((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
          ),
      )
      await expect(page).toHaveURL(/\/admin\/gwangju\/attendance$/)
      await expect(empty).toBeVisible()
      await expect(page.getByText(storedEntry.name, { exact: true })).toHaveCount(0)
      expect(suwonRequests).toBe(1)
    } finally {
      release?.()
      if (suwonRequests > 0) await finished
    }
  })
}

for (const resource of ['attendance', 'changes'] as const) {
  test(`회원 ${resource} 조회 실패는 해당 목록만 다시 조회한다`, async ({ page }) => {
    await memberDetail(page)
    let failing = true
    const requests: string[] = []
    const path =
      resource === 'attendance'
        ? '**/members/member/attendances'
        : '**/members/member/attendances/changes'
    await page.route(path, (route) => {
      requests.push(route.request().method())
      if (failing) {
        return route.fulfill({ status: 503, json: { code: 'DATABASE_UNAVAILABLE' } })
      }
      return route.fallback()
    })
    await page.goto('/admin/suwon/members/member')
    await page.getByRole('tab', { name: '출석', exact: true }).click()
    if (resource === 'changes')
      await page.getByRole('tab', { name: '출석 변경 이력', exact: true }).click()
    const region = page.getByRole('region', {
      name: resource === 'attendance' ? '회원 출석 이력' : '출석 변경 이력',
      exact: true,
    })
    await expect(region.getByRole('alert')).toBeVisible()
    failing = false
    await region
      .getByRole('button', {
        name: resource === 'attendance' ? '출석 다시 조회' : '출석 변경 이력 다시 조회',
        exact: true,
      })
      .click()
    await expect(region.getByRole('alert')).toHaveCount(0)
    expect(requests.every((method) => method === 'GET')).toBe(true)
    expect(requests.length).toBeGreaterThanOrEqual(2)
  })
}

for (const failedResource of ['attendance', 'changes'] as const) {
  test(`저장 후 ${failedResource} GET 실패는 해당 자원만 재조회한다`, async ({ page }) => {
    await memberDetail(page)
    let saved = false
    let failing = true
    let attendanceReads = 0
    let changeReads = 0
    let writes = 0
    await page.route('**/members/member/attendances/saved', (route) => {
      expect(route.request().method()).toBe('PATCH')
      writes += 1
      saved = true
      return route.fulfill({
        json: {
          branchId: 'rouge-suwon',
          attendanceId: storedEntry.id,
          attendanceDate: date,
          checkedInAt: storedEntry.checkedInAt,
          version: 2,
          outcome: 'corrected',
          replayed: false,
        },
      })
    })
    await page.route('**/members/member/attendances', (route) => {
      attendanceReads += 1
      if (saved && failing && failedResource === 'attendance')
        return route.fulfill({ status: 503, json: { code: 'DATABASE_UNAVAILABLE' } })
      return route.fulfill({
        json: {
          branchId: 'rouge-suwon',
          memberId: 'member',
          date: null,
          today: date,
          entries: [storedEntry],
        },
      })
    })
    await page.route('**/members/member/attendances/changes', (route) => {
      changeReads += 1
      if (saved && failing && failedResource === 'changes')
        return route.fulfill({ status: 503, json: { code: 'DATABASE_UNAVAILABLE' } })
      return route.fulfill({ json: { branchId: 'rouge-suwon', memberId: 'member', entries: [] } })
    })
    await page.goto('/admin/suwon/members/member')
    await page.getByRole('tab', { name: '출석', exact: true }).click()
    await expect(page.getByRole('button', { name: `${date} 출석 시각 정정` })).toBeVisible()
    await expect.poll(() => changeReads).toBeGreaterThan(0)
    const beforeAttendance = attendanceReads
    const beforeChanges = changeReads
    await page.getByRole('button', { name: `${date} 출석 시각 정정` }).click()
    const dialog = page.getByRole('dialog', { name: '출석 시각 정정', exact: true })
    await dialog.getByLabel('출석 정정 사유').fill('수동 기록')
    await dialog.getByRole('button', { name: '저장', exact: true }).click()
    await expect(dialog.getByRole('status')).toContainText('출석 시각을 정정했습니다')
    await expect.poll(() => attendanceReads).toBeGreaterThan(beforeAttendance)
    await expect.poll(() => changeReads).toBeGreaterThan(beforeChanges)
    await dialog.getByRole('button', { name: '닫기' }).last().click()
    if (failedResource === 'changes')
      await page.getByRole('tab', { name: '출석 변경 이력' }).click()
    const region = page.getByRole('region', {
      name: failedResource === 'attendance' ? '회원 출석 이력' : '출석 변경 이력',
      exact: true,
    })
    await expect(region.getByRole('alert')).toBeVisible()
    await expect(
      region.getByText(
        failedResource === 'attendance'
          ? '저장된 출석이 없습니다'
          : '저장된 출석 변경 이력이 없습니다.',
        { exact: true },
      ),
    ).toHaveCount(0)
    failing = false
    const attendanceAfterSave = attendanceReads
    const changesAfterSave = changeReads
    await region
      .getByRole('button', {
        name: failedResource === 'attendance' ? '출석 다시 조회' : '출석 변경 이력 다시 조회',
      })
      .click()
    if (failedResource === 'attendance') {
      await expect(region.getByText(storedEntry.reason, { exact: true })).toBeVisible()
      expect(attendanceReads).toBe(attendanceAfterSave + 1)
      expect(changeReads).toBe(changesAfterSave)
    }
    if (failedResource === 'changes') {
      await expect(region.getByText('저장된 출석 변경 이력이 없습니다.')).toBeVisible()
      expect(changeReads).toBe(changesAfterSave + 1)
      expect(attendanceReads).toBe(attendanceAfterSave)
    }
    expect(writes).toBe(1)
  })
}

test('출석 하위 탭은 키보드로 이동하고 감사 순서와 긴 사유 전체를 보존한다', async ({
  page,
}, testInfo) => {
  await memberDetail(page)
  const longReason = `원문 시작 ${'가상사유'.repeat(600)} 원문 끝`
  const entries = Array.from({ length: 201 }, (_, index) => ({
    id: `audit-${index}`,
    attendanceId: `attendance-${index}`,
    operation: 'attendance.created',
    beforeJson: null,
    afterJson: JSON.stringify({
      id: `attendance-${index}`,
      memberId: 'member',
      checkedInAt: '2020-01-01T00:00:00.000Z',
      note: index === 100 ? longReason : '',
    }),
    reason: index === 100 ? longReason : '',
    recordedById: 'synthetic-admin',
    recordedBy: `가상 처리자 ${index}`,
    recordedAt: '2026-10-07T00:10:00.000Z',
  }))
  await page.route('**/members/member/attendances/changes', (route) =>
    route.fulfill({ json: { branchId: 'rouge-suwon', memberId: 'member', entries } }),
  )
  await page.goto('/admin/suwon/members/member')
  await page.getByRole('tab', { name: '출석', exact: true }).click()
  const first = page.getByRole('tab', { name: '회원 출석 이력', exact: true })
  const second = page.getByRole('tab', { name: '출석 변경 이력', exact: true })
  const attendancePanel = page.getByRole('tabpanel', { name: '회원 출석 이력', exact: true })
  const auditPanel = page.getByRole('tabpanel', { name: '출석 변경 이력', exact: true })
  await expect(first).toHaveAttribute('aria-selected', 'true')
  await first.focus()
  await page.keyboard.press('End')
  await expect(second).toBeFocused()
  await expect(second).toHaveAttribute('aria-selected', 'true')
  await expect(auditPanel).toBeVisible()
  const auditTable = auditPanel.getByRole('region', { name: '출석 변경 이력 표' })
  const rows = auditTable.locator('tbody tr')
  await expect(rows).toHaveCount(201)
  await expect(rows.locator('td:nth-child(2)')).toHaveText(
    entries.map(({ recordedBy }) => recordedBy),
  )
  for (const index of [0, 100, 200]) {
    const opener = rows.nth(index).getByRole('button', { name: '상세 보기', exact: true })
    await opener.focus()
    await opener.press('Enter')
    const detail = page.getByRole('dialog', { name: '출석 변경 상세', exact: true })
    await expect(detail.locator('dd')).toHaveText([
      '출석 생성',
      '—',
      '2020년 01월 01일 09:00:00',
      entries[index].reason || '—',
      entries[index].recordedBy,
      '2026년 10월 07일 09:10:00',
    ])
    if (index === 100) {
      await page.setViewportSize({ width: 320, height: 640 })
      expect(await detail.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
        true,
      )
      const close = detail.getByRole('button', { name: '닫기', exact: true }).last()
      await close.focus()
      await expect(close).toBeInViewport()
      await page.screenshot({ path: testInfo.outputPath('attendance-audit-long-reason-320.png') })
    }
    await page.keyboard.press('Escape')
    await expect(opener).toBeFocused()
  }
  await page.setViewportSize({ width: 1280, height: 900 })
  await second.focus()
  await page.keyboard.press('Home')
  await expect(first).toBeFocused()
  await expect(first).toHaveAttribute('aria-selected', 'true')
  await expect(attendancePanel).toBeVisible()
  await page.keyboard.press('ArrowLeft')
  await expect(second).toBeFocused()
  await expect(second).toHaveAttribute('aria-selected', 'true')
  await expect(auditPanel).toBeVisible()

  const firstColumn = auditTable.getByRole('columnheader', { name: '변경 종류' })
  await firstColumn.evaluate((header) =>
    header.scrollIntoView({ block: 'center', inline: 'nearest' }),
  )
  await expect(firstColumn).toBeInViewport()
  await expect(rows.first()).toBeInViewport()
  await page.screenshot({ path: testInfo.outputPath('attendance-audit-table-viewport.png') })
})

test('출석 작업 창은 입력에 초점을 두고 닫으면 진입점으로 돌아간다', async ({ page }, testInfo) => {
  await memberDetail(page)
  await page.route('**/members/member/attendances', (route) =>
    route.fulfill({
      json: {
        branchId: 'rouge-suwon',
        memberId: 'member',
        date: null,
        today: date,
        entries: [storedEntry],
      },
    }),
  )
  await page.goto('/admin/suwon/members/member')
  await page.getByRole('tab', { name: '출석', exact: true }).click()
  const opener = page.getByRole('button', { name: `${date} 출석 시각 정정`, exact: true })
  const writes: string[] = []
  page.on('request', (request) => {
    if (request.method() !== 'GET') writes.push(request.method())
  })
  await opener.click()
  const dialog = page.getByRole('dialog', { name: '출석 시각 정정', exact: true })
  await expect(dialog.getByLabel('정정할 한국 시각')).toBeFocused()
  const reason = await expectRequiredReason(dialog, '출석 정정 사유')
  await reason.fill('   ')
  await reason.press('Tab')
  await expectMissingReason(dialog, reason, '출석 정정 사유')
  await expect(dialog.getByRole('button', { name: '저장', exact: true })).toBeDisabled()
  expect(writes).toHaveLength(0)
  await reason.fill('가상 사유')
  await expect(reason).not.toHaveAttribute('aria-invalid', 'true')
  for (const width of [320, 390, 1440]) {
    await page.setViewportSize({ width, height: 900 })
    expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
      true,
    )
    await dialog.screenshot({ path: testInfo.outputPath(`attendance-correction-${width}.png`) })
  }
  await dialog.getByRole('button', { name: '저장', exact: true }).focus()
  await page.keyboard.press('Tab')
  await expect(dialog.getByRole('button', { name: '닫기' })).toBeFocused()
  await page.keyboard.press('Shift+Tab')
  await expect(dialog.getByRole('button', { name: '저장', exact: true })).toBeFocused()
  await dialog.getByLabel('정정할 한국 시각').focus()
  await page.keyboard.press('Shift+Tab')
  await expect(dialog.getByRole('button', { name: '닫기' })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(opener).toBeFocused()
  expect(writes).toEqual([])
  await opener.click()
  await expect(reason).toHaveValue('')
  await expect(reason).not.toHaveAttribute('aria-invalid', 'true')
  await dialog.getByRole('button', { name: '취소', exact: true }).click()
  await expect(dialog).toHaveCount(0)
  await expect(opener).toBeFocused()
  expect(writes).toEqual([])
  await opener.click()
  await dialog.getByRole('button', { name: '닫기', exact: true }).click()
  await expect(dialog).toHaveCount(0)
  await expect(opener).toBeFocused()
  expect(writes).toEqual([])
})

test('21건 출석 감사에서 첫 행부터 마지막 행까지 대상과 순서를 표시한다', async ({
  page,
}, testInfo) => {
  await memberDetail(page)
  const legacyAdminId = 'legacy-admin-without-name'
  const legacyAdminIndex = 10
  const entries = Array.from({ length: 21 }, (_, index) => ({
    id: `audit-${index}`,
    attendanceId: `attendance-${index}`,
    operation: 'attendance.created',
    beforeJson: null,
    afterJson: JSON.stringify({
      id: `attendance-${index}`,
      checkedInAt: '2026-10-07T00:00:00.000Z',
    }),
    reason: '',
    recordedById: index === legacyAdminIndex ? legacyAdminId : null,
    recordedBy: index === legacyAdminIndex ? legacyAdminId : `가상 태블릿 ${index}`,
    recordedAt: '2026-10-07T00:10:00.000Z',
  }))
  await page.route('**/members/member/attendances/changes', (route) =>
    route.fulfill({ json: { branchId: 'rouge-suwon', memberId: 'member', entries } }),
  )
  await page.goto('/admin/suwon/members/member')
  await page.getByRole('tab', { name: '출석', exact: true }).click()
  await page.getByRole('tab', { name: '출석 변경 이력', exact: true }).click()
  const rows = page.getByRole('region', { name: '출석 변경 이력 표' }).locator('tbody tr')
  await expect(rows).toHaveCount(21)
  await expect(rows.nth(legacyAdminIndex).getByRole('cell').nth(1)).toHaveText('—')
  await expect(page.getByText(legacyAdminId, { exact: true })).toHaveCount(0)
  const firstDetail = rows.first().getByRole('button', { name: '상세 보기', exact: true })
  await firstDetail.focus()
  await firstDetail.press('Tab')
  await expect(rows.nth(1).getByRole('button', { name: '상세 보기', exact: true })).toBeFocused()
  for (const index of [0, 10, 20]) {
    const opener = rows.nth(index).getByRole('button', { name: '상세 보기', exact: true })
    await opener.click()
    const detail = page.getByRole('dialog', { name: '출석 변경 상세', exact: true })
    await expect(detail.locator('dd')).toHaveText([
      '출석 생성',
      '—',
      '2026년 10월 07일 09:00:00',
      '—',
      index === legacyAdminIndex ? '—' : entries[index].recordedBy,
      '2026년 10월 07일 09:10:00',
    ])
    await detail.getByRole('button', { name: '닫기', exact: true }).last().click()
    await expect(opener).toBeFocused()
  }
  await page.getByRole('tab', { name: '회원권', exact: true }).click()
  await page.getByRole('tab', { name: '출석', exact: true }).click()
  await expect(page.getByRole('tab', { name: '출석 변경 이력', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  )
  const table = page.getByRole('region', { name: '출석 변경 이력 표' })
  for (const width of [375, 768, 1440]) {
    await page.setViewportSize({ width, height: 900 })
    await rows.first().scrollIntoViewIfNeeded()
    const firstBox = await rows.first().boundingBox()
    const lastBox = await rows.last().boundingBox()
    expect(firstBox?.height).toBeLessThan(120)
    expect(lastBox?.height).toBeLessThan(120)
    await table.evaluate((element) => {
      element.scrollLeft = 0
    })
    await page.screenshot({ path: testInfo.outputPath(`attendance-audit-first-${width}.png`) })
    await rows.last().scrollIntoViewIfNeeded()
    await table.evaluate((element) => {
      element.scrollLeft = 0
    })
    await page.screenshot({ path: testInfo.outputPath(`attendance-audit-last-${width}.png`) })
    if (width === 375) {
      const scroll = await table.evaluate((element) => ({
        width: element.scrollWidth,
        client: element.clientWidth,
      }))
      expect(scroll.width).toBeGreaterThan(scroll.client)
      await table.focus()
      await table.press('ArrowRight')
      await expect.poll(() => table.evaluate((element) => element.scrollLeft)).toBeGreaterThan(0)
      await page.screenshot({
        path: testInfo.outputPath('attendance-audit-keyboard-scroll-375.png'),
      })
    }
  }
})

test('출석 변경 조회 권한 회수는 열린 창과 이전 회원 자료를 폐기한다', async ({ page }) => {
  await memberDetail(page)
  let revoke = false
  let release: (() => void) | undefined
  let markStarted: (() => void) | undefined
  const waiting = new Promise<void>((resolve) => {
    release = resolve
  })
  const started = new Promise<void>((resolve) => {
    markStarted = resolve
  })
  await page.route('**/api/admin/me', (route) =>
    route.fulfill({
      json: {
        admin: {
          id: 'synthetic-admin',
          name: '가상 관리자',
          email: 'attendance@example.test',
          role: 'branch_admin',
          version: 1,
        },
        dojos: revoke ? [] : [{ id: 'rouge-suwon', slug: 'suwon', name: '수원점' }],
        csrfToken: 'synthetic-csrf',
        expiresAt: '2026-10-08T00:00:00.000Z',
      },
    }),
  )
  await page.route('**/members/member/attendances/changes', async (route) => {
    markStarted?.()
    await waiting
    await route.fulfill({ status: 403, json: { code: 'FORBIDDEN' } }).catch(() => undefined)
  })
  await page.route('**/members/member/attendances', (route) =>
    route.fulfill({
      json: {
        branchId: 'rouge-suwon',
        memberId: 'member',
        date: null,
        today: date,
        entries: [storedEntry],
      },
    }),
  )
  await page.goto('/admin/suwon/members/member')
  await page.getByRole('tab', { name: '출석', exact: true }).click()
  await started
  await page.getByRole('button', { name: `${date} 출석 시각 정정`, exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '출석 시각 정정', exact: true })
  await dialog.getByLabel('출석 정정 사유').fill('가상 사유')
  revoke = true
  release?.()
  await expect(dialog).toHaveCount(0)
  await expect(page.getByText(profile.name, { exact: true })).toHaveCount(0)
  await expect(page.getByText('가상 사유', { exact: true })).toHaveCount(0)
})

test('#291 탈퇴가 확인되면 정정 창을 닫고 출석 기록을 조회 전용으로 유지한다', async ({ page }) => {
  await memberDetail(page)
  let withdrawn = false
  let saves = 0
  let attendanceReads = 0
  const latestEntry: AttendanceEntry = {
    ...storedEntry,
    checkedInAt: `${date}T00:10:00.000Z`,
    version: 2,
  }
  await page.route('**/api/admin/dojos/rouge-suwon/members/member', (route) =>
    route.fulfill({
      json: {
        branchId: profile.branchId,
        member: withdrawn
          ? { ...profile, withdrawnAt: `${date}T00:00:00.000Z`, status: 'withdrawn', version: 2 }
          : profile,
        today: date,
        environment: 'test',
      },
    }),
  )
  await page.route('**/members/member/attendances', (route) => {
    attendanceReads += 1
    return route.fulfill({
      json: {
        branchId: profile.branchId,
        memberId: profile.id,
        date: null,
        today: date,
        entries: [withdrawn ? latestEntry : storedEntry],
      },
    })
  })
  await page.route(`**/members/member/attendances/${storedEntry.id}`, (route) => {
    saves += 1
    withdrawn = true
    return route.fulfill({ status: 404, json: { code: 'ATTENDANCE_MEMBER_WITHDRAWN' } })
  })
  await page.goto('/admin/suwon/members/member')
  await page.getByRole('tab', { name: '출석', exact: true }).click()
  const opener = page.getByRole('button', { name: `${date} 출석 시각 정정`, exact: true })
  await opener.click()
  const form = page.getByRole('dialog', { name: '출석 시각 정정', exact: true })
  await form.getByRole('textbox', { name: '출석 정정 사유' }).fill('가상 탈퇴 경합 정정')
  await form.getByRole('button', { name: '저장', exact: true }).click()
  const notice = page.getByRole('alertdialog')
  await expect(notice).toContainText('탈퇴한 회원은 변경할 수 없어요.')
  const readsBeforeAcknowledgment = attendanceReads
  await notice.getByRole('button', { name: '확인', exact: true }).click()
  await expect.poll(() => attendanceReads).toBeGreaterThan(readsBeforeAcknowledgment)
  await expect(page.getByRole('table', { name: '출석 기록', exact: true })).toContainText('09:10')
  await expect(form).toHaveCount(0)
  await expect(opener).toHaveCount(0)
  await expect(page.getByRole('region', { name: '회원 출석 이력', exact: true })).toContainText(
    date,
  )
  await expect(page.getByRole('tab', { name: '출석 변경 이력', exact: true })).toBeVisible()
  await page.reload()
  await page.getByRole('tab', { name: '출석', exact: true }).click()
  await expect(page.getByRole('region', { name: '회원 출석 이력', exact: true })).toContainText(
    date,
  )
  await expect(opener).toHaveCount(0)
  await page.getByRole('tab', { name: '출석 변경 이력', exact: true }).click()
  await expect(page.getByRole('region', { name: '출석 변경 이력', exact: true })).toBeVisible()
  expect(saves).toBe(1)
})

test('행과 조회 세대가 바뀌어도 불명확 정정은 최초 대상·본문·키를 유지한다', async ({ page }) => {
  await memberDetail(page)
  const last: AttendanceEntry = {
    ...storedEntry,
    id: 'last',
    attendanceDate: '2026-10-05',
    checkedInAt: '2026-10-05T00:00:00.000Z',
    version: 3,
  }
  const replacement: AttendanceEntry = { ...last, id: 'replacement', version: 8 }
  let refreshed = false
  let firstAttendance = storedEntry
  let reads = 0
  let releaseMemberSave: (() => void) | undefined
  let markMemberSave: (() => void) | undefined
  const memberSaveStarted = new Promise<void>((resolve) => {
    markMemberSave = resolve
  })
  const memberSaveWaiting = new Promise<void>((resolve) => {
    releaseMemberSave = resolve
  })
  let releaseCorrection: (() => void) | undefined
  let markCorrection: (() => void) | undefined
  const correctionStarted = new Promise<void>((resolve) => {
    markCorrection = resolve
  })
  const correctionWaiting = new Promise<void>((resolve) => {
    releaseCorrection = resolve
  })
  const requests: { url: string; key: string | undefined; body: string | null }[] = []
  const firstRequests: { url: string; body: string | null }[] = []
  await page.route('**/api/admin/dojos/rouge-suwon/members/member', async (route) => {
    if (route.request().method() === 'GET')
      return route.fulfill({
        json: {
          branchId: profile.branchId,
          member: refreshed ? { ...profile, version: 2 } : profile,
          today: date,
          environment: 'test',
        },
      })
    markMemberSave?.()
    await memberSaveWaiting
    return route.fulfill({ json: { branchId: profile.branchId, targetId: profile.id, version: 2 } })
  })
  await page.route(
    (url) => url.pathname.endsWith('/members/member/attendances'),
    (route) => {
      try {
        parseAttendanceSearch(new URL(route.request().url()).searchParams, profile.id, date)
      } catch {
        return route.fulfill({ status: 400, json: { code: 'INVALID_INPUT' } })
      }
      reads += 1
      return route.fulfill({
        json: {
          branchId: profile.branchId,
          memberId: profile.id,
          date: null,
          today: date,
          entries: [firstAttendance, refreshed ? replacement : last],
        },
      })
    },
  )
  await page.route('**/members/member/attendances/saved', (route) => {
    firstRequests.push({ url: route.request().url(), body: route.request().postData() })
    firstAttendance = { ...storedEntry, checkedInAt: '2026-10-07T00:04:00.000Z', version: 2 }
    return route.fulfill({ status: 409, json: { code: 'CONFLICT' } })
  })
  await page.route('**/members/member/attendances/last', async (route) => {
    requests.push({
      url: route.request().url(),
      key: route.request().headers()['idempotency-key'],
      body: route.request().postData(),
    })
    if (requests.length === 1) {
      markCorrection?.()
      await correctionWaiting
      return route.fulfill({ status: 503, json: { code: 'DATABASE_UNAVAILABLE' } })
    }
    return route.fulfill({
      json: {
        branchId: profile.branchId,
        attendanceId: last.id,
        attendanceDate: last.attendanceDate,
        checkedInAt: '2026-10-05T00:05:00.000Z',
        version: 4,
        outcome: 'corrected',
        replayed: true,
      },
    })
  })
  try {
    await page.goto('/admin/suwon/members/member')
    await page.getByRole('tab', { name: '출석', exact: true }).click()
    const first = page.getByRole('button', { name: `${date} 출석 시각 정정` })
    await first.click()
    let dialog = page.getByRole('dialog', { name: '출석 시각 정정', exact: true })
    await expect(dialog).toContainText(date)
    await dialog.getByLabel('정정할 한국 시각').fill('09:02:00')
    await dialog.getByLabel('출석 정정 사유').fill('첫 행 정정')
    await dialog.getByRole('button', { name: '저장', exact: true }).click()
    await page
      .getByRole('alertdialog', { name: '이번 변경은 저장되지 않았어요.' })
      .getByRole('button', { name: '최신 정보 확인', exact: true })
      .click()
    await expect(dialog.getByRole('alert')).toHaveCount(0)
    await expect(dialog.getByLabel('출석 정정 사유')).toHaveValue('첫 행 정정')
    await expect(dialog.getByRole('button', { name: '저장', exact: true })).toBeDisabled()
    expect(firstRequests).toHaveLength(1)
    expect(firstRequests[0].url).toContain('/attendances/saved')
    expect(JSON.parse(firstRequests[0].body ?? '')).toEqual({
      version: 1,
      checkedInAt: '2026-10-07T00:02:00.000Z',
      reason: '첫 행 정정',
    })
    await dialog.getByRole('button', { name: '최신 정보 다시 조회', exact: true }).click()
    await expect(dialog).toHaveCount(0)
    await expect(page.getByRole('tab', { name: '출석', exact: true })).toBeFocused()
    await expect(page.getByRole('table', { name: '출석 기록', exact: true })).toContainText('09:04')
    expect(firstRequests).toHaveLength(1)
    const memberOpener = await page
      .getByRole('button', { name: '회원 정보 수정', exact: true })
      .elementHandle()
    if (!memberOpener) throw new Error('회원 정보 수정 버튼을 찾지 못했습니다.')
    await page.getByRole('button', { name: `${last.attendanceDate} 출석 시각 정정` }).click()
    dialog = page.getByRole('dialog', { name: '출석 시각 정정', exact: true })
    await expect(dialog).toContainText(last.attendanceDate)
    await dialog.getByLabel('정정할 한국 시각').fill('09:05:00')
    await dialog.getByLabel('출석 정정 사유').fill('가상 정정')
    await dialog.getByRole('button', { name: '저장', exact: true }).click()
    await correctionStarted
    await expect(dialog.getByRole('button', { name: '취소', exact: true })).toBeDisabled()
    await expect(dialog.getByRole('button', { name: '닫기', exact: true })).toBeDisabled()
    await expect(dialog.getByRole('button', { name: '저장', exact: true })).toBeDisabled()
    await expect(adminSaveRetryDialog(page)).toHaveCount(0)
    await dialog.press('Escape')
    await expect(dialog).toBeVisible()
    const parentTab = page
      .locator('[role="tablist"][aria-label="회원 상세 보기"] [role="tab"]')
      .first()
    const box = await parentTab.boundingBox()
    if (!box) throw new Error('회원 상세 탭 위치를 확인할 수 없습니다.')
    const intercepted = await parentTab.evaluate(
      (tab, point) => {
        const hit = document.elementFromPoint(point.x, point.y)
        return !hit || !tab.contains(hit)
      },
      { x: box.x + box.width / 2, y: box.y + box.height / 2 },
    )
    expect(intercepted).toBe(true)
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
    await expect(dialog).toBeVisible()
    await expect(parentTab).toHaveAttribute('aria-selected', 'false')
    // The native dialog makes the member action inert; simulate only the concurrent
    // member save after opening and operating the correction through its normal role.
    await memberOpener.evaluate((button: HTMLButtonElement) => button.click())
    const editor = page.locator('[role="dialog"]').filter({ hasText: '회원 정보 수정' })
    await editor
      .locator('button')
      .filter({ hasText: /^저장$/ })
      .evaluate((button: HTMLButtonElement) => button.click())
    await memberSaveStarted
    const correctionResponse = page.waitForResponse(
      (response) => response.url().endsWith('/attendances/last') && response.status() === 503,
    )
    releaseCorrection?.()
    await correctionResponse
    const hiddenCorrection = page.locator('dialog[open]').filter({ hasText: '출석 시각 정정' })
    await expect(adminSaveRetryDialog(page)).toBeVisible()
    await expect(hiddenCorrection).toBeVisible()
    await expect(hiddenCorrection.locator('button[aria-label="닫기"]')).toBeDisabled()
    await expect(parentTab).toHaveAttribute('aria-selected', 'false')
    const previousReads = reads
    refreshed = true
    releaseMemberSave?.()
    await expect.poll(() => reads).toBeGreaterThan(previousReads)
    await expect(adminSaveRetryDialog(page)).toBeVisible()
    await expect(dialog.getByRole('button', { name: '닫기' })).toBeDisabled()
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
    await expect(dialog).toBeVisible()
    await expect(dialog.getByLabel('출석 정정 사유')).toHaveValue('가상 정정')
    await expect(dialog.getByLabel('출석 정정 사유')).toBeDisabled()
    // Synthetic tab events exercise the mounted owner while the real dialog is inert.
    await page
      .locator('[role="tablist"][aria-label="회원 상세 보기"] [role="tab"]')
      .last()
      .evaluate((button: HTMLButtonElement) => button.click())
    const changesTab = page
      .locator('[role="tablist"][aria-label="출석 이력 종류"] [role="tab"]')
      .last()
    await changesTab.evaluate((button: HTMLButtonElement) => button.click())
    await parentTab.evaluate((button: HTMLButtonElement) => button.click())
    await page
      .locator('[role="tablist"][aria-label="회원 상세 보기"] [role="tab"]')
      .last()
      .evaluate((button: HTMLButtonElement) => button.click())
    await expect(changesTab).toHaveAttribute('aria-selected', 'true')
    await adminSaveRetryDialog(page)
      .getByRole('button', { name: '같은 요청 다시 보내기', exact: true })
      .click()
    await expect(dialog.getByRole('status')).toContainText('현재 이용 가능 승인이 아닙니다')
    expect(requests).toHaveLength(2)
    expect(requests[1]).toEqual(requests[0])
    expect(requests[0].key).toBeTruthy()
    expect(JSON.parse(requests[0].body ?? '')).toEqual({
      version: 3,
      checkedInAt: '2026-10-05T00:05:00.000Z',
      reason: '가상 정정',
    })
    await dialog.getByRole('button', { name: '닫기' }).last().click()
    await expect(page.getByRole('tab', { name: '출석', exact: true })).toBeFocused()
  } finally {
    releaseCorrection?.()
    releaseMemberSave?.()
  }
})

test('회원 GET 403 뒤 늦은 출석·감사 응답과 열린 정정 초안을 배제한다', async ({ page }) => {
  await memberDetail(page)
  await page.addInitScript(() => {
    const reads: { path: string; status: number; aborted: boolean; body: unknown }[] = []
    Object.defineProperty(window, '__attendanceReads', { value: reads })
    const originalFetch = window.fetch.bind(window)
    window.fetch = async (input, init) => {
      if (typeof input !== 'string' || (init?.method ?? 'GET').toUpperCase() !== 'GET')
        return originalFetch(input, init)
      const path = new URL(input, window.location.origin).pathname
      if (
        path !== '/api/admin/dojos/rouge-suwon/members/member/attendances' &&
        path !== '/api/admin/dojos/rouge-suwon/members/member/attendances/changes'
      )
        return originalFetch(input, init)
      const signal = init?.signal
      const response = await originalFetch(input, { ...init, signal: undefined })
      const readJson = response.json.bind(response)
      response.json = async () => {
        const body: unknown = await readJson()
        reads.push({ path, status: response.status, aborted: signal?.aborted ?? false, body })
        return body
      }
      return response
    }
  })
  const lateEntry = { ...storedEntry, reason: '늦은 출석 원문' }
  const lateAudit = {
    id: 'late-audit',
    attendanceId: storedEntry.id,
    operation: 'attendance.created',
    beforeJson: null,
    afterJson: JSON.stringify({ id: storedEntry.id, checkedInAt: storedEntry.checkedInAt }),
    reason: '늦은 감사 원문',
    recordedById: null,
    recordedBy: '가상 처리자',
    recordedAt: storedEntry.checkedInAt,
  }
  let denied = false
  let refreshStarted = false
  let writes = 0
  let releaseSave: (() => void) | undefined
  let markSave: (() => void) | undefined
  let releaseDenial: (() => void) | undefined
  let releaseReads: (() => void) | undefined
  let markAttendance: (() => void) | undefined
  let markAudit: (() => void) | undefined
  let finishAttendance: (() => void) | undefined
  let finishAudit: (() => void) | undefined
  let failAttendance: ((error: unknown) => void) | undefined
  let failAudit: ((error: unknown) => void) | undefined
  const saveStarted = new Promise<void>((resolve) => {
    markSave = resolve
  })
  const saveWaiting = new Promise<void>((resolve) => {
    releaseSave = resolve
  })
  const denialWaiting = new Promise<void>((resolve) => {
    releaseDenial = resolve
  })
  const readsWaiting = new Promise<void>((resolve) => {
    releaseReads = resolve
  })
  const attendanceStarted = new Promise<void>((resolve) => {
    markAttendance = resolve
  })
  const auditStarted = new Promise<void>((resolve) => {
    markAudit = resolve
  })
  const attendanceFinished = new Promise<void>((resolve, reject) => {
    finishAttendance = resolve
    failAttendance = reject
  })
  const auditFinished = new Promise<void>((resolve, reject) => {
    finishAudit = resolve
    failAudit = reject
  })
  await page.route('**/api/admin/me', (route) =>
    route.fulfill({
      json: {
        admin: {
          id: 'synthetic-admin',
          name: '가상 관리자',
          email: 'attendance@example.test',
          role: 'branch_admin',
          version: 1,
        },
        dojos: denied ? [] : [{ id: 'rouge-suwon', slug: 'suwon', name: '수원점' }],
        csrfToken: 'synthetic-csrf',
        expiresAt: '2026-10-08T00:00:00.000Z',
      },
    }),
  )
  await page.route('**/api/admin/dojos/rouge-suwon/members/member', async (route) => {
    if (route.request().method() !== 'GET') {
      markSave?.()
      await saveWaiting
      refreshStarted = true
      return route.fulfill({
        json: { branchId: profile.branchId, targetId: profile.id, version: 2 },
      })
    }
    if (refreshStarted) {
      await denialWaiting
      return route.fulfill({ status: 403, json: { code: 'FORBIDDEN' } })
    }
    return route.fulfill({
      json: { branchId: profile.branchId, member: profile, today: date, environment: 'test' },
    })
  })
  await page.route('**/members/member/attendances/saved', (route) => {
    writes += 1
    return route.fulfill({ status: 503 })
  })
  await page.route('**/members/member/attendances', async (route) => {
    const isRefresh = refreshStarted
    if (isRefresh) {
      markAttendance?.()
      await readsWaiting
    }
    try {
      await route.fulfill({
        json: {
          branchId: profile.branchId,
          memberId: profile.id,
          date: null,
          today: date,
          entries: [isRefresh ? lateEntry : storedEntry],
        },
      })
      if (isRefresh) finishAttendance?.()
    } catch (error) {
      if (isRefresh) failAttendance?.(error)
      throw error
    }
  })
  await page.route('**/members/member/attendances/changes', async (route) => {
    if (!refreshStarted)
      return route.fulfill({
        json: { branchId: profile.branchId, memberId: profile.id, entries: [] },
      })
    markAudit?.()
    await readsWaiting
    try {
      await route.fulfill({
        json: { branchId: profile.branchId, memberId: profile.id, entries: [lateAudit] },
      })
      finishAudit?.()
    } catch (error) {
      failAudit?.(error)
      throw error
    }
  })
  try {
    await page.goto('/admin/suwon/members/member')
    await page.getByRole('tab', { name: '출석', exact: true }).click()
    const opener = page.getByRole('button', { name: `${date} 출석 시각 정정` })
    await expect(opener).toBeVisible()
    const memberOpener = await page
      .getByRole('button', { name: '회원 정보 수정', exact: true })
      .elementHandle()
    if (!memberOpener) throw new Error('회원 정보 수정 버튼을 찾지 못했습니다.')
    await opener.click()
    const dialog = page.getByRole('dialog', { name: '출석 시각 정정', exact: true })
    await dialog.getByLabel('출석 정정 사유').fill('폐기할 출석 초안')
    await expect(dialog.getByLabel('출석 정정 사유')).toHaveValue('폐기할 출석 초안')
    // Only the concurrent member save is synthetic while the native dialog is modal.
    await memberOpener.evaluate((button: HTMLButtonElement) => button.click())
    const editor = page.locator('[role="dialog"]').filter({ hasText: '회원 정보 수정' })
    await editor
      .locator('button')
      .filter({ hasText: /^저장$/ })
      .evaluate((button: HTMLButtonElement) => button.click())
    await saveStarted
    const hiddenCorrection = page.locator('dialog[open]').filter({ hasText: '출석 시각 정정' })
    await expect(hiddenCorrection).toBeVisible()
    releaseSave?.()
    await Promise.all([attendanceStarted, auditStarted])
    denied = true
    const deniedResponse = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === '/api/admin/dojos/rouge-suwon/members/member' &&
        response.request().method() === 'GET' &&
        response.status() === 403,
    )
    releaseDenial?.()
    await deniedResponse
    await expect(dialog).toHaveCount(0)
    await expect(hiddenCorrection).toHaveCount(0)
    releaseReads?.()
    await Promise.all([attendanceFinished, auditFinished])
    await expect
      .poll(() => page.evaluate(() => Reflect.get(window, '__attendanceReads')))
      .toEqual(
        expect.arrayContaining([
          {
            path: '/api/admin/dojos/rouge-suwon/members/member/attendances',
            status: 200,
            aborted: true,
            body: {
              branchId: profile.branchId,
              memberId: profile.id,
              date: null,
              today: date,
              entries: [lateEntry],
            },
          },
          {
            path: '/api/admin/dojos/rouge-suwon/members/member/attendances/changes',
            status: 200,
            aborted: true,
            body: { branchId: profile.branchId, memberId: profile.id, entries: [lateAudit] },
          },
        ]),
      )
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    )
    await expect(page.getByText(profile.name, { exact: true })).toHaveCount(0)
    await expect(page.getByText('폐기할 출석 초안')).toHaveCount(0)
    await expect(page.getByText('늦은 출석 원문')).toHaveCount(0)
    await expect(page.getByText('늦은 감사 원문')).toHaveCount(0)
    await expect(page.getByText(storedEntry.reason, { exact: true })).toHaveCount(0)
    expect(writes).toBe(0)
  } finally {
    releaseSave?.()
    releaseDenial?.()
    releaseReads?.()
  }
})

for (const scope of ['member', 'branch', 'session'] as const) {
  test(`${scope} 전환은 이전 미확정 정정과 대상을 폐기한다`, async ({ page }) => {
    await memberDetail(page)
    let nextSession = false
    let oldWrites = 0
    let newWrites = 0
    const nextEntry: AttendanceEntry = {
      ...storedEntry,
      id: 'new-attendance',
      attendanceDate: '2026-10-06',
      checkedInAt: '2026-10-06T00:00:00.000Z',
      version: 4,
    }
    await page.route('**/api/admin/me', (route) =>
      route.fulfill({
        json: {
          admin: {
            id: nextSession ? 'another-admin' : 'synthetic-admin',
            name: '가상 관리자',
            email: 'attendance@example.test',
            role: 'branch_admin',
            version: nextSession ? 2 : 1,
          },
          dojos: [
            { id: 'rouge-suwon', slug: 'suwon', name: '수원점' },
            { id: 'rouge-gwangju', slug: 'gwangju', name: '광주점' },
          ],
          csrfToken: 'synthetic-csrf',
          expiresAt: '2026-10-08T00:00:00.000Z',
        },
      }),
    )
    await page.route('**/api/admin/dojos/*/members/*', (route) => {
      const parts = new URL(route.request().url()).pathname.split('/')
      const branchId = parts[4]
      const memberId = parts[6]
      const changed = branchId !== profile.branchId || memberId !== profile.id || nextSession
      return route.fulfill({
        json: {
          branchId,
          member: {
            ...profile,
            branchId,
            id: memberId,
            name: changed ? '새 범위 회원' : profile.name,
          },
          today: date,
          environment: 'test',
        },
      })
    })
    await page.route('**/members/*/history', (route) => {
      const parts = new URL(route.request().url()).pathname.split('/')
      return route.fulfill({
        json: {
          branchId: parts[4],
          memberId: parts[6],
          periods: [],
          purchases: [],
          payments: [],
          refunds: [],
          pauses: [],
          changes: [],
        },
      })
    })
    await page.route('**/members/*/changes', (route) => {
      const parts = new URL(route.request().url()).pathname.split('/')
      return route.fulfill({ json: { branchId: parts[4], memberId: parts[6], entries: [] } })
    })
    await page.route('**/members/*/attendances/changes', (route) => {
      const parts = new URL(route.request().url()).pathname.split('/')
      return route.fulfill({ json: { branchId: parts[4], memberId: parts[6], entries: [] } })
    })
    await page.route('**/members/*/attendances', (route) => {
      const parts = new URL(route.request().url()).pathname.split('/')
      const changed = parts[4] !== profile.branchId || parts[6] !== profile.id || nextSession
      const entry = changed
        ? { ...nextEntry, memberId: parts[6], name: '새 범위 회원' }
        : storedEntry
      return route.fulfill({
        json: { branchId: parts[4], memberId: parts[6], date: null, today: date, entries: [entry] },
      })
    })
    await page.route('**/attendances/saved', (route) => {
      oldWrites += 1
      return route.fulfill({ status: 503, json: { code: 'DATABASE_UNAVAILABLE' } })
    })
    await page.route('**/attendances/new-attendance', (route) => {
      newWrites += 1
      const branchId = new URL(route.request().url()).pathname.split('/')[4]
      return route.fulfill({
        json: {
          branchId,
          attendanceId: nextEntry.id,
          attendanceDate: nextEntry.attendanceDate,
          checkedInAt: nextEntry.checkedInAt,
          version: 5,
          outcome: 'corrected',
          replayed: false,
        },
      })
    })
    await page.goto('/admin/suwon/members/member')
    await page.getByRole('tab', { name: '출석', exact: true }).click()
    const oldOpener = page.getByRole('button', { name: `${date} 출석 시각 정정` })
    await oldOpener.click()
    const dialog = page.getByRole('dialog', { name: '출석 시각 정정', exact: true })
    await dialog.getByLabel('출석 정정 사유').fill('이전 범위 초안')
    await dialog.getByRole('button', { name: '저장', exact: true }).click()
    await expect(adminSaveRetryDialog(page)).toBeVisible()
    await oldOpener.evaluate((button) => {
      document.documentElement.dataset.oldFocusCount = '0'
      button.addEventListener('focus', () => {
        document.documentElement.dataset.oldFocusCount = String(
          Number(document.documentElement.dataset.oldFocusCount) + 1,
        )
      })
    })
    if (scope === 'session') {
      nextSession = true
      // 열린 dialog를 우회한 POP도 새 보호 이동의 계정 변경을 확인한다.
      await page.evaluate(() => {
        history.pushState({}, '', '/admin/suwon/members/member?scope=next')
        window.dispatchEvent(new PopStateEvent('popstate'))
      })
      await expect(page).toHaveURL(/\/login$/)
      await expect(dialog).toHaveCount(0)
      await expect(page.getByText('이전 범위 초안')).toHaveCount(0)
      expect(oldWrites).toBe(1)
      expect(newWrites).toBe(0)
      return
    }
    const destination =
      scope === 'branch' ? '/admin/gwangju/members/member' : '/admin/suwon/members/other'
    // Native dialog blocks the UI; a synthetic history event exercises the router scope change.
    await page.evaluate((url) => {
      history.pushState({}, '', url)
      window.dispatchEvent(new PopStateEvent('popstate'))
    }, destination)
    await expect(dialog).toHaveCount(0)
    await expect(page.getByRole('heading', { name: '새 범위 회원', exact: true })).toBeVisible()
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    )
    await expect(page.locator('html')).toHaveAttribute('data-old-focus-count', '0')
    await expect(page.getByText('이전 범위 초안')).toHaveCount(0)
    await page.getByRole('tab', { name: '출석', exact: true }).click()
    await page.getByRole('button', { name: `${nextEntry.attendanceDate} 출석 시각 정정` }).click()
    const nextDialog = page.getByRole('dialog', { name: '출석 시각 정정', exact: true })
    await expect(nextDialog.getByLabel('출석 정정 사유')).toHaveValue('')
    await nextDialog.getByLabel('출석 정정 사유').fill('새 범위 정정')
    await nextDialog.getByRole('button', { name: '저장', exact: true }).click()
    await expect(nextDialog.getByRole('status')).toContainText('출석 시각을 정정했습니다')
    expect(oldWrites).toBe(1)
    expect(newWrites).toBe(1)
  })
}

for (const device of ['desktop', 'mobile'] as const) {
  const title =
    device === 'desktop'
      ? '지점 전환 중 빠른 출석 메뉴 입력은 새 지점을 유지한다'
      : '모바일 지점 전환 중 빠른 출석 메뉴 입력은 새 지점을 유지한다'
  test(title, async ({ page }, testInfo) => {
    if (device === 'mobile') await page.setViewportSize({ width: 390, height: 844 })
    await session(page, [suwon, gwangju])
    await page.addInitScript(() => {
      const clicks: { href: string; url: string }[] = []
      Object.defineProperty(window, '__branchClicks', { value: clicks })
      document.addEventListener(
        'click',
        (event) => {
          if (!(event.target instanceof Element)) return
          const link = event.target.closest('a')
          if (link?.textContent?.includes('출석 기록'))
            clicks.push({ href: link.getAttribute('href') ?? '', url: location.pathname })
        },
        true,
      )
    })
    const suwonGate = requestGate()
    const dashboardGate = requestGate()
    const requestIds = new Map<Request, number>()
    const events: { kind: string; id: number; path: string; result?: string | number }[] = []
    const fixtureErrors: { request: Request; message: string }[] = []
    const snapshots: { phase: string; href: string | null; url: string }[] = []
    const relevantPath = (request: Request) => {
      const path = new URL(request.url()).pathname
      if (request.method() !== 'GET') return false
      return path.startsWith('/api/admin/dojos/')
    }
    page.on('request', (request) => {
      if (!relevantPath(request)) return
      const id = requestIds.size + 1
      requestIds.set(request, id)
      events.push({ kind: 'request', id, path: new URL(request.url()).pathname })
    })
    page.on('response', (response) => {
      const request = response.request()
      const id = requestIds.get(request)
      if (!id) return
      events.push({
        kind: 'response',
        id,
        path: new URL(request.url()).pathname,
        result: response.status(),
      })
    })
    page.on('requestfailed', (request) => {
      const id = requestIds.get(request)
      if (!id) return
      events.push({
        kind: 'failed',
        id,
        path: new URL(request.url()).pathname,
        result: request.failure()?.errorText ?? '',
      })
    })
    let suwonCount = 0
    await page.route('**/api/admin/dojos/rouge-suwon/attendances/members?*', async (route) => {
      suwonCount += 1
      const first = suwonCount === 1
      if (first) {
        await suwonGate.hold()
      }
      try {
        await route.fulfill({
          json: attendanceMembers(new URL(route.request().url()), date, [storedEntry]),
        })
      } catch (error) {
        fixtureErrors.push({ request: route.request(), message: String(error) })
      } finally {
        if (first) suwonGate.finish()
      }
    })
    await page.route('**/api/admin/dojos/rouge-gwangju/dashboard', async (route) => {
      await dashboardGate.hold()
      try {
        await route.fulfill({ json: gwangjuDashboard })
      } catch (error) {
        fixtureErrors.push({ request: route.request(), message: String(error) })
      } finally {
        dashboardGate.finish()
      }
    })
    try {
      await page.goto('/admin/suwon/attendance')
      await suwonGate.started
      if (device === 'mobile') await page.getByRole('button', { name: '관리자 메뉴 열기' }).click()
      const menu = page.getByRole('link', { name: '출석 기록', exact: true })
      await expect(menu).toHaveAttribute('href', '/admin/suwon/attendance')
      expect(suwonCount).toBe(1)
      const firstSuwonId = events.find(
        (event) =>
          event.kind === 'request' &&
          event.path === '/api/admin/dojos/rouge-suwon/attendances/members',
      )?.id
      expect(firstSuwonId).toBeDefined()
      await page.getByLabel('관리 지점').selectOption('gwangju')
      await dashboardGate.started
      snapshots.push({
        phase: 'before-click',
        href: await menu.getAttribute('href'),
        url: page.url(),
      })
      await menu.click()
      snapshots.push({
        phase: 'after-click',
        ...(await page.evaluate(() => ({
          href:
            Array.from(document.querySelectorAll('nav a'))
              .find((link) => link.textContent?.includes('출석 기록'))
              ?.getAttribute('href') ?? null,
          url: location.href,
        }))),
      })
      dashboardGate.release()
      await expect
        .poll(() => page.evaluate(() => Reflect.get(window, '__branchClicks')))
        .toHaveLength(1)
      const clicks: unknown = await page.evaluate(() => Reflect.get(window, '__branchClicks'))
      expect(clicks).toEqual([expect.objectContaining({ href: '/admin/gwangju/attendance' })])
      await expect(page).toHaveURL(/\/admin\/gwangju\/attendance$/)
      await expect
        .poll(() =>
          events
            .filter(
              (event) =>
                event.path === '/api/admin/dojos/rouge-gwangju/attendances/members' &&
                event.kind === 'response',
            )
            .map((event) => event.result),
        )
        .toEqual([200])
      await expect(page.getByText('검색 결과가 없습니다.', { exact: true })).toBeVisible()
      if (device === 'mobile')
        await expect(page.locator('dialog[aria-label="관리자 메뉴"]')).not.toBeVisible()
      await expect
        .poll(() =>
          events
            .filter(
              (event) =>
                event.path === '/api/admin/dojos/rouge-suwon/attendances/members' &&
                event.kind === 'failed',
            )
            .map((event) => event.result),
        )
        .toEqual(['net::ERR_ABORTED'])
      expect(suwonCount).toBe(1)
      suwonGate.release()
      await suwonGate.settle()
      await dashboardGate.settle()
      for (const { request, message } of fixtureErrors)
        expect(request.failure()?.errorText, message).toBe('net::ERR_ABORTED')
      await expect(page.getByText(storedEntry.name, { exact: true })).toHaveCount(0)
      expect(
        events.filter(
          (event) =>
            event.kind === 'request' &&
            event.path.startsWith('/api/admin/dojos/rouge-suwon/') &&
            event.id !== firstSuwonId,
        ),
      ).toEqual([])
      expect(
        events.filter(
          (event) =>
            event.kind === 'request' &&
            !event.path.startsWith('/api/admin/dojos/rouge-suwon/') &&
            !event.path.startsWith('/api/admin/dojos/rouge-gwangju/'),
        ),
      ).toEqual([])
      expect(
        events
          .filter((event) => event.kind === 'failed')
          .every(
            (event) =>
              event.result === 'net::ERR_ABORTED' &&
              (event.id === firstSuwonId ||
                event.path === '/api/admin/dojos/rouge-gwangju/dashboard'),
          ),
      ).toBe(true)
    } finally {
      suwonGate.release()
      dashboardGate.release()
      await suwonGate.settle()
      await dashboardGate.settle()
      const clicks: unknown = await page
        .evaluate(() => Reflect.get(window, '__branchClicks'))
        .catch(() => undefined)
      await testInfo.attach('branch-input.json', {
        body: JSON.stringify(
          {
            clicks,
            snapshots,
            events,
            fixtureErrors: fixtureErrors.map(({ request, message }) => ({
              id: requestIds.get(request),
              failure: request.failure()?.errorText,
              message,
            })),
          },
          null,
          2,
        ),
        contentType: 'application/json',
      })
    }
  })
}

for (const width of [320, 390, 760, 820, 1041, 1280, 1440, 1461, 1920]) {
  test(`#247 및 #255 ${width}px 출석 필터와 정렬의 배치 및 키보드 순서`, async ({ page }) => {
    await page.setViewportSize({ width, height: 940 })
    await session(page)
    await page.route('**/api/admin/dojos/rouge-suwon/products', (route) =>
      route.fulfill({
        json: {
          branchId: suwon.id,
          products: [
            {
              id: 'synthetic-attendance-sort-product',
              branchId: suwon.id,
              name: '가상 출석 상품',
              type: 'months',
              durationMonths: 1,
              weeklyAttendanceDays: 7,
              isActive: true,
              version: 1,
              salesTerms: '',
            },
          ],
        } satisfies { branchId: string; products: ManagedProduct[] },
      }),
    )
    await page.goto('/admin/suwon/attendance')
    const panel = page.getByRole('region', { name: '기간별 출석 기록', exact: true })
    const sort = panel.getByRole('combobox', { name: '정렬', exact: true })
    const product = panel.getByRole('button', { name: /회원권 상품, 전체/ })
    const expired = panel.getByRole('checkbox', { name: '만료 회원 포함' })
    const filterControls = [
      panel.getByRole('combobox', { name: '조회 기간', exact: true }),
      panel.getByLabel('시작일', { exact: true }),
      panel.getByLabel('종료일', { exact: true }),
      panel.getByRole('searchbox', { name: '이름', exact: true }),
      product,
      expired,
      sort,
    ]
    await expect(sort).toBeEnabled()
    await expect(sort).toHaveAccessibleDescription('최근 변경순에는 회원권 변경도 포함됩니다.')
    await filterControls[0].focus()
    for (const [index, control] of filterControls.entries()) {
      if (index === 0) continue
      const previous = filterControls[index - 1]
      await page.keyboard.press('Tab')
      // Chromium은 기본 날짜 입력 내부의 날짜 조각도 Tab으로 이동한다.
      if (index === 2 || index === 3) {
        for (let segment = 0; segment < 4; segment += 1) {
          if (!(await previous.evaluate((field) => field === document.activeElement))) break
          await page.keyboard.press('Tab')
        }
      }
      await expect(control).toBeFocused()
    }
    const bounds = await Promise.all(
      filterControls.map((control, index) =>
        (index === 5 ? control.locator('..') : control).boundingBox(),
      ),
    )
    const form = await panel.locator('.attendance-range-filter').boundingBox()
    if (!form || bounds.some((bound) => !bound)) throw new Error('필터 배치를 측정할 수 없습니다.')
    for (const bound of bounds) {
      if (!bound) throw new Error('필터를 찾을 수 없습니다.')
      expect(bound.height).toBeGreaterThanOrEqual(44)
      expect(bound.x).toBeGreaterThanOrEqual(form.x)
      expect(bound.x + bound.width).toBeLessThanOrEqual(form.x + form.width + 1)
    }
    const top = bounds[0]?.y ?? 0
    expect(bounds[6]?.width).toBeGreaterThanOrEqual(205)
    const sortBounds = bounds.at(-1)
    if (!sortBounds) throw new Error('정렬 배치를 측정할 수 없습니다.')
    if (width === 1920) {
      for (const bound of bounds) expect(bound?.y).toBeCloseTo(top)
      expect(bounds[0]?.x).toBeGreaterThan(form.x + 40)
      expect(sortBounds.x + sortBounds.width).toBeCloseTo(form.x + form.width, 0)
    }
    if (width <= 760) {
      const help = await panel.locator('.member-sort-help').boundingBox()
      const selection = bounds[6]
      if (!help || !selection) throw new Error('정렬 안내의 배치를 측정할 수 없습니다.')
      expect(sortBounds.x).toBeCloseTo(form.x, 0)
      expect(sortBounds.width).toBeCloseTo(form.width, 0)
      expect(help.y).toBeGreaterThan(selection.y + selection.height)
    }
    if (width <= 1440) expect(sortBounds.y).toBeGreaterThan(top)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width,
    )
    await expect(panel.getByRole('heading', { name: '회원별 출석 목록' })).toBeVisible()
    await expect(panel.locator('.attendance-calendar-heading').getByRole('combobox')).toHaveCount(0)
    await product.click()
    await expect(panel.getByRole('option', { name: '가상 출석 상품' })).toBeVisible()
    const search = panel.getByRole('searchbox', { name: '상품명 검색' })
    await expect(search).toBeFocused()
    await search.press('Escape')
    await expect(product).toBeFocused()
  })
}

test('출석 정렬은 조회 기간 마지막 출석을 쓰고 선택 상세와 받은 목록을 유지한다', async ({
  page,
}) => {
  await session(page)
  const earlierName = '가상 이른 출석 ' + '가나다라마바사아자차카타파하'.repeat(5)
  let listRequests = 0
  await page.route('**/api/admin/dojos/rouge-suwon/attendances/members?*', (route) => {
    listRequests += 1
    return route.fulfill({
      json: {
        ...attendanceMembers(new URL(route.request().url())),
        members: [
          {
            memberId: 'earlier',
            name: earlierName,
            phoneLast4: '1111',
            count: 2,
            expired: false,
            lastAttendanceDate: '2026-10-06',
            registeredDate: '2026-01-01',
            updatedAt: '2026-10-06T00:00:00.000Z',
          },
          {
            memberId: 'later',
            name: '가상 늦은 출석',
            phoneLast4: '2222',
            count: 1,
            expired: false,
            lastAttendanceDate: date,
            registeredDate: '2025-12-31',
            updatedAt: '2026-10-07T00:00:00.000Z',
          },
          ...Array.from({ length: 24 }, (_, index) => ({
            memberId: `example-empty-attendance-${index}`,
            name: `가상 조회 회원 ${String(index + 1).padStart(2, '0')}`,
            phoneLast4: '3333',
            count: 1,
            expired: false,
            lastAttendanceDate: '2026-10-01',
            registeredDate: '2025-01-01',
            updatedAt: '2026-10-05T00:00:00.000Z',
          })),
        ],
      } satisfies AttendanceMembersResult,
    })
  })
  await page.route('**/members/earlier/attendances/range?*', (route) => {
    const range = attendanceRange(new URL(route.request().url()))
    const entries = ['2026-10-05', '2026-10-06'].map<AttendanceEntry>((attendanceDate) => ({
      id: `earlier-${attendanceDate}`,
      memberId: 'earlier',
      name: earlierName,
      attendanceDate,
      checkedInAt: `${attendanceDate}T00:00:00.000Z`,
      version: 1,
      source: 'kiosk',
      reason: '',
    }))
    return route.fulfill({
      json: { ...range, memberId: 'earlier', entries } satisfies AttendanceMemberRange,
    })
  })
  await page.goto('/admin/suwon/attendance?period=1m')
  const choices = page.getByRole('button', { name: /출석 기록 보기$/ })
  await expect(choices.first()).toHaveAccessibleName(`${earlierName} 출석 기록 보기`)
  const selected = page.getByRole('button', { name: `${earlierName} 출석 기록 보기` })
  await selected.click()
  await expect(selected).toHaveAttribute('aria-pressed', 'true')
  await expect(selected).toBeFocused()
  const detail = page.getByRole('region', { name: '선택 회원 출석 기록', exact: true })
  await expect(detail.getByRole('link', { name: earlierName })).toBeVisible()
  await expect(detail).toContainText('기간 전체 총 2회')
  await expect(detail.getByRole('columnheader')).toHaveCount(7)
  const beforeSort = listRequests
  const nameFilter = page.getByRole('searchbox', { name: '이름', exact: true })
  await nameFilter.fill('   ')
  const memberList = page.locator('.attendance-calendar-members')
  await memberList.evaluate((list) => {
    list.scrollTop = 160
  })
  await expect.poll(() => memberList.evaluate((list) => list.scrollTop)).toBe(160)
  const sort = page.getByRole('combobox', { name: '정렬', exact: true })
  await sort.focus()
  for (const [value, name, count] of [
    ['registered', earlierName, '2회'],
    ['updated', '가상 늦은 출석', '1회'],
    ['recent', '가상 늦은 출석', '1회'],
  ]) {
    await sort.selectOption(value)
    await expect(choices.first()).toHaveAccessibleName(`${name} 출석 기록 보기`)
    await expect(choices.first()).toHaveAccessibleDescription(count)
    await expect(choices.first()).not.toContainText(/등록일|변경 시각|최근 출석/)
    await expect(selected).toHaveAttribute('aria-pressed', 'true')
    await expect(sort).toBeFocused()
    await expect(detail.getByRole('link', { name: earlierName })).toBeVisible()
    await expect(nameFilter).toHaveValue('   ')
  }
  const longLabel = selected.locator('.truncated-text').first()
  await expect(longLabel).toHaveCSS('text-overflow', 'ellipsis')
  expect(await longLabel.evaluate((name) => name.scrollWidth > name.clientWidth)).toBe(true)
  await expect(selected).toHaveAccessibleDescription('2회')
  await expect(page).toHaveURL(/sort=recent/)
  await expect.poll(() => memberList.evaluate((list) => list.scrollTop)).toBe(160)
  await expect(detail.getByRole('columnheader')).toHaveCount(7)
  await expect(detail).toContainText('기간 전체 총 2회')
  await page.goBack()
  await expect(sort).toHaveValue('updated')
  await expect.poll(() => memberList.evaluate((list) => list.scrollTop)).toBe(160)
  await expect(selected).toHaveAttribute('aria-pressed', 'true')
  await expect(nameFilter).toHaveValue('   ')
  await expect(detail).toContainText('기간 전체 총 2회')
  expect(listRequests).toBe(beforeSort)
})
