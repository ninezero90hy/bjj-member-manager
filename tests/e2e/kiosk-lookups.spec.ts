import { expect, test, type Locator, type Page, type Route } from '@playwright/test'
import { contrastRatio } from './colorContrast.js'
import { expectKioskRing } from './kiosk-focus.js'
import type { KioskLookup, KioskSelection } from '../../src/domain/kioskLookup.ts'
import {
  KIOSK_ATTENDANCE_CLOCK_HEADER,
  KIOSK_RECEIPT_TERMS_HEADER,
  type KioskAttendance,
} from '../../src/domain/kioskAttendance.ts'
import {
  audioCalls,
  CONFIRMED_SOUND,
  observeKioskSounds,
  UNAVAILABLE_SOUND,
  type AudioStubMode,
} from './kiosk-sound-fixture.ts'
const TOKEN_A = 'a'.repeat(43),
  TOKEN_B = 'b'.repeat(43)
const CONNECTED_DEVICE = {
  id: 'test-device',
  branchId: 'rouge-suwon',
  name: '테스트 기기',
  version: 2,
  expiresAt: '2027-01-01T00:00:00.000Z',
}
const RESULT: KioskSelection = {
  displayName: '가상회원',
  today: '2026-10-07',
  status: 'active',
  productName: '1개월',
  endDate: '2026-11-06',
  remainingDays: 31,
}
/** UI 대역은 인증 모드·기기 쿠키 확인만 제공하며 업무 API 응답은 각 테스트가 명시한다. */
async function connectedKiosk(page: Page, audioMode?: AudioStubMode) {
  const assets = await observeKioskSounds(page, audioMode)
  await page.clock.install({ time: new Date('2026-10-07T03:00:00Z') })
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
  await page.route('**/api/admin/me', (route) =>
    route.fulfill({ status: 401, json: { code: 'UNAUTHENTICATED' } }),
  )
  await page.route('**/api/kiosk/session?branchId=*', (route) =>
    route.fulfill({ json: CONNECTED_DEVICE }),
  )
  return assets
}
async function holdKioskClockResponse(page: Page, serverTime: string) {
  let useFreshResponse = false
  let release: () => void = () => undefined
  const pending = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route('**/api/kiosk/session?branchId=*', async (route) => {
    if (useFreshResponse) return route.fallback()
    await pending
    await route.fulfill({
      headers: { [KIOSK_ATTENDANCE_CLOCK_HEADER]: serverTime },
      json: CONNECTED_DEVICE,
    })
  })
  const request = page.waitForRequest('**/api/kiosk/session?branchId=*')
  return {
    async deliver(elapsed: number) {
      await request
      await page.clock.fastForward(elapsed)
      release()
    },
    useFreshResponse() {
      useFreshResponse = true
    },
  }
}
async function enterDigits(page: Page, digits: string) {
  for (const digit of digits)
    await page.getByRole('button', { name: `숫자 ${digit}`, exact: true }).click()
  await page.getByRole('button', { name: '회원 확인', exact: true }).click()
}

async function expectKioskSurface(page: Page) {
  const surface = page.locator('main.kiosk-page')
  const card = surface.locator('.kiosk-card')
  await expect(surface).toHaveAttribute('data-kiosk-surface', 'true')
  await expect(surface).toHaveCSS('background-color', 'rgb(247, 247, 248)')
  await expect(card).toHaveCSS('background-color', 'rgb(255, 255, 255)')
  await expect(card).toHaveCSS('box-shadow', /^(?=.*0px 1px 3px 0px)(?=.*0px 1px 2px -1px)/)
}

function expectPlayback(page: Page, expected: readonly string[]) {
  return expect.poll(() => audioCalls(page, 'start')).toEqual(expected)
}

test('등록 기기 중복 후보의 확인은 별도의 출석 저장 버튼을 제공하고 30초 뒤 개인정보를 지운다', async ({
  page,
}) => {
  await connectedKiosk(page)
  const writes: string[] = []
  page.on('request', (request) => {
    if (/\/api\/kiosk\/(member-selections|check-ins)/.test(request.url()))
      writes.push(request.url())
  })
  const lookup: KioskLookup = {
    outcome: 'choose',
    candidates: [
      { displayName: '가상회원', selectionToken: TOKEN_A },
      { displayName: '가상가족', selectionToken: TOKEN_B },
    ],
  }
  await page.route('**/api/kiosk/member-lookups?branchId=*', (route) => {
    expect(route.request().postDataJSON()).toEqual({ lastFour: '1001' })
    expect(route.request().url()).not.toContain('1001')
    return route.fulfill({ json: lookup })
  })
  const selectionRequests: Route[] = []
  await page.route('**/api/kiosk/member-selections?branchId=*', (route) => {
    expect(route.request().postDataJSON()).toEqual({ selectionToken: TOKEN_A })
    expect(route.request().url()).not.toContain(TOKEN_A)
    selectionRequests.push(route)
  })
  await page.goto('/kiosk/suwon')
  const registeredMark = page.locator('.brand-mark')
  await expect(page.getByRole('heading', { name: '출석 · 회원권 확인' })).toBeVisible()
  await expect(registeredMark).toHaveCount(0)
  await expect(page.getByText('관리자 화면으로 돌아가기', { exact: true })).toHaveCount(0)
  await enterDigits(page, '1001')
  await expect(page.getByRole('heading', { name: '본인을 선택해주세요' })).toBeVisible()
  await expect(
    page
      .locator('.kiosk-selection [data-notice-tone=info]')
      .filter({ hasText: '30초간 입력이 없으면' }),
  ).toBeVisible()
  await expectKioskSurface(page)
  expect(writes).toHaveLength(0)
  const chosen = page.getByRole('button', { name: '가상회원 선택' })
  const other = page.getByRole('button', { name: '가상가족 선택' })
  await chosen.click()
  await expect.poll(() => selectionRequests.length).toBe(1)
  try {
    await expect(chosen).toBeDisabled()
    await expect(other).toBeDisabled()
    await expect(chosen).toHaveAttribute('data-selection-pending', 'true')
    await expect(other).not.toHaveAttribute('data-selection-pending')
    await expect(chosen).toHaveCSS('border-color', 'rgb(0, 102, 255)')
    const markup = await page.locator('.kiosk-candidates').innerHTML()
    expect(markup).not.toContain(TOKEN_A)
    expect(markup).not.toContain(TOKEN_B)
    expect(writes).toHaveLength(1)
  } finally {
    await selectionRequests[0]!.fulfill({ json: RESULT })
  }
  await expect(page.locator('[data-selection-pending]')).toHaveCount(0)
  await expect(page.getByRole('heading', { name: '가상회원님' })).toBeVisible()
  await expect(registeredMark).toHaveCount(0)
  expect(writes).toHaveLength(1)
  expect(writes[0]).toContain('/member-selections')
  await expect(page.getByText('회원권 조회만 완료됐습니다. 출석 저장을 눌러주세요.')).toHaveCount(0)
  await expect(page.getByText('회원권 세부 정보', { exact: true })).toHaveCount(0)
  await expect(page.getByText('이용 중', { exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: '출석 저장', exact: true })).toBeVisible()
  expect(
    await page.evaluate(() => ({ local: { ...localStorage }, session: { ...sessionStorage } })),
  ).toEqual({ local: {}, session: {} })
  await page.clock.fastForward(30000)
  await expect(page.locator('.digit-slots')).toHaveAttribute('aria-label', '4자리 중 0자리 입력됨')
  await expect(page.getByText('가상회원님')).toHaveCount(0)
})

test('기기 전용 세션에서 관리자 주소를 직접 열면 로그인 안내가 표시된다', async ({
  page,
  baseURL,
}) => {
  if (!baseURL) throw new Error('격리 E2E 서버 주소가 필요합니다')
  await connectedKiosk(page)
  await page.route('**/api/admin/me', (route) =>
    route.fulfill({
      status: 401,
      json: { code: 'AUTH_REQUIRED', message: '관리자 로그인이 필요합니다.' },
    }),
  )
  await page
    .context()
    .addCookies([
      { name: 'bjj_kiosk', value: TOKEN_A, url: baseURL, httpOnly: true, sameSite: 'Lax' },
    ])
  await page.goto('/kiosk/suwon')
  await expect(page.getByRole('region', { name: '등록 기기 회원 조회' })).toBeVisible()

  const [sessionCheck] = await Promise.all([
    page.waitForResponse((response) => new URL(response.url()).pathname === '/api/admin/me'),
    page.goto('/admin/suwon'),
  ])
  const cookies = await sessionCheck.request().headerValue('cookie')
  expect(cookies?.split(';').map((cookie) => cookie.trim().split('=')[0])).toEqual(['bjj_kiosk'])
  expect(sessionCheck.status()).toBe(401)
  await expect(page).toHaveURL(/\/login$/)
  await expect(page.getByRole('heading', { name: '관리자 로그인', exact: true })).toBeVisible()
  await expect(page.getByRole('combobox', { name: '관리 지점' })).toHaveCount(0)
  await expect(page.getByRole('heading', { name: '도장 현황', exact: true })).toHaveCount(0)
})

test('후보 선택 대기 표지는 재입력·취소·30초 초기화와 실패에서 지워진다', async ({ page }) => {
  await connectedKiosk(page)
  const routes: Route[] = []
  const lookup: KioskLookup = {
    outcome: 'choose',
    candidates: [
      { displayName: '가상회원', selectionToken: TOKEN_A },
      { displayName: '가상가족', selectionToken: TOKEN_B },
    ],
  }
  let lookupCount = 0
  let checkInCount = 0
  await page.route('**/api/kiosk/member-lookups?branchId=*', (route) => {
    lookupCount += 1
    expect(route.request().postDataJSON()).toEqual({ lastFour: '1001' })
    return route.fulfill({ json: lookup })
  })
  await page.route('**/api/kiosk/member-selections?branchId=*', (route) => {
    routes.push(route)
  })
  await page.route('**/api/kiosk/check-ins?branchId=*', (route) => {
    checkInCount += 1
    return route.abort()
  })
  await page.goto('/kiosk/suwon')
  try {
    await enterDigits(page, '1001')
    await page.getByRole('button', { name: '가상회원 선택' }).click()
    await expect.poll(() => routes.length).toBe(1)
    await expect(page.getByRole('button', { name: '가상회원 선택' })).toHaveAttribute(
      'data-selection-pending',
      'true',
    )
    await page.getByRole('button', { name: '다시 입력', exact: true }).click()
    await expect(page.locator('[data-selection-pending]')).toHaveCount(0)
    await enterDigits(page, '1001')
    const next = page.getByRole('button', { name: '가상가족 선택' })
    await next.click()
    await expect.poll(() => routes.length).toBe(2)
    // 취소된 요청은 응답 전달이 불가능할 수 있어 늦은 완료 자체를 증명하지 않는다.
    await routes[0]!.fulfill({ json: RESULT }).catch(() => undefined)
    await expect(next).toHaveAttribute('data-selection-pending', 'true')
    await expect(page.getByRole('button', { name: '가상회원 선택' })).not.toHaveAttribute(
      'data-selection-pending',
    )
    await page.clock.fastForward(30000)
    await expect(page.locator('[data-selection-pending]')).toHaveCount(0)
    await expect(page.locator('.digit-slots')).toHaveAttribute(
      'aria-label',
      '4자리 중 0자리 입력됨',
    )
    await routes[1]!.fulfill({ json: RESULT }).catch(() => undefined)
    await enterDigits(page, '1001')
    await page.getByRole('button', { name: '가상회원 선택' }).click()
    await expect.poll(() => routes.length).toBe(3)
    await routes[2]!.fulfill({ status: 503, json: { code: 'UNAVAILABLE' } })
    await expect(page.getByRole('heading', { name: '번호를 다시 입력해 주세요.' })).toBeVisible()
    await expect(page.locator('[data-selection-pending]')).toHaveCount(0)
    expect(lookupCount).toBe(3)
    expect(checkInCount).toBe(0)
  } finally {
    for (const route of routes) await route.abort().catch(() => undefined)
  }
})

test('이용 불가 확인은 만료 배지만 제거하고 두 문장을 별도 줄로 표시한다', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 })
  await connectedKiosk(page)
  let status: KioskSelection['status'] = 'expired'
  await page.route('**/api/kiosk/member-lookups?branchId=*', (route) =>
    route.fulfill({
      json: {
        outcome: 'choose',
        candidates: [{ displayName: RESULT.displayName, selectionToken: TOKEN_A }],
      },
    }),
  )
  await page.route('**/api/kiosk/member-selections?branchId=*', (route) =>
    route.fulfill({ json: { ...RESULT, status } }),
  )
  await page.goto('/kiosk/suwon')
  const surface = page.locator('.kiosk-page')
  await expect(surface).toHaveCSS('background-color', 'rgb(247, 247, 248)')
  await enterDigits(page, '1001')
  await expect(page.getByRole('heading', { name: '가상회원님' })).toBeVisible()
  await expect(page.getByText('만료', { exact: true })).toHaveCount(0)
  await expect(page.getByText('회원권 세부 정보', { exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: '출석 저장', exact: true })).toHaveCount(0)
  const notice = page.locator('.kiosk-result .kiosk-notice[role=status]')
  await expect(notice).toHaveCSS('text-align', 'center')
  await expect(notice.locator('p').first()).toHaveText('이 회원권으로 출석할 수 없습니다.')
  await expect(notice.locator('p').last()).toHaveText('출석은 저장되지 않았습니다.')
  await expect(notice.locator('p')).toHaveCount(2)
  await expect(surface).toHaveCSS('background-color', 'rgb(247, 247, 248)')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.getByRole('button', { name: '다시 입력', exact: true }).click()
  status = 'paused'
  await enterDigits(page, '1001')
  await expect(page.getByText('휴회', { exact: true })).toBeVisible()
  await expect(page.getByText('회원권 세부 정보', { exact: true })).toHaveCount(0)
})

const FULL_NAME_HEADER = { 'X-Bjj-Kiosk-Receipt-Format': 'full-name-v1' }

