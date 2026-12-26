import { verifyAdminListScroll } from './admin-list-scroll.ts'
import { adminSaveRetryDialog } from './dialog-actions.ts'
import { contrastRatio } from './colorContrast.js'
import { deviceStates } from './device-fixtures.ts'
import { mkdir, writeFile } from 'node:fs/promises'
import { expect, test, type Locator } from '@playwright/test'
import type { KioskDevice } from '../../src/domain/kioskDevice.ts'
import type { ManagedProduct } from '../../src/domain/productManagement.ts'
import type { MutationReceipt } from '../../workers/business/mutation.ts'

import {
  SUWON,
  SETTINGS_ARTIFACTS,
  PRODUCT,
  DEVICE,
  expectBusyDialogFocus,
  mockSettingsSession,
  mockSettingsLists,
  expectNoHorizontalOverflow,
} from './settings-fixtures.ts'

test('태블릿 네 상태와 모바일 항목의 이름·동작을 함께 표시한다', async ({ page }, testInfo) => {
  await mockSettingsSession(page)
  await mockSettingsLists(page)
  const devices: KioskDevice[] = [
    DEVICE,
    {
      ...DEVICE,
      id: 'pending',
      name: '교체 대기 태블릿',
      version: 2,
      credentialExpiresAt: '2027-01-01T00:00:00.000Z',
    },
    {
      ...DEVICE,
      id: 'connected',
      name: '연결 태블릿',
      version: 2,
      credentialExpiresAt: '2027-01-01T00:00:00.000Z',
      lastUsedAt: '2026-10-10T17:12:42.914Z',
    },
    { ...DEVICE, id: 'revoked', name: '해제 태블릿', revokedAt: '2026-10-11T00:00:00.000Z' },
  ]
  const states = deviceStates(devices).map((state) =>
    state.id === 'connected' ? { ...state, status: 'connected' } : state,
  )
  await page.route('**/api/admin/dojos/rouge-suwon/kiosk-devices', (route) =>
    route.fulfill({
      json: { branchId: SUWON.id, devices, deviceStates: states, persistenceEnabled: true },
    }),
  )
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/admin/suwon/settings')
  await page.getByRole('tab', { name: '출석 태블릿', exact: true }).click()
  const table = page.getByRole('table', { name: '출석 태블릿 목록' })
  await expect(table.getByRole('columnheader', { name: '최근 사용' })).toHaveCount(1)
  const tones = {
    미발급: 'info',
    '연결 확인 대기': 'warning',
    연결됨: 'positive',
    해제됨: 'neutral',
  }
  for (const [label, tone] of Object.entries(tones)) {
    const badge = table.getByText(label, { exact: true })
    await expect(badge).toBeVisible()
    await expect(badge).toHaveClass(new RegExp(`business-status-${tone}`))
  }
  const connectedRow = table.getByRole('row').filter({ hasText: '연결 태블릿' })
  await expect(connectedRow.locator('.device-last-used-label')).toBeVisible()
  await expect(connectedRow.locator('time')).toHaveText('2026년 10월 11일 02:12:42')
  await page.screenshot({ path: testInfo.outputPath('devices-390.png'), fullPage: true })
  const row = table.getByRole('row').filter({ hasText: '교체 대기 태블릿' })
  const button = row.getByRole('button', { name: '교체 대기 태블릿 연결 코드 발급' })
  await button.focus()
  await expect(button).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('dialog')).toContainText('교체 대기 태블릿')
  await page.keyboard.press('Escape')
  await expect(button).toBeFocused()
  await expectNoHorizontalOverflow(page)
  expect(await table.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true)
  await page.setViewportSize({ width: 320, height: 844 })
  const revoke = row.getByRole('button', { name: '교체 대기 태블릿 해제' })
  const credentialBounds = await button.boundingBox()
  const revokeBounds = await revoke.boundingBox()
  expect(credentialBounds?.height).toBeGreaterThanOrEqual(44)
  expect(revokeBounds?.height).toBeGreaterThanOrEqual(44)
  expect((credentialBounds?.x ?? 0) + (credentialBounds?.width ?? 0)).toBeLessThanOrEqual(
    revokeBounds?.x ?? 0,
  )
  expect(await button.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true)
  await expectNoHorizontalOverflow(page)
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.screenshot({ path: testInfo.outputPath('devices-1280.png'), fullPage: true })
})

