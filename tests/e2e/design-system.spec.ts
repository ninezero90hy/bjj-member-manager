import { expect, test, type Locator } from '@playwright/test'
import type { AdminAuthConfiguration, AdminSession } from '../../src/domain/admin.ts'
import {
  DEVICE_PAGE_SIZE,
  parseDeviceCredential,
  type KioskDevice,
} from '../../src/domain/kioskDevice.ts'
import { PRODUCT_PAGE_SIZE, type ManagedProduct } from '../../src/domain/productManagement.ts'

const MIN_TEXT_CONTRAST = 4.5
const MIN_ADMIN_CONTROL_HEIGHT = 44
const CHOICE_CONTROL_SIZE = 20

/** 브라우저의 RGB 색상으로 일반 글자 대비를 계산한다. */
function contrastRatio(foreground: string, background: string): number {
  const luminance = (color: string) => {
    const channels = color
      .match(/[\d.]+/g)
      ?.slice(0, 3)
      .map(Number)
    if (!channels || channels.length !== 3) throw new Error('색상 관측 실패')
    const linear = channels.map((channel) => {
      const value = channel / 255
      if (value <= 0.04045) return value / 12.92
      return ((value + 0.055) / 1.055) ** 2.4
    })
    return linear[0] * 0.2126 + linear[1] * 0.7152 + linear[2] * 0.0722
  }
  const first = luminance(foreground)
  const second = luminance(background)
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05)
}

/** 작은 선택 컨트롤 옆에서 연결된 레이블이 줄바꿈과 함께 정렬되는지 관측한다. */
async function expectChoiceLayout(checkbox: Locator) {
  const layout = await checkbox.evaluate((element) => {
    if (!(element instanceof HTMLInputElement)) throw new Error('체크박스 관측 실패')
    const label = element.labels?.[0]
    if (!label) throw new Error('체크박스 레이블 관측 실패')
    const textNodes = document.createTreeWalker(label, NodeFilter.SHOW_TEXT)
    let textNode = textNodes.nextNode()
    while (textNode && !textNode.textContent?.trim()) textNode = textNodes.nextNode()
    if (!textNode) throw new Error('체크박스 안내 문구 관측 실패')
    const textContent = textNode.textContent ?? ''
    const range = document.createRange()
    range.setStart(textNode, textContent.search(/\S/))
    range.setEnd(textNode, textContent.trimEnd().length)
    const textBounds = range.getClientRects()[0]
    if (!textBounds) throw new Error('체크박스 안내 배치 관측 실패')
    const textBlock = range.getBoundingClientRect()
    const controlBounds = element.getBoundingClientRect()
    return {
      width: controlBounds.width,
      height: controlBounds.height,
      textGap: textBounds.left - controlBounds.right,
      textCenterDifference: Math.abs(
        textBlock.top + textBlock.height / 2 - (controlBounds.top + controlBounds.height / 2),
      ),
    }
  })
  expect(layout.width).toBeCloseTo(CHOICE_CONTROL_SIZE)
  expect(layout.height).toBeCloseTo(CHOICE_CONTROL_SIZE)
  expect(layout.textGap).toBeGreaterThanOrEqual(4)
  expect(layout.textCenterDifference).toBeLessThanOrEqual(4)
}