const SAVED: KioskAttendance = {
  attendanceId: 'confirmed-attendance',
  attendanceDate: '2026-10-07',
  checkedInAt: '2026-10-07T00:00:00.000Z',
  outcome: 'created',
  replayed: false,
  displayName: RESULT.displayName,
  productName: RESULT.productName,
  startDate: '2026-10-07',
  endDate: '2026-11-06',
  remainingDays: 31,
}
test('응답 대기가 15초를 넘으면 자동 재전송 없이 같은 키로 직접 확인할 수 있다', async ({
  page,
}) => {
  const routes: Route[] = []
  await page.route('**/api/kiosk/check-ins?branchId=*', (route) => {
    routes.push(route)
  })
  await selectedKiosk(page)
  await page.getByRole('button', { name: '출석 저장', exact: true }).click()
  await expect.poll(() => routes.length).toBe(1)
  await expect.poll(() => audioCalls(page, 'decode')).toHaveLength(2)
  await expectPlayback(page, [])
  await page.clock.fastForward(15000)
  await expect(page.getByRole('heading', { name: '가상회원님' })).toBeVisible()
  await expectKioskSurface(page)
  await expect(page.getByRole('button', { name: '출석 저장', exact: true })).toBeEnabled()
  expect(routes).toHaveLength(1)
  await page.getByRole('button', { name: '출석 저장', exact: true }).click()
  await expect.poll(() => routes.length).toBe(2)
  expect(routes[1]!.request().headers()['idempotency-key']).toBe(
    routes[0]!.request().headers()['idempotency-key'],
  )
  expect(routes[1]!.request().postDataJSON()).toEqual(routes[0]!.request().postDataJSON())
  await routes[1]!.fulfill({ json: { ...SAVED, displayName: '가**원', replayed: true } })
  await expect(
    page.getByRole('heading', { name: '출석이 저장되었습니다.', exact: true }),
  ).toBeVisible()
  await expect(page.locator('.kiosk-result')).not.toContainText('가**원')
  await expect(page.locator('.kiosk-stage-details')).toHaveCount(0)
  await expectKioskSurface(page)
  await expect(page.getByRole('button', { name: '처음으로' })).toBeFocused()
  await routes[0]!.fulfill({ json: SAVED, headers: FULL_NAME_HEADER }).catch(() => undefined)
  await expectPlayback(page, [])
})
async function selectedKiosk(page: Page, audioMode?: AudioStubMode, selection = RESULT) {
  const assets = await connectedKiosk(page, audioMode)
  await page.route('**/api/kiosk/member-lookups?branchId=*', (route) =>
    route.fulfill({
      json: {
        outcome: 'choose',
        candidates: [
          { displayName: selection.displayName, selectionToken: TOKEN_A },
          { displayName: '가상가족', selectionToken: TOKEN_B },
        ],
      },
    }),
  )
  await page.route('**/api/kiosk/member-selections?branchId=*', (route) =>
    route.fulfill({ json: selection }),
  )
  await page.goto('/kiosk/suwon')
  await selectTestMember(page, selection.displayName)
  return assets
}

async function selectTestMember(page: Page, name = RESULT.displayName) {
  await enterDigits(page, '1001')
  await page.getByRole('button', { name: name + ' 선택', exact: true }).click()
  await expect(page.getByRole('heading', { name: name + '님' })).toBeVisible()
}

test('응답 유실 뒤 같은 요청을 한 번만 확인하고 두 번째도 미확정이면 안내 데스크로 안내한다', async ({
  page,
}) => {
  const attempts: { key: string | undefined; body: unknown }[] = []
  await page.route('**/api/kiosk/check-ins?branchId=*', (route) => {
    attempts.push({
      key: route.request().headers()['idempotency-key'],
      body: route.request().postDataJSON(),
    })
    if (attempts.length === 1) return route.abort('failed')
    return route.fulfill({ json: { attendanceId: 'incomplete' } })
  })
  await selectedKiosk(page)
  const save = page.getByRole('button', { name: '출석 저장', exact: true })
  await save.click()
  await expect.poll(() => attempts.length).toBe(1)
  await expect(save).toBeEnabled()
  await expect(page.getByRole('heading', { name: '가상회원님' })).toBeVisible()
  await expect(page.getByRole('alert')).toHaveCount(0)
  await page.clock.fastForward(20_000)
  await save.click()
  await expect(
    page.getByRole('heading', { name: '안내 데스크에서 출석을 확인해 주세요.' }),
  ).toBeVisible()
  await expect(save).toHaveCount(0)
  await expect(page.getByRole('heading', { name: '가상회원님' })).toHaveCount(0)
  expect(attempts).toHaveLength(2)
  expect(attempts[1]).toEqual(attempts[0])
  await page.clock.fastForward(30_000)
  await expect(page.getByLabel('4자리 중 0자리 입력됨')).toBeVisible()
})
test('저장 대기 중 중복 터치를 막고 확정된 출석만 완료·최초 시각으로 표시한 뒤 5초 초기화한다', async ({
  page,
}) => {
  const routes: Route[] = []
  await page.route('**/api/kiosk/check-ins?branchId=*', (route) => {
    routes.push(route)
  })
  await selectedKiosk(page)
  await expect.poll(() => audioCalls(page, 'decode')).toHaveLength(2)
  await expectPlayback(page, [])
  await page.getByRole('button', { name: '출석 저장', exact: true }).click()
  await expect.poll(() => routes.length).toBe(1)
  await expect(page.getByRole('button', { name: '저장 중…' })).toBeDisabled()
  await expectKioskSurface(page)
  await expect(
    page.getByRole('heading', { name: '출석이 저장되었습니다.', exact: true }),
  ).toHaveCount(0)
  await expectPlayback(page, [])
  await page.getByRole('button', { name: '저장 중…' }).dispatchEvent('click')
  expect(routes).toHaveLength(1)
  await routes[0]!.fulfill({ json: SAVED, headers: FULL_NAME_HEADER })
  await expect(
    page.getByRole('heading', { name: '출석이 저장되었습니다.', exact: true }),
  ).toBeVisible()
  await expect(page.getByText('가상회원님 · 09:00:00')).toBeVisible()
  await expectPlayback(page, [CONFIRMED_SOUND])
  await expect(page.locator('.kiosk-page')).toHaveCSS('background-color', 'rgb(247, 247, 248)')
  await expect(page.getByText('출석 세부 정보', { exact: true })).toHaveCount(0)
  await expect(page.locator('.detail-list')).toHaveCount(0)
  await page.clock.fastForward(5000)
  await expect(page.getByText('가상회원님')).toHaveCount(0)
  await expectPlayback(page, [CONFIRMED_SOUND])
  expect(routes).toHaveLength(1)
  await selectTestMember(page)
  await page.getByRole('button', { name: '출석 저장', exact: true }).click()
  await expect.poll(() => routes.length).toBe(2)
  await routes[1]!.fulfill({ json: { ...SAVED, outcome: 'already_checked_in' } })
  await expect(
    page.getByRole('heading', { name: '오늘 이미 출석했습니다.', exact: true }),
  ).toBeVisible()
  await expect(page.getByText('09:00:00', { exact: true })).toBeVisible()
  await expect(page.getByText('출석 세부 정보', { exact: true })).toHaveCount(0)
  await expectPlayback(page, [CONFIRMED_SOUND, CONFIRMED_SOUND])
})
test('새 출석의 환불 거절은 이용 가능·완료로 표시하지 않고 새 조회를 안내한다', async ({
  page,
}) => {
  await page.route('**/api/kiosk/check-ins?branchId=*', (route) =>
    route.fulfill({
      status: 409,
      json: {
        code: 'MEMBERSHIP_REFUNDED',
        message: 'private server message',
        member: { ...RESULT, status: 'refunded' },
      },
    }),
  )
  await selectedKiosk(page)
  await page.getByRole('button', { name: '출석 저장', exact: true }).click()
  await expect(
    page.getByRole('status').filter({ hasText: '환불로 이용이 중지됐습니다' }),
  ).toBeVisible()
  await expect(page.getByRole('heading', { name: '가상회원님' })).toBeVisible()
  await expect(page.getByText('private server message')).toHaveCount(0)
  await expect(page.getByRole('heading', { name: '출석이 저장되었습니다' })).toHaveCount(0)
  await expectPlayback(page, [UNAVAILABLE_SOUND])
  await page.getByRole('button', { name: '다시 입력', exact: true }).click()
  await expect(page.locator('.digit-slots')).toHaveAttribute('aria-label', '4자리 중 0자리 입력됨')
})
test('저장 중 지점 전환·처음으로는 이전 응답을 버리고 다음 시도에 새 키를 사용한다', async ({
  page,
}) => {
  const routes: Route[] = []
  await page.route('**/api/kiosk/check-ins?branchId=*', (route) => {
    routes.push(route)
  })
  await selectedKiosk(page)
  await page.getByRole('button', { name: '출석 저장', exact: true }).click()
  await expect.poll(() => routes.length).toBe(1)
  await expect.poll(() => audioCalls(page, 'decode')).toHaveLength(2)
  await page.getByRole('button', { name: '다시 입력', exact: true }).click()
  await routes[0]!.fulfill({ json: SAVED, headers: FULL_NAME_HEADER }).catch(() => undefined)
  await expect(page.getByText('가상회원님')).toHaveCount(0)
  await expectPlayback(page, [])
  await selectTestMember(page)
  await page.getByRole('button', { name: '출석 저장', exact: true }).click()
  await expect.poll(() => routes.length).toBe(2)
  expect(routes[0]!.request().headers()['idempotency-key']).not.toBe(
    routes[1]!.request().headers()['idempotency-key'],
  )
  await page.goto('/kiosk/gwangju')
  await routes[1]!.fulfill({ json: SAVED }).catch(() => undefined)
  await expect(page.getByRole('heading', { name: '광주점 태블릿 연결' })).toBeVisible()
  await expectPlayback(page, [])
  await expect(page.getByText('가상회원님')).toHaveCount(0)
})
test('한 명은 바로 선택하고 구분 불가·회원 없음은 관리자 확인과 재입력을 안내한다', async ({
  page,
}) => {
  await connectedKiosk(page)
  const writes: string[] = []
  page.on('request', (request) => {
    if (/\/api\/kiosk\/(member-selections|check-ins)/.test(request.url()))
      writes.push(request.url())
  })
  await page.route('**/api/kiosk/member-lookups?branchId=*', (route) => {
    const body: unknown = route.request().postDataJSON()
    if (JSON.stringify(body) === JSON.stringify({ lastFour: '0007' }))
      return route.fulfill({
        json: {
          outcome: 'choose',
          candidates: [{ displayName: RESULT.displayName, selectionToken: TOKEN_A }],
        },
      })
    if (JSON.stringify(body) === JSON.stringify({ lastFour: '1001' }))
      return route.fulfill({ json: { outcome: 'manager_required', candidates: [] } })
    return route.fulfill({ json: { outcome: 'not_found', candidates: [] } })
  })
  await page.route('**/api/kiosk/member-selections?branchId=*', (route) =>
    route.fulfill({ json: RESULT }),
  )
  await page.route('**/api/kiosk/check-ins?branchId=*', (route) =>
    route.fulfill({ json: SAVED, headers: FULL_NAME_HEADER }),
  )
  await page.goto('/kiosk/suwon')
  await enterDigits(page, '0007')
  await expect(page.getByRole('heading', { name: '출석이 저장되었습니다.' })).toBeVisible()
  await expect.poll(() => audioCalls(page, 'decode')).toHaveLength(2)
  await expectPlayback(page, [CONFIRMED_SOUND])
  await page.getByRole('button', { name: '처음으로', exact: true }).click()
  writes.length = 0
  await enterDigits(page, '1001')
  await expect(
    page.getByRole('heading', { name: '안내 데스크에서 회원 정보를 확인해 주세요.' }),
  ).toBeVisible()
  expect(writes).toHaveLength(0)
  await expectKioskSurface(page)
  await expectPlayback(page, [CONFIRMED_SOUND])
  await page.getByRole('button', { name: '다시 입력' }).click()
  await enterDigits(page, '9999')
  await expect(page.getByRole('heading', { name: '회원을 찾을 수 없습니다' })).toBeVisible()
  expect(writes).toHaveLength(0)
  await expectKioskSurface(page)
  const reset = page.getByRole('button', { name: '다시 입력', exact: true })
  await expect(reset).toBeFocused()
  await reset.click()
  await expect(page.locator('.digit-slots')).toHaveAttribute('aria-label', '4자리 중 0자리 입력됨')
  await expectPlayback(page, [CONFIRMED_SOUND])
})

test('호출 제한·선택 만료·DB 오류·잘못된 개인정보 응답은 이전 입력과 회원 정보를 지운다', async ({
  page,
}) => {
  await connectedKiosk(page)
  let lookupStatus = 429
  await page.route('**/api/kiosk/member-lookups?branchId=*', (route) => {
    if (lookupStatus !== 200)
      return route.fulfill({ status: lookupStatus, json: { code: 'TEST_FAILURE' } })
    return route.fulfill({
      json: {
        outcome: 'choose',
        candidates: [{ displayName: '가상회원', selectionToken: TOKEN_A }],
      },
    })
  })
  await page.route('**/api/kiosk/member-selections?branchId=*', (route) =>
    route.fulfill({ status: 409, json: { code: 'SELECTION_EXPIRED' } }),
  )
  await page.goto('/kiosk/suwon')
  await enterDigits(page, '1001')
  await expect(page.getByRole('heading', { name: '번호를 다시 입력해 주세요.' })).toBeVisible()
  await page.getByRole('button', { name: '다시 입력' }).click()
  await expect.poll(() => audioCalls(page, 'decode')).toHaveLength(2)
  await expectPlayback(page, [])
  await expect(page.locator('.digit-slots')).toHaveAttribute('aria-label', '4자리 중 0자리 입력됨')
  lookupStatus = 200
  await enterDigits(page, '1001')
  await expect(page.getByRole('heading', { name: '번호를 다시 입력해 주세요.' })).toBeVisible()
  await page.getByRole('button', { name: '다시 입력' }).click()
  await expectPlayback(page, [])
  await expect(page.getByText('가상회원')).toHaveCount(0)
  lookupStatus = 503
  await enterDigits(page, '1001')
  await expect(page.getByRole('heading', { name: '번호를 다시 입력해 주세요.' })).toBeVisible()
  await page.getByRole('button', { name: '다시 입력' }).click()
  await expectPlayback(page, [])
  await page.route('**/api/kiosk/member-lookups?branchId=*', (route) =>
    route.fulfill({
      json: {
        outcome: 'choose',
        candidates: [{ displayName: '가상회원', selectionToken: TOKEN_A, phone: '01012345678' }],
      },
    }),
  )
  await enterDigits(page, '1001')
  await expect(page.getByRole('heading', { name: '번호를 다시 입력해 주세요.' })).toBeVisible()
  await page.getByRole('button', { name: '다시 입력' }).click()
  await expect(page.getByText('01012345678')).toHaveCount(0)
  await expectPlayback(page, [])
})