test('상품 표는 공통 밀도와 조작 크기를 유지하고 긴 상품 원문은 세 폭에서 한 줄과 툴팁으로 확인한다', async ({
  page,
}, testInfo) => {
  await page.addInitScript(() => {
    Object.defineProperty(HTMLElement.prototype, 'showPopover', {
      configurable: true,
      value: undefined,
    })
  })
  await mockSettingsSession(page)
  await mockSettingsLists(page)
  const longProduct: ManagedProduct = {
    ...PRODUCT,
    id: 'synthetic-compact-long-product',
    name: '가상 장기 회원권 상품 이름 줄바꿈 확인용 상품과 별도 수련 혜택을 원문 전체로 표시하는 상품',
  }
  await page.route('**/api/admin/dojos/rouge-suwon/products', (route) =>
    route.fulfill({
      json: {
        branchId: SUWON.id,
        products: [PRODUCT, longProduct],
      },
    }),
  )
  await page.goto('/admin/suwon/settings')
  const table = page.getByRole('table', { name: '회원권 상품 목록', exact: true })
  await expect(table.getByRole('cell', { name: PRODUCT.name, exact: true })).toBeVisible()
  await expect(table.getByRole('columnheader')).toHaveText([
    '상품명',
    '유형',
    '이용 조건',
    '판매 상태',
    '관리',
  ])
  await expect(table.getByText('판매 중', { exact: true }).first()).toHaveClass(
    /business-status-positive/,
  )
  await page.evaluate(() => document.fonts.ready)
  for (const width of [1280, 820, 390]) {
    await page.setViewportSize({ width, height: 900 })
    const normalRow = table.locator('tbody tr').first()
    const measurements = await normalRow.evaluate((row) => ({
      rowHeight: row.getBoundingClientRect().height,
      cells: Array.from(row.querySelectorAll('td'), (cell) => ({
        text: cell.textContent,
        width: cell.getBoundingClientRect().width,
        padding: getComputedStyle(cell).padding,
      })),
      nameWidth: row.querySelector('strong')?.getBoundingClientRect().width,
      nameHeight: row.querySelector('strong')?.getBoundingClientRect().height,
      nameScrollWidth: row.querySelector('strong')?.scrollWidth,
      nameClientWidth: row.querySelector('strong')?.clientWidth,
    }))
    await testInfo.attach(`compact-products-${width}-measurements`, {
      body: JSON.stringify(measurements, null, 2),
      contentType: 'application/json',
    })
    const normalHeight = await normalRow.evaluate((row) => row.getBoundingClientRect().height)
    expect(normalHeight).toBeGreaterThanOrEqual(44)
    expect(normalHeight).toBeLessThanOrEqual(48)
    expect(measurements.nameHeight).toBe(20)
    expect(measurements.nameScrollWidth).toBeLessThanOrEqual(measurements.nameClientWidth ?? 0)
    await expect(normalRow.getByRole('cell').first()).toHaveCSS('font-size', '14px')
    await expect(normalRow.getByRole('cell').first()).toHaveCSS('line-height', '20px')
    await expect(table.getByRole('columnheader').first()).toHaveCSS('font-size', '12px')
    const editBounds = await normalRow.getByRole('button').boundingBox()
    expect(editBounds?.width).toBeGreaterThanOrEqual(44)
    expect(editBounds?.height).toBeGreaterThanOrEqual(44)
    const longName = table
      .getByRole('cell', { name: longProduct.name, exact: true })
      .locator('strong')
    await expect(longName).toHaveText(longProduct.name)
    const clipped = longName.locator('.truncated-text')
    expect((await clipped.boundingBox())?.height).toBe(20)
    expect(await clipped.evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(
      true,
    )
    await clipped.focus()
    const tooltip = page.getByRole('tooltip')
    await expect(tooltip).toHaveText(longProduct.name)
    await clipped.press('Escape')
    await expect(tooltip).toHaveCount(0)
    await page.getByRole('heading', { name: '기본 설정', exact: true }).hover()
    await clipped.hover()
    await expect(tooltip).toHaveText(longProduct.name)
    await table.getByRole('columnheader').first().click()
    await expect(tooltip).toHaveCount(0)
    await expect(normalRow.getByRole('cell', { name: '1개월', exact: true })).toHaveCSS(
      'white-space',
      'nowrap',
    )
    await expectNoHorizontalOverflow(page)
    await page.screenshot({
      path: testInfo.outputPath(`compact-products-long-${width}.png`),
      fullPage: true,
    })
  }
})

test.describe('브라우저 시간대와 태블릿 사용 시각', () => {
  test.use({ timezoneId: 'America/Los_Angeles' })

  test('태블릿 최근 사용은 한국의 다음 날짜로 표시하고 사용 이력 없음과 구분한다', async ({
    page,
  }) => {
    await mockSettingsSession(page)
    await mockSettingsLists(page)
    const devices: KioskDevice[] = [
      { ...DEVICE, lastUsedAt: '2026-10-10T17:12:42.914Z' },
      { ...DEVICE, id: 'synthetic-unused-device', name: '미사용 출석 태블릿' },
    ]
    await page.route('**/api/admin/dojos/rouge-suwon/kiosk-devices', (route) =>
      route.fulfill({
        json: {
          branchId: SUWON.id,
          devices,
          deviceStates: deviceStates(devices),
          persistenceEnabled: true,
        },
      }),
    )
    await page.goto('/admin/suwon/settings')
    await page.getByRole('tab', { name: '출석 태블릿', exact: true }).click()
    const table = page.getByRole('table', { name: '출석 태블릿 목록', exact: true })
    const usedDevice = table.getByRole('row').filter({
      has: page.getByRole('cell', { name: DEVICE.name, exact: true }),
    })
    await expect(usedDevice.locator('time')).toHaveText('2026년 10월 11일 02:12:42')
    await expect(usedDevice.locator('time')).toHaveAttribute('datetime', '2026-10-10T17:12:42.914Z')
    const unusedDevice = table.getByRole('row').filter({
      has: page.getByRole('cell', { name: '미사용 출석 태블릿', exact: true }),
    })
    await expect(unusedDevice.getByRole('cell').nth(1)).toHaveText('—')
  })
})

test('태블릿 해제는 hover·키보드 포커스에서도 위험 색상을 유지하고 해제된 행의 관리 칸은 비어 있다', async ({
  page,
}, testInfo) => {
  await mockSettingsSession(page)
  await mockSettingsLists(page)
  const revokedDevice: KioskDevice = {
    ...DEVICE,
    id: 'synthetic-settings-revoked-device',
    name: '이미 해제된 출석 태블릿',
    version: 2,
    revokedAt: '2026-10-11T01:00:00.000Z',
  }
  const writeRequests: string[] = []
  await page.route('**/api/admin/dojos/rouge-suwon/kiosk-devices**', (route) => {
    if (route.request().method() === 'GET') return route.fallback()
    writeRequests.push(route.request().method())
    return route.fulfill({ status: 400, json: { code: 'INVALID_INPUT' } })
  })
  await page.route('**/api/admin/dojos/rouge-suwon/kiosk-devices', (route) =>
    route.fulfill({
      json: {
        branchId: SUWON.id,
        devices: [DEVICE, revokedDevice],
        deviceStates: deviceStates([DEVICE, revokedDevice]),
        persistenceEnabled: true,
      },
    }),
  )
  const danger = { background: 'rgb(248, 233, 235)', foreground: 'rgb(180, 35, 50)' }
  const dangerHover = { background: 'rgb(240, 211, 214)', foreground: 'rgb(180, 35, 50)' }
  function appearance(control: Locator) {
    return control.evaluate((element) => ({
      background: getComputedStyle(element).backgroundColor,
      foreground: getComputedStyle(element).color,
    }))
  }
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.goto('/admin/suwon/settings')
  await page.getByRole('tab', { name: '출석 태블릿', exact: true }).click()
  const table = page.getByRole('table', { name: '출석 태블릿 목록', exact: true })
  const revoke = table.getByRole('button', { name: `${DEVICE.name} 해제`, exact: true })
  const credential = table.getByRole('button', {
    name: `${DEVICE.name} 연결 코드 발급`,
    exact: true,
  })
  const revokedRow = table.getByRole('row').filter({ hasText: revokedDevice.name })
  await expect(revoke).toBeEnabled()
  await expect(revokedRow.getByRole('cell').last()).toBeEmpty()
  await expect(revokedRow.getByRole('button')).toHaveCount(0)
  await page.mouse.move(0, 0)
  await expect.poll(() => appearance(revoke)).toEqual(danger)
  await page.screenshot({ path: testInfo.outputPath('tablet-revoke-normal.png'), fullPage: true })
  const register = page.getByRole('button', { name: '태블릿 등록', exact: true })
  await register.hover()
  const registerHover = await appearance(register)
  expect(contrastRatio(registerHover.foreground, registerHover.background)).toBeGreaterThanOrEqual(
    4.5,
  )
  await revoke.hover()
  try {
    await expect.poll(() => appearance(revoke)).toEqual(dangerHover)
  } finally {
    await page.screenshot({ path: testInfo.outputPath('tablet-revoke-hover.png'), fullPage: true })
  }
  await credential.hover()
  await expect
    .poll(() => appearance(credential))
    .toEqual({
      background: 'rgb(245, 245, 245)',
      foreground: 'rgb(23, 23, 23)',
    })
  await revoke.hover()
  await credential.focus()
  await page.keyboard.press('Tab')
  await expect(revoke).toBeFocused()
  await expect.poll(() => appearance(revoke)).toEqual(dangerHover)
  await expect(revoke).toHaveCSS('outline-color', 'rgb(82, 82, 82)')
  expect(
    await revoke.evaluate((element) => ({
      keyboardFocus: element.matches(':focus-visible'),
      outlineWidth: getComputedStyle(element).outlineWidth,
      outlineStyle: getComputedStyle(element).outlineStyle,
      outlineColor: getComputedStyle(element).outlineColor,
      outlineOffset: getComputedStyle(element).outlineOffset,
    })),
  ).toEqual({
    keyboardFocus: true,
    outlineWidth: '3px',
    outlineStyle: 'solid',
    outlineColor: 'rgb(82, 82, 82)',
    outlineOffset: '3px',
  })
  await page.screenshot({ path: testInfo.outputPath('tablet-revoke-focus.png'), fullPage: true })
  await revoke.click()
  const dialog = page.getByRole('alertdialog', { name: `${DEVICE.name} 해제`, exact: true })
  await expect(dialog).toBeVisible()
  const confirmation = dialog.getByRole('checkbox', { name: '기기 해제를 확인했습니다' })
  const confirm = dialog.getByRole('button', { name: '해제 확정', exact: true })
  await expect(confirmation).toBeFocused()
  await expect(confirmation).not.toBeChecked()
  await expect(confirm).toBeDisabled()
  expect(
    await confirmation.evaluate((element) => {
      if (!(element instanceof HTMLInputElement)) throw new Error('기기 해제 필수 확인 관측 실패')
      return { required: element.required, valueMissing: element.validity.valueMissing }
    }),
  ).toEqual({ required: true, valueMissing: true })
  await confirmation.press('Enter')
  expect(writeRequests).toEqual([])
  await expect(dialog).toBeVisible()
  await page.mouse.move(0, 0)
  await confirmation.check()
  await expect.poll(() => appearance(confirm)).toEqual(danger)
  await expect(confirmation).toBeChecked()
  await confirm.hover()
  await expect.poll(() => appearance(confirm)).toEqual(dangerHover)
  await dialog.screenshot({ path: testInfo.outputPath('tablet-revoke-confirm-hover.png') })
  await dialog.getByRole('button', { name: '취소', exact: true }).click()
  await expect(dialog).not.toBeVisible()
  await expect(revoke).toBeFocused()
  // 버튼 클릭이 기존 포커스를 옮기지 않는 브라우저도 실제 진입점으로 복귀한다.
  await credential.focus()
  await revoke.dispatchEvent('click')
  await expect(dialog).toBeVisible()
  await expect(confirmation).not.toBeChecked()
  await expect(confirm).toBeDisabled()
  await dialog.getByRole('button', { name: '취소', exact: true }).click()
  await expect(revoke).toBeFocused()
  await revoke.click()
  await expect(dialog).toBeVisible()
  await page.locator('button[aria-label]').evaluateAll((elements, label) => {
    const element = elements.find((item) => item.getAttribute('aria-label') === label)
    if (!(element instanceof HTMLElement)) throw new Error('해제 진입 버튼을 찾지 못했습니다.')
    element.style.display = 'none'
  }, `${DEVICE.name} 해제`)
  await dialog.getByRole('button', { name: '취소', exact: true }).click()
  await expect(page.locator('#main-content')).toBeFocused()
  expect(writeRequests).toEqual([])
})

test('기본설정 시안 1은 두 업무 탭과 목록을 유지하고 모달 재열기·포커스·좁은 화면을 확인한다', async ({
  page,
}) => {
  const pageErrors: string[] = []
  const consoleErrors: string[] = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text())
  })
  await mockSettingsSession(page)
  await mockSettingsLists(page)
  await mkdir(SETTINGS_ARTIFACTS, { recursive: true })
  await page.setViewportSize({ width: 1440, height: 1024 })
  await page.goto('/admin/suwon/settings')
  const tabs = page.getByRole('tablist', { name: '기본 설정 보기', exact: true })
  const productsTab = tabs.getByRole('tab', { name: '회원권 상품', exact: true })
  const devicesTab = tabs.getByRole('tab', { name: '출석 태블릿', exact: true })
  await expect(tabs.getByRole('tab')).toHaveCount(2)
  await expect(productsTab).toHaveAttribute('aria-selected', 'true')
  await expect(page.getByRole('cell', { name: PRODUCT.name, exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: '태블릿 등록', exact: true })).toHaveCount(0)
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expectNoHorizontalOverflow(page)
  await page.screenshot({ path: `${SETTINGS_ARTIFACTS}/implementation-desktop.png` })
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 })
    await expectNoHorizontalOverflow(page)
    const productNameWidth = await page
      .getByRole('cell', { name: PRODUCT.name, exact: true })
      .evaluate((cell) => cell.getBoundingClientRect().width)
    expect(productNameWidth).toBeLessThan(160)
    await expect(productsTab).toBeVisible()
    await expect(devicesTab).toBeVisible()
    await page.screenshot({ path: `${SETTINGS_ARTIFACTS}/implementation-mobile-${width}.png` })
    if (width === 390)
      await page.screenshot({ path: `${SETTINGS_ARTIFACTS}/implementation-mobile.png` })
  }
  await page.setViewportSize({ width: 1440, height: 1024 })
  await productsTab.focus()
  await productsTab.press('ArrowRight')
  await expect(devicesTab).toBeFocused()
  await expect(devicesTab).toHaveAttribute('aria-selected', 'true')
  await devicesTab.press('ArrowRight')
  await expect(productsTab).toBeFocused()
  await productsTab.press('End')
  await expect(devicesTab).toBeFocused()
  await devicesTab.press('Home')
  await expect(productsTab).toBeFocused()
  expect(
    await productsTab.evaluate((tab) => {
      const panel = document.getElementById(tab.getAttribute('aria-controls') ?? '')
      return panel?.getAttribute('aria-labelledby') === tab.id && !panel.hidden
    }),
  ).toBe(true)

  const productPanel = page.getByRole('tabpanel', { name: '회원권 상품', exact: true })
  await expect(productPanel.getByRole('cell', { name: '일반 3개월권', exact: true })).toBeVisible()
  const edit = page.getByRole('button', { name: `${PRODUCT.name} 수정`, exact: true })
  await edit.click()
  const dialog = page.getByRole('dialog', { name: '상품 수정', exact: true })
  const productName = dialog.getByLabel('상품명', { exact: true })
  await expect(productName).toBeFocused()
  await productName.fill('수정 중인 가상 상품')
  await dialog
    .getByRole('textbox', { name: '별도 약정 혜택·판매 조건', exact: true })
    .fill('초안 조건')
  const close = dialog.getByRole('button', { name: '닫기', exact: true })
  const lastButton = dialog.getByRole('button').last()
  await lastButton.focus()
  await page.keyboard.press('Tab')
  await expect(close).toBeFocused()
  await page.keyboard.press('Shift+Tab')
  await expect(lastButton).toBeFocused()
  await page.screenshot({ path: `${SETTINGS_ARTIFACTS}/implementation-product-dialog.png` })
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 })
    await expectNoHorizontalOverflow(page, dialog)
    await dialog.screenshot({
      path: `${SETTINGS_ARTIFACTS}/implementation-product-dialog-${width}.png`,
    })
  }
  await dialog.press('Escape')
  await expect(dialog).not.toBeVisible()
  await expect(edit).toBeFocused()
  await devicesTab.click()
  await expect(page.getByRole('cell', { name: DEVICE.name, exact: true })).toBeVisible()
  await productsTab.click()
  await expect(productPanel.getByRole('cell', { name: '일반 3개월권', exact: true })).toBeVisible()
  await edit.click()
  await expect(productName).toHaveValue(PRODUCT.name)
  await expect(dialog.getByLabel('기본 금액(원)', { exact: true })).toHaveCount(0)
  await expect(
    dialog.getByRole('textbox', { name: '별도 약정 혜택·판매 조건', exact: true }),
  ).toHaveValue(PRODUCT.salesTerms ?? '')
  await close.click()
  await page.getByRole('button', { name: '일반 3개월권 수정', exact: true }).click()
  await expect(productName).toHaveValue('일반 3개월권')
  await close.click()

  await devicesTab.click()
  await page.getByRole('button', { name: '태블릿 등록', exact: true }).click()
  const registration = page.getByRole('dialog', { name: '태블릿 등록', exact: true })
  await registration.getByLabel('기기 이름', { exact: true }).fill('등록 중인 가상 태블릿')
  await registration.getByRole('checkbox').check()
  await registration.getByRole('button', { name: '취소', exact: true }).click()
  await productsTab.click()
  await devicesTab.click()
  await page.getByRole('button', { name: '태블릿 등록', exact: true }).click()
  await expect(registration.getByLabel('기기 이름', { exact: true })).toHaveValue('')
  await expect(registration.getByRole('checkbox')).not.toBeChecked()
  await registration.getByRole('button', { name: '닫기', exact: true }).click()
  await page.goto('/admin/gwangju/settings')
  await page.getByRole('tab', { name: '출석 태블릿', exact: true }).click()
  await page.getByRole('button', { name: '태블릿 등록', exact: true }).click()
  await expect(registration.getByLabel('기기 이름', { exact: true })).toHaveValue('')
  await expect(registration.getByRole('checkbox')).not.toBeChecked()
  await registration.getByRole('button', { name: '닫기', exact: true }).click()
  expect(pageErrors).toEqual([])
  expect(consoleErrors).toEqual([])
  await writeFile(
    `${SETTINGS_ARTIFACTS}/browser-verification.json`,
    JSON.stringify(
      {
        desktopViewport: { width: 1440, height: 1024 },
        mobileWidths: [390, 320],
        pageErrors,
        consoleErrors,
      },
      null,
      2,
    ),
  )
})

