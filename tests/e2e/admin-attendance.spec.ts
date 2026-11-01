import type { ManagedMember } from '../../src/domain/memberManagement.ts'
import {
  parseAttendanceRangeSearch,
  resolveAttendanceRange,
  type AttendanceEntry,
  type AttendanceRange,
} from '../../src/domain/adminAttendance.ts'
import type { AdminSession } from '../../src/domain/admin.ts'
import type { AdminDashboard } from '../../src/domain/adminDashboard.ts'
import { test, expect, type Page } from '@playwright/test'
const date = '2026-10-07'
async function session(page: Page) {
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
    dojos: [{ id: 'rouge-suwon', slug: 'suwon', name: '수원점' }],
    csrfToken: 'synthetic-csrf',
    expiresAt: '2026-10-08T00:00:00.000Z',
  }
  await page.route('**/api/admin/me', (route) => route.fulfill({ json: currentSession }))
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

test('기간별 조회는 프리셋과 직접 날짜를 명시 적용하고 25건의 전체 출석을 표시한다', async ({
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
  await page.route('**/api/admin/dojos/rouge-suwon/attendances?*', (route) => {
    const url = new URL(route.request().url())
    queries.push(url.search)
    return route.fulfill({ json: attendanceRange(url, date, entries) })
  })
  await page.goto('/admin/suwon/attendance')
  const panel = page.getByRole('region', { name: '기간별 출석 기록', exact: true })
  const period = panel.getByRole('combobox', { name: '조회 기간', exact: true })
  const start = panel.getByLabel('시작일', { exact: true })
  const end = panel.getByLabel('종료일', { exact: true })
  const apply = panel.getByRole('button', { name: '조회', exact: true })
  await expect(panel.locator('tbody tr')).toHaveCount(25)
  await expect(panel.getByRole('link', { name: '가상 출석 회원 24', exact: true })).toBeVisible()
  await expect(panel.getByText('09:00:00', { exact: true })).toHaveCount(25)
  await expect(start).toHaveValue(date)
  await expect(end).toHaveValue(date)
  await expect(panel.getByText(/조회 기간: /)).toHaveCount(0)
  await expect(panel.getByText(/총 출석/)).toHaveCount(0)
  await expect(panel.getByRole('navigation')).toHaveCount(0)
  // 개발 StrictMode의 취소된 초기 요청 수와 별개로 모든 초기 조건은 오늘이어야 한다.
  expect(queries.length).toBeGreaterThan(0)
  for (const query of queries) expect(query).toBe('?period=today')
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
    expect(queries).toHaveLength(count)
    // 초안만 바꾸었을 때는 이전 조회의 기간과 결과를 그대로 표시한다.
    await expect(panel.locator('tbody tr')).toHaveCount(25)
    await apply.click()
    await expect.poll(() => queries.at(-1)).toBe(`?period=${preset}`)
    expect(queries).toHaveLength(count + 1)
    await expect(panel).toHaveAttribute('aria-busy', 'false')
    await expect(panel.locator('tbody tr')).toHaveCount(25)
  }
  const count = queries.length
  await start.fill('2026-10-01')
  await end.fill('2026-10-08')
  await expect(period).toHaveValue('custom')
  expect(queries).toHaveLength(count)
  await expect(panel.locator('tbody tr')).toHaveCount(25)
  await apply.click()
  await expect.poll(() => queries.at(-1)).toBe('?startDate=2026-10-01&endDate=2026-10-08')
  expect(queries).toHaveLength(count + 1)
  await expect(panel).toHaveAttribute('aria-busy', 'false')
  await expect(panel.locator('tbody tr')).toHaveCount(25)
  await page.screenshot({
    path: testInfo.outputPath('attendance-range-all-25-desktop.png'),
    fullPage: true,
  })
})