test('기기 해제 응답은 입력·후보를 지우고 연결 화면으로 돌아간다', async ({ page }) => {
  await connectedKiosk(page)
  await page.route('**/api/kiosk/member-lookups?branchId=*', (route) =>
    route.fulfill({ status: 401, json: { code: 'DEVICE_UNAUTHORIZED' } }),
  )
  await page.goto('/kiosk/suwon')
  await enterDigits(page, '1001')
  await expect(page.getByRole('alert')).toContainText('기기 연결이 해제됐거나 만료')
  await expect(page.getByLabel('태블릿 연결 코드', { exact: true })).toBeVisible()
  await expect(page.locator('.digit-slots')).toHaveCount(0)
})

test('입력·후보·지연 조회의 30초 초기화와 지점 전환은 개인정보와 늦은 응답을 버린다', async ({
  page,
}) => {
  await connectedKiosk(page)
  const routes: Route[] = []
  const lookup: KioskLookup = {
    outcome: 'choose',
    candidates: [
      { displayName: '가상회원', selectionToken: TOKEN_A },
      { displayName: '가상가족', selectionToken: TOKEN_B },
    ],
  }
  let delay = false
  await page.route('**/api/kiosk/member-lookups?branchId=*', (route) => {
    if (delay) {
      routes.push(route)
      return
    }
    return route.fulfill({ json: lookup })
  })
  await page.goto('/kiosk/suwon')
  await page.getByRole('button', { name: '숫자 1', exact: true }).click()
  await page.clock.fastForward(30000)
  await expect(page.locator('.digit-slots')).toHaveAttribute('aria-label', '4자리 중 0자리 입력됨')
  await enterDigits(page, '1001')
  await expect(page.getByRole('heading', { name: '본인을 선택해주세요' })).toBeVisible()
  await page.clock.fastForward(30000)
  await expect(page.getByText('가상회원')).toHaveCount(0)
  delay = true
  await enterDigits(page, '1001')
  await expect.poll(() => routes.length).toBe(1)
  await page.clock.fastForward(30000)
  await expect(page.locator('.digit-slots')).toHaveAttribute('aria-label', '4자리 중 0자리 입력됨')
  await routes[0]!.fulfill({ json: lookup }).catch(() => undefined)
  await expect(page.getByRole('heading', { name: '본인을 선택해주세요' })).toHaveCount(0)
  await enterDigits(page, '1001')
  await expect.poll(() => routes.length).toBe(2)
  await page.goto('/kiosk/gwangju')
  await routes[1]!.fulfill({ json: lookup }).catch(() => undefined)
  await expect(page.getByRole('heading', { name: '광주점 태블릿 연결' })).toBeVisible()
  await expect(page.getByText('가상회원')).toHaveCount(0)
  expect(
    await page.evaluate(() => ({ local: { ...localStorage }, session: { ...sessionStorage } })),
  ).toEqual({ local: {}, session: {} })
  await page.setViewportSize({ width: 390, height: 844 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  )
})

test('늦게 도착한 후보 응답은 마지막 사용자 입력의 30초 제한을 연장하지 않는다', async ({
  page,
}) => {
  await connectedKiosk(page)
  const routes: Route[] = []
  await page.route('**/api/kiosk/member-lookups?branchId=*', (route) => {
    routes.push(route)
  })
  await page.goto('/kiosk/suwon')
  await enterDigits(page, '1001')
  await expect.poll(() => routes.length).toBe(1)
  await page.clock.fastForward(14000)
  await routes[0]!.fulfill({
    json: {
      outcome: 'choose',
      candidates: [
        { displayName: '가상회원', selectionToken: TOKEN_A },
        { displayName: '가상가족', selectionToken: TOKEN_B },
      ],
    },
  })
  await expect(page.getByRole('heading', { name: '본인을 선택해주세요' })).toBeVisible()
  await page.clock.fastForward(16000)
  await expect(page.locator('.digit-slots')).toHaveAttribute('aria-label', '4자리 중 0자리 입력됨')
  await expect(page.getByText('가상회원')).toHaveCount(0)
})

for (const status of [403, 429, 500, 503]) {
  test(`플랫폼 비 JSON ${status} 저장 응답은 같은 키를 보존하고 완료·기기 해제로 표시하지 않는다`, async ({
    page,
  }) => {
    const requests: { key: string | undefined; body: string | null }[] = []
    await page.route('**/api/kiosk/check-ins?branchId=*', (route) => {
      requests.push({
        key: route.request().headers()['idempotency-key'],
        body: route.request().postData(),
      })
      if (requests.length === 1)
        return route.fulfill({
          status,
          contentType: 'text/html',
          body: 'private SQL synthetic-secret',
        })
      return route.fulfill({ json: { ...SAVED, replayed: true } })
    })
    await selectedKiosk(page)
    await page.getByRole('button', { name: '출석 저장', exact: true }).click()
    await expect(page.getByRole('heading', { name: '가상회원님', exact: true })).toBeVisible()
    await expect(page.getByRole('heading', { name: '가상회원님' })).toBeVisible()
    await expect(
      page.getByRole('heading', { name: '출석이 저장되었습니다.', exact: true }),
    ).toHaveCount(0)
    await expect(page.getByLabel('태블릿 연결 코드', { exact: true })).toHaveCount(0)
    await expect(page.getByText('private SQL synthetic-secret')).toHaveCount(0)
    await page.getByRole('button', { name: '출석 저장', exact: true }).click()
    await expect(
      page.getByRole('heading', { name: '출석이 저장되었습니다.', exact: true }),
    ).toBeVisible()
    expect(requests).toHaveLength(2)
    expect(requests[1]).toEqual(requests[0])
  })
}

for (const cancelBeforeNetwork of [false, true]) {
  test(`기기 확인의 통신·D1 장애를 코드 만료와 구분하고 직접 재확인한다 (${cancelBeforeNetwork ? '첫 요청 네트워크 전 취소' : '일반 요청'})`, async ({
    page,
  }) => {
    await connectedKiosk(page)
    if (cancelBeforeNetwork) {
      // StrictMode cleanup이 첫 fetch를 네트워크 전달 전에 취소하는 경로를 고정한다.
      await page.addInitScript(() => {
        const actualFetch = window.fetch.bind(window)
        let sessionStarts = 0
        window.fetch = (input, options) => {
          if (typeof input !== 'string' || !input.startsWith('/api/kiosk/session?'))
            return actualFetch(input, options)
          sessionStarts += 1
          document.documentElement.dataset.sessionStarts = String(sessionStarts)
          const signal = options?.signal
          if (sessionStarts !== 1 || !signal) return actualFetch(input, options)
          return new Promise<Response>((_, reject) => {
            const abort = () => {
              document.documentElement.dataset.cancelledSession = '1'
              reject(new DOMException('cancelled before network', 'AbortError'))
            }
            if (signal.aborted) {
              abort()
              return
            }
            signal.addEventListener('abort', abort, { once: true })
          })
        }
      })
    }
    let phase: 'initial' | 'database-error' | 'connected' = 'initial'
    let calls = 0
    await page.route('**/api/kiosk/session?branchId=*', (route) => {
      calls += 1
      if (phase === 'initial') return route.abort('failed')
      if (phase === 'database-error')
        return route.fulfill({ status: 503, json: { code: 'DATABASE_UNAVAILABLE' } })
      return route.fallback()
    })
    await page.goto('/kiosk/suwon')
    await expect(page.getByRole('alert')).toContainText('서비스 응답을 확인하지 못했습니다')
    const retry = page.getByRole('button', { name: '현재 기기 권한 다시 확인', exact: true })
    await expect(retry).toBeEnabled()
    const initialCalls = calls
    expect(initialCalls).toBeGreaterThanOrEqual(1)
    expect(initialCalls).toBeLessThanOrEqual(2)
    if (cancelBeforeNetwork) {
      await expect(page.locator('html')).toHaveAttribute('data-cancelled-session', '1')
      await expect(page.locator('html')).toHaveAttribute('data-session-starts', '2')
      expect(initialCalls).toBe(1)
    }
    await page.clock.fastForward(30000)
    expect(calls).toBe(initialCalls)
    phase = 'database-error'
    await retry.click()
    await expect(page.getByRole('alert')).toContainText('서비스 응답을 확인하지 못했습니다')
    await expect(retry).toBeEnabled()
    expect(calls).toBe(initialCalls + 1)
    await page.clock.fastForward(30000)
    expect(calls).toBe(initialCalls + 1)
    phase = 'connected'
    await retry.click()
    await expect(
      page.getByRole('heading', { name: '출석 · 회원권 확인', exact: true }),
    ).toBeVisible()
    await expect(page.getByRole('region', { name: '등록 기기 회원 조회' })).toBeVisible()
    await expect(retry).toHaveCount(0)
    expect(calls).toBe(initialCalls + 2)
  })
}

for (const { status, label } of [
  { status: 'expired', label: '만료' },
  { status: 'paused', label: '휴회' },
  { status: 'upcoming', label: '이용 예정' },
  { status: 'none', label: '회원권 없음' },
  { status: 'refunded', label: '환불 · 이용 중지' },
] satisfies { status: KioskSelection['status']; label: string }[]) {
  test(`단일·다중 후보에서 ${label} 안내를 한 번씩 재생하고 출석을 요청하지 않는다`, async ({
    page,
  }) => {
    const assets = await connectedKiosk(page)
    const candidate = { displayName: RESULT.displayName, selectionToken: TOKEN_A }
    const otherCandidate = { displayName: '가상가족', selectionToken: TOKEN_B }
    const requests: string[] = []
    const expectUnavailable = async () => {
      const badge = page.getByText(label, { exact: true })
      if (status === 'expired') await expect(badge).toHaveCount(0)
      if (status !== 'expired') await expect(badge).toBeVisible()
      const notice = page.locator('.kiosk-result .kiosk-notice[role=status]')
      await expect(notice).toContainText('이 회원권으로 출석할 수 없습니다.')
      await expect(notice).toContainText('출석은 저장되지 않았습니다.')
      await expect(page.getByRole('button', { name: '출석 저장', exact: true })).toHaveCount(0)
    }
    await page.route('**/api/kiosk/member-lookups?branchId=*', (route) => {
      const body: unknown = route.request().postDataJSON()
      const candidates =
        JSON.stringify(body) === JSON.stringify({ lastFour: '1001' })
          ? [candidate]
          : [candidate, otherCandidate]
      return route.fulfill({ json: { outcome: 'choose', candidates } })
    })
    await page.route('**/api/kiosk/member-selections?branchId=*', (route) => {
      const selection: KioskSelection = {
        ...RESULT,
        status,
        productName: status === 'none' ? null : RESULT.productName,
        endDate: status === 'none' ? null : RESULT.endDate,
        remainingDays: 0,
      }
      return route.fulfill({ json: selection })
    })
    await page.route('**/api/kiosk/check-ins?branchId=*', (route) => {
      requests.push(route.request().method())
      return route.abort('failed')
    })
    await page.goto('/kiosk/suwon')
    await expect(page.getByRole('heading', { name: '출석 · 회원권 확인' })).toBeVisible()
    expect(assets).toEqual([])
    expect(await audioCalls(page, 'resume')).toEqual([])
    await enterDigits(page, '1001')
    await expectUnavailable()
    await expectPlayback(page, [UNAVAILABLE_SOUND])
    await page.getByRole('button', { name: '다시 입력', exact: true }).click()
    await enterDigits(page, '1002')
    await expect(page.getByRole('heading', { name: '본인을 선택해주세요' })).toBeVisible()
    await expectPlayback(page, [UNAVAILABLE_SOUND])
    await page.getByRole('button', { name: '가상회원 선택' }).press('Enter')
    await expectUnavailable()
    await expectPlayback(page, [UNAVAILABLE_SOUND, UNAVAILABLE_SOUND])
    await expect(page.getByRole('button', { name: '다시 입력', exact: true })).toBeFocused()
    expect(requests).toEqual([])
    await expect.poll(() => [...assets].sort()).toEqual([CONFIRMED_SOUND, UNAVAILABLE_SOUND])
  })
}

for (const { code, message, audible, status = 409 } of [
  { code: 'MEMBERSHIP_EXPIRED', message: '회원권이 만료되어 출석할 수 없습니다', audible: true },
  { code: 'MEMBERSHIP_PAUSED', message: '휴회 중에는 출석할 수 없습니다', audible: true },
  {
    code: 'MEMBERSHIP_NOT_STARTED',
    message: '회원권 시작일 전에는 출석할 수 없습니다',
    audible: true,
  },
  {
    code: 'MEMBERSHIP_WEEKLY_LIMIT',
    message: '이번 주(월~일) 출석 한도에 도달했습니다.',
    audible: true,
  },
  {
    code: 'MEMBERSHIP_REFUNDED',
    message: '환불로 이용이 중지됐습니다.',
    audible: true,
  },
  {
    code: 'INVALID_INPUT',
    message: '출석이 저장되지 않았습니다. 관리자에게 확인해주세요.',
    audible: false,
  },
  {
    code: 'INVALID_INPUT',
    message: '출석이 저장되지 않았습니다. 관리자에게 확인해주세요.',
    audible: false,
    status: 400,
  },
  {
    code: 'MEMBERSHIP_EXPIRED',
    message: '회원권이 만료되어 출석할 수 없습니다',
    audible: false,
    status: 400,
  },
  { code: 'SELECTION_EXPIRED', message: '선택이 만료됐거나', audible: false },
  { code: 'ATTENDANCE_CHANGED', message: '저장 전에 이용 상태가 변경됐습니다', audible: false },
  {
    code: 'UNKNOWN_CONFLICT',
    message: '출석이 저장되지 않았습니다. 관리자에게 확인해주세요.',
    audible: false,
  },
  {
    code: 'DEVICE_UNAUTHORIZED',
    message: '기기 연결이 해제됐거나 만료',
    audible: false,
    status: 401,
  },
  { code: 'RATE_LIMITED', message: '요청이 너무 잦습니다', audible: false, status: 429 },
  {
    code: 'UNAVAILABLE',
    message: '출석 저장 결과를 확인하지 못했습니다',
    audible: false,
    status: 503,
  },
]) {
  test(`저장 거절 ${status} ${code}의 출석 화면과 재생 횟수를 확인한다`, async ({ page }) => {
    const requests: unknown[] = []
    await page.route('**/api/kiosk/check-ins?branchId=*', (route) => {
      expect(route.request().headers()[KIOSK_RECEIPT_TERMS_HEADER.toLowerCase()]).toBe('1')
      requests.push({
        key: route.request().headers()['idempotency-key'],
        body: route.request().postDataJSON(),
      })
      return route.fulfill({
        status,
        json: {
          code,
          ...(status === 409 && code.startsWith('MEMBERSHIP_') ? { member: RESULT } : {}),
        },
      })
    })
    await selectedKiosk(page)
    await expect.poll(() => audioCalls(page, 'decode')).toHaveLength(2)
    await expectPlayback(page, [])
    await page.getByRole('button', { name: '출석 저장', exact: true }).click()
    if (status === 401) {
      await expect(page.getByRole('alert')).toContainText(message)
    }
    if (status === 409 && code.startsWith('MEMBERSHIP_')) {
      const card = page.locator('.kiosk-result')
      await expect(card.getByRole('heading', { name: '가상회원님' })).toBeVisible()
      await expect(card).toContainText('출석은 저장되지 않았습니다.')
      await expect(card).toContainText(message)
    }
    if (
      code === 'SELECTION_EXPIRED' ||
      code === 'ATTENDANCE_CHANGED' ||
      (status === 400 && code === 'MEMBERSHIP_EXPIRED')
    )
      await expect(page.getByRole('heading', { name: '번호를 다시 입력해 주세요.' })).toBeVisible()
    if (code === 'INVALID_INPUT' || code === 'UNKNOWN_CONFLICT')
      await expect(page.getByRole('heading', { name: '출석은 저장되지 않았습니다.' })).toBeVisible()
    if (status === 429 || status === 503) {
      const retry = page.getByRole('button', { name: '출석 저장', exact: true })
      await expect(retry).toBeFocused()
      await expect(page.getByRole('alert')).toHaveCount(0)
      await retry.press('Enter')
      await expect(
        page.getByRole('heading', { name: '안내 데스크에서 출석을 확인해 주세요.' }),
      ).toBeVisible()
      expect(requests).toEqual([requests[0], requests[0]])
    }
    await expect(page.getByRole('heading', { name: '출석이 저장되었습니다.' })).toHaveCount(0)
    await expect(page.getByRole('heading', { name: '오늘 이미 출석했습니다.' })).toHaveCount(0)
    await expectPlayback(page, audible ? [UNAVAILABLE_SOUND] : [])
    expect(requests[0]).toEqual({ key: expect.any(String), body: { selectionToken: TOKEN_A } })
  })
}

for (const status of [400, 409]) {
  test(`#290 확정 거절 ${status}는 관리자 확인 안내와 처음으로 버튼을 표시한다`, async ({
    page,
  }) => {
    let requests = 0
    await page.route('**/api/kiosk/check-ins?branchId=*', (route) => {
      requests += 1
      return route.fulfill({ status, json: { code: 'UNRECOGNIZED' } })
    })
    await selectedKiosk(page)
    await page.getByRole('button', { name: '출석 저장', exact: true }).click()
    await expect(page.getByRole('heading', { name: '출석은 저장되지 않았습니다.' })).toBeVisible()
    await expect(page.getByText('안내 데스크에서 확인해 주세요.', { exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: '출석 저장', exact: true })).toHaveCount(0)
    const restart = page.getByRole('button', { name: '처음으로', exact: true })
    await expect(restart).toBeFocused()
    if (status === 400) await restart.press('Enter')
    if (status === 409) {
      await page.clock.fastForward(29_000)
      await page.keyboard.press('7')
      await page.keyboard.press('Backspace')
      await expect(restart).toBeFocused()
      await page.clock.fastForward(1_000)
    }
    await expect(page.getByRole('heading', { name: '출석 · 회원권 확인' })).toBeVisible()
    expect(requests).toBe(1)
  })
}

test('횟수권 0회 확정 거절은 같은 이용 불가 카드로 안내하고 두 가지 방식으로 초기화한다', async ({
  page,
}) => {
  const routes: Route[] = []
  await page.route('**/api/kiosk/check-ins?branchId=*', (route) => {
    routes.push(route)
  })
  await page.setViewportSize({ width: 390, height: 844 })
  await selectedKiosk(page, undefined, { ...RESULT, productName: '가상 5회권' })
  await expect.poll(() => audioCalls(page, 'decode')).toHaveLength(2)
  await expectPlayback(page, [])
  for (const [index, reset] of ['manual', 'idle'].entries()) {
    await page.getByRole('button', { name: '출석 저장', exact: true }).click()
    await expect(page.getByRole('heading', { name: '가상회원님', exact: true })).toBeVisible()
    await expect(page.getByRole('heading', { name: '가상회원님' })).toBeVisible()
    await expect(page.getByText(/가상 5회권/)).toBeVisible()
    await expect.poll(() => routes.length).toBe(index + 1)
    const request = routes[index]!.request()
    expect(request.headers()[KIOSK_RECEIPT_TERMS_HEADER.toLowerCase()]).toBe('1')
    expect(request.postDataJSON()).toEqual({ selectionToken: TOKEN_A })
    if (reset === 'idle') {
      expect(request.headers()['idempotency-key']).not.toBe(
        routes[0]!.request().headers()['idempotency-key'],
      )
      await routes[index]!.abort('failed')
      const retry = page.getByRole('button', { name: '출석 저장', exact: true })
      await expect(retry).toBeFocused()
      await expect(page.getByRole('heading', { name: '가상회원님' })).toBeVisible()
      await expectPlayback(page, [UNAVAILABLE_SOUND])
      await retry.press('Enter')
      await expect.poll(() => routes.length).toBe(3)
      const repeated = routes[2]!.request()
      expect(repeated.headers()['idempotency-key']).toBe(request.headers()['idempotency-key'])
      expect(repeated.postDataJSON()).toEqual(request.postDataJSON())
    }
    await routes.at(-1)!.fulfill({
      status: 409,
      json: {
        code: 'MEMBERSHIP_SESSIONS_EXHAUSTED',
        member: { ...RESULT, productName: '가상 5회권' },
      },
    })
    const result = page.locator('.kiosk-result')
    await expect(result.getByRole('heading', { name: '가상회원님', exact: true })).toBeVisible()
    await expect(result.locator('.kiosk-receipt-summary')).toContainText(/가상 5회권.*남은 0회/)
    const notice = result.locator('.kiosk-notice[role=status]')
    await expect(notice).toContainText('남은 횟수가 없어 출석할 수 없습니다.')
    await expect(notice).toContainText('출석은 저장되지 않았습니다.')
    await expect(notice).toContainText('관리자에게 확인해주세요.')
    await expect(notice.locator('p')).toHaveCount(3)
    await expect(page.getByRole('button', { name: '출석 저장', exact: true })).toHaveCount(0)
    await expectPlayback(
      page,
      Array.from({ length: index + 1 }, () => UNAVAILABLE_SOUND),
    )
    const input = result.getByRole('button', { name: '처음으로', exact: true })
    await expect(input).toBeFocused()
    if (reset === 'manual') await input.press('Enter')
    if (reset === 'idle') await page.clock.fastForward(30000)
    await expect(
      page.getByRole('heading', { name: '출석 · 회원권 확인', exact: true }),
    ).toBeVisible()
    await expect(page.getByRole('button', { name: '숫자 1', exact: true })).toBeFocused()
    await expect(page.getByText('가상회원님', { exact: true })).toHaveCount(0)
    await expect(page.getByLabel('4자리 중 0자리 입력됨')).toBeVisible()
    if (reset === 'manual') {
      await page.setViewportSize({ width: 768, height: 1024 })
      await selectTestMember(page)
      await expect(page.getByRole('heading', { name: '가상회원님', exact: true })).toBeVisible()
    }
  }
  expect(routes).toHaveLength(3)
})

test('수동 재확인에서 아직 확정하지 못했던 현재 출석을 한 번 안내한다', async ({ page }) => {
  const routes: Route[] = []
  await page.route('**/api/kiosk/check-ins?branchId=*', (route) => {
    routes.push(route)
  })
  await selectedKiosk(page)
  await expect.poll(() => audioCalls(page, 'decode')).toHaveLength(2)
  await page.getByRole('button', { name: '출석 저장', exact: true }).click()
  await expect.poll(() => routes.length).toBe(1)
  await routes[0]!.abort('failed')
  const retry = page.getByRole('button', { name: '출석 저장', exact: true })
  await expect(retry).toBeFocused()
  await expectPlayback(page, [])
  await retry.press('Enter')
  await expect.poll(() => routes.length).toBe(2)
  expect(routes[1]!.request().headers()['idempotency-key']).toBe(
    routes[0]!.request().headers()['idempotency-key'],
  )
  expect(routes[1]!.request().postDataJSON()).toEqual(routes[0]!.request().postDataJSON())
  await routes[1]!.fulfill({ json: SAVED, headers: FULL_NAME_HEADER })
  await expect(page.getByRole('heading', { name: '출석이 저장되었습니다' })).toBeVisible()
  await expect(page.getByText('가상회원님 · 09:00:00')).toBeVisible()
  await expect(page.getByRole('button', { name: '처음으로' })).toBeFocused()
  await expectPlayback(page, [CONFIRMED_SOUND])
})

for (const mode of [
  'load fails',
  'decode fails',
  'resume fails',
  'start fails',
] satisfies AudioStubMode[]) {
  test(`오디오 실패(${mode})에도 출석 요청·최초 시각·초점과 초기화를 유지한다`, async ({
    page,
  }) => {
    const pageErrors: Error[] = []
    page.on('pageerror', (error) => pageErrors.push(error))
    const requests: unknown[] = []
    await page.route('**/api/kiosk/check-ins?branchId=*', (route) => {
      expect(route.request().headers()['idempotency-key']).toMatch(/^[a-f0-9-]{36}$/)
      requests.push(route.request().postDataJSON())
      return route.fulfill({ json: SAVED, headers: FULL_NAME_HEADER })
    })
    const assets = await selectedKiosk(page, mode)
    await expect.poll(() => assets).toContain(CONFIRMED_SOUND)
    if (mode !== 'load fails')
      await expect.poll(() => audioCalls(page, 'decode')).toContain(CONFIRMED_SOUND)
    await expect(page.getByRole('button', { name: '출석 저장', exact: true })).toBeFocused()
    await page.getByRole('button', { name: '출석 저장', exact: true }).click()
    await expect(page.getByRole('heading', { name: '출석이 저장되었습니다' })).toBeVisible()
    await expect(page.getByText('가상회원님 · 09:00:00')).toBeVisible()
    await expect(page.getByRole('button', { name: '처음으로' })).toBeFocused()
    const expected = mode === 'start fails' ? [CONFIRMED_SOUND] : []
    expect(await audioCalls(page, 'resume')).toEqual(['gesture', 'gesture', 'gesture'])
    await expectPlayback(page, expected)
    await page.clock.fastForward(5000)
    await expect(page.locator('.digit-slots')).toHaveAttribute(
      'aria-label',
      '4자리 중 0자리 입력됨',
    )
    await expectPlayback(page, expected)
    expect(requests).toEqual([{ selectionToken: TOKEN_A }])
    expect(pageErrors).toEqual([])
  })
}

test('5초 초기화 뒤 완료된 디코드는 이전 출석의 차임을 재생하지 않는다', async ({ page }) => {
  await page.route('**/api/kiosk/check-ins?branchId=*', (route) =>
    route.fulfill({ json: SAVED, headers: FULL_NAME_HEADER }),
  )
  await selectedKiosk(page, 'decode waits')
  await expect.poll(() => audioCalls(page, 'decode')).toHaveLength(2)
  await page.getByRole('button', { name: '출석 저장', exact: true }).click()
  await expect(page.getByRole('heading', { name: '출석이 저장되었습니다' })).toBeVisible()
  await expectPlayback(page, [])
  await page.clock.fastForward(5000)
  await expect(page.locator('.digit-slots')).toHaveAttribute('aria-label', '4자리 중 0자리 입력됨')
  await page.evaluate(() => window.dispatchEvent(new Event('kiosk-test-decoder-ready')))
  await expect.poll(() => audioCalls(page, 'decoded')).toHaveLength(2)
  await expectPlayback(page, [])
  await selectTestMember(page)
  await page.getByRole('button', { name: '출석 저장', exact: true }).click()
  await expect(page.getByRole('heading', { name: '출석이 저장되었습니다' })).toBeVisible()
  await expectPlayback(page, [CONFIRMED_SOUND])
})

test.describe('다음 회원 입력에서 이전 회원권 거절음 취소', () => {
  test.use({ hasTouch: true })

  for (const input of ['터치', '키보드']) {
    test(`${input}로 첫 자리를 입력한 뒤 디코드된 이전 거절음은 재생하지 않는다`, async ({
      page,
    }) => {
      await page.route('**/api/kiosk/check-ins?branchId=*', (route) =>
        route.fulfill({ status: 409, json: { code: 'MEMBERSHIP_EXPIRED', member: RESULT } }),
      )
      await selectedKiosk(page, 'decode waits')
      await expect.poll(() => audioCalls(page, 'decode')).toHaveLength(2)
      await page.getByRole('button', { name: '출석 저장', exact: true }).click()
      await expect(
        page.getByText('회원권이 만료되어 출석할 수 없습니다.', { exact: true }),
      ).toBeVisible()
      const restart = page.getByRole('button', { name: '다시 입력', exact: true })
      if (input === '터치') await restart.tap()
      if (input === '키보드') await restart.press('Enter')
      await expect(page.locator('.digit-slots')).toHaveAttribute(
        'aria-label',
        '4자리 중 0자리 입력됨',
      )
      await expectPlayback(page, [])
      if (input === '터치') await page.getByRole('button', { name: '숫자 0', exact: true }).tap()
      if (input === '키보드') await page.keyboard.press('1')
      await expect(page.locator('.digit-slots')).toHaveAttribute(
        'aria-label',
        '4자리 중 1자리 입력됨',
      )
      await page.evaluate(() => window.dispatchEvent(new Event('kiosk-test-decoder-ready')))
      await expect.poll(() => audioCalls(page, 'decoded')).toHaveLength(2)
      await expectPlayback(page, [])
    })
  }
})

test('같은 문서의 지점 전환 뒤 완료된 디코드는 이전 지점의 차임을 재생하지 않는다', async ({
  page,
}) => {
  await connectedKiosk(page, 'decode waits')
  await page.route('**/api/kiosk/member-lookups?branchId=*', (route) =>
    route.fulfill({
      json: {
        outcome: 'choose',
        candidates: [{ displayName: RESULT.displayName, selectionToken: TOKEN_A }],
      },
    }),
  )
  await page.route('**/api/kiosk/member-selections?branchId=*', (route) =>
    route.fulfill({ json: RESULT }),
  )
  await page.route('**/api/kiosk/check-ins?branchId=*', (route) =>
    route.fulfill({ json: SAVED, headers: FULL_NAME_HEADER }),
  )
  await page.goto('/kiosk')
  await expectKioskSurface(page)
  await page.getByRole('link', { name: '수원점', exact: true }).click()
  await enterDigits(page, '1001')
  await expect.poll(() => audioCalls(page, 'decode')).toHaveLength(2)
  const pauseTime = await page.evaluate(() => Date.now() + 1000)
  await page.clock.pauseAt(pauseTime)
  await expect(page.getByRole('heading', { name: '출석이 저장되었습니다' })).toBeVisible()
  await expectPlayback(page, [])
  await page.goBack()
  await expect(page.getByRole('heading', { name: '이용 지점을 선택해주세요' })).toBeVisible()
  await page.getByRole('link', { name: '광주점', exact: true }).click()
  await expect(page.getByRole('heading', { name: '광주점 태블릿 연결' })).toBeVisible()
  await page.evaluate(() => window.dispatchEvent(new Event('kiosk-test-decoder-ready')))
  await expect.poll(() => audioCalls(page, 'decoded')).toHaveLength(2)
  expect(await audioCalls(page, 'resume')).toEqual(['gesture', 'gesture'])
  await expectPlayback(page, [])
})

test('지점 선택에서 설정 확인과 기기 연결 대기까지 페이지와 카드 색상을 유지한다', async ({
  page,
}) => {
  let releaseConfiguration: () => void = () => undefined
  const pendingConfiguration = new Promise<void>((resolve) => {
    releaseConfiguration = resolve
  })
  const connections: Route[] = []
  await page.route('**/api/admin/auth/config', async (route) => {
    await pendingConfiguration
    await route.fulfill({
      json: {
        enabled: true,
        configured: true,
        previewEnabled: false,
        clientId: 'synthetic-client',
      },
    })
  })
  await page.route('**/api/kiosk/session?branchId=*', (route) => {
    if (route.request().method() === 'GET')
      return route.fulfill({ status: 401, json: { code: 'DEVICE_UNAUTHORIZED' } })
    connections.push(route)
  })
  await page.goto('/kiosk')
  await expectKioskSurface(page)
  const entryMark = page.locator('.brand-mark')
  await expect(entryMark).toHaveCount(0)
  const configurationRequest = page.waitForRequest(
    (request) =>
      request.method() === 'GET' && new URL(request.url()).pathname === '/api/admin/auth/config',
  )
  try {
    await Promise.all([
      configurationRequest,
      page.getByRole('link', { name: '수원점', exact: true }).click(),
    ])
    await expect(page.getByText('기기 설정을 확인하는 중입니다.')).toBeVisible()
    await expectKioskSurface(page)
    await expect(entryMark).toHaveCount(0)
  } finally {
    releaseConfiguration()
  }
  const code = page.getByLabel('태블릿 연결 코드')
  await expect(code).toBeFocused()
  await expect(page.getByText('관리자 화면으로 돌아가기', { exact: true })).toHaveCount(0)
  await expectKioskRing(code, 'rgb(82, 82, 91)')
  await expectKioskSurface(page)
  await expect(entryMark).toHaveCount(0)
  await code.fill(TOKEN_A)
  const connect = page.getByRole('button', { name: '기기 연결', exact: true })
  await connect.click()
  await expect.poll(() => connections.length).toBe(1)
  await expect(connect).toBeDisabled()
  await expectKioskSurface(page)
  await connections[0]!.fulfill({ status: 401, json: { code: 'DEVICE_UNAUTHORIZED' } })
  await expect(code).toBeEnabled()
  await expect(page.getByRole('alert')).toContainText('코드·지점·만료 상태를 확인')
  await expectKioskSurface(page)
  await page.goto('/kiosk/unknown')
  await expect(page.getByRole('heading', { name: '페이지를 찾을 수 없습니다' })).toBeVisible()
  await expect(page.locator('[data-kiosk-surface]')).toHaveCount(0)
})

test('가상 미리보기는 회원권 이용 불가를 표시해도 오디오를 준비하거나 재생하지 않는다', async ({
  page,
}) => {
  const assets = await observeKioskSounds(page)
  const writes: string[] = []
  page.on('request', (request) => {
    if (request.url().includes('/api/kiosk/check-ins')) writes.push(request.url())
  })
  await page.goto('/kiosk/suwon')
  await expectKioskSurface(page)
  const brand = page.getByRole('link', { name: 'MAT · 수원점', exact: true })
  await expect(brand).toHaveAttribute('href', '/admin/suwon')
  await expect(brand.locator('img')).toHaveAttribute('alt', '')
  await expect(brand.locator('img')).toHaveAttribute('src', '/mat-brand.png')
  await expect(page.getByText('화면 미리보기', { exact: true })).toBeVisible()
  await enterDigits(page, '1007')
  await expect(page.getByText('환불 · 이용 중지', { exact: true })).toBeVisible()
  await expect(page.getByText('조회 미리보기입니다. 출석 기록은 저장되지 않습니다.')).toBeVisible()
  await expectKioskSurface(page)
  await expectPlayback(page, [])
  expect(await audioCalls(page, 'resume')).toEqual([])
  expect(assets).toEqual([])
  expect(writes).toHaveLength(0)
  await page.getByRole('button', { name: '다시 입력', exact: true }).click()
  await expect(page.locator('.digit-slots')).toHaveAttribute('aria-label', '4자리 중 0자리 입력됨')
})

async function expectKioskContentInViewport(container: Locator) {
  await expect(container).toBeInViewport({ ratio: 0.999 })
  for (const control of await container.getByRole('button').all()) {
    await expect(control).toBeInViewport({ ratio: 0.999 })
  }
  const dimensions = await container.evaluate(() => ({
    width: document.documentElement.scrollWidth,
    height: document.documentElement.scrollHeight,
    viewportWidth: window.innerWidth,
    viewportHeight: window.innerHeight,
  }))
  expect(dimensions.width).toBe(dimensions.viewportWidth)
  expect(dimensions.height).toBe(dimensions.viewportHeight)
}

test.describe('#374 키오스크 카드 비율', () => {
  test.describe('세로 터치 화면', () => {
    test.use({ hasTouch: true, isMobile: true })

    for (const viewport of [
      { width: 800, height: 1200 },
      { width: 390, height: 844 },
    ]) {
      test(`${viewport.width}px에서 카드와 내부 요소가 같은 비율로 확대된다`, async ({
        page,
      }, testInfo) => {
        await page.setViewportSize(viewport)
        await connectedKiosk(page)
        await page.goto('/kiosk/suwon')
        const card = page.locator('.kiosk-card')
        await expect(page.getByRole('heading', { name: '출석 · 회원권 확인' })).toBeVisible()
        await page.evaluate(() => document.fonts.ready)

        const readGeometry = () =>
          card.evaluate((element) => {
            const cardBounds = element.getBoundingClientRect()
            const cardWidth = Number.parseFloat(getComputedStyle(element).width)
            const cardHeight = Number.parseFloat(getComputedStyle(element).height)
            const components = Array.from(
              element.querySelectorAll(
                'h1, .digit-slots, .keypad, .keypad button, .kiosk-submit, .kiosk-guidance',
              ),
              (part) => {
                const bounds = part.getBoundingClientRect()
                const layout = getComputedStyle(part)
                return {
                  horizontalScale: bounds.width / Number.parseFloat(layout.width),
                  verticalScale: bounds.height / Number.parseFloat(layout.height),
                }
              },
            )
            const viewportHeight = window.visualViewport?.height ?? window.innerHeight
            return {
              cardHeight,
              horizontalScale: cardBounds.width / cardWidth,
              verticalScale: cardBounds.height / cardHeight,
              maximumScale: Math.min(
                (window.innerWidth - 16) / cardWidth,
                (viewportHeight - 16) / cardHeight,
              ),
              minimumEdge: Math.min(
                cardBounds.left,
                cardBounds.top,
                window.innerWidth - cardBounds.right,
                viewportHeight - cardBounds.bottom,
              ),
              components,
            }
          })
        await expect.poll(async () => (await readGeometry()).horizontalScale).toBeGreaterThan(1)
        const geometry = await readGeometry()
        expect(geometry.minimumEdge).toBeGreaterThanOrEqual(7)
        expect(geometry.horizontalScale).toBeCloseTo(geometry.maximumScale, 2)
        expect(geometry.verticalScale).toBeCloseTo(geometry.horizontalScale, 2)
        for (const part of geometry.components) {
          expect(part.horizontalScale).toBeCloseTo(geometry.horizontalScale, 2)
          expect(part.verticalScale).toBeCloseTo(geometry.horizontalScale, 2)
        }
        expect(
          await page.evaluate(() => [
            document.documentElement.scrollWidth,
            document.documentElement.scrollHeight,
          ]),
        ).toEqual([viewport.width, viewport.height])
        await page.screenshot({ path: testInfo.outputPath('portrait.png') })

        const key = page.getByRole('button', { name: '숫자 1', exact: true })
        await key.tap()
        const digits = page.locator('.digit-slots')
        await expect(digits).toHaveAttribute('aria-label', '4자리 중 1자리 입력됨')
        if (viewport.width !== 390) return

        // 카드보다 24px 높은 화면에서는 확대와 문서의 여백 기준이 일치해야 한다.
        await page.setViewportSize({
          width: viewport.width,
          height: Math.ceil(geometry.cardHeight) + 24,
        })
        await expect.poll(async () => (await readGeometry()).horizontalScale).toBeGreaterThan(1)
        await expectKioskContentInViewport(card)

        await page.setViewportSize({ width: viewport.width, height: 560 })
        await expect(digits).toHaveAttribute('aria-label', '4자리 중 1자리 입력됨')
        await expect.poll(async () => (await readGeometry()).horizontalScale).toBeCloseTo(1, 2)
        const guidance = card.locator('.kiosk-guidance')
        await guidance.scrollIntoViewIfNeeded()
        await expect(guidance).toBeInViewport()
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(viewport.width)
        await page.setViewportSize(viewport)
        await expectKioskContentInViewport(card)
        await expect(digits).toHaveAttribute('aria-label', '4자리 중 1자리 입력됨')
      })

      test(`${viewport.width}px에서 후보·저장·재확인·출석 제한·점검 화면이 모두 보인다`, async ({
        page,
      }, testInfo) => {
        await page.setViewportSize(viewport)
        await connectedKiosk(page)
        await page.clock.pauseAt(new Date('2026-10-07T14:54:50Z'))
        const releaseClock = await holdKioskClockResponse(page, '2026-10-07T14:54:50.000Z')
        let serviceState = 'open'
        await page.route('**/api/runtime/maintenance', (route) =>
          route.fulfill({ json: { state: serviceState } }),
        )
        const lookup: KioskLookup = {
          outcome: 'choose',
          candidates: [
            { displayName: RESULT.displayName, selectionToken: TOKEN_A },
            { displayName: '가상가족', selectionToken: TOKEN_B },
          ],
        }
        await page.route('**/api/kiosk/member-lookups?branchId=*', (route) =>
          route.fulfill({ json: lookup }),
        )
        await page.route('**/api/kiosk/member-selections?branchId=*', (route) =>
          route.fulfill({ json: RESULT }),
        )
        const requests: Route[] = []
        await page.route('**/api/kiosk/check-ins?branchId=*', (route) => {
          requests.push(route)
        })
        await page.goto('/kiosk/suwon')
        await releaseClock.deliver(100)
        const card = page.locator('.kiosk-card')
        const capture = async (name: string) => {
          await expectKioskContentInViewport(card)
          await page.screenshot({ path: testInfo.outputPath(name + '.png') })
        }
        await enterDigits(page, '1001')
        const candidate = page.getByRole('button', { name: RESULT.displayName + ' 선택' })
        await expect(candidate).toBeVisible()
        await capture('candidates')
        await candidate.tap()

        const save = page.getByRole('button', { name: '출석 저장', exact: true })
        await save.tap()
        await expect.poll(() => requests.length).toBe(1)
        await expect(page.getByRole('button', { name: '저장 중…' })).toBeDisabled()
        await capture('saving')
        await requests[0]!.abort('failed')
        await expect(save).toBeEnabled()
        await capture('retry')
        await save.tap()
        await expect.poll(() => requests.length).toBe(2)
        await requests[1]!.fulfill({ json: SAVED, headers: FULL_NAME_HEADER })
        await expect(page.getByRole('heading', { name: '출석이 저장되었습니다.' })).toBeVisible()
        await capture('receipt')

        await page.clock.fastForward(10_000)
        await expect(
          page.getByRole('heading', { name: '밤 12시부터 출석할 수 있습니다.' }),
        ).toBeVisible()
        await capture('cutoff')

        serviceState = 'maintenance'
        await page.clock.fastForward(15_000)
        await expect(page.getByRole('heading', { name: '서비스 점검 중입니다.' })).toBeVisible()
        await expectKioskContentInViewport(page.locator('.service-interruption-panel'))
        await page.screenshot({ path: testInfo.outputPath('maintenance.png') })
      })
    }
  })

  test('데스크톱의 큰 창과 좁은 세로 창에서 기존 카드 크기를 유지한다', async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await connectedKiosk(page)
    await page.goto('/kiosk/suwon')
    await expect(page.getByRole('heading', { name: '출석 · 회원권 확인' })).toBeVisible()
    const card = page.locator('.kiosk-card')
    for (const width of [1440, 820]) {
      await page.setViewportSize({ width, height: 900 })
      await expect(card).toHaveCSS('transform', 'none')
      const bounds = await card.boundingBox()
      expect(bounds?.width).toBe(500)
      expect(bounds?.x).toBe((width - 500) / 2)
    }
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.screenshot({ path: testInfo.outputPath('desktop.png') })
  })
})