test('첫 태블릿 설치 안내와 등록 확인을 좁은 화면에서도 사용할 수 있다', async ({ page }) => {
  await mockSettingsSession(page)
  await mockSettingsLists(page)
  let writes = 0
  await page.route('**/api/admin/dojos/rouge-suwon/kiosk-devices', (route) => {
    if (route.request().method() !== 'GET') {
      writes += 1
      return route.fulfill({ status: 400 })
    }
    return route.fulfill({
      json: { branchId: SUWON.id, devices: [], deviceStates: [], persistenceEnabled: true },
    })
  })
  await page.goto('/admin/suwon/settings')
  await page.getByRole('tab', { name: '출석 태블릿', exact: true }).click()
  await expect(page.getByText('등록된 태블릿이 없습니다.', { exact: true })).toBeVisible()
  await expect(
    page.getByText('태블릿 등록 후 연결 코드를 발급해 해당 지점 태블릿에서 입력해주세요.', {
      exact: true,
    }),
  ).toBeVisible()
  const register = page.getByRole('button', { name: '태블릿 등록', exact: true })
  await register.click()
  const dialog = page.getByRole('dialog', { name: '태블릿 등록', exact: true })
  const name = dialog.getByRole('textbox', { name: '기기 이름', exact: true })
  const checkbox = dialog.getByRole('checkbox')
  await expect(name).toBeFocused()
  await expect(dialog).toHaveAccessibleDescription('출석에 사용할 태블릿을 등록합니다.')
  await expect(dialog).not.toContainText('등록 후 연결 코드를 발급해주세요.')
  for (const width of [1280, 390, 320]) {
    await page.setViewportSize({ width, height: 844 })
    await expectNoHorizontalOverflow(page, dialog)
  }
  await name.fill('미저장 가상 태블릿')
  await name.press('Tab')
  await expect(checkbox).toBeFocused()
  await checkbox.press('Shift+Tab')
  await expect(name).toBeFocused()
  await expect(dialog.getByRole('button', { name: '저장', exact: true })).toBeDisabled()
  await name.press('Enter')
  await dialog.getByRole('button', { name: '취소', exact: true }).click()
  await expect(register).toBeFocused()
  await register.click()
  await dialog.press('Escape')
  await expect(register).toBeFocused()
  expect(writes).toBe(0)
})

