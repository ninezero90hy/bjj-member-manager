import { contrastRatio } from './colorContrast.js'
import { deviceStates } from './device-fixtures.ts'
import { mkdir, writeFile } from 'node:fs/promises'
import { captureAdminStorage, expectStorageUnchanged } from './admin-storage-snapshot.ts'
import { expect, test, type Locator, type Page } from '@playwright/test'
import type { AdminSession } from '../../src/domain/admin.ts'
import type { Branch } from '../../src/config/branches.ts'
import { parseDeviceCredential, type KioskDevice } from '../../src/domain/kioskDevice.ts'
import type { ManagedProduct } from '../../src/domain/productManagement.ts'
import type { MutationReceipt } from '../../workers/business/mutation.ts'

const SUWON: Branch = { id: 'rouge-suwon', slug: 'suwon', name: '수원점' }
const GWANGJU: Branch = { id: 'rouge-gwangju', slug: 'gwangju', name: '광주점' }
const SETTINGS_ARTIFACTS = '.wrangler/diagnostics/settings-salesforce-2026-10-11'

/** 저장 대기 중 키보드가 창을 벗어나거나 창을 닫지 못하는지 확인한다. */
async function expectBusyDialogFocus(page: Page, dialog: Locator) {
  for (const key of ['Tab', 'Shift+Tab']) {
    await page.keyboard.press(key)
    expect(await dialog.evaluate((element) => element.contains(document.activeElement))).toBe(true)
  }
  await page.keyboard.press('Escape')
  await expect(dialog).toBeVisible()
}
const PRODUCT: ManagedProduct = {
  id: 'synthetic-settings-product',
  branchId: SUWON.id,
  name: '일반 1개월권',
  durationMonths: 1,
  isActive: true,
  salesTerms: '개인 도복 지참',
  version: 1,
}
const DEVICE: KioskDevice = {
  id: 'synthetic-settings-device',
  branchId: SUWON.id,
  name: '입구 출석 태블릿',
  version: 1,
  createdAt: '2026-10-11T00:00:00.000Z',
  lastUsedAt: null,
  revokedAt: null,
  credentialExpiresAt: null,
}

/** 시안 1의 실제 화면 흐름을 운영 계정·회원·기기 없이 합성 응답으로 연다. */
async function mockSettingsSession(page: Page) {
  const session: AdminSession = {
    admin: {
      id: 'synthetic-settings-admin',
      name: '가상 지점 관리자',
      email: 'settings@example.test',
      role: 'branch_admin',
      version: 1,
    },
    dojos: [SUWON, GWANGJU],
    csrfToken: 'synthetic-settings-csrf',
    expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
  }
  await page.route('**/api/admin/auth/config', (route) =>
    route.fulfill({
      json: {
        enabled: true,
        configured: true,
        previewEnabled: false,
        clientId: 'synthetic-settings-client',
      },
    }),
  )
  await page.route('**/api/admin/me', (route) => route.fulfill({ json: session }))
}

/** 같은 탭·다른 지점의 전체 목록과 초안 보존 범위를 확인한다. */
async function mockSettingsLists(page: Page) {
  await page.route('**/api/admin/dojos/*/products', (route) => {
    const url = new URL(route.request().url())
    const branchId = url.pathname.split('/')[4]
    const products = [
      { ...PRODUCT, branchId },
      {
        ...PRODUCT,
        id: 'synthetic-settings-three-month',
        branchId,
        name: '일반 3개월권',
        durationMonths: 3,
      },
      {
        ...PRODUCT,
        id: 'synthetic-settings-six-month',
        branchId,
        name: '일반 6개월권',
        durationMonths: 6,
        isActive: false,
      },
    ]
    return route.fulfill({
      json: {
        branchId,
        products,
      },
    })
  })
  await page.route('**/api/admin/dojos/*/kiosk-devices', (route) => {
    const url = new URL(route.request().url())
    const branchId = url.pathname.split('/')[4]
    return route.fulfill({
      json: {
        branchId,
        devices: [
          { ...DEVICE, branchId },
          { ...DEVICE, branchId, id: 'synthetic-settings-second-device', name: '보조 출석 태블릿' },
        ],
        deviceStates: deviceStates([DEVICE, { ...DEVICE, id: 'synthetic-settings-second-device' }]),
        persistenceEnabled: true,
      },
    })
  })
}