test.describe('태블릿 터치 에뮬레이션', () => {
  test.use({ hasTouch: true })
  for (const viewport of [
    { width: 768, height: 1024 },
    { width: 1024, height: 768 },
    { width: 800, height: 1280 },
    { width: 1280, height: 800 },
  ]) {
    test(`${viewport.width}×${viewport.height} 입력·선택·저장·초기화와 방향 전환`, async ({
      page,
    }, testInfo) => {
      await page.setViewportSize(viewport)
      await connectedKiosk(page)
      const requests: Route[] = []
      await page.route('**/api/kiosk/member-lookups?branchId=*', (route) =>
        route.fulfill({
          json: {
            outcome: 'choose',
            candidates: [
              { displayName: RESULT.displayName, selectionToken: TOKEN_A },
              { displayName: '가상가족', selectionToken: TOKEN_B },
            ],
          },
        }),
      )
      await page.route('**/api/kiosk/member-selections?branchId=*', (route) =>
        route.fulfill({ json: RESULT }),
      )
      await page.route('**/api/kiosk/check-ins?branchId=*', (route) => {
        requests.push(route)
      })
      const assertLayout = async () => {
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
        ).toBe(true)
        const buttons = page.locator('.kiosk-card button')
        expect(await buttons.count()).toBeGreaterThan(0)
        for (const button of await buttons.all()) {
          const bounds = await button.boundingBox()
          expect(bounds).not.toBeNull()
          expect(bounds!.height).toBeGreaterThanOrEqual(48)
          expect(bounds!.width).toBeGreaterThanOrEqual(48)
        }
      }
      await page.goto('/kiosk/suwon')
      await expect(page.getByRole('button', { name: '숫자 1', exact: true })).toBeVisible()
      await assertLayout()
      const confirmBounds = await page
        .getByRole('button', { name: '회원 확인', exact: true })
        .boundingBox()
      expect(confirmBounds).not.toBeNull()
      expect(confirmBounds!.y + confirmBounds!.height).toBeLessThanOrEqual(viewport.height)
      await page.screenshot({ path: testInfo.outputPath('keypad.png'), fullPage: true })
      await page.getByRole('button', { name: '숫자 1', exact: true }).tap()
      await page.clock.fastForward(30000)
      await expect(page.locator('.digit-slots')).toHaveAttribute(
        'aria-label',
        '4자리 중 0자리 입력됨',
      )
      for (const digit of '1001')
        await page.getByRole('button', { name: `숫자 ${digit}`, exact: true }).tap()
      await page.getByRole('button', { name: '회원 확인', exact: true }).tap()
      await expect(page.getByRole('heading', { name: '본인을 선택해주세요' })).toBeVisible()
      await assertLayout()
      await page.getByRole('button', { name: '가상회원 선택' }).tap()
      await expect(page.getByRole('button', { name: '출석 저장', exact: true })).toBeVisible()
      await page.setViewportSize({ width: viewport.height, height: viewport.width })
      await assertLayout()
      await page.getByRole('button', { name: '출석 저장', exact: true }).tap()
      await expect.poll(() => requests.length).toBe(1)
      await expect(page.getByRole('button', { name: '저장 중…' })).toBeDisabled()
      await assertLayout()
      // 비활성 버튼의 추가 터치는 저장 요청을 늘리지 않는다.
      await page.getByRole('button', { name: '저장 중…' }).dispatchEvent('click')
      expect(requests).toHaveLength(1)
      await requests[0]!.fulfill({ json: SAVED })
      await expect(
        page.getByRole('heading', { name: '출석이 저장되었습니다.', exact: true }),
      ).toBeVisible()
      await assertLayout()
      await page.screenshot({ path: testInfo.outputPath('confirmed.png'), fullPage: true })
      await page.clock.fastForward(5000)
      await expect(page.getByText('가상회원님')).toHaveCount(0)
      await expect(page.locator('.digit-slots')).toHaveAttribute(
        'aria-label',
        '4자리 중 0자리 입력됨',
      )
      expect(
        await page.evaluate(() => ({ local: { ...localStorage }, session: { ...sessionStorage } })),
      ).toEqual({ local: {}, session: {} })
    })
  }
})

