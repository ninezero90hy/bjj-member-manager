import { observeKioskSounds } from './kiosk-sound-fixture.ts'
import { expect, test, type Page } from '@playwright/test'
import type { AdminSession } from '../../src/domain/admin.ts'
import type { Branch } from '../../src/config/branches.ts'
import type { MemberList } from '../../src/domain/memberManagement.ts'
import type { KioskLookup, KioskSelection } from '../../src/domain/kioskLookup.ts'
import type { KioskAttendance } from '../../src/domain/kioskAttendance.ts'

const SUWON: Branch = { id: 'rouge-suwon', slug: 'suwon', name: '수원점' }
const GWANGJU: Branch = { id: 'rouge-gwangju', slug: 'gwangju', name: '광주점' }
const TODAY = '2026-10-07'
const TOKEN_A = 'a'.repeat(43)
const TOKEN_B = 'b'.repeat(43)

function syntheticSession(now: Date): AdminSession {
  return {
    admin: {
      id: 'synthetic-loading-admin',
      name: '가상 로딩 관리자',
      email: 'loading@example.test',
      role: 'branch_admin',
      version: 1,
    },
    dojos: [SUWON, GWANGJU],
    csrfToken: 'synthetic-loading-csrf',
    expiresAt: new Date(now.getTime() + 60 * 60 * 1000).toISOString(),
  }
}

/** 실제 계정 없이 인증 화면의 요청 경로만 열고 업무 응답은 테스트가 지정한다. */
async function mockAuthentication(page: Page, session?: AdminSession) {
  await page.route('**/api/admin/auth/config', (route) =>
    route.fulfill({
      json: {
        enabled: true,
        configured: true,
        previewEnabled: false,
        clientId: 'synthetic-loading-client',
      },
    }),
  )
  await page.route('**/api/admin/me', (route) => {
    if (session) return route.fulfill({ json: session })
    return route.fulfill({ status: 401, json: { code: 'AUTH_REQUIRED' } })
  })
}

/** 응답 완료와 취소를 분리해 전역 로딩의 동시 요청 수명을 검증한다. */
async function delayedResponse(page: Page, pattern: string, json: unknown, status = 200) {
  let release: () => void = () => undefined
  let requests = 0
  let finished = 0
  const waiting = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route(pattern, async (route) => {
    requests += 1
    await waiting
    await route.fulfill({ json, status }).catch(() => undefined)
    finished += 1
  })
  return { release, requests: () => requests, finished: () => finished }
}

async function expectLoading(page: Page) {
  const progress = page.getByRole('progressbar', { name: '페이지 로딩' })
  await expect(progress).toHaveCount(1)
  await expect(progress).toBeVisible()
  await expect(progress).toHaveAttribute('aria-valuetext', '처리 중')
  expect(await progress.getAttribute('aria-valuenow')).toBeNull()
  return progress
}

function directory(branchId: string, name: string): MemberList & { environment: 'test' } {
  return {
    branchId,
    members: [
      {
        id: `synthetic-loading-member-${branchId}`,
        branchId,
        name,
        phone: '01000001234',
        belt: 'white',
        stripes: 0,
        registeredDate: TODAY,
        note: '전역 로딩 검증용 가상 자료',
        withdrawnAt: null,
        version: 1,
        status: 'none',
      },
    ],
    today: TODAY,
    environment: 'test',
  }
}

test('기본 설정의 동시 상품·기기 조회는 마지막 응답까지 전역 로딩바 하나를 유지한다', async ({
  page,
}, testInfo) => {
  const now = new Date(`${TODAY}T03:00:00.000Z`)
  await page.clock.install({ time: now })
  await page.clock.pauseAt(now)
  await mockAuthentication(page, syntheticSession(now))
  const products = await delayedResponse(page, '**/api/admin/dojos/rouge-suwon/products', {
    branchId: SUWON.id,
    products: [],
  })
  const devices = await delayedResponse(page, '**/api/admin/dojos/rouge-suwon/kiosk-devices', {
    branchId: SUWON.id,
    devices: [],
    deviceStates: [],
    persistenceEnabled: true,
  })
  try {
    await page.goto('/admin/suwon/settings')
    await expect.poll(products.requests).toBeGreaterThan(0)
    await expect.poll(devices.requests).toBeGreaterThan(0)
    await expect(page.getByRole('progressbar', { name: '페이지 로딩' })).toHaveCount(0)
    await page.clock.runFor(179)
    await expect(page.getByRole('progressbar', { name: '페이지 로딩' })).toHaveCount(0)
    await page.clock.runFor(1)
    const progress = await expectLoading(page)
    await expect(
      page.getByRole('button', { name: '태블릿 등록', exact: true, includeHidden: true }),
    ).toBeDisabled()
    await page.screenshot({ path: testInfo.outputPath('settings-page-loading.png') })
    products.release()
    await expect(page.getByText('등록된 상품이 없습니다.', { exact: false })).toBeVisible()
    await expect(progress).toBeVisible()
    // 시안 1은 목록을 두 업무 탭으로 나누지만 숨은 탭의 동시 조회도 완료해야 한다.
    await page.getByRole('tab', { name: '출석 태블릿', exact: true }).click()
    await expect(page.getByRole('button', { name: '태블릿 등록', exact: true })).toBeDisabled()
    devices.release()
    await expect(page.getByText('등록된 태블릿이 없습니다.', { exact: true })).toBeVisible()
    await expect(progress).toHaveCount(0)
    await expect(page.getByRole('button', { name: '태블릿 등록', exact: true })).toBeEnabled()
  } finally {
    products.release()
    devices.release()
  }
})