test('직접 범위의 역전·빈 날짜는 요청하지 않고 실패한 재조회에 기존 성공 결과를 남기지 않는다', async ({
  page,
}) => {
  await session(page)
  const queries: string[] = []
  await page.route('**/api/admin/dojos/rouge-suwon/attendances?*', (route) => {
    const url = new URL(route.request().url())
    queries.push(url.search)
    if (url.searchParams.has('startDate'))
      return route.fulfill({ status: 503, json: { code: 'DATABASE_UNAVAILABLE' } })
    return route.fulfill({ json: attendanceRange(url, date, [storedEntry]) })
  })
  await page.goto('/admin/suwon/attendance')
  const panel = page.getByRole('region', { name: '기간별 출석 기록', exact: true })
  const apply = panel.getByRole('button', { name: '조회', exact: true })
  await expect(panel.locator('tbody tr')).toHaveCount(1)
  const initialRequests = queries.length
  expect(initialRequests).toBeGreaterThan(0)
  await panel.getByLabel('시작일', { exact: true }).fill('2026-10-08')
  await apply.click()
  await expect(panel.getByRole('alert')).toContainText('시작일은 종료일보다 늦을 수 없습니다')
  await expect(panel.getByLabel('시작일', { exact: true })).toHaveAttribute('aria-invalid', 'true')
  await expect(panel.getByLabel('시작일', { exact: true })).toHaveCSS(
    'border-top-color',
    await panel.getByRole('alert').evaluate((element) => getComputedStyle(element).color),
  )
  expect(queries).toHaveLength(initialRequests)
  await panel.getByLabel('시작일', { exact: true }).fill('')
  await apply.click()
  await expect(panel.getByRole('alert')).toContainText('시작일과 종료일을 확인')
  expect(queries).toHaveLength(initialRequests)
  await panel.getByLabel('시작일', { exact: true }).fill(date)
  await apply.click()
  await expect(panel.getByRole('alert')).toContainText('출석 기록을 불러오지 못했습니다')
  await expect(panel.locator('tbody tr')).toHaveCount(0)
  await expect(panel.getByText('저장된 출석이 없습니다', { exact: true })).toHaveCount(0)
  await expect(panel.getByText(/조회 기간: /)).toHaveCount(0)
  expect(queries).toHaveLength(initialRequests + 1)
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
  await page.route('**/api/admin/dojos/rouge-suwon/attendances?*', async (route) => {
    const url = new URL(route.request().url())
    queries.push(url.search)
    if (url.searchParams.get('period') === '3m') {
      markStarted?.()
      await delayed
    }
    return route.fulfill({
      json: attendanceRange(url, url.searchParams.get('period') === 'today' ? date : '2026-10-08'),
    })
  })
  await page.goto('/admin/suwon/attendance')
  const panel = page.getByRole('region', { name: '기간별 출석 기록', exact: true })
  const period = panel.getByRole('combobox', { name: '조회 기간', exact: true })
  const start = panel.getByLabel('시작일', { exact: true })
  const end = panel.getByLabel('종료일', { exact: true })
  const apply = panel.getByRole('button', { name: '조회', exact: true })
  await expect(start).toHaveValue(date)
  await period.selectOption('1m')
  await apply.click()
  await expect(start).toHaveValue('2026-09-08')
  await expect(end).toHaveValue('2026-10-08')
  await period.selectOption('3m')
  await apply.click()
  await started
  await expect(panel.getByRole('status')).toContainText('불러오는 중')
  await expect(panel.getByText('저장된 출석이 없습니다', { exact: true })).toHaveCount(0)
  await start.fill('2026-09-01')
  await end.fill('2026-09-30')
  release?.()
  await expect(panel).toHaveAttribute('aria-busy', 'false')
  await expect(
    panel.getByRole('heading', { name: '저장된 출석이 없습니다', exact: true }),
  ).toBeVisible()
  await expect(period).toHaveValue('custom')
  await expect(start).toHaveValue('2026-09-01')
  await expect(end).toHaveValue('2026-09-30')
  expect(queries.at(-1)).toBe('?period=3m')
})
test('초기 출석 조회 실패는 자동 재시도나 빈 출석으로 표시하지 않고 명시 조회로 회복한다', async ({
  page,
}) => {
  await session(page)
  const queries: string[] = []
  let failed = true
  await page.route('**/api/admin/dojos/rouge-suwon/attendances?*', (route) => {
    const url = new URL(route.request().url())
    queries.push(url.search)
    if (failed) return route.fulfill({ status: 503, json: { code: 'DATABASE_UNAVAILABLE' } })
    return route.fulfill({ json: attendanceRange(url, date, [storedEntry]) })
  })
  await page.goto('/admin/suwon/attendance')
  await expect(page.getByRole('alert')).toContainText('출석 기록을 불러오지 못했습니다')
  await expect(page.getByText('저장된 출석이 없습니다', { exact: true })).toHaveCount(0)
  await page.clock.runFor(30_000)
  expect(queries).toEqual(['?period=today'])
  failed = false
  await page.getByRole('button', { name: '조회', exact: true }).click()
  await expect(page.getByRole('cell', { name: storedEntry.name, exact: true })).toBeVisible()
  await expect(page.getByRole('alert')).toHaveCount(0)
  expect(queries).toEqual(['?period=today', '?period=today'])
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
test('수동 출석은 불명확한 저장의 입력·키를 보존하고 과거 확인을 이용 승인과 구분한다', async ({
  page,
}) => {
  await memberDetail(page)
  const requests: { key: string | undefined; body: string | null }[] = []
  await page.route('**/members/member/attendances', (route) => {
    if (route.request().method() === 'GET') return route.fallback()
    expect(route.request().method()).toBe('POST')
    expect(route.request().headers()['x-csrf-token']).toBe('synthetic-csrf')
    requests.push({
      key: route.request().headers()['idempotency-key'],
      body: route.request().postData(),
    })
    if (requests.length === 1)
      return route.fulfill({ status: 503, json: { code: 'DATABASE_UNAVAILABLE' } })
    if (requests.length === 2)
      return route.fulfill({
        status: 403,
        contentType: 'text/html',
        body: 'private platform failure',
      })
    if (requests.length === 3) return route.fulfill({ json: { attendanceId: 'incomplete' } })
    return route.fulfill({
      json: {
        branchId: 'rouge-suwon',
        attendanceId: 'saved',
        attendanceDate: date,
        checkedInAt: storedEntry.checkedInAt,
        version: 1,
        outcome: 'created',
        replayed: true,
      },
    })
  })
  await page.goto('/admin/suwon/members/member')
  await page.getByRole('tab', { name: '출석', exact: true }).click()
  await page.getByRole('button', { name: '관리자 수동 출석', exact: true }).click()
  const form = page.getByRole('region', { name: '관리자 수동 출석', exact: true })
  await expect(form.getByRole('button', { name: '출석 확정 저장' })).toBeDisabled()
  await form.getByLabel('수동 출석 사유').fill('태블릿 대신 기록')
  await form.getByRole('button', { name: '출석 확정 저장' }).click()
  await expect(form.getByRole('alert')).toContainText('확정되지 않았습니다')
  await expect(form.getByLabel('수동 출석 사유')).toBeDisabled()
  for (const attempt of [2, 3, 4]) {
    await form.getByRole('button', { name: '같은 출석 요청 다시 확인' }).click()
    await expect.poll(() => requests.length).toBe(attempt)
    if (attempt < 4) {
      await expect(form.getByRole('alert')).toContainText('확정되지 않았습니다')
      await expect(form.getByLabel('수동 출석 사유')).toBeDisabled()
    }
  }
  await expect(form.getByRole('status')).toContainText('현재 이용 가능 승인이 아닙니다')
  expect(requests).toHaveLength(4)
  for (const request of requests) expect(request).toEqual(requests[0])
})
test('회원 출석 시각 정정은 같은 날짜의 한국 시각·버전·사유를 전송하고 조회를 갱신한다', async ({
  page,
}) => {
  await memberDetail(page)
  let entry = { ...storedEntry }
  await page.route('**/members/member/attendances', (route) =>
    route.fulfill({
      json: {
        branchId: 'rouge-suwon',
        memberId: 'member',
        date: null,
        today: date,
        entries: [entry],
      },
    }),
  )
  await page.route('**/members/member/attendances/saved', (route) => {
    expect(route.request().method()).toBe('PATCH')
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
  await page.getByRole('tab', { name: '출석', exact: true }).click()
  await page.getByRole('button', { name: '출석 시각 정정', exact: true }).click()
  const form = page.getByRole('region', { name: '출석 시각 정정', exact: true })
  await form.getByLabel('정정할 한국 시각').fill('09:05:00')
  await form.getByLabel('출석 정정 사유').fill('시각 오기')
  await form.getByRole('button', { name: '출석 확정 저장' }).click()
  await expect(page.getByRole('cell', { name: '09:05:00', exact: true })).toBeVisible()
})

test('이용 불가 수동 출석은 완료를 표시하지 않으며 이유로 예외 승인하지 않는다', async ({
  page,
}) => {
  await memberDetail(page)
  await page.route('**/members/member/attendances', (route) => {
    if (route.request().method() === 'GET') return route.fallback()
    return route.fulfill({ status: 409, json: { code: 'MEMBERSHIP_REFUNDED' } })
  })
  await page.goto('/admin/suwon/members/member')
  await page.getByRole('tab', { name: '출석', exact: true }).click()
  await page.getByRole('button', { name: '관리자 수동 출석', exact: true }).click()
  const form = page.getByRole('region', { name: '관리자 수동 출석', exact: true })
  await form.getByLabel('수동 출석 사유').fill('사유가 있어도 환불 예외 없음')
  await form.getByRole('button', { name: '출석 확정 저장' }).click()
  await expect(form.getByRole('alert')).toContainText('최신 정보를 다시 불러온 뒤')
  await expect(form.getByText('출석을 저장했습니다.', { exact: true })).toHaveCount(0)
  await expect(form.getByLabel('수동 출석 사유')).toBeEnabled()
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
  const history = page.getByRole('region', { name: '출석 변경 이력', exact: true })
  await history.getByText(/출석 정정 · 가상 처리자/).click()
  await expect(history.getByText('사유: 입력 오류 정정')).toBeVisible()
  // 공통 한국 시각 표시는 오전·오후 대신 초까지 포함한 24시간 표기를 사용한다.
  await expect(history.getByText(/변경 전 시각:/)).toHaveText(
    '변경 전 시각: 2026년 10월 07일 09:00:00',
  )
  await expect(history.getByText(/변경 후 시각:/)).toHaveText(
    '변경 후 시각: 2026년 10월 07일 09:05:00',
  )
  await expect(history.locator('summary')).toHaveText(
    '출석 정정 · 가상 처리자 · 2026년 10월 07일 09:10:00',
  )
})
test('지점 이동 후 늦은 출석 조회 응답은 새 지점의 기록을 덮어쓰지 않는다', async ({ page }) => {
  await session(page)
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
        dojos: [
          { id: 'rouge-suwon', slug: 'suwon', name: '수원점' },
          { id: 'rouge-gwangju', slug: 'gwangju', name: '광주점' },
        ],
        csrfToken: 'synthetic-csrf',
        expiresAt: '2026-10-08T00:00:00.000Z',
      },
    }),
  )
  let release: (() => void) | undefined
  const delayed = new Promise<void>((resolve) => {
    release = resolve
  })
  let markStarted: (() => void) | undefined
  let markCompleted: (() => void) | undefined
  const started = new Promise<void>((resolve) => {
    markStarted = resolve
  })
  const completed = new Promise<void>((resolve) => {
    markCompleted = resolve
  })
  await page.route('**/api/admin/dojos/rouge-suwon/attendances?*', async (route) => {
    markStarted?.()
    await delayed
    await route
      .fulfill({
        json: {
          branchId: 'rouge-suwon',
          startDate: date,
          endDate: date,
          today: date,
          entries: [storedEntry],
        },
      })
      .catch(() => undefined)
    markCompleted?.()
  })
  await page.route('**/api/admin/dojos/rouge-gwangju/attendances?*', (route) =>
    route.fulfill({
      json: {
        branchId: 'rouge-gwangju',
        startDate: date,
        endDate: date,
        today: date,
        entries: [],
      },
    }),
  )
  const nextDashboard: AdminDashboard = {
    branchId: 'rouge-gwangju',
    today: date,
    expiryThrough: '2026-10-14',
    attendanceCount: 0,
    activeCount: 0,
    expiringCount: 0,
    members: [],
  }
  await page.route('**/api/admin/dojos/rouge-gwangju/dashboard', (route) =>
    route.fulfill({ json: nextDashboard }),
  )
  await page.goto('/admin/suwon/attendance')
  await started
  await page.getByLabel('관리 지점').selectOption('gwangju')
  await page.getByRole('link', { name: '출석 기록', exact: true }).click()
  await expect(page.getByText('저장된 출석이 없습니다', { exact: true })).toBeVisible()
  release?.()
  await completed
  await expect(page.getByText(profile.name, { exact: true })).toHaveCount(0)
})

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