for (const viewport of [
  { width: 320, height: 568 },
  { width: 390, height: 844 },
  { width: 768, height: 1024 },
]) {
  test(`${viewport.width}px 키오스크는 단계마다 다음 동작에만 초점과 링을 표시한다`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport)
    await connectedKiosk(page)
    const fullName = '가상*아주긴회원이름을사용한태블릿표시검증'
    await page.route('**/api/kiosk/member-lookups?branchId=*', (route) =>
      route.fulfill({
        json: {
          outcome: 'choose',
          candidates: [
            { displayName: fullName, selectionToken: TOKEN_A },
            { displayName: '가상가족', selectionToken: TOKEN_B },
          ],
        },
      }),
    )
    await page.route('**/api/kiosk/member-selections?branchId=*', (route) =>
      route.fulfill({ json: { ...RESULT, displayName: fullName } }),
    )
    await page.route('**/api/kiosk/check-ins?branchId=*', (route) =>
      route.fulfill({ json: { ...SAVED, displayName: fullName }, headers: FULL_NAME_HEADER }),
    )
    await page.goto('/kiosk/suwon')
    await enterDigits(page, '1001')
    const kiosk = page.getByRole('region', { name: '등록 기기 회원 조회' })
    const status = kiosk.locator('.sr-only[role=status]')
    const first = kiosk.getByRole('button', { name: `${fullName} 선택`, exact: true })
    await expect(status).toHaveCount(1)
    await expect(status).toHaveText('본인을 선택해주세요')
    await expect(first).toBeFocused()
    await expectKioskRing(first)
    await expect(first).toHaveCSS('border-color', 'rgb(0, 102, 255)')
    const candidateColors = await first.evaluate((element) => ({
      foreground: getComputedStyle(element).color,
      background: getComputedStyle(element).backgroundColor,
      border: getComputedStyle(element).borderColor,
    }))
    expect(candidateColors.foreground).toBe('rgb(0, 94, 235)')
    expect(candidateColors.background).toBe('rgb(242, 247, 255)')
    await expect(first.locator('span').last()).toHaveCSS('color', 'rgb(0, 94, 235)')
    expect(candidateColors.border).toBe('rgb(0, 102, 255)')
    expect(
      contrastRatio(candidateColors.foreground, candidateColors.background),
    ).toBeGreaterThanOrEqual(4.5)
    await page.keyboard.press('Tab')
    await expectKioskRing(kiosk.getByRole('button', { name: '가상가족 선택' }))
    await page.keyboard.press('Shift+Tab')
    await expect(first).toBeFocused()
    await page.keyboard.press('Enter')
    const save = kiosk.getByRole('button', { name: '출석 저장', exact: true })
    const reset = kiosk.getByRole('button', { name: '다시 입력', exact: true })
    await expect(save).toBeFocused()
    await expectKioskRing(save)
    await expect(status).toHaveText('회원권 조회 결과')
    await expect(kiosk.getByText('회원권 세부 정보', { exact: true })).toHaveCount(0)
    await expect(kiosk.getByRole('heading', { name: `${fullName}님` })).toBeVisible()
    await page.keyboard.press('Tab')
    await expect(reset).toBeFocused()
    await page.keyboard.press('Shift+Tab')
    await expect(save).toBeFocused()
    await page.keyboard.press('Enter')
    const home = kiosk.getByRole('button', { name: '처음으로', exact: true })
    await expect(kiosk.getByRole('heading', { name: '출석이 저장되었습니다' })).toBeVisible()
    await expect(home).toBeFocused()
    await expectKioskRing(home)
    await expect(status).toHaveText('출석이 저장되었습니다.')
    await expect(kiosk.getByText(`${fullName}님 · 09:00:00`)).toBeVisible()
    await expect(status).not.toContainText(fullName)
    await expect(kiosk.getByText('출석 세부 정보', { exact: true })).toHaveCount(0)
    await page.keyboard.press('Tab')
    await expect(home).not.toBeFocused()
    await page.keyboard.press('Shift+Tab')
    await expect(home).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(kiosk.getByRole('button', { name: '숫자 1', exact: true })).toBeFocused()
    await expect(kiosk.getByText(fullName, { exact: false })).toHaveCount(0)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(viewport.width)
  })
}