test('두 전체 목록에서 기기 저장은 상품 조회와 상품 저장값을 바꾸지 않는다', async ({ page }) => {
  await mockSettingsSession(page)
  const productRequests: string[] = []
  const deviceRequests: string[] = []
  let registered = false
  let failRefresh = true
  let writes = 0
  await page.route('**/api/admin/dojos/rouge-suwon/products', (route) => {
    expect(new URL(route.request().url()).search).toBe('')
    productRequests.push('GET')
    return route.fulfill({
      json: {
        branchId: SUWON.id,
        products: [PRODUCT],
      },
    })
  })
  await page.route('**/api/admin/dojos/rouge-suwon/kiosk-devices', (route) => {
    expect(new URL(route.request().url()).search).toBe('')
    deviceRequests.push('GET')
    if (registered && failRefresh)
      return route.fulfill({ status: 503, json: { code: 'DATABASE_UNAVAILABLE' } })
    return route.fulfill({
      json: {
        branchId: SUWON.id,
        devices: registered
          ? [DEVICE, { ...DEVICE, id: 'synthetic-added-device', name: '추가 태블릿' }]
          : [DEVICE],
        deviceStates: deviceStates(
          registered ? [DEVICE, { ...DEVICE, id: 'synthetic-added-device' }] : [DEVICE],
        ),
        persistenceEnabled: true,
      },
    })
  })
  await page.route('**/api/admin/dojos/rouge-suwon/kiosk-devices', (route) => {
    if (route.request().method() === 'GET') return route.fallback()
    expect(route.request().method()).toBe('POST')
    expect(route.request().postDataJSON()).toEqual({ name: '추가 태블릿' })
    writes += 1
    registered = true
    return route.fulfill({
      json: {
        branchId: SUWON.id,
        targetId: 'synthetic-added-device',
        version: 1,
      } satisfies MutationReceipt,
    })
  })
  await page.goto('/admin/suwon/settings')
  const productTab = page.getByRole('tab', { name: '회원권 상품', exact: true })
  const deviceTab = page.getByRole('tab', { name: '출석 태블릿', exact: true })
  const products = page.getByRole('tabpanel', { name: '회원권 상품', exact: true })
  await expect(products.getByRole('cell', { name: PRODUCT.name, exact: true })).toBeVisible()
  const edit = page.getByRole('button', { name: `${PRODUCT.name} 수정`, exact: true })
  await edit.click()
  const dialog = page.getByRole('dialog', { name: '상품 수정', exact: true })
  await dialog.getByLabel('상품명', { exact: true }).fill('닫아 둔 상품 초안')
  await dialog.getByRole('button', { name: '닫기', exact: true }).click()
  await expect(edit).toBeFocused()
  await deviceTab.click()
  const devices = page.getByRole('tabpanel', { name: '출석 태블릿', exact: true })
  await expect(devices.getByRole('cell', { name: DEVICE.name, exact: true })).toBeVisible()
  const productsBeforeSave = [...productRequests]
  const devicesBeforeSave = [...deviceRequests]
  await page.getByRole('button', { name: '태블릿 등록', exact: true }).click()
  const registration = page.getByRole('dialog', { name: '태블릿 등록', exact: true })
  await registration.getByLabel('기기 이름', { exact: true }).fill('추가 태블릿')
  await registration.getByRole('checkbox').check()
  await registration.getByRole('button', { name: '저장', exact: true }).click()
  await expect(registration).toHaveCount(0)
  const deviceNotice = devices
    .getByRole('status')
    .filter({ hasText: '태블릿 변경이 저장되었습니다.' })
  await expect(deviceNotice).toHaveText('태블릿 변경이 저장되었습니다.')
  await expect(devices.getByText('등록한 태블릿의 연결 코드를 발급해주세요.')).toBeVisible()
  await expect(devices.getByRole('alert').locator('p')).toHaveText(
    '기기 목록을 불러오지 못했습니다. 다시 확인해주세요.',
  )
  expect(writes).toBe(1)
  failRefresh = false
  await devices.getByRole('button', { name: '목록 다시 조회', exact: true }).click()
  await expect(devices.getByRole('cell', { name: '추가 태블릿', exact: true })).toBeVisible()
  await expect(deviceNotice).toHaveText('태블릿 변경이 저장되었습니다.')
  await expect(deviceNotice).toBeFocused()
  expect(writes).toBe(1)
  await expect(devices.getByRole('cell', { name: DEVICE.name, exact: true })).toBeVisible()
  expect(deviceRequests).toEqual([...devicesBeforeSave, 'GET', 'GET'])
  expect(productRequests).toEqual(productsBeforeSave)
  await productTab.click()
  await expect(products.getByRole('cell', { name: PRODUCT.name, exact: true })).toBeVisible()
  await edit.click()
  await expect(dialog.getByLabel('상품명', { exact: true })).toHaveValue(PRODUCT.name)
  expect(productRequests).toEqual(productsBeforeSave)
  expect(deviceRequests).toEqual([...devicesBeforeSave, 'GET', 'GET'])
})

test('상품 수정 모달은 저장 중·미확정에 닫기를 막고 같은 입력·키 확인 뒤 목록을 갱신한다', async ({
  page,
}) => {
  await mockSettingsSession(page)
  await mockSettingsLists(page)
  const salesTerms = '기존 판매 조건\n추가 안내'
  let product = { ...PRODUCT, weeklyAttendanceDays: 3, salesTerms }
  let listRequests = 0
  const saves: { body: string; key: string }[] = []
  let releaseFirstSave: () => void = () => undefined
  const pendingFirstSave = new Promise<void>((resolve) => {
    releaseFirstSave = resolve
  })
  await page.route('**/api/admin/dojos/rouge-suwon/products', (route) => {
    listRequests += 1
    return route.fulfill({
      json: {
        branchId: SUWON.id,
        products: [product],
      },
    })
  })
  await page.route(`**/api/admin/dojos/rouge-suwon/products/${PRODUCT.id}`, async (route) => {
    expect(route.request().method()).toBe('PATCH')
    saves.push({
      body: route.request().postData() ?? '',
      key: route.request().headers()['idempotency-key'] ?? '',
    })
    expect(JSON.parse(saves[saves.length - 1].body)).toEqual({
      name: '수정 확정 상품',
      type: 'months',
      durationMonths: 1,
      weeklyAttendanceDays: 3,
      isActive: true,
      salesTerms,
      version: 1,
    })
    expect(saves[saves.length - 1].key).not.toBe('')
    if (saves.length === 1) {
      await pendingFirstSave
      await route
        .fulfill({ status: 503, json: { code: 'DATABASE_UNAVAILABLE' } })
        .catch(() => undefined)
      return
    }
    expect(saves[1]).toEqual(saves[0])
    product = { ...product, name: '수정 확정 상품', version: 2 }
    await route.fulfill({ json: { branchId: SUWON.id, targetId: PRODUCT.id, version: 2 } })
  })
  try {
    await page.goto('/admin/suwon/settings')
    await page.getByRole('button', { name: `${PRODUCT.name} 수정`, exact: true }).click()
    const listsBeforeSave = listRequests
    const dialog = page.getByRole('dialog', { name: '상품 수정', exact: true })
    await expect(dialog.getByLabel('주 출석 가능일')).toHaveValue('3')
    const terms = dialog.getByLabel('별도 약정 혜택·판매 조건', { exact: true })
    await expect(terms).toHaveJSProperty('tagName', 'INPUT')
    await expect(terms).toHaveValue('기존 판매 조건 추가 안내')
    await dialog.getByLabel('상품명', { exact: true }).fill('수정 확정 상품')
    await dialog.getByRole('button', { name: '저장', exact: true }).click()
    await expect.poll(() => saves.length).toBe(1)
    const close = dialog.getByRole('button', { name: '닫기', exact: true })
    const cancel = dialog.getByRole('button', { name: '취소', exact: true })
    await expect(close).toBeDisabled()
    await expect(cancel).toBeDisabled()
    await dialog.press('Escape')
    await expect(dialog).toBeVisible()
    releaseFirstSave()
    await expect(adminSaveRetryDialog(page)).toBeVisible()
    await expect(page.getByText('상품 저장이 완료되었습니다.', { exact: true })).toHaveCount(0)
    expect(listRequests).toBe(listsBeforeSave)
    await expect(dialog.getByLabel('상품명', { exact: true })).toBeDisabled()
    await expect(close).toBeDisabled()
    await expect(cancel).toBeDisabled()
    await dialog.press('Escape')
    await expect(dialog).toBeVisible()
    await adminSaveRetryDialog(page)
      .getByRole('button', { name: '같은 요청 다시 보내기', exact: true })
      .click()
    await expect(dialog).not.toBeVisible()
    await expect(page.getByRole('cell', { name: '수정 확정 상품', exact: true })).toBeVisible()
    await expect.poll(() => listRequests).toBe(listsBeforeSave + 1)
    expect(saves).toHaveLength(2)
  } finally {
    releaseFirstSave()
  }
})