test('빠른 조회는 막대 없이 바로 시작·완료하고 다음 느린 조회는 새 표시 지연을 적용한다', async ({
  page,
}) => {
  const now = new Date(`${TODAY}T03:00:00.000Z`)
  await page.clock.install({ time: now })
  await page.clock.pauseAt(now)
  await page.addInitScript(() => {
    const selector = '[role="progressbar"][aria-label="페이지 로딩"]'
    let insertions = 0
    const observer = new MutationObserver((records) => {
      for (const record of records) {
        for (const node of record.addedNodes) {
          if (node instanceof Element && (node.matches(selector) || node.querySelector(selector))) {
            insertions += 1
            document.documentElement.setAttribute(
              'data-test-loading-insertions',
              String(insertions),
            )
          }
        }
      }
    })
    observer.observe(document, { childList: true, subtree: true })
  })
  await mockAuthentication(page, syntheticSession(now))
  const first = await delayedResponse(
    page,
    '**/api/admin/dojos/rouge-suwon/members?*',
    directory(SUWON.id, '가상 빠른 조회 회원'),
  )
  const next = await delayedResponse(
    page,
    '**/api/admin/dojos/rouge-suwon/members?q=waiting&*',
    directory(SUWON.id, '가상 다음 조회 회원'),
  )
  const progress = page.getByRole('progressbar', { name: '페이지 로딩' })
  try {
    await page.goto('/admin/suwon/members')
    await expect.poll(first.requests).toBeGreaterThan(0)
    await expect(progress).toHaveCount(0)
    await page.clock.runFor(100)
    first.release()
    await expect(page.getByText('가상 빠른 조회 회원', { exact: true })).toBeVisible()
    await expect(progress).toHaveCount(0)
    await page.getByRole('textbox', { name: '회원 이름 또는 전화번호 검색' }).fill('waiting')
    await expect.poll(next.requests).toBeGreaterThan(0)
    await expect(progress).toHaveCount(0)
    await page.clock.runFor(179)
    await expect(progress).toHaveCount(0)
    expect(await page.locator('html').getAttribute('data-test-loading-insertions')).toBeNull()
    await page.clock.runFor(1)
    await expectLoading(page)
    next.release()
    await expect(page.getByText('가상 다음 조회 회원', { exact: true })).toBeVisible()
    await expect(progress).toHaveCount(0)
    await page.clock.runFor(500)
    await expect(progress).toHaveCount(0)
    await expect(page.locator('html')).toHaveAttribute('data-test-loading-insertions', '1')
  } finally {
    first.release()
    next.release()
  }
})

test('회원 목록 조회 실패는 전역 로딩을 종료하고 다시 조회를 안내한다', async ({ page }) => {
  await mockAuthentication(page, syntheticSession(new Date()))
  const members = await delayedResponse(
    page,
    '**/api/admin/dojos/rouge-suwon/members?*',
    { code: 'DATABASE_UNAVAILABLE' },
    503,
  )
  try {
    await page.goto('/admin/suwon/members')
    await expect.poll(members.requests).toBeGreaterThan(0)
    const progress = await expectLoading(page)
    members.release()
    const failureNotice = page.getByRole('alert')
    await expect(failureNotice).toContainText('회원 목록을 불러오지 못했습니다.')
    await expect(failureNotice.getByRole('button', { name: '다시 조회' })).toBeEnabled()
    await expect(progress).toHaveCount(0)
    await expect(page.getByRole('heading', { name: '검색 결과가 없습니다' })).toHaveCount(0)
    await expect(page.getByRole('button', { name: '회원 등록', exact: true })).toBeDisabled()
  } finally {
    members.release()
  }
})

