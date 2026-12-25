import type { AdminRole } from '../../src/domain/admin.ts'
import { DEVICE, PRODUCT, mockSettingsLists } from './settings-fixtures.ts'
import { fillMemberPhone, memberPhoneMiddle } from './member-phone-field.ts'
import { expect, test, type Page } from '@playwright/test'

const headingPaused = '서비스 점검 중입니다.'
const headingChecking = '서비스 상태를 확인하고 있습니다.'
const resumeNotice = '저장하지 않은 입력이 있었습니다. 다시 입력해 주세요.'
type State = 'open' | 'maintenance' | 'checking'

async function serviceState(page: Page, initialState: State = 'open') {
  let state = initialState
  await page.clock.install()
  await page.route('**/api/runtime/maintenance', (route) =>
    route.fulfill({ status: state === 'checking' ? 503 : 200, json: { state } }),
  )
  return async (next: State) => {
    state = next
    await page.clock.fastForward(15_001)
  }
}

async function authenticated(page: Page) {
  await page.route('**/api/admin/auth/config', (route) =>
    route.fulfill({
      json: {
        enabled: true,
        configured: true,
        previewEnabled: false,
        clientId: 'synthetic-client',
      },
    }),
  )
}

async function administrator(page: Page, role: AdminRole = 'branch_admin') {
  await authenticated(page)
  await page.route('**/api/admin/me', (route) =>
    route.fulfill({
      json: {
        admin: {
          id: 'synthetic-admin',
          name: '가상 관리자',
          email: 'admin@example.test',
          role,
          version: 1,
        },
        dojos: [{ id: 'rouge-suwon', slug: 'suwon', name: '수원점' }],
        csrfToken: 'synthetic',
        expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
      },
    }),
  )
  await page.route('**/api/admin/dojos/rouge-suwon/members*', (route) =>
    route.fulfill({
      json: { branchId: 'rouge-suwon', members: [], today: '2026-12-23', environment: 'test' },
    }),
  )
}

test('the open administrator modal yields to maintenance and returns to the same page without draft values', async ({
  page,
}, testInfo) => {
  const setState = await serviceState(page)
  await administrator(page)
  await page.goto('/admin/suwon/members')
  await page.getByRole('button', { name: '회원 등록' }).click()
  await page.getByRole('textbox', { name: '이름', exact: true }).fill('임시 입력 홍길동')
  await setState('maintenance')
  await expect(page.getByRole('heading', { name: headingPaused })).toBeVisible()
  await expect(page.getByText('점검이 끝나면 화면이 자동으로 돌아옵니다.')).toBeVisible()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.getByRole('button')).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath('administrator-maintenance.png') })

  await setState('checking')
  await expect(page.getByRole('heading', { name: headingChecking })).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('administrator-checking.png') })
  await setState('open')
  await expect(page).toHaveURL(/\/admin\/suwon\/members$/u)
  await expect(page.getByText(resumeNotice)).toBeVisible()
  await page.getByRole('button', { name: '회원 등록' }).click()
  await expect(page.getByRole('textbox', { name: '이름', exact: true })).toHaveValue('')
})

test('a registered kiosk replaces all controls and automatically starts again with an empty keypad', async ({
  page,
}, testInfo) => {
  const setState = await serviceState(page)
  await authenticated(page)
  await page.route('**/api/admin/me', (route) =>
    route.fulfill({ status: 401, json: { code: 'UNAUTHENTICATED' } }),
  )
  await page.route('**/api/kiosk/session?branchId=*', (route) =>
    route.fulfill({
      json: {
        id: 'test-device',
        branchId: '10thplanet-seongnam',
        name: '가상 기기',
        version: 2,
        expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
      },
    }),
  )
  let sentAttendance = 0
  page.on('request', (request) => {
    if (request.url().includes('/api/kiosk/check-ins')) sentAttendance += 1
  })
  await page.goto('/kiosk/seongnam')
  const keypadHeading = page.getByRole('heading', { name: '출석 · 회원권 확인' })
  await expect(keypadHeading).toBeVisible()
  const confirm = page.getByRole('button', { name: '회원 확인', exact: true })
  for (const digit of '1234')
    await page.getByRole('button', { name: `숫자 ${digit}`, exact: true }).click()
  await expect(confirm).toBeEnabled()

  await setState('checking')
  await expect(page.getByRole('heading', { name: headingChecking })).toBeVisible()
  await expect(page.getByRole('button')).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath('kiosk-checking.png') })
  await setState('maintenance')
  await expect(page.getByRole('heading', { name: headingPaused })).toBeVisible()
  await expect(page.getByText('MAT · 성남점')).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('kiosk-maintenance.png') })

  await setState('open')
  await expect(keypadHeading).toBeVisible()
  await expect(page).toHaveURL(/\/kiosk\/seongnam$/u)
  await expect(confirm).toBeDisabled()
  expect(sentAttendance).toBe(0)
})