test('전환 전에 열어둔 설정의 발급 안내는 전환 전후 정책을 함께 표시한다', async ({ page }) => {
  await mockSettingsSession(page)
  await mockSettingsLists(page)
  let persistenceEnabled = false
  await page.route('**/api/admin/dojos/rouge-suwon/kiosk-devices', (route) =>
    route.fulfill({
      json: {
        branchId: SUWON.id,
        devices: [DEVICE],
        deviceStates: deviceStates([DEVICE]),
        persistenceEnabled,
      },
    }),
  )
  await page.route(`**/kiosk-devices/${DEVICE.id}/credentials`, (route) => {
    expect(persistenceEnabled).toBe(true)
    return route.fulfill({ json: { branchId: SUWON.id, targetId: DEVICE.id, version: 2 } })
  })
  await page.goto('/admin/suwon/settings')
  await page.getByRole('tab', { name: '출석 태블릿', exact: true }).click()
  await page.getByRole('button', { name: `${DEVICE.name} 연결 코드 발급`, exact: true }).click()
  const confirmation = page.getByRole('dialog')
  await confirmation.getByRole('checkbox').check()
  persistenceEnabled = true
  await confirmation.getByRole('button', { name: '연결 코드 발급 확정', exact: true }).click()
  const receipt = page.getByRole('dialog', { name: '연결 코드 전달' })
  await expect(receipt).toContainText('전환 전에는 발급 후 90일 제한이 적용됩니다.')
  await expect(receipt).toContainText('해제하거나 코드를 교체할 때까지 유지됩니다.')
  await expect(receipt).toContainText('전환 시점에 유효한 기존 코드에도 적용됩니다.')
  await expect(receipt.getByText('만료 시각', { exact: true })).toHaveCount(0)
})

test('전체 상품과 태블릿의 마지막 행까지 표시하고 관리할 수 있다', async ({ page }) => {
  await mockSettingsSession(page)
  const products: ManagedProduct[] = Array.from({ length: 21 }, (_, index) => ({
    ...PRODUCT,
    id: `settings-product-${index}`,
    name: `상품 ${String(index).padStart(2, '0')}`,
    isActive: index === 20,
  }))
  const devices: KioskDevice[] = Array.from({ length: 27 }, (_, index) => ({
    ...DEVICE,
    id: `settings-device-${index}`,
    name: `태블릿 ${String(index).padStart(2, '0')}`,
  }))
  const productResponse = { branchId: SUWON.id, products } satisfies {
    branchId: string
    products: ManagedProduct[]
  }
  const deviceResponse = {
    branchId: SUWON.id,
    devices,
    deviceStates: deviceStates(devices),
    persistenceEnabled: true,
  } satisfies {
    branchId: string
    devices: KioskDevice[]
    deviceStates: ReturnType<typeof deviceStates>
    persistenceEnabled: boolean
  }
  await page.route('**/api/admin/dojos/rouge-suwon/products', (route) =>
    route.fulfill({ json: productResponse }),
  )
  await page.route('**/api/admin/dojos/rouge-suwon/kiosk-devices', (route) =>
    route.fulfill({ json: deviceResponse }),
  )
  await page.goto('/admin/suwon/settings')
  const productsTable = page.getByRole('table', { name: '회원권 상품 목록' })
  await expect(productsTable.locator('tbody tr')).toHaveCount(21)
  const productPanel = page.getByRole('region', { name: '회원권 상품 관리' })
  const devicePanel = page.getByRole('region', { name: '출석 태블릿 관리' })
  const productsTab = page.getByRole('tab', { name: '회원권 상품' })
  const devicesTab = page.getByRole('tab', { name: '출석 태블릿' })
  const footer = page.getByRole('contentinfo')
  const bottom = (region: Locator) =>
    region.evaluate((element) => Math.round(element.getBoundingClientRect().bottom))
  for (const { width, height } of [
    { width: 820, height: 900 },
    { width: 1280, height: 600 },
    { width: 1440, height: 760 },
    { width: 1920, height: 900 },
  ]) {
    await page.setViewportSize({ width, height })
    await productsTab.click()
    const productBottom = await bottom(productPanel)
    const footerTop = await footer.evaluate((element) => element.getBoundingClientRect().top)
    const mainBottomPadding = await page
      .getByRole('main')
      .evaluate((element) => Number.parseFloat(getComputedStyle(element).paddingBottom))
    expect(productBottom).toBe(Math.round(footerTop - mainBottomPadding))
    expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBeLessThanOrEqual(
      height,
    )
    await devicesTab.click()
    expect(await bottom(devicePanel)).toBe(productBottom)
  }
  const productScroll = page.getByRole('region', { name: '회원권 상품 표 스크롤' })
  const devicesTable = page.getByRole('table', { name: '출석 태블릿 목록' })
  await expect(devicesTable.locator('tbody tr')).toHaveCount(27)
  const deviceScroll = page.getByRole('region', { name: '출석 태블릿 표 스크롤' })
  await verifyAdminListScroll(
    page,
    'settings-devices',
    devicesTable.locator('tbody tr').last(),
    'list',
  )
  await productsTab.click()
  await verifyAdminListScroll(
    page,
    'settings-products',
    productsTable.locator('tbody tr').last(),
    'list',
  )

  const touch = await page.context().newCDPSession(page)
  await touch.send('Emulation.setTouchEmulationEnabled', { enabled: true })
  try {
    for (const tab of [
      {
        button: productsTab,
        list: productScroll,
        action: page.getByRole('button', { name: '상품 20 수정' }),
        dialog: page.getByRole('dialog', { name: '상품 수정', exact: true }),
      },
      {
        button: devicesTab,
        list: deviceScroll,
        action: page.getByRole('button', { name: '태블릿 26 연결 코드 발급' }),
        dialog: page.getByRole('dialog', { name: '태블릿 26 연결 코드 발급·교체' }),
      },
    ]) {
      await tab.button.click()
      await tab.list.evaluate((element) => {
        element.scrollTop = 0
      })
      await tab.list.focus()
      await page.keyboard.press('End')
      await expect(tab.action).toBeInViewport({ ratio: 1 })
      await tab.list.evaluate((element) => {
        element.scrollTop = 0
      })
      await tab.list.hover()
      await page.mouse.wheel(0, 3000)
      await expect(tab.action).toBeInViewport({ ratio: 1 })
      await tab.list.evaluate((element) => {
        element.scrollTop = 0
      })
      const bounds = await tab.list.boundingBox()
      if (!bounds) throw new Error('목록 스크롤 영역을 찾을 수 없습니다.')
      const x = Math.round(bounds.x + bounds.width / 2)
      const start = Math.round(bounds.y + bounds.height - 20)
      const end = Math.round(bounds.y + 28)
      // 스크롤 영역 안에서 터치를 시작하고 끝내 실제 마지막 행까지 이동한다.
      for (let swipe = 0; swipe < 8; swipe += 1) {
        const atEnd = await tab.list.evaluate(
          (element) => element.scrollHeight - element.clientHeight - element.scrollTop <= 1,
        )
        if (atEnd) break
        await touch.send('Input.dispatchTouchEvent', {
          type: 'touchStart',
          touchPoints: [{ x, y: start }],
        })
        await touch.send('Input.dispatchTouchEvent', {
          type: 'touchMove',
          touchPoints: [{ x, y: start - 24 }],
        })
        await touch.send('Input.dispatchTouchEvent', {
          type: 'touchMove',
          touchPoints: [{ x, y: end }],
        })
        await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
        await page.evaluate(
          () =>
            new Promise<void>((resolve) =>
              requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
            ),
        )
      }
      await expect(tab.action).toBeInViewport({ ratio: 1 })
      await tab.action.click()
      await expect(tab.dialog).toBeVisible()
      await tab.dialog.getByRole('button', { name: '닫기' }).click()
      await expect(tab.action).toBeFocused()
    }
  } finally {
    await touch.send('Emulation.setTouchEmulationEnabled', { enabled: false })
    await touch.detach()
  }
  await page.setViewportSize({ width: 1280, height: 360 })
  await expectNoHorizontalOverflow(page)
  await verifyAdminListScroll(
    page,
    'settings-devices',
    devicesTable.locator('tbody tr').last(),
    'page-and-list',
  )
  await productsTab.click()
  await verifyAdminListScroll(
    page,
    'settings-products',
    productsTable.locator('tbody tr').last(),
    'page-and-list',
  )
  await devicesTab.click()
  for (const viewport of [
    { width: 320, height: 844 },
    { width: 390, height: 844 },
  ]) {
    await page.setViewportSize(viewport)
    await expectNoHorizontalOverflow(page)
    await verifyAdminListScroll(
      page,
      'settings-devices',
      devicesTable.locator('tbody tr').last(),
      'page',
    )
    expect(await deviceScroll.evaluate((element) => element.scrollHeight)).toBeLessThanOrEqual(
      await deviceScroll.evaluate((element) => element.clientHeight),
    )
  }
})

