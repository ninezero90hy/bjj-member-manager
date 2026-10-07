import { expect, test, type Page } from '@playwright/test'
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