/** 좁은 화면에서 표의 내부 스크롤은 허용하되 화면·작업 창 자체의 가로 넘침은 막는다. */
async function expectNoHorizontalOverflow(page: Page, dialog?: Locator) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  if (!dialog) return
  const bounds = await dialog.boundingBox()
  const viewport = page.viewportSize()
  if (!bounds || !viewport) throw new Error('설정 작업 창 크기 관측 실패')
  expect(bounds.x).toBeGreaterThanOrEqual(12)
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(viewport.width - 12)
  expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true)
}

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
  for (const label of ['미발급', '연결 확인 대기', '연결됨', '해제됨'])
    await expect(table.getByText(label, { exact: true })).toBeVisible()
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

test('상품 표는 공통 밀도와 조작 크기를 유지하고 긴 상품 원문은 세 폭에서 줄바꿈한다', async ({
  page,
}, testInfo) => {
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
    expect((await longName.boundingBox())?.height).toBeGreaterThan(20)
    expect(await longName.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
      true,
    )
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
    await expect(unusedDevice.getByRole('cell').nth(1)).toHaveText('사용 이력 없음')
  })
})

test('태블릿 해제는 hover·키보드 포커스에서도 위험 색상을 유지하고 비활성·일반 버튼을 구분한다', async ({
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
  const danger = { background: 'rgb(180, 35, 50)', foreground: 'rgb(255, 255, 255)' }
  const dangerHover = { background: 'rgb(148, 29, 41)', foreground: 'rgb(255, 255, 255)' }
  const disabled = { background: 'rgb(244, 244, 245)', foreground: 'rgb(105, 113, 126)' }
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
  const disabledRevoke = table.getByRole('button', {
    name: `${revokedDevice.name} 해제`,
    exact: true,
  })
  await expect(revoke).toBeEnabled()
  await expect(disabledRevoke).toBeDisabled()
  await page.mouse.move(0, 0)
  await expect.poll(() => appearance(revoke)).toEqual(danger)
  await expect.poll(() => appearance(disabledRevoke)).toEqual(disabled)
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
      background: 'rgb(247, 247, 248)',
      foreground: 'rgb(24, 24, 27)',
    })
  await revoke.hover()
  await credential.focus()
  await page.keyboard.press('Tab')
  await expect(revoke).toBeFocused()
  await expect.poll(() => appearance(revoke)).toEqual(dangerHover)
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
    outlineColor: 'rgb(82, 82, 91)',
    outlineOffset: '3px',
  })
  await page.screenshot({ path: testInfo.outputPath('tablet-revoke-focus.png'), fullPage: true })
  await disabledRevoke.hover()
  await expect.poll(() => appearance(disabledRevoke)).toEqual(disabled)
  await page.screenshot({
    path: testInfo.outputPath('tablet-revoke-disabled-hover.png'),
    fullPage: true,
  })
  await revoke.click()
  const dialog = page.getByRole('alertdialog', { name: `${DEVICE.name} 해제`, exact: true })
  await expect(dialog).toBeVisible()
  const confirmation = dialog.getByRole('checkbox', { name: '기기 해제를 확인했습니다' })
  const confirm = dialog.getByRole('button', { name: '해제 확정', exact: true })
  await expect(confirmation).toBeFocused()
  await expect(confirmation).not.toBeChecked()
  await expect(confirm).toBeEnabled()
  expect(
    await confirmation.evaluate((element) => {
      if (!(element instanceof HTMLInputElement)) throw new Error('기기 해제 필수 확인 관측 실패')
      return { required: element.required, valueMissing: element.validity.valueMissing }
    }),
  ).toEqual({ required: true, valueMissing: true })
  await confirm.click()
  expect(writeRequests).toEqual([])
  await expect(dialog).toBeVisible()
  await page.mouse.move(0, 0)
  await expect.poll(() => appearance(confirm)).toEqual(danger)
  await confirmation.check()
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

