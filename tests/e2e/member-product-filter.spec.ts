import { expect, test } from '@playwright/test'

const branchId = 'rouge-suwon'
const products = Array.from({ length: 51 }, (_, index) => ({
  id: `p${index}`,
  branchId,
  name: `상품 ${String(index).padStart(2, '0')}`,
  type: 'months',
  durationMonths: 1,
  weeklyAttendanceDays: 7,
  isActive: index !== 50,
  version: 1,
  salesTerms: '',
}))

for (const width of [1920, 1280, 320, 390]) {
  test(`${width}px 회원 상품 필터의 URL·초점·팝오버`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    await page.route('**/api/admin/auth/config', (route) =>
      route.fulfill({
        json: { enabled: true, configured: true, previewEnabled: false, clientId: 'synthetic' },
      }),
    )
    await page.route('**/api/admin/me', (route) =>
      route.fulfill({
        json: {
          admin: {
            id: 'synthetic-admin',
            name: '관리자',
            email: 'synthetic@example.test',
            role: 'branch_admin',
            version: 2,
          },
          dojos: [{ id: branchId, slug: 'suwon', name: '수원점' }],
          csrfToken: 'synthetic-csrf',
          expiresAt: '2099-01-01T00:00:00.000Z',
        },
      }),
    )
    await page.route(`**/api/admin/dojos/${branchId}/products`, (route) =>
      route.fulfill({ json: { branchId, products } }),
    )
    await page.route(`**/api/admin/dojos/${branchId}/members?*`, (route) => {
      const ids = new URL(route.request().url()).searchParams.get('productIds')?.split(',')
      return route.fulfill({
        json: {
          branchId,
          today: '2026-10-07',
          environment: 'test',
          members: [],
          ...(ids ? { productIds: ids } : {}),
        },
      })
    })
    const ids = [...Array.from({ length: 49 }, (_, index) => `p${index}`), 'p50']
    await page.goto(`/admin/suwon/members?q=kim&status=expired&productIds=${ids.join(',')}`)
    const trigger = page.getByRole('button', { name: /회원권 상품/ })
    const search = page.getByRole('textbox', { name: '회원 이름 또는 전화번호 검색' })
    const status = page.getByRole('combobox', { name: '회원권 상태' })
    await expect(search).toBeVisible()
    if (width >= 1280) {
      const searchField = search.locator('..')
      const searchBounds = await searchField.boundingBox()
      const productBounds = await trigger.boundingBox()
      const statusBounds = await status.boundingBox()
      expect(searchBounds?.height).toBe(44)
      expect(productBounds?.height).toBe(searchBounds?.height)
      expect(statusBounds?.height).toBe(searchBounds?.height)
      expect(productBounds?.y).toBe(searchBounds?.y)
      expect(statusBounds?.y).toBe(searchBounds?.y)
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width,
    )
    await trigger.click()
    const popup = page.getByRole('listbox', { name: '회원권 상품 목록' })
    await expect(popup).toBeVisible()
    const bounds = await popup.boundingBox()
    expect(bounds).not.toBeNull()
    if (!bounds) throw new Error('팝오버 위치를 확인할 수 없습니다.')
    expect(bounds.x).toBeGreaterThanOrEqual(0)
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(width)
    const previous = page.getByRole('option', { name: '상품 48' })
    await previous.focus()
    await previous.press('ArrowDown')
    await expect(page.getByRole('option', { name: /상품 50/ })).toBeFocused()
    const clear = page.getByRole('button', { name: '모두 해제' })
    await clear.focus()
    await clear.press('Enter')
    await expect(page.getByRole('searchbox', { name: '상품명 검색' })).toBeFocused()
    await expect(page).toHaveURL(
      (url) =>
        url.searchParams.get('q') === 'kim' &&
        url.searchParams.get('status') === 'expired' &&
        !url.searchParams.has('productIds'),
    )
    await page.goBack()
    await expect(page).toHaveURL(/productIds=/)
    await page.reload()
    await expect(page.getByRole('button', { name: /회원권 상품.*선택됨/ })).toBeVisible()
  })
}
