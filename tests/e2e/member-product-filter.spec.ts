import { expect, test } from '@playwright/test'

test.use({ hasTouch: true })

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
  test(`${width}px 회원 상품 필터의 URL·초점·팝오버`, async ({ page }, testInfo) => {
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
    if (width === 1920) {
      const filters = await page.locator('.member-filters').boundingBox()
      const searchBounds = await search.boundingBox()
      const sort = await page.getByRole('combobox', { name: '정렬', exact: true }).boundingBox()
      if (!filters || !searchBounds || !sort)
        throw new Error('회원 필터 배치를 확인할 수 없습니다.')
      expect(searchBounds.x).toBeGreaterThan(filters.x + 40)
      expect(sort.x + sort.width).toBeCloseTo(filters.x + filters.width, 0)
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
    const selectionCount = page.getByText('50개 선택', { exact: true })
    await expect(selectionCount).toBeVisible()
    await expect(clear).toHaveCSS('border-top-width', '0px')
    await expect(clear).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
    await expect(clear).toHaveCSS('text-decoration-line', 'underline')
    await clear.hover()
    await expect(clear).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
    await expect(clear).toHaveCSS('text-decoration-thickness', '2px')
    const productSearch = page.getByRole('searchbox', { name: '상품명 검색' })
    await productSearch.fill('상품 50')
    await productSearch.press('Tab')
    await expect(clear).toBeFocused()
    await expect(clear).toHaveCSS('text-decoration-line', 'underline')
    expect(await clear.evaluate((button) => button.matches(':focus-visible'))).toBe(true)
    await clear.press('Enter')
    await expect(productSearch).toBeFocused()
    await expect(productSearch).toHaveValue('상품 50')
    await expect(trigger).toHaveAccessibleName('회원권 상품, 전체')
    await expect(popup).toBeVisible()
    await expect(page.getByRole('option', { name: /상품 50/ })).toHaveAttribute(
      'aria-selected',
      'false',
    )
    await expect(selectionCount).toHaveCount(0)
    await expect(clear).toHaveCount(0)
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

    await page.goto('/admin/suwon/members?q=kim&status=expired&productIds=p0,p1,p2')
    await trigger.click()
    await expect(page.getByText('3개 선택', { exact: true })).toBeVisible()
    const clearBounds = await clear.boundingBox()
    const countBounds = await page.getByText('3개 선택', { exact: true }).boundingBox()
    expect(clearBounds?.height).toBeGreaterThanOrEqual(44)
    if (!clearBounds || !countBounds)
      throw new Error('선택 요약과 모두 해제 영역을 찾지 못했습니다.')
    expect(countBounds.x + countBounds.width).toBeLessThanOrEqual(clearBounds.x)
    expect(clearBounds.x + clearBounds.width).toBeLessThanOrEqual(width)
    if (width === 1920 || width === 390) {
      await page.locator('.attendance-product-popover').screenshot({
        path: testInfo.outputPath(`product-clear-${width}.png`),
      })
    }
    await popup.getByRole('option', { name: '상품 02', exact: true }).click()
    await popup.getByRole('option', { name: '상품 01', exact: true }).click()
    await expect(page.getByText('1개 선택', { exact: true })).toBeVisible()
    await (width <= 390 ? clear.tap() : clear.click())
    await expect(page.getByText('1개 선택', { exact: true })).toHaveCount(0)
    await expect(productSearch).toBeFocused()
  })
}
