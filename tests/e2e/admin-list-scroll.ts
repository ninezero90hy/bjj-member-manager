import { expect, type Locator, type Page } from '@playwright/test'

/** 목록의 끝까지 스크롤하면서 화면 경계와 실제 스크롤 주체를 확인한다. */
export async function verifyAdminListScroll(
  page: Page,
  id: string,
  lastRow: Locator,
  flow: 'list' | 'page' | 'page-and-list',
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
  const state = () =>
    list.evaluate((element) => {
      const ancestors: Element[] = []
      for (
        let node = element.parentElement;
        node && node !== document.body;
        node = node.parentElement
      ) {
        ancestors.push(node)
      }
      const root = document.documentElement
      return {
        pageY: scrollY,
        listY: element.scrollTop,
        listOverflowY: getComputedStyle(element).overflowY,
        surroundingY: ancestors.map((node) => node.scrollTop),
        rootOverflow: root.scrollHeight - root.clientHeight,
        outerOverflow: ancestors
          .filter((node) => /auto|scroll|hidden/.test(getComputedStyle(node).overflowY))
          .map((node) => node.scrollHeight - node.clientHeight),
        controlsTop: Array.from(
          document.querySelectorAll('main h1, main form, main [role="tablist"]'),
        )
          .filter((node) => node.getClientRects().length)
          .map((node) => node.getBoundingClientRect().top),
      }
    })
  await list.evaluate((element) => {
    for (
      let node: Element | null = element;
      node && node !== document.body;
      node = node.parentElement
    ) {
      node.scrollTop = 0
    }
    window.scrollTo(0, 0)
  })

  if (flow === 'list') {
    await expect
      .poll(async () => {
        const layout = await state()
        return Math.max(layout.rootOverflow, ...layout.outerOverflow)
      })
      .toBeLessThanOrEqual(1)
  }

  if (flow === 'page-and-list') {
    await expect.poll(async () => (await state()).rootOverflow).toBeGreaterThan(0)
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))
    await expect.poll(async () => (await state()).pageY).toBeGreaterThan(0)
    await list.scrollIntoViewIfNeeded()
  }

  const before = await state()
  await lastRow.scrollIntoViewIfNeeded()
  await expect(lastRow).toBeInViewport()
  const after = await state()
  expect(after.surroundingY).toEqual(before.surroundingY)
  if (flow === 'page') {
    expect(after.pageY).toBeGreaterThan(before.pageY)
    expect(after.listY).toBe(before.listY)
    return
  }
  expect(after.pageY).toBe(before.pageY)
  expect(after.listOverflowY).toMatch(/^(auto|scroll)$/)
  expect(after.listY).toBeGreaterThan(before.listY)
  expect(after.controlsTop).toEqual(before.controlsTop)
}