test('독립 디자인 미리보기의 실제 폰트·대비·검색·테마와 업무 API 미호출', async ({
  page,
}, testInfo) => {
  const apiRequests: string[] = []
  const pageErrors: string[] = []
  page.on('request', (request) => {
    if (new URL(request.url()).pathname.startsWith('/api/')) apiRequests.push(request.method())
  })
  page.on('pageerror', (error) => pageErrors.push(error.message))
  await page.goto('/design-system/')
  await expect(page.getByRole('heading', { name: /관리에는 명확함/ })).toBeVisible()
  const fontLoaded = await page.evaluate(async () => {
    await document.fonts.load('600 16px Pretendard', '수련')
    return Array.from(document.fonts).some(
      (font) => font.family === 'Pretendard' && font.status === 'loaded',
    )
  })
  expect(fontLoaded).toBe(true)
  await page.getByRole('searchbox', { name: '이름·전화번호 검색' }).fill('김수련')
  await expect(page.locator('#member-table tbody tr:visible')).toHaveCount(1)
  await page.getByRole('searchbox', { name: '이름·전화번호 검색' }).fill('없는 예시')
  await expect(page.locator('#search-empty')).toBeVisible()
  await page.getByRole('searchbox', { name: '이름·전화번호 검색' }).clear()
  for (const theme of ['light', 'dark']) {
    if (theme === 'dark') await page.getByRole('button', { name: '어두운 테마' }).click()
    const colors = await page.locator('.mat-badge, .mat-button-primary').evaluateAll((elements) =>
      elements.map((element) => ({
        foreground: getComputedStyle(element).color,
        background: getComputedStyle(element).backgroundColor,
      })),
    )
    for (const color of colors)
      expect(contrastRatio(color.foreground, color.background)).toBeGreaterThanOrEqual(
        MIN_TEXT_CONTRAST,
      )
    await page.screenshot({ path: testInfo.outputPath(`mat-${theme}.png`), fullPage: true })
  }
  await page.getByRole('button', { name: '미리보기 조회' }).click()
  await expect(page.locator('#demo-message')).toContainText('저장은 실행하지 않았습니다')
  expect(apiRequests).toEqual([])
  expect(pageErrors).toEqual([])
})

test('모바일 미리보기의 가로 넘침·48px 터치와 동작 감소', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 740 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/design-system/')
  const overflowing = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)
  expect(overflowing).toBe(false)
  const keys = page.locator('.keypad button')
  for (const key of await keys.all()) {
    const bounds = await key.boundingBox()
    expect(bounds?.height).toBeGreaterThanOrEqual(48)
    expect(bounds?.width).toBeGreaterThanOrEqual(48)
  }
  await keys.filter({ hasText: /^1$/ }).click()
  await keys.filter({ hasText: /^2$/ }).click()
  await expect(page.locator('#demo-digits')).toHaveText('1 2 ― ―')
  await page.getByRole('button', { name: '초기화', exact: true }).click()
  await expect(page.locator('#demo-digits')).toHaveText('― ― ― ―')
  await page.getByRole('button', { name: '미리보기 조회' }).focus()
  const outline = await page
    .getByRole('button', { name: '미리보기 조회' })
    .evaluate((button) => getComputedStyle(button).outlineWidth)
  expect(outline).toBe('3px')
})

test('앱 전체의 공통 폰트·입력·상태와 디자인 미리보기 연결', async ({ page }, testInfo) => {
  for (const path of [
    '/login',
    '/admin/suwon',
    '/admin/suwon/members',
    '/admin/suwon/attendance',
    '/admin/suwon/settings',
    '/admin/suwon/development',
    '/kiosk/suwon',
  ]) {
    await page.goto(path)
    await expect(page.locator('body')).not.toBeEmpty()
    await expect
      .poll(() => page.locator('body').evaluate((body) => getComputedStyle(body).fontFamily))
      .toContain('Pretendard')
    const foreground = await page.locator('body').evaluate((body) => getComputedStyle(body).color)
    expect(foreground).toBe('rgb(23, 23, 25)')
  }
  await page.goto('/admin/suwon/members')
  await expect(page.locator('tbody tr')).toHaveCount(13)
  const fieldHeight = await page
    .getByRole('textbox', { name: '회원 이름 또는 전화번호 검색' })
    .evaluate((field) => field.getBoundingClientRect().height)
  expect(fieldHeight).toBeGreaterThanOrEqual(44)
  const activeBadge = page.locator('.status-active').first()
  await expect(activeBadge).toBeVisible()
  expect(await activeBadge.evaluate((badge) => getComputedStyle(badge).color)).toBe(
    'rgb(11, 112, 85)',
  )
  await page.screenshot({ path: testInfo.outputPath('mat-app-admin.png') })
  await page.goto('/admin/suwon/development')
  await expect(page.getByRole('link', { name: 'MAT 디자인 시스템 미리보기' })).toHaveAttribute(
    'href',
    '/design-system/',
  )
})