test('기본설정 시안 1은 두 업무 탭과 목록을 유지하고 모달 초안·포커스·좁은 화면을 보존한다', async ({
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
  await expect(productName).toHaveValue('수정 중인 가상 상품')
  await expect(dialog.getByLabel('기본 금액(원)', { exact: true })).toHaveCount(0)
  await expect(
    dialog.getByRole('textbox', { name: '별도 약정 혜택·판매 조건', exact: true }),
  ).toHaveValue('초안 조건')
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
  await expect(registration.getByLabel('기기 이름', { exact: true })).toHaveValue(
    '등록 중인 가상 태블릿',
  )
  await expect(registration.getByRole('checkbox')).toBeChecked()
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

test('두 전체 목록에서 기기 저장은 상품 조회와 닫힌 모달 초안을 바꾸지 않는다', async ({
  page,
}) => {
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
  await expect(dialog.getByLabel('상품명', { exact: true })).toHaveValue('닫아 둔 상품 초안')
  expect(productRequests).toEqual(productsBeforeSave)
  expect(deviceRequests).toEqual([...devicesBeforeSave, 'GET', 'GET'])
})

test('상품 수정 모달은 저장 중·미확정에 닫기를 막고 같은 입력·키 확인 뒤 목록을 갱신한다', async ({
  page,
}) => {
  await mockSettingsSession(page)
  await mockSettingsLists(page)
  let product = { ...PRODUCT }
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
      durationMonths: 1,
      isActive: true,
      salesTerms: PRODUCT.salesTerms,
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
    product = { ...PRODUCT, name: '수정 확정 상품', version: 2 }
    await route.fulfill({ json: { branchId: SUWON.id, targetId: PRODUCT.id, version: 2 } })
  })
  try {
    await page.goto('/admin/suwon/settings')
    await page.getByRole('button', { name: `${PRODUCT.name} 수정`, exact: true }).click()
    const listsBeforeSave = listRequests
    const dialog = page.getByRole('dialog', { name: '상품 수정', exact: true })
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
    await expect(dialog.getByRole('alert')).toContainText('저장 결과가 확정되지 않았습니다')
    await expect(page.getByText('상품 저장이 완료되었습니다.', { exact: true })).toHaveCount(0)
    expect(listRequests).toBe(listsBeforeSave)
    await expect(dialog.getByLabel('상품명', { exact: true })).toBeDisabled()
    await expect(close).toBeDisabled()
    await expect(cancel).toBeDisabled()
    await dialog.press('Escape')
    await expect(dialog).toBeVisible()
    await dialog.getByRole('button', { name: '저장 결과 확인', exact: true }).click()
    await expect(dialog).not.toBeVisible()
    await expect(page.getByRole('cell', { name: '수정 확정 상품', exact: true })).toBeVisible()
    await expect.poll(() => listRequests).toBe(listsBeforeSave + 1)
    expect(saves).toHaveLength(2)
  } finally {
    releaseFirstSave()
  }
})

test('연결 코드 모달은 발급 미확정을 같은 원문·키로 확인하고 전달 완료까지 원문을 유지한다', async ({
  page,
}) => {
  await mockSettingsSession(page)
  await mockSettingsLists(page)
  let device = { ...DEVICE }
  let listRequests = 0
  let failRefresh = false
  const saves: { body: string; key: string }[] = []
  let releaseFirstSave: () => void = () => undefined
  const pendingFirstSave = new Promise<void>((resolve) => {
    releaseFirstSave = resolve
  })
  await page.route('**/api/admin/dojos/rouge-suwon/kiosk-devices', (route) => {
    listRequests += 1
    if (failRefresh) return route.fulfill({ status: 503, json: { code: 'DATABASE_UNAVAILABLE' } })
    return route.fulfill({
      json: {
        branchId: SUWON.id,
        devices: [device],
        deviceStates: deviceStates([device]),
        persistenceEnabled: true,
      },
    })
  })
  await page.route(`**/kiosk-devices/${DEVICE.id}/credentials`, async (route) => {
    expect(route.request().method()).toBe('PUT')
    const input = parseDeviceCredential(route.request().postDataJSON())
    expect(input.version).toBe(1)
    saves.push({
      body: route.request().postData() ?? '',
      key: route.request().headers()['idempotency-key'] ?? '',
    })
    expect(saves[saves.length - 1].key).not.toBe('')
    if (saves.length === 1) {
      await pendingFirstSave
      await route.fulfill({ status: 503, json: { code: 'DATABASE_UNAVAILABLE' } })
      return
    }
    expect(saves[1]).toEqual(saves[0])
    device = { ...DEVICE, version: 2, credentialExpiresAt: '2027-01-09T00:00:00.000Z' }
    await route.fulfill({ json: { branchId: SUWON.id, targetId: DEVICE.id, version: 2 } })
  })
  await page.goto('/admin/suwon/settings')
  await page.getByRole('tab', { name: '출석 태블릿', exact: true }).click()
  await page.getByRole('button', { name: `${DEVICE.name} 연결 코드 발급`, exact: true }).click()
  // 개발 StrictMode는 첫 조회를 취소하고 재실행한다. 발급 직전 완료된 조회 수에서 추가 조회를 엄밀히 대조한다.
  const listsBeforeIssue = listRequests
  const confirmation = page.getByRole('dialog', {
    name: `${DEVICE.name} 연결 코드 발급·교체`,
    exact: true,
  })
  await expect(confirmation.getByRole('checkbox')).toBeFocused()
  await page.mouse.click(2, 2)
  await expect(confirmation).toBeVisible()
  await confirmation.getByRole('checkbox').check()
  const storageBeforeIssue = await captureAdminStorage(page)
  await confirmation.getByRole('button', { name: '연결 코드 발급 확정', exact: true }).click()
  try {
    await expect.poll(() => saves.length).toBe(1)
    await expect(confirmation.getByRole('checkbox')).toBeDisabled()
    await expect(confirmation.getByRole('button', { name: '닫기', exact: true })).toBeDisabled()
    await expect(confirmation.getByRole('button', { name: '저장 결과 확인' })).toBeDisabled()
    await expectBusyDialogFocus(page, confirmation)
    expect(saves).toHaveLength(1)
  } finally {
    releaseFirstSave()
  }
  await expect(confirmation.getByRole('alert')).toContainText('저장 결과가 확정되지 않았습니다')
  await expectStorageUnchanged(
    page,
    storageBeforeIssue,
    parseDeviceCredential(JSON.parse(saves[0].body)).credential,
    saves[0].key,
  )
  await expect(page.getByText('태블릿 변경이 저장되었습니다.', { exact: true })).toHaveCount(0)
  expect(listRequests).toBe(listsBeforeIssue)
  await expect(confirmation.getByRole('checkbox')).toBeDisabled()
  await expect(confirmation.getByRole('button', { name: '닫기', exact: true })).toBeDisabled()
  await expect(confirmation.getByRole('button', { name: '취소', exact: true })).toBeDisabled()
  await confirmation.press('Escape')
  await expect(confirmation).toBeVisible()
  await expectStorageUnchanged(
    page,
    storageBeforeIssue,
    parseDeviceCredential(JSON.parse(saves[0].body)).credential,
    saves[0].key,
  )
  await confirmation.getByRole('button', { name: '저장 결과 확인', exact: true }).click()
  const receipt = page.getByRole('dialog', { name: '연결 코드 전달', exact: true })
  const connectionCode = receipt.getByRole('textbox', { name: '태블릿 연결 코드', exact: true })
  const credential = parseDeviceCredential(JSON.parse(saves[0].body)).credential
  await expect(receipt).toBeVisible()
  await expect(receipt).toContainText('해제하거나 코드를 교체할 때까지 유지됩니다')
  await expect(receipt).not.toContainText('90일간 유효')
  await expect(connectionCode).toHaveValue(credential)
  await expect(connectionCode).not.toBeEditable()
  await expect(connectionCode).toBeFocused()
  expect(listRequests).toBe(listsBeforeIssue)
  await expectStorageUnchanged(page, storageBeforeIssue, credential, saves[0].key)
  await mkdir(SETTINGS_ARTIFACTS, { recursive: true })
  await page.setViewportSize({ width: 1440, height: 1024 })
  await page.screenshot({
    path: `${SETTINGS_ARTIFACTS}/implementation-code-dialog.png`,
    mask: [connectionCode],
  })
  await expect(connectionCode).toHaveCSS('font-size', '14px')
  await expect(connectionCode).toHaveCSS('line-height', '20px')
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 })
    await expectNoHorizontalOverflow(page, receipt)
    await expect(connectionCode).toHaveCSS('font-size', '16px')
    await expect(connectionCode).toHaveCSS('line-height', '24px')
    await expect(connectionCode).toHaveValue(credential)
    await receipt.screenshot({
      path: `${SETTINGS_ARTIFACTS}/implementation-code-dialog-${width}.png`,
      mask: [connectionCode],
    })
  }
  failRefresh = true
  await receipt.getByRole('button', { name: '코드 전달 완료·닫기', exact: true }).click()
  await expect(receipt).toHaveCount(0)
  await expect(connectionCode).toHaveCount(0)
  await expect.poll(() => listRequests).toBe(listsBeforeIssue + 1)
  const deviceNotice = page.getByText('태블릿 변경이 저장되었습니다.', { exact: true })
  await expect(deviceNotice).toBeVisible()
  await expect(page.getByRole('alert').locator('p')).toHaveText(
    '기기 목록을 불러오지 못했습니다. 다시 확인해주세요.',
  )
  failRefresh = false
  await page.getByRole('button', { name: '목록 다시 조회', exact: true }).click()
  await expect(deviceNotice).toBeFocused()
  await expect.poll(() => listRequests).toBe(listsBeforeIssue + 2)
  expect(saves).toHaveLength(2)
  await page.getByRole('button', { name: `${DEVICE.name} 연결 코드 발급`, exact: true }).click()
  await expect(confirmation.getByRole('checkbox')).not.toBeChecked()
  await expect(page.getByRole('textbox', { name: '태블릿 연결 코드', exact: true })).toHaveCount(0)
  await confirmation.getByRole('button', { name: '취소', exact: true }).click()
  expect(saves).toHaveLength(2)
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
  await page.getByRole('button', { name: '상품 20 수정' }).click()
  await expect(page.getByRole('dialog', { name: '상품 수정', exact: true })).toBeVisible()
  await page
    .getByRole('dialog', { name: '상품 수정', exact: true })
    .getByRole('button', { name: '닫기' })
    .click()
  await page.getByRole('tab', { name: '출석 태블릿' }).click()
  const devicesTable = page.getByRole('table', { name: '출석 태블릿 목록' })
  await expect(devicesTable.locator('tbody tr')).toHaveCount(27)
  await page.getByRole('button', { name: '태블릿 26 연결 코드 발급' }).click()
  await expect(page.getByRole('dialog', { name: '태블릿 26 연결 코드 발급·교체' })).toBeVisible()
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
  await page.getByRole('button', { name: `${DEVICE.name} 해제`, exact: true }).click()
  const dialog = page.getByRole('alertdialog', { name: `${DEVICE.name} 해제`, exact: true })
  await dialog.getByRole('checkbox').check()
  await dialog.getByRole('button', { name: '해제 확정', exact: true }).click()
  try {
    await expect.poll(() => writes).toBe(1)
    await expect(dialog.getByRole('checkbox')).toBeDisabled()
    await expect(dialog.getByRole('button', { name: '닫기', exact: true })).toBeDisabled()
    await expect(dialog.getByRole('button', { name: '저장 결과 확인' })).toBeDisabled()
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
  await expect(
    page.getByRole('cell', { name: '해제됨 등록 기록은 유지 · 출석 불가', exact: true }),
  ).toBeVisible()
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