test('확정된 상품 저장 뒤 조회 실패는 저장을 재전송하지 않고 명시적으로 복구한다', async ({
  page,
}) => {
  await mockSettingsSession(page)
  await mockSettingsLists(page)
  let saved = false
  let failRefresh = true
  let writes = 0
  await page.route('**/api/admin/dojos/rouge-suwon/products', (route) => {
    if (saved && failRefresh)
      return route.fulfill({ status: 503, json: { code: 'DATABASE_UNAVAILABLE' } })
    const products: ManagedProduct[] = [
      saved ? { ...PRODUCT, name: '저장된 상품', version: 2 } : PRODUCT,
    ]
    const body = { branchId: SUWON.id, products } satisfies {
      branchId: string
      products: ManagedProduct[]
    }
    return route.fulfill({ json: body })
  })
  await page.route(`**/api/admin/dojos/rouge-suwon/products/${PRODUCT.id}`, (route) => {
    writes += 1
    saved = true
    return route.fulfill({
      json: { branchId: SUWON.id, targetId: PRODUCT.id, version: 2 } satisfies MutationReceipt,
    })
  })
  await page.goto('/admin/suwon/settings')
  await page.getByRole('button', { name: `${PRODUCT.name} 수정` }).click()
  const dialog = page.getByRole('dialog', { name: '상품 수정', exact: true })
  await dialog.getByLabel('상품명').fill('저장된 상품')
  await dialog.getByRole('button', { name: '저장', exact: true }).click()
  const productNotice = page.getByText('상품 저장이 완료되었습니다.', { exact: true })
  await expect(productNotice).toBeVisible()
  await expect(page.getByRole('alert').locator('p')).toHaveText(
    '상품 목록을 불러오지 못했습니다. 다시 확인해주세요.',
  )
  expect(writes).toBe(1)
  failRefresh = false
  await page.getByRole('button', { name: '목록 다시 조회' }).click()
  await expect(page.getByRole('cell', { name: '저장된 상품', exact: true })).toBeVisible()
  await expect(productNotice).toBeVisible()
  await expect(productNotice).toBeFocused()
  expect(writes).toBe(1)
  await page.goto('/admin/gwangju/settings')
  await expect(page.getByText('상품 저장이 완료되었습니다.', { exact: true })).toHaveCount(0)
})

test('확정된 상품 등록 뒤 목록 재조회는 등록을 반복하지 않는다', async ({ page }) => {
  await mockSettingsSession(page)
  await mockSettingsLists(page)
  let created = false
  let failRefresh = true
  let writes = 0
  await page.route('**/api/admin/dojos/rouge-suwon/products', (route) => {
    if (route.request().method() === 'POST') {
      writes += 1
      created = true
      return route.fulfill({
        json: {
          branchId: SUWON.id,
          targetId: 'synthetic-new-product',
          version: 1,
        } satisfies MutationReceipt,
      })
    }
    if (created && failRefresh)
      return route.fulfill({ status: 503, json: { code: 'DATABASE_UNAVAILABLE' } })
    const products: ManagedProduct[] = created
      ? [{ ...PRODUCT, id: 'synthetic-new-product', name: '등록 상품' }]
      : [PRODUCT]
    return route.fulfill({
      json: { branchId: SUWON.id, products } satisfies {
        branchId: string
        products: ManagedProduct[]
      },
    })
  })
  await page.goto('/admin/suwon/settings')
  await page.getByRole('button', { name: '상품 등록', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '상품 등록', exact: true })
  await dialog.getByLabel('상품명').fill('등록 상품')
  await dialog.getByRole('button', { name: '저장', exact: true }).click()
  const notice = page.getByText('상품 저장이 완료되었습니다.', { exact: true })
  await expect(notice).toBeVisible()
  await expect(page.getByRole('alert').locator('p')).toHaveText(
    '상품 목록을 불러오지 못했습니다. 다시 확인해주세요.',
  )
  expect(writes).toBe(1)
  failRefresh = false
  await page.getByRole('button', { name: '목록 다시 조회', exact: true }).click()
  await expect(page.getByRole('cell', { name: '등록 상품', exact: true })).toBeVisible()
  await expect(notice).toBeFocused()
  expect(writes).toBe(1)
})

test('확정된 태블릿 해제 뒤 목록 재조회는 해제를 반복하지 않는다', async ({ page }) => {
  await mockSettingsSession(page)
  await mockSettingsLists(page)
  let revoked = false
  let failRefresh = true
  let writes = 0
  let releaseRevoke: () => void = () => undefined
  const pendingRevoke = new Promise<void>((resolve) => {
    releaseRevoke = resolve
  })
  await page.route('**/api/admin/dojos/rouge-suwon/kiosk-devices', (route) => {
    if (revoked && failRefresh)
      return route.fulfill({ status: 503, json: { code: 'DATABASE_UNAVAILABLE' } })
    const devices: KioskDevice[] = [
      revoked ? { ...DEVICE, version: 2, revokedAt: '2026-10-11T00:00:00.000Z' } : DEVICE,
    ]
    return route.fulfill({
      json: {
        branchId: SUWON.id,
        devices,
        deviceStates: deviceStates(devices),
        persistenceEnabled: true,
      },
    })
  })
  await page.route(`**/api/admin/dojos/rouge-suwon/kiosk-devices/${DEVICE.id}`, async (route) => {
    expect(route.request().method()).toBe('DELETE')
    writes += 1
    await pendingRevoke
    revoked = true
    return route.fulfill({
      json: { branchId: SUWON.id, targetId: DEVICE.id, version: 2 } satisfies MutationReceipt,
    })
  })
  await page.goto('/admin/suwon/settings')
  await page.getByRole('tab', { name: '출석 태블릿', exact: true }).click()
  const revoke = page.getByRole('button', { name: `${DEVICE.name} 해제`, exact: true })
  await revoke.click()
  const dialog = page.getByRole('alertdialog', { name: `${DEVICE.name} 해제`, exact: true })
  const warning =
    '해제하면 이 태블릿에서 회원 조회와 출석을 할 수 없습니다. 기존 출석 기록은 보존합니다.'
  for (const width of [320, 390, 1280]) {
    await page.setViewportSize({ width, height: 900 })
    await expect(dialog).toHaveAccessibleDescription('출석 태블릿의 연결을 해제합니다.')
    await expect(dialog.locator('dt')).toHaveText(['기기 이름', '연결 상태'])
    await expect(dialog.getByText(warning, { exact: true })).toHaveCount(1)
    await expectNoHorizontalOverflow(page, dialog)
  }
  await expect(
    dialog.getByText('이 태블릿의 출석 이용을 중지합니다.', { exact: true }),
  ).toHaveCount(0)
  const checkbox = dialog.getByRole('checkbox')
  const confirm = dialog.getByRole('button', { name: '해제 확정', exact: true })
  await expect(confirm).toBeDisabled()
  await expect(checkbox).toBeFocused()
  await dialog.getByRole('button', { name: '취소', exact: true }).click()
  await expect(revoke).toBeFocused()
  await revoke.click()
  await dialog.press('Escape')
  await expect(revoke).toBeFocused()
  expect(writes).toBe(0)
  await revoke.click()
  await checkbox.check()
  await confirm.click()
  try {
    await expect.poll(() => writes).toBe(1)
    await expect(dialog.getByRole('checkbox')).toBeDisabled()
    await expect(dialog.getByRole('button', { name: '닫기', exact: true })).toBeDisabled()
    await expect(confirm).toBeDisabled()
    await expect(adminSaveRetryDialog(page)).toHaveCount(0)
    await expectBusyDialogFocus(page, dialog)
    expect(writes).toBe(1)
  } finally {
    releaseRevoke()
  }
  const notice = page.getByText('태블릿 변경이 저장되었습니다.', { exact: true })
  await expect(notice).toBeVisible()
  await expect(notice).toBeFocused()
  await expect(page.getByRole('alert').locator('p')).toHaveText(
    '기기 목록을 불러오지 못했습니다. 다시 확인해주세요.',
  )
  expect(writes).toBe(1)
  failRefresh = false
  await page.getByRole('button', { name: '목록 다시 조회', exact: true }).click()
  await expect(page.getByRole('cell', { name: '해제됨', exact: true })).toBeVisible()
  await expect(notice).toBeFocused()
  expect(writes).toBe(1)
})

