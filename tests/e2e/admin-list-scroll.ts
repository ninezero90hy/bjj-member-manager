import { expect, type Locator, type Page } from '@playwright/test'

/** 목록의 끝까지 스크롤하면서 화면 경계와 실제 스크롤 주체를 확인한다. */
export async function verifyAdminListScroll(
  page: Page,
  id: string,
  lastRow: Locator,
  flow: 'list' | 'page',
) {
  const list = page.locator(`[data-admin-list="${id}"]:visible`)
  await expect(list).toHaveCount(1)
  const unregistered = await page.evaluate(() =>
    Array.from(document.querySelectorAll('main table:not(.attendance-calendar-grid)'))
      .filter(
        (table) =>
          table.getClientRects().length && !table.closest('[data-admin-list], [role="dialog"]'),
      )
      .map((table) => table.querySelector('caption')?.textContent || table.className),
  )
  expect(unregistered).toEqual([])
  await expect(lastRow).toBeVisible()
  if (flow === 'list') {
    await expect
      .poll(() =>
        page.evaluate(() => {
          const main = document.querySelector('main')
          const root = document.documentElement
          return Math.max(
            root.scrollHeight - root.clientHeight,
            main ? main.scrollHeight - main.clientHeight : 0,
          )
        }),
      )
      .toBeLessThanOrEqual(1)
  }

  await lastRow.scrollIntoViewIfNeeded()
  await expect(lastRow).toBeInViewport()
  const scroll = await list.evaluate((element) => {
    let owner: Element | null = element
    while (owner && owner !== document.body) {
      if (owner.scrollTop > 0) return { listY: owner.scrollTop, pageY: scrollY }
      owner = owner.parentElement
    }
    return { listY: 0, pageY: scrollY }
  })
  if (flow === 'page') {
    expect(scroll.pageY).toBeGreaterThan(0)
    return
  }
  expect(scroll.pageY).toBe(0)
  expect(scroll.listY).toBeGreaterThan(0)
}
