import { expect, type Locator, type Page } from '@playwright/test'
import { deviceStates } from './device-fixtures.ts'
import type { AdminSession } from '../../src/domain/admin.ts'
import type { Branch } from '../../src/config/branches.ts'
import type { KioskDevice } from '../../src/domain/kioskDevice.ts'
import type { ManagedProduct } from '../../src/domain/productManagement.ts'

export const SUWON: Branch = { id: 'rouge-suwon', slug: 'suwon', name: '수원점' }
export const GWANGJU: Branch = { id: 'rouge-gwangju', slug: 'gwangju', name: '광주점' }
export const SETTINGS_ARTIFACTS = '.wrangler/diagnostics/settings-salesforce-2026-10-11'

/** 저장 대기 중 키보드가 창을 벗어나거나 창을 닫지 못하는지 확인한다. */
export async function expectBusyDialogFocus(page: Page, dialog: Locator) {
  for (const key of ['Tab', 'Shift+Tab']) {
    await page.keyboard.press(key)
    expect(await dialog.evaluate((element) => element.contains(document.activeElement))).toBe(true)
  }
  await page.keyboard.press('Escape')
  await expect(dialog).toBeVisible()
}
export const PRODUCT: ManagedProduct = {
  id: 'synthetic-settings-product',
  branchId: SUWON.id,
  name: '일반 1개월권',
  type: 'months',
  durationMonths: 1,
  weeklyAttendanceDays: 7,
  isActive: true,
  salesTerms: '개인 도복 지참',
  version: 1,
}
export const DEVICE: KioskDevice = {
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
export async function mockSettingsSession(page: Page) {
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
export async function mockSettingsLists(page: Page) {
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
export async function expectNoHorizontalOverflow(page: Page, dialog?: Locator) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  if (!dialog) return
  const bounds = await dialog.boundingBox()
  const viewport = page.viewportSize()
  if (!bounds || !viewport) throw new Error('설정 작업 창 크기 관측 실패')
  expect(bounds.x).toBeGreaterThanOrEqual(12)
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(viewport.width - 12)
  expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true)
}
