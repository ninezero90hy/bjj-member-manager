import type { ManagedMember } from '../../src/domain/memberManagement.ts'
import type { AttendanceEntry } from '../../src/domain/adminAttendance.ts'
import type { AdminSession } from '../../src/domain/admin.ts'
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
test('날짜별 조회는 한국 시각·저장 회원을 표시하고 날짜 변경은 첫 페이지부터 조회한다', async ({
  page,
}) => {
  await session(page)
  const queries: string[] = []
  await page.route('**/api/admin/dojos/rouge-suwon/attendances?*', (route) => {
    const url = new URL(route.request().url()),
      requested = url.searchParams.get('date')
    queries.push(url.search)
    return route.fulfill({
      json: {
        branchId: 'rouge-suwon',
        memberId: null,
        date: requested,
        today: date,
        entries:
          requested === date
            ? [
                {
                  id: 'saved',
                  memberId: 'member',
                  name: '가상 출석 회원',
                  attendanceDate: date,
                  checkedInAt: '2026-10-07T00:00:00.000Z',
                  version: 1,
                  source: 'kiosk',
                  reason: '',
                },
              ]
            : [],
        pagination: { page: Number(url.searchParams.get('page')), pageSize: 20, hasMore: true },
      },
    })
  })
  await page.goto('/admin/suwon/attendance')
  await expect(page.getByText('가상 출석 회원')).toBeVisible()
  await expect(page.getByText('09:00:00', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: '다음 출석 페이지' }).click()
  await expect.poll(() => queries.at(-1)).toContain('page=2')
  await page.getByLabel('출석 조회 날짜').fill('2026-10-08')
  await expect(page.getByText('저장된 출석이 없습니다', { exact: true })).toBeVisible()
  expect(queries.at(-1)).toContain('page=1')
})
test('출석 조회 실패는 빈 출석으로 표시하지 않고 다시 조회한다', async ({ page }) => {
  await session(page)
  await page.route('**/api/admin/dojos/rouge-suwon/attendances?*', (route) =>
    route.fulfill({ status: 503, json: { code: 'DATABASE_UNAVAILABLE' } }),
  )
  await page.goto('/admin/suwon/attendance')
  await expect(page.getByRole('alert')).toContainText('출석 기록을 불러오지 못했습니다')
  await expect(page.getByText('저장된 출석이 없습니다', { exact: true })).toHaveCount(0)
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
  await page.route('**/members/member/history?*', (route) =>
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
        pagination: { page: 1, pageSize: 20, hasMore: false },
      },
    }),
  )
  await page.route('**/members/member/changes?*', (route) =>
    route.fulfill({
      json: {
        branchId: 'rouge-suwon',
        memberId: 'member',
        entries: [],
        pagination: { page: 1, pageSize: 20, hasMore: false },
      },
    }),
  )
  await page.route('**/members/member/attendances/changes?*', (route) =>
    route.fulfill({
      json: {
        branchId: 'rouge-suwon',
        memberId: 'member',
        entries: [],
        pagination: { page: 1, pageSize: 20, hasMore: false },
      },
    }),
  )
  await page.route('**/members/member/attendances?*', (route) =>
    route.fulfill({
      json: {
        branchId: 'rouge-suwon',
        memberId: 'member',
        date: null,
        today: date,
        entries: [],
        pagination: { page: 1, pageSize: 20, hasMore: false },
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
  await page.route('**/members/member/attendances?*', (route) =>
    route.fulfill({
      json: {
        branchId: 'rouge-suwon',
        memberId: 'member',
        date: null,
        today: date,
        entries: [entry],
        pagination: { page: 1, pageSize: 20, hasMore: false },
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
  await page.route('**/members/member/attendances', (route) =>
    route.fulfill({ status: 409, json: { code: 'MEMBERSHIP_REFUNDED' } }),
  )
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
  await page.route('**/members/member/attendances/changes?*', (route) =>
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
        pagination: { page: 1, pageSize: 20, hasMore: false },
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
          memberId: null,
          date,
          today: date,
          entries: [storedEntry],
          pagination: { page: 1, pageSize: 20, hasMore: false },
        },
      })
      .catch(() => undefined)
    markCompleted?.()
  })
  await page.route('**/api/admin/dojos/rouge-gwangju/attendances?*', (route) =>
    route.fulfill({
      json: {
        branchId: 'rouge-gwangju',
        memberId: null,
        date,
        today: date,
        entries: [],
        pagination: { page: 1, pageSize: 20, hasMore: false },
      },
    }),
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
