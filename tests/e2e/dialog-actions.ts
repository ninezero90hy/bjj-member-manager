import { expect, type Locator, type Page } from '@playwright/test'

/** 대상 작업 창의 기본 하단 순서와 좁은 화면 배치를 확인한다. */
export async function expectDialogActions(page: Page, dialog: Locator, saveEnabled: boolean) {
  const originalViewport = page.viewportSize()
  const cancel = dialog.getByRole('button', { name: '취소', exact: true })
  const save = dialog.getByRole('button', { name: '저장', exact: true })
  await expect(cancel).toBeEnabled()
  if (saveEnabled) await expect(save).toBeEnabled()
  if (!saveEnabled) await expect(save).toBeDisabled()
  await expect(cancel).toHaveAttribute('type', 'button')
  await expect(save).toHaveAttribute('type', 'submit')
  for (const width of [1440, 390, 320]) {
    await page.setViewportSize({ width, height: 900 })
    await cancel.scrollIntoViewIfNeeded()
    await expect(cancel).toBeVisible()
    await expect(save).toBeVisible()
    const cancelBox = await cancel.boundingBox()
    const saveBox = await save.boundingBox()
    if (!cancelBox || !saveBox) throw new Error('작업 버튼 배치를 확인할 수 없습니다.')
    expect(saveBox.y >= cancelBox.y).toBe(true)
    if (Math.abs(saveBox.y - cancelBox.y) < 1) expect(saveBox.x).toBeGreaterThan(cancelBox.x)
    expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
      true,
    )
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  }
  if (originalViewport) await page.setViewportSize(originalViewport)
}

export function adminSaveRetryDialog(page: Page) {
  return page.getByRole('alertdialog', { name: '저장 결과를 확인하지 못했습니다', exact: true })
}