test('적용된 관리자·키오스크의 모바일 넘침·키보드 포커스·터치 크기', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/admin/suwon/members')
  await expect(page.locator('tbody tr')).toHaveCount(13)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  const search = page.getByRole('textbox', { name: '회원 이름 또는 전화번호 검색' })
  await search.focus()
  expect(await search.evaluate((field) => getComputedStyle(field).outlineWidth)).toBe('3px')
  await page.goto('/kiosk/suwon')
  const numberKeys = page.getByRole('button', { name: /^숫자 \d$/ })
  await expect(numberKeys).toHaveCount(10)
  for (const key of await numberKeys.all()) {
    const bounds = await key.boundingBox()
    expect(bounds?.width).toBeGreaterThanOrEqual(48)
    expect(bounds?.height).toBeGreaterThanOrEqual(73)
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.screenshot({ path: testInfo.outputPath('mat-app-kiosk.png'), fullPage: true })
})

test('인증된 설정의 공통 버튼과 체크박스 배치·레이블·키보드·필수 확인·처리 중 잠금', async ({
  page,
}, testInfo) => {
  const branch = { id: 'rouge-suwon', slug: 'suwon', name: '수원점' }
  const authConfiguration: AdminAuthConfiguration = {
    enabled: true,
    configured: true,
    previewEnabled: false,
    clientId: 'synthetic-design-client',
  }
  const session: AdminSession = {
    admin: {
      id: 'synthetic-design-admin',
      name: '가상 디자인 관리자',
      email: 'design@example.test',
      role: 'branch_admin',
      version: 1,
    },
    dojos: [branch],
    csrfToken: 'synthetic-design-csrf',
    expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
  }
  const product: ManagedProduct = {
    id: 'synthetic-design-product',
    branchId: branch.id,
    name: '가상 디자인 회원권',
    durationMonths: 1,
    price: 100_000,
    isActive: true,
    salesTerms: '디자인 검증용 가상 상품',
    version: 1,
  }
  const device: KioskDevice = {
    id: 'synthetic-design-device',
    branchId: branch.id,
    name: '가상 디자인 태블릿',
    version: 1,
    createdAt: '2026-10-07T00:00:00.000Z',
    lastUsedAt: null,
    revokedAt: null,
    credentialExpiresAt: null,
  }
  const unexpectedApiRequests: string[] = []
  const saveRequests: string[] = []
  let issuedCredential = ''
  let releaseSave: () => void = () => undefined
  const pendingSave = new Promise<void>((resolve) => {
    releaseSave = resolve
  })
  await page.route('**/api/**', (route) => {
    unexpectedApiRequests.push(
      `${route.request().method()} ${new URL(route.request().url()).pathname}`,
    )
    return route.fulfill({ status: 404, json: { code: 'SYNTHETIC_ROUTE_REQUIRED' } })
  })
  await page.route('**/api/admin/auth/config', (route) =>
    route.fulfill({ json: authConfiguration }),
  )
  await page.route('**/api/admin/me', (route) => route.fulfill({ json: session }))
  await page.route('**/api/admin/dojos/rouge-suwon/products?page=*', (route) =>
    route.fulfill({
      json: {
        branchId: branch.id,
        products: [product],
        pagination: { page: 1, pageSize: PRODUCT_PAGE_SIZE, hasMore: false },
      },
    }),
  )
  await page.route('**/api/admin/dojos/rouge-suwon/kiosk-devices?page=*', (route) =>
    route.fulfill({
      json: {
        branchId: branch.id,
        devices: [device],
        pagination: { page: 1, pageSize: DEVICE_PAGE_SIZE, hasMore: false },
      },
    }),
  )
  await page.route('**/api/admin/dojos/rouge-suwon/kiosk-devices', async (route) => {
    expect(route.request().method()).toBe('POST')
    saveRequests.push(route.request().postData() ?? '')
    await pendingSave
    await route
      .fulfill({ status: 400, json: { code: 'SYNTHETIC_REJECTION' } })
      .catch(() => undefined)
  })
  await page.route('**/kiosk-devices/synthetic-design-device/credentials', async (route) => {
    expect(route.request().method()).toBe('PUT')
    const payload: unknown = route.request().postDataJSON()
    const credentialInput = parseDeviceCredential(payload)
    expect(credentialInput.version).toBe(device.version)
    issuedCredential = credentialInput.credential
    await route.fulfill({ json: { branchId: branch.id, targetId: device.id, version: 2 } })
  })
  try {
    await page.goto('/admin/suwon/settings')
    await expect(page.getByRole('button', { name: '태블릿 등록', exact: true })).toBeEnabled()
    await expect(page.getByRole('button', { name: `${product.name} 수정` })).toBeVisible()
    const buttons = [
      { name: '상품 등록', primary: true },
      { name: '태블릿 등록', primary: true },
      { name: '다시 불러오기', primary: false },
      { name: '기기 목록 다시 불러오기', primary: false },
      { name: `${product.name} 수정`, primary: false },
      { name: `${device.name} 연결 코드 발급`, primary: false },
      { name: `${device.name} 해제`, primary: false },
    ]
    for (const button of buttons) {
      const control = page.getByRole('button', { name: button.name, exact: true })
      expect((await control.boundingBox())?.height).toBeGreaterThanOrEqual(MIN_ADMIN_CONTROL_HEIGHT)
      // 조회 완료로 활성화될 때의 색상 전환이 끝난 실제 MAT 상태를 확인한다.
      await expect
        .poll(() =>
          control.evaluate((element) => ({
            background: getComputedStyle(element).backgroundColor,
            foreground: getComputedStyle(element).color,
            radius: getComputedStyle(element).borderRadius,
          })),
        )
        .toEqual({
          background: button.primary ? 'rgb(17, 121, 94)' : 'rgb(255, 255, 255)',
          foreground: button.primary ? 'rgb(255, 255, 255)' : 'rgb(23, 23, 25)',
          radius: '8px',
        })
    }
    for (const name of [
      '이전 상품 페이지',
      '다음 상품 페이지',
      '이전 기기 페이지',
      '다음 기기 페이지',
    ]) {
      const button = page.getByRole('button', { name, exact: true })
      await expect(button).toBeDisabled()
      const appearance = await button.evaluate((element) => ({
        height: element.getBoundingClientRect().height,
        background: getComputedStyle(element).backgroundColor,
        foreground: getComputedStyle(element).color,
      }))
      expect(appearance.height).toBeGreaterThanOrEqual(MIN_ADMIN_CONTROL_HEIGHT)
      expect(appearance.background).toBe('rgb(232, 235, 239)')
      expect(appearance.foreground).toBe('rgb(105, 113, 126)')
    }
    await page.screenshot({
      path: testInfo.outputPath('mat-settings-authenticated.png'),
      fullPage: true,
    })
    await page.getByRole('button', { name: '상품 등록', exact: true }).click()
    const productEditor = page.getByRole('region', { name: '상품 등록', exact: true })
    const saleCheckbox = productEditor.getByRole('checkbox', { name: '판매 중', exact: true })
    await expect(saleCheckbox).toBeChecked()
    await productEditor.getByText('판매 중', { exact: true }).click()
    await expect(saleCheckbox).not.toBeChecked()
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 900 })
      await expectChoiceLayout(saleCheckbox)
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      )
    }
    await productEditor.getByRole('button', { name: '닫고 최신 목록 확인' }).click()
    await page.setViewportSize({ width: 1280, height: 900 })
    await page.getByRole('button', { name: `${device.name} 연결 코드 발급` }).click()
    const credentialForm = page.getByRole('form', { name: '기기 자격 증명 발급' })
    const credentialConfirmation = credentialForm.getByRole('checkbox', {
      name: '기기와 기존 코드 교체를 확인했습니다',
    })
    await expectChoiceLayout(credentialConfirmation)
    await credentialForm.getByText('기기와 기존 코드 교체를 확인했습니다', { exact: true }).click()
    await expect(credentialConfirmation).toBeChecked()
    await page.screenshot({
      path: testInfo.outputPath('mat-device-connection-confirmation.png'),
      fullPage: true,
    })
    await page.setViewportSize({ width: 390, height: 900 })
    await expectChoiceLayout(credentialConfirmation)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await page.screenshot({
      path: testInfo.outputPath('mat-device-connection-confirmation-mobile.png'),
      fullPage: true,
    })
    await credentialForm.getByRole('button', { name: '연결 코드 발급 확정' }).click()
    const credentialReceipt = page.getByRole('region', { name: '기기 자격 증명 전달' })
    const connectionCode = credentialReceipt.getByRole('textbox', { name: '태블릿 연결 코드' })
    await expect(connectionCode).toBeVisible()
    expect(issuedCredential).toHaveLength(43)
    await expect(connectionCode).toHaveValue(issuedCredential)
    await expect(connectionCode).not.toBeEditable()
    await expect(connectionCode).toBeEnabled()
    await page.setViewportSize({ width: 390, height: 900 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await expect(connectionCode).toHaveValue(issuedCredential)
    await page.screenshot({
      path: testInfo.outputPath('mat-device-connection-code-mobile.png'),
      fullPage: true,
    })
    await credentialReceipt.getByRole('button', { name: '코드 전달 완료·닫기' }).click()
    await expect(connectionCode).toHaveCount(0)
    await page.getByRole('button', { name: `${device.name} 해제` }).click()
    const revokeConfirmation = page.getByRole('checkbox', { name: '기기 해제를 확인했습니다' })
    await expectChoiceLayout(revokeConfirmation)
    await revokeConfirmation.check()
    await page.screenshot({
      path: testInfo.outputPath('mat-device-revoke-mobile.png'),
      fullPage: true,
    })
    await page.getByRole('button', { name: '닫고 최신 목록 확인', exact: true }).click()
    await expect(revokeConfirmation).toHaveCount(0)
    await page.setViewportSize({ width: 1280, height: 900 })
    await page.getByRole('button', { name: '태블릿 등록', exact: true }).click()
    const devicesPanel = page.getByRole('region', { name: '출석 태블릿 관리' })
    const confirmationText = '등록할 지점과 기기 이름을 확인했습니다'
    const confirmation = devicesPanel.getByRole('checkbox', { name: confirmationText })
    const deviceName = devicesPanel.getByRole('textbox', { name: '기기 이름', exact: true })
    const save = devicesPanel.getByRole('button', { name: '기기 등록 저장', exact: true })
    await deviceName.fill('가상 확인 태블릿')
    expect(
      await confirmation.evaluate((element) => {
        if (!(element instanceof HTMLInputElement)) throw new Error('필수 확인 관측 실패')
        return { required: element.required, valueMissing: element.validity.valueMissing }
      }),
    ).toEqual({ required: true, valueMissing: true })
    await save.click()
    await expect(confirmation).toBeFocused()
    expect(saveRequests).toEqual([])
    await devicesPanel.getByText(confirmationText, { exact: true }).click()
    await expect(confirmation).toBeChecked()
    await deviceName.focus()
    await page.keyboard.press('Tab')
    await expect(confirmation).toBeFocused()
    expect(
      await confirmation.evaluate((element) => ({
        keyboardFocus: element.matches(':focus-visible'),
        outlineWidth: getComputedStyle(element).outlineWidth,
      })),
    ).toEqual({ keyboardFocus: true, outlineWidth: '3px' })
    await page.keyboard.press('Space')
    await expect(confirmation).not.toBeChecked()
    await page.keyboard.press('Space')
    await expect(confirmation).toBeChecked()
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 900 })
      await expectChoiceLayout(confirmation)
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      )
    }
    await page.screenshot({
      path: testInfo.outputPath('mat-tablet-registration-mobile.png'),
      fullPage: true,
    })
    await save.click()
    await expect.poll(() => saveRequests.length).toBe(1)
    expect(JSON.parse(saveRequests[0])).toEqual({ name: '가상 확인 태블릿' })
    await expect(confirmation).toBeDisabled()
    await expect(deviceName).toBeDisabled()
    await expect(
      devicesPanel.getByRole('button', { name: '같은 요청 다시 확인', exact: true }),
    ).toBeDisabled()
    releaseSave()
    await expect(confirmation).toBeEnabled()
    const registrationError = devicesPanel.getByRole('alert')
    await expect(registrationError).toBeVisible()
    expect(await registrationError.evaluate((element) => getComputedStyle(element).color)).toBe(
      'rgb(180, 35, 50)',
    )
    expect(unexpectedApiRequests).toEqual([])
  } finally {
    releaseSave()
  }
})
