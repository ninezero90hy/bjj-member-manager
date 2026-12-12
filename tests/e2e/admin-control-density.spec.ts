import { expect, test } from '@playwright/test'
import {
  expectNoHorizontalOverflow,
  mockSettingsLists,
  mockSettingsSession,
} from './settings-fixtures.ts'

test('관리자 공통 작업 버튼의 여백과 기본 설정 보조 글자는 역할별 규격을 따른다', async ({
  page,
}, testInfo) => {
  await mockSettingsSession(page)
  await mockSettingsLists(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/admin/suwon/settings')
  const register = page.getByRole('button', { name: '상품 등록', exact: true })
  const edit = page.getByRole('button', { name: /수정$/ }).first()
  const logout = page.getByRole('button', { name: '로그아웃', exact: true })
  await expect(register).toBeEnabled()
  if (process.env.BJJ_CAPTURE_DENSITY === '1') {
    await page.screenshot({ path: testInfo.outputPath('settings-desktop.png') })
  }
  for (const button of [register, logout, edit]) {
    await expect(button).toHaveCSS('font-size', '14px')
    await expect(button).toHaveCSS('line-height', '20px')
    await expect(button).toHaveCSS('height', '44px')
  }
  await expect(register).toHaveCSS('padding-inline-start', '16px')
  await expect(logout).toHaveCSS('padding-inline-start', '16px')
  await expect(edit).toHaveCSS('padding-inline-start', '12px')
  await expect(page.getByText('상품 변경은 새 구매부터 적용', { exact: false })).toHaveCSS(
    'font-size',
    '12px',
  )
  await register.click()
  const dialog = page.getByRole('dialog')
  const input = dialog.getByRole('textbox', { name: /상품명/ })
  await expect(input).toHaveCSS('font-size', '14px')
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 844 })
    await expect(input).toHaveCSS('font-size', '16px')
    await expectNoHorizontalOverflow(page, dialog)
  }
})

test('없는 관리자 지점의 화면도 같은 조작 크기를 사용한다', async ({ page }) => {
  await page.goto('/admin/synthetic-missing-branch')
  await expect(page.getByRole('heading', { name: '페이지를 찾을 수 없습니다' })).toBeVisible()
  const returnLink = page.getByRole('link', { name: '도장 현황으로 이동' })
  await expect(returnLink).toHaveCSS('font-size', '14px')
  await expect(returnLink).toHaveCSS('height', '44px')
  await expect(returnLink).toHaveCSS('padding-inline-start', '16px')
})