test('기기 연결 필요·해제·지점 이동에서 단계 초점과 회원 정보가 서로 섞이지 않는다', async ({
  page,
}) => {
  await connectedKiosk(page)
  await page.route('**/api/kiosk/session?branchId=*', (route) => {
    if (route.request().method() === 'GET')
      return route.fulfill({ status: 401, json: { code: 'DEVICE_UNAUTHORIZED' } })
    return route.fulfill({
      json: {
        id: 'test-device',
        branchId: 'rouge-suwon',
        name: '테스트 기기',
        version: 2,
        expiresAt: '2027-01-01T00:00:00.000Z',
      },
    })
  })
  await page.route('**/api/kiosk/member-lookups?branchId=*', (route) =>
    route.fulfill({ status: 401, json: { code: 'DEVICE_UNAUTHORIZED' } }),
  )
  await page.goto('/kiosk/suwon')
  const code = page.getByLabel('태블릿 연결 코드')
  await expect(code).toBeFocused()
  await expectKioskSurface(page)
  await page.keyboard.press('Tab')
  await expect(page.getByRole('button', { name: '기기 연결', exact: true })).toBeFocused()
  await page.keyboard.press('Shift+Tab')
  await expect(code).toBeFocused()
  await code.fill(TOKEN_A)
  await page.getByRole('button', { name: '기기 연결', exact: true }).click()
  const firstNumber = page.getByRole('button', { name: '숫자 1', exact: true })
  await expect(firstNumber).toBeFocused()
  await enterDigits(page, '1001')
  await expect(code).toBeFocused()
  await expect(page.getByRole('alert')).toContainText('기기 연결이 해제')
  await expectKioskSurface(page)
  await page.goto('/kiosk/gwangju')
  await expect(page.getByRole('heading', { name: /광주.*태블릿 연결/ })).toBeVisible()
  await expect(code).toBeFocused()
  await expect(firstNumber).toHaveCount(0)
})

for (const mode of ['registered', 'preview'] as const) {
  test(`${mode} 키오스크 입력 피드백은 네 자리만으로 조회하거나 저장하지 않는다`, async ({
    page,
  }) => {
    if (mode === 'registered') await connectedKiosk(page)
    await page.setViewportSize({ width: 320, height: 568 })
    const requests: string[] = []
    page.on('request', (request) => {
      if (
        /\/api\/kiosk\/(member-lookups|member-selections|check-ins)|\/api\/preview\/branches\/[^/]+\/kiosk/.test(
          request.url(),
        )
      )
        requests.push(request.url())
    })
    await page.goto('/kiosk/suwon')
    const clear = page.getByRole('button', { name: '전체 삭제', exact: true })
    for (const viewport of [
      { width: 390, height: 760 },
      { width: 1024, height: 768 },
    ]) {
      await page.setViewportSize(viewport)
      const digit = page.getByRole('button', { name: '숫자 1', exact: true })
      await expect(digit).toHaveCSS('font-size', '28px')
      await expect(digit).toHaveCSS('font-weight', '600')
      await expect(clear).toHaveCSS('font-size', '14px')
      await expect(page.getByRole('button', { name: '마지막 숫자 지우기', exact: true })).toHaveCSS(
        'font-size',
        '14px',
      )
    }
    await page.setViewportSize({ width: 320, height: 568 })
    if (mode === 'preview') await expect(clear).toBeDisabled()
    await expect(clear).toHaveCSS('background-color', 'rgb(255, 246, 235)')
    await expect(clear).toHaveCSS('color', 'rgb(133, 84, 0)')
    for (const button of [
      clear,
      page.getByRole('button', { name: '마지막 숫자 지우기', exact: true }),
    ]) {
      const layout = await button.evaluate((element) => {
        const bounds = element.getBoundingClientRect()
        const icon = element.querySelector('svg')
        if (!icon) throw new Error('삭제 아이콘 확인 실패')
        const range = document.createRange()
        const text = Array.from(element.childNodes).find(
          (node) => node.nodeType === Node.TEXT_NODE && node.textContent?.trim(),
        )
        if (!text) throw new Error('삭제 레이블 확인 실패')
        range.selectNodeContents(text)
        const label = range.getBoundingClientRect()
        const glyph = icon.getBoundingClientRect()
        return {
          direction: getComputedStyle(element).flexDirection,
          width: bounds.width,
          height: bounds.height,
          fits: [label, glyph].every(
            (part) =>
              part.left >= bounds.left &&
              part.right <= bounds.right &&
              part.top >= bounds.top &&
              part.bottom <= bounds.bottom,
          ),
        }
      })
      expect(layout.direction).toBe('row')
      expect(layout.width).toBeGreaterThanOrEqual(48)
      expect(layout.height).toBeGreaterThanOrEqual(48)
      expect(layout.fits).toBe(true)
    }
    const submit = page.getByRole('button', { name: '회원 확인', exact: true })
    await expect(submit).toBeDisabled()
    await expect(submit).toHaveCSS('background-color', 'rgb(228, 228, 231)')
    await expect(submit).toHaveCSS('color', 'rgb(82, 82, 91)')
    const disabledColors = await submit.evaluate((element) => ({
      foreground: getComputedStyle(element).color,
      background: getComputedStyle(element).backgroundColor,
    }))
    expect(
      contrastRatio(disabledColors.foreground, disabledColors.background),
    ).toBeGreaterThanOrEqual(4.5)
    const emptySlot = page.locator('.digit-slots span').first()
    const emptyColors = await emptySlot.evaluate((element) => ({
      border: getComputedStyle(element).borderColor,
      background: getComputedStyle(element).backgroundColor,
    }))
    expect(emptyColors.background).toBe('rgb(244, 244, 245)')
    expect(contrastRatio(emptyColors.border, emptyColors.background)).toBeGreaterThanOrEqual(3)
    for (const digit of '123') {
      await page.getByRole('button', { name: `숫자 ${digit}`, exact: true }).click()
      await expect(submit).toBeDisabled()
      await expect(submit).toHaveCSS('background-color', 'rgb(228, 228, 231)')
      await expect(page.getByRole('button', { name: `숫자 ${digit}`, exact: true })).toHaveCSS(
        'background-color',
        'rgb(242, 247, 255)',
      )
    }
    await page.getByRole('button', { name: '숫자 4', exact: true }).click()
    await expect(submit).toBeEnabled()
    await expect(submit).toHaveCSS('background-color', 'rgb(0, 94, 235)')
    const fourth = page.getByRole('button', { name: '숫자 4', exact: true })
    await expect(fourth).toBeDisabled()
    await expect(fourth).toHaveAttribute('data-last-digit', 'true')
    await expect(fourth).toHaveCSS('border-color', 'rgb(0, 94, 235)')
    await expect(fourth).toHaveCSS('background-color', 'rgb(242, 247, 255)')
    await expect(page.locator('.digit-slots .filled')).toHaveCount(4)
    const filledColors = await page
      .locator('.digit-slots .filled')
      .first()
      .evaluate((element) => ({
        border: getComputedStyle(element).borderColor,
        background: getComputedStyle(element).backgroundColor,
      }))
    expect(filledColors.background).toBe('rgb(242, 247, 255)')
    expect(contrastRatio(filledColors.border, filledColors.background)).toBeGreaterThanOrEqual(3)
    expect(requests).toEqual([])
    await page.getByRole('button', { name: '마지막 숫자 지우기', exact: true }).click()
    await expect(submit).toBeDisabled()
    await expect(submit).toHaveCSS('background-color', 'rgb(228, 228, 231)')
    await expect(page.locator('[data-last-digit]')).toHaveCount(0)
    await page.getByRole('button', { name: '전체 삭제', exact: true }).click()
    await expect(page.locator('[data-last-digit]')).toHaveCount(0)
    await expect(page.locator('.digit-slots .filled')).toHaveCount(0)
    expect(requests).toEqual([])
    let releaseLookup = () => {}
    const pendingLookup = new Promise<void>((resolve) => {
      releaseLookup = resolve
    })
    const endpoint =
      mode === 'registered'
        ? '**/api/kiosk/member-lookups?branchId=*'
        : '**/api/preview/branches/*/kiosk'
    await page.route(endpoint, async (route) => {
      await pendingLookup
      await route.fulfill({
        json: mode === 'registered' ? { outcome: 'not_found', candidates: [] } : [],
      })
    })
    for (const digit of '1234') await page.keyboard.press(digit)
    await expect(fourth).toHaveAttribute('data-last-digit', 'true')
    expect(requests).toEqual([])
    try {
      await submit.click()
      const loading = page.getByRole('button', { name: '확인 중…', exact: true })
      await expect(loading).toBeDisabled()
      await expect(loading).toHaveCSS('background-color', 'rgb(228, 228, 231)')
      await expect(loading).toHaveCSS('color', 'rgb(82, 82, 91)')
      const loadingColors = await loading.evaluate((element) => ({
        foreground: getComputedStyle(element).color,
        background: getComputedStyle(element).backgroundColor,
      }))
      expect(
        contrastRatio(loadingColors.foreground, loadingColors.background),
      ).toBeGreaterThanOrEqual(4.5)
      expect(requests).toHaveLength(1)
    } finally {
      releaseLookup()
    }
    await expect(page.getByRole('heading', { name: '회원을 찾을 수 없습니다' })).toBeVisible()
  })
}