test('상품 조회 권한이 바뀌면 이전 저장 안내를 표시하지 않는다', async ({ page }) => {
  await mockSettingsSession(page)
  await mockSettingsLists(page)
  let saved = false
  let revokedAccess = false
  await page.route('**/api/admin/dojos/rouge-suwon/products', (route) => {
    if (revokedAccess) return route.fulfill({ status: 403, json: { code: 'FORBIDDEN' } })
    if (saved) return route.fulfill({ status: 503, json: { code: 'DATABASE_UNAVAILABLE' } })
    const products: ManagedProduct[] = [PRODUCT]
    return route.fulfill({
      json: { branchId: SUWON.id, products } satisfies {
        branchId: string
        products: ManagedProduct[]
      },
    })
  })
  await page.route(`**/api/admin/dojos/rouge-suwon/products/${PRODUCT.id}`, (route) => {
    saved = true
    return route.fulfill({
      json: { branchId: SUWON.id, targetId: PRODUCT.id, version: 2 } satisfies MutationReceipt,
    })
  })
  await page.goto('/admin/suwon/settings')
  await page.getByRole('button', { name: `${PRODUCT.name} 수정`, exact: true }).click()
  await page
    .getByRole('dialog', { name: '상품 수정', exact: true })
    .getByRole('button', { name: '저장', exact: true })
    .click()
  await expect(page.getByText('상품 저장이 완료되었습니다.', { exact: true })).toBeVisible()
  await expect(page.getByRole('alert').locator('p')).toHaveText(
    '상품 목록을 불러오지 못했습니다. 다시 확인해주세요.',
  )
  revokedAccess = true
  await page.getByRole('button', { name: '목록 다시 조회', exact: true }).click()
  await expect(page.getByText('상품 저장이 완료되었습니다.', { exact: true })).toHaveCount(0)
})

test('상품 유형별 입력은 주 출석 가능일과 총 횟수를 구분한다', async ({ page }) => {
  await mockSettingsSession(page)
  await mockSettingsLists(page)
  await page.goto('/admin/suwon/settings')
  await page.getByRole('button', { name: '상품 등록', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '상품 등록', exact: true })
  const weeklyDays = dialog.getByLabel('주 출석 가능일')
  await dialog.getByLabel('상품명').fill('취소할 가상 상품')
  await weeklyDays.selectOption('3')
  await dialog.press('Escape')
  await expect(dialog).toHaveCount(0)
  await page.getByRole('button', { name: '상품 등록', exact: true }).click()
  await expect(dialog.getByLabel('상품명')).toHaveValue('')
  await expect(weeklyDays).toHaveValue('7')
  await expect(weeklyDays).toHaveAccessibleDescription('한국 시간 월요일~일요일 기준')
  await expect(
    dialog.locator('[data-notice-tone="info"]').filter({ hasText: '한국 시간 월요일~일요일 기준' }),
  ).toBeVisible()
  await expect(weeklyDays.locator('option')).toHaveCount(7)
  expect(
    await weeklyDays
      .locator('option')
      .evaluateAll((options) => options.map((option) => option.getAttribute('value'))),
  ).toEqual(['1', '2', '3', '4', '5', '6', '7'])
  await dialog.getByLabel('상품명').fill('가상 주3회 상품')
  await expect(weeklyDays).toHaveValue('7')
  await weeklyDays.selectOption('3')
  const months = dialog.getByLabel('이용 개월 수')
  await expect(months).toHaveValue('1')
  await months.fill('')
  const productType = dialog.getByLabel('상품 유형')
  await productType.selectOption('sessions')
  await expect(weeklyDays).toHaveCount(0)
  await expect(months).toHaveCount(0)
  const sessions = dialog.getByLabel('총 횟수')
  await expect(sessions).toHaveValue('1')
  await sessions.fill('')
  await productType.selectOption('months')
  await expect(months).toHaveValue('1')
  await expect(weeklyDays).toHaveValue('7')
  await expect(sessions).toHaveCount(0)
})

for (const type of ['months', 'sessions'] as const) {
  const fieldName = type === 'months' ? '이용 개월 수' : '총 횟수'
  const existingTerms =
    type === 'months'
      ? { type, durationMonths: 3, weeklyAttendanceDays: 3 }
      : { type, totalSessions: 3 }

  for (const mode of ['등록', '수정'] as const) {
    test(`상품 ${mode}의 ${fieldName}는 공란을 유지하고 양의 정수만 저장한다`, async ({ page }) => {
      await mockSettingsSession(page)
      await mockSettingsLists(page)
      const isEdit = mode === '수정'
      const existing: ManagedProduct = {
        id: PRODUCT.id,
        branchId: SUWON.id,
        name: '기존 가상 상품',
        isActive: true,
        salesTerms: '',
        version: 1,
        ...existingTerms,
      }
      const name = '저장된 가상 상품'
      const savedTerms =
        type === 'months'
          ? { type, durationMonths: 5, weeklyAttendanceDays: isEdit ? 3 : 7 }
          : { type, totalSessions: 5 }
      const saved: ManagedProduct = {
        ...existing,
        name,
        ...savedTerms,
        version: isEdit ? 2 : 1,
      }
      const collection = `/api/admin/dojos/${SUWON.id}/products`
      const individual = `${collection}/${existing.id}`
      const mutations: { method: string; path: string; body: unknown }[] = []
      const initialProducts = isEdit ? [existing] : []
      let listedAfterSave = false

      await page.route(
        (url) => [collection, individual].includes(url.pathname),
        (route) => {
          const request = route.request()
          const method = request.method()
          if (method === 'GET') {
            listedAfterSave = mutations.length > 0
            return route.fulfill({
              json: {
                branchId: SUWON.id,
                products: listedAfterSave ? [saved] : initialProducts,
              },
            })
          }
          mutations.push({
            method,
            path: new URL(request.url()).pathname,
            body: request.postDataJSON(),
          })
          return route.fulfill({
            json: { branchId: SUWON.id, targetId: saved.id, version: saved.version },
          })
        },
      )

      await page.goto('/admin/suwon/settings')
      const open = page.getByRole('button', {
        name: isEdit ? `${existing.name} 수정` : '상품 등록',
        exact: true,
      })
      await open.click()
      const dialog = page.getByRole('dialog', { name: `상품 ${mode}`, exact: true })
      await dialog.getByLabel('상품명', { exact: true }).fill(name)
      if (!isEdit && type === 'sessions') await dialog.getByLabel('상품 유형').selectOption(type)
      const count = dialog.getByRole('spinbutton', { name: fieldName, exact: true })
      const save = dialog.getByRole('button', { name: '저장', exact: true })
      await expect(count).toHaveValue(isEdit ? '3' : '1')

      await count.press('ControlOrMeta+A')
      await count.press('Backspace')
      await expect(count).toHaveValue('')
      await count.press('Tab')
      await expect(count).not.toBeFocused()
      await expect(count).toHaveValue('')
      if (isEdit) {
        await dialog.getByRole('button', { name: '취소', exact: true }).click()
        await expect(dialog).toBeHidden()
        await open.click()
        await expect(count).toHaveValue('3')
        await expect(dialog.getByLabel('상품명', { exact: true })).toHaveValue(existing.name)
        await dialog.getByLabel('상품명', { exact: true }).fill(name)
        await count.clear()
      }
      await count.focus()
      await expect(count).toHaveValue('')
      await save.click()
      await expect(count).toBeFocused()
      expect(
        await count.evaluate((element: HTMLInputElement) => element.validity.valueMissing),
      ).toBe(true)

      for (const invalid of ['-1', '1.5', '1.0000000000000001', '1e0', '9007199254740992', '0']) {
        await count.fill(invalid)
        await expect(count).toHaveValue(invalid)
        await save.click()
        await expect(count).toBeFocused()
      }
      expect(mutations).toHaveLength(0)

      await count.press('ControlOrMeta+A')
      await count.press('Backspace')
      await count.press('Tab')
      await expect(count).not.toBeFocused()
      await count.focus()
      await expect(count).toHaveValue('')
      await count.fill('5')
      await save.click()
      await expect(dialog).toBeHidden()
      const row = page
        .getByRole('row')
        .filter({ has: page.getByRole('cell', { name, exact: true }) })
      await expect(
        row.getByRole('cell', { name: type === 'months' ? '5개월' : '5회', exact: true }),
      ).toBeVisible()
      expect(listedAfterSave).toBe(true)
      expect(mutations).toEqual([
        {
          method: isEdit ? 'PATCH' : 'POST',
          path: isEdit ? individual : collection,
          body: {
            name,
            isActive: true,
            salesTerms: '',
            ...savedTerms,
            ...(isEdit ? { version: 1 } : {}),
          },
        },
      ])
    })
  }
}

