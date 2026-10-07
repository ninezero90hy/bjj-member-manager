import { expect, test, type Page, type Route } from '@playwright/test'
import type { KioskLookup, KioskSelection } from '../../src/domain/kioskLookup.ts'
const TOKEN_A = 'a'.repeat(43),
  TOKEN_B = 'b'.repeat(43)
const RESULT: KioskSelection = {
  displayName: '가**원',
  today: '2026-10-07',
  status: 'active',
  productName: '1개월',
  endDate: '2026-11-06',
  remainingDays: 31,
}
/** UI 대역은 인증 모드·기기 쿠키 확인만 제공하며 업무 API 응답은 각 테스트가 명시한다. */
async function connectedKiosk(page: Page) {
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
    route.fulfill({
      json: {
        id: 'test-device',
        branchId: 'rouge-suwon',
        name: '테스트 기기',
        version: 2,
        expiresAt: '2027-01-01T00:00:00.000Z',
      },
    }),
  )
}
async function enterDigits(page: Page, digits: string) {
  for (const digit of digits)
    await page.getByRole('button', { name: `숫자 ${digit}`, exact: true }).click()
  await page.getByRole('button', { name: '회원 확인', exact: true }).click()
}
test('등록 기기 중복 후보의 토큰으로 현재 회원권만 확인하고 5초 뒤 개인정보를 지운다', async ({
  page,
}) => {
  await connectedKiosk(page)
  const lookup: KioskLookup = {
    outcome: 'choose',
    candidates: [
      { displayName: '가**원', selectionToken: TOKEN_A },
      { displayName: '가**족', selectionToken: TOKEN_B },
    ],
  }
  await page.route('**/api/kiosk/member-lookups?branchId=*', (route) => {
    expect(route.request().postDataJSON()).toEqual({ lastFour: '1001' })
    expect(route.request().url()).not.toContain('1001')
    return route.fulfill({ json: lookup })
  })
  await page.route('**/api/kiosk/member-selections?branchId=*', (route) => {
    expect(route.request().postDataJSON()).toEqual({ selectionToken: TOKEN_A })
    expect(route.request().url()).not.toContain(TOKEN_A)
    return route.fulfill({ json: RESULT })
  })
  await page.goto('/kiosk/suwon')
  await enterDigits(page, '1001')
  await expect(page.getByRole('heading', { name: '본인을 선택해주세요' })).toBeVisible()
  await page.getByRole('button', { name: '가**원 선택' }).click()
  await expect(page.getByRole('heading', { name: '가**원님' })).toBeVisible()
  await expect(page.getByText('회원권 조회입니다. 출석 기록은 저장되지 않습니다.')).toBeVisible()
  expect(
    await page.evaluate(() => ({ local: { ...localStorage }, session: { ...sessionStorage } })),
  ).toEqual({ local: {}, session: {} })
  await page.clock.fastForward(5000)
  await expect(page.locator('.digit-slots')).toHaveAttribute('aria-label', '4자리 중 0자리 입력됨')
  await expect(page.getByText('가**원님')).toHaveCount(0)
})
test('한 명은 바로 선택하고 구분 불가·회원 없음은 관리자 확인과 재입력을 안내한다', async ({
  page,
}) => {
  await connectedKiosk(page)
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
  await page.goto('/kiosk/suwon')
  await enterDigits(page, '0007')
  await expect(page.getByRole('heading', { name: '가**원님' })).toBeVisible()
  await page.getByRole('button', { name: '처음으로' }).click()
  await enterDigits(page, '1001')
  await expect(page.getByRole('heading', { name: '안내 데스크에 확인해주세요' })).toBeVisible()
  await page.getByRole('button', { name: '다시 입력' }).click()
  await enterDigits(page, '9999')
  await expect(page.getByRole('heading', { name: '회원을 찾을 수 없습니다' })).toBeVisible()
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
      json: { outcome: 'choose', candidates: [{ displayName: '가**원', selectionToken: TOKEN_A }] },
    })
  })
  await page.route('**/api/kiosk/member-selections?branchId=*', (route) =>
    route.fulfill({ status: 409, json: { code: 'SELECTION_EXPIRED' } }),
  )
  await page.goto('/kiosk/suwon')
  await enterDigits(page, '1001')
  await expect(page.getByRole('alert')).toContainText('조회가 너무 잦습니다')
  await expect(page.locator('.digit-slots')).toHaveAttribute('aria-label', '4자리 중 0자리 입력됨')
  lookupStatus = 200
  await enterDigits(page, '1001')
  await expect(page.getByRole('alert')).toContainText('선택이 만료됐거나')
  await expect(page.getByText('가**원')).toHaveCount(0)
  lookupStatus = 503
  await enterDigits(page, '1001')
  await expect(page.getByRole('alert')).toContainText('회원 정보를 확인하지 못했습니다')
  await page.route('**/api/kiosk/member-lookups?branchId=*', (route) =>
    route.fulfill({
      json: {
        outcome: 'choose',
        candidates: [{ displayName: '가**원', selectionToken: TOKEN_A, phone: '01012345678' }],
      },
    }),
  )
  await enterDigits(page, '1001')
  await expect(page.getByRole('alert')).toContainText('회원 응답을 확인하지 못했습니다')
  await expect(page.getByText('01012345678')).toHaveCount(0)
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
      { displayName: '가**원', selectionToken: TOKEN_A },
      { displayName: '가**족', selectionToken: TOKEN_B },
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
  await expect(page.getByText('가**원')).toHaveCount(0)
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
  await expect(page.getByText('가**원')).toHaveCount(0)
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
  await page.clock.fastForward(20000)
  await routes[0]!.fulfill({
    json: {
      outcome: 'choose',
      candidates: [
        { displayName: '가**원', selectionToken: TOKEN_A },
        { displayName: '가**족', selectionToken: TOKEN_B },
      ],
    },
  })
  await expect(page.getByRole('heading', { name: '본인을 선택해주세요' })).toBeVisible()
  await page.clock.fastForward(10000)
  await expect(page.locator('.digit-slots')).toHaveAttribute('aria-label', '4자리 중 0자리 입력됨')
  await expect(page.getByText('가**원')).toHaveCount(0)
})
