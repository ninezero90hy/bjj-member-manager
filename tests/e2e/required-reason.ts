import { expect, type Locator } from '@playwright/test'

export async function expectRequiredReason(dialog: Locator, label: string) {
  const reason = dialog.getByRole('textbox', { name: label, exact: true })
  await expect(reason).toHaveAttribute('required', '')
  await expect(dialog.getByText('필수', { exact: true })).toBeVisible()
  await expect(reason).not.toHaveAttribute('aria-invalid', 'true')
  return reason
}

export async function expectMissingReason(dialog: Locator, reason: Locator, label: string) {
  const message = `${label}를 입력해 주세요.`
  await expect(reason).toHaveAttribute('aria-invalid', 'true')
  await expect(reason).toHaveAccessibleDescription(message)
  const error = dialog.getByText(message, { exact: true })
  await expect(error).toBeVisible()
  await expect(reason).toHaveCSS(
    'border-top-color',
    await error.evaluate((element) => getComputedStyle(element).color),
  )
}