for (const width of [320, 384, 390, 430, 431, 1024]) {
  test(`${width}px 키오스크 미리보기는 키패드와 화면 폭에 맞는 헤더 여백을 유지한다`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width, height: width === 320 ? 568 : 721 })
    await page.goto('/kiosk/suwon')
    const keypad = page.locator('.keypad')
    await expect(keypad).toBeVisible()
    await page.evaluate(() => document.fonts.ready)

    const card = page.locator('.kiosk-card')
    const geometry = await card.evaluate((element) => ({
      bottom: element.getBoundingClientRect().bottom,
      viewportHeight: window.visualViewport?.height ?? window.innerHeight,
      scrollY: window.scrollY,
    }))
    await testInfo.attach('initial-geometry', {
      body: JSON.stringify({ width, ...geometry }),
      contentType: 'application/json',
    })
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width,
    )
    if (width === 384) {
      expect(geometry.scrollY).toBe(0)
      expect(geometry.bottom).toBeLessThanOrEqual(geometry.viewportHeight)
      await page.screenshot({ path: testInfo.outputPath('initial-card.png') })
    }
    await page.locator('.kiosk-footer').scrollIntoViewIfNeeded()
    await expect(page.getByRole('link', { name: '관리자 화면으로 돌아가기' })).toBeInViewport()
    if (width === 384) await page.screenshot({ path: testInfo.outputPath('footer.png') })

    const header = page.locator('.kiosk-header')
    await expect(header).toHaveCSS('margin-bottom', width <= 430 ? '12px' : '24px')
    const keys = keypad.getByRole('button')
    await expect(keys).toHaveCount(12)
    for (const key of await keys.all()) {
      const bounds = await key.boundingBox()
      if (!bounds) throw new Error('키패드 버튼의 실제 영역을 확인하지 못했습니다.')
      expect(bounds.width).toBeGreaterThanOrEqual(48)
      expect(bounds.height).toBeGreaterThanOrEqual(64)
    }

    for (const digit of '1001')
      await page.getByRole('button', { name: `숫자 ${digit}`, exact: true }).click()
    await expect(page.locator('.digit-slots')).toHaveAttribute(
      'aria-label',
      '4자리 중 4자리 입력됨',
    )
    await page.getByRole('button', { name: '회원 확인', exact: true }).click()
    await expect(keypad).toHaveCount(0)
    await expect(header).toHaveCSS('margin-bottom', '24px')
  })
}

test.describe('키오스크 이름 표시', () => {
  test.use({ hasTouch: true })

  const longNamePrefix = '가나다라마바사아자카타파하'.repeat(10)
  const longNames = [longNamePrefix + '첫번째', longNamePrefix + '두번째']

  for (const viewport of [
    { width: 320, height: 640 },
    { width: 390, height: 844 },
    { width: 768, height: 1024 },
    { width: 1024, height: 768 },
  ]) {
    test(`${viewport.width}×${viewport.height} 긴 후보 이름을 한 줄에 표시하고 끝을 구분한다`, async ({
      page,
    }) => {
      await page.setViewportSize(viewport)
      await connectedKiosk(page)
      await page.route('**/api/kiosk/member-lookups?branchId=*', (route) =>
        route.fulfill({
          json: {
            outcome: 'choose',
            candidates: longNames.map((displayName, index) => ({
              displayName,
              selectionToken: [TOKEN_A, TOKEN_B][index],
            })),
          },
        }),
      )
      let selectedToken: unknown
      await page.route('**/api/kiosk/member-selections?branchId=*', (route) => {
        selectedToken = route.request().postDataJSON().selectionToken
        return route.fulfill({ json: { ...RESULT, displayName: longNames[1] } })
      })
      await page.goto('/kiosk/suwon')
      await enterDigits(page, '1001')
      const first = page.getByRole('button', { name: longNames[0] + ' 선택', exact: true })
      const second = page.getByRole('button', { name: longNames[1] + ' 선택', exact: true })
      await expect(first).toBeFocused()
      for (const button of [first, second]) {
        const layout = await button.evaluate((element) => {
          const name = element.querySelector('.candidate-name')!
          const action = element.lastElementChild!
          const nameBounds = name.getBoundingClientRect()
          const buttonBounds = element.getBoundingClientRect()
          const nameStyle = getComputedStyle(name)
          return {
            withinButton:
              nameBounds.top >= buttonBounds.top && nameBounds.bottom <= buttonBounds.bottom,
            overlapsAction: nameBounds.right > action.getBoundingClientRect().left,
            oneLine:
              Number.parseFloat(nameStyle.height) <= Number.parseFloat(nameStyle.lineHeight) + 1,
            touchHeight: buttonBounds.height >= 48,
          }
        })
        expect(layout).toEqual({
          withinButton: true,
          overlapsAction: false,
          oneLine: true,
          touchHeight: true,
        })
      }
      await expect(first.locator('.candidate-name-end')).toHaveText('첫번째')
      await expect(second.locator('.candidate-name-end')).toHaveText('두번째')
      const showNames = page.getByText('이름 전체 보기', { exact: true })
      await showNames.focus()
      await page.keyboard.press('Enter')
      await expect(page.locator('.kiosk-candidate-full-names li').nth(1)).toHaveText(longNames[1])
      expect(selectedToken).toBeUndefined()
      await showNames.tap()
      await second.tap()
      expect(selectedToken).toBe(TOKEN_B)
      await expect(
        page.getByRole('heading', { name: longNames[1] + '님', exact: true }),
      ).toBeVisible()
      await expect(page.locator('.kiosk-candidate-full-names')).toHaveCount(0)
    })
  }
})

for (const mode of ['registered', 'preview'] as const) {
  test(`${mode} 키오스크는 1자와 7자 이름을 확대해도 후보·결과에 전부 표시한다`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 640 })
    if (mode === 'registered') await connectedKiosk(page)
    if (mode === 'preview') {
      await page.addInitScript(() => {
        Object.defineProperty(Intl, 'Segmenter', { value: undefined })
      })
      await page.goto('/admin/suwon/members')
      await expect(page.getByRole('heading', { name: '회원 관리', exact: true })).toBeVisible()
    }
    await page.clock.pauseAt(new Date('2026-10-07T03:00:01Z'))
    const names = [
      '김',
      '가나다라마바사'.normalize('NFD'),
      'WWWWWWW',
      '가W나W다W라',
      '일반 긴이름 AB',
    ]
    await page.route('**/api/kiosk/member-lookups?branchId=*', (route) =>
      route.fulfill({
        json: {
          outcome: 'choose',
          candidates: names.map((displayName, index) => ({
            displayName,
            selectionToken: String(index).repeat(43),
          })),
        },
      }),
    )
    await page.route('**/api/kiosk/member-selections?branchId=*', (route) => {
      const { selectionToken } = route.request().postDataJSON()
      return route.fulfill({
        json: { ...RESULT, displayName: names[Number(selectionToken[0])] },
      })
    })
    await page.route('**/api/kiosk/check-ins?branchId=*', (route) =>
      route.fulfill({
        headers: FULL_NAME_HEADER,
        json: { ...SAVED, displayName: names[2], remainingSessions: 4 },
      }),
    )
    await page.route('**/api/preview/branches/rouge-suwon/kiosk', (route) =>
      route.fulfill({
        json: names.map((displayName, index) => ({
          id: `synthetic-${index}`,
          displayName,
          membership: null,
          today: '2026-10-07',
        })),
      }),
    )
    await page.goto('/kiosk/suwon')
    await enterDigits(page, '1001')
    const nameButtons = page.locator('.candidate-name')
    for (const viewport of [
      { width: 320, height: 640 },
      { width: 390, height: 844 },
      { width: 768, height: 1024 },
      { width: 1024, height: 768 },
    ]) {
      await page.setViewportSize(viewport)
      for (const name of await nameButtons.all()) {
        expect(await name.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
          true,
        )
      }
      await expect(page.getByText('이름 전체 보기', { exact: true })).toHaveCount(0)
    }

    await expect(nameButtons.last().locator('.candidate-name-end')).toHaveCSS('white-space', 'pre')

    await page.setViewportSize({ width: 320, height: 640 })
    const normalSize = await nameButtons
      .nth(2)
      .evaluate((element) => getComputedStyle(element).fontSize)
    await page.addStyleTag({
      content: `
        .kiosk-card .candidate-name { font-size: calc(2 * ${normalSize}); }
        .kiosk-card .candidate-action, .kiosk-result .kiosk-receipt-summary { font-size: 24px; }
        .kiosk-card .kiosk-result h1 { font-size: 46px; }
      `,
    })
    const shortText = page.locator('.candidate-name.kiosk-short-name')
    await expect(shortText).toHaveCount(4)
    for (const name of await shortText.all()) {
      expect(
        await name.evaluate((element) => {
          const button = element.closest('button')!
          const range = document.createRange()
          range.selectNodeContents(element)
          const buttonBounds = button.getBoundingClientRect()
          const actionBounds = button.querySelector('.candidate-action')!.getBoundingClientRect()
          return Array.from(range.getClientRects()).every(
            (rect) =>
              rect.left >= buttonBounds.left &&
              rect.right <= actionBounds.left &&
              rect.top >= buttonBounds.top &&
              rect.bottom <= buttonBounds.bottom,
          )
        }),
      ).toBe(true)
    }

    await page.getByRole('button', { name: names[2] + ' 선택', exact: true }).click()
    await expect(page.getByRole('heading', { name: names[2] + '님', exact: true })).toBeVisible()
    await expect(page.locator('.kiosk-result-name .kiosk-short-name')).toHaveText(names[2])
    expect(
      await page.locator('.kiosk-result-name').evaluate((element) => {
        const range = document.createRange()
        range.selectNodeContents(element)
        const bounds = element.closest('h1')!.getBoundingClientRect()
        return Array.from(range.getClientRects()).every(
          (rect) => rect.left >= bounds.left - 1 && rect.right <= bounds.right + 1,
        )
      }),
    ).toBe(true)
    if (mode === 'preview') {
      await expect(page.getByRole('button', { name: '출석 저장' })).toHaveCount(0)
      await page.clock.fastForward(5000)
      await expect(page.locator('.kiosk-result-name')).toHaveCount(0)
      return
    }
    await page.getByRole('button', { name: '출석 저장', exact: true }).click()
    await expect(page.locator('.kiosk-receipt-summary')).toContainText(names[2])
    await expect(page.locator('.kiosk-receipt-summary')).toContainText('남은 4회')
    expect(
      await page.locator('.kiosk-receipt-summary').evaluate((element) => {
        const name = element.querySelector('.kiosk-short-name')!
        return name.scrollWidth <= name.clientWidth && element.scrollWidth <= element.clientWidth
      }),
    ).toBe(true)
    await page.clock.fastForward(5000)
    await expect(page.locator('.kiosk-result-name')).toHaveCount(0)
  })
}

test('#362 02는 안내와 다시 입력만 표시하고 두 복귀 방식에서 저장하지 않는다', async ({ page }) => {
  await connectedKiosk(page)
  let writes = 0
  await page.route('**/api/kiosk/check-ins?branchId=*', (route) => {
    writes += 1
    return route.abort()
  })
  await page.route('**/api/kiosk/member-lookups?branchId=*', (route) =>
    route.fulfill({ json: { outcome: 'manager_required', candidates: [] } }),
  )
  await page.goto('/kiosk/suwon')
  for (const reset of ['idle', 'button']) {
    await enterDigits(page, '1001')
    const guide = page.locator('.kiosk-result')
    await expect(guide.getByRole('heading')).toHaveText(
      '안내 데스크에서 회원 정보를 확인해 주세요.',
    )
    await expect(guide.getByRole('button')).toHaveText('다시 입력')
    await expect(guide.locator('p')).toHaveCount(0)
    await expect(page.locator('.kiosk-candidates')).toHaveCount(0)
    if (reset === 'idle') {
      await page.clock.fastForward(29_000)
      await expect(guide).toBeVisible()
      await page.clock.fastForward(1_000)
    }
    if (reset === 'button') await guide.getByRole('button', { name: '다시 입력' }).click()
    await expect(page.getByLabel('4자리 중 0자리 입력됨')).toBeVisible()
  }
  expect(writes).toBe(0)
})