for (const code of ['CONFLICT', 'VERSION_CONFLICT']) {
  test(`상품 ${code} 뒤 조회가 실패하면 320px에서도 초안을 보존하고 최신 내용만 다시 조회한다`, async ({
    page,
  }, testInfo) => {
    await mockSettingsSession(page)
    await mockSettingsLists(page)
    let writes = 0
    let deviceReads = 0
    let rejectLookup = false
    let product = PRODUCT
    await page.route('**/api/admin/dojos/rouge-suwon/kiosk-devices', (route) => {
      deviceReads += 1
      return route.fallback()
    })
    await page.route('**/api/admin/dojos/rouge-suwon/products', (route) => {
      if (rejectLookup) {
        rejectLookup = false
        return route.fulfill({ status: 503, json: { code: 'DATABASE_UNAVAILABLE' } })
      }
      return route.fulfill({ json: { branchId: SUWON.id, products: [product] } })
    })
    await page.route(`**/products/${PRODUCT.id}`, (route) => {
      writes += 1
      rejectLookup = true
      product = { ...product, name: '먼저 저장된 가상 상품', version: 2 }
      return route.fulfill({ status: 409, json: { code } })
    })
    await page.setViewportSize({ width: 320, height: 680 })
    await page.goto('/admin/suwon/settings')
    await page.getByRole('button', { name: `${PRODUCT.name} 수정`, exact: true }).click()
    const form = page.getByRole('dialog', { name: '상품 수정', exact: true })
    await form.getByLabel('상품명', { exact: true }).fill('보존할 상품 초안')
    await form.getByRole('button', { name: '저장', exact: true }).click()
    const warning = page.getByRole('alertdialog', { name: '이번 변경은 저장되지 않았어요.' })
    const lookupError = '최신 내용을 불러오지 못했어요. 잠시 후 다시 조회해 주세요.'
    if (code === 'VERSION_CONFLICT') {
      await expect(warning).toHaveAccessibleDescription(lookupError)
      await expectNoHorizontalOverflow(page)
      await page.screenshot({ path: testInfo.outputPath('219-reload-failure-320.png') })
      await warning.getByRole('button', { name: '확인', exact: true }).click()
    }
    if (code === 'CONFLICT') {
      await expect(form.getByRole('alert')).toHaveText(lookupError)
      await expect(warning).toHaveCount(0)
    }
    await expect(form.getByLabel('상품명', { exact: true })).toHaveValue('보존할 상품 초안')
    await expect(form.getByRole('button', { name: '저장', exact: true })).toBeDisabled()
    const refresh = form.getByRole('button', { name: '최신 정보 다시 조회', exact: true })
    const deviceReadsBeforeRefresh = deviceReads
    if (code === 'VERSION_CONFLICT')
      await form.getByRole('button', { name: '닫기', exact: true }).click()
    if (code === 'CONFLICT') {
      await refresh.click()
      await expect(warning).toHaveAccessibleDescription(
        '다른 화면에서 먼저 저장한 내용이 있으니 최신 내용을 확인한 뒤 다시 저장해 주세요.',
      )
      await warning.getByRole('button', { name: '최신 정보 확인', exact: true }).click()
      rejectLookup = true
      await refresh.click()
      await expect(form.getByRole('alert')).toHaveText(lookupError)
      await expect(form.getByLabel('상품명', { exact: true })).toHaveValue('보존할 상품 초안')
      await expect(warning).toHaveCount(0)
      await refresh.click()
    }
    await expect(form).toHaveCount(0)
    expect(deviceReads).toBe(deviceReadsBeforeRefresh)
    await expect(page.getByRole('cell', { name: product.name, exact: true })).toBeVisible()
    await page.getByRole('button', { name: `${product.name} 수정`, exact: true }).click()
    await expect(form.getByLabel('상품명', { exact: true })).toHaveValue(product.name)
    expect(writes).toBe(1)
  })
}

test('태블릿 연결 코드 교체 충돌은 새 코드를 표시하거나 다시 저장하지 않는다', async ({ page }) => {
  await mockSettingsSession(page)
  await mockSettingsLists(page)
  let device = DEVICE
  let writes = 0
  await page.route('**/api/admin/dojos/rouge-suwon/kiosk-devices', (route) =>
    route.fulfill({
      json: {
        branchId: SUWON.id,
        devices: [device],
        deviceStates: deviceStates([device]),
        persistenceEnabled: true,
      },
    }),
  )
  await page.route(`**/kiosk-devices/${DEVICE.id}/credentials`, (route) => {
    writes += 1
    device = { ...device, version: 2 }
    return route.fulfill({ status: 409, json: { code: 'CONFLICT' } })
  })
  await page.goto('/admin/suwon/settings')
  await page.getByRole('tab', { name: '출석 태블릿', exact: true }).click()
  await page.getByRole('button', { name: `${DEVICE.name} 연결 코드 발급`, exact: true }).click()
  const form = page.getByRole('dialog', { name: `${DEVICE.name} 연결 코드 발급·교체`, exact: true })
  await form.getByRole('checkbox').check()
  await form.getByRole('button', { name: '연결 코드 발급 확정', exact: true }).click()
  const warning = page.getByRole('alertdialog', { name: '이번 변경은 저장되지 않았어요.' })
  await warning.getByRole('button', { name: '최신 정보 확인', exact: true }).click()
  await expect(form.getByRole('textbox', { name: '태블릿 연결 코드', exact: true })).toHaveCount(0)
  await expect(
    form.getByRole('button', { name: '연결 코드 발급 확정', exact: true }),
  ).toBeDisabled()
  await expect(form.getByRole('button', { name: '최신 정보 다시 조회', exact: true })).toBeFocused()
  expect(writes).toBe(1)
})

test('관리자 공통 입력의 초점은 상품 수정과 상품 검색에서 1px 한 겹이다', async ({
  page,
}, testInfo) => {
  await mockSettingsSession(page)
  await mockSettingsLists(page)
  await page.route('**/api/admin/dojos/rouge-suwon/members?*', (route) =>
    route.fulfill({
      json: { branchId: SUWON.id, today: '2026-10-07', members: [], environment: 'test' },
    }),
  )

  async function expectSingleFocus(field: Locator) {
    await expect(field).toBeFocused()
    const style = await field.evaluate((element) => {
      const {
        outlineWidth,
        outlineStyle,
        outlineOffset,
        outlineColor,
        boxShadow,
        backgroundColor,
      } = getComputedStyle(element)
      return { outlineWidth, outlineStyle, outlineOffset, outlineColor, boxShadow, backgroundColor }
    })
    expect(style).toMatchObject({
      outlineWidth: '1px',
      outlineStyle: 'solid',
      outlineOffset: '-1px',
      boxShadow: 'none',
    })
    expect(contrastRatio(style.outlineColor, style.backgroundColor)).toBeGreaterThanOrEqual(3)
  }

  await page.goto('/admin/suwon/settings')
  await page.getByRole('button', { name: `${PRODUCT.name} 수정`, exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '상품 수정', exact: true })
  const productName = dialog.getByRole('textbox', { name: '상품명', exact: true })
  await expectSingleFocus(productName)
  await dialog.screenshot({ path: testInfo.outputPath('product-edit-thin-focus.png') })
  const terms = dialog.getByRole('textbox', { name: '별도 약정 혜택·판매 조건', exact: true })
  await terms.focus()
  await expectSingleFocus(terms)
  await dialog.press('Escape')

  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/admin/suwon/members')
  const memberSearch = page.getByRole('textbox', { name: '회원 이름 또는 전화번호 검색' })
  const memberSearchField = page.locator('.search-field').filter({ has: memberSearch })
  const beforeFocus = await memberSearchField.boundingBox()
  await memberSearch.click()
  await expect(memberSearch).toHaveCSS('outline-style', 'none')
  await expect(memberSearch).toHaveCSS('box-shadow', 'none')
  await expect(memberSearchField).toHaveCSS('outline-width', '1px')
  expect(await memberSearchField.boundingBox()).toEqual(beforeFocus)
  const trigger = page.getByRole('button', { name: '회원권 상품, 전체', exact: true })
  await trigger.click()
  const productSearch = page.getByRole('searchbox', { name: '상품명 검색', exact: true })
  await expectSingleFocus(productSearch)
  await productSearch.screenshot({ path: testInfo.outputPath('product-search-thin-focus.png') })

  await page.emulateMedia({ forcedColors: 'active' })
  await expect(productSearch).toHaveCSS('outline-style', 'solid')
  await expect(productSearch).toHaveCSS('outline-width', '1px')
  await expect(productSearch).toHaveCSS('box-shadow', 'none')
  await productSearch.press('Escape')
  await expect(trigger).toBeFocused()
})