test('등록 키오스크의 기기 확인·회원 조회·선택·출석 저장에 같은 전역 로딩바를 표시한다', async ({
  page,
}) => {
  await page.clock.install({ time: new Date('2026-10-07T03:00:00.000Z') })
  await mockAuthentication(page)
  await observeKioskSounds(page)
  const identity = await delayedResponse(page, '**/api/kiosk/session?branchId=*', {
    id: 'synthetic-loading-device',
    branchId: SUWON.id,
    name: '가상 로딩 태블릿',
    version: 1,
    expiresAt: '2027-01-01T00:00:00.000Z',
  })
  const lookup: KioskLookup = {
    outcome: 'choose',
    candidates: [
      { displayName: '가상회원', selectionToken: TOKEN_A },
      { displayName: '가상가족', selectionToken: TOKEN_B },
    ],
  }
  const selection: KioskSelection = {
    displayName: '가상회원',
    today: TODAY,
    status: 'active',
    productName: '1개월권',
    endDate: '2026-11-06',
    remainingDays: 31,
  }
  const receipt: KioskAttendance = {
    attendanceId: 'synthetic-loading-attendance',
    attendanceDate: TODAY,
    checkedInAt: '2026-10-07T03:00:00.000Z',
    outcome: 'created',
    replayed: false,
    displayName: selection.displayName,
    productName: selection.productName,
    startDate: TODAY,
    endDate: '2026-11-06',
    remainingDays: 31,
  }
  const candidates = await delayedResponse(page, '**/api/kiosk/member-lookups?branchId=*', lookup)
  const selected = await delayedResponse(
    page,
    '**/api/kiosk/member-selections?branchId=*',
    selection,
  )
  const attendance = await delayedResponse(page, '**/api/kiosk/check-ins?branchId=*', receipt)
  try {
    await page.goto('/kiosk/suwon')
    await expect.poll(identity.requests).toBeGreaterThan(0)
    const progress = await expectLoading(page)
    identity.release()
    await expect(page.getByRole('heading', { name: '출석 · 회원권 확인' })).toBeVisible()
    await expect(progress).toHaveCount(0)
    for (const digit of '1001') {
      await page.getByRole('button', { name: `숫자 ${digit}`, exact: true }).click()
    }
    await page.getByRole('button', { name: '회원 확인', exact: true }).click()
    await expect.poll(candidates.requests).toBeGreaterThan(0)
    await expectLoading(page)
    candidates.release()
    await expect(page.getByRole('heading', { name: '본인을 선택해주세요' })).toBeVisible()
    await expect(progress).toHaveCount(0)
    await page.getByRole('button', { name: '가상회원 선택' }).click()
    await expect.poll(selected.requests).toBeGreaterThan(0)
    await expectLoading(page)
    selected.release()
    await expect(page.getByRole('button', { name: '출석 저장', exact: true })).toBeVisible()
    await expect(progress).toHaveCount(0)
    await page.getByRole('button', { name: '출석 저장', exact: true }).click()
    await expect.poll(attendance.requests).toBeGreaterThan(0)
    await expectLoading(page)
    await expect(
      page.getByRole('heading', { name: '출석이 저장되었습니다.', exact: true }),
    ).toHaveCount(0)
    attendance.release()
    await expect(
      page.getByRole('heading', { name: '출석이 저장되었습니다.', exact: true }),
    ).toBeVisible()
    await expect(progress).toHaveCount(0)
  } finally {
    identity.release()
    candidates.release()
    selected.release()
    attendance.release()
  }
})

for (const beforeIndicator of [false, true]) {
  test(`지점 이동의 ${beforeIndicator ? '표시 전' : '표시 후'} 취소는 로딩과 이전 응답을 남기지 않는다`, async ({
    page,
  }) => {
    const now = new Date(`${TODAY}T03:00:00.000Z`)
    await page.clock.install({ time: now })
    await page.clock.pauseAt(now)
    await mockAuthentication(page, syntheticSession(now))
    const previous = await delayedResponse(
      page,
      '**/api/admin/dojos/rouge-suwon/members?*',
      directory(SUWON.id, '가상 이전 지점 회원'),
    )
    await page.route('**/api/admin/dojos/rouge-gwangju/dashboard', (route) =>
      route.fulfill({
        json: {
          branchId: GWANGJU.id,
          today: TODAY,
          expiryThrough: '2026-10-14',
          attendanceCount: 7,
          activeCount: 11,
          expiringCount: 0,
          members: [],
        },
      }),
    )
    let cancelledRequests = 0
    page.on('requestfailed', (request) => {
      if (new URL(request.url()).pathname === '/api/admin/dojos/rouge-suwon/members')
        cancelledRequests += 1
    })
    try {
      await page.goto('/admin/suwon/members')
      await expect.poll(previous.requests).toBeGreaterThan(0)
      const progress = page.getByRole('progressbar', { name: '페이지 로딩' })
      await page.clock.runFor(beforeIndicator ? 100 : 180)
      if (beforeIndicator) await expect(progress).toHaveCount(0)
      if (!beforeIndicator) await expectLoading(page)
      const cancelledBeforeSwitch = cancelledRequests
      await page.getByRole('combobox', { name: '관리 지점' }).selectOption(GWANGJU.slug)
      await expect(page).toHaveURL(/\/admin\/gwangju$/)
      await expect(page.getByRole('article', { name: '오늘 출석 인원' })).toContainText('7명')
      await expect.poll(() => cancelledRequests).toBeGreaterThan(cancelledBeforeSwitch)
      await expect(progress).toHaveCount(0)
      await page.clock.runFor(500)
      await expect(progress).toHaveCount(0)
      previous.release()
      await expect.poll(previous.finished).toBe(previous.requests())
      await expect(page.getByText('가상 이전 지점 회원', { exact: true })).toHaveCount(0)
      await expect(progress).toHaveCount(0)
      await expect(page.getByRole('combobox', { name: '관리 지점' })).toHaveValue(GWANGJU.slug)
    } finally {
      previous.release()
    }
  })
}
