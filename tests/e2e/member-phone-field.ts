import { expect, type Locator, type Page } from '@playwright/test'
import { splitSavedPhone } from '../../src/domain/phone.ts'

export function memberPhoneMiddle(scope: Locator | Page) {
  return scope.getByRole('textbox', { name: '전화번호 가운데', exact: true })
}

export async function fillMemberPhone(scope: Locator | Page, number: string) {
  const parts = splitSavedPhone(number)
  await scope.getByRole('combobox', { name: '전화번호 앞번호' }).selectOption(parts.prefix)
  await memberPhoneMiddle(scope).fill(parts.middle)
  await scope.getByRole('textbox', { name: '전화번호 마지막', exact: true }).fill(parts.last)
}

export async function expectMemberPhone(scope: Locator | Page, number: string) {
  const parts = splitSavedPhone(number)
  await expect(scope.getByRole('combobox', { name: '전화번호 앞번호' })).toHaveValue(parts.prefix)
  await expect(memberPhoneMiddle(scope)).toHaveValue(parts.middle)
  await expect(scope.getByRole('textbox', { name: '전화번호 마지막' })).toHaveValue(parts.last)
}