test('a new connection in maintenance skips business requests and opens a fresh document on release', async ({
  page,
}) => {
  const setState = await serviceState(page, 'maintenance')
  await administrator(page)
  await page.setViewportSize({ width: 390, height: 720 })
  let businessRequests = 0
  let openedDocuments = 0
  page.on('request', (request) => {
    if (request.resourceType() === 'document') openedDocuments += 1
    if (new URL(request.url()).pathname.startsWith('/api/admin/')) businessRequests += 1
  })
  await page.goto('/admin/suwon/members')
  await expect(page.getByRole('heading', { name: headingPaused })).toBeInViewport()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390)
  expect(businessRequests).toBe(0)
  expect(openedDocuments).toBe(1)

  await setState('open')
  await expect(page.getByRole('heading', { name: '회원 관리', exact: true })).toBeVisible()
  expect(openedDocuments).toBe(2)
})

test('an already submitted form asks the administrator to verify its outcome before resubmitting', async ({
  page,
}) => {
  const setState = await serviceState(page)
  await administrator(page)
  await page.route('**/api/admin/dojos/rouge-suwon/members', async (route) => {
    if (route.request().method() !== 'POST') return route.fallback()
    return route.fulfill({ status: 503, json: { code: 'SERVICE_MAINTENANCE' } })
  })
  await page.goto('/admin/suwon/members')
  await page.getByRole('button', { name: '회원 등록' }).click()
  await page.getByRole('textbox', { name: '이름', exact: true }).fill('가상 미확정')
  await fillMemberPhone(page, '01000001111')
  await page.getByRole('button', { name: '저장', exact: true }).click()
  await expect(page.getByRole('heading', { name: headingPaused })).toBeVisible()
  await setState('open')
  await expect(page.getByRole('alert')).toContainText(
    '다시 처리하기 전에 저장 내역을 확인해 주세요.',
  )
  await expect(page.getByText(resumeNotice)).toHaveCount(0)
})

for (const scenario of ['closed draft', 'reopened untouched', 'validation failure'] as const) {
  test(`maintenance checks whether input still exists after a ${scenario}`, async ({ page }) => {
    const setState = await serviceState(page)
    await administrator(page)
    let submissionRequests = 0
    page.on('request', (request) => {
      if (request.method() === 'POST' && request.url().endsWith('/members')) submissionRequests += 1
    })
    await page.goto('/admin/suwon/members')
    await page.getByRole('button', { name: '회원 등록' }).click()
    const name = page.getByRole('textbox', { name: '이름', exact: true })
    await name.fill('가상 초안')
    if (scenario !== 'validation failure') {
      await page.getByRole('button', { name: '취소', exact: true }).click()
      await expect(page.getByRole('dialog')).toHaveCount(0)
    }
    if (scenario === 'validation failure') {
      await memberPhoneMiddle(page).fill('123')
      await page.getByRole('button', { name: '저장', exact: true }).click()
      await expect(memberPhoneMiddle(page)).toHaveAttribute('aria-invalid', 'true')
      await name.fill('가상 새 초안')
    }
    if (scenario === 'reopened untouched') {
      await page.getByRole('button', { name: '회원 등록' }).click()
      await expect(name).toHaveValue('')
    }
    expect(submissionRequests).toBe(0)

    await setState('maintenance')
    await expect(page.getByRole('heading', { name: headingPaused })).toBeVisible()
    await setState('open')
    if (scenario !== 'validation failure') {
      await expect(page.getByRole('button', { name: '회원 등록' })).toBeVisible()
      await expect(page.getByText(resumeNotice)).toHaveCount(0)
    }
    if (scenario === 'validation failure') await expect(page.getByText(resumeNotice)).toBeVisible()
  })
}

test('maintenance skips discarded input in a closed member information portal', async ({
  page,
}) => {
  const setState = await serviceState(page)
  await administrator(page)
  const branchId = 'rouge-suwon'
  const memberId = 'maintenance-synthetic-member'
  await page.route(`**/api/admin/dojos/${branchId}/members/${memberId}`, (route) =>
    route.fulfill({
      json: {
        branchId,
        today: '2026-12-23',
        environment: 'test',
        member: {
          id: memberId,
          branchId,
          name: '홍길동',
          phone: '01000001111',
          registeredDate: '2026-12-23',
          note: '',
          belt: 'white',
          stripes: 0,
          version: 1,
          withdrawnAt: null,
          status: 'none',
        },
      },
    }),
  )
  await page.goto(`/admin/suwon/members/${memberId}`)
  const edit = page.getByRole('button', { name: '회원 정보 수정', exact: true })
  await edit.click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('textbox', { name: '이름', exact: true }).fill('가상 포털 초안')
  await dialog.getByRole('button', { name: '닫기', exact: true }).click()
  await expect(dialog).toHaveCount(0)

  await setState('maintenance')
  await expect(page.getByRole('heading', { name: headingPaused })).toBeVisible()
  await setState('open')
  await expect(edit).toBeVisible()
  await expect(page.getByText(resumeNotice)).toHaveCount(0)
})