test('#362 단일 후보 자동 저장과 23:55 진행 중 화면 차단, 자정 후 초기화', async ({
  page,
}, info) => {
  await connectedKiosk(page)
  await page.clock.pauseAt(new Date('2026-10-07T14:54:50Z'))
  const releaseClock = await holdKioskClockResponse(page, '2026-10-07T14:54:50.000Z')
  const routes: Route[] = []
  await page.route('**/api/kiosk/member-lookups?branchId=*', (route) =>
    route.fulfill({
      json: {
        outcome: 'choose',
        candidates: [{ displayName: RESULT.displayName, selectionToken: TOKEN_A }],
      },
    }),
  )
  await page.route('**/api/kiosk/member-selections?branchId=*', (route) =>
    route.fulfill({ json: RESULT }),
  )
  await page.route('**/api/kiosk/check-ins?branchId=*', (route) => {
    routes.push(route)
  })
  await page.goto('/kiosk/suwon')
  await releaseClock.deliver(3_000)
  await expect(page.getByLabel('4자리 중 0자리 입력됨')).toBeVisible()
  releaseClock.useFreshResponse()
  for (const digit of '1001')
    await page.getByRole('button', { name: '숫자 ' + digit, exact: true }).click()
  expect(routes).toHaveLength(0)
  await page.getByRole('button', { name: '회원 확인', exact: true }).click()
  await expect.poll(() => routes.length).toBe(1)
  await expect(page.getByRole('button', { name: '저장 중…' })).toBeDisabled()
  await expect(page.getByRole('heading', { name: '가상회원님' })).toHaveCount(0)
  await page.clock.fastForward(6_000)
  await expect(page.getByRole('button', { name: '저장 중…' })).toBeVisible()
  await page.clock.fastForward(1_000)
  await expect(page.getByRole('heading', { name: '밤 12시부터 출석할 수 있습니다.' })).toBeVisible()
  await expect(page.getByRole('button')).toHaveCount(0)
  await page.screenshot({ path: info.outputPath('362-2355-kiosk.png') })
  await routes[0]!.fulfill({ json: SAVED, headers: FULL_NAME_HEADER }).catch(() => undefined)
  await page.clock.fastForward(303_000)
  await expect(page.getByLabel('4자리 중 0자리 입력됨')).toBeVisible()
  await expect(page.getByRole('heading', { name: '출석이 저장되었습니다.' })).toHaveCount(0)
  expect(routes).toHaveLength(1)
})

for (const openAtCutoff of ['번호 입력', '후보 목록', '회원 카드']) {
  test(`#362 23:55에 ${openAtCutoff}을 지우고 자정에 빈 번호판을 연다`, async ({ page }) => {
    await connectedKiosk(page)
    await page.clock.pauseAt(new Date('2026-10-07T14:54:59Z'))
    const candidates = [
      { displayName: RESULT.displayName, selectionToken: TOKEN_A },
      { displayName: '가상가족', selectionToken: TOKEN_B },
    ]
    await page.route('**/api/kiosk/member-lookups?branchId=*', (route) =>
      route.fulfill({ json: { outcome: 'choose', candidates } }),
    )
    await page.route('**/api/kiosk/member-selections?branchId=*', (route) =>
      route.fulfill({ json: RESULT }),
    )
    let writes = 0
    await page.route('**/api/kiosk/check-ins?branchId=*', (route) => {
      writes += 1
      return route.abort()
    })
    await page.goto('/kiosk/suwon')
    if (openAtCutoff === '번호 입력') {
      await page.getByRole('button', { name: '숫자 1', exact: true }).click()
      await expect(page.getByLabel('4자리 중 1자리 입력됨')).toBeVisible()
    }
    if (openAtCutoff === '후보 목록') {
      await enterDigits(page, '1001')
      await expect(page.getByRole('button', { name: '가상회원 선택' })).toBeVisible()
    }
    if (openAtCutoff === '회원 카드') {
      await selectTestMember(page)
      await expect(page.getByRole('button', { name: '출석 저장' })).toBeVisible()
    }
    await page.clock.fastForward(1_000)
    await expect(
      page.getByRole('heading', { name: '밤 12시부터 출석할 수 있습니다.' }),
    ).toBeVisible()
    await expect(page.getByRole('button')).toHaveCount(0)
    await expect(page.getByText('가상회원', { exact: false })).toHaveCount(0)
    await expect(page.locator('.digit-slots')).toHaveCount(0)
    await page.clock.fastForward(300_000)
    await expect(page.getByLabel('4자리 중 0자리 입력됨')).toBeVisible()
    await expect(page.getByRole('button', { name: '회원 확인', exact: true })).toBeDisabled()
    expect(writes).toBe(0)
  })
}

for (const { result, label } of [
  { result: undefined, label: '정보 누락' },
  { result: { ...RESULT, displayName: '다른가상회원' }, label: '다른 이름' },
  { result: { ...RESULT, today: '검증 불가' }, label: '잘못된 데이터' },
]) {
  test(`#362 회원을 확인할 수 없는 ${label} 거절은 다시 입력만 안내한다`, async ({ page }) => {
    await page.route('**/api/kiosk/check-ins?branchId=*', (route) =>
      route.fulfill({ status: 409, json: { code: 'MEMBERSHIP_REFUNDED', member: result } }),
    )
    await selectedKiosk(page)
    await page.getByRole('button', { name: '출석 저장' }).click()
    const notice = page.locator('.kiosk-result')
    await expect(notice.getByRole('heading')).toHaveText('번호를 다시 입력해 주세요.')
    await expect(notice.getByRole('button')).toHaveText('다시 입력')
    await expect(notice.locator('p')).toHaveCount(0)
    await expect(notice).not.toContainText(RESULT.displayName)
    await expect(notice).not.toContainText(RESULT.productName!)
    await notice.getByRole('button').click()
    await expect(page.getByLabel('4자리 중 0자리 입력됨')).toBeVisible()
  })
}

test('#362 기기만 자정을 넘겼으면 서버 시각에 맞춰 차단하고 빈 번호판으로 복귀한다', async ({
  page,
}) => {
  await connectedKiosk(page)
  await page.clock.pauseAt(new Date('2026-10-07T15:00:03Z'))
  await page.route('**/api/kiosk/member-lookups?branchId=*', (route) =>
    route.fulfill({
      status: 409,
      headers: { [KIOSK_ATTENDANCE_CLOCK_HEADER]: '2026-10-07T14:59:59.000Z' },
      json: { code: 'KIOSK_ATTENDANCE_CLOSED' },
    }),
  )
  await page.goto('/kiosk/suwon')
  await enterDigits(page, '1001')
  await expect(page.getByRole('heading', { name: '밤 12시부터 출석할 수 있습니다.' })).toBeVisible()
  await expect(page.getByRole('button')).toHaveCount(0)
  await page.clock.fastForward(500)
  await expect(page.getByRole('heading', { name: '밤 12시부터 출석할 수 있습니다.' })).toBeVisible()
  await page.clock.fastForward(600)
  await expect(page.getByLabel('4자리 중 0자리 입력됨')).toBeVisible()
  await expect(page.getByRole('button', { name: '회원 확인', exact: true })).toBeDisabled()
})

for (const receiptAlreadyStored of [true, false]) {
  test(`#362 단일 후보 자동 저장 ${receiptAlreadyStored ? '응답 유실' : '서버 미도달'}에서 같은 키로 확인한다`, async ({
    page,
  }) => {
    await connectedKiosk(page)
    await page.route('**/api/kiosk/member-lookups?branchId=*', (route) =>
      route.fulfill({
        json: {
          outcome: 'choose',
          candidates: [{ displayName: RESULT.displayName, selectionToken: TOKEN_A }],
        },
      }),
    )
    let selectedKey: string | undefined
    await page.route('**/api/kiosk/member-selections?branchId=*', (route) => {
      selectedKey = route.request().headers()['idempotency-key']
      return route.fulfill({ json: RESULT })
    })
    const requests: Route[] = []
    await page.route('**/api/kiosk/check-ins?branchId=*', (route) => {
      requests.push(route)
    })
    await page.goto('/kiosk/suwon')
    await enterDigits(page, '1001')
    await expect.poll(() => requests.length).toBe(1)
    await expect(page.getByRole('button', { name: '저장 중…' })).toBeDisabled()
    expect(selectedKey).toBeTruthy()
    expect(requests[0]!.request().headers()['idempotency-key']).toBe(selectedKey)
    if (receiptAlreadyStored) await page.clock.fastForward(15_100)
    if (!receiptAlreadyStored) await requests[0]!.abort('failed')
    const save = page.getByRole('button', { name: '출석 저장', exact: true })
    await expect(save).toBeFocused()
    await expect(page.locator('.kiosk-result')).not.toContainText('저장 결과')
    await page.clock.fastForward(29_000)
    expect(requests).toHaveLength(1)
    await save.click()
    await expect.poll(() => requests.length).toBe(2)
    const first = requests[0]!.request()
    const retry = requests[1]!.request()
    expect(retry.headers()['idempotency-key']).toBe(selectedKey)
    expect(retry.headers()['x-bjj-kiosk-attendance-retry']).toBe('1')
    expect(retry.postData()).toBe(first.postData())
    await expect(page.getByRole('button', { name: '저장 중…' })).toBeDisabled()
    await requests[1]!.fulfill({
      json: { ...SAVED, replayed: receiptAlreadyStored },
      headers: FULL_NAME_HEADER,
    })
    await expect(page.getByRole('heading', { name: '출석이 저장되었습니다.' })).toBeVisible()
    await expect(page.getByText('가상회원님 · 09:00:00')).toBeVisible()
    if (receiptAlreadyStored)
      await requests[0]!.fulfill({ json: SAVED, headers: FULL_NAME_HEADER }).catch(() => undefined)
    expect(requests).toHaveLength(2)
  })
}

for (const { browserTime, label } of [
  { browserTime: '2026-10-07T15:00:04Z', label: '빠른' },
  { browserTime: '2026-10-07T14:45:00Z', label: '느린' },
]) {
  test(`#362 연결 시 ${label} 기기도 서버 자정에 자동 복귀한다`, async ({ page }) => {
    await connectedKiosk(page)
    await page.clock.pauseAt(new Date(browserTime))
    await page.route('**/api/kiosk/session?branchId=*', (route) =>
      route.fulfill({
        headers: { [KIOSK_ATTENDANCE_CLOCK_HEADER]: '2026-10-07T14:59:59.000Z' },
        json: {
          id: 'test-device',
          branchId: 'rouge-suwon',
          name: '테스트 기기',
          version: 2,
          expiresAt: '2027-01-01T00:00:00Z',
        },
      }),
    )
    await page.goto('/kiosk/suwon')
    await expect(
      page.getByRole('heading', { name: '밤 12시부터 출석할 수 있습니다.' }),
    ).toBeVisible()
    await expect(page.getByRole('button')).toHaveCount(0)
    await page.clock.fastForward(1_000)
    await expect(page.getByLabel('4자리 중 0자리 입력됨')).toBeVisible()
  })
}

test('#362 23:55 전에 요청한 기기 응답이 제한 시간에 도착하면 번호판을 열지 않는다', async ({
  page,
}) => {
  await connectedKiosk(page)
  await page.clock.pauseAt(new Date('2026-10-07T14:54:55Z'))
  const releaseClock = await holdKioskClockResponse(page, '2026-10-07T14:54:55.000Z')
  await page.goto('/kiosk/suwon')
  await releaseClock.deliver(8_000)
  const notice = page.getByRole('heading', { name: '밤 12시부터 출석할 수 있습니다.' })
  await expect(notice).toBeVisible()
  releaseClock.useFreshResponse()
  await expect(page.getByLabel('4자리 중 0자리 입력됨')).toHaveCount(0)

  await page.clock.fastForward(297_000)
  await expect(notice).toBeVisible()
  await page.clock.fastForward(8_100)
  await expect(page.getByLabel('4자리 중 0자리 입력됨')).toBeVisible()
})

for (const { authorized, label } of [
  { authorized: true, label: '새 서버 시각을 받아 빈 번호판을 연다' },
  { authorized: false, label: '기기 해제가 확인되면 연결 화면으로 돌아간다' },
]) {
  test(`#362 지연된 시각으로 자정이 불확실하면 ${label}`, async ({ page }) => {
    await connectedKiosk(page)
    await page.clock.pauseAt(new Date('2026-10-07T14:54:55Z'))
    let midnightChecks = 0
    await page.route('**/api/kiosk/session?branchId=*', (route) => {
      midnightChecks++
      if (!authorized) return route.fulfill({ status: 401, json: { code: 'DEVICE_UNAUTHORIZED' } })
      return route.fulfill({
        headers: { [KIOSK_ATTENDANCE_CLOCK_HEADER]: '2026-10-07T15:00:00.000Z' },
        json: CONNECTED_DEVICE,
      })
    })
    const releaseClock = await holdKioskClockResponse(page, '2026-10-07T14:54:55.000Z')
    await page.goto('/kiosk/suwon')
    await releaseClock.deliver(8_000)
    const notice = page.getByRole('heading', { name: '밤 12시부터 출석할 수 있습니다.' })
    await expect(notice).toBeVisible()
    releaseClock.useFreshResponse()
    await page.clock.fastForward(296_999)
    await expect(notice).toBeVisible()
    expect(midnightChecks).toBe(0)
    await page.clock.fastForward(1)
    if (authorized) await expect(page.getByLabel('4자리 중 0자리 입력됨')).toBeVisible()
    if (!authorized) {
      await expect(page.getByRole('heading', { name: '수원점 태블릿 연결' })).toBeVisible()
      await expect(page.getByLabel('4자리 중 0자리 입력됨')).toHaveCount(0)
    }
    expect(midnightChecks).toBe(1)
  })
}

test('#362 늦게 도착한 이전 날짜의 시각 확인이 자정 이후 번호를 지우지 않는다', async ({
  page,
}) => {
  await connectedKiosk(page)
  await page.clock.pauseAt(new Date('2026-10-07T14:54:55Z'))
  let answerMidnight: () => void = () => undefined
  const pending = new Promise<void>((resolve) => {
    answerMidnight = resolve
  })
  const midnightRequest = '**/api/kiosk/session?branchId=*'
  await page.route(midnightRequest, async (route) => {
    await pending
    await route.fulfill({
      headers: { [KIOSK_ATTENDANCE_CLOCK_HEADER]: '2026-10-07T14:59:59.900Z' },
      json: CONNECTED_DEVICE,
    })
  })
  const releaseClock = await holdKioskClockResponse(page, '2026-10-07T14:54:55.000Z')
  await page.goto('/kiosk/suwon')
  await releaseClock.deliver(8_000)
  await expect(page.getByRole('heading', { name: '밤 12시부터 출석할 수 있습니다.' })).toBeVisible()
  releaseClock.useFreshResponse()
  const requested = page.waitForRequest(midnightRequest)
  await page.clock.fastForward(297_000)
  await requested
  await page.clock.fastForward(8_100)
  await expect(page.getByLabel('4자리 중 0자리 입력됨')).toBeVisible()
  await page.getByRole('button', { name: '숫자 1', exact: true }).click()
  const received = page.waitForResponse(midnightRequest)
  answerMidnight()
  await received
  await page.clock.runFor(200)
  await expect(page.getByLabel('4자리 중 1자리 입력됨')).toBeVisible()
})