test('#344 maintenance skips the completed connection-code receipt', async ({ page }) => {
  const setState = await serviceState(page)
  await administrator(page)
  await mockSettingsLists(page)
  await page.route(`**/kiosk-devices/${DEVICE.id}/credentials`, (route) =>
    route.fulfill({
      json: { branchId: DEVICE.branchId, targetId: DEVICE.id, version: DEVICE.version + 1 },
    }),
  )
  await page.goto('/admin/suwon/settings')
  await page.getByRole('tab', { name: '출석 태블릿', exact: true }).click()
  await page.getByRole('button', { name: `${DEVICE.name} 연결 코드 발급` }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('checkbox').check()
  await dialog.getByRole('button', { name: '연결 코드 발급 확정' }).click()
  await expect(dialog).toHaveAccessibleName('연결 코드 전달')
  await setState('maintenance')
  await expect(page.getByRole('heading', { name: headingPaused })).toBeVisible()
  await setState('open')
  await expect(page.getByRole('heading', { name: '기본 설정', exact: true })).toBeVisible()
  await expect(page.getByText(resumeNotice)).toHaveCount(0)
  await expect(page.getByText(/다시 처리하기 전에 저장 내역을 확인/)).toHaveCount(0)
})

for (const outcome of ['uncertain-open', 'uncertain-closed', 'confirmed'] as const) {
  test(`#344 maintenance reports the actual account save state (${outcome})`, async ({ page }) => {
    const setState = await serviceState(page)
    await administrator(page, 'super_admin')
    const dojo = { id: 'rouge-suwon', slug: 'suwon', name: '수원점' }
    const target = {
      id: 'synthetic-target',
      name: '가상 지점 관리자',
      email: 'target@example.test',
      role: 'branch_admin',
      enabled: true,
      version: 1,
      dojoIds: [dojo.id],
    }
    let writes = 0
    let allowRead = false
    let deferRead = false
    let finishRead = () => {}
    const pendingRead = new Promise<void>((resolve) => {
      finishRead = resolve
    })
    await page.route('**/api/admin/admins', async (route) => {
      if (writes && outcome === 'confirmed' && !allowRead) {
        deferRead = true
        await pendingRead
      }
      await route.fulfill({ json: { requests: [], admins: [target], dojos: [dojo] } })
    })
    await page.route(`**/api/admin/admins/${target.id}`, (route) => {
      writes += 1
      if (outcome === 'confirmed')
        return route.fulfill({ json: { admin: { ...target, enabled: false, version: 2 } } })
      return route.fulfill({ status: 503, json: { code: 'DATABASE_UNAVAILABLE' } })
    })
    await page.goto('/admin/accounts')
    await page.getByRole('button', { name: '가상 지점 관리자 권한 설정' }).click()
    const dialog = page.getByRole('dialog')
    await dialog.getByRole('checkbox', { name: '계정 사용 허용' }).uncheck()
    await dialog.getByRole('button', { name: '권한 변경 저장' }).click()
    if (outcome === 'confirmed') {
      await expect(
        page.getByRole('status').filter({ hasText: '관리자 권한을 저장했습니다.' }),
      ).toBeVisible()
      await expect.poll(() => deferRead).toBe(true)
    }
    if (outcome !== 'confirmed')
      await expect(dialog.getByRole('alert')).toContainText('저장 결과를 확인하지 못했습니다')
    if (outcome === 'uncertain-closed')
      await dialog.getByRole('button', { name: '닫기', exact: true }).click()
    await setState('maintenance')
    await expect(page.getByRole('heading', { name: headingPaused })).toBeVisible()
    allowRead = true
    finishRead()
    await setState('open')
    await expect(page.getByRole('heading', { name: '관리자 계정 관리' })).toBeVisible()
    const pendingNotice = page.getByText(/다시 처리하기 전에 저장 내역을 확인/)
    if (outcome === 'confirmed') await expect(pendingNotice).toHaveCount(0)
    if (outcome !== 'confirmed') await expect(pendingNotice).toBeVisible()
    await expect(page.getByText(resumeNotice)).toHaveCount(0)
    expect(writes).toBe(1)
  })
}

for (const operation of ['product', 'purchase'] as const) {
  test(`#344 maintenance distinguishes an acknowledged ${operation} rejection from an uncertain save`, async ({
    page,
  }) => {
    const setState = await serviceState(page)
    await administrator(page)
    await mockSettingsLists(page)
    const memberId = 'synthetic-purchase-member'
    await page.route(`**/api/admin/dojos/rouge-suwon/members/${memberId}`, (route) =>
      route.fulfill({
        json: {
          branchId: PRODUCT.branchId,
          today: '2026-12-23',
          environment: 'test',
          member: {
            id: memberId,
            branchId: PRODUCT.branchId,
            name: '가상 구매 회원',
            phone: '01000001111',
            registeredDate: '2026-12-23',
            note: '',
            belt: 'white',
            stripes: 0,
            version: 1,
            currentPeriodVersion: null,
            withdrawnAt: null,
            status: 'none',
          },
        },
      }),
    )
    let rejected = false
    let lookupStarted = false
    let allowLookup = () => {}
    const pendingLookup = new Promise<void>((resolve) => {
      allowLookup = resolve
    })
    await page.route('**/api/admin/dojos/rouge-suwon/products', async (route) => {
      if (rejected && !lookupStarted) {
        lookupStarted = true
        await pendingLookup
      }
      await route.fulfill({ json: { branchId: PRODUCT.branchId, products: [PRODUCT] } })
    })
    const savePath =
      operation === 'product' ? `**/products/${PRODUCT.id}` : `**/members/${memberId}/purchases`
    await page.route(savePath, (route) => {
      rejected = true
      return route.fulfill({ status: 409, json: { code: 'VERSION_CONFLICT' } })
    })
    if (operation === 'product') {
      await page.goto('/admin/suwon/settings')
      await page.getByRole('button', { name: `${PRODUCT.name} 수정`, exact: true }).click()
      await page
        .getByRole('dialog')
        .getByLabel('상품명', { exact: true })
        .fill('확정 거절된 가상 이름')
    }
    if (operation === 'purchase') {
      await page.goto(`/admin/suwon/members/${memberId}`)
      await page.getByRole('button', { name: '회원권 등록', exact: true }).click()
      const purchase = page.getByRole('dialog')
      await purchase.getByRole('combobox', { name: '상품', exact: true }).selectOption(PRODUCT.id)
      await purchase
        .getByRole('textbox', { name: '메모 (선택)', exact: true })
        .fill('확정 거절된 가상 구매')
      await purchase.getByRole('checkbox').check()
    }
    await page.getByRole('dialog').getByRole('button', { name: '저장', exact: true }).click()
    await expect.poll(() => lookupStarted).toBe(true)
    await setState('maintenance')
    await expect(page.getByRole('heading', { name: headingPaused })).toBeVisible()
    allowLookup()
    await setState('open')
    await expect(page.getByText(resumeNotice)).toBeVisible()
    await expect(page.getByText(/다시 처리하기 전에 저장 내역을 확인/)).toHaveCount(0)
  })
}

for (const afterMidnight of [false, true]) {
  test(`#362 키오스크 점검 해제 ${afterMidnight ? '자정 후' : '23:55~24:00'}에는 한국 시간에 맞춰 복귀한다`, async ({
    page,
  }) => {
    const setState = await serviceState(page, 'maintenance')
    await page.clock.setSystemTime(
      new Date(afterMidnight ? '2026-10-07T15:00:00Z' : '2026-10-07T14:56:00Z'),
    )
    await authenticated(page)
    await page.route('**/api/kiosk/session?branchId=*', (route) =>
      route.fulfill({
        json: {
          id: 'test-device',
          branchId: '10thplanet-seongnam',
          name: '가상 기기',
          version: 2,
          expiresAt: '2027-01-01T00:00:00Z',
        },
      }),
    )
    await page.goto('/kiosk/seongnam')
    await expect(page.getByRole('heading', { name: headingPaused })).toBeVisible()
    await setState('checking')
    await expect(page.getByRole('heading', { name: headingChecking })).toBeVisible()
    await setState('open')
    if (afterMidnight) {
      await expect(page.getByLabel('4자리 중 0자리 입력됨')).toBeVisible()
      await expect(page.getByRole('button', { name: '회원 확인', exact: true })).toBeDisabled()
      return
    }
    await expect(
      page.getByRole('heading', { name: '밤 12시부터 출석할 수 있습니다.' }),
    ).toBeVisible()
    await expect(page.getByRole('button')).toHaveCount(0)
  })
}
