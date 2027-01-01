import { verifyAdminListScroll } from './admin-list-scroll.ts'
import { expectMemberPhone, fillMemberPhone, memberPhoneMiddle } from './member-phone-field.ts'
import { expectMissingReason, expectRequiredReason } from './required-reason.ts'
import { observeKioskSounds } from './kiosk-sound-fixture.ts'
import { deviceStates } from './device-fixtures.ts'
import { writeFile } from 'node:fs/promises'
import { adminSaveRetryDialog, expectDialogActions } from './dialog-actions.ts'
import { captureAdminStorage, expectStorageUnchanged } from './admin-storage-snapshot.ts'
import { parseDeviceCredential } from '../../src/domain/kioskDevice.ts'
import { expect, test, type Locator, type Page } from '@playwright/test'
import type { AdminSession } from '../../src/domain/admin.ts'
import type { AttendanceList, AttendanceChanges } from '../../src/domain/adminAttendance.ts'
import type {
  ManagedMember,
  MemberList,
  MemberRegistration,
} from '../../src/domain/memberManagement.ts'
import type {
  BranchPreviewData,
  CurrentMembership,
  MemberHistory,
  MembershipSessionAdjustmentHistory,
  MembershipSessionEndHistory,
  PaymentDateChange,
  PaymentHistory,
} from '../../src/domain/types.ts'
import { parseMembershipSessionAdjustment } from '../../src/domain/membershipSessionAdjustment.ts'
import {
  createPurchaseSalesTerms,
  createSessionPurchaseSalesTerms,
  parsePurchaseInput,
  type PurchaseInput,
} from '../../src/domain/membershipPurchase.ts'
import type { ManagedProduct } from '../../src/domain/productManagement.ts'

type MemberChangeResponseEntry = {
  id: string
  operation: 'member_edit' | 'member_withdraw'
  beforeJson: string
  afterJson: string
  recordedBy: string
  recordedAt: string
}

const member: ManagedMember = {
  id: 'synthetic-registered-member',
  branchId: 'rouge-suwon',
  name: '가상 새 회원',
  phone: '01011115678',
  registeredDate: '2026-10-07',
  note: '가상 등록 메모',
  belt: 'white',
  stripes: 0,
  version: 1,
  withdrawnAt: null,
  status: 'none',
}
const directory = {
  branchId: member.branchId,
  members: [member],
  today: '2026-10-07',
  environment: 'test',
}
async function mockSession(page: Page) {
  await page.route('**/members/*/attendances/changes', (route) => {
    const url = new URL(route.request().url())
    return route.fulfill({
      json: {
        branchId: member.branchId,
        memberId: url.pathname.split('/').at(-3),
        entries: [],
      },
    })
  })
  await page.route('**/members/*/attendances', (route) => {
    const url = new URL(route.request().url())
    return route.fulfill({
      json: {
        branchId: member.branchId,
        memberId: url.pathname.split('/').at(-2),
        date: null,
        today: directory.today,
        entries: [],
      },
    })
  })
  const session: AdminSession = {
    admin: {
      id: 'synthetic-member-admin',
      name: '가상 관리자',
      email: 'member@example.test',
      role: 'branch_admin',
      version: 2,
    },
    dojos: [{ id: member.branchId, slug: 'suwon', name: '수원점' }],
    csrfToken: 'synthetic-member-csrf',
    expiresAt: await page.evaluate(() => new Date(Date.now() + 3_600_000).toISOString()),
  }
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
  await page.route('**/members/*/changes', (route) =>
    route.fulfill({
      json: {
        branchId: member.branchId,
        memberId: member.id,
        entries: [],
      },
    }),
  )
  await page.route('**/kiosk-devices', (route) =>
    route.fulfill({
      json: {
        branchId: member.branchId,
        devices: [],
        deviceStates: [],
        persistenceEnabled: true,
      },
    }),
  )
  await page.route('**/api/admin/me', (route) => route.fulfill({ json: session }))
}

/** 상세 화면의 배치와 이동을 실제 개인정보 없이 검증할 합성 회원 응답을 연결한다. */
async function mockMemberDetail(page: Page, profile: ManagedMember = member) {
  await mockSession(page)
  await page.route(`**/api/admin/dojos/${profile.branchId}/members/${profile.id}`, (route) =>
    route.fulfill({
      json: {
        branchId: profile.branchId,
        member: profile,
        today: directory.today,
        environment: 'test',
      },
    }),
  )
  await page.route(`**/members/${profile.id}/history`, (route) =>
    route.fulfill({
      json: {
        branchId: profile.branchId,
        memberId: profile.id,
        periods: [],
        purchases: [],
        payments: [],
        refunds: [],
        pauses: [],
        changes: [],
      },
    }),
  )
  await page.route(`**/members/${profile.id}/changes`, (route) =>
    route.fulfill({
      json: {
        branchId: profile.branchId,
        memberId: profile.id,
        entries: [],
      },
    }),
  )
}

/** 공유 이력 조회를 기다리고 필요한 기록 탭을 실제로 선택한다. */
async function openMembershipHistory(page: Page, tab?: string) {
  const panel = page.getByRole('region', { name: '회원권 이력', exact: true })
  await expect(panel).toBeVisible()
  await expect(panel.getByRole('status')).toHaveCount(0)
  if (tab) await panel.getByRole('tab', { name: tab, exact: true }).click()
}

/** 덜 자주 쓰는 업무는 하위 탭 대신 요약의 다른 처리 메뉴에서 시작한다. */
async function openMembershipActions(page: Page) {
  const summary = page.getByText('다른 처리', { exact: true })
  if (!(await page.locator('.member-other-actions-menu').isVisible())) await summary.click()
}

const purchaseButtonName = /^(회원권 등록|회원권 추가 구매|회원권 예약 구매|새 회원권 등록)$/

const overlapMessage = '시작일이 이전 회원권 기간과 겹칩니다.'
const purchaseConflictTitle = '이번 변경은 저장되지 않았어요.'
const purchaseConflictMessage =
  '다른 화면에서 먼저 저장한 내용이 있으니 최신 내용을 확인한 뒤 다시 저장해 주세요.'
const purchaseReloadFailure = '최신 내용을 불러오지 못했어요. 잠시 후 다시 조회해 주세요.'

function purchaseSaveConflict(page: Page) {
  return page.getByRole('alertdialog', { name: purchaseConflictTitle, exact: true })
}

async function confirmPurchaseSaveConflict(page: Page, message = purchaseConflictMessage) {
  const alert = purchaseSaveConflict(page)
  await expect(alert).toHaveAccessibleDescription(message)
  const confirm = alert.getByRole('button', {
    name: message === purchaseConflictMessage ? '최신 정보 확인' : '확인',
    exact: true,
  })
  await expect(confirm).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(confirm).toBeFocused()
  await confirm.click()
  await expect(alert).toHaveCount(0)
}

const purchaseProducts: ManagedProduct[] = [
  {
    id: 'expired-month-product',
    branchId: member.branchId,
    name: '가상 1개월권',
    type: 'months',
    durationMonths: 1,
    weeklyAttendanceDays: 7,
    isActive: true,
    version: 1,
    salesTerms: '',
  },
  {
    id: 'expired-session-product',
    branchId: member.branchId,
    name: '가상 5회권',
    type: 'sessions',
    totalSessions: 5,
    isActive: true,
    version: 1,
    salesTerms: '',
  },
]

function previousPurchasePeriod(
  type: 'months' | 'sessions',
  endDate: string,
  startDate = '2026-11-01',
  remainingSessions = 1,
): CurrentMembership {
  return {
    id: 'expired-purchase-period',
    productName: '이전 가상 상품',
    startDate,
    endDate,
    status: 'active',
    pauses: [],
    terms:
      type === 'months'
        ? { type, weeklyAttendanceDays: 7 }
        : { type, totalSessions: 10, remainingSessions },
  }
}

async function mockPurchaseDetail(
  page: Page,
  profile: () => { current: ManagedMember; today: string },
) {
  await mockMemberDetail(page)
  await page.route(`**/api/admin/dojos/${member.branchId}/members/${member.id}`, (route) => {
    const { current, today } = profile()
    return route.fulfill({
      json: { branchId: member.branchId, member: current, today, environment: 'test' },
    })
  })
  await page.route(`**/api/admin/dojos/${member.branchId}/products`, (route) =>
    route.fulfill({ json: { branchId: member.branchId, products: purchaseProducts } }),
  )
}

function purchaseReviewValue(dialog: Locator, label: string) {
  return dialog
    .locator('.purchase-period-review')
    .getByText(label, { exact: true })
    .locator('..')
    .locator('dd')
}

async function openPurchase(page: Page) {
  await page.goto(`/admin/suwon/members/${member.id}`)
  await page.getByRole('button', { name: purchaseButtonName }).click()
  return page.getByRole('dialog')
}

async function openPurchaseWithProduct(page: Page, type: 'months' | 'sessions') {
  const dialog = await openPurchase(page)
  const product = purchaseProducts.find((entry) => entry.type === type)
  if (!product) throw new Error(`구매 상품 준비 누락: ${type}`)
  await dialog.getByRole('combobox', { name: '상품', exact: true }).selectOption(product.id)
  return dialog
}

for (const width of [1280, 390]) {
  test(`구매 창을 연 뒤 최신 회원권에 휴회가 반영되면 최신 상세를 연다 (${width}px)`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 })
    const today = '2026-12-09'
    let current: ManagedMember = {
      ...member,
      version: 2,
      currentPeriodVersion: 1,
      status: 'expired',
      membership: previousPurchasePeriod('months', '2026-12-08'),
    }
    await mockPurchaseDetail(page, () => ({ current, today }))
    let writes = 0
    await page.route(`**/members/${member.id}/purchases`, (route) => {
      writes += 1
      if (!current.membership) throw new Error('회원권이 없습니다.')
      current = {
        ...current,
        version: 3,
        currentPeriodVersion: 2,
        status: 'paused',
        membership: {
          ...current.membership,
          endDate: '2026-12-31',
          pauses: [{ startDate: today, endDate: '2026-12-10' }],
        },
      }
      return route.fulfill({ status: 409, json: { code: 'MEMBERSHIP_PAUSED' } })
    })
    const dialog = await openPurchaseWithProduct(page, 'months')
    await dialog.getByRole('checkbox').check()
    await dialog.getByRole('button', { name: '저장', exact: true }).click()
    await confirmPurchaseSaveConflict(
      page,
      '회원권이 휴회 중이어서 추가 구매할 수 없어요. 휴회 이력에서 처리 내용을 확인해 주세요.',
    )
    await expect(dialog).toBeHidden()
    await expect(page.getByRole('button', { name: '회원권 추가 구매', exact: true })).toHaveCount(0)
    expect(writes).toBe(1)
  })
}

for (const [beforeType, afterType] of [
  ['months', 'sessions'],
  ['sessions', 'months'],
] as const) {
  test(`유형 전환 ${beforeType}→${afterType}는 종료일에는 예약을, 다음 KST 날짜에는 새 등록을 연다`, async ({
    page,
  }) => {
    const endDate = '2026-12-08'
    let today = endDate
    let current: ManagedMember = {
      ...member,
      version: 2,
      currentPeriodVersion: 1,
      status: 'active',
      membership: previousPurchasePeriod(beforeType, endDate),
    }
    await mockPurchaseDetail(page, () => ({ current, today }))
    await page.goto('/admin/suwon/members/' + member.id)
    await page.getByRole('button', { name: '회원권 예약 구매', exact: true }).click()
    const reservation = page.getByRole('dialog', { name: '회원권 예약 구매' })
    await expect(
      reservation.getByRole('combobox', { name: '상품' }).getByRole('option'),
    ).toHaveText(['상품을 선택해주세요', /가상 1개월권/, /가상 5회권/])
    await reservation.getByRole('button', { name: '취소', exact: true }).click()

    today = '2026-12-09'
    current = { ...current, status: 'expired' }
    const renewalDialog = await openPurchaseWithProduct(page, afterType)
    const renewalProducts = renewalDialog.getByRole('combobox', { name: '상품', exact: true })
    await expect(renewalProducts.getByRole('option')).toHaveText([
      '상품을 선택해주세요',
      /가상 1개월권/,
      /가상 5회권/,
    ])
    await expect(
      renewalDialog.getByText(/현재 이용기간에는 .*만 추가 구매할 수 있습니다\./),
    ).toHaveCount(0)
    const start = renewalDialog.getByLabel('시작일', { exact: true })
    await expect(start).toHaveValue(today)
    await expect(start).toHaveAttribute('min', today)
    await expect(start).toBeEditable()
    if (afterType === 'sessions')
      await renewalDialog.getByLabel('마지막 이용일', { exact: true }).fill('2026-12-31')
    await renewalDialog.getByRole('checkbox').check()
    await expect(renewalDialog.getByRole('button', { name: '저장', exact: true })).toBeEnabled()
  })
}

for (const status of ['upcoming', 'paused', 'expired'] as const) {
  test(`${status} 횟수권은 기존 구매 제한을 유지한다`, async ({ page }) => {
    const today = '2026-12-09'
    const hasCurrentPause = status !== 'upcoming'
    const membership = previousPurchasePeriod(
      'sessions',
      '2026-12-31',
      status === 'upcoming' ? '2026-12-10' : '2026-12-01',
      status === 'paused' ? 1 : 0,
    )
    const current: ManagedMember = {
      ...member,
      version: 2,
      currentPeriodVersion: 1,
      status,
      membership: {
        ...membership,
        pauses: hasCurrentPause ? [{ startDate: today, endDate: today }] : [],
      },
    }
    await mockPurchaseDetail(page, () => ({ current, today }))
    if (hasCurrentPause) {
      await page.goto(`/admin/suwon/members/${member.id}`)
      const summary = page.getByRole('region', { name: '회원 요약', exact: true })
      await expect(summary.getByRole('heading', { name: current.name, exact: true })).toBeVisible()
      await expect(summary.getByRole('button', { name: purchaseButtonName })).toBeDisabled()
      await openMembershipActions(page)
      await expect(summary.getByRole('button', { name: '환불 처리', exact: true })).toBeEnabled()
      await expect(
        summary.getByRole('button', { name: '예약 회원권 환불', exact: true }),
      ).toBeDisabled()
      return
    }
    await page.goto('/admin/suwon/members/' + member.id)
    const purchase = page.getByRole('button', { name: '회원권 추가 구매', exact: true })
    await expect(purchase).toBeDisabled()
    await expect(purchase).toHaveAccessibleDescription(
      '아직 시작하지 않은 횟수권이 있습니다. 등록된 횟수권이 종료되면 새로 구매할 수 있습니다.',
    )
  })
}

test('#297 이관 0회 기간은 계약 종료일까지 구매 CTA를 차단한다', async ({ page }) => {
  let today = '2026-12-31'
  const current: ManagedMember = {
    ...member,
    currentPeriodVersion: 1,
    status: 'expired',
    membership: previousPurchasePeriod('sessions', today, '2026-10-01', 0),
  }
  await mockPurchaseDetail(page, () => ({ current, today }))
  await page.goto(`/admin/suwon/members/${member.id}`)
  const purchase = page.getByRole('button', { name: '새 회원권 등록', exact: true })
  await expect(purchase).toBeDisabled()
  await expect(purchase).toHaveAccessibleDescription(
    '기존 횟수권의 계약 종료일 다음 날부터 새 횟수권을 구매할 수 있습니다.',
  )
  today = '2027-01-01'
  await page.reload()
  await purchase.click()
  const dialog = page.getByRole('dialog', { name: '새 회원권 등록', exact: true })
  await dialog
    .getByRole('combobox', { name: '상품', exact: true })
    .selectOption(purchaseProducts[1].id)
  await expect(dialog.getByLabel('시작일', { exact: true })).toHaveValue(today)
  await expect(dialog.getByLabel('시작일', { exact: true })).toHaveAttribute('min', today)
})

test('#357 회원 관리의 긴 상태가 다른 열을 침범하지 않는다', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 850 })
  const refunded: ManagedMember = {
    ...member,
    status: 'refunded',
    currentPeriodVersion: 1,
    membership: {
      ...previousPurchasePeriod('months', '2026-10-31', '2026-10-01'),
      status: 'refunded',
      refundEndedOn: directory.today,
    },
  }
  await mockSession(page)
  await page.route('**/api/admin/dojos/rouge-suwon/members?*', (route) =>
    route.fulfill({ json: { ...directory, members: [refunded] } }),
  )
  await page.goto('/admin/suwon/members')
  const table = page.locator('.admin-directory-table')
  const badge = table.getByText('환불 · 이용 중지', { exact: true })
  await expect(badge).toBeVisible()
  for (const zoom of ['1', '2']) {
    await table.evaluate((element, value) => {
      element.style.zoom = value
    }, zoom)
    const geometry = await badge.evaluate((element) => {
      const ink = document.createRange()
      ink.selectNodeContents(element)
      const bounds = element.getBoundingClientRect()
      const cell = element.closest('td')?.getBoundingClientRect()
      return {
        lines: ink.getClientRects().length,
        insideCell: !!cell && bounds.left >= cell.left && bounds.right <= cell.right,
        pageFits: document.documentElement.scrollWidth <= window.innerWidth,
      }
    })
    expect(geometry).toEqual({ lines: 1, insideCell: true, pageFits: true })
  }
})

test('#222 회원 목록의 소진 상태와 잔여가 모바일과 데스크톱에 표시된다', async ({ page }) => {
  const today = '2026-12-13'
  const exhausted: ManagedMember = {
    ...member,
    version: 3,
    currentPeriodVersion: 2,
    status: 'expired',
    membership: {
      ...previousPurchasePeriod('sessions', today, '2026-10-01', 0),
      sessionsEndedOn: today,
    },
  }
  await mockSession(page)
  await page.route('**/api/admin/dojos/rouge-suwon/members?*', (route) =>
    route.fulfill({ json: { ...directory, members: [exhausted], today } }),
  )
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/admin/suwon/members')
  const mobileCard = page.getByRole('article').filter({ hasText: member.name })
  await expect(mobileCard.getByText('만료', { exact: true })).toBeInViewport()
  await expect(mobileCard.getByText('남은 횟수', { exact: true })).toBeInViewport()
  await expect(mobileCard.getByText('0회', { exact: true })).toBeInViewport()
  await page.setViewportSize({ width: 1280, height: 900 })
  await expect(mobileCard).toHaveCount(0)
  const row = page.getByRole('row').filter({ hasText: member.name })
  await expect(row.getByRole('cell', { name: '만료', exact: true })).toBeInViewport()
  await expect(row.getByRole('cell', { name: '0회', exact: true })).toBeInViewport()
})

for (const authenticated of [true, false]) {
  test(`#292 ${authenticated ? '관리자' : '미리보기'} 회원 목록의 0회 회원은 만료 그룹에서 이름순으로 정렬한다`, async ({
    page,
  }) => {
    const today = '2026-12-13'
    const members: ManagedMember[] = [
      {
        ...member,
        id: 'active-later',
        name: '가상 가람',
        status: 'active',
        membership: previousPurchasePeriod('sessions', '2026-12-31', '2026-11-01', 2),
      },
      {
        ...member,
        id: 'date-expired',
        name: '가상 하늘',
        status: 'expired',
        membership: previousPurchasePeriod('sessions', '2026-12-12', '2026-11-01', 3),
      },
      {
        ...member,
        id: 'imported-zero',
        name: '가상 나래',
        status: 'expired',
        membership: previousPurchasePeriod('sessions', '2026-12-14', '2026-11-01', 0),
      },
      {
        ...member,
        id: 'exhausted-today',
        name: '가상 마당',
        status: 'expired',
        membership: {
          ...previousPurchasePeriod('sessions', today, '2026-11-01', 0),
          sessionsEndedOn: today,
        },
      },
      {
        ...member,
        id: 'paused',
        name: '가상 소라',
        status: 'paused',
        membership: {
          ...previousPurchasePeriod('months', '2026-12-25', '2026-11-26', 0),
          pauses: [{ startDate: today, endDate: today }],
        },
      },
      {
        ...member,
        id: 'active-sooner',
        name: '가상 다솔',
        status: 'active',
        membership: previousPurchasePeriod('months', '2026-12-20', '2026-11-21', 0),
      },
    ]
    if (authenticated) {
      await mockSession(page)
      await page.route('**/api/admin/dojos/rouge-suwon/members?*', (route) => {
        const q = new URL(route.request().url()).searchParams.get('q') ?? ''
        const matching = members.filter(({ name }) => name.includes(q))
        const result: MemberList & { environment: 'test' } = {
          ...directory,
          members: matching,
          today,
          environment: 'test',
        }
        return route.fulfill({ json: result })
      })
    }
    if (!authenticated) {
      const snapshot: BranchPreviewData = {
        branchId: member.branchId,
        members,
        products: [],
        metadata: {
          source: 'd1',
          environment: 'test',
          dataset: 'synthetic-v1',
          loadedAt: `${today}T00:00:00.000Z`,
          referenceDate: today,
          today,
        },
      }
      await page.route('**/api/preview/branches/rouge-suwon', (route) =>
        route.fulfill({ json: snapshot }),
      )
    }
    await page.goto('/admin/suwon/members?sort=expiry')
    const sort = page.getByRole('combobox', { name: '정렬', exact: true })
    await expect(sort).toHaveValue('expiry')
    const list = page.getByRole('table')
    const names = list.locator('tbody td:first-child')
    await expect(names).toHaveText([
      /가상 다솔/,
      /가상 소라/,
      /가상 가람/,
      /가상 나래/,
      /가상 마당/,
      /가상 하늘/,
    ])
    for (const [name, status] of [
      ['가상 다솔', '이용 중'],
      ['가상 소라', '휴회'],
      ['가상 나래', '만료'],
      ['가상 마당', '만료'],
    ]) {
      await expect(
        list
          .getByRole('row')
          .filter({ hasText: name })
          .locator('.business-status:visible')
          .filter({ hasText: new RegExp(`^${status}$`) }),
      ).toBeVisible()
    }
    await sort.selectOption('default')
    await expect(names).toHaveText(members.map(({ name }) => new RegExp(name)))
    await page.getByRole('textbox', { name: '회원 이름 또는 전화번호 검색' }).fill('나래')
    await expect(names).toHaveText([/가상 나래/])
  })
}

test('#222 소진일 당일 새 횟수권을 다음 날 시작하는 별도 기간으로 등록한다', async ({ page }) => {
  const today = '2026-12-13'
  const current: ManagedMember = {
    ...member,
    version: 3,
    currentPeriodVersion: 2,
    status: 'expired',
    membership: {
      ...previousPurchasePeriod('sessions', today, '2026-10-01', 0),
      sessionsEndedOn: today,
    },
  }
  await mockPurchaseDetail(page, () => ({ current, today }))
  const writes: PurchaseInput[] = []
  await page.route(`**/members/${member.id}/purchases`, (route) => {
    writes.push(parsePurchaseInput(route.request().postDataJSON()))
    return route.fulfill({ json: { branchId: member.branchId, targetId: member.id, version: 4 } })
  })
  const dialog = await openPurchaseWithProduct(page, 'sessions')
  const startDate = dialog.getByLabel('시작일', { exact: true })
  await expect(startDate).toHaveValue('2026-12-14')
  await expect(startDate).toHaveAttribute('min', '2026-12-14')
  await startDate.fill('2027-01-01')
  await dialog.getByLabel('마지막 이용일', { exact: true }).fill('2027-01-10')
  await expect(dialog.getByText('2027-01-01 ~ 2027-01-10 (새 기간 등록)')).toBeVisible()
  await dialog.getByRole('checkbox').check()
  await dialog.getByRole('button', { name: '저장', exact: true }).click()
  await expect
    .poll(() => writes)
    .toMatchObject([
      {
        expectedToday: today,
        periodVersion: 2,
        sessionPurchase: { startDate: '2027-01-01', initialRemainingSessions: 5 },
      },
    ])
})

for (const width of [1280, 390]) {
  test(`#294 구매 요약 세부 행의 정렬·글자 크기 및 강조 유지 ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 920 })
    const today = '2026-12-09'
    const current: ManagedMember = {
      ...member,
      currentPeriodVersion: 1,
      status: 'expired',
      membership: previousPurchasePeriod('months', '2026-12-08'),
    }
    await mockPurchaseDetail(page, () => ({ current, today }))
    const dialog = await openPurchaseWithProduct(page, 'months')
    const row = (label: string) =>
      dialog.locator('.purchase-period-review').getByText(label, { exact: true }).locator('..')
    const before = row('이번 구매 마지막 이용일')
    const result = row('저장 후 전체 이용기간')
    const priorLabel = before.locator('dt')
    const priorValue = before.locator('dd')
    const label = result.locator('dt')
    const value = result.locator('dd')
    await expect(result).toBeVisible()
    await expect(label).toHaveCSS(
      'font-size',
      await priorLabel.evaluate((el) => getComputedStyle(el).fontSize),
    )
    await expect(value).toHaveCSS(
      'font-size',
      await priorValue.evaluate((el) => getComputedStyle(el).fontSize),
    )
    await expect(label).toHaveCSS('font-weight', '600')
    const labelBox = await label.boundingBox()
    const valueBox = await value.boundingBox()
    if (!labelBox || !valueBox) throw new Error('구매 이용기간 정렬을 측정할 수 없습니다.')
    expect(labelBox.x).toBeCloseTo((await priorLabel.boundingBox())?.x ?? -1)
    expect(valueBox.x).toBeCloseTo((await priorValue.boundingBox())?.x ?? -1)
    if (width === 390) expect(valueBox.y).toBeGreaterThan(labelBox.y)
  })
}

test('#222 횟수권을 확정 소진하면 개월권은 당일부터 새 기간으로 등록한다', async ({ page }) => {
  const today = '2026-12-13'
  const current: ManagedMember = {
    ...member,
    version: 3,
    currentPeriodVersion: 2,
    status: 'expired',
    membership: {
      ...previousPurchasePeriod('sessions', today, '2026-10-01', 0),
      sessionsEndedOn: today,
    },
  }
  await mockPurchaseDetail(page, () => ({ current, today }))
  const writes: PurchaseInput[] = []
  await page.route(`**/members/${member.id}/purchases`, (route) => {
    writes.push(parsePurchaseInput(route.request().postDataJSON()))
    return route.fulfill({ json: { branchId: member.branchId, targetId: member.id, version: 4 } })
  })
  const dialog = await openPurchaseWithProduct(page, 'months')
  await expect(
    dialog.getByRole('combobox', { name: '상품', exact: true }).getByRole('option'),
  ).toHaveText(['상품을 선택해주세요', /가상 1개월권/, /가상 5회권/])
  await expect(dialog.getByText('2026-12-13 ~ 2027-01-12 (새 기간 등록)')).toBeVisible()
  await dialog.getByRole('checkbox').check()
  await dialog.getByRole('button', { name: '저장', exact: true }).click()
  await expect
    .poll(() => writes)
    .toMatchObject([{ expectedToday: today, periodVersion: 2, productId: purchaseProducts[0].id }])
  expect(writes[0]).not.toHaveProperty('sessionPurchase')
})

test('#317 새 구매 상품이 모두 판매 중지면 빈 목록을 안내한다', async ({ page }) => {
  const today = '2026-12-09'
  const current: ManagedMember = {
    ...member,
    currentPeriodVersion: 1,
    status: 'expired',
    membership: previousPurchasePeriod('months', '2026-12-08'),
  }
  await mockPurchaseDetail(page, () => ({ current, today }))
  await page.route(`**/api/admin/dojos/${member.branchId}/products`, (route) =>
    route.fulfill({
      json: {
        branchId: member.branchId,
        products: [
          { ...purchaseProducts[0], isActive: false },
          { ...purchaseProducts[1], isActive: false },
        ],
      },
    }),
  )

  const dialog = await openPurchase(page)
  const products = dialog.getByRole('combobox', { name: '상품', exact: true })
  await expect(
    dialog.getByText('등록 가능한 상품이 없습니다. 기본 설정에서 확인해주세요.'),
  ).toBeVisible()
  await expect(products.getByRole('option')).toHaveText(['상품을 선택해주세요'])
  await expect(dialog.getByRole('button', { name: '저장', exact: true })).toBeDisabled()
})

for (const status of ['none', 'refunded'] as const) {
  test(`#218 ${status} 회원의 새 등록에서 두 판매 유형을 선택할 수 있다`, async ({ page }) => {
    const today = '2026-12-09'
    const membership =
      status === 'refunded'
        ? { ...previousPurchasePeriod('sessions', '2026-12-31'), status: 'refunded' as const }
        : undefined
    const current: ManagedMember = {
      ...member,
      currentPeriodVersion: status === 'refunded' ? 1 : null,
      status,
      membership,
    }
    await mockPurchaseDetail(page, () => ({ current, today }))
    const dialog = await openPurchase(page)
    const products = dialog.getByRole('combobox', { name: '상품', exact: true })
    await expect(products.getByRole('option')).toHaveText([
      '상품을 선택해주세요',
      /가상 1개월권/,
      /가상 5회권/,
    ])
    await expect(dialog.getByText(/현재 이용기간에는 .*만 추가 구매할 수 있습니다\./)).toHaveCount(
      0,
    )
    await products.selectOption(purchaseProducts[0].id)
    await products.selectOption(purchaseProducts[1].id)
    await expect(products).toHaveValue(purchaseProducts[1].id)
  })
}

for (const [beforeType, afterType] of [
  ['months', 'sessions'],
  ['sessions', 'months'],
  ['months', 'months'],
  ['sessions', 'sessions'],
] as const) {
  test(`만료 후 ${beforeType}→${afterType}의 과거 시작일과 실제 이용기간을 확인한다`, async ({
    page,
  }) => {
    const today = '2026-12-09'
    const endDate = '2026-12-07'
    const backdated = '2026-12-08'
    let current: ManagedMember = {
      ...member,
      version: 2,
      currentPeriodVersion: 1,
      status: 'expired',
      membership: previousPurchasePeriod(beforeType, endDate),
    }
    await page.setViewportSize({ width: 390, height: 844 })
    await mockPurchaseDetail(page, () => ({ current, today }))
    let writes = 0
    const recording = {
      recordedBy: '가상 관리자',
      recordedById: 'admin',
      recordedAt: '2026-11-01T00:00:00.000Z',
    }
    const purchaseFor = (
      type: 'months' | 'sessions',
      periodId: string,
      startDate: string,
      endDate: string,
    ) => ({
      ...recording,
      id: `${periodId}-purchase`,
      periodId,
      productName: type === 'sessions' ? '가상 5회권' : '가상 1개월권',
      durationMonths: type === 'sessions' ? null : 1,
      totalSessions: 5,
      initialRemainingSessions: 5,
      initialRemainingReason: '',
      calculatedStartDate: startDate,
      calculatedEndDate: endDate,
      purchasedAt: recording.recordedAt,
      salesTerms: '',
      salesTermsSnapshotJson: JSON.stringify({
        version: 'fixture',
        description: '',
        startDayIncluded: true,
        weekendHolidayAutoExtension: false,
        minimumDaysGuaranteed: false,
      }),
    })
    await page.route(`**/members/${member.id}/history`, (route) =>
      route.fulfill({
        json: {
          branchId: member.branchId,
          memberId: member.id,
          periods: [
            {
              id: 'expired-purchase-period',
              type: beforeType,
              startDate: '2026-11-01',
              endDate,
              status: 'active',
            },
            ...(writes
              ? [
                  {
                    id: 'new-purchase-period',
                    type: afterType,
                    startDate: backdated,
                    endDate: afterType === 'months' ? '2027-01-07' : '2026-12-31',
                    status: 'active',
                  },
                ]
              : []),
          ],
          purchases: [
            purchaseFor(beforeType, 'expired-purchase-period', '2026-11-01', endDate),
            ...(writes
              ? [
                  purchaseFor(
                    afterType,
                    'new-purchase-period',
                    backdated,
                    afterType === 'months' ? '2027-01-07' : '2026-12-31',
                  ),
                ]
              : []),
          ],
          payments: [],
          refunds: [],
          pauses: [],
          changes: [],
          sessionAttendances:
            beforeType === 'sessions'
              ? [
                  {
                    ...recording,
                    id: 'old-attendance',
                    periodId: 'expired-purchase-period',
                    attendanceDate: '2026-11-02',
                    remainingSessions: 4,
                  },
                ]
              : [],
        },
      }),
    )
    const newEnd = afterType === 'months' ? '2027-01-07' : '2026-12-31'
    await page.route(`**/members/${member.id}/purchases`, (route) => {
      writes += 1
      const body: unknown = route.request().postDataJSON()
      expect(parsePurchaseInput(body)).toMatchObject({
        memberVersion: 2,
        periodId: 'expired-purchase-period',
        periodVersion: 1,
        expectedToday: today,
        ...(afterType === 'months'
          ? { startDate: backdated }
          : {
              sessionPurchase: {
                startDate: backdated,
                endDate: newEnd,
                initialRemainingSessions: 5,
              },
            }),
      })
      current = {
        ...current,
        version: 3,
        status: 'active',
        membership: {
          ...previousPurchasePeriod(afterType, newEnd, backdated),
          id: 'new-purchase-period',
          terms:
            afterType === 'months'
              ? { type: 'months', weeklyAttendanceDays: 7 }
              : { type: 'sessions', totalSessions: 5, remainingSessions: 5 },
        },
      }
      return route.fulfill({ json: { branchId: member.branchId, targetId: member.id, version: 3 } })
    })
    await page.goto(`/admin/suwon/members/${member.id}`)
    const historyTabs = page.getByRole('tablist', { name: '회원권 이력 종류', exact: true })
    const sessionsTab = historyTabs.getByRole('tab', { name: '횟수권 통합 이력', exact: true })
    const purchaseTab = historyTabs.getByRole('tab', { name: '구매 이력', exact: true })
    await expect(purchaseTab).toHaveAttribute('aria-selected', 'true')
    await expect(
      page
        .getByRole('table', { name: '구매 이력', exact: true })
        .getByRole('row')
        .filter({ hasText: beforeType === 'sessions' ? '가상 5회권' : '가상 1개월권' }),
    ).toBeVisible()
    await expect(sessionsTab).toHaveCount(beforeType === 'sessions' ? 1 : 0)
    await page.getByRole('button', { name: purchaseButtonName }).click()
    const dialog = page.getByRole('dialog')
    const product = afterType === 'months' ? purchaseProducts[0] : purchaseProducts[1]
    await dialog.getByRole('combobox', { name: '상품', exact: true }).selectOption(product.id)
    const start = dialog.getByLabel('시작일', { exact: true })
    const startField = start.locator('xpath=../..')
    const save = dialog.getByRole('button', { name: '저장', exact: true })
    await expect(start).toHaveValue(today)
    await expect(start).toHaveAttribute('min', backdated)
    if (afterType === 'months') {
      await expect(startField).toHaveText('시작일')
      await expect(start).not.toHaveAttribute('aria-describedby')
    }
    if (afterType === 'sessions') {
      await expect(start).toHaveAccessibleDescription(backdated + '부터 선택할 수 있습니다.')
      await dialog.getByLabel('마지막 이용일', { exact: true }).fill(newEnd)
    }
    for (const invalidStart of ['2026-12-05', endDate]) {
      await start.fill(invalidStart)
      await dialog.getByRole('checkbox').check()
      await expect(start).toHaveAttribute('aria-invalid', 'true')
      await expect(start).toHaveAccessibleDescription(overlapMessage)
      await expect(start).toHaveCSS('border-top-color', 'rgb(180, 35, 50)')
      const error = startField.getByRole('alert')
      await expect(error).toHaveText(overlapMessage)
      await expect(error).toHaveCSS('color', 'rgb(180, 35, 50)')
      await expect(save).toBeDisabled()
      expect(writes).toBe(0)
    }
    await start.fill(backdated)
    if (afterType === 'months') await expect(startField).toHaveText('시작일')
    await expect(start).toHaveAttribute('aria-invalid', 'false')
    await expect(purchaseReviewValue(dialog, '이번 구매 시작일')).toHaveText(backdated)
    await expect(purchaseReviewValue(dialog, '이번 구매 마지막 이용일')).toHaveText(newEnd)
    await expect(
      dialog.getByText(`${backdated} ~ ${newEnd} (새 기간 등록)`, { exact: true }),
    ).toBeVisible()
    if (afterType === 'sessions') {
      await expect(
        dialog.getByText('총 횟수', { exact: true }).locator('..').locator('dd'),
      ).toHaveText('5회')
      await expect(purchaseReviewValue(dialog, '초기 남은 횟수')).toHaveText('5회')
    }
    await dialog.getByRole('checkbox').check()
    await save.click()
    await expect(dialog).toHaveCount(0)
    expect(writes).toBe(1)
    await expect(historyTabs.getByRole('tab')).toHaveCount(
      beforeType === 'sessions' || afterType === 'sessions' ? 7 : 6,
    )
    await expect(purchaseTab).toHaveAttribute('aria-selected', 'true')
  })
}

for (const code of ['CONFLICT', 'MEMBERSHIP_PURCHASE_START_OVERLAP']) {
  test(`만료 재등록 ${code} 뒤 최신 시작일 경계와 겹침 오류를 표시하고 입력을 유지한다`, async ({
    page,
  }) => {
    const today = '2026-12-09'
    let current: ManagedMember = {
      ...member,
      version: 2,
      currentPeriodVersion: 1,
      status: 'expired',
      membership: previousPurchasePeriod('months', '2026-12-07'),
    }
    await mockPurchaseDetail(page, () => ({ current, today }))
    const writes: { memberVersion: number; periodId: string; startDate: string }[] = []
    await page.route(`**/members/${member.id}/purchases`, (route) => {
      const payload: unknown = route.request().postDataJSON()
      const body = parsePurchaseInput(payload)
      if (!body.sessionPurchase || !body.periodId)
        throw new Error('횟수권 구매 요청을 확인해 주세요.')
      writes.push({
        memberVersion: body.memberVersion,
        periodId: body.periodId,
        startDate: body.sessionPurchase.startDate,
      })
      if (writes.length > 1)
        return route.fulfill({
          json: { branchId: member.branchId, targetId: member.id, version: 4 },
        })
      current = {
        ...current,
        version: 3,
        status: 'expired',
        membership: {
          ...previousPurchasePeriod('sessions', '2026-12-08', '2026-12-08'),
          id: 'concurrent-purchase-period',
        },
      }
      return route.fulfill({ status: 409, json: { code } })
    })
    const dialog = await openPurchaseWithProduct(page, 'sessions')
    const start = dialog.getByLabel('시작일', { exact: true })
    const end = dialog.getByLabel('마지막 이용일', { exact: true })
    const note = dialog.getByRole('textbox', { name: '메모 (선택)', exact: true })
    const payment = dialog.getByRole('combobox', { name: '결제 수단', exact: true })
    const save = dialog.getByRole('button', { name: '저장', exact: true })
    const confirmation = dialog.getByRole('checkbox')
    await start.fill('2026-12-08')
    await end.fill('2026-12-31')
    await note.fill('검증용 구매 초안')
    await payment.selectOption('card')
    await confirmation.check()
    await save.click()
    if (code === 'CONFLICT') await confirmPurchaseSaveConflict(page)
    await expect(start).toHaveAttribute('min', '2026-12-09')
    await expect(purchaseSaveConflict(page)).toHaveCount(0)
    await expect(start).toHaveValue('2026-12-08')
    await expect(start).toHaveAttribute('aria-invalid', 'true')
    await expect(start).toHaveAccessibleDescription(overlapMessage)
    await expect(start).toHaveCSS('border-top-color', 'rgb(180, 35, 50)')
    await expect(start.locator('xpath=../..').getByRole('alert')).toHaveText(overlapMessage)
    await expect(save).toBeDisabled()
    await expect(end).toHaveValue('2026-12-31')
    await expect(note).toHaveValue('검증용 구매 초안')
    await expect(payment).toHaveValue('card')
    await expect(confirmation).toBeChecked()
    await expect(dialog.getByRole('combobox', { name: '상품', exact: true })).toHaveValue(
      'expired-session-product',
    )
    await start.fill('2026-12-09')
    await expect(start).toHaveAccessibleDescription('2026-12-09부터 선택할 수 있습니다.')
    await confirmation.check()
    await save.click()
    await expect(dialog).toHaveCount(0)
    expect(writes).toEqual([
      { memberVersion: 2, periodId: 'expired-purchase-period', startDate: '2026-12-08' },
      { memberVersion: 3, periodId: 'concurrent-purchase-period', startDate: '2026-12-09' },
    ])
  })
}

test('구매 409 뒤 최신 조회에 실패하면 초안을 유지하고 상품 조건을 다시 확인한다', async ({
  page,
}) => {
  const today = '2026-12-09'
  const current: ManagedMember = {
    ...member,
    version: 2,
    currentPeriodVersion: 1,
    status: 'expired',
    membership: previousPurchasePeriod('sessions', '2026-12-07'),
  }
  await mockPurchaseDetail(page, () => ({ current, today }))
  let productVersion = 1
  let failDetail = false
  await page.route(`**/api/admin/dojos/${member.branchId}/members/${member.id}`, (route) => {
    if (failDetail) {
      failDetail = false
      return route.fulfill({ status: 503, json: { code: 'DATABASE_UNAVAILABLE' } })
    }
    return route.fulfill({
      json: { branchId: member.branchId, member: current, today, environment: 'test' },
    })
  })
  await page.route(`**/api/admin/dojos/${member.branchId}/products`, (route) => {
    const products: ManagedProduct[] = purchaseProducts.map((product) =>
      product.type === 'months' && productVersion === 2
        ? { ...product, version: productVersion, salesTerms: '변경된 가상 약정' }
        : product,
    )
    return route.fulfill({ json: { branchId: member.branchId, products } })
  })
  const versions: number[] = []
  await page.route(`**/members/${member.id}/purchases`, (route) => {
    const payload: unknown = route.request().postDataJSON()
    const input = parsePurchaseInput(payload)
    versions.push(input.productVersion)
    if (input.productVersion === 1) {
      productVersion = 2
      failDetail = true
      return route.fulfill({ status: 409, json: { code: 'CONFLICT' } })
    }
    expect(input).toMatchObject({ startDate: '2026-12-10', note: '가상 구매 초안' })
    return route.fulfill({ json: { branchId: member.branchId, targetId: member.id, version: 3 } })
  })
  const dialog = await openPurchaseWithProduct(page, 'months')
  const start = dialog.getByLabel('시작일', { exact: true })
  const note = dialog.getByRole('textbox', { name: '메모 (선택)', exact: true })
  const save = dialog.getByRole('button', { name: '저장', exact: true })
  const confirmation = dialog.getByRole('checkbox')
  await start.fill('2026-12-08')
  await note.fill('가상 구매 초안')
  await confirmation.check()
  await save.click()
  await confirmPurchaseSaveConflict(page, purchaseReloadFailure)
  await expect(dialog.getByRole('alert')).toHaveCount(0)
  const reload = dialog.getByRole('button', { name: '최신 정보 다시 조회', exact: true })
  await expect(reload).toBeFocused()
  await expect(save).toBeDisabled()
  await expect(start).toHaveValue('2026-12-08')
  await expect(confirmation).not.toBeChecked()
  await start.fill('2026-12-10')
  await reload.click()
  await expect(reload).toHaveCount(0)
  await expect(start).toHaveValue('2026-12-10')
  await expect(note).toHaveValue('가상 구매 초안')
  await expect(dialog.getByText(/변경된 가상 약정/)).toBeVisible()
  await expect(save).toBeDisabled()
  await confirmation.check()
  await save.click()
  await expect(dialog).toHaveCount(0)
  expect(versions).toEqual([1, 2])
})

test('구매 충돌 뒤 첫 조회가 실패해도 다시 조회해서 회원권 변경을 확인하면 B안으로 안내한다', async ({
  page,
}) => {
  const today = '2026-12-09'
  let current: ManagedMember = {
    ...member,
    version: 2,
    currentPeriodVersion: 1,
    status: 'expired',
    membership: previousPurchasePeriod('months', '2026-12-07'),
  }
  await mockPurchaseDetail(page, () => ({ current, today }))
  let failDetail = false
  await page.route(`**/api/admin/dojos/${member.branchId}/members/${member.id}`, (route) => {
    if (failDetail) {
      failDetail = false
      return route.fulfill({ status: 503, json: { code: 'DATABASE_UNAVAILABLE' } })
    }
    return route.fallback()
  })
  let writes = 0
  await page.route(`**/members/${member.id}/purchases`, (route) => {
    writes += 1
    current = {
      ...current,
      currentPeriodVersion: 2,
      membership: previousPurchasePeriod('months', '2026-12-08'),
    }
    failDetail = true
    return route.fulfill({ status: 409, json: { code: 'CONFLICT' } })
  })
  const dialog = await openPurchaseWithProduct(page, 'months')
  const note = dialog.getByRole('textbox', { name: '메모 (선택)', exact: true })
  const save = dialog.getByRole('button', { name: '저장', exact: true })
  const confirmation = dialog.getByRole('checkbox')
  await note.fill('구매 재조회 가상 초안')
  await confirmation.check()
  await save.click()

  const reload = dialog.getByRole('button', { name: '최신 정보 다시 조회', exact: true })
  await expect(reload).toBeVisible()
  await expect(purchaseSaveConflict(page)).toHaveCount(0)
  await expect(save).toBeDisabled()
  await reload.click()
  await confirmPurchaseSaveConflict(page)
  await expect(reload).toHaveCount(0)
  await expect(note).toHaveValue('구매 재조회 가상 초안')
  await expect(confirmation).not.toBeChecked()
  await expect(save).toBeDisabled()
  expect(writes).toBe(1)
})

for (const previousInitial of [100, 1, 3, 5]) {
  test(`횟수권 충돌 후 초기 ${previousInitial}회와 사유를 현재 상품 범위에 맞게 처리한다`, async ({
    page,
  }) => {
    const today = '2026-10-07'
    const current = { ...member, currentPeriodVersion: null }
    await mockPurchaseDetail(page, () => ({ current, today }))
    let productVersion = 1
    const productId = 'expired-session-product'
    await page.route(`**/api/admin/dojos/${member.branchId}/products`, (route) =>
      route.fulfill({
        json: {
          branchId: member.branchId,
          products: purchaseProducts.map((product) =>
            product.id === productId
              ? {
                  ...product,
                  version: productVersion,
                  totalSessions: productVersion === 1 ? 101 : 5,
                }
              : product,
          ),
        },
      }),
    )
    const writes: PurchaseInput[] = []
    await page.route(`**/members/${member.id}/purchases`, (route) => {
      const input = parsePurchaseInput(route.request().postDataJSON())
      writes.push(input)
      if (writes.length === 1) {
        productVersion = 2
        return route.fulfill({ status: 409, json: { code: 'CONFLICT' } })
      }
      return route.fulfill({ json: { branchId: member.branchId, targetId: member.id, version: 2 } })
    })
    const dialog = await openPurchaseWithProduct(page, 'sessions')
    const initial = dialog.getByRole('combobox', { name: '초기 남은 횟수', exact: true })
    await expect(initial).toHaveValue('101')
    await initial.selectOption(String(previousInitial))
    await dialog.getByRole('button', { name: '다음 횟수' }).click()
    await expect(initial).toHaveValue(String(previousInitial))
    const reason = dialog.getByRole('textbox', { name: '초기 남은 횟수 변경 사유', exact: true })
    const note = dialog.getByRole('textbox', { name: '메모 (선택)', exact: true })
    await reason.fill('충돌 전 가상 사유')
    await dialog.getByLabel('마지막 이용일', { exact: true }).fill('2026-12-31')
    await note.fill('유지할 가상 메모')
    await dialog.getByRole('checkbox').check()
    await dialog.getByRole('button', { name: '저장', exact: true }).click()
    await confirmPurchaseSaveConflict(page)
    await expect(dialog.getByText('총 횟수').locator('..')).toContainText('5회')
    await expect(dialog.getByRole('checkbox')).not.toBeChecked()
    await expect(note).toHaveValue('유지할 가상 메모')
    await expect(initial.locator('option:not(:disabled)')).toHaveText([
      '1회',
      '2회',
      '3회',
      '4회',
      '5회',
    ])
    if (previousInitial === 100) {
      await expect(initial).toHaveValue('100')
      await expect(initial.locator('option:checked')).toHaveJSProperty('disabled', true)
      await expect(reason).toHaveValue('충돌 전 가상 사유')
      await dialog.getByRole('checkbox').check()
      await expect(dialog.getByRole('button', { name: '저장', exact: true })).toBeDisabled()
      await initial.selectOption('1')
      await expect(dialog.getByRole('checkbox')).not.toBeChecked()
      await expect(reason).toHaveValue('')
      await reason.fill('재선택 가상 사유')
    }
    if (previousInitial !== 100) {
      await expect(initial).toHaveValue(String(previousInitial))
    }
    if (previousInitial === 1 || previousInitial === 3) {
      await expect(reason).toHaveValue('충돌 전 가상 사유')
    }
    if (previousInitial === 5) await expect(reason).toHaveCount(0)
    await dialog.getByRole('checkbox').check()
    await dialog.getByRole('button', { name: '저장', exact: true }).click()
    await expect(dialog).toHaveCount(0)
    expect(writes.map((input) => input.productVersion)).toEqual([1, 2])
    expect(writes[0].sessionPurchase?.initialRemainingSessions).toBe(previousInitial)
    expect(writes[1].sessionPurchase).toMatchObject({
      initialRemainingSessions: previousInitial === 100 ? 1 : previousInitial,
      initialRemainingReason: previousInitial === 100 ? '재선택 가상 사유' : '충돌 전 가상 사유',
    })
  })
}

test('#218 KST 자정 충돌 뒤 조회가 실패해도 초안을 보존하고 최신 날짜에 두 유형을 열어 준다', async ({
  page,
}) => {
  const endDate = '2026-12-08'
  let today = endDate
  let current: ManagedMember = {
    ...member,
    version: 2,
    currentPeriodVersion: 1,
    status: 'expired',
    membership: previousPurchasePeriod('months', '2026-12-07'),
  }
  await mockPurchaseDetail(page, () => ({ current, today }))
  let failDetail = false
  await page.route(`**/api/admin/dojos/${member.branchId}/members/${member.id}`, (route) => {
    if (failDetail) {
      failDetail = false
      return route.fulfill({ status: 503, json: { code: 'DATABASE_UNAVAILABLE' } })
    }
    return route.fallback()
  })
  const writes: PurchaseInput[] = []
  await page.route(`**/members/${member.id}/purchases`, (route) => {
    const payload: unknown = route.request().postDataJSON()
    writes.push(parsePurchaseInput(payload))
    if (writes.length === 1) {
      today = '2026-12-09'
      current = { ...current, status: 'expired' }
      failDetail = true
      return route.fulfill({
        status: 409,
        json: {
          code: 'CONFLICT',
          message: '한국 날짜가 변경됐습니다. 구매 기간을 다시 확인해주세요.',
        },
      })
    }
    return route.fulfill({ json: { branchId: member.branchId, targetId: member.id, version: 3 } })
  })

  const dialog = await openPurchaseWithProduct(page, 'months')
  const products = dialog.getByRole('combobox', { name: '상품', exact: true })
  const note = dialog.getByRole('textbox', { name: '메모 (선택)', exact: true })
  const confirmation = dialog.getByRole('checkbox')
  const save = dialog.getByRole('button', { name: '저장', exact: true })
  await expect(products.getByRole('option')).toHaveCount(3)
  await note.fill('자정 전 가상 구매 초안')
  await confirmation.check()
  await save.click()

  const reload = dialog.getByRole('button', { name: '최신 정보 다시 조회', exact: true })
  await expect(reload).toBeVisible()
  await expect(purchaseSaveConflict(page)).toHaveCount(0)
  await expect(note).toHaveValue('자정 전 가상 구매 초안')
  await expect(save).toBeDisabled()
  expect(writes).toHaveLength(1)

  await reload.click()
  await expect(reload).toHaveCount(0)
  await expect(purchaseSaveConflict(page)).toHaveCount(0)
  await expect(dialog.getByRole('alert')).toHaveText(
    '이용 날짜가 바뀌었어요. 구매 조건을 확인한 뒤 다시 저장해 주세요.',
  )
  await expect(products).toBeFocused()
  await expect(products.getByRole('option')).toHaveCount(3)
  await expect(products).toHaveValue(purchaseProducts[0].id)
  await expect(dialog.getByText(/현재 이용기간에는 .*만 추가 구매할 수 있습니다\./)).toHaveCount(0)
  await expect(dialog.getByLabel('시작일', { exact: true })).toHaveValue('2026-12-08')
  await expect(confirmation).not.toBeChecked()
  await expect(save).toBeDisabled()
  await confirmation.check()
  await save.click()
  await expect(dialog).toHaveCount(0)
  expect(writes).toMatchObject([
    { expectedToday: endDate, note: '자정 전 가상 구매 초안' },
    { expectedToday: '2026-12-09', startDate: '2026-12-08', note: '자정 전 가상 구매 초안' },
  ])
})

test('#218 계약 갱신으로 허용 유형이 바뀌면 이전 상품을 표시하고 저장을 막는다', async ({
  page,
}, testInfo) => {
  const today = '2026-12-09'
  let current: ManagedMember = {
    ...member,
    version: 2,
    currentPeriodVersion: 1,
    status: 'expired',
    membership: previousPurchasePeriod('months', '2026-12-08'),
  }
  await mockPurchaseDetail(page, () => ({ current, today }))
  const writes: PurchaseInput[] = []
  await page.route(`**/members/${member.id}/purchases`, (route) => {
    const payload: unknown = route.request().postDataJSON()
    writes.push(parsePurchaseInput(payload))
    current = {
      ...current,
      version: 3,
      currentPeriodVersion: 2,
      status: 'active',
      membership: previousPurchasePeriod('sessions', '2026-12-31'),
    }
    return route.fulfill({ status: 409, json: { code: 'CONFLICT' } })
  })

  await page.setViewportSize({ width: 390, height: 844 })
  const dialog = await openPurchaseWithProduct(page, 'months')
  const products = dialog.getByRole('combobox', { name: '상품', exact: true })
  const note = dialog.getByRole('textbox', { name: '메모 (선택)', exact: true })
  const confirmation = dialog.getByRole('checkbox')
  const save = dialog.getByRole('button', { name: '저장', exact: true })
  await note.fill('계약 변경 전 가상 구매 초안')
  await confirmation.check()
  await save.click()
  await confirmPurchaseSaveConflict(page)

  await expect(products).toHaveValue('expired-month-product')
  await expect(products.locator('option:checked')).toHaveJSProperty('disabled', true)
  const close = dialog.getByRole('button', { name: '닫기', exact: true })
  await close.focus()
  await page.keyboard.press('Tab')
  await expect(products).toBeFocused()
  await expect(products).toHaveAccessibleDescription(
    '현재 횟수권을 모두 사용하거나 이용기간이 끝나면 구매할 수 있습니다.',
  )
  const notice = dialog.getByText(
    '현재 횟수권을 모두 사용하거나 이용기간이 끝나면 구매할 수 있습니다.',
  )
  await expect(notice).toBeVisible()
  expect(
    await products.evaluate((select) => {
      const notice = document.getElementById(select.getAttribute('aria-describedby') ?? '')
      if (!notice) throw new Error('상품 제한 안내를 찾을 수 없습니다.')
      const selectStyle = getComputedStyle(select)
      const outlineEdge =
        select.getBoundingClientRect().bottom +
        parseFloat(selectStyle.outlineWidth) +
        parseFloat(selectStyle.outlineOffset)
      return notice.getBoundingClientRect().top - outlineEdge
    }),
  ).toBeGreaterThanOrEqual(0)
  await dialog.screenshot({ path: testInfo.outputPath('purchase-options-focused-mobile.png') })
  await expect(note).toHaveValue('계약 변경 전 가상 구매 초안')
  await expect(confirmation).not.toBeChecked()
  await expect(save).toBeDisabled()
  expect(writes).toHaveLength(1)
})

test('409 뒤 다른 관리자가 횟수권을 구매했다면 날짜가 겹치지 않아도 추가 구매를 막는다', async ({
  page,
}) => {
  const today = '2027-01-20'
  const previous = previousPurchasePeriod('months', '2027-01-10', '2027-01-01')
  const concurrent: CurrentMembership = {
    ...previousPurchasePeriod('sessions', '2027-01-29', '2027-01-11'),
    id: 'concurrent-purchase-period',
    terms: { type: 'sessions', totalSessions: 5, remainingSessions: 3 },
  }
  let current: ManagedMember = {
    ...member,
    version: 2,
    currentPeriodVersion: 1,
    status: 'expired',
    membership: previous,
  }
  await mockPurchaseDetail(page, () => ({ current, today }))
  const writes: PurchaseInput[] = []
  await page.route(`**/members/${member.id}/purchases`, (route) => {
    const payload: unknown = route.request().postDataJSON()
    writes.push(parsePurchaseInput(payload))
    if (writes.length === 1) {
      current = {
        ...current,
        version: 3,
        currentPeriodVersion: 2,
        status: 'active',
        membership: concurrent,
      }
      return route.fulfill({ status: 409, json: { code: 'CONFLICT' } })
    }
    return route.fulfill({ json: { branchId: member.branchId, targetId: member.id, version: 4 } })
  })

  const dialog = await openPurchaseWithProduct(page, 'sessions')
  const start = dialog.getByLabel('시작일', { exact: true })
  const end = dialog.getByLabel('마지막 이용일', { exact: true })
  const confirmation = dialog.getByRole('checkbox')
  const save = dialog.getByRole('button', { name: '저장', exact: true })
  await start.fill('2027-01-30')
  await end.fill('2027-02-28')
  await expect(purchaseReviewValue(dialog, '이번 구매 시작일')).toHaveText('2027-01-30')
  await expect(purchaseReviewValue(dialog, '이번 구매 마지막 이용일')).toHaveText('2027-02-28')
  await expect(dialog.getByText('2027-01-30 ~ 2027-02-28 (새 기간 등록)')).toBeVisible()
  await confirmation.check()
  await save.click()
  await confirmPurchaseSaveConflict(page)

  const options = dialog.getByRole('combobox', { name: '상품', exact: true })
  await expect(options).toHaveValue('expired-session-product')
  await expect(options.locator('option:checked')).toHaveJSProperty('disabled', true)
  await expect(options).toHaveAccessibleDescription(
    '현재 횟수권을 모두 사용하거나 이용기간이 끝나면 구매할 수 있습니다.',
  )
  const attempted = dialog.getByRole('definition').filter({ hasText: '2027-01-30' })
  await expect(attempted).toBeVisible()
  await expect(save).toBeDisabled()
  expect(writes).toHaveLength(1)
  await dialog.getByRole('button', { name: '닫기', exact: true }).click()
  await expect(page.getByRole('button', { name: '회원권 예약 구매', exact: true })).toBeEnabled()
})

test('개월권 재구매에서 이전 날짜가 바뀌면 시작일을 다시 확인한다', async ({ page }) => {
  const today = '2027-01-31'
  const membership = previousPurchasePeriod('months', '2027-01-28', '2027-01-01')
  let current: ManagedMember = {
    ...member,
    version: 2,
    currentPeriodVersion: 1,
    status: 'expired',
    membership,
  }
  await mockPurchaseDetail(page, () => ({ current, today }))
  const versions: [number, number | null][] = []
  await page.route(`**/members/${member.id}/purchases`, (route) => {
    const payload: unknown = route.request().postDataJSON()
    const input = parsePurchaseInput(payload)
    expect(input).toMatchObject({
      periodId: membership.id,
      productVersion: 1,
      expectedToday: today,
      termsConfirmed: true,
    })
    versions.push([input.memberVersion, input.periodVersion])
    if (input.memberVersion === 2) {
      current = {
        ...current,
        version: 3,
        currentPeriodVersion: 2,
        membership: { ...membership, endDate: '2027-01-29' },
      }
      return route.fulfill({ status: 409, json: { code: 'CONFLICT' } })
    }
    return route.fulfill({ json: { branchId: member.branchId, targetId: member.id, version: 4 } })
  })

  const dialog = await openPurchaseWithProduct(page, 'months')
  const confirmation = dialog.getByRole('checkbox')
  const save = dialog.getByRole('button', { name: '저장', exact: true })
  const start = dialog.getByLabel('시작일', { exact: true })
  await start.fill('2027-01-29')
  await expect(purchaseReviewValue(dialog, '이번 구매 시작일')).toHaveText('2027-01-29')
  await expect(purchaseReviewValue(dialog, '이번 구매 마지막 이용일')).toHaveText('2027-02-28')
  await confirmation.check()
  await save.click()
  await confirmPurchaseSaveConflict(page)
  await expect(start).toHaveValue('2027-01-29')
  await expect(start).toHaveAttribute('aria-invalid', 'true')
  await expect(save).toBeDisabled()
  await start.fill('2027-01-30')
  await expect(purchaseReviewValue(dialog, '이번 구매 시작일')).toHaveText('2027-01-30')
  await expect(purchaseReviewValue(dialog, '이번 구매 마지막 이용일')).toHaveText('2027-02-28')
  expect(versions).toEqual([[2, 1]])
  await confirmation.check()
  await save.click()
  await expect(dialog).toHaveCount(0)
  expect(versions).toEqual([
    [2, 1],
    [3, 2],
  ])
})

test('개월권 재구매 중 KST 자정을 넘기면 약속한 시작일을 유지하고 재확인한다', async ({ page }) => {
  let today = '2026-12-08'
  const current: ManagedMember = {
    ...member,
    version: 2,
    currentPeriodVersion: 1,
    status: 'expired',
    membership: previousPurchasePeriod('months', '2026-12-07'),
  }
  await mockPurchaseDetail(page, () => ({ current, today }))
  const submittedDates: string[] = []
  await page.route(`**/members/${member.id}/purchases`, (route) => {
    const payload: unknown = route.request().postDataJSON()
    const input = parsePurchaseInput(payload)
    submittedDates.push(input.expectedToday)
    if (input.expectedToday === '2026-12-08') {
      today = '2026-12-09'
      return route.fulfill({ status: 409, json: { code: 'CONFLICT' } })
    }
    expect(input.startDate).toBe('2026-12-08')
    return route.fulfill({ json: { branchId: member.branchId, targetId: member.id, version: 3 } })
  })
  const dialog = await openPurchaseWithProduct(page, 'months')
  const start = dialog.getByLabel('시작일', { exact: true })
  const note = dialog.getByRole('textbox', { name: '메모 (선택)', exact: true })
  const save = dialog.getByRole('button', { name: '저장', exact: true })
  const confirmation = dialog.getByRole('checkbox')
  await note.fill('자정 경계 초안')
  await confirmation.check()
  await save.click()
  await expect(start).toBeEditable()
  await expect(start).toHaveValue('2026-12-08')
  await expect(purchaseSaveConflict(page)).toHaveCount(0)
  await expect(dialog.getByRole('alert')).toHaveText(
    '이용 날짜가 바뀌었어요. 구매 조건을 확인한 뒤 다시 저장해 주세요.',
  )
  await expect(start).toHaveAttribute('min', '2026-12-08')
  await expect(dialog.getByText(overlapMessage, { exact: true })).toHaveCount(0)
  await expect(note).toHaveValue('자정 경계 초안')
  await expect(confirmation).not.toBeChecked()
  await expect(save).toBeDisabled()
  await confirmation.check()
  await save.click()
  await expect(dialog).toHaveCount(0)
  expect(submittedDates).toEqual(['2026-12-08', '2026-12-09'])
})

test('#321 횟수권 마지막 이용일의 하한을 적용하고 입력한 두 날짜를 유지한다', async ({
  page,
}, testInfo) => {
  const today = '2026-10-07'
  await mockPurchaseDetail(page, () => ({
    current: { ...member, currentPeriodVersion: null },
    today,
  }))
  const writes: PurchaseInput[] = []
  await page.route(`**/members/${member.id}/purchases`, (route) => {
    writes.push(parsePurchaseInput(route.request().postDataJSON()))
    return route.fulfill({ json: { branchId: member.branchId, targetId: member.id, version: 2 } })
  })
  const dialog = await openPurchaseWithProduct(page, 'sessions')
  const start = dialog.getByLabel('시작일', { exact: true })
  const end = dialog.getByLabel('마지막 이용일', { exact: true })
  const save = dialog.getByRole('button', { name: '저장', exact: true })
  await start.fill('2026-10-05')
  await end.fill('2026-10-06')
  await dialog.getByRole('checkbox').check()
  await expect(end).toHaveAttribute('min', today)
  await expect(end).toHaveAccessibleDescription('마지막 이용일은 오늘 또는 그 이후로 선택해주세요.')
  await expect(end).toHaveValue('2026-10-06')
  await expect(save).toBeDisabled()
  expect(writes).toHaveLength(0)

  await start.fill('2026-10-10')
  await end.fill('2026-10-08')
  await expect(end).toHaveAttribute('min', '2026-10-10')
  await expect(end).toHaveAccessibleDescription('마지막 이용일은 시작일과 같거나 이후여야 합니다.')
  await expect(save).toBeDisabled()
  await end.fill('2026-10-10')
  await start.fill('2026-10-12')
  await expect(start).toHaveValue('2026-10-12')
  await expect(end).toHaveValue('2026-10-10')
  await expect(end).toHaveAccessibleDescription('마지막 이용일은 시작일과 같거나 이후여야 합니다.')
  await expect(save).toBeDisabled()
  await page.screenshot({ path: testInfo.outputPath('session-pass-end-date-invalid.png') })
  await end.fill('2026-10-12')
  await expect(end).toHaveAttribute('aria-invalid', 'false')
  await dialog.getByRole('checkbox').check()
  await save.click()
  await expect(dialog).toHaveCount(0)
  expect(writes).toHaveLength(1)
  expect(writes[0].sessionPurchase).toMatchObject({
    startDate: '2026-10-12',
    endDate: '2026-10-12',
  })
})

for (const [label, endDate] of [
  ['종료일 수정 후 저장', '2026-10-07'],
  ['유효한 종료일 그대로 다시 저장', '2026-10-10'],
] as const) {
  test(`#321 횟수권 구매의 한국 자정 이후 ${label}`, async ({ page }, testInfo) => {
    const before = '2026-10-07'
    const after = '2026-10-08'
    let today = before
    const current = { ...member, currentPeriodVersion: null }
    await mockPurchaseDetail(page, () => ({ current, today }))
    const writes: PurchaseInput[] = []
    await page.route(`**/members/${member.id}/purchases`, (route) => {
      const input = parsePurchaseInput(route.request().postDataJSON())
      writes.push(input)
      if (input.expectedToday === before) {
        today = after
        return route.fulfill({ status: 409, json: { code: 'CONFLICT' } })
      }
      return route.fulfill({ json: { branchId: member.branchId, targetId: member.id, version: 2 } })
    })
    const dialog = await openPurchaseWithProduct(page, 'sessions')
    const start = dialog.getByLabel('시작일', { exact: true })
    const end = dialog.getByLabel('마지막 이용일', { exact: true })
    const paymentDate = dialog.getByLabel('실제 결제일')
    const note = dialog.getByRole('textbox', { name: '메모 (선택)', exact: true })
    const save = dialog.getByRole('button', { name: '저장', exact: true })
    const confirmation = dialog.getByRole('checkbox')
    await start.fill('2026-10-05')
    await end.fill(endDate)
    await note.fill('가상 자정 구매 초안')
    await confirmation.check()
    await save.click()
    await expect(
      dialog.getByText('이용 날짜가 바뀌었어요. 구매 조건을 확인한 뒤 다시 저장해 주세요.'),
    ).toBeVisible()
    await expect(start).toHaveValue('2026-10-05')
    await expect(paymentDate).toHaveValue(before)
    await expect(end).toHaveValue(endDate)
    await expect(end).toHaveAttribute('min', after)
    await expect(note).toHaveValue('가상 자정 구매 초안')
    await expect(confirmation).toBeChecked()
    expect(writes).toHaveLength(1)
    if (endDate === before) {
      await expect(end).toHaveAccessibleDescription(
        '마지막 이용일은 오늘 또는 그 이후로 선택해주세요.',
      )
      await expect(save).toBeDisabled()
      await page.screenshot({ path: testInfo.outputPath('session-pass-midnight-invalid.png') })
      await end.fill(after)
      await confirmation.check()
    }
    await expect(save).toBeEnabled()
    await save.click()
    await expect(dialog).toHaveCount(0)
    expect(writes).toHaveLength(2)
    expect(writes[1]).toEqual({
      ...writes[0],
      expectedToday: after,
      sessionPurchase: {
        ...writes[0].sessionPurchase,
        endDate: endDate === before ? after : endDate,
      },
    })
  })
}

test('#321 자정과 상품 버전이 함께 바뀌면 날짜와 상품 재확인을 함께 안내한다', async ({ page }) => {
  const before = '2026-10-07'
  const after = '2026-10-08'
  let today = before
  let productVersion = 1
  const current = { ...member, currentPeriodVersion: null }
  await mockPurchaseDetail(page, () => ({ current, today }))
  await page.route(`**/api/admin/dojos/${member.branchId}/products`, (route) =>
    route.fulfill({
      json: {
        branchId: member.branchId,
        products: purchaseProducts.map((product) =>
          product.type === 'sessions' ? { ...product, version: productVersion } : product,
        ),
      },
    }),
  )
  const writes: PurchaseInput[] = []
  await page.route(`**/members/${member.id}/purchases`, (route) => {
    const input = parsePurchaseInput(route.request().postDataJSON())
    writes.push(input)
    if (input.expectedToday === before) {
      today = after
      productVersion = 2
      return route.fulfill({ status: 409, json: { code: 'CONFLICT' } })
    }
    return route.fulfill({ json: { branchId: member.branchId, targetId: member.id, version: 2 } })
  })
  const dialog = await openPurchaseWithProduct(page, 'sessions')
  const start = dialog.getByLabel('시작일', { exact: true })
  const end = dialog.getByLabel('마지막 이용일', { exact: true })
  const confirmation = dialog.getByRole('checkbox')
  const save = dialog.getByRole('button', { name: '저장', exact: true })
  await start.fill('2026-10-05')
  await end.fill('2026-10-10')
  await confirmation.check()
  await save.click()
  await confirmPurchaseSaveConflict(page)
  await expect(
    dialog.getByText('이용 날짜가 바뀌었어요. 구매 조건을 확인한 뒤 다시 저장해 주세요.'),
  ).toBeVisible()
  await expect(start).toHaveValue('2026-10-05')
  await expect(end).toHaveValue('2026-10-10')
  await expect(confirmation).not.toBeChecked()
  await expect(save).toBeDisabled()
  await confirmation.check()
  await save.click()
  await expect(dialog).toHaveCount(0)
  expect(writes).toHaveLength(2)
  expect(writes[1]).toEqual({ ...writes[0], productVersion: 2, expectedToday: after })
})

/** 회원 요약에서 마지막 이용일에 연결된 값을 찾는다. */
function memberPeriodEnd(page: Page) {
  return page
    .getByRole('region', { name: '회원 요약', exact: true })
    .locator('dl > div')
    .filter({ has: page.getByText('마지막 이용일', { exact: true }) })
    .getByRole('definition')
}

async function expectMemberPeriodEnd(page: Page, date: string) {
  const endDate = memberPeriodEnd(page)
  await expect(endDate).toHaveText(date)
  await expect(endDate).toBeVisible()
}

test('회원 전화번호는 목록·요약·작업 창·변경 이력에서 하이픈을 표시하고 입력과 메모는 보존한다', async ({
  page,
}, testInfo) => {
  const profile: ManagedMember = {
    ...member,
    currentPeriodVersion: null,
    phone: '01011112222',
    note: '01011112222',
  }
  await mockMemberDetail(page, profile)
  const searches: string[] = []
  await page.route('**/api/admin/dojos/rouge-suwon/members?*', (route) => {
    searches.push(new URL(route.request().url()).searchParams.get('q') ?? '')
    return route.fulfill({ json: { ...directory, members: [profile] } })
  })
  await page.route('**/products', (route) =>
    route.fulfill({
      json: {
        branchId: profile.branchId,
        products: [],
      },
    }),
  )
  const change: MemberChangeResponseEntry = {
    id: 'synthetic-phone-format-change',
    operation: 'member_edit',
    beforeJson: JSON.stringify({ phone: '01011112222', note: '01011112222' }),
    afterJson: JSON.stringify({ phone: '01022223333', note: '01022223333' }),
    recordedBy: '가상 전화번호 확인 관리자',
    recordedAt: '2026-10-07T03:00:00.000Z',
  }
  await page.route(`**/members/${profile.id}/changes`, (route) =>
    route.fulfill({
      json: {
        branchId: profile.branchId,
        memberId: profile.id,
        entries: [change],
      },
    }),
  )
  await page.goto('/admin/suwon/members')
  await expect(
    page.getByText('허용된 지점의 저장된 회원을 조회하고 등록합니다.', { exact: true }),
  ).toHaveCount(0)
  await expect(page.locator('.page-heading .page-description')).toHaveCount(0)
  await expect(page.getByRole('cell', { name: profile.name, exact: true })).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('member-phone-list.png'), fullPage: true })
  await expect(page.getByRole('cell', { name: '010-1111-2222', exact: true })).toBeVisible()
  const search = page.getByRole('textbox', { name: '회원 이름 또는 전화번호 검색' })
  for (const query of ['010-1111', '0101111']) {
    await search.fill(query)
    await expect.poll(() => searches.includes(query)).toBe(true)
    await expect(page.getByRole('cell', { name: '010-1111-2222', exact: true })).toBeVisible()
  }
  await page.getByRole('link', { name: `${profile.name}`, exact: true }).click()
  await expect(page.locator('.member-summary-phone')).toHaveText('010-1111-2222')
  await page.getByRole('button', { name: '회원권 등록', exact: true }).click()
  const purchase = page.getByRole('dialog', { name: '회원권 등록', exact: true })
  await expect(purchase).not.toContainText(`${profile.name} · 010-1111-2222`)
  await purchase.getByRole('button', { name: '닫기', exact: true }).click()
  await page.getByRole('button', { name: '회원 정보 수정', exact: true }).click()
  const editor = page.getByRole('dialog', { name: '회원 정보 수정', exact: true })
  await expectMemberPhone(editor, '01011112222')
  await editor.getByRole('button', { name: '닫기', exact: true }).click()
  const table = page.getByRole('table', { name: '회원 정보 변경 내역', exact: true })
  const phone = table.getByRole('row').filter({
    has: page.getByRole('rowheader', { name: '전화번호', exact: true }),
  })
  await expect(phone.locator('.member-change-value')).toHaveText(['010-1111-2222', '010-2222-3333'])
  const note = table.getByRole('row').filter({
    has: page.getByRole('rowheader', { name: '메모', exact: true }),
  })
  await expect(note.locator('.member-change-value')).toHaveText(['01011112222', '01022223333'])
  await page.screenshot({ path: testInfo.outputPath('member-phone-detail.png'), fullPage: true })
})

test('회원 상세는 요약과 업무별 탭을 함께 표시하고 모바일에서도 넘치지 않는다', async ({
  page,
}, testInfo) => {
  await mockMemberDetail(page, { ...member, currentPeriodVersion: null })
  await page.goto(`/admin/suwon/members/${member.id}`)
  await expect(page.getByRole('heading', { name: member.name, exact: true })).toBeVisible()
  // 공통 기간 요약과 이력은 회원권 화면에서 확인한다.
  await openMembershipHistory(page)
  await expect(page.getByRole('region', { name: '회원권 이력', exact: true })).toBeVisible()
  await page.screenshot({
    path: testInfo.outputPath('member-detail-before-or-after-desktop.png'),
    fullPage: true,
  })

  const summary = page.getByRole('region', { name: '회원 요약', exact: true })
  await expect(summary).toContainText('010-1111-5678')
  await expect(summary).toContainText('회원권 없음')
  await expect(summary).toContainText('등록된 회원권이 없습니다.')
  await expect(page.getByRole('heading', { name: '등록된 회원권이 없습니다' })).toHaveCount(0)
  const tabs = page.getByRole('tablist', { name: '회원 상세 보기', exact: true })
  await expect(tabs.getByRole('tab')).toHaveCount(3)
  await expect(tabs.getByRole('tab', { name: '회원권', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  )
  const tabBounds = await tabs.boundingBox()
  expect(tabBounds).not.toBeNull()
  expect((tabBounds?.y ?? 0) + (tabBounds?.height ?? 0)).toBeLessThanOrEqual(900)
  await expect(page.getByRole('region', { name: '회원 정보 수정', exact: true })).toHaveCount(0)
  await expect(page.getByRole('region', { name: '회원 출석 이력', exact: true })).toHaveCount(0)
  await expect(
    page.getByRole('region', { name: '회원 출석 이력', exact: true, includeHidden: true }),
  ).toBeHidden()
  await page.getByRole('button', { name: '회원 정보 수정', exact: true }).click()
  const editor = page.getByRole('dialog', { name: '회원 정보 수정', exact: true })
  await expect(editor).toBeVisible()
  await expect(page.getByRole('tablist', { name: '회원 상세 보기', exact: true })).toHaveCount(0)
  await expect(
    page.locator('[role="tablist"][aria-label="회원 상세 보기"] [role="tab"]').filter({
      hasText: '회원 정보',
    }),
  ).toHaveAttribute('aria-selected', 'true')
  await expect(editor.getByRole('region', { name: '회원 정보 수정', exact: true })).toBeVisible()
  await editor.getByRole('button', { name: '닫기', exact: true }).click()
  await expect(editor).not.toBeVisible()
  await expect(tabs.getByRole('tab', { name: '회원 정보', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  )
  await expect(
    page.getByRole('heading', { name: '회원 정보 변경 이력', exact: true }),
  ).toBeVisible()
  await expect(summary).toBeVisible()

  const informationTab = tabs.getByRole('tab', { name: '회원 정보', exact: true })
  await informationTab.focus()
  await informationTab.press('ArrowRight')
  const attendanceTab = tabs.getByRole('tab', { name: '출석', exact: true })
  await expect(attendanceTab).toBeFocused()
  await expect(attendanceTab).toHaveAttribute('aria-selected', 'true')
  await expect(page.getByRole('region', { name: '회원 출석 이력', exact: true })).toBeVisible()
  await attendanceTab.press('Home')
  const membershipTab = tabs.getByRole('tab', { name: '회원권', exact: true })
  await expect(membershipTab).toBeFocused()
  await expect(membershipTab).toHaveAttribute('aria-selected', 'true')
  await membershipTab.press('End')
  await expect(attendanceTab).toBeFocused()
  await expect(attendanceTab).toHaveAttribute('aria-selected', 'true')
  await attendanceTab.press('ArrowRight')
  await expect(membershipTab).toBeFocused()
  await expect(membershipTab).toHaveAttribute('aria-selected', 'true')
  const membershipPanel = page.getByRole('tabpanel', { name: '회원권', exact: true })
  await expect(membershipPanel).toHaveCount(1)
  const historyTabs = membershipPanel.getByRole('tablist', { name: '회원권 이력 종류' })
  await expect(historyTabs.getByRole('tab')).toHaveCount(6)
  const firstHistoryTab = historyTabs.getByRole('tab', { name: '구매 이력', exact: true })
  const lastHistoryTab = historyTabs.getByRole('tab', { name: '기간 변경 이력', exact: true })
  await expect(firstHistoryTab).toHaveAttribute('aria-selected', 'true')
  await firstHistoryTab.focus()
  await firstHistoryTab.press('End')
  await expect(lastHistoryTab).toBeFocused()
  await expect(lastHistoryTab).toHaveAttribute('aria-selected', 'true')
  await lastHistoryTab.press('Home')
  await expect(firstHistoryTab).toBeFocused()
  await firstHistoryTab.press('ArrowLeft')
  await expect(lastHistoryTab).toBeFocused()
  await lastHistoryTab.press('ArrowRight')
  await expect(firstHistoryTab).toBeFocused()
  await expect(
    membershipPanel.getByRole('region', { name: '회원권 이력', exact: true }),
  ).toBeVisible()
  expect(
    await membershipTab.evaluate((tab) => {
      const panelId = tab.getAttribute('aria-controls')
      const panel = panelId ? document.getElementById(panelId) : null
      return panel?.getAttribute('aria-labelledby') === tab.id && !panel.hasAttribute('hidden')
    }),
  ).toBe(true)

  await page.setViewportSize({ width: 390, height: 844 })
  await expect(summary).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  )
  await page.screenshot({
    path: testInfo.outputPath('member-detail-summary-and-tabs-mobile.png'),
    fullPage: true,
  })
})

test('마지막 이용일 당일과 다음 날의 회원 요약은 실제 상태와 기간을 구분한다', async ({ page }) => {
  const profile: ManagedMember = {
    ...member,
    status: 'active',
    currentPeriodVersion: 1,
    membership: {
      id: 'synthetic-summary-period',
      productName: '가상 요약 상품',
      startDate: '2026-10-01',
      endDate: directory.today,
      status: 'active',
      pauses: [],
    },
  }
  await mockMemberDetail(page, profile)
  await page.goto(`/admin/suwon/members/${profile.id}`)
  const summary = page.getByRole('region', { name: '회원 요약', exact: true })
  const tabs = page.getByRole('tablist', { name: '회원 상세 보기', exact: true })
  for (const name of ['회원권', '회원 정보', '출석']) {
    await tabs.getByRole('tab', { name, exact: true }).click()
    await expect(summary.getByText('이용 중', { exact: true })).toBeVisible()
    await expect(summary.getByRole('heading', { name: '현재 이용기간', exact: true })).toBeVisible()
    await expect(summary.locator('.member-summary-availability')).toHaveCount(0)
    await expectMemberPeriodEnd(page, directory.today)
    for (const value of ['2026-10-01', '가상 요약 상품']) {
      await expect(summary.getByRole('definition').filter({ hasText: value })).toHaveText(value)
    }
  }
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(memberPeriodEnd(page)).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)

  let status: ManagedMember['status'] = 'expired'
  let today = '2026-10-08'
  await page.route(`**/api/admin/dojos/${profile.branchId}/members/${profile.id}`, (route) =>
    route.fulfill({
      json: {
        branchId: profile.branchId,
        member: { ...profile, status },
        today,
        environment: 'test',
      },
    }),
  )
  await page.reload()
  await expect(summary.getByText('만료', { exact: true })).toBeVisible()
  await expect(summary.getByText(`${directory.today}에 만료된 기간입니다.`)).toBeVisible()
  await expect(summary.getByRole('heading', { name: '기록된 이용기간', exact: true })).toBeVisible()
  await expectMemberPeriodEnd(page, directory.today)

  status = 'upcoming'
  today = '2026-09-30'
  await page.reload()
  await expect(
    summary.getByText(`2026-10-01부터 ${directory.today}까지 이용 가능 (시작 전)`, { exact: true }),
  ).toBeVisible()
  await expect(summary.getByRole('heading', { name: '현재 이용기간', exact: true })).toBeVisible()
  await expectMemberPeriodEnd(page, directory.today)
})

for (const type of ['months', 'sessions'] as const) {
  test(`날짜 만료된 ${type} 회원권의 마지막 이용일 안내`, async ({ page }) => {
    const today = '2026-12-09'
    const current: ManagedMember = {
      ...member,
      status: 'expired',
      currentPeriodVersion: 1,
      membership: previousPurchasePeriod(type, '2026-12-08', '2026-11-01', 2),
    }
    await mockPurchaseDetail(page, () => ({ current, today }))
    await page.goto(`/admin/suwon/members/${member.id}`)
    const summary = page.getByRole('region', { name: '회원 요약', exact: true })
    await expect(summary.getByText('만료', { exact: true })).toBeVisible()
    const text =
      type === 'sessions' ? '만료 · 마지막 이용일 2026-12-08' : '2026-12-08에 만료된 기간입니다.'
    await expect(summary.getByText(text, { exact: true })).toBeVisible()
    await expectMemberPeriodEnd(page, '2026-12-08')
    if (type === 'sessions') await expect(summary.getByText('2회', { exact: true })).toBeVisible()
  })
}

test('회원권은 여섯 읽기 탭을 제공하고 등록 전 불가능한 처리를 노출하지 않는다', async ({
  page,
}, testInfo) => {
  await mockMemberDetail(page, { ...member, currentPeriodVersion: null })
  await page.goto(`/admin/suwon/members/${member.id}`)
  const mainTabs = page.getByRole('tablist', { name: '회원 상세 보기', exact: true })
  await expect(mainTabs.getByRole('tab')).toHaveCount(3)
  // 승인된 시안 3: 구매·휴회 같은 행동을 탭으로 분류하지 않고 모달로 시작한다.
  await expect(page.getByRole('tablist', { name: '회원권 관리 보기', exact: true })).toHaveCount(0)
  await expect(mainTabs.getByRole('tab', { name: '회원권', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  )
  await expect(page.getByRole('button', { name: '회원권 등록', exact: true })).toBeVisible()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.getByRole('region', { name: '회원권 이력', exact: true })).toBeVisible()
  for (const name of ['휴회 등록', '이용기간 변경', '환불 처리']) {
    await expect(page.getByRole('button', { name, exact: true })).toHaveCount(0)
  }
  const historyTabs = page.getByRole('tablist', { name: '회원권 이력 종류', exact: true })
  await expect(historyTabs.getByRole('tab')).toHaveCount(6)
  for (const { width, height } of [
    { width: 320, height: 844 },
    { width: 375, height: 844 },
    { width: 768, height: 844 },
    { width: 1440, height: 844 },
    { width: 844, height: 390 },
  ]) {
    await page.setViewportSize({ width, height })
    await expect(mainTabs).toBeVisible()
    for (const tab of await mainTabs.getByRole('tab').all()) {
      const bounds = await tab.boundingBox()
      expect(bounds).not.toBeNull()
      expect(bounds?.height).toBeGreaterThanOrEqual(44)
    }
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      `${width}px에서 회원 요약과 한 단계 탭이 화면 밖으로 넘치지 않는다`,
    ).toBe(true)
    const first = historyTabs.getByRole('tab', { name: '구매 이력', exact: true })
    const last = historyTabs.getByRole('tab', { name: '기간 변경 이력', exact: true })
    await first.focus()
    await first.press('End')
    await expect(last).toBeFocused()
    await expect(last).toBeInViewport()
    await last.press('Home')
    await expect(first).toBeFocused()
    await expect(first).toBeInViewport()
    await page.screenshot({
      path: testInfo.outputPath(`membership-single-level-${width}x${height}.png`),
      fullPage: true,
    })
  }
})

test('상품 약정과 횟수권 초기 잔여를 회원권 등록에서 확인한다', async ({ page }) => {
  await mockMemberDetail(page, { ...member, currentPeriodVersion: null })
  const common = { branchId: member.branchId, isActive: true, salesTerms: '', version: 1 }
  await page.route('**/api/admin/dojos/rouge-suwon/products', (route) =>
    route.fulfill({
      json: {
        branchId: member.branchId,
        products: [
          {
            ...common,
            id: 'month-three',
            name: '가상 주3 개월권',
            type: 'months',
            durationMonths: 1,
            weeklyAttendanceDays: 3,
          },
          ...[99, 100, 101].map((total) => ({
            ...common,
            id: `session-${total}`,
            name: `가상 ${total}회권`,
            type: 'sessions',
            totalSessions: total,
          })),
          {
            ...common,
            id: 'session-fifteen',
            name: '가상 15회권',
            type: 'sessions',
            totalSessions: 15,
          },
        ],
      },
    }),
  )
  let submitted: unknown
  await page.route(`**/members/${member.id}/purchases`, (route) => {
    submitted = route.request().postDataJSON()
    return route.fulfill({
      status: 201,
      json: { branchId: member.branchId, targetId: member.id, version: 2 },
    })
  })
  await page.goto(`/admin/suwon/members/${member.id}`)
  await page.getByRole('button', { name: '회원권 등록', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '회원권 등록', exact: true })
  const products = dialog.getByRole('combobox', { name: '상품', exact: true })
  await products.selectOption('month-three')
  await expect(dialog.getByText('3일 (상품 기준)', { exact: true })).toBeVisible()
  await expect(dialog.getByRole('combobox', { name: '주 출석 가능일' })).toHaveCount(0)
  for (const total of [99, 100, 101]) {
    await products.selectOption(`session-${total}`)
    const field = dialog.getByRole('combobox', { name: '초기 남은 횟수', exact: true })
    await expect(field).toHaveValue(String(total))
    await expect(field.locator('option[value="0"]')).toHaveCount(0)
    await field.selectOption('1')
    if (total <= 100) {
      await expect(dialog.getByRole('button', { name: '다음 횟수' })).toHaveCount(0)
      continue
    }
    await dialog.getByRole('button', { name: '다음 횟수' }).click()
    await expect(field).toHaveValue('1')
    await field.selectOption(String(total))
    await dialog.getByRole('button', { name: '이전 횟수' }).click()
    await expect(field).toHaveValue(String(total))
  }
  await products.selectOption('session-fifteen')
  const initial = dialog.getByRole('combobox', { name: '초기 남은 횟수', exact: true })
  await expect(initial).toHaveValue('15')
  await expect(initial.locator('option')).toHaveCount(15)
  await dialog.getByLabel('시작일', { exact: true }).fill('2026-10-07')
  const endDate = dialog.getByLabel('마지막 이용일', { exact: true })
  await endDate.fill('2026-10-06')
  await expect(endDate).toHaveAccessibleDescription(
    '마지막 이용일은 오늘 또는 그 이후로 선택해주세요.',
  )
  await endDate.fill('2027-01-31')
  const label = '초기 남은 횟수 변경 사유'
  await expect(dialog.getByRole('textbox', { name: label, exact: true })).toHaveCount(0)
  await expect(dialog.getByText('필수', { exact: true })).toHaveCount(0)
  await initial.selectOption('1')
  const reasonField = await expectRequiredReason(dialog, label)
  await dialog.getByRole('checkbox').check()
  const save = dialog.getByRole('button', { name: '저장', exact: true })
  await expectMissingReason(dialog, reasonField, label)
  await expect(save).toBeDisabled()
  expect(submitted).toBeUndefined()
  await initial.selectOption('15')
  await expect(reasonField).toHaveCount(0)
  await expect(dialog.getByText(`${label}를 입력해 주세요.`, { exact: true })).toHaveCount(0)
  await initial.selectOption('1')
  await expectRequiredReason(dialog, label)
  await dialog.getByRole('checkbox').check()
  await reasonField.fill('가상 기존 횟수 사용')
  await expect(reasonField).not.toHaveAttribute('aria-invalid', 'true')
  await save.click()
  await expect
    .poll(() => submitted)
    .toMatchObject({
      productId: 'session-fifteen',
      sessionPurchase: {
        startDate: '2026-10-07',
        endDate: '2027-01-31',
        initialRemainingSessions: 1,
        initialRemainingReason: '가상 기존 횟수 사용',
      },
    })
})

async function verifyPurchaseCancellation(
  page: Page,
  productType: 'months' | 'sessions',
  previous?: 'months' | 'sessions' | 'imported' | 'extension' | 'changed',
  { hasPayment = true } = {},
) {
  const sessionPurchase = productType === 'sessions'
  const productName = sessionPurchase ? '가상 취소 대상 횟수권' : '가상 취소 대상 1개월권'
  const membership: CurrentMembership = {
    id: 'synthetic-cancel-period',
    productName,
    startDate: '2026-10-07',
    endDate: '2026-11-06',
    status: 'active',
    pauses: [],
    terms: sessionPurchase
      ? { type: 'sessions', totalSessions: 10, remainingSessions: 10 }
      : { type: 'months', weeklyAttendanceDays: 7 },
  }
  let profile: ManagedMember = {
    ...member,
    status: 'active',
    version: 2,
    currentPeriodVersion: previous === 'changed' ? 2 : 1,
    membership,
  }
  const recording = {
    recordedBy: '가상 관리자',
    recordedById: 'synthetic-member-admin',
    recordedAt: '2026-10-07T00:00:00.000Z',
  }
  const purchase = {
    ...recording,
    salesTermsSnapshotJson: JSON.stringify({
      version: 'calendar-months-v1',
      description: '가상 판매 조건',
      startDayIncluded: true,
      weekendHolidayAutoExtension: false,
      minimumDaysGuaranteed: false,
    }),
    id: 'synthetic-cancel-purchase',
    periodId: membership.id,
    productName,
    ...(sessionPurchase
      ? {
          durationMonths: null,
          totalSessions: 10,
          initialRemainingSessions: 10,
          initialRemainingReason: '',
        }
      : { durationMonths: 1 }),
    calculatedStartDate: membership.startDate,
    calculatedEndDate: membership.endDate,
    salesTerms: '가상 판매 조건',
    purchasedAt: '2026-10-07T00:00:00.000Z',
  } as const
  const previousPeriod = {
    id: 'synthetic-earlier-period',
    startDate: '2026-09-07',
    endDate: '2026-10-06',
    status: 'active' as const,
    ...(previous === 'months' ? {} : { type: 'sessions' as const }),
  }
  const previousPurchase = {
    ...recording,
    id: 'synthetic-earlier-purchase',
    periodId: previous === 'extension' ? membership.id : previousPeriod.id,
    productName: previous === 'sessions' ? '가상 이전 횟수권' : '가상 이전 개월권',
    durationMonths: previous === 'sessions' ? null : 1,
    ...(previous === 'sessions'
      ? { totalSessions: 10, initialRemainingSessions: 10, initialRemainingReason: '' }
      : {}),
    calculatedStartDate: previousPeriod.startDate,
    calculatedEndDate: previousPeriod.endDate,
    salesTerms: '가상 이전 판매 조건',
    salesTermsSnapshotJson: purchase.salesTermsSnapshotJson,
    purchasedAt: '2026-09-07T00:00:00.000Z',
  }
  const hasHistoricalPeriod = previous && previous !== 'extension' && previous !== 'changed'
  let history: MemberHistory = {
    branchId: profile.branchId,
    memberId: profile.id,
    periods: [
      {
        id: membership.id,
        startDate: membership.startDate,
        endDate: membership.endDate,
        status: 'active',
      },
      ...(hasHistoricalPeriod ? [previousPeriod] : []),
    ],
    purchases:
      previous && previous !== 'imported' && previous !== 'changed'
        ? [purchase, previousPurchase]
        : [purchase],
    payments: hasPayment
      ? [
          {
            ...recording,
            id: 'synthetic-cancel-payment',
            purchaseId: purchase.id,
            method: 'cash',
            paidAt: recording.recordedAt,
            note: '',
          },
        ]
      : [],
    refunds: [],
    pauses: [],
    changes: [],
  }
  await mockMemberDetail(page, profile)
  const path = `/api/admin/dojos/${member.branchId}/members/${member.id}`
  await page.route(`**${path}`, (route) =>
    route.fulfill({
      json: {
        branchId: member.branchId,
        member: profile,
        today: directory.today,
        environment: 'test',
      },
    }),
  )
  await page.route(`**${path}/history`, (route) => route.fulfill({ json: history }))
  let block = true
  let changedAfterOpening = false
  const reason = '문의 중 상품을 잘못 저장함'
  let eligibilityRequests = 0
  const attempts: { body: unknown; key?: string }[] = []
  await page.route(`**${path}/purchases/${purchase.id}/cancel`, (route) => {
    if (route.request().method() === 'GET') {
      eligibilityRequests += 1
      return route.fulfill({
        json: block
          ? {
              status: 'blocked',
              code: 'ATTENDANCE_EXISTS',
              detail: { label: '구매 후 출석', value: '1회' },
            }
          : { status: 'eligible', hasPayment },
      })
    }
    if (changedAfterOpening) {
      return route.fulfill({ status: 409, json: { code: 'ATTENDANCE_EXISTS' } })
    }
    const body: unknown = route.request().postDataJSON()
    attempts.push({ body, key: route.request().headers()['idempotency-key'] })
    if (attempts.length === 1)
      return route.fulfill({
        status: 503,
        json: { code: 'DATABASE_UNAVAILABLE', message: '저장 결과 확인 대기' },
      })
    profile = { ...member, version: 3 }
    history = {
      ...history,
      purchases: [
        {
          ...purchase,
          cancellation: {
            cancelledAt: '2026-10-07T00:00:00.000Z',
            cancelledBy: '가상 관리자',
            reason,
          },
        },
      ],
    }
    return route.fulfill({ json: { branchId: member.branchId, targetId: member.id, version: 3 } })
  })
  await page.goto(`/admin/suwon/members/${member.id}`)
  const title = '구매 기록 취소'
  const historyPanel = page.getByRole('region', { name: '회원권 이력', exact: true })
  const historyTabs = historyPanel.getByRole('tablist', { name: '회원권 이력 종류' })
  const purchaseTab = historyTabs.getByRole('tab', { name: '구매 이력', exact: true })
  const sessionsTab = historyTabs.getByRole('tab', { name: '횟수권 통합 이력', exact: true })
  await expect(sessionsTab).toHaveCount(sessionPurchase ? 1 : 0)
  if (sessionPurchase) {
    await sessionsTab.click()
    await expect(
      historyPanel.getByRole('table', { name: '횟수권 통합 이력', exact: true }),
    ).toBeVisible()
    await purchaseTab.click()
  }
  const open = historyPanel.getByRole('button', { name: title, exact: true })
  const purchaseTable = historyPanel.getByRole('table', { name: '구매 이력', exact: true })
  const currentRow = purchaseTable.getByRole('row').filter({ hasText: productName })
  await expect(currentRow.locator('[data-slot="badge"]')).toHaveText('이용 중')
  await expect(currentRow.getByRole('cell', { name: '—', exact: true }).last()).toBeVisible()
  if (previous) {
    await expect(currentRow.getByRole('cell').last()).toBeEmpty()
    await expect(open).toHaveCount(0)
    expect(eligibilityRequests).toBe(0)
    return
  }
  const dialog = page.getByRole('dialog', { name: title, exact: true })
  await open.click()
  await expect(
    dialog.getByText('출석 기록이 있어 취소할 수 없습니다.', { exact: true }),
  ).toBeVisible()
  await expect(dialog.getByText('구매 후 출석', { exact: true })).toBeVisible()
  await expect(dialog.getByRole('button', { name: title, exact: true })).toHaveCount(0)
  await dialog.getByRole('button', { name: '닫기', exact: true }).last().click()
  block = false
  await open.click()
  const save = dialog.getByRole('button', { name: title, exact: true })
  const reasonInput = await expectRequiredReason(dialog, '취소 사유')
  const notPaid = dialog.getByRole('checkbox', { name: '이 구매로 받은 돈이 없음을 확인했습니다.' })
  if (hasPayment) await notPaid.check()
  if (!hasPayment) {
    await reasonInput.fill('   ')
    await reasonInput.press('Tab')
  }
  await expectMissingReason(dialog, reasonInput, '취소 사유')
  await expect(save).toBeDisabled()
  expect(attempts).toHaveLength(0)
  await reasonInput.fill(reason)
  await expect(reasonInput).not.toHaveAttribute('aria-invalid', 'true')
  if (hasPayment) {
    await notPaid.uncheck()
    await expect(save).toBeDisabled()
    expect(attempts).toHaveLength(0)
    await notPaid.check()
  }
  await expect(save).toBeEnabled()
  await reasonInput.press('Enter')
  await expect(dialog).toBeVisible()
  expect(attempts).toHaveLength(0)
  changedAfterOpening = true
  await save.click()
  await expect(dialog.getByRole('alert')).toHaveText('출석 기록이 있어 취소할 수 없습니다.')
  await expect(reasonInput).toHaveValue(reason)
  await expect(reasonInput).toBeDisabled()
  if (hasPayment) await expect(notPaid).toBeChecked()
  await expect(save).toHaveCount(0)
  await expect(historyPanel.getByText('취소됨', { exact: true })).toHaveCount(0)
  await dialog.getByRole('button', { name: '닫기', exact: true }).last().click()

  changedAfterOpening = false
  await open.click()
  await expect(reasonInput).toHaveValue('')
  if (hasPayment) await expect(notPaid).not.toBeChecked()
  await reasonInput.fill(reason)
  if (hasPayment) await notPaid.check()
  await save.focus()
  await save.press('Enter')
  await adminSaveRetryDialog(page)
    .getByRole('button', { name: '같은 요청 다시 보내기', exact: true })
    .click()
  await expect(dialog).toHaveCount(0)
  expect(attempts).toHaveLength(2)
  expect(attempts[0].key).toBeTruthy()
  expect(attempts[1]).toEqual(attempts[0])
  expect(attempts[0].body).toEqual({
    memberVersion: 2,
    periodVersion: 1,
    reason,
    paymentNotReceived: hasPayment,
  })
  const badge = currentRow.locator('[data-slot="badge"]')
  for (const name of ['취소 시각', '취소 사유', '취소 관리자']) {
    await expect(purchaseTable.getByRole('columnheader', { name, exact: true })).toBeVisible()
  }
  await expect(badge).toHaveText('취소됨')
  await expect(badge.locator('..')).toHaveText('취소됨')
  await expect(badge).toHaveCSS('background-color', 'rgb(247, 247, 248)')
  await expect(currentRow.locator('time')).toHaveAttribute('datetime', '2026-10-07T00:00:00.000Z')
  await expect(currentRow.getByRole('cell', { name: reason, exact: true })).toBeVisible()
  await expect(
    currentRow.getByRole('cell', { name: '가상 관리자', exact: true }).last(),
  ).toBeVisible()
  await expect(currentRow.getByRole('cell').last()).toBeEmpty()
  await expect(currentRow.getByRole('cell', { name: productName, exact: true })).toBeVisible()
  if (sessionPurchase) {
    await expect(currentRow.getByRole('cell', { name: '10회', exact: true })).toHaveCount(2)
  }
  if (!sessionPurchase) {
    await expect(currentRow.getByRole('cell', { name: '1개월', exact: true })).toBeVisible()
  }
  await expect(
    page.getByRole('region', { name: '회원 요약' }).getByText('회원권 없음', { exact: true }),
  ).toBeVisible()
  await expect(open).toHaveCount(0)
  await expect(purchaseTab).toHaveAttribute('aria-selected', 'true')
  await expect(historyPanel.getByRole('heading', { name: '구매 이력', exact: true })).toBeFocused()
  await expect(sessionsTab).toHaveCount(sessionPurchase ? 1 : 0)
  if (sessionPurchase) {
    await sessionsTab.click()
    const cancelledRow = historyPanel
      .getByRole('table', { name: '횟수권 통합 이력', exact: true })
      .getByRole('row')
      .filter({ hasText: productName })
    await expect(cancelledRow).toContainText('취소됨')
    await expect(cancelledRow).toContainText(`${membership.startDate} ~ ${membership.endDate}`)
  }
}

for (const productType of ['months', 'sessions'] as const) {
  test(`구매 기록 취소는 미수납 확인을 요구하고 취소 결과를 이력에 보존한다 (${productType})`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: productType === 'months' ? 1280 : 390, height: 900 })
    await verifyPurchaseCancellation(page, productType)
  })
}

test('결제 기록 없는 구매 취소는 사유 입력란에서 Enter를 눌러도 저장하지 않는다', async ({
  page,
}) => {
  await verifyPurchaseCancellation(page, 'sessions', undefined, { hasPayment: false })
})

test('같은 기간에 연장 구매가 있으면 두 구매의 취소 작업을 숨긴다', async ({ page }) => {
  await verifyPurchaseCancellation(page, 'months', 'extension')
})

test('첫 구매 뒤 이용기간 변경이 확인되면 취소 작업을 숨긴다', async ({ page }) => {
  await verifyPurchaseCancellation(page, 'months', 'changed')
})

for (const width of [1280, 390]) {
  for (const previous of ['months', 'sessions', 'imported'] as const) {
    test(`#226 이전 이용기간이 있으면 현재 구매의 관리 칸을 비운다 (${previous}, ${width}px)`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 900 })
      await verifyPurchaseCancellation(
        page,
        previous === 'months' ? 'sessions' : 'months',
        previous,
      )
    })
  }
}

function sessionAdjustmentResult(
  membership: CurrentMembership,
  remainingSessions: number,
): Pick<ManagedMember, 'status' | 'membership'> {
  if (membership.terms?.type !== 'sessions') throw new Error('가상 횟수권이 없습니다.')
  const terms = { ...membership.terms, remainingSessions }
  if (remainingSessions > 0) return { status: 'active', membership: { ...membership, terms } }
  const endDate = directory.today
  return {
    status: 'expired',
    membership: { ...membership, endDate, sessionsEndedOn: endDate, terms },
  }
}

test('현재 횟수권의 명목 초과와 0회 저장 요청 및 이력을 확인한다', async ({ page }) => {
  const terms = { type: 'sessions', totalSessions: 27, remainingSessions: 15 } as const
  const membership: CurrentMembership = {
    id: 'synthetic-combined-period',
    productName: '가상 추가 구매',
    startDate: '2026-10-01',
    endDate: '2027-04-30',
    status: 'active',
    pauses: [],
    terms,
  }
  const profile = {
    ...member,
    status: 'active',
    currentPeriodVersion: 3,
    membership,
  } satisfies ManagedMember
  const memberPath = `/api/admin/dojos/${profile.branchId}/members/${profile.id}`
  const recorded: MembershipSessionAdjustmentHistory[] = []
  const sessionEnds: MembershipSessionEndHistory[] = []
  const history: MemberHistory = {
    branchId: profile.branchId,
    memberId: profile.id,
    periods: [
      {
        id: membership.id,
        type: 'sessions',
        startDate: membership.startDate,
        endDate: membership.endDate,
        status: 'active',
      },
    ],
    purchases: [],
    payments: [],
    refunds: [],
    pauses: [],
    changes: [],
    sessionAdjustments: recorded,
    sessionEnds,
  }
  await mockMemberDetail(page, profile)
  await page.route(`**${memberPath}/history`, (route) => route.fulfill({ json: history }))
  const submitted: unknown[] = []
  await page.route(`**${memberPath}/session-adjustments`, (route) => {
    const body: unknown = route.request().postDataJSON()
    submitted.push(body)
    const adjustment = parseMembershipSessionAdjustment(body)
    const previous = recorded.at(-1)?.afterRemainingSessions ?? terms.remainingSessions
    const entry = {
      id: `synthetic-adjustment-${adjustment.periodVersion}`,
      periodId: adjustment.periodId,
      beforeRemainingSessions: previous,
      afterRemainingSessions: adjustment.remainingSessions,
      reason: adjustment.reason,
      recordedById: 'synthetic-member-admin',
      recordedBy: '가상 관리자',
      recordedAt: '2026-10-07T00:00:00.000Z',
    }
    recorded.push(entry)
    if (adjustment.remainingSessions === 0) {
      sessionEnds.push({
        id: `synthetic-end-${adjustment.periodId}`,
        periodId: entry.periodId,
        source: 'adjustment',
        adjustmentId: entry.id,
        beforeEndDate: membership.endDate,
        endedOn: directory.today,
        beforeRemainingSessions: previous,
        reason: entry.reason,
        recordedById: entry.recordedById,
        recordedBy: entry.recordedBy,
        recordedAt: entry.recordedAt,
      })
    }
    profile.version += 1
    profile.currentPeriodVersion += 1
    Object.assign(profile, sessionAdjustmentResult(membership, adjustment.remainingSessions))
    return route.fulfill({
      json: { branchId: profile.branchId, targetId: profile.id, version: profile.version },
    })
  })
  await page.goto(`/admin/suwon/members/${profile.id}`)
  const title = '남은 횟수 변경'
  const reason = '가상 계약 잔여 정정'
  const openAdjustment = async () => {
    await openMembershipActions(page)
    await page.getByRole('button', { name: title, exact: true }).click()
  }
  const dialog = page.getByRole('dialog', { name: title, exact: true })
  const remaining = dialog.getByRole('textbox', { name: '변경할 남은 횟수', exact: true })
  const save = dialog.getByRole('button', { name: '저장', exact: true })
  await openAdjustment()
  await expect(dialog.getByText('현재 남은 횟수 15회', { exact: true })).toHaveCount(0)
  await expect(dialog).not.toContainText(profile.phone)
  await expect(remaining).toHaveValue('15')
  await expect(remaining).toHaveAccessibleDescription('0회로 변경하면 횟수권 이용이 종료됩니다.')
  await expect(remaining).toHaveAttribute('inputmode', 'numeric')
  const reasonInput = await expectRequiredReason(dialog, '변경 사유')
  await reasonInput.focus()
  await reasonInput.press('Tab')
  await expectMissingReason(dialog, reasonInput, '변경 사유')
  await expect(save).toBeDisabled()
  await reasonInput.fill(reason)
  await expect(reasonInput).not.toHaveAttribute('aria-invalid', 'true')
  for (const invalid of ['-1', '1.5', '9007199254740992']) {
    await remaining.fill(invalid)
    await expect(remaining).toHaveAccessibleName('변경할 남은 횟수')
    await expect(remaining).toHaveAccessibleDescription(/.+/)
    await expect(save).toBeDisabled()
  }
  expect(submitted).toHaveLength(0)
  await remaining.fill('28')
  await save.click()
  await expect(dialog).toBeHidden()

  await page.reload()
  await openAdjustment()
  await expect(remaining).toHaveValue('28')
  await remaining.fill('0')
  await dialog.getByLabel('변경 사유', { exact: true }).fill(reason)
  await save.click()
  await expect(dialog).toBeHidden()
  expect(submitted).toEqual([
    { memberVersion: 1, periodId: membership.id, periodVersion: 3, remainingSessions: 28, reason },
    { memberVersion: 2, periodId: membership.id, periodVersion: 4, remainingSessions: 0, reason },
  ])

  await page.reload()
  const historyTabs = page.getByRole('tablist', { name: '회원권 이력 종류', exact: true })
  const purchaseTab = historyTabs.getByRole('tab', { name: '구매 이력', exact: true })
  const sessionsTab = historyTabs.getByRole('tab', { name: '횟수권 통합 이력', exact: true })
  const table = page.getByRole('table', { name: '횟수권 통합 이력', exact: true })
  await expect(purchaseTab).toHaveAttribute('aria-selected', 'true')
  await expect(historyTabs.getByRole('tab')).toHaveCount(7)
  await expect(table).toHaveCount(0)
  for (const width of [1280, 390, 320]) {
    await page.setViewportSize({ width, height: 844 })
    await purchaseTab.focus()
    await purchaseTab.press('ArrowRight')
    await expect(sessionsTab).toBeFocused()
    await expect(sessionsTab).toBeInViewport()
    await expect(sessionsTab).toHaveAttribute('aria-selected', 'true')
    const panel = page.getByRole('tabpanel', { name: '횟수권 통합 이력', exact: true })
    await expect(
      page
        .getByRole('region', { name: '회원 요약', exact: true })
        .getByText('0회', { exact: true }),
    ).toBeVisible()
    await expect(panel.getByText('현재 이용기간', { exact: true })).toHaveCount(0)
    await expect(table).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width,
    )
    await sessionsTab.press('End')
    await expect(
      historyTabs.getByRole('tab', { name: '기간 변경 이력', exact: true }),
    ).toBeFocused()
    await expect(table).toHaveCount(0)
  }
  await sessionsTab.click()
  for (const [before, after] of [
    ['15회', '28회'],
    ['28회', '0회'],
  ]) {
    const row = table
      .getByRole('row')
      .filter({ has: page.getByRole('cell', { name: title, exact: true }) })
      .filter({ has: page.getByRole('cell', { name: before, exact: true }) })
      .filter({ has: page.getByRole('cell', { name: after, exact: true }) })
    for (const value of [
      '가상 추가 구매',
      '2026-10-01 ~ 2027-04-30',
      before,
      after,
      reason,
      '가상 관리자',
      '2026년 10월 07일 09:00:00',
    ]) {
      await expect(row.getByRole('cell', { name: value, exact: true })).toBeVisible()
    }
  }
  await expect(
    table.getByRole('cell', { name: '남은 횟수 변경으로 이용 종료', exact: true }),
  ).toBeVisible()
  await historyTabs.getByRole('tab', { name: '기간 변경 이력', exact: true }).click()
  await expect(
    page
      .getByRole('table', { name: '기간 변경 이력', exact: true })
      .getByRole('cell', { name: '남은 횟수 변경으로 이용 종료', exact: true }),
  ).toBeVisible()
})

for (const width of [1280, 390]) {
  for (const [total, final] of [
    [5, 3],
    [5, 0],
    [5, 6],
    [15, 26],
    [10, 27],
  ] as const) {
    test(`최종 잔여 ${total}→${final} 요청과 재조회 (${width}px)`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 })
      const membership: CurrentMembership = {
        id: 'synthetic-final-period',
        productName: '가상 횟수권',
        startDate: '2026-10-01',
        endDate: '2027-04-30',
        status: 'active',
        pauses: [],
        terms: { type: 'sessions', totalSessions: total, remainingSessions: total },
      }
      const profile = {
        ...member,
        status: 'active',
        currentPeriodVersion: 3,
        membership,
      } satisfies ManagedMember
      const memberPath = `/api/admin/dojos/${profile.branchId}/members/${profile.id}`
      const submitted: unknown[] = []
      await mockMemberDetail(page, profile)
      await page.route(`**${memberPath}/session-adjustments`, (route) => {
        const body: unknown = route.request().postDataJSON()
        submitted.push(body)
        const adjustment = parseMembershipSessionAdjustment(body)
        profile.version += 1
        profile.currentPeriodVersion += 1
        Object.assign(profile, sessionAdjustmentResult(membership, adjustment.remainingSessions))
        return route.fulfill({
          json: { branchId: profile.branchId, targetId: profile.id, version: profile.version },
        })
      })
      await page.goto(`/admin/suwon/members/${profile.id}`)
      await openMembershipActions(page)
      await page.getByRole('button', { name: '남은 횟수 변경', exact: true }).click()
      const dialog = page.getByRole('dialog', { name: '남은 횟수 변경', exact: true })
      await dialog.getByLabel('변경할 남은 횟수', { exact: true }).fill(String(final))
      await dialog.getByLabel('변경 사유', { exact: true }).fill('가상 최종 잔여')
      await dialog.getByRole('button', { name: '저장', exact: true }).click()
      await expect(dialog).toBeHidden()
      expect(submitted).toEqual([
        {
          memberVersion: 1,
          periodId: membership.id,
          periodVersion: 3,
          remainingSessions: final,
          reason: '가상 최종 잔여',
        },
      ])
      await page.reload()
      if (final === 0) {
        const summary = page.getByRole('region', { name: '회원 요약', exact: true })
        await expect(summary.getByText('만료', { exact: true })).toBeVisible()
        await expect(summary.getByText('실제 이용 종료일', { exact: true })).toBeVisible()
        await expect(summary.getByText('0회', { exact: true }).first()).toBeVisible()
        await expect(page.getByRole('button', { name: '남은 횟수 변경', exact: true })).toHaveCount(
          0,
        )
        return
      }
      await openMembershipActions(page)
      await page.getByRole('button', { name: '남은 횟수 변경', exact: true }).click()
      await expect(dialog.getByLabel('변경할 남은 횟수', { exact: true })).toHaveValue(
        String(final),
      )
    })
  }
}

for (const width of [1280, 390]) {
  test(`잔여 변경 취소 후 다시 열면 현재 잔여와 빈 사유로 초기화한다 (${width}px)`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 })
    const profile: ManagedMember = {
      ...member,
      status: 'active',
      currentPeriodVersion: 3,
      membership: previousPurchasePeriod('sessions', '2026-12-31', '2026-10-01', 2),
    }
    await mockMemberDetail(page, profile)
    await page.goto(`/admin/suwon/members/${profile.id}`)
    await openMembershipActions(page)
    const open = page.getByRole('button', { name: '남은 횟수 변경', exact: true })
    const dialog = page.getByRole('dialog', { name: '남은 횟수 변경', exact: true })
    const count = dialog.getByRole('textbox', { name: '변경할 남은 횟수', exact: true })
    const reason = dialog.getByLabel('변경 사유', { exact: true })
    await open.click()
    await count.fill('3')
    await reason.fill('취소할 초안')
    await count.fill('3.5')
    await expect(count).toHaveAccessibleDescription('0, 1, 2처럼 숫자만 입력해 주세요.')
    await dialog.getByRole('button', { name: '취소', exact: true }).click()
    await expect(dialog).toBeHidden()
    await expect(open).toBeHidden()
    await expect(page.getByRole('button', { name: '다른 처리', exact: true })).toBeFocused()
    await openMembershipActions(page)
    await open.click()
    await expect(count).toHaveValue('2')
    await expect(reason).toHaveValue('')
    await expect(count).toHaveAccessibleDescription('0회로 변경하면 횟수권 이용이 종료됩니다.')
    await expect(dialog.getByRole('button', { name: '저장', exact: true })).toBeDisabled()
  })
}

test('잔여 변경 미확정 저장은 열린 창에서 같은 키와 본문으로 확인한다', async ({ page }) => {
  const profile: ManagedMember = {
    ...member,
    status: 'active',
    currentPeriodVersion: 3,
    membership: previousPurchasePeriod('sessions', '2026-12-31', '2026-10-01', 2),
  }
  await mockMemberDetail(page, profile)
  const requests: { key: string | undefined; body: string | null }[] = []
  await page.route(`**/members/${profile.id}/session-adjustments`, (route) => {
    requests.push({
      key: route.request().headers()['idempotency-key'],
      body: route.request().postData(),
    })
    if (requests.length === 1)
      return route.fulfill({ status: 503, json: { code: 'DATABASE_UNAVAILABLE' } })
    return route.fulfill({ json: { branchId: profile.branchId, targetId: profile.id, version: 2 } })
  })
  await page.goto(`/admin/suwon/members/${profile.id}`)
  await openMembershipActions(page)
  await page.getByRole('button', { name: '남은 횟수 변경', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '남은 횟수 변경', exact: true })
  await dialog.getByLabel('변경할 남은 횟수', { exact: true }).fill('3')
  await dialog.getByLabel('변경 사유', { exact: true }).fill('같은 요청 확인')
  await dialog.getByRole('button', { name: '저장', exact: true }).click()
  await expect(dialog.getByRole('button', { name: '취소', exact: true })).toBeDisabled()
  await expect(dialog.getByLabel('변경할 남은 횟수', { exact: true })).toHaveValue('3')
  await adminSaveRetryDialog(page)
    .getByRole('button', { name: '같은 요청 다시 보내기', exact: true })
    .click()
  await expect(dialog).toBeHidden()
  expect(requests).toHaveLength(2)
  expect(requests[0].key).toBeTruthy()
  expect(requests[1]).toEqual(requests[0])
})

test('개월권의 다른 처리 메뉴에는 남은 횟수 변경이 없다', async ({ page }) => {
  await mockMemberDetail(page, {
    ...member,
    status: 'active',
    currentPeriodVersion: 1,
    membership: {
      id: 'synthetic-month-period',
      productName: '가상 개월권',
      startDate: '2026-10-07',
      endDate: '2026-11-06',
      status: 'active',
      pauses: [],
      terms: { type: 'months', weeklyAttendanceDays: 7 },
    },
  })
  await page.goto(`/admin/suwon/members/${member.id}`)
  await page.getByText('다른 처리', { exact: true }).click()
  await expect(page.getByRole('button', { name: '이용기간 변경', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: '남은 횟수 변경', exact: true })).toHaveCount(0)
})

test('#344 구매 모달은 닫는 방식마다 상품·수단·메모·확인을 초기화한다', async ({ page }) => {
  await mockMemberDetail(page, { ...member, currentPeriodVersion: null })
  await page.route('**/api/admin/dojos/rouge-suwon/products', (route) =>
    route.fulfill({
      json: {
        branchId: member.branchId,
        products: [
          {
            id: 'synthetic-tab-product',
            branchId: member.branchId,
            name: '가상 탭 구매 상품',
            durationMonths: 1,
            isActive: true,
            salesTerms: '',
            version: 1,
          },
        ],
      },
    }),
  )
  const purchaseWrites: string[] = []
  page.on('request', (request) => {
    if (request.url().includes('/purchases') && request.method() !== 'GET')
      purchaseWrites.push(request.method())
  })
  await page.goto(`/admin/suwon/members/${member.id}`)
  const trigger = page.getByRole('button', { name: '회원권 등록', exact: true })
  await page.setViewportSize({ width: 390, height: 844 })
  expect((await trigger.boundingBox())?.height).toBeGreaterThanOrEqual(44)
  await expect(trigger).toHaveCSS('flex-grow', '1')
  await page.setViewportSize({ width: 1280, height: 900 })
  await trigger.click()
  const dialog = page.getByRole('dialog', { name: '회원권 등록', exact: true })
  await expect(dialog).toBeVisible()
  const form = dialog.getByRole('region', { name: '회원권 구매', exact: true })
  await form
    .getByRole('combobox', { name: '상품', exact: true })
    .selectOption('synthetic-tab-product')
  const paymentMethod = form.getByRole('combobox', { name: '결제 수단', exact: true })
  const memo = form.getByRole('textbox', { name: '메모 (선택)', exact: true })
  expect((await paymentMethod.boundingBox())?.height).toBeLessThanOrEqual(50)
  await expect(memo).toHaveJSProperty('tagName', 'INPUT')
  const paymentBounds = await paymentMethod.boundingBox()
  expect(paymentBounds).not.toBeNull()
  expect((await memo.boundingBox())?.height).toBe(paymentBounds?.height)
  await paymentMethod.selectOption('card')
  await form.getByRole('textbox', { name: '메모 (선택)', exact: true }).fill('가상 초안 메모')
  await form.getByRole('checkbox').check()
  await dialog.getByRole('button', { name: '취소', exact: true }).click()
  await expect(dialog).toHaveCount(0)
  await expect(trigger).toBeFocused()
  await page.getByRole('tab', { name: '회원 정보', exact: true }).click()
  await page.getByRole('tab', { name: '회원권', exact: true }).click()
  await trigger.click()
  const product = form.getByRole('combobox', { name: '상품', exact: true })
  for (const close of ['Escape', '닫기'] as const) {
    await expect(product).toHaveValue('')
    await expect(paymentMethod).toHaveValue('cash')
    await expect(memo).toHaveValue('')
    await product.selectOption('synthetic-tab-product')
    await expect(form.getByRole('checkbox')).not.toBeChecked()
    await paymentMethod.selectOption('card')
    await memo.fill('가상 초안 메모')
    await form.getByRole('checkbox').check()
    if (close === 'Escape') await dialog.press('Escape')
    if (close === '닫기') await dialog.getByRole('button', { name: close, exact: true }).click()
    await expect(dialog).toHaveCount(0)
    await expect(trigger).toBeFocused()
    await trigger.click()
  }
  await expect(product).toHaveValue('')
  await expect(memo).toHaveValue('')
  expect(purchaseWrites).toEqual([])
  await dialog.getByRole('button', { name: '닫기', exact: true }).click()
  await expect(dialog).toHaveCount(0)
  await expect(trigger).toBeFocused()
})

test('구매 모달은 전후 이용기간과 결제 수단을 보여주며 키보드·작은 화면에서도 조작할 수 있다', async ({
  page,
}, testInfo) => {
  const pageErrors: string[] = []
  const consoleErrors: string[] = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text())
  })
  const profile: ManagedMember = {
    ...member,
    name: '김민수',
    phone: '01012345678',
    registeredDate: '2026-08-01',
    status: 'expired',
    currentPeriodVersion: 1,
    membership: {
      id: 'synthetic-design-period',
      productName: '1개월권',
      startDate: '2026-10-01',
      endDate: '2026-10-31',
      status: 'active',
      pauses: [],
    },
  }
  await page.clock.install({ time: new Date('2026-11-01T00:00:00.000Z') })
  await mockMemberDetail(page, profile)
  await page.route(`**/api/admin/dojos/${profile.branchId}/members/${profile.id}`, (route) =>
    route.fulfill({
      json: {
        branchId: profile.branchId,
        member: profile,
        today: '2026-11-01',
        environment: 'test',
      },
    }),
  )
  await page.route('**/api/admin/dojos/rouge-suwon/products', (route) =>
    route.fulfill({
      json: {
        branchId: member.branchId,
        products: [
          {
            id: 'synthetic-design-product',
            branchId: member.branchId,
            name: '1개월권',
            durationMonths: 1,
            isActive: true,
            salesTerms: '도복 대여 약정',
            version: 1,
          },
        ],
      },
    }),
  )
  await page.route(`**/members/${profile.id}/history`, (route) => {
    const recording = {
      recordedBy: '가상 처리 관리자',
      recordedById: 'synthetic-design-recorder',
      recordedAt: '2026-10-01T00:00:00.000Z',
    }
    const history: MemberHistory = {
      branchId: profile.branchId,
      memberId: profile.id,
      periods: [],
      purchases: [
        {
          id: 'synthetic-design-purchase',
          periodId: 'synthetic-design-period',
          productName: '1개월권',
          durationMonths: 1,
          calculatedStartDate: '2026-10-01',
          calculatedEndDate: '2026-10-31',
          salesTerms: '',
          salesTermsSnapshotJson: JSON.stringify({
            version: 'calendar-months-v1',
            description: '시작일 포함·달력 개월 계산',
            startDayIncluded: true,
            weekendHolidayAutoExtension: false,
            minimumDaysGuaranteed: false,
          }),
          purchasedAt: recording.recordedAt,
          ...recording,
        },
      ],
      payments: [
        {
          id: 'synthetic-design-payment',
          purchaseId: 'synthetic-design-purchase',
          method: 'cash',
          paidAt: recording.recordedAt,
          ...recording,
        },
      ],
      refunds: [],
      pauses: [],
      changes: [],
    }
    return route.fulfill({ json: history })
  })
  await page.setViewportSize({ width: 1440, height: 1024 })
  await page.goto(`/admin/suwon/members/${profile.id}`)
  await expect(page.getByRole('table', { name: '구매 이력', exact: true })).toBeVisible()
  await openMembershipHistory(page, '결제 이력')
  await expect(page.getByRole('table', { name: '결제 이력', exact: true })).toBeVisible()
  const trigger = page.getByRole('button', { name: '새 회원권 등록', exact: true })
  await trigger.click()
  const dialog = page.getByRole('dialog', { name: '새 회원권 등록', exact: true })
  await expectDialogActions(page, dialog, false)
  const product = dialog.getByRole('combobox', { name: '상품', exact: true })
  await expect(product).toBeFocused()
  await product.selectOption('synthetic-design-product')
  await expect(dialog.getByLabel('받은 금액(원)')).toHaveCount(0)
  await expect(dialog.getByRole('combobox', { name: '결제 수단', exact: true })).toBeVisible()
  await expect(product.locator('option:checked')).toHaveText('1개월권 · 1개월')
  await expect(dialog.getByText('2026-10-01 ~ 2026-10-31', { exact: true })).toBeVisible()
  await expect(purchaseReviewValue(dialog, '이번 구매 시작일')).toHaveText('2026-11-01')
  await expect(purchaseReviewValue(dialog, '이번 구매 마지막 이용일')).toHaveText('2026-11-30')
  await expect(
    dialog.getByText('2026-11-01 ~ 2026-11-30 (새 기간 등록)', { exact: true }),
  ).toBeVisible()
  await expect(dialog.getByText('이미 받은 결제 내용을 기록합니다.', { exact: true })).toBeVisible()
  const terms = dialog.locator('.purchase-contract')
  await expect(terms.getByRole('heading', { name: '판매 조건', exact: true })).toBeVisible()
  await expect(terms.locator('details')).toHaveCount(0)
  await expect(terms.getByText('판매 조건 전문', { exact: true })).toHaveCount(0)
  await expect(terms.locator('dt')).toHaveText(['상품', '상품 약정', '별도 약정 혜택'])
  await expect(terms.locator('dd')).toHaveText(['1개월권', '달력 기준 1개월', '도복 대여 약정'])
  const notice = terms.getByText('시작일과 종료일을 포함해 달력 개월로 계산합니다.', {
    exact: false,
  })
  await expect(notice).toBeVisible()
  await expect(notice).toContainText('같은 날짜가 있으면 그 전날까지, 없으면 해당 월 말일까지')
  await expect(notice).toContainText('매월 1일 시작은 마지막 이용월 말일까지')
  await expect(notice).toContainText(
    '종료일은 마지막 이용 가능일이며 시설 운영시간 내에 이용할 수 있습니다',
  )
  await expect(notice).toContainText('토요일·공휴일이라는 이유만으로 자동 연장되지는 않습니다')
  await expect(notice).toContainText('휴회·휴관 조정은 별도 규정을 따릅니다')
  const confirmation = dialog.getByRole('checkbox')
  const save = dialog.getByRole('button', { name: '저장', exact: true })
  await expect(save).toBeDisabled()
  await confirmation.focus()
  await expect(confirmation).toBeFocused()
  await page.keyboard.press('Space')
  await expect(confirmation).toBeChecked()
  await expect(save).toBeEnabled()
  await save.focus()
  await save.press('Tab')
  await expect(dialog.getByRole('button', { name: '닫기', exact: true })).toBeFocused()
  await dialog.getByRole('button', { name: '닫기', exact: true }).press('Shift+Tab')
  await expect(save).toBeFocused()
  await dialog.getByRole('button', { name: '닫기', exact: true }).click()
  await trigger.click()
  expect(await dialog.evaluate((element) => element.scrollTop)).toBe(0)
  await page.screenshot({ path: testInfo.outputPath('implementation-desktop.png') })
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 })
    await dialog.getByRole('button', { name: '닫기', exact: true }).click()
    await trigger.click()
    await expect(dialog).toBeVisible()
    const bounds = await dialog.boundingBox()
    expect(bounds).not.toBeNull()
    expect(bounds?.x).toBeGreaterThanOrEqual(0)
    expect((bounds?.x ?? 0) + (bounds?.width ?? 0)).toBeLessThanOrEqual(width)
    expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
      true,
    )
    await expect(product).toHaveValue('')
    await expect(save).toBeDisabled()
    await product.selectOption('synthetic-design-product')
    await expect(confirmation).not.toBeChecked()
    if (width === 390) {
      await page.screenshot({ path: testInfo.outputPath('implementation-mobile.png') })
    }
  }
  await dialog.getByRole('button', { name: '취소', exact: true }).click()
  await expect(dialog).toHaveCount(0)
  await expect(trigger).toBeFocused()
  await page.route(`**/api/admin/dojos/${profile.branchId}/members/${profile.id}`, (route) =>
    route.fulfill({
      json: {
        branchId: profile.branchId,
        member: { ...profile, status: 'active' },
        today: '2026-10-11',
        environment: 'test',
      },
    }),
  )
  await page.reload()
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 })
    await openMembershipActions(page)
    const menu = page.locator('.member-other-actions-menu')
    const bounds = await menu.boundingBox()
    expect(bounds).not.toBeNull()
    expect(bounds?.x).toBeGreaterThanOrEqual(0)
    expect((bounds?.x ?? 0) + (bounds?.width ?? 0)).toBeLessThanOrEqual(width)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  }
  await writeFile(
    testInfo.outputPath('browser-verification.json'),
    JSON.stringify(
      {
        pageErrors,
        consoleErrors,
        desktopViewport: { width: 1440, height: 1024 },
        mobileWidths: [390, 320],
      },
      null,
      2,
    ),
  )
  expect(pageErrors).toEqual([])
  expect(consoleErrors).toEqual([])
})

for (const status of ['expired', 'refunded', 'withdrawn'] as const) {
  test(`${status} 상태는 새 구매 이름과 탈퇴 구매 제한을 구분한다`, async ({ page }) => {
    const profile: ManagedMember = {
      ...member,
      status,
      currentPeriodVersion: 1,
      withdrawnAt: status === 'withdrawn' ? '2026-10-07T00:00:00.000Z' : null,
      membership: {
        id: 'synthetic-purchase-state-period',
        productName: '가상 기존 상품',
        startDate: '2026-09-01',
        endDate: '2026-09-30',
        status: status === 'refunded' ? 'refunded' : 'active',
        pauses: [],
      },
    }
    await mockPurchaseDetail(page, () => ({ current: profile, today: directory.today }))
    await page.goto(`/admin/suwon/members/${member.id}`)
    const summary = page.getByRole('region', { name: '회원 요약', exact: true })
    await expect(
      summary.getByRole('heading', { name: '기록된 이용기간', exact: true }),
    ).toBeVisible()
    for (const value of ['2026-09-01', '2026-09-30', '가상 기존 상품']) {
      await expect(summary.getByText(value, { exact: true })).toBeVisible()
    }
    if (status === 'withdrawn') {
      await expect(
        summary.getByText('탈퇴 상태이며 이전 이용기간은 보존 기록입니다.'),
      ).toBeVisible()
      await expect(page.getByRole('button', { name: purchaseButtonName })).toHaveCount(0)
      return
    }
    const purchase = page.getByRole('button', { name: '새 회원권 등록', exact: true })
    await purchase.click()
    const dialog = page
      .getByRole('dialog')
      .filter({ has: page.getByRole('heading', { name: '새 회원권 등록', exact: true }) })
    const product = dialog.getByRole('combobox', { name: '상품', exact: true })
    await product.selectOption(purchaseProducts[0].id)
    const memo = dialog.getByRole('textbox', { name: '메모 (선택)', exact: true })
    await memo.fill('저장하지 않은 재등록 메모')
    await dialog.press('Escape')
    await purchase.click()
    await expect(product).toHaveValue('')
    await expect(memo).toHaveValue('')
    await expect(page.getByRole('button', { name: '회원권 추가 구매', exact: true })).toHaveCount(0)
  })
}

test('회원 요약은 등록일과 메모 원문을 모든 탭과 좁은 화면에서 표시한다', async ({
  page,
}, testInfo) => {
  const note = `첫 줄\n<img src="synthetic" onerror="alert(1)">\n${'긴메모'.repeat(100)}\n${'여러 줄\n'.repeat(30)}끝`
  await mockMemberDetail(page, { ...member, note })
  await page.goto(`/admin/suwon/members/${member.id}`)
  const summary = page.getByRole('region', { name: '회원 요약', exact: true })
  await expect(summary.getByText(member.registeredDate, { exact: true })).toBeVisible()
  await expect(summary.locator('.member-summary-note dd')).toHaveText(note)
  await expect(summary.locator('.member-summary-note img')).toHaveCount(0)
  const noteContent = summary.locator('.member-summary-note dd')
  await noteContent.focus()
  await expect(noteContent).toBeFocused()
  expect(await noteContent.evaluate((element) => element.scrollHeight > element.clientHeight)).toBe(
    true,
  )
  await page.keyboard.press('End')
  await expect.poll(() => noteContent.evaluate((element) => element.scrollTop)).toBeGreaterThan(0)
  for (const width of [320, 375, 768, 1440]) {
    await page.setViewportSize({ width, height: 900 })
    for (const tab of ['회원권', '회원 정보', '출석']) {
      await page.getByRole('tab', { name: tab, exact: true }).click()
      await expect(summary.locator('.member-summary-note dd')).toBeVisible()
    }
    await expect(page.getByRole('region', { name: '회원 기본 정보', exact: true })).toHaveCount(0)
    await expect(page.getByText('벨트·스트라이프', { exact: true })).toHaveCount(0)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await summary.screenshot({ path: testInfo.outputPath(`member-summary-${width}.png`) })
  }
})

test('회원 요약은 빈 메모를 표시한다', async ({ page }) => {
  await mockMemberDetail(page, { ...member, note: '' })
  await page.goto(`/admin/suwon/members/${member.id}`)
  await expect(page.locator('.member-summary-note dd')).toHaveText('—')
})

test('#287 수정한 이름과 전화번호가 중복되면 전화번호 아래에 초안을 유지하고 다시 저장할 수 있다', async ({
  page,
}) => {
  let current = member
  await mockPurchaseDetail(page, () => ({ current, today: '2026-12-09' }))
  const attempts: string[] = []
  await page.route(`**/members/${member.id}`, async (route) => {
    if (route.request().method() !== 'PATCH') return route.fallback()
    attempts.push(route.request().headers()['idempotency-key'])
    if (attempts.length === 1)
      return route.fulfill({ status: 409, json: { code: 'DUPLICATE_MEMBER' } })
    current = {
      ...member,
      name: '가상 중복 회원',
      phone: '01012345790',
      note: '보존된 가상 메모',
      version: 2,
    }
    return route.fulfill({ json: { branchId: member.branchId, targetId: member.id, version: 2 } })
  })
  await page.goto(`/admin/suwon/members/${member.id}`)
  await page.getByRole('button', { name: '회원 정보 수정', exact: true }).click()
  const editor = page.getByRole('dialog', { name: '회원 정보 수정' })
  const name = editor.getByLabel('이름', { exact: true })
  const phone = memberPhoneMiddle(editor)
  const note = editor.getByRole('textbox', { name: '메모', exact: true })
  const save = editor.getByRole('button', { name: '저장', exact: true })
  await name.fill('가상 중복 회원')
  await fillMemberPhone(editor, '01012345789')
  await note.fill('보존된 가상 메모')
  await save.click()
  await expect(phone).toHaveAccessibleDescription(
    '같은 이름과 전화번호로 등록된 회원이 있습니다. 회원 목록에서 확인해주세요.',
  )
  await expect(phone).toHaveAttribute('aria-invalid', 'true')
  await expectMemberPhone(editor, '01012345789')
  await expect(name).toHaveValue('가상 중복 회원')
  await expect(note).toHaveValue('보존된 가상 메모')
  await fillMemberPhone(editor, '01012345790')
  await expect(phone).not.toHaveAttribute('aria-invalid')
  await save.click()
  await expect(editor).toHaveCount(0)
  expect(attempts).toHaveLength(2)
  expect(attempts[0]).not.toBe(attempts[1])
})

test('#344 회원 정보 수정 모달은 재열면 저장값과 기본 확인 상태를 표시한다', async ({
  page,
}, testInfo) => {
  await mockMemberDetail(page, { ...member, currentPeriodVersion: null })
  await page.setViewportSize({ width: 1280, height: 900 })
  const modificationRequests: string[] = []
  const memberPath = `/api/admin/dojos/${member.branchId}/members/${member.id}`
  page.on('request', (request) => {
    if (request.method() === 'GET') return
    if (![memberPath, `${memberPath}/withdraw`].includes(new URL(request.url()).pathname)) return
    modificationRequests.push(request.method())
  })
  const draft: MemberRegistration = {
    name: '저장 전 합성 이름',
    phone: '01099998888',
    registeredDate: member.registeredDate,
    note: '아직 저장하지 않은 합성 초안 두 번째 문장',
  }
  await page.goto(`/admin/suwon/members/${member.id}`)
  const trigger = page.getByRole('button', { name: '회원 정보 수정', exact: true })
  await page.getByRole('tab', { name: '회원권', exact: true }).focus()
  await trigger.dispatchEvent('click')
  const editor = page.getByRole('dialog', { name: '회원 정보 수정', exact: true })
  await expect(editor).toBeVisible()
  await expect(editor).toHaveAttribute('data-state', 'open')
  const name = editor.getByLabel('이름', { exact: true })
  await expect(editor.getByLabel('등록일', { exact: true })).toHaveCount(0)
  const note = editor.getByRole('textbox', { name: '메모', exact: true })
  await expect(name).toBeFocused()
  await expectMemberPhone(editor, member.phone)
  await name.fill(draft.name)
  await fillMemberPhone(editor, draft.phone)
  await note.fill(draft.note)
  await page.mouse.click(2, 2)
  await expect(editor).toBeVisible()
  await expect(name).toHaveValue(draft.name)
  expect(modificationRequests).toEqual([])
  const close = editor.getByRole('button', { name: '닫기', exact: true })
  const withdrawalConfirmation = editor.getByRole('checkbox')
  await expect(editor.locator('.member-dialog-phone')).toHaveCount(0)
  await expect(editor.locator('.form-subsection .admin-info-notice')).toHaveText(
    '탈퇴 후 새 출석 대상에서 제외하며 회원권·결제·출석·변경 이력은 삭제하지 않습니다.',
  )
  await expect(editor.locator('.form-subsection .admin-info-notice')).toHaveCSS(
    'color',
    'rgb(89, 89, 89)',
  )
  await expect(editor.locator('.form-subsection label')).toHaveCSS('font-size', '14px')
  await expect(editor.getByRole('button', { name: '탈퇴 처리', exact: true })).toBeDisabled()
  await withdrawalConfirmation.focus()
  await page.keyboard.press('Tab')
  await expect(close).toBeFocused()
  await page.keyboard.press('Shift+Tab')
  await expect(withdrawalConfirmation).toBeFocused()
  await withdrawalConfirmation.check()
  await editor.press('Escape')
  await expect(editor).not.toBeVisible()
  await expect(trigger).toBeFocused()
  await page.getByRole('tab', { name: '회원권', exact: true }).click()
  const summary = page.getByRole('region', { name: '회원 요약', exact: true })
  await expect(summary).toContainText('010-1111-5678')
  await expect(summary).not.toContainText('010-9999-8888')
  await expect(summary).not.toContainText(draft.name)
  await page.getByRole('tab', { name: '출석', exact: true }).click()
  const attendance = page.getByRole('region', { name: '회원 출석 이력', exact: true })
  await expect(attendance).toBeVisible()
  await expect(attendance.getByRole('heading', { name: '저장된 출석이 없습니다' })).toBeVisible()
  await expect(summary).toBeVisible()
  await trigger.click()
  await expect(name).toBeFocused()
  await expect(name).toHaveValue(member.name)
  await expectMemberPhone(editor, member.phone)
  await expect(note).toHaveValue(member.note)
  await expect(withdrawalConfirmation).not.toBeChecked()
  await editor.getByRole('button', { name: '취소', exact: true }).click()
  await expect(editor).not.toBeVisible()
  await expect(trigger).toBeFocused()
  await trigger.click()
  for (const width of [1280, 390, 320]) {
    await page.setViewportSize({ width, height: width === 1280 ? 900 : 844 })
    await expect(name).toHaveValue(member.name)
    await expectMemberPhone(editor, member.phone)
    await expect(note).toHaveValue(member.note)
    await expect(withdrawalConfirmation).not.toBeChecked()
    const bounds = await editor.boundingBox()
    expect(bounds).not.toBeNull()
    expect(bounds?.x).toBeGreaterThanOrEqual(0)
    expect((bounds?.x ?? 0) + (bounds?.width ?? 0)).toBeLessThanOrEqual(width)
    expect(await editor.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
      true,
    )
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await expect(editor.getByRole('button', { name: '저장', exact: true })).toBeEnabled()
    await editor.screenshot({ path: testInfo.outputPath(`member-edit-dialog-${width}.png`) })
  }
  expect(modificationRequests).toEqual([])
})

test('휴회 회원의 수정 모달은 busy·미확정 닫기를 막고 같은 입력·키의 합성 성공 뒤 최신 요약을 표시한다', async ({
  page,
}) => {
  const profile: ManagedMember = {
    ...member,
    id: 'fixture-suwon-paused',
    name: '가상 휴회 회원',
    status: 'paused',
    currentPeriodVersion: 1,
    membership: {
      id: 'synthetic-edit-paused-period',
      productName: '가상 휴회 상품',
      startDate: '2026-10-01',
      endDate: '2026-10-31',
      status: 'active',
      pauses: [{ startDate: '2026-10-07', endDate: '2026-10-09' }],
    },
  }
  const draft: MemberRegistration = {
    name: '재확인한 합성 회원',
    phone: '01055556789',
    registeredDate: profile.registeredDate,
    note: '같은 요청으로 확인한 합성 메모',
  }
  await mockMemberDetail(page, profile)
  let current: ManagedMember = profile
  const requests: { key?: string; body: string | null }[] = []
  const detailVersions: number[] = []
  let releaseFirstSave: (() => void) | undefined
  const waitingForFirstSave = new Promise<void>((resolve) => {
    releaseFirstSave = resolve
  })
  let releaseRetry: (() => void) | undefined
  const waitingForRetry = new Promise<void>((resolve) => {
    releaseRetry = resolve
  })
  await page.route(
    `**/api/admin/dojos/${profile.branchId}/members/${profile.id}`,
    async (route) => {
      if (route.request().method() === 'GET') {
        detailVersions.push(current.version)
        return route.fulfill({
          json: {
            branchId: profile.branchId,
            member: current,
            today: directory.today,
            environment: 'test',
          },
        })
      }
      expect(route.request().method()).toBe('PATCH')
      expect(route.request().headers()['x-csrf-token']).toBe('synthetic-member-csrf')
      expect(route.request().headers()['x-bjj-admin-version']).toBe('2')
      expect(route.request().postDataJSON()).toEqual({ ...draft, version: profile.version })
      requests.push({
        key: route.request().headers()['idempotency-key'],
        body: route.request().postData(),
      })
      if (requests.length === 1) {
        await waitingForFirstSave
        return route.fulfill({ status: 503, json: { code: 'DATABASE_UNAVAILABLE' } })
      }
      await waitingForRetry
      current = { ...current, ...draft, version: 2 }
      return route.fulfill({
        json: { branchId: profile.branchId, targetId: profile.id, version: current.version },
      })
    },
  )
  await page.goto('/admin/suwon/members/fixture-suwon-paused')
  await expect(page.getByRole('heading', { name: profile.name, exact: true })).toBeVisible()
  const summary = page.getByRole('region', { name: '회원 요약', exact: true })
  for (const tab of ['회원권', '회원 정보', '출석']) {
    await page.getByRole('tab', { name: tab, exact: true }).click()
    await expect(
      summary.getByText('마지막 이용일 2026-10-31 · 휴회 중에는 이용할 수 없습니다.', {
        exact: true,
      }),
    ).toBeVisible()
  }
  await page.getByRole('button', { name: '회원 정보 수정', exact: true }).click()
  const editor = page.getByRole('dialog', { name: '회원 정보 수정', exact: true })
  const name = editor.getByLabel('이름', { exact: true })
  const note = editor.getByRole('textbox', { name: '메모', exact: true })
  await name.fill(draft.name)
  await fillMemberPhone(editor, draft.phone)
  await expect(editor.getByLabel('등록일', { exact: true })).toHaveCount(0)
  await note.fill(draft.note)
  await editor.getByRole('button', { name: '저장', exact: true }).click()
  try {
    await expect.poll(() => requests.length).toBe(1)
    await expect(name).toBeDisabled()
    await expect(editor.getByRole('checkbox')).toBeDisabled()
    await expect(editor.getByRole('button', { name: '저장', exact: true })).toBeDisabled()
    await expect(adminSaveRetryDialog(page)).toHaveCount(0)
    await expect(editor.getByRole('button', { name: '닫기', exact: true })).toBeDisabled()
    await expect(editor.getByRole('button', { name: '취소', exact: true })).toBeDisabled()
    await page.keyboard.press('Tab')
    await expect(editor).toContainText('회원 정보 수정')
    expect(await editor.evaluate((element) => element.contains(document.activeElement))).toBe(true)
    await page.keyboard.press('Shift+Tab')
    expect(await editor.evaluate((element) => element.contains(document.activeElement))).toBe(true)
    await page.keyboard.press('Escape')
    await expect(editor).toBeVisible()
    expect(requests).toHaveLength(1)
  } finally {
    releaseFirstSave?.()
  }
  await expect(adminSaveRetryDialog(page)).toBeVisible()
  await expect(name).toHaveValue(draft.name)
  await expectMemberPhone(editor, draft.phone)
  await expect(note).toHaveValue(draft.note)
  await expect(name).toBeDisabled()
  await expect(editor.getByRole('button', { name: '닫기', exact: true })).toBeDisabled()
  await expect(editor.getByRole('button', { name: '취소', exact: true })).toBeDisabled()
  await editor.press('Escape')
  await expect(editor).toBeVisible()
  await adminSaveRetryDialog(page)
    .getByRole('button', { name: '같은 요청 다시 보내기', exact: true })
    .click()
  try {
    await expect.poll(() => requests.length).toBe(2)
    await expect(
      adminSaveRetryDialog(page).getByRole('button', { name: '다시 보내는 중…', exact: true }),
    ).toBeDisabled()
    const heading = adminSaveRetryDialog(page).getByRole('heading')
    await expect(heading).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(heading).toBeFocused()
    await page.keyboard.press('Shift+Tab')
    await expect(heading).toBeFocused()
    await page.keyboard.press('Enter')
    expect(requests).toHaveLength(2)
    await page.keyboard.press('Escape')
    await expect(editor).toBeVisible()
    expect(requests[0]).toEqual(requests[1])
  } finally {
    releaseRetry?.()
  }
  await expect(editor).not.toBeVisible()
  await expect(page.getByRole('heading', { name: draft.name, exact: true })).toBeVisible()
  await expect(page.locator('.member-summary-phone')).toHaveText('010-5555-6789')
  await expect(page.getByRole('tab', { name: '회원 정보', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  )
  expect(detailVersions).toContain(2)
  expect(requests).toHaveLength(2)
  expect(requests[0]).toEqual(requests[1])
  expect(requests[0].key).toBeTruthy()
})

test.describe('브라우저 시간대와 회원 변경 시각', () => {
  test.use({ timezoneId: 'America/Los_Angeles' })

  test('UTC 자정 전 기록은 한국의 다음 날짜로 표시하고 원문·등록일·메모는 보존한다', async ({
    page,
  }, testInfo) => {
    const recordedAt = '2026-10-10T17:12:42.914Z'
    const displayedAt = '2026년 10월 11일 02:12:42'
    const profile: ManagedMember = {
      ...member,
      currentPeriodVersion: null,
      withdrawnAt: recordedAt,
      status: 'withdrawn',
    }
    await mockMemberDetail(page, profile)
    const entries: MemberChangeResponseEntry[] = [
      {
        id: 'synthetic-korean-timestamp',
        operation: 'member_withdraw',
        beforeJson: JSON.stringify({ withdrawnAt: null, registeredDate: member.registeredDate }),
        afterJson: JSON.stringify({
          withdrawnAt: recordedAt,
          registeredDate: member.registeredDate,
          note: recordedAt,
        }),
        recordedBy: '가상 탈퇴 처리자',
        recordedAt,
      },
    ]
    await page.route(`**/members/${member.id}/changes`, (route) =>
      route.fulfill({
        json: {
          branchId: member.branchId,
          memberId: member.id,
          entries,
        },
      }),
    )

    await page.goto(`/admin/suwon/members/${member.id}`)
    await page.getByRole('tab', { name: '회원 정보', exact: true }).click()
    const table = page.getByRole('table', { name: '회원 정보 변경 내역', exact: true })
    const recordedTime = table.locator('time').first()
    await expect(recordedTime).toHaveText(displayedAt)
    await expect(recordedTime).toHaveAttribute('datetime', recordedAt)
    const withdrawal = table.getByRole('row').filter({
      has: page.getByRole('rowheader', { name: '탈퇴 시각', exact: true }),
    })
    await expect(withdrawal.getByRole('cell')).toHaveText(['—', displayedAt])
    const registration = table.getByRole('row').filter({
      has: page.getByRole('rowheader', { name: '등록일', exact: true }),
    })
    await expect(registration.getByRole('cell').last()).toHaveText(member.registeredDate)
    const note = table.getByRole('row').filter({
      has: page.getByRole('rowheader', { name: '메모', exact: true }),
    })
    await expect(note.getByRole('cell')).toHaveText(['—', recordedAt])
    await expect(page.getByText(`탈퇴 시각: ${displayedAt}.`, { exact: true })).toBeVisible()
    await expect(
      page
        .locator('[data-notice-tone=info]')
        .filter({ hasText: '회원 ID와 기존 이력은 보존됩니다.' }),
    ).toBeVisible()
    await expect(page.getByRole('button', { name: '회원 정보 수정', exact: true })).toBeDisabled()
    await expect(page.getByRole('dialog', { name: '회원 정보 수정', exact: true })).toHaveCount(0)
    await page.screenshot({
      path: testInfo.outputPath('member-change-korean-time.png'),
      fullPage: true,
    })
  })
})

test('회원 정보 변경 이력 표는 처리별 전후 값·탈퇴·빈 값과 조회 오류를 구분한다', async ({
  page,
}, testInfo) => {
  await mockMemberDetail(page, { ...member, currentPeriodVersion: null })
  const multilineNote = `합성 메모 첫 줄\n<img src="synthetic" onerror="alert(1)">\n${'가상긴메모'.repeat(80)}`
  const shortMultilineNote = '메모 첫 줄\n메모 둘째 줄'
  const editEntries: MemberChangeResponseEntry[] = [
    {
      id: 'synthetic-withdrawal-record',
      operation: 'member_withdraw',
      beforeJson: JSON.stringify({ withdrawnAt: null }),
      afterJson: JSON.stringify({ withdrawnAt: '2026-10-08T00:40:00.000Z', version: 4 }),
      recordedBy: '가상 탈퇴 처리자',
      recordedAt: '2026-10-08T00:40:00.000Z',
    },
    {
      id: 'synthetic-second-edit',
      operation: 'member_edit',
      beforeJson: JSON.stringify({ phone: '01088889999', note: multilineNote }),
      afterJson: JSON.stringify({ note: '', phone: '01077778888', version: 3 }),
      recordedBy: '가상 두 번째 처리자',
      recordedAt: '2026-10-08T00:30:00.000Z',
    },
    {
      id: 'synthetic-first-edit',
      operation: 'member_edit',
      beforeJson: JSON.stringify({
        name: member.name,
        phone: member.phone,
        registeredDate: '2026-09-01',
        note: shortMultilineNote,
        withdrawnAt: null,
      }),
      afterJson: JSON.stringify({
        note: multilineNote,
        phone: '01088889999',
        name: member.name,
        withdrawnAt: null,
        registeredDate: member.registeredDate,
        version: 2,
      }),
      recordedBy: '가상 첫 번째 처리자',
      recordedAt: '2026-10-08T00:20:00.000Z',
    },
  ]
  const noFieldsEntry: MemberChangeResponseEntry = {
    id: 'synthetic-no-known-fields',
    operation: 'member_edit',
    beforeJson: JSON.stringify({ version: 1 }),
    afterJson: JSON.stringify({ version: 2 }),
    recordedBy: '가상 보존 기록 처리자',
    recordedAt: '2026-10-07T00:10:00.000Z',
  }
  let failHistory = false
  const requestedPages: string[] = []
  await page.route(`**/members/${member.id}/changes`, (route) => {
    requestedPages.push(new URL(route.request().url()).search)
    if (failHistory) return route.fulfill({ status: 503, json: { code: 'DATABASE_UNAVAILABLE' } })
    return route.fulfill({
      json: {
        branchId: member.branchId,
        memberId: member.id,
        entries: [...editEntries, noFieldsEntry],
      },
    })
  })
  await page.goto(`/admin/suwon/members/${member.id}`)
  await page.getByRole('tab', { name: '회원 정보', exact: true }).click()
  await expect(
    page.getByRole('heading', { name: '회원 정보 변경 이력', exact: true }),
  ).toBeVisible()
  await expect(page.getByText('가상 탈퇴 처리자', { exact: false })).toBeVisible()
  await page.screenshot({
    path: testInfo.outputPath('member-change-history-before-or-after-desktop.png'),
    fullPage: true,
  })
  const history = page.getByRole('region', { name: '회원 정보 변경 이력', exact: true })
  const table = history.getByRole('table', { name: '회원 정보 변경 내역', exact: true })
  await expect(table.getByRole('columnheader')).toHaveText([
    '변경 시각',
    '처리자',
    '처리',
    '변경 항목',
    '변경 전',
    '변경 후',
  ])
  await expect(table.getByRole('row')).toHaveCount(10)
  const groups = table.locator('tbody')
  await expect(groups).toHaveCount(4)
  const withdrawal = groups.nth(0).getByRole('row')
  await expect(withdrawal.getByRole('rowheader')).toHaveText('탈퇴 시각')
  // 시각 표시 요청에 따라 화면 기대값만 한국 시각으로 바꾸고 API의 ISO 원문은 유지한다.
  await expect(withdrawal.getByRole('cell')).toHaveText([
    '2026년 10월 08일 09:40:00',
    '가상 탈퇴 처리자',
    '탈퇴 처리',
    '—',
    '2026년 10월 08일 09:40:00',
  ])
  const secondEdit = groups.nth(1)
  await expect(secondEdit.getByRole('rowheader')).toHaveText(['전화번호', '메모'])
  await expect(secondEdit.getByRole('row').nth(0).getByRole('cell')).toHaveText([
    '2026년 10월 08일 09:30:00',
    '가상 두 번째 처리자',
    '기본 정보 수정',
    '010-8888-9999',
    '010-7777-8888',
  ])
  await expect(secondEdit.getByRole('row').nth(1).getByRole('cell')).toHaveText([
    multilineNote,
    '(빈 값)',
  ])
  const firstEdit = groups.nth(2)
  // API가 반환한 항목은 실제 변경 여부와 관계없이 원래 필드 순서대로 보존한다.
  await expect(firstEdit.getByRole('rowheader')).toHaveText([
    '이름',
    '전화번호',
    '등록일',
    '메모',
    '탈퇴 시각',
  ])
  await expect(firstEdit.getByRole('row').nth(0).getByRole('cell')).toHaveText([
    '2026년 10월 08일 09:20:00',
    '가상 첫 번째 처리자',
    '기본 정보 수정',
    member.name,
    member.name,
  ])
  for (const metadataColumn of [0, 1, 2]) {
    await expect(
      firstEdit.getByRole('row').nth(0).getByRole('cell').nth(metadataColumn),
    ).toHaveAttribute('rowspan', '5')
  }
  await expect(firstEdit.getByRole('row').nth(1).getByRole('cell')).toHaveText([
    '010-1111-5678',
    '010-8888-9999',
  ])
  await expect(firstEdit.getByRole('row').nth(2).getByRole('cell')).toHaveText([
    '2026-09-01',
    member.registeredDate,
  ])
  await expect(firstEdit.getByRole('row').nth(3).getByRole('cell')).toHaveText([
    shortMultilineNote,
    multilineNote,
  ])
  await expect(firstEdit.getByRole('row').nth(4).getByRole('cell')).toHaveText(['—', '—'])
  const memoCell = firstEdit.getByRole('row').nth(3).getByRole('cell').nth(1)
  await expect(memoCell).toHaveJSProperty('textContent', multilineNote)
  expect(await memoCell.evaluate((cell) => cell.scrollWidth <= cell.clientWidth)).toBe(true)
  const memoBounds = await memoCell.boundingBox()
  const lineHeight = await memoCell.evaluate((cell) =>
    Number.parseFloat(getComputedStyle(cell).lineHeight),
  )
  expect(memoBounds?.height).toBeGreaterThan(lineHeight * 2)
  const shortMemo = firstEdit.getByRole('row').nth(3).getByRole('cell').first()
  const clippedNote = shortMemo.locator('.truncated-text')
  await expect(clippedNote).toHaveCSS('-webkit-line-clamp', '1')
  await clippedNote.focus()
  const tooltip = page.getByRole('tooltip')
  await expect(tooltip).toHaveJSProperty('textContent', shortMultilineNote)
  await expect(tooltip).toHaveCSS('white-space', 'pre-wrap')
  await clippedNote.press('Escape')
  await expect(tooltip).toHaveCount(0)
  await clippedNote.dispatchEvent('pointerup', { pointerType: 'touch' })
  await expect(tooltip).toHaveJSProperty('textContent', shortMultilineNote)
  await firstEdit.getByRole('rowheader', { name: '메모', exact: true }).click()
  await expect(tooltip).toHaveCount(0)
  await expect(history.locator('img, script')).toHaveCount(0)

  const scrollArea = history.getByRole('region', { name: '회원 정보 변경 내역 표', exact: true })
  await expect(scrollArea).toHaveAttribute('tabindex', '0')
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 })
    const singleLineValues = table.locator('.member-change-single-line')
    await expect(singleLineValues).not.toHaveCount(0)
    for (const value of await singleLineValues.all()) {
      await expect(value).toHaveCSS('white-space', 'nowrap')
      expect(await value.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
        true,
      )
    }
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      `${width}px 변경 이력 표의 스크롤은 페이지 내부에 한정된다`,
    ).toBe(true)
    expect(await scrollArea.evaluate((area) => area.scrollWidth > area.clientWidth)).toBe(true)
    await scrollArea.focus()
    await expect(scrollArea).toBeFocused()
    const previousScroll = await scrollArea.evaluate((area) => area.scrollLeft)
    await scrollArea.press('ArrowRight')
    await expect
      .poll(() => scrollArea.evaluate((area) => area.scrollLeft))
      .toBeGreaterThan(previousScroll)
    await page.screenshot({
      path: testInfo.outputPath(`member-change-history-${width}.png`),
      fullPage: true,
    })
  }
  await expect(groups.nth(3).getByText('가상 보존 기록 처리자')).toBeVisible()
  expect(requestedPages.every((query) => query === '')).toBe(true)
  failHistory = true
  await page.reload()
  await page.getByRole('tab', { name: '회원 정보', exact: true }).click()
  await expect(history.getByRole('alert')).toContainText('회원 변경 이력을 불러오지 못했습니다.')
  await expect(table).toHaveCount(0)
  failHistory = false
  await history.getByRole('button', { name: '이력 다시 조회' }).click()
  await expect(history.getByText('가상 보존 기록 처리자')).toBeVisible()
})

test('다른 회원으로 이동하면 이전 회원 요약·초안을 제거하고 회원권 탭으로 시작한다', async ({
  page,
}) => {
  const nextMember: ManagedMember = {
    ...member,
    id: 'synthetic-next-member',
    name: '가상 다음 회원',
    phone: '01022229999',
    note: '다음 회원의 합성 메모',
    currentPeriodVersion: null,
  }
  await mockMemberDetail(page, { ...member, currentPeriodVersion: null })
  await page.route('**/api/admin/dojos/rouge-suwon/members?*', (route) =>
    route.fulfill({ json: { ...directory, members: [member, nextMember] } }),
  )
  await page.route(`**/api/admin/dojos/rouge-suwon/members/${nextMember.id}`, (route) =>
    route.fulfill({
      json: {
        branchId: member.branchId,
        member: nextMember,
        today: directory.today,
        environment: 'test',
      },
    }),
  )
  await page.route(`**/members/${nextMember.id}/history`, (route) =>
    route.fulfill({
      json: {
        branchId: member.branchId,
        memberId: nextMember.id,
        periods: [],
        purchases: [],
        payments: [],
        refunds: [],
        pauses: [],
        changes: [],
      },
    }),
  )
  await page.route(`**/members/${nextMember.id}/changes`, (route) =>
    route.fulfill({
      json: {
        branchId: member.branchId,
        memberId: nextMember.id,
        entries: [],
      },
    }),
  )
  await page.goto(`/admin/suwon/members/${member.id}`)
  await page.getByRole('button', { name: '회원 정보 수정', exact: true }).click()
  const previousEditor = page.getByRole('dialog', { name: '회원 정보 수정', exact: true })
  await previousEditor
    .getByRole('textbox', { name: '메모', exact: true })
    .fill('이전 회원의 저장하지 않은 합성 초안')
  await previousEditor.getByRole('button', { name: '취소', exact: true }).click()
  await page.getByRole('link', { name: '회원 목록', exact: true }).click()
  await page.getByRole('link', { name: `${nextMember.name}`, exact: true }).click()
  await expect(page).toHaveURL(new RegExp(`/members/${nextMember.id}$`))
  await expect(page.getByRole('heading', { name: nextMember.name, exact: true })).toBeVisible()
  await expect(
    page.getByRole('heading', { name: member.name, exact: true, includeHidden: true }),
  ).toHaveCount(0)
  await expect(page.getByRole('tab', { name: '회원권', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  )
  await page.getByRole('button', { name: '회원 정보 수정', exact: true }).click()
  const nextEditor = page.getByRole('dialog', { name: '회원 정보 수정', exact: true })
  await expectMemberPhone(nextEditor, nextMember.phone)
  await expect(nextEditor.getByRole('textbox', { name: '메모', exact: true })).toHaveValue(
    nextMember.note,
  )
  expect(
    await page.locator('input').evaluateAll((inputs) =>
      inputs.some((input) => {
        if (!(input instanceof HTMLInputElement)) throw new Error('회원 메모 관측 실패')
        return input.value === '이전 회원의 저장하지 않은 합성 초안'
      }),
    ),
  ).toBe(false)
  await expect(page.getByText('이전 회원의 저장하지 않은 합성 초안', { exact: true })).toHaveCount(
    0,
  )
})

test('상세 경로에서 회원을 바꾸고 뒤로 돌아가면 이전 탭·초안을 복원하지 않는다', async ({
  page,
}) => {
  const firstMember: ManagedMember = { ...member, currentPeriodVersion: null }
  const nextMember: ManagedMember = {
    ...firstMember,
    id: 'synthetic-route-next-member',
    name: '가상 경로 변경 회원',
    phone: '01033334444',
    note: '경로 변경 회원의 합성 메모',
  }
  await mockMemberDetail(page, firstMember)
  await mockMemberDetail(page, nextMember)
  await page.goto(`/admin/suwon/members/${firstMember.id}`)
  await page.getByRole('button', { name: '회원 정보 수정', exact: true }).click()
  const editor = page.getByRole('dialog', { name: '회원 정보 수정', exact: true })
  await editor.getByRole('textbox', { name: '이름', exact: true }).fill('이전 상세의 저장 전 이름')
  await editor.getByRole('textbox', { name: '메모', exact: true }).fill('이전 상세의 저장 전 메모')
  await editor.getByRole('button', { name: '닫기', exact: true }).click()

  // 목록으로 이동하며 언마운트되는 경우와 별개로 같은 상세 라우트의 파라미터 변경을 재현한다.
  await page.evaluate((path) => {
    window.history.pushState(null, '', path)
    window.dispatchEvent(new PopStateEvent('popstate'))
  }, `/admin/suwon/members/${nextMember.id}`)
  await expect(page).toHaveURL(new RegExp(`/members/${nextMember.id}$`))
  await expect(page.getByRole('heading', { name: nextMember.name, exact: true })).toBeVisible()
  await expect(page.getByRole('tab', { name: '회원권', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  )
  await expect(page.getByRole('region', { name: '회원 요약', exact: true })).toContainText(
    '010-3333-4444',
  )
  await expect(
    page.getByRole('heading', { name: firstMember.name, exact: true, includeHidden: true }),
  ).toHaveCount(0)

  await page.goBack()
  await expect(page).toHaveURL(new RegExp(`/members/${firstMember.id}$`))
  await expect(page.getByRole('heading', { name: firstMember.name, exact: true })).toBeVisible()
  await expect(page.getByRole('tab', { name: '회원권', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  )
  await page.getByRole('button', { name: '회원 정보 수정', exact: true }).click()
  await expect(editor.getByRole('textbox', { name: '이름', exact: true })).toHaveValue(
    firstMember.name,
  )
  await expect(editor.getByRole('textbox', { name: '메모', exact: true })).toHaveValue(
    firstMember.note,
  )
})

test('#344 회원 등록 모달은 닫으면 기본값으로 돌아오고 좁은 화면에서도 넘치지 않는다', async ({
  page,
}, testInfo) => {
  await mockSession(page)
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.route('**/api/admin/dojos/rouge-suwon/members?*', (route) =>
    route.fulfill({ json: directory }),
  )
  const registrationRequests: string[] = []
  await page.route('**/api/admin/dojos/rouge-suwon/members', (route) => {
    registrationRequests.push(route.request().method())
    return route.fulfill({ status: 400, json: { code: 'INVALID_INPUT' } })
  })
  const draft: MemberRegistration = {
    name: '저장 전 가상 회원',
    phone: '017-1111-5678',
    registeredDate: '2026-10-06',
    note: '아직 저장하지 않은 합성 메모 두 번째 문장',
  }
  await page.goto('/admin/suwon/members')
  const trigger = page.getByRole('button', { name: '회원 등록', exact: true })
  await trigger.click()
  const dialog = page.getByRole('dialog', { name: '회원 등록', exact: true })
  await expectDialogActions(page, dialog, true)
  await expect(dialog).toBeVisible()
  await expect(dialog).toHaveJSProperty('open', true)
  await expect(dialog.getByText('수원점 · 새 회원', { exact: true })).toHaveCount(0)
  const heading = dialog.getByRole('heading', { name: '회원 등록', exact: true })
  const notice = dialog.locator('p').filter({
    hasText: /^회원 등록 후 회원권을 구매할 수 있습니다\.$/,
  })
  await expect(notice).toHaveCSS('color', 'rgb(89, 89, 89)')
  await expect(notice.locator('svg')).toHaveAttribute('aria-hidden', 'true')
  await expect(dialog.getByText('가족과 같은 번호를 사용할 수 있습니다.')).toHaveCount(0)
  const name = dialog.getByLabel('이름', { exact: true })
  const phone = memberPhoneMiddle(dialog)
  await expect(phone).not.toHaveAttribute('aria-describedby')
  const registeredDate = dialog.getByLabel('등록일', { exact: true })
  const note = dialog.getByRole('textbox', { name: '메모', exact: true })
  await expect(name).toBeFocused()
  await expect(registeredDate).toHaveValue(directory.today)
  await dialog.getByRole('button', { name: '저장', exact: true }).click()
  await expect(name).toHaveAttribute('aria-invalid', 'true')
  await expect(name).toHaveAccessibleDescription('회원 이름을 확인해주세요.')
  expect(registrationRequests).toHaveLength(0)
  await name.fill(draft.name)
  await expect(name).not.toHaveAttribute('aria-invalid')
  await fillMemberPhone(dialog, draft.phone)
  await registeredDate.fill(draft.registeredDate)
  await note.fill(draft.note)
  const close = dialog.getByRole('button', { name: '닫기', exact: true })
  const lastButton = dialog.getByRole('button').last()
  await lastButton.focus()
  await page.keyboard.press('Tab')
  await expect(close).toBeFocused()
  await page.keyboard.press('Shift+Tab')
  await expect(lastButton).toBeFocused()
  await dialog.press('Escape')
  await expect(dialog).not.toBeVisible()
  await expect(trigger).toBeFocused()
  await trigger.click()
  await expect(name).toBeFocused()
  await expect(name).toHaveValue('')
  await expect(dialog.getByRole('combobox', { name: '전화번호 앞번호', exact: true })).toHaveValue(
    '010',
  )
  await expect(phone).toHaveValue('')
  await expect(registeredDate).toHaveValue(directory.today)
  await expect(note).toHaveValue('')
  await dialog.getByRole('button', { name: '취소', exact: true }).click()
  await expect(dialog).not.toBeVisible()
  await expect(trigger).toBeFocused()
  await trigger.click()
  for (const width of [1280, 390, 320]) {
    await page.setViewportSize({ width, height: width === 1280 ? 900 : 844 })
    await expect(name).toHaveValue('')
    await expect(
      dialog.getByRole('combobox', { name: '전화번호 앞번호', exact: true }),
    ).toHaveValue('010')
    await expect(phone).toHaveValue('')
    await expect(registeredDate).toHaveValue(directory.today)
    await expect(note).toHaveValue('')
    const headingBounds = await heading.boundingBox()
    const noticeBounds = await notice.boundingBox()
    if (!headingBounds || !noticeBounds)
      throw new Error('회원 등록 안내 위치를 확인할 수 없습니다.')
    const gap = noticeBounds.y - headingBounds.y - headingBounds.height
    expect(gap).toBeGreaterThanOrEqual(0)
    expect(gap).toBeLessThanOrEqual(16)
    if (width === 1280) expect(noticeBounds.height).toBe(18)
    const bounds = await dialog.boundingBox()
    expect(bounds).not.toBeNull()
    expect(bounds?.x).toBeGreaterThanOrEqual(0)
    expect((bounds?.x ?? 0) + (bounds?.width ?? 0)).toBeLessThanOrEqual(width)
    expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
      true,
    )
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await expect(dialog.getByRole('button', { name: '저장', exact: true })).toBeEnabled()
    await dialog.screenshot({
      path: testInfo.outputPath(`member-registration-dialog-${width}.png`),
    })
  }
  expect(registrationRequests).toEqual([])
})

test('회원 등록의 확정 입력 거절은 수정과 모달 닫기를 다시 허용한다', async ({ page }) => {
  await mockSession(page)
  await page.route('**/api/admin/dojos/rouge-suwon/members?*', (route) =>
    route.fulfill({ json: directory }),
  )
  const registrationRequests: unknown[] = []
  await page.route('**/api/admin/dojos/rouge-suwon/members', (route) => {
    const registrationInput: unknown = route.request().postDataJSON()
    registrationRequests.push(registrationInput)
    return route.fulfill({ status: 400, json: { code: 'INVALID_INPUT' } })
  })
  await page.goto('/admin/suwon/members')
  const trigger = page.getByRole('button', { name: '회원 등록', exact: true })
  await trigger.click()
  const dialog = page.getByRole('dialog', { name: '회원 등록', exact: true })
  const name = dialog.getByLabel('이름', { exact: true })
  await name.fill(member.name)
  await fillMemberPhone(dialog, '010-1111-5678')
  await dialog.getByRole('button', { name: '저장', exact: true }).click()
  await expect(dialog.getByRole('alert')).toContainText('저장 입력을 확인해주세요.')
  await expect(name).toBeEnabled()
  await expect(dialog.getByRole('button', { name: '닫기', exact: true })).toBeEnabled()
  await expect(dialog.getByRole('button', { name: '취소', exact: true })).toBeEnabled()
  await name.fill('확정 거절 후 수정 이름')
  await dialog.press('Escape')
  await expect(dialog).not.toBeVisible()
  await expect(trigger).toBeFocused()
  await trigger.click()
  await expect(name).toHaveValue('')
  await expect(memberPhoneMiddle(dialog)).toHaveValue('')
  await expect(dialog.getByRole('alert')).toHaveCount(0)
  expect(registrationRequests).toEqual([
    { name: member.name, phone: member.phone, registeredDate: directory.today, note: '' },
  ])
})

for (const { code, message } of [
  { code: 'DUPLICATE_MEMBER', message: '같은 이름과 전화번호로 등록된 회원이 있습니다.' },
  { code: 'MEMBER_REGISTRATION_BUSY', message: '같은 전화번호의 다른 등록을 확인 중입니다.' },
]) {
  test(`회원 등록 ${code} 거절은 입력을 유지하고 수정한 입력을 새 키로 요청한다`, async ({
    page,
  }) => {
    await mockSession(page)
    await page.route('**/api/admin/dojos/rouge-suwon/members?*', (route) =>
      route.fulfill({ json: directory }),
    )
    const keys: (string | undefined)[] = []
    await page.route('**/api/admin/dojos/rouge-suwon/members', (route) => {
      const data: unknown = route.request().postDataJSON()
      keys.push(route.request().headers()['idempotency-key'])
      if (keys.length === 1) {
        return route.fulfill({ status: 409, json: { code } })
      }
      expect(data).toMatchObject({ name: '수정한 가상 이름', phone: member.phone })
      return route.fulfill({ status: 400, json: { code: 'INVALID_INPUT' } })
    })
    await page.goto('/admin/suwon/members')
    await page.getByRole('button', { name: '회원 등록', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: '회원 등록', exact: true })
    const name = dialog.getByLabel('이름', { exact: true })
    const phone = memberPhoneMiddle(dialog)
    const save = dialog.getByRole('button', { name: '저장', exact: true })
    await name.fill(member.name)
    await fillMemberPhone(dialog, member.phone)
    await save.click()
    await expect(dialog.getByRole('alert')).toContainText(message)
    await expect(phone).toHaveAccessibleDescription(new RegExp(message))
    await expect(name).toHaveValue(member.name)
    await expectMemberPhone(dialog, member.phone)
    await expect(dialog.getByRole('button', { name: '닫기', exact: true })).toBeEnabled()
    await name.fill('수정한 가상 이름')
    await save.click()
    await expect(dialog.getByRole('alert')).toContainText('저장 입력을 확인해주세요.')
    expect(keys).toHaveLength(2)
    expect(keys[0]).toBeTruthy()
    expect(keys[1]).toBeTruthy()
    expect(keys[0]).not.toBe(keys[1])
  })
}

test('등록 확정 뒤 상세 조회를 기다리는 동안 다시 등록할 수 없다', async ({ page }) => {
  await mockMemberDetail(page)
  await page.route('**/api/admin/dojos/rouge-suwon/members?*', (route) =>
    route.fulfill({ json: { ...directory, members: [] } }),
  )
  let saves = 0
  let profileRequested = false
  let release: () => void = () => undefined
  const waiting = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route('**/api/admin/dojos/rouge-suwon/members', (route) => {
    saves += 1
    return route.fulfill({ status: 201, json: { member } })
  })
  await page.route(`**/api/admin/dojos/${member.branchId}/members/${member.id}`, async (route) => {
    profileRequested = true
    await waiting
    await route
      .fulfill({
        json: {
          branchId: member.branchId,
          member,
          today: directory.today,
          environment: 'test',
        },
      })
      .catch(() => undefined)
  })
  try {
    await page.goto('/admin/suwon/members')
    const trigger = page.getByRole('button', { name: '회원 등록', exact: true })
    await trigger.click()
    const dialog = page.getByRole('dialog', { name: '회원 등록', exact: true })
    await dialog.getByLabel('이름', { exact: true }).fill(member.name)
    await fillMemberPhone(dialog, member.phone)
    await dialog.getByLabel('메모', { exact: true }).fill(member.note)
    await dialog.getByRole('button', { name: '저장', exact: true }).click()
    await expect.poll(() => profileRequested).toBe(true)
    await expect(dialog).toHaveCount(0)
    await expect(trigger).toHaveCount(0)
    await expect(page.getByRole('button', { name: '저장', exact: true })).toHaveCount(0)
    expect(saves).toBe(1)
    release()
    await expect(page.getByRole('heading', { name: member.name, exact: true })).toBeVisible()
    expect(saves).toBe(1)
  } finally {
    release()
  }
})

test('미확정 등록은 같은 키로 확인하고 성공 후 직접 상세와 새로고침에서 저장 회원을 표시한다', async ({
  page,
}) => {
  await mockSession(page)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.route('**/api/admin/dojos/rouge-suwon/members?*', (route) =>
    route.fulfill({ json: { ...directory, members: [] } }),
  )
  const requests: { key?: string; body: string | null }[] = []
  await page.route('**/api/admin/dojos/rouge-suwon/members', (route) => {
    expect(route.request().method()).toBe('POST')
    expect(route.request().headers()['x-csrf-token']).toBe('synthetic-member-csrf')
    expect(route.request().headers()['x-bjj-admin-version']).toBe('2')
    requests.push({
      key: route.request().headers()['idempotency-key'],
      body: route.request().postData(),
    })
    if (requests.length === 1) return route.abort()
    return route.fulfill({ status: 201, json: { member } })
  })
  await page.route('**/api/admin/dojos/rouge-suwon/members/synthetic-registered-member', (route) =>
    route.fulfill({
      json: { branchId: member.branchId, member, today: directory.today, environment: 'test' },
    }),
  )
  await page.route(
    '**/api/admin/dojos/rouge-suwon/members/synthetic-registered-member/history',
    (route) =>
      route.fulfill({
        json: {
          branchId: member.branchId,
          memberId: member.id,
          periods: [],
          purchases: [],
          payments: [],
          refunds: [],
          pauses: [],
          changes: [],
        },
      }),
  )
  await page.goto('/admin/suwon/members')
  await expect(page.getByRole('button', { name: '회원 등록', exact: true })).toBeEnabled()
  await expect(
    page.getByRole('button', { name: /가져오기|내보내기/, includeHidden: true }),
  ).toHaveCount(0)
  await expect(
    page.getByRole('region', {
      name: '회원 파일 가져오기·내보내기',
      exact: true,
      includeHidden: true,
    }),
  ).toHaveCount(0)
  await page.getByRole('button', { name: '회원 등록', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '회원 등록', exact: true })
  const form = dialog.getByRole('region', { name: '회원 등록', exact: true })
  await form.getByLabel('이름', { exact: true }).fill(member.name)
  await fillMemberPhone(form, '010-1111-5678')
  await form.getByLabel('메모', { exact: true }).fill(member.note)
  await form.getByRole('button', { name: '저장', exact: true }).click()
  const retryDialog = adminSaveRetryDialog(page)
  const heading = retryDialog.getByRole('heading')
  const retry = retryDialog.getByRole('button', { name: '같은 요청 다시 보내기', exact: true })
  await expect(heading).toBeFocused()
  await page.keyboard.press('Enter')
  await page.keyboard.press('Escape')
  await page.mouse.click(2, 2)
  await page.evaluate(() => window.dispatchEvent(new Event('online')))
  await expect(retryDialog).toBeVisible()
  expect(requests).toHaveLength(1)
  await expect(form.getByLabel('이름', { exact: true })).toBeDisabled()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  )
  // native 모달은 배경 검색을 막고, 미확정 등록의 최초 입력·키를 유지하도록 닫기를 차단한다.
  await expect(dialog.getByRole('button', { name: '닫기', exact: true })).toBeDisabled()
  await expect(dialog.getByRole('button', { name: '취소', exact: true })).toBeDisabled()
  await expect(dialog).toBeVisible()
  await expect(page.getByRole('button', { name: '다시 불러오기', exact: true })).toHaveCount(0)
  await expect(form.getByLabel('이름', { exact: true })).toBeDisabled()
  await heading.focus()
  await page.keyboard.press('Shift+Tab')
  await expect(retry).toBeFocused()
  await heading.focus()
  await page.keyboard.press('Tab')
  await expect(retry).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/members\/synthetic-registered-member$/)
  await expect(page.getByRole('heading', { name: member.name, exact: true })).toBeVisible()
  expect(requests).toHaveLength(2)
  expect(requests[0]).toEqual(requests[1])
  expect(requests[0].key).toBeTruthy()
  await page.reload()
  await expect(page.getByRole('heading', { name: member.name, exact: true })).toBeVisible()
  await expect(page.getByRole('region', { name: '회원 요약', exact: true })).toContainText(
    member.note,
  )
})

test('서버 검색·상태에 맞는 전체 목록과 조회 오류를 표시한다', async ({ page }) => {
  await mockSession(page)
  let failed = false
  const parameters: URLSearchParams[] = []
  const members = Array.from({ length: 25 }, (_, index) => ({
    ...member,
    id: `synthetic-list-${index}`,
    name: `가상 회원 ${String(index).padStart(2, '0')}`,
  }))
  await page.route('**/api/admin/dojos/rouge-suwon/members?*', (route) => {
    const query = new URL(route.request().url()).searchParams
    parameters.push(query)
    if (failed) return route.fulfill({ status: 503, json: { code: 'DATABASE_UNAVAILABLE' } })
    return route.fulfill({ json: { ...directory, members } })
  })
  await page.goto('/admin/suwon/members')
  await expect(page.getByRole('row')).toHaveCount(26)
  await expect(page.getByRole('cell', { name: '가상 회원 24', exact: true })).toBeVisible()
  await expect(page.getByRole('navigation', { name: '회원 목록 페이지' })).toHaveCount(0)
  await page.getByLabel('회원권 상태', { exact: true }).selectOption('none')
  await expect.poll(() => parameters.at(-1)?.get('status')).toBe('none')
  await page.getByRole('textbox', { name: '회원 이름 또는 전화번호 검색' }).fill('010-1111')
  await expect
    .poll(() => {
      const latest = parameters.at(-1)
      return [latest?.get('q'), latest?.get('status')]
    })
    .toEqual(['010-1111', 'none'])
  expect(parameters.every((query) => !query.has('page'))).toBe(true)
  await expect(page.getByRole('cell', { name: '가상 회원 24', exact: true })).toBeVisible()
  failed = true
  await page.getByLabel('회원권 상태', { exact: true }).selectOption('all')
  await expect(page.getByRole('alert')).toBeVisible()
  await expect(page.getByRole('cell', { name: '가상 회원 24', exact: true })).toHaveCount(0)
  await expect(page.getByRole('heading', { name: '검색 결과가 없습니다' })).toHaveCount(0)
})

test('인증 상세에서 현재·이전 기간과 원구매·환불·휴회·변경 기록과 조회 실패를 구분한다', async ({
  page,
}) => {
  await mockSession(page)
  await page.setViewportSize({ width: 390, height: 844 })
  const recording = {
    recordedBy: '가상 처리 관리자',
    recordedById: 'synthetic-recorder',
    recordedAt: '2026-10-07T00:00:00.000Z',
  }
  const salesTermsSnapshotJson = JSON.stringify({
    version: 'calendar-months-v1',
    description: '시작일 포함·달력 개월 계산',
    startDayIncluded: true,
    weekendHolidayAutoExtension: false,
    minimumDaysGuaranteed: false,
  })
  const history: MemberHistory = {
    branchId: member.branchId,
    memberId: member.id,
    periods: [
      { id: 'current-period', startDate: '2026-10-02', endDate: '2026-11-01', status: 'refunded' },
      { id: 'prior-period', startDate: '2026-07-01', endDate: '2026-07-31', status: 'active' },
    ],
    purchases: [
      {
        id: 'synthetic-purchase',
        periodId: 'current-period',
        productName: '가상 원구매 1개월권',
        durationMonths: 1,
        calculatedStartDate: '2026-10-02',
        calculatedEndDate: '2026-11-01',
        salesTerms: '시작일 포함·달력 개월 계산',
        salesTermsSnapshotJson,
        purchasedAt: recording.recordedAt,
        ...recording,
      },
      {
        id: 'synthetic-prior-purchase',
        periodId: 'prior-period',
        productName: '가상 이전 1개월권',
        durationMonths: 1,
        calculatedStartDate: '2026-07-01',
        calculatedEndDate: '2026-07-31',
        salesTerms: '시작일 포함·달력 개월 계산',
        salesTermsSnapshotJson,
        purchasedAt: '2026-07-01T00:00:00.000Z',
        ...recording,
      },
    ],
    payments: [
      {
        id: 'synthetic-payment',
        purchaseId: 'synthetic-purchase',
        method: 'cash',
        paidAt: recording.recordedAt,
        note: '가상 관리자 결제 메모',
        ...recording,
      },
    ],
    refunds: [
      {
        id: 'synthetic-refund',
        periodId: 'current-period',
        refundDate: '2026-10-06',
        endedOn: '2026-10-07',
        reason: '가상 환불 사유',
        ...recording,
      },
    ],
    pauses: [
      {
        id: 'synthetic-pause',
        periodId: 'current-period',
        requestedStartDate: '2026-10-02',
        requestedEndDate: '2026-10-04',
        actualStartDate: null,
        actualEndDate: null,
        grantedDays: 3,
        recoveredDays: 3,
        status: 'cancelled',
        reason: '가상 취소 사유',
        resolvedBy: recording.recordedBy,
        resolvedById: recording.recordedById,
        resolvedAt: recording.recordedAt,
        ...recording,
      },
      {
        id: 'synthetic-refund-pause-ended',
        periodId: 'current-period',
        requestedStartDate: '2026-10-05',
        requestedEndDate: '2026-10-09',
        actualStartDate: '2026-10-05',
        actualEndDate: '2026-10-06',
        grantedDays: 5,
        recoveredDays: 0,
        status: 'registered',
        refundResolution: 'ended',
        reason: '가상 휴회 신청 원문',
        resolvedBy: recording.recordedBy,
        resolvedById: recording.recordedById,
        resolvedAt: recording.recordedAt,
        ...recording,
      },
      {
        id: 'synthetic-refund-pause-cancelled',
        periodId: 'current-period',
        requestedStartDate: '2026-10-20',
        requestedEndDate: '2026-10-22',
        actualStartDate: null,
        actualEndDate: null,
        grantedDays: 3,
        recoveredDays: 0,
        status: 'cancelled',
        refundResolution: 'cancelled',
        reason: '가상 예약 휴회 신청 원문',
        resolvedBy: recording.recordedBy,
        resolvedById: recording.recordedById,
        resolvedAt: recording.recordedAt,
        ...recording,
      },
    ],
    changes: [
      {
        id: 'synthetic-change',
        periodId: 'current-period',
        kind: 'refund',
        beforeStartDate: '2026-10-02',
        beforeEndDate: '2026-11-01',
        afterStartDate: '2026-10-02',
        afterEndDate: '2026-11-01',
        beforeStatus: 'active',
        afterStatus: 'refunded',
        daysDelta: 0,
        durationMonths: null,
        reason: '가상 상태 변경',
        createdAt: recording.recordedAt,
        ...recording,
      },
    ],
  }
  const profile: ManagedMember = {
    ...member,
    status: 'refunded',
    membership: {
      id: 'current-period',
      startDate: '2026-10-02',
      endDate: '2026-11-01',
      status: 'refunded',
      pauses: [],
      productName: '가상 원구매 1개월권',
    },
  }
  await page.route('**/api/admin/dojos/rouge-suwon/members/synthetic-registered-member', (route) =>
    route.fulfill({
      json: {
        branchId: member.branchId,
        member: profile,
        today: directory.today,
        environment: 'test',
      },
    }),
  )
  let failHistory = false
  let listRequests = 0
  page.on('request', (request) => {
    if (new URL(request.url()).pathname === '/api/admin/dojos/rouge-suwon/members')
      listRequests += 1
  })
  await page.route(
    '**/api/admin/dojos/rouge-suwon/members/synthetic-registered-member/history',
    (route) => {
      expect(route.request().headers()['x-bjj-admin-version']).toBe('2')
      if (failHistory) return route.fulfill({ status: 503, json: { code: 'DATABASE_UNAVAILABLE' } })
      return route.fulfill({ json: history })
    },
  )
  await page.goto(`/admin/suwon/members/${member.id}`)
  const panel = page.getByRole('region', { name: '회원권 이력', exact: true })
  await openMembershipHistory(page)
  await openMembershipHistory(page, '이용기간 이력')
  const periods = panel.getByRole('table', { name: '이용기간 이력', exact: true })
  await expect(periods.getByRole('cell', { name: '현재 관리 기간', exact: true })).toBeVisible()
  await expect(periods.getByRole('cell', { name: '이전 관리 기간', exact: true })).toBeVisible()
  await expect(periods.getByRole('columnheader', { name: '시작일', exact: true })).toBeVisible()
  await expect(
    periods.getByRole('columnheader', { name: '마지막 이용일', exact: true }),
  ).toBeVisible()
  await expect(periods.getByText('2026-07-01', { exact: true })).toBeVisible()
  await expect(periods.getByText('2026-07-31', { exact: true })).toBeVisible()
  await expect(
    periods.locator('[data-slot="badge"]').filter({ hasText: '현재 관리 기간' }),
  ).toBeVisible()

  await openMembershipHistory(page, '구매 이력')
  const purchases = panel.getByRole('table', { name: '구매 이력', exact: true })
  await expect(purchases.getByRole('columnheader', { name: '구매 금액', exact: true })).toHaveCount(
    0,
  )
  await expect(
    purchases.getByRole('columnheader', { name: '당시 판매 조건', exact: true }),
  ).toHaveCount(0)
  await expect(purchases.getByText('당시 기간 계산 기준', { exact: true })).toHaveCount(0)
  await expect(purchases.locator('[data-slot="badge"]')).toHaveText([
    '환불 · 이용 중지',
    '이전 구매',
  ])
  await expect(purchases.getByRole('columnheader', { name: '상품', exact: true })).toBeVisible()
  await expect(purchases.getByRole('columnheader', { name: '이용기간', exact: true })).toBeVisible()
  await openMembershipHistory(page, '환불 이력')
  const refunds = panel.getByRole('table', { name: '환불 이력', exact: true })
  await expect(refunds.getByRole('columnheader', { name: '환불 금액', exact: true })).toHaveCount(0)
  await expect(refunds.getByText(recording.recordedBy, { exact: true })).toBeVisible()
  await expect(refunds.getByText('가상 환불 사유', { exact: true })).toBeVisible()
  await expect(refunds.getByRole('columnheader', { name: '실제 이용 종료일' })).toBeVisible()
  await expect(refunds.getByRole('row').nth(1).getByRole('cell').nth(0)).toHaveText('2026-10-06')
  await expect(refunds.getByRole('row').nth(1).getByRole('cell').nth(1)).toHaveText('2026-10-07')
  await openMembershipHistory(page, '기간 변경 이력')
  await expect(
    panel
      .getByRole('table', { name: '기간 변경 이력', exact: true })
      .getByText('0일', { exact: true }),
  ).toBeVisible()
  await openMembershipHistory(page, '휴회 이력')
  await expect(
    panel
      .getByRole('table', { name: '휴회 이력', exact: true })
      .getByRole('columnheader', { name: '휴회 처리 시각', exact: true }),
  ).toBeVisible()
  const pauses = panel.getByRole('table', { name: '휴회 이력', exact: true })
  const endedPause = pauses.getByRole('row').filter({ hasText: '회원권 환불로 휴회 종료' })
  await expect(endedPause.getByText('2026-10-05 ~ 2026-10-09', { exact: true })).toBeVisible()
  await expect(endedPause.getByText('2026-10-05 ~ 2026-10-06', { exact: true })).toBeVisible()
  await expect(endedPause.getByText('가상 휴회 신청 원문', { exact: true })).toBeVisible()
  await expect(endedPause.getByText('조기 복귀', { exact: true })).toHaveCount(0)
  const cancelledPause = pauses.getByRole('row').filter({ hasText: '회원권 환불로 자동 취소' })
  await expect(cancelledPause.getByText('2026-10-20 ~ 2026-10-22', { exact: true })).toBeVisible()
  await expect(cancelledPause.getByText('—', { exact: true })).toBeVisible()
  for (const badge of await pauses.locator('[data-slot="badge"]').all()) {
    const geometry = await badge.evaluate((element) => {
      const text = document.createRange()
      text.selectNodeContents(element)
      const bounds = element.getBoundingClientRect()
      const cell = element.closest('td')?.getBoundingClientRect()
      return {
        lines: text.getClientRects().length,
        insideCell: !!cell && bounds.left >= cell.left && bounds.right <= cell.right,
      }
    })
    expect(geometry).toEqual({ lines: 1, insideCell: true })
  }
  expect(listRequests).toBe(0)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  )
  await openMembershipHistory(page, '결제 이력')
  await expect(page.getByRole('cell', { name: '가상 관리자 결제 메모', exact: true })).toBeVisible()
  expect(await panel.getByRole('navigation').count()).toBe(0)
  failHistory = true
  await page.reload()
  await openMembershipHistory(page)
  await expect(panel.getByRole('alert')).toBeVisible()
  await expect(panel.getByText(recording.recordedBy, { exact: true })).toHaveCount(0)
  failHistory = false
  await panel.getByRole('button', { name: '이력 다시 조회' }).click()
  await expect(panel.getByRole('table', { name: '구매 이력', exact: true })).toBeVisible()
  const groups = [
    { title: '결제 이력', content: '가상 관리자 결제 메모' },
    { title: '이용기간 이력', content: '2026-07-01' },
    { title: '휴회 이력', content: '가상 취소 사유' },
    { title: '환불 이력', content: '가상 환불 사유' },
    { title: '기간 변경 이력', content: '가상 상태 변경' },
  ]
  for (const group of groups) {
    await openMembershipHistory(page, group.title)
    await expect(
      panel
        .getByRole('table', { name: group.title, exact: true })
        .getByText(group.content, { exact: true }),
    ).toBeVisible()
  }
})

test('상세 이력의 권한 회수는 이전 회원과 이력을 지우고 권한 오류를 표시한다', async ({ page }) => {
  await mockSession(page)
  let denied = false
  let rejectHistory = false
  const session: AdminSession = {
    admin: {
      id: 'synthetic-member-admin',
      name: '가상 관리자',
      email: 'member@example.test',
      role: 'branch_admin',
      version: 2,
    },
    dojos: [],
    csrfToken: 'synthetic-member-csrf',
    expiresAt: new Date(Date.now() + 3600000).toISOString(),
  }
  await page.route('**/members/*/changes', (route) =>
    route.fulfill({
      json: {
        branchId: member.branchId,
        memberId: member.id,
        entries: [],
      },
    }),
  )
  await page.route('**/api/admin/me', (route) =>
    route.fulfill({
      json: {
        ...session,
        dojos: denied ? [] : [{ id: member.branchId, slug: 'suwon', name: '수원점' }],
      },
    }),
  )
  await page.route('**/api/admin/dojos/rouge-suwon/members/synthetic-registered-member', (route) =>
    route.fulfill({
      json: { branchId: member.branchId, member, today: directory.today, environment: 'test' },
    }),
  )
  await page.route(
    '**/api/admin/dojos/rouge-suwon/members/synthetic-registered-member/history',
    (route) => {
      if (rejectHistory) {
        denied = true
        return route.fulfill({ status: 403, json: { code: 'FORBIDDEN' } })
      }
      return route.fulfill({
        json: {
          branchId: member.branchId,
          memberId: member.id,
          periods: [
            {
              id: 'synthetic-private-period',
              startDate: '2026-08-01',
              endDate: '2026-08-31',
              status: 'active',
            },
          ],
          purchases: [],
          payments: [],
          refunds: [],
          pauses: [],
          changes: [],
        },
      })
    },
  )
  await page.goto(`/admin/suwon/members/${member.id}`)
  await openMembershipHistory(page, '이용기간 이력')
  await expect(page.getByText('2026-08-01', { exact: true })).toBeVisible()
  await expect(page.getByText('2026-08-31', { exact: true })).toBeVisible()
  rejectHistory = true
  await page.reload()
  await expect(page).toHaveURL(/\/login$/)
  await expect(page.getByRole('alert')).toContainText('관리 권한을 확인하지 못했습니다')
  await expect(page.getByText(member.name, { exact: true })).toHaveCount(0)
  await expect(page.getByText('2026-08-01', { exact: true })).toHaveCount(0)
  await expect(page.getByText('2026-08-31', { exact: true })).toHaveCount(0)
})

test('수정 충돌 후 최신 조회하고 전화번호 저장·탈퇴 상태를 새로고침에서도 보존한다', async ({
  page,
}) => {
  await mockSession(page)
  let current: ManagedMember = { ...member }
  let attempts = 0
  let failAudit = false
  const withdrawals: { url: string; method: string; body: unknown; key: string | undefined }[] = []
  let releaseWithdrawal: (() => void) | undefined
  const waitingForWithdrawal = new Promise<void>((resolve) => {
    releaseWithdrawal = resolve
  })
  await page.route(
    '**/api/admin/dojos/rouge-suwon/members/synthetic-registered-member',
    async (route) => {
      if (route.request().method() === 'GET')
        return route.fulfill({
          json: {
            branchId: member.branchId,
            member: current,
            today: directory.today,
            environment: 'test',
          },
        })
      attempts += 1
      if (attempts === 1) {
        current = {
          ...current,
          version: 2,
          name: '다른 관리자의 변경',
          registeredDate: '2026-09-01',
        }
        return route.fulfill({ status: 409, json: { code: 'CONFLICT' } })
      }
      const body: unknown = route.request().postDataJSON()
      expect(body).toMatchObject({ version: 2, phone: '01099991234', registeredDate: '2026-09-01' })
      current = { ...current, phone: '01099991234', version: 3 }
      failAudit = true
      return route.fulfill({ json: { branchId: member.branchId, targetId: member.id, version: 3 } })
    },
  )
  await page.route('**/members/synthetic-registered-member/changes', (route) => {
    if (failAudit) return route.fulfill({ status: 503, json: { code: 'DATABASE_UNAVAILABLE' } })
    return route.fulfill({
      json: {
        branchId: member.branchId,
        memberId: member.id,
        entries:
          current.version >= 3
            ? [
                {
                  id: 'saved-edit',
                  operation: 'member_edit',
                  beforeJson: JSON.stringify({ phone: member.phone }),
                  afterJson: JSON.stringify({ phone: '01099991234' }),
                  recordedBy: '가상 관리자',
                  recordedAt: '2026-10-07T00:00:00.000Z',
                },
              ]
            : [],
      },
    })
  })
  await page.route('**/members/synthetic-registered-member/history', (route) =>
    route.fulfill({
      json: {
        branchId: member.branchId,
        memberId: member.id,
        periods: [],
        purchases: [],
        payments: [],
        pauses: [],
        refunds: [],
        changes: [],
      },
    }),
  )
  await page.route('**/members/synthetic-registered-member/withdraw', async (route) => {
    const request = route.request()
    expect(request.method()).toBe('POST')
    expect(request.postDataJSON()).toEqual({ version: 3 })
    expect(request.headers()['x-csrf-token']).toBe('synthetic-member-csrf')
    expect(request.headers()['x-bjj-admin-version']).toBe('2')
    withdrawals.push({
      url: request.url(),
      method: request.method(),
      body: request.postDataJSON(),
      key: request.headers()['idempotency-key'],
    })
    if (withdrawals.length === 1) {
      await waitingForWithdrawal
      return route.fulfill({ status: 503, json: { code: 'DATABASE_UNAVAILABLE' } })
    }
    current = {
      ...current,
      version: 4,
      status: 'withdrawn',
      withdrawnAt: '2026-10-07T00:00:00.000Z',
    }
    return route.fulfill({ json: { branchId: member.branchId, targetId: member.id, version: 4 } })
  })
  await page.goto('/admin/suwon/members/synthetic-registered-member')
  // 수정·탈퇴는 같은 모달에서 처리하며 확정 성공 뒤 닫고 최신 회원을 조회한다.
  await page.getByRole('button', { name: '회원 정보 수정', exact: true }).click()
  const panel = page.getByRole('dialog', { name: '회원 정보 수정', exact: true })
  await expectDialogActions(page, panel, true)
  await fillMemberPhone(panel, '01099991234')
  await panel.getByRole('button', { name: '저장', exact: true }).click()
  const warning = page.getByRole('alertdialog', { name: '이번 변경은 저장되지 않았어요.' })
  const confirm = warning.getByRole('button', { name: '최신 정보 확인', exact: true })
  await expect(warning).toHaveAccessibleDescription(
    '다른 화면에서 먼저 저장한 내용이 있으니 최신 내용을 확인한 뒤 다시 저장해 주세요.',
  )
  await expect(confirm).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(confirm).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(confirm).toBeFocused()
  await confirm.click()
  await expect(warning).toHaveCount(0)
  await expect(panel.getByRole('alert')).toHaveCount(0)
  await expectMemberPhone(panel, '01099991234')
  await expect(panel.getByRole('button', { name: '저장', exact: true })).toBeDisabled()
  const refresh = panel.getByRole('button', { name: '최신 정보 다시 조회', exact: true })
  await expect(refresh).toBeFocused()
  expect(attempts).toBe(1)
  await panel.getByRole('button', { name: '닫기', exact: true }).click()
  await expect(panel).not.toBeVisible()
  await expect(page.getByRole('heading', { name: '다른 관리자의 변경', exact: true })).toBeVisible()
  await page.getByRole('button', { name: '회원 정보 수정', exact: true }).click()
  await fillMemberPhone(panel, '01099991234')
  await panel.getByRole('button', { name: '저장', exact: true }).click()
  await expect(panel).not.toBeVisible()
  await expect(page.getByRole('region', { name: '회원 요약', exact: true })).toContainText(
    '010-9999-1234',
  )
  await expect(page.getByRole('tab', { name: '회원 정보', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  )
  const audit = page.getByRole('region', { name: '회원 정보 변경 이력', exact: true })
  await expect(audit.getByRole('alert')).toBeVisible()
  failAudit = false
  await audit.getByRole('button', { name: '이력 다시 조회' }).click()
  await expect(audit.getByText('010-9999-1234', { exact: true })).toBeVisible()
  expect(attempts).toBe(2)
  await page.getByRole('button', { name: '회원 정보 수정', exact: true }).click()
  await expectMemberPhone(panel, '01099991234')
  await expect(panel.getByRole('button', { name: '탈퇴 처리', exact: true })).toBeDisabled()
  await panel.getByRole('checkbox').check()
  await panel.getByRole('button', { name: '탈퇴 처리', exact: true }).click()
  try {
    await expect.poll(() => withdrawals.length).toBe(1)
    await expect(memberPhoneMiddle(panel)).toBeDisabled()
    await expect(panel.getByRole('button', { name: '탈퇴 처리', exact: true })).toBeDisabled()
    await expect(panel.getByRole('button', { name: '저장', exact: true })).toBeDisabled()
    await expect(adminSaveRetryDialog(page)).toHaveCount(0)
    await expect(panel.getByRole('button', { name: '취소', exact: true })).toBeDisabled()
    await expect(panel.getByRole('button', { name: '닫기', exact: true })).toBeDisabled()
    await panel.press('Escape')
    await expect(panel).toBeVisible()
  } finally {
    releaseWithdrawal?.()
  }
  await expect(adminSaveRetryDialog(page)).toBeVisible()
  await expectMemberPhone(panel, '01099991234')
  await expect(panel.getByRole('checkbox')).toBeChecked()
  await expect(panel.getByRole('button', { name: '취소', exact: true })).toBeDisabled()
  await expect(panel.getByRole('button', { name: '닫기', exact: true })).toBeDisabled()
  await panel.press('Escape')
  await expect(panel).toBeVisible()
  await adminSaveRetryDialog(page)
    .getByRole('button', { name: '같은 요청 다시 보내기', exact: true })
    .click()
  await expect(panel).not.toBeVisible()
  expect(withdrawals).toHaveLength(2)
  expect(withdrawals[0].key).toBeTruthy()
  expect(withdrawals[1]).toEqual(withdrawals[0])
  expect(attempts).toBe(2)
  await page.getByRole('tab', { name: '회원 정보', exact: true }).click()
  await expect(page.getByRole('heading', { name: '탈퇴 회원', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: '회원 정보 수정', exact: true })).toBeDisabled()
  await page.reload()
  await page.getByRole('tab', { name: '회원 정보', exact: true }).click()
  await expect(page.getByRole('heading', { name: '탈퇴 회원', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: '회원 정보 수정', exact: true })).toBeDisabled()
})

test('빈 지점 상품 등록·개월 수정·판매 중지를 저장하고 새로고침한다', async ({
  page,
}, testInfo) => {
  await mockSession(page)
  let products: {
    id: string
    branchId: string
    name: string
    type: 'months'
    durationMonths: number
    weeklyAttendanceDays: number
    isActive: boolean
    salesTerms: string
    version: number
  }[] = []
  await page.route('**/api/admin/dojos/rouge-suwon/products', (route) =>
    route.fulfill({
      json: {
        branchId: member.branchId,
        products,
      },
    }),
  )
  const registrations: { key?: string; body: string | null }[] = []
  await page.route('**/api/admin/dojos/rouge-suwon/products', (route) => {
    if (route.request().method() === 'GET') return route.fallback()
    expect(route.request().method()).toBe('POST')
    expect(route.request().postDataJSON()).toEqual({
      name: '가상 1개월권',
      type: 'months',
      durationMonths: 1,
      weeklyAttendanceDays: 7,
      isActive: true,
      salesTerms: '도복 대여 약정',
    })
    registrations.push({
      key: route.request().headers()['idempotency-key'],
      body: route.request().postData(),
    })
    if (registrations.length === 1) return route.abort()
    products = [
      {
        id: 'synthetic-product',
        branchId: member.branchId,
        name: '가상 1개월권',
        type: 'months',
        durationMonths: 1,
        weeklyAttendanceDays: 7,
        isActive: true,
        salesTerms: '도복 대여 약정',
        version: 1,
      },
    ]
    return route.fulfill({
      status: 201,
      json: { branchId: member.branchId, targetId: 'synthetic-product', version: 1 },
    })
  })
  await page.route('**/api/admin/dojos/rouge-suwon/products/synthetic-product', (route) => {
    expect(route.request().method()).toBe('PATCH')
    expect(route.request().postDataJSON()).toMatchObject({
      version: 1,
      type: 'months',
      durationMonths: 3,
      weeklyAttendanceDays: 7,
      isActive: false,
    })
    products = [
      {
        ...products[0],
        name: '가상 3개월권',
        durationMonths: 3,
        isActive: false,
        version: 2,
      },
    ]
    return route.fulfill({
      json: { branchId: member.branchId, targetId: 'synthetic-product', version: 2 },
    })
  })
  await page.goto('/admin/suwon/settings')
  await expect(page.getByText('등록된 상품이 없습니다.', { exact: false })).toBeVisible()
  await page.getByRole('button', { name: '상품 등록', exact: true }).click()
  const registration = page.getByRole('dialog', { name: '상품 등록', exact: true })
  await registration.getByLabel('상품명', { exact: true }).fill('가상 1개월권')
  await registration.getByLabel('별도 약정 혜택·판매 조건').fill('도복 대여 약정')
  const registrationDialog = page.getByRole('dialog', { name: '상품 등록', exact: true })
  await expectDialogActions(page, registrationDialog, true)
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 1024 })
    await expect(registration.getByLabel('기본 금액(원)', { exact: true })).toHaveCount(0)
    await expect(registration.getByLabel('이용 개월 수', { exact: true })).toHaveValue('1')
    await registrationDialog.screenshot({
      path: testInfo.outputPath(`product-registration-${width}.png`),
    })
  }
  await registration.getByRole('button', { name: '저장', exact: true }).click()
  await adminSaveRetryDialog(page)
    .getByRole('button', { name: '같은 요청 다시 보내기', exact: true })
    .click()
  await page.getByRole('button', { name: '가상 1개월권 수정' }).click()
  expect(registrations).toHaveLength(2)
  expect(registrations[0].key).toBeTruthy()
  expect(registrations[1]).toEqual(registrations[0])
  const editor = page.getByRole('dialog', { name: '상품 수정', exact: true })
  await expectDialogActions(page, editor, true)
  await editor.getByLabel('상품명', { exact: true }).fill('가상 3개월권')
  await editor.getByLabel('이용 개월 수').fill('3')
  await editor.getByRole('checkbox', { name: '판매 중' }).uncheck()
  await editor.getByRole('button', { name: '저장', exact: true }).click()
  await expect(page.getByRole('cell', { name: '판매 중지', exact: true })).toBeVisible()
  await page.reload()
  await expect(page.getByRole('cell', { name: '가상 3개월권', exact: true })).toBeVisible()
  await expect(page.getByRole('columnheader', { name: '기본 금액', exact: true })).toHaveCount(0)
})

test('상품 통신 오류를 빈 상품 목록으로 표시하지 않는다', async ({ page }) => {
  await mockSession(page)
  await page.route('**/api/admin/dojos/rouge-suwon/products', (route) =>
    route.fulfill({ status: 503, json: { code: 'DATABASE_UNAVAILABLE' } }),
  )
  await page.goto('/admin/suwon/settings')
  await expect(page.getByRole('alert')).toContainText('상품 목록을 불러오지 못했습니다')
  await expect(page.getByText('등록된 상품이 없습니다.', { exact: false })).toHaveCount(0)
})

for (const responseStatus of [503, 422]) {
  test(`회원권 구매의 불명확한 응답(${responseStatus})을 같은 입력·키로 확인하고 확정 기간을 새로고침한다`, async ({
    page,
  }) => {
    await mockSession(page)
    let current: ManagedMember = { ...member, currentPeriodVersion: null }
    const requests: { key?: string; body: string | null }[] = []
    let releaseFirstSave: (() => void) | undefined
    const waitingForFirstSave = new Promise<void>((resolve) => {
      releaseFirstSave = resolve
    })
    await page.route('**/api/admin/dojos/rouge-suwon/products', (route) =>
      route.fulfill({
        json: {
          branchId: member.branchId,
          products: [
            {
              id: 'synthetic-product',
              branchId: member.branchId,
              name: '가상 구매 상품',
              durationMonths: 1,
              isActive: true,
              salesTerms: '도복 대여',
              version: 1,
            },
          ],
        },
      }),
    )
    await page.route(
      '**/api/admin/dojos/rouge-suwon/members/synthetic-registered-member',
      (route) =>
        route.fulfill({
          json: {
            branchId: member.branchId,
            member: current,
            today: directory.today,
            environment: 'test',
          },
        }),
    )
    await page.route('**/members/synthetic-registered-member/history', (route) =>
      route.fulfill({
        json: {
          branchId: member.branchId,
          memberId: member.id,
          periods: [],
          purchases: [],
          payments: [],
          refunds: [],
          pauses: [],
          changes: [],
        },
      }),
    )
    await page.route('**/members/synthetic-registered-member/purchases', async (route) => {
      requests.push({
        key: route.request().headers()['idempotency-key'],
        body: route.request().postData(),
      })
      expect(route.request().postDataJSON()).not.toHaveProperty('amount')
      expect(route.request().postDataJSON()).toMatchObject({
        productId: 'synthetic-product',
        productVersion: 1,
        memberVersion: 1,
        periodId: null,
        periodVersion: null,
        method: 'cash',
        note: '가상 구매 메모',
        termsConfirmed: true,
        expectedToday: '2026-10-07',
      })
      if (requests.length === 1) {
        await waitingForFirstSave
        return route.fulfill({
          status: responseStatus,
          json: {
            code: responseStatus === 422 ? 'REQUEST_CONTRACT_CHANGED' : 'DATABASE_UNAVAILABLE',
          },
        })
      }
      current = {
        ...current,
        version: 2,
        currentPeriodVersion: 1,
        status: 'active',
        membership: {
          id: 'synthetic-period',
          productName: '가상 구매 상품',
          startDate: '2026-10-07',
          endDate: '2026-11-06',
          status: 'active',
          pauses: [],
        },
      }
      return route.fulfill({ json: { branchId: member.branchId, targetId: member.id, version: 2 } })
    })
    // 현황의 연장 링크와 동일한 쿼리로 열고 저장 뒤 자동 재개방을 방지한다.
    await page.goto('/admin/suwon/members/synthetic-registered-member?purchase=1')
    await expect(page).toHaveURL(/members\/synthetic-registered-member\?purchase=1$/)
    const dialog = page.getByRole('dialog', { name: '회원권 등록', exact: true })
    await expect(dialog).toBeVisible()
    const form = dialog.getByRole('region', { name: '회원권 구매' })
    await form
      .getByRole('combobox', { name: '상품', exact: true })
      .selectOption('synthetic-product')
    await form.getByRole('textbox', { name: '메모 (선택)', exact: true }).fill('가상 구매 메모')
    const terms = form.locator('.purchase-contract')
    await expect(terms.getByRole('heading', { name: '판매 조건', exact: true })).toBeVisible()
    await expect(terms.locator('dt')).toHaveText(['상품', '상품 약정', '별도 약정 혜택'])
    await expect(terms.locator('dd')).toHaveText(['가상 구매 상품', '달력 기준 1개월', '도복 대여'])
    await expect(terms).toContainText('시작일과 종료일을 포함해 달력 개월로 계산합니다')
    await expect(terms).toContainText('같은 날짜가 있으면 그 전날까지, 없으면 해당 월 말일까지')
    await expect(terms).toContainText('매월 1일 시작은 마지막 이용월 말일까지')
    await expect(terms).toContainText('시설 운영시간 내에 이용할 수 있습니다')
    await expect(terms).toContainText('토요일·공휴일이라는 이유만으로 자동 연장되지는 않습니다')
    await expect(terms).toContainText('휴회·휴관 조정은 별도 규정을 따릅니다')
    await expect(terms.locator('details')).toHaveCount(0)
    await expect(purchaseReviewValue(form, '이번 구매 시작일')).toHaveText('2026-10-07')
    await expect(purchaseReviewValue(form, '이번 구매 마지막 이용일')).toHaveText('2026-11-06')
    await expect(form.getByRole('button', { name: '저장', exact: true })).toBeDisabled()
    await form.getByRole('checkbox').check()
    await form.getByRole('button', { name: '저장', exact: true }).click()
    await expect.poll(() => requests.length).toBe(1)
    await expect(dialog.getByRole('button', { name: '닫기', exact: true })).toBeDisabled()
    await expect(dialog.getByRole('button', { name: '취소', exact: true })).toBeDisabled()
    await dialog.press('Escape')
    await expect(dialog).toBeVisible()
    releaseFirstSave?.()
    await expect(adminSaveRetryDialog(page)).toBeVisible()
    await expect(form.getByRole('textbox', { name: '메모 (선택)', exact: true })).toBeDisabled()
    // 승인된 시안 3: 미확정 구매 모달을 닫아 최초 입력·키를 폐기하면 중복 구매 위험이 생긴다.
    await expect(dialog.getByRole('button', { name: '닫기', exact: true })).toBeDisabled()
    await expect(dialog.getByRole('button', { name: '취소', exact: true })).toBeDisabled()
    await dialog.press('Escape')
    await expect(dialog).toBeVisible()
    await expect(form.getByRole('textbox', { name: '메모 (선택)', exact: true })).toHaveValue(
      '가상 구매 메모',
    )
    await expect(form.getByRole('textbox', { name: '메모 (선택)', exact: true })).toBeDisabled()
    await expect(form.getByRole('checkbox')).toBeChecked()
    await expect(adminSaveRetryDialog(page)).toBeVisible()
    expect(requests).toHaveLength(1)
    await adminSaveRetryDialog(page)
      .getByRole('button', { name: '같은 요청 다시 보내기', exact: true })
      .click()
    expect(requests[1]).toEqual(requests[0])
    await expect(dialog).toHaveCount(0)
    await expect(page).toHaveURL(/members\/synthetic-registered-member$/)
    await expectMemberPeriodEnd(page, '2026-11-06')
    await page.reload()
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(page).toHaveURL(/members\/synthetic-registered-member$/)
    await expectMemberPeriodEnd(page, '2026-11-06')
  })
}

test('만료 후 새 구매의 전후 날짜를 확인하고 충돌은 성공으로 표시하지 않는다', async ({ page }) => {
  await mockSession(page)
  let current: ManagedMember = {
    ...member,
    version: 2,
    currentPeriodVersion: 1,
    status: 'expired',
    membership: {
      id: 'synthetic-period',
      productName: '이전 구매 상품',
      startDate: '2026-10-01',
      endDate: '2026-10-31',
      status: 'active',
      pauses: [],
    },
  }
  await page.route('**/api/admin/dojos/rouge-suwon/products', (route) =>
    route.fulfill({
      json: {
        branchId: member.branchId,
        products: [
          {
            id: 'synthetic-product',
            branchId: member.branchId,
            name: '추가 구매 상품',
            durationMonths: 1,
            isActive: true,
            salesTerms: '',
            version: 1,
          },
        ],
      },
    }),
  )
  await page.route('**/api/admin/dojos/rouge-suwon/members/synthetic-registered-member', (route) =>
    route.fulfill({
      json: {
        branchId: member.branchId,
        member: current,
        today: '2026-11-01',
        environment: 'test',
      },
    }),
  )
  await page.route('**/members/synthetic-registered-member/history', (route) =>
    route.fulfill({
      json: {
        branchId: member.branchId,
        memberId: member.id,
        periods: [],
        purchases: [],
        payments: [],
        refunds: [],
        pauses: [],
        changes: [],
      },
    }),
  )
  let writes = 0
  await page.route('**/members/synthetic-registered-member/purchases', (route) => {
    expect(route.request().postDataJSON()).toMatchObject({
      memberVersion: 2,
      periodId: 'synthetic-period',
      periodVersion: 1,
    })
    writes += 1
    current = { ...current, version: 3 }
    return route.fulfill({ status: 409, json: { code: 'CONFLICT' } })
  })
  await page.goto('/admin/suwon/members/synthetic-registered-member')
  await page.getByRole('button', { name: purchaseButtonName }).click()
  const form = page.getByRole('dialog', { name: '새 회원권 등록', exact: true })
  await form.getByRole('combobox', { name: '상품', exact: true }).selectOption('synthetic-product')
  await expect(purchaseReviewValue(form, '이번 구매 시작일')).toHaveText('2026-11-01')
  await expect(purchaseReviewValue(form, '이번 구매 마지막 이용일')).toHaveText('2026-11-30')
  await expect(
    form.getByText('2026-11-01 ~ 2026-11-30 (새 기간 등록)', { exact: true }),
  ).toBeVisible()
  await form.getByRole('checkbox').check()
  await form.getByRole('button', { name: '저장', exact: true }).click()
  await confirmPurchaseSaveConflict(page)
  await expect(form.getByRole('combobox', { name: '상품', exact: true })).toBeFocused()
  await expect(form.getByRole('alert')).toHaveCount(0)
  await expectMemberPeriodEnd(page, '2026-10-31')
  await expect(memberPeriodEnd(page)).not.toHaveText('2026-11-30')
  expect(writes).toBe(1)
})

test('환불된 현재 기간은 조회만 가능하고 다른 처리 항목을 비활성화한다', async ({ page }) => {
  await mockMemberDetail(page, {
    ...member,
    version: 2,
    currentPeriodVersion: 1,
    status: 'refunded',
    membership: {
      id: 'synthetic-refunded-period',
      productName: '환불 전 상품',
      startDate: '2026-10-01',
      endDate: '2026-10-31',
      status: 'refunded',
      pauses: [],
    },
  })
  let writes = 0
  await page.route('**/members/*/membership-schedule', (route) => {
    writes += 1
    return route.abort()
  })
  await page.goto('/admin/suwon/members/synthetic-registered-member')
  await expect(page.getByText('환불로 이용 중지됨', { exact: false })).toBeVisible()
  await openMembershipActions(page)
  for (const name of ['휴회 등록', '이용기간 변경', '환불 처리', '예약 회원권 환불'])
    await expect(page.getByRole('button', { name, exact: true })).toBeDisabled()
  await page.keyboard.press('Escape')
  expect(writes).toBe(0)
})

test('#289 기존 보상 이력은 조회하고, 회원권을 골라 실제 날짜를 변경한다', async ({
  page,
}, testInfo) => {
  let today = '2026-12-14'
  const period = previousPurchasePeriod('months', '2027-01-16', '2026-11-17')
  let current: ManagedMember = {
    ...member,
    status: 'active',
    version: 4,
    currentPeriodVersion: 3,
    membership: {
      ...period,
      schedules: [
        {
          id: 'current',
          productName: '주 3일권',
          durationMonths: 1,
          startDate: '2026-11-17',
          endDate: '2026-12-16',
          protectedEndDate: '2026-12-16',
          isAdvance: false,
          weeklyAttendanceDays: 3,
        },
        {
          id: 'advance',
          productName: '주 7일권',
          durationMonths: 1,
          startDate: '2026-12-17',
          endDate: '2027-01-16',
          protectedEndDate: '2027-01-16',
          isAdvance: true,
          weeklyAttendanceDays: 7,
        },
      ],
    },
  }
  const history: MemberHistory = {
    branchId: member.branchId,
    memberId: member.id,
    periods: [],
    purchases: [],
    payments: [],
    refunds: [],
    pauses: [],
    changes: [
      {
        id: 'compensation-original',
        periodId: period.id,
        kind: 'compensation',
        beforeStartDate: '2026-11-17',
        afterStartDate: '2026-11-17',
        beforeEndDate: '2026-12-01',
        afterEndDate: '2026-12-03',
        daysDelta: 2,
        beforeStatus: 'active',
        afterStatus: 'active',
        durationMonths: null,
        reason: '보존한 시설 휴관 보상',
        createdAt: '2026-12-01T03:00:00.000Z',
        recordedBy: '가상 관리자',
        recordedById: 'synthetic-admin',
        recordedAt: '2026-12-01T03:00:00.000Z',
      },
    ],
    correctionCandidate: {
      originalChangeId: 'compensation-original',
      originalDays: 2,
      appliedDays: 2,
    },
  }
  await mockPurchaseDetail(page, () => ({ current, today }))
  await page.route(`**/members/${member.id}/history`, (route) => route.fulfill({ json: history }))
  const requests: { key?: string; body: string | null }[] = []
  await page.route(`**/members/${member.id}/membership-schedule`, (route) => {
    requests.push({
      key: route.request().headers()['idempotency-key'],
      body: route.request().postData(),
    })
    expect(route.request().postDataJSON()).toEqual({
      memberVersion: 4,
      periodId: period.id,
      periodVersion: 3,
      scheduleId: 'advance',
      startDate: '2026-12-20',
      expectedPending: true,
      endDate: '2027-01-19',
      reason: '가상 일정 조정',
    })
    if (requests.length === 1)
      return route.fulfill({ status: 503, json: { code: 'DATABASE_UNAVAILABLE' } })
    current = { ...current, version: 5, currentPeriodVersion: 4 }
    return route.fulfill({ json: { branchId: member.branchId, targetId: member.id, version: 5 } })
  })
  await page.goto(`/admin/suwon/members/${member.id}`)
  const summary = page.getByRole('region', { name: '회원 요약' })
  const effectiveDates = summary
    .getByText('이 회원권의 적용 기간', { exact: true })
    .locator('..')
    .locator('dd')
  await expect(effectiveDates).toHaveText('2026-11-17 ~ 2026-12-16')
  await expect(
    summary.getByText('주 7일권 · 2026-12-17부터 · 주 7일', { exact: true }),
  ).toBeVisible()
  await openMembershipHistory(page, '기간 변경 이력')
  await expect(
    page.getByRole('table', { name: '기간 변경 이력' }).getByText('보존한 시설 휴관 보상'),
  ).toBeVisible()
  await expect(page.getByRole('button', { name: '정정', exact: true })).toHaveCount(0)
  await openMembershipActions(page)
  await expect(page.getByRole('button', { name: '보상 일수 연장', exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: '이용기간 변경', exact: true }).click()
  const form = page.getByRole('dialog', { name: '이용기간 변경', exact: true })
  const save = form.getByRole('button', { name: '저장', exact: true })
  await expect(form.getByLabel('시작일', { exact: true })).toHaveAttribute('readonly', '')
  const reasonInput = await expectRequiredReason(form, '변경 사유')
  const endInput = form.getByLabel('새 마지막 이용일')
  const originalViewport = page.viewportSize()
  await page.setViewportSize({ width: 390, height: 900 })
  const cancel = form.getByRole('button', { name: '취소', exact: true })
  await cancel.scrollIntoViewIfNeeded()
  await reasonInput.focus()
  await cancel.click({ position: { x: 20, y: 3 } })
  await expect(form).toBeHidden()
  if (originalViewport) await page.setViewportSize(originalViewport)
  await openMembershipActions(page)
  await page.getByRole('button', { name: '이용기간 변경', exact: true }).click()
  await expectRequiredReason(form, '변경 사유')
  await endInput.fill('2026-12-14')
  await reasonInput.fill('가상 입력')
  await reasonInput.press('Tab')
  await reasonInput.fill('')
  await expect(reasonInput).not.toHaveAttribute('aria-invalid', 'true')
  await form.getByRole('checkbox').check()
  await expectMissingReason(form, reasonInput, '변경 사유')
  await expect(save).toBeDisabled()
  expect(requests).toHaveLength(0)
  const reasonError = form.getByText('변경 사유를 입력해 주세요.', { exact: true })
  await expect(reasonInput).toHaveCSS('background-color', 'rgb(240, 240, 240)')
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 900 })
    await expect(reasonError).toBeInViewport()
    await expect(save).toBeInViewport()
    const errorBounds = await reasonError.boundingBox()
    const inputBounds = await reasonInput.boundingBox()
    if (!errorBounds || !inputBounds)
      throw new Error('사유 입력과 오류의 위치를 확인할 수 없습니다.')
    expect(errorBounds.x).toBeCloseTo(inputBounds.x, 1)
    await form.screenshot({ path: testInfo.outputPath(`required-reason-${width}.png`) })
  }
  for (const viewport of [
    { width: 768, height: 1024 },
    { width: 320, height: 740 },
  ]) {
    await page.setViewportSize(viewport)
    await expect(form).toHaveCSS('border-radius', '24px')
    await reasonError.scrollIntoViewIfNeeded()
    await expect(reasonError).toBeInViewport()
    expect(await form.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true)
    await save.scrollIntoViewIfNeeded()
    await expect(save).toBeInViewport()
    await form.screenshot({ path: testInfo.outputPath(`required-reason-${viewport.width}.png`) })
  }
  if (originalViewport) await page.setViewportSize(originalViewport)
  await expectDialogActions(page, form, false)
  await endInput.fill('2026-12-17')
  await expectMissingReason(form, reasonInput, '변경 사유')
  await expect(endInput).toHaveAccessibleDescription(/다음 회원권과 겹칩니다/)
  await expect(
    form.getByText('다음 회원권과 겹칩니다. 2026-12-16까지 선택해 주세요.'),
  ).toBeVisible()
  await expect(save).toBeDisabled()
  await form.getByLabel('변경할 회원권').selectOption('advance')
  await form.getByLabel('시작일', { exact: true }).fill('2026-12-20')
  await expect(form.getByLabel('새 마지막 이용일')).toHaveValue('2027-01-19')
  await form.getByRole('checkbox').check()
  await expectMissingReason(form, reasonInput, '변경 사유')
  await expect(save).toBeDisabled()
  expect(requests).toHaveLength(0)
  await reasonInput.fill('   ')
  await expectMissingReason(form, reasonInput, '변경 사유')
  await reasonInput.fill('가상 일정 조정')
  await expect(reasonInput).not.toHaveAttribute('aria-invalid', 'true')
  await reasonInput.fill('')
  await expectMissingReason(form, reasonInput, '변경 사유')
  await reasonInput.fill('가상 일정 조정')
  await form.getByRole('checkbox').check()
  await save.click()
  await adminSaveRetryDialog(page)
    .getByRole('button', { name: '같은 요청 다시 보내기', exact: true })
    .click()
  await expect(form).toHaveCount(0)
  expect(requests).toHaveLength(2)
  expect(requests[1]).toEqual(requests[0])
  const scheduled = current.membership?.schedules?.[1]
  expect(scheduled).toBeDefined()
  if (!current.membership || !scheduled) throw new Error('시작 전 회원권 준비 누락')
  today = '2026-12-18'
  current = {
    ...current,
    status: 'upcoming',
    membership: {
      ...current.membership,
      endDate: '2027-02-19',
      productName: scheduled.productName,
      schedules: [
        { ...scheduled, startDate: '2026-12-20', endDate: '2027-01-19' },
        {
          ...scheduled,
          id: 'second-legacy-advance',
          startDate: '2027-01-20',
          endDate: '2027-02-19',
          protectedEndDate: '2027-02-19',
        },
      ],
    },
  }
  await page.reload()
  await expect(summary.getByText('시작 전', { exact: true })).toBeVisible()
  await expect(summary.getByText('2026-12-20부터 2027-01-19까지 이용 가능 (시작 전)')).toBeVisible()
  await expect(summary.getByText('무제한', { exact: true })).toBeVisible()
  const purchase = page.getByRole('button', { name: '회원권 추가 구매', exact: true })
  await expect(purchase).toBeDisabled()
  await expect(purchase).toHaveAccessibleDescription(
    '등록된 회원권의 이용이 종료된 뒤 새 회원권을 구매할 수 있습니다.',
  )
  await expect(page.getByRole('dialog', { name: '회원권 추가 구매' })).toHaveCount(0)
})

test('환불일·사유를 기록하고 불명확한 저장은 같은 입력·키로 재확인한다', async ({
  page,
}, testInfo) => {
  await mockSession(page)
  let current: ManagedMember = {
    ...member,
    currentPeriodVersion: 1,
    status: 'active',
    membership: {
      id: 'synthetic-refund-period',
      productName: '가상 원구매',
      startDate: '2026-10-01',
      endDate: '2026-10-31',
      status: 'active',
      pauses: [],
    },
  }
  const requests: { key?: string; body: string | null }[] = []
  await page.route('**/api/admin/dojos/rouge-suwon/members/synthetic-registered-member', (route) =>
    route.fulfill({
      json: {
        branchId: member.branchId,
        member: current,
        today: directory.today,
        environment: 'test',
      },
    }),
  )
  await page.route('**/members/synthetic-registered-member/history', (route) =>
    route.fulfill({
      json: {
        branchId: member.branchId,
        memberId: member.id,
        periods: [],
        purchases: [],
        payments: [],
        refunds:
          current.status === 'refunded'
            ? [
                {
                  id: 'synthetic-refund-record',
                  recordedById: 'synthetic-admin',
                  recordedBy: '가상 관리자',
                  recordedAt: '2026-10-31T00:00:00.000Z',
                  periodId: 'synthetic-refund-period',
                  refundDate: directory.today,
                  reason: '가상 환불 기록',
                },
              ]
            : [],
        pauses: [],
        changes: [],
      },
    }),
  )
  await page.route('**/members/synthetic-registered-member/refunds', (route) => {
    requests.push({
      key: route.request().headers()['idempotency-key'],
      body: route.request().postData(),
    })
    expect(route.request().postDataJSON()).toEqual({
      memberVersion: 1,
      periodId: 'synthetic-refund-period',
      periodVersion: 1,
      refundDate: directory.today,
      reason: '가상 환불 기록',
    })
    if (requests.length === 1)
      return route.fulfill({ status: 503, json: { code: 'DATABASE_UNAVAILABLE' } })
    current = {
      ...current,
      version: 2,
      status: 'refunded',
      currentPeriodVersion: 2,
      membership: {
        id: 'synthetic-refund-period',
        productName: '가상 원구매',
        startDate: '2026-10-01',
        endDate: '2026-10-31',
        status: 'refunded',
        refundEndedOn: directory.today,
        pauses: [],
      },
    }
    return route.fulfill({ json: { branchId: member.branchId, targetId: member.id, version: 2 } })
  })
  await page.goto('/admin/suwon/members/synthetic-registered-member')
  await openMembershipActions(page)
  await page.getByRole('button', { name: '환불 처리', exact: true }).click()
  const form = page.getByRole('dialog', { name: '환불 처리', exact: true })
  await expectDialogActions(page, form, false)
  await expect(form.getByLabel('실제 환불금액(원)', { exact: true })).toHaveCount(0)
  await expect(form.getByText('현재 이용기간', { exact: true })).toBeVisible()
  await expect(form.locator('.admin-info-notice')).toContainText('카드를 취소하지 않습니다')
  await expect(form.locator('.admin-info-notice')).toContainText('회원권 이용이 중지됩니다')
  await expect(form.locator('.admin-info-notice')).toContainText(
    '기간당 한 번만 기록할 수 있습니다',
  )
  await expect(form.getByText('보존되는 기록', { exact: true })).toHaveCount(0)
  await expect(form.getByLabel('실제 환불일', { exact: true })).toHaveValue(directory.today)
  await expect(form.locator('.admin-dialog-details .business-status')).toHaveText([
    '이용 중',
    '환불 · 이용 중지',
  ])
  const refundDate = form.getByLabel('실제 환불일', { exact: true })
  const refundReason = form.getByRole('textbox', { name: '환불 사유', exact: true })
  const confirmed = form.getByRole('checkbox', { name: /환불 지급 또는 카드 취소가 완료됐으며/ })
  await refundDate.fill('2026-10-01')
  await refundReason.fill('취소할 환불 사유')
  await confirmed.check()
  await form.press('Escape')
  await expect(form).toHaveCount(0)
  await openMembershipActions(page)
  await page.getByRole('button', { name: '환불 처리', exact: true }).click()
  await expect(refundDate).toHaveValue(directory.today)
  await expect(refundReason).toHaveValue('')
  await expect(confirmed).not.toBeChecked()
  expect(requests).toHaveLength(0)
  await refundReason.fill('가상 환불 기록')
  await expect(
    form.getByText('이미 환불금을 지급했거나 카드 취소한 결과를 기록합니다.', { exact: false }),
  ).toBeVisible()
  await expect(form.getByRole('button', { name: '저장', exact: true })).toBeDisabled()
  await form.getByRole('checkbox', { name: /환불 지급 또는 카드 취소가 완료됐으며/ }).check()
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 1024 })
    await expect(form.getByLabel('실제 환불금액(원)', { exact: true })).toHaveCount(0)
    await expect(form.getByRole('textbox', { name: '환불 사유', exact: true })).toHaveValue(
      '가상 환불 기록',
    )
    await form.screenshot({ path: testInfo.outputPath(`refund-${width}.png`) })
  }
  await form.getByRole('button', { name: '저장', exact: true }).click()
  await expect(adminSaveRetryDialog(page)).toBeVisible()
  await expect(form.getByLabel('실제 환불일', { exact: true })).toBeDisabled()
  await adminSaveRetryDialog(page)
    .getByRole('button', { name: '같은 요청 다시 보내기', exact: true })
    .click()
  expect(requests[1]).toEqual(requests[0])
  await expect(page.getByRole('region', { name: '회원 요약', exact: true })).toContainText(
    '환불로 이용 중지됨',
  )
  await openMembershipActions(page)
  for (const name of ['휴회 등록', '이용기간 변경', '환불 처리', '예약 회원권 환불'])
    await expect(page.getByRole('button', { name, exact: true })).toBeDisabled()
  await page.keyboard.press('Escape')
  const summary = page.getByRole('region', { name: '회원 요약', exact: true })
  await expect(
    summary.getByText('기존 마지막 이용일', { exact: true }).locator('..'),
  ).toContainText('2026-10-31')
  await expect(
    summary.getByText('환불로 이용이 종료된 날짜', { exact: true }).locator('..'),
  ).toContainText(directory.today)
  await openMembershipHistory(page, '환불 이력')
  await expect(
    page.getByRole('table', { name: '환불 이력', exact: true }).getByRole('row', {
      name: new RegExp(directory.today + '.*가상 환불 기록'),
    }),
  ).toHaveCount(1)
  await page.reload()
  await expect(page.getByRole('region', { name: '회원 요약', exact: true })).toContainText(
    '환불로 이용 중지됨',
  )
  await expect(page.getByRole('tab', { name: '회원권', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  )
  await openMembershipActions(page)
  for (const name of ['휴회 등록', '이용기간 변경', '환불 처리', '예약 회원권 환불'])
    await expect(page.getByRole('button', { name, exact: true })).toBeDisabled()
  await page.keyboard.press('Escape')
  await openMembershipHistory(page, '환불 이력')
  await expect(
    page.getByRole('table', { name: '환불 이력', exact: true }).getByRole('row', {
      name: new RegExp(directory.today + '.*가상 환불 기록'),
    }),
  ).toHaveCount(1)
})

test('환불 버전 충돌은 성공으로 표시하지 않고 최신 회원을 다시 확인한다', async ({ page }) => {
  await mockSession(page)
  const current: ManagedMember = {
    ...member,
    currentPeriodVersion: 1,
    status: 'active',
    membership: {
      id: 'synthetic-refund-period',
      productName: '가상 원구매',
      startDate: '2026-10-01',
      endDate: '2026-10-31',
      status: 'active',
      pauses: [],
    },
  }
  const requests: { key?: string; body: string | null }[] = []
  await page.route('**/api/admin/dojos/rouge-suwon/members/synthetic-registered-member', (route) =>
    route.fulfill({
      json: {
        branchId: member.branchId,
        member: current,
        today: directory.today,
        environment: 'test',
      },
    }),
  )
  await page.route('**/members/synthetic-registered-member/history', (route) =>
    route.fulfill({
      json: {
        branchId: member.branchId,
        memberId: member.id,
        periods: [],
        purchases: [],
        payments: [],
        refunds: [],
        pauses: [],
        changes: [],
      },
    }),
  )
  await page.route('**/members/synthetic-registered-member/refunds', (route) => {
    requests.push({
      key: route.request().headers()['idempotency-key'],
      body: route.request().postData(),
    })
    expect(route.request().postDataJSON()).toEqual({
      memberVersion: 1,
      periodId: 'synthetic-refund-period',
      periodVersion: 1,
      refundDate: directory.today,
      reason: '가상 환불 기록',
    })
    return route.fulfill({
      status: 409,
      json: { code: 'CONFLICT', message: '최신 이용기간을 다시 확인해주세요.' },
    })
  })
  await page.goto('/admin/suwon/members/synthetic-registered-member')
  await openMembershipActions(page)
  await page.getByRole('button', { name: '환불 처리', exact: true }).click()
  const form = page.getByRole('dialog', { name: '환불 처리', exact: true })
  await expect(form.getByLabel('실제 환불금액(원)', { exact: true })).toHaveCount(0)
  await expect(form.getByLabel('실제 환불일', { exact: true })).toHaveValue(directory.today)
  const reasonInput = await expectRequiredReason(form, '환불 사유')
  await form.getByRole('checkbox').check()
  await expectMissingReason(form, reasonInput, '환불 사유')
  await expect(form.getByRole('button', { name: '저장', exact: true })).toBeDisabled()
  await reasonInput.fill('   ')
  await expectMissingReason(form, reasonInput, '환불 사유')
  expect(requests).toHaveLength(0)
  await reasonInput.fill('가상 환불 기록')
  await expect(reasonInput).not.toHaveAttribute('aria-invalid', 'true')
  await expect(form.locator('.admin-info-notice')).toContainText('카드를 취소하지 않습니다')
  await form.getByRole('checkbox').check()
  await form.getByRole('button', { name: '저장', exact: true }).click()
  await expect(form.getByRole('alert')).toContainText('최신')
  await expect(
    page.getByRole('alertdialog', { name: '이번 변경은 저장되지 않았어요.' }),
  ).toHaveCount(0)
  await expect(form.getByLabel('실제 환불일', { exact: true })).toBeEnabled()
  await expect(
    page.getByText(
      '이 기간은 이미 환불로 이용 중지됐습니다. 기존 환불 기록은 이력에서 확인해주세요.',
    ),
  ).toHaveCount(0)
  await page.reload()
  await openMembershipActions(page)
  await expect(page.getByRole('button', { name: '환불 처리', exact: true })).toBeVisible()
  expect(requests).toHaveLength(1)
})

test('휴회 사유 없이 전체 일수를 확인하고 불명확한 저장은 같은 입력·키로 재확인한다', async ({
  page,
}) => {
  await mockSession(page)
  let current: ManagedMember = {
    ...member,
    currentPeriodVersion: 1,
    status: 'active',
    membership: {
      id: 'synthetic-pause-period',
      productName: '가상 원구매',
      startDate: '2026-10-01',
      endDate: '2026-10-31',
      status: 'active',
      pauses: [],
    },
  }
  const requests: { key?: string; body: string | null }[] = []
  await page.route('**/api/admin/dojos/rouge-suwon/members/synthetic-registered-member', (route) =>
    route.fulfill({
      json: {
        branchId: member.branchId,
        member: current,
        today: directory.today,
        environment: 'test',
      },
    }),
  )
  await page.route('**/members/synthetic-registered-member/history', (route) =>
    route.fulfill({
      json: {
        branchId: member.branchId,
        memberId: member.id,
        periods: [],
        purchases: [],
        payments: [],
        refunds: [],
        pauses: [],
        changes: [],
      },
    }),
  )
  await page.route('**/members/synthetic-registered-member/pauses', (route) => {
    requests.push({
      key: route.request().headers()['idempotency-key'],
      body: route.request().postData(),
    })
    expect(route.request().postDataJSON()).toEqual({
      memberVersion: 1,
      periodId: 'synthetic-pause-period',
      periodVersion: 1,
      startDate: '2026-10-28',
      endDate: '2026-10-30',
      expectedToday: directory.today,
      reason: '',
    })
    if (requests.length === 1)
      return route.fulfill({ status: 503, json: { code: 'DATABASE_UNAVAILABLE' } })
    current = {
      ...current,
      version: 2,
      currentPeriodVersion: 2,
      membership: {
        id: 'synthetic-pause-period',
        productName: '가상 원구매',
        startDate: '2026-10-01',
        endDate: '2026-11-03',
        status: 'active',
        pauses: [],
      },
    }
    return route.fulfill({ json: { branchId: member.branchId, targetId: member.id, version: 2 } })
  })
  await page.goto('/admin/suwon/members/synthetic-registered-member')
  await openMembershipActions(page)
  const pauseTrigger = page.getByRole('button', { name: '휴회 등록', exact: true })
  expect((await pauseTrigger.boundingBox())?.height).toBeGreaterThanOrEqual(44)
  await expect(pauseTrigger).toHaveCSS('justify-content', 'flex-start')
  await pauseTrigger.click()
  const form = page.getByRole('dialog', { name: '휴회 등록', exact: true })
  expect(
    (await form.getByRole('button', { name: '저장', exact: true }).boundingBox())?.height,
  ).toBeGreaterThanOrEqual(44)
  await expectDialogActions(page, form, false)
  await expect(form.getByText('현재 이용기간', { exact: true })).toBeVisible()
  await expect(form.getByText('보존되는 기록', { exact: true })).toHaveCount(0)
  await expect(form.locator('.admin-info-notice')).toContainText('양끝 날짜를 포함')
  await expect(form.locator('.admin-info-notice')).toContainText('휴회 중에는 이용할 수 없습니다')
  await expect(form.locator('.admin-info-notice')).toContainText(
    '환불 이용 중지는 휴회로 해제할 수 없습니다',
  )
  await form.getByLabel('휴회 시작일', { exact: true }).fill('2026-10-28')
  await form.getByLabel('휴회 종료일', { exact: true }).fill('2026-10-30')
  await form.getByRole('textbox', { name: /휴회 사유/ }).fill('취소할 휴회 사유')
  await form.getByRole('checkbox').check()
  await form.getByRole('button', { name: '취소', exact: true }).click()
  await expect(form).toHaveCount(0)
  await openMembershipActions(page)
  await pauseTrigger.click()
  await expect(form.getByLabel('휴회 시작일', { exact: true })).toHaveValue(directory.today)
  await expect(form.getByLabel('휴회 종료일', { exact: true })).toHaveValue(directory.today)
  await expect(form.getByRole('textbox', { name: /휴회 사유/ })).toHaveValue('')
  await expect(form.getByRole('checkbox')).not.toBeChecked()
  expect(requests).toHaveLength(0)
  await form.getByLabel('휴회 시작일', { exact: true }).fill('2026-10-28')
  await form.getByLabel('휴회 종료일', { exact: true }).fill('2026-10-30')
  const pauseSummary = form.locator('.membership-action-result')
  await expect(pauseSummary.locator('dt')).toHaveText(['휴회 일수', '변경 후 마지막 이용일'])
  await expect(pauseSummary.locator('dd')).toHaveText(['3일', '2026-11-03'])
  await form.getByRole('checkbox').check()
  await form.getByRole('button', { name: '저장', exact: true }).click()
  await expect(adminSaveRetryDialog(page)).toBeVisible()
  await expect(form.getByLabel('휴회 시작일', { exact: true })).toBeDisabled()
  await adminSaveRetryDialog(page)
    .getByRole('button', { name: '같은 요청 다시 보내기', exact: true })
    .click()
  expect(requests[1]).toEqual(requests[0])
  await expectMemberPeriodEnd(page, '2026-11-03')
  await expect(page.getByRole('dialog', { name: '휴회 등록', exact: true })).toHaveCount(0)
  await expect(page.getByRole('tab', { name: '회원권', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  )
  await page.reload()
  await expectMemberPeriodEnd(page, '2026-11-03')
})

test.describe('휴회 해결 모달', () => {
  test.use({ hasTouch: true })
  const resolutionPauseId = 'synthetic-resolution-pause'
  const sameDatesPauseId = 'synthetic-same-dates-pause'
  const earlyReturn = {
    action: 'return',
    label: '휴회 조기 복귀',
    start: '2026-10-06',
    end: '2026-10-08',
    days: 2,
    after: '2026-12-08',
    actual: '2026-10-06',
  } as const
  for (const scenario of [
    {
      action: 'cancel',
      label: '휴회 취소',
      pauseId: resolutionPauseId,
      titleSuffix: '',
      start: '2026-11-10',
      end: '2026-11-12',
      days: 3,
      after: '2026-12-07',
      actual: null,
    },
    { ...earlyReturn, pauseId: resolutionPauseId, titleSuffix: '' },
    {
      ...earlyReturn,
      pauseId: sameDatesPauseId,
      titleSuffix: ' (첫날·같은 날짜의 다른 ID)',
      actual: null,
      days: 3,
      after: '2026-12-07',
    },
  ] as const) {
    const title = `${scenario.label}는 회수 전후를 확인하고 불명확한 저장을 같은 요청으로 재확인한다${scenario.titleSuffix}`
    test(title, async ({ page }, testInfo) => {
      const today =
        scenario.action === 'return' && !scenario.actual ? scenario.start : directory.today
      await mockSession(page)
      await page.setViewportSize({ width: 390, height: 844 })
      let current: ManagedMember = {
        ...member,
        currentPeriodVersion: 1,
        status: scenario.action === 'return' ? 'paused' : 'active',
        membership: {
          id: 'synthetic-resolution-period',
          productName: '가상 원구매',
          startDate: '2026-10-01',
          endDate: '2026-12-10',
          status: 'active',
          pauses: [{ startDate: scenario.start, endDate: scenario.end }],
        },
      }
      let history: MemberHistory = {
        branchId: member.branchId,
        memberId: member.id,
        periods: [],
        purchases: [],
        payments: [],
        refunds: [],
        changes: [],
        pauses: [
          {
            id: resolutionPauseId,
            periodId: 'synthetic-resolution-period',
            requestedStartDate: scenario.start,
            requestedEndDate: scenario.end,
            actualStartDate: scenario.start,
            actualEndDate: scenario.end,
            grantedDays: 3,
            recoveredDays: 0,
            status: 'registered',
            reason: '원신청 사유',
            registeredPurchaseCount: 1,
            currentPurchaseCount: 1,
            recordedBy: '가상 관리자',
            recordedById: 'synthetic-admin',
            recordedAt: '2026-10-07T00:00:00.000Z',
            resolvedBy: null,
            resolvedById: null,
            resolvedAt: null,
          },
        ],
      }
      const firstPause = history.pauses[0]
      if (!firstPause) throw new Error('휴회 fixture가 없습니다.')
      history = {
        ...history,
        pauses: [
          ...(scenario.action === 'return'
            ? [{ ...firstPause, id: sameDatesPauseId, reason: '동일 날짜의 다른 휴회' }]
            : []),
          firstPause,
          {
            ...firstPause,
            id: 'synthetic-other-pause',
            requestedStartDate: '2026-11-20',
            requestedEndDate: '2026-11-22',
            actualStartDate: '2026-11-20',
            actualEndDate: '2026-11-22',
            reason: '다른 휴회 사유',
          },
        ],
      }
      let failHistory = false
      let releaseFirstRequest: (() => void) | undefined
      const firstResponse = new Promise<void>((resolve) => {
        releaseFirstRequest = resolve
      })
      const requests: { url: string; key?: string; body: string | null }[] = []
      const postRequests: string[] = []
      const reason = `가상 ${scenario.label} 사유 초안 ${'긴 메모 '.repeat(60)}`.trim()
      page.on('request', (request) => {
        if (request.method() === 'POST') postRequests.push(request.url())
      })
      await page.route(
        '**/api/admin/dojos/rouge-suwon/members/synthetic-registered-member',
        (route) =>
          route.fulfill({
            json: {
              branchId: member.branchId,
              member: current,
              today,
              environment: 'test',
            },
          }),
      )
      await page.route('**/members/synthetic-registered-member/history', (route) => {
        if (failHistory)
          return route.fulfill({ status: 503, json: { code: 'DATABASE_UNAVAILABLE' } })
        return route.fulfill({ json: history })
      })
      await page.route(
        `**/members/synthetic-registered-member/pauses/${scenario.pauseId}/${scenario.action}`,
        async (route) => {
          requests.push({
            url: route.request().url(),
            key: route.request().headers()['idempotency-key'],
            body: route.request().postData(),
          })
          expect(route.request().postDataJSON()).toEqual({
            memberVersion: 1,
            periodId: 'synthetic-resolution-period',
            periodVersion: 1,
            expectedToday: today,
            reason,
          })
          if (requests.length === 1) {
            await firstResponse
            return route.fulfill({ status: 503, json: { code: 'DATABASE_UNAVAILABLE' } })
          }
          current = {
            ...current,
            version: 2,
            currentPeriodVersion: 2,
            status: 'active',
            membership: {
              id: 'synthetic-resolution-period',
              productName: '가상 원구매',
              startDate: '2026-10-01',
              endDate: scenario.after,
              status: 'active',
              pauses: scenario.actual
                ? [{ startDate: scenario.actual, endDate: scenario.actual }]
                : [],
            },
          }
          failHistory = scenario.action === 'cancel'
          history = {
            ...history,
            pauses: history.pauses.map((pause) => {
              if (pause.id !== scenario.pauseId) return pause
              return {
                ...pause,
                status: scenario.action === 'cancel' ? 'cancelled' : 'returned',
                recoveredDays: scenario.days,
                actualStartDate: scenario.actual,
                actualEndDate: scenario.actual,
                resolvedBy: '가상 관리자',
                resolvedById: 'synthetic-admin',
                resolvedAt: '2026-10-07T00:00:00.000Z',
              }
            }),
          }
          return route.fulfill({
            json: { branchId: member.branchId, targetId: member.id, version: 2 },
          })
        },
      )
      await page.goto('/admin/suwon/members/synthetic-registered-member')
      await openMembershipHistory(page, '휴회 이력')
      const openers = page.getByRole('button', {
        name: `${scenario.label} ${scenario.start} ~ ${scenario.end}`,
        exact: true,
      })
      await expect(openers).toHaveCount(scenario.action === 'return' ? 2 : 1)
      const opener = scenario.pauseId === sameDatesPauseId ? openers.first() : openers.last()
      const dialog = page.getByRole('dialog', { name: scenario.label, exact: true })
      const historyPanel = page.getByRole('region', { name: '회원권 이력', exact: true })
      const pauseHeading = historyPanel.getByRole('heading', { name: '휴회 이력', exact: true })
      const pauseTab = historyPanel.getByRole('tab', { name: '휴회 이력', exact: true })
      const pauseTabPanel = historyPanel.getByRole('tabpanel', { name: '휴회 이력', exact: true })
      const pauseTable = historyPanel.getByRole('table', { name: '휴회 이력', exact: true })
      const otherOpener = pauseTable.getByRole('button', {
        name: '휴회 취소 2026-11-20 ~ 2026-11-22',
        exact: true,
      })
      await expect(otherOpener.locator('xpath=ancestor::td[1]')).toHaveCount(1)
      const footerClose = (form: typeof dialog, action: string) =>
        form.locator('.admin-action-footer').getByRole('button', {
          name: action === 'cancel' ? '닫기' : '취소',
          exact: true,
        })
      for (const returnOpener of await openers.all()) {
        await expect(returnOpener.locator('xpath=ancestor::td[1]')).toHaveCount(1)
        await expect(returnOpener).toHaveText(scenario.label)
        await expect(returnOpener).toHaveCSS('white-space', 'nowrap')
        const size = await returnOpener.boundingBox()
        expect(size?.width).toBeGreaterThanOrEqual(44)
        expect(size?.height).toBeGreaterThanOrEqual(44)
      }
      if (scenario.action === 'return') {
        for (const width of [1280, 390, 320]) {
          await page.setViewportSize({ width, height: 844 })
          await opener.scrollIntoViewIfNeeded()
          await expect(opener).toBeInViewport({ ratio: 1 })
          await page.screenshot({
            path: testInfo.outputPath(`pause-return-placement-${width}.png`),
          })
        }
        await pauseTab.focus()
        await page.keyboard.press('Tab')
        await expect(pauseTabPanel).toBeFocused()
        await page.keyboard.press('Tab')
        await expect(page.getByRole('region', { name: '휴회 이력 표 스크롤' })).toBeFocused()
        await page.keyboard.press('Tab')
        await expect(openers.first()).toBeFocused()
        await page.keyboard.press('Tab')
        await expect(openers.last()).toBeFocused()
        if (scenario.pauseId === sameDatesPauseId) await page.keyboard.press('Shift+Tab')
        await expect(opener).toBeFocused()
        await page.screenshot({ path: testInfo.outputPath('pause-return-focus-320.png') })
        await page.keyboard.press('Enter')
        await expect(dialog).toBeVisible()
        await page.keyboard.press('Escape')
        await expect(dialog).toHaveCount(0)
        await expect(opener).toBeFocused()
        await page.setViewportSize({ width: 390, height: 844 })
      }
      await otherOpener.tap()
      const otherDialog = page.getByRole('dialog', { name: '휴회 취소', exact: true })
      await expect(otherDialog.locator('dd').first()).toHaveText('2026-11-20 ~ 2026-11-22')
      await footerClose(otherDialog, 'cancel').click()
      expect(postRequests).toHaveLength(0)
      await opener.tap()
      const summary = dialog.locator('dl')
      await expect(summary.locator('dt')).toHaveText([
        '신청 기간',
        ...(scenario.action === 'return' ? ['실제 휴회 기간'] : []),
        '회수 일수',
        '변경 전 마지막 이용일',
        '변경 후 마지막 이용일',
      ])
      const actual = scenario.actual ? `${scenario.actual} ~ ${scenario.actual}` : '없음'
      await expect(summary.locator('dd')).toHaveText([
        `${scenario.start} ~ ${scenario.end}`,
        ...(scenario.action === 'return' ? [actual] : []),
        `${scenario.days}일`,
        '2026-12-10',
        scenario.after,
      ])
      await expect(dialog).not.toContainText(member.name)
      await expect(dialog.getByText('보존되는 기록', { exact: true })).toHaveCount(0)
      const reasonInput = dialog.getByRole('textbox', { name: '취소·복귀 사유(선택)', exact: true })
      const confirmation = dialog.getByRole('checkbox')
      await reasonInput.fill(reason)
      await confirmation.check()
      await footerClose(dialog, scenario.action).click()
      await page
        .getByRole('button', { name: '휴회 취소 2026-11-20 ~ 2026-11-22', exact: true })
        .click()
      await expect(otherDialog.getByRole('textbox')).toHaveValue('')
      await expect(otherDialog.getByRole('checkbox')).not.toBeChecked()
      await footerClose(otherDialog, 'cancel').click()
      await opener.click()
      await expect(reasonInput).toHaveValue('')
      await expect(confirmation).not.toBeChecked()
      await reasonInput.fill(reason)
      await confirmation.check()
      for (const close of ['취소', 'Escape', '닫기'] as const) {
        if (close === 'Escape') await page.keyboard.press('Escape')
        if (close !== 'Escape')
          await (
            close === '닫기'
              ? dialog.getByRole('button', { name: '닫기', exact: true }).first()
              : footerClose(dialog, scenario.action)
          ).click()
        await expect(dialog).toHaveCount(0)
        await expect(opener).toBeFocused()
        expect(postRequests).toHaveLength(0)
        await opener.click()
        await expect(reasonInput).toHaveValue('')
        await expect(confirmation).not.toBeChecked()
        await reasonInput.fill(reason)
        await confirmation.check()
      }
      await footerClose(dialog, scenario.action).click()
      await openMembershipHistory(page, '결제 이력')
      await openMembershipHistory(page, '휴회 이력')
      await opener.click()
      await expect(reasonInput).toHaveValue('')
      await expect(confirmation).not.toBeChecked()
      await reasonInput.fill(reason)
      await confirmation.check()
      for (const width of [320, 390, 1280]) {
        await page.setViewportSize({ width, height: 844 })
        expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
          true,
        )
        await page.screenshot({ path: testInfo.outputPath(`pause-dialog-${width}.png`) })
        const save = dialog.getByRole('button', { name: '저장', exact: true })
        await save.scrollIntoViewIfNeeded()
        const bounds = await save.boundingBox()
        expect(bounds && bounds.y >= 0 && bounds.y + bounds.height <= 844).toBe(true)
        await page.screenshot({ path: testInfo.outputPath(`pause-actions-${width}.png`) })
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
        ).toBe(true)
      }
      await page.keyboard.press('Tab')
      await expect(dialog.locator(':focus')).toHaveCount(1)
      await page.keyboard.press('Shift+Tab')
      await expect(dialog.locator(':focus')).toHaveCount(1)
      await page.setViewportSize({ width: 320, height: 844 })
      await dialog.getByRole('button', { name: '저장', exact: true }).click()
      await expect.poll(() => requests.length).toBe(1)
      expect(requests[0]?.url).toMatch(
        new RegExp(`/pauses/${scenario.pauseId}/${scenario.action}$`),
      )
      const confirmRetry = adminSaveRetryDialog(page)
      const retry = confirmRetry.getByRole('button', { name: '같은 요청 다시 보내기' })
      const closeButton = dialog.getByRole('button', { name: '닫기', exact: true }).first()
      const cancelButton = footerClose(dialog, scenario.action)
      await expect(closeButton).toBeDisabled()
      await expect(cancelButton).toBeDisabled()
      await expect(reasonInput).toBeDisabled()
      await expect(confirmation).toBeDisabled()
      await expect(dialog.getByRole('button', { name: '저장', exact: true })).toBeDisabled()
      await expect(confirmRetry).toHaveCount(0)
      await expect(summary).toBeFocused()
      await page.keyboard.press('Tab')
      await expect(summary).toBeFocused()
      await page.keyboard.press('Shift+Tab')
      await expect(summary).toBeFocused()
      expect(postRequests).toHaveLength(1)
      await page.keyboard.press('Escape')
      await expect(dialog).toBeVisible()
      releaseFirstRequest?.()
      await expect(adminSaveRetryDialog(page)).toBeVisible()
      expect(postRequests).toHaveLength(1)
      expect(requests[0]?.key).toBeTruthy()
      await expect(reasonInput).toBeDisabled()
      await expect(confirmation).toBeDisabled()
      await expect(confirmation).toBeChecked()
      await page.keyboard.press('Escape')
      await expect(dialog).toBeVisible()
      await expect(closeButton).toBeDisabled()
      await expect(cancelButton).toBeDisabled()
      await expect(confirmRetry.getByRole('heading')).toBeFocused()
      await page.keyboard.press('Enter')
      await page.mouse.click(2, 2)
      expect(postRequests).toHaveLength(1)
      await page.keyboard.press('Tab')
      await expect(retry).toBeFocused()
      await page.keyboard.press('Shift+Tab')
      await expect(retry).toBeFocused()
      await retry.scrollIntoViewIfNeeded()
      const retryBounds = await retry.boundingBox()
      expect(retryBounds && retryBounds.y >= 0 && retryBounds.y + retryBounds.height <= 844).toBe(
        true,
      )
      await page.screenshot({ path: testInfo.outputPath('pause-uncertain-320.png') })
      await retry.press('Enter')
      await expect.poll(() => requests.length).toBe(2)
      expect(postRequests).toHaveLength(2)
      expect(requests[1]).toEqual(requests[0])
      await expectMemberPeriodEnd(page, scenario.after)
      await expect(dialog).toHaveCount(0)
      if (scenario.action === 'cancel') {
        const historyError = historyPanel.getByRole('alert')
        await expect(historyError).toBeVisible()
        await expect(historyError.getByRole('heading', { name: '휴회 이력' })).toBeFocused()
        failHistory = false
        await historyPanel.getByRole('button', { name: '이력 다시 조회' }).click()
      }
      await expect(historyPanel.getByText('원신청 사유')).toBeVisible()
      if (scenario.action === 'return') {
        const savedPauseReason =
          scenario.pauseId === sameDatesPauseId ? '동일 날짜의 다른 휴회' : '원신청 사유'
        await expect(
          pauseTable
            .getByRole('row')
            .filter({ hasText: savedPauseReason })
            .getByText('조기 복귀', { exact: true }),
        ).toBeVisible()
      }
      await expect(pauseHeading).toBeFocused()
      expect(requests).toHaveLength(2)
      await page.reload()
      await expectMemberPeriodEnd(page, scenario.after)
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      ).toBe(true)
    })
  }
})

for (const scenario of [
  {
    name: '추가 구매',
    registered: 1,
    current: 2,
    start: '2026-11-10',
    end: '2026-11-12',
    period: 'synthetic-restriction-period',
    notice: '변경할 수 없습니다.',
  },
  {
    name: '과거 표식 없음',
    registered: null,
    current: 1,
    start: '2026-11-10',
    end: '2026-11-12',
    period: 'synthetic-restriction-period',
    notice: '변경할 수 없습니다.',
  },
  {
    name: '종료 후 휴회',
    registered: 1,
    current: 1,
    start: '2026-10-01',
    end: '2026-10-03',
    period: 'synthetic-restriction-period',
    notice: '현재 상태에서는 취소·복귀할 수 없습니다.',
  },
  {
    name: '이전 기간 휴회',
    registered: 1,
    current: 1,
    start: '2026-09-01',
    end: '2026-09-03',
    period: 'synthetic-previous-period',
    notice: undefined,
  },
] as const) {
  test(`휴회 이력의 ${scenario.name} 상태에서는 변경 제한을 안내한다`, async ({ page }) => {
    await mockSession(page)
    const profile: ManagedMember = {
      ...member,
      currentPeriodVersion: 1,
      status: 'active',
      membership: {
        id: 'synthetic-restriction-period',
        productName: '가상 원구매',
        startDate: '2026-10-01',
        endDate: '2026-12-10',
        status: 'active',
        pauses:
          scenario.period === 'synthetic-restriction-period'
            ? [{ startDate: scenario.start, endDate: scenario.end }]
            : [],
      },
    }
    const history: MemberHistory = {
      branchId: member.branchId,
      memberId: member.id,
      periods: [],
      purchases: [],
      payments: [],
      refunds: [],
      changes: [],
      pauses: [
        {
          id: 'synthetic-restriction-pause',
          periodId: scenario.period,
          requestedStartDate: scenario.start,
          requestedEndDate: scenario.end,
          actualStartDate: scenario.start,
          actualEndDate: scenario.end,
          grantedDays: 3,
          recoveredDays: 0,
          status: 'registered',
          reason: '원신청',
          registeredPurchaseCount: scenario.registered,
          currentPurchaseCount: scenario.current,
          recordedBy: '가상 관리자',
          recordedById: 'synthetic-admin',
          recordedAt: '2026-10-07T00:00:00.000Z',
          resolvedBy: null,
          resolvedById: null,
          resolvedAt: null,
        },
      ],
    }
    await page.route(
      '**/api/admin/dojos/rouge-suwon/members/synthetic-registered-member',
      (route) =>
        route.fulfill({
          json: {
            branchId: member.branchId,
            member: profile,
            today: directory.today,
            environment: 'test',
          },
        }),
    )
    await page.route('**/members/synthetic-registered-member/history', (route) =>
      route.fulfill({ json: history }),
    )
    await page.goto('/admin/suwon/members/synthetic-registered-member')
    await openMembershipHistory(page, '휴회 이력')
    const historyPanel = page.getByRole('region', { name: '회원권 이력', exact: true })
    const row = historyPanel
      .getByRole('table', { name: '휴회 이력', exact: true })
      .getByRole('row')
      .filter({ hasText: `${scenario.start} ~ ${scenario.end}` })
    await expect(row).toBeVisible()
    await expect(row).toContainText('원신청')
    if (scenario.notice) {
      const notice = historyPanel.getByText(scenario.notice, { exact: false })
      await expect(notice).toBeVisible()
      expect(
        await notice.evaluate((message) => {
          const table = message.closest('[role=tabpanel]')?.querySelector('table')
          return Boolean(
            table && table.compareDocumentPosition(message) & Node.DOCUMENT_POSITION_FOLLOWING,
          )
        }),
      ).toBe(true)
    }
    await expect(
      historyPanel.getByRole('button', { name: /휴회 취소|휴회 조기 복귀/ }),
    ).toHaveCount(0)
    await expect(page.getByRole('dialog', { name: /휴회 취소|휴회 조기 복귀/ })).toHaveCount(0)
    await openMembershipActions(page)
    await expect(page.getByRole('button', { name: '이용기간 변경', exact: true })).toBeVisible()
  })
}

for (const scenario of [
  { name: '추가 구매', today: directory.today, purchases: 2, button: undefined },
  {
    name: '서버 날짜 변경',
    today: '2026-11-10',
    purchases: 1,
    button: '휴회 조기 복귀 2026-11-10 ~ 2026-11-12',
  },
  {
    name: '버전 변경',
    today: directory.today,
    purchases: 1,
    button: '휴회 취소 2026-11-10 ~ 2026-11-12',
  },
] as const) {
  test(`휴회 취소 ${scenario.name} 충돌은 성공으로 표시하지 않고 최신 상태를 다시 확인한다`, async ({
    page,
  }) => {
    await mockSession(page)
    let serverToday = directory.today
    let current: ManagedMember = {
      ...member,
      currentPeriodVersion: 1,
      status: 'active',
      membership: {
        id: 'synthetic-conflict-period',
        productName: '가상 원구매',
        startDate: '2026-10-01',
        endDate: '2026-12-03',
        status: 'active',
        pauses: [{ startDate: '2026-11-10', endDate: '2026-11-12' }],
      },
    }
    let history: MemberHistory = {
      branchId: member.branchId,
      memberId: member.id,
      periods: [],
      purchases: [],
      payments: [],
      refunds: [],
      changes: [],
      pauses: [
        {
          id: 'synthetic-conflict-pause',
          periodId: 'synthetic-conflict-period',
          requestedStartDate: '2026-11-10',
          requestedEndDate: '2026-11-12',
          actualStartDate: '2026-11-10',
          actualEndDate: '2026-11-12',
          grantedDays: 3,
          recoveredDays: 0,
          status: 'registered',
          reason: '원신청',
          registeredPurchaseCount: 1,
          currentPurchaseCount: 1,
          recordedBy: '가상 관리자',
          recordedById: 'synthetic-admin',
          recordedAt: '2026-10-07T00:00:00.000Z',
          resolvedBy: null,
          resolvedById: null,
          resolvedAt: null,
        },
      ],
    }
    await page.route(
      '**/api/admin/dojos/rouge-suwon/members/synthetic-registered-member',
      (route) =>
        route.fulfill({
          json: {
            branchId: member.branchId,
            member: current,
            today: serverToday,
            environment: 'test',
          },
        }),
    )
    await page.route('**/members/synthetic-registered-member/history', (route) =>
      route.fulfill({ json: history }),
    )
    await page.route(
      '**/members/synthetic-registered-member/pauses/synthetic-conflict-pause/cancel',
      (route) => {
        expect(route.request().postDataJSON()).toEqual({
          memberVersion: 1,
          periodId: 'synthetic-conflict-period',
          periodVersion: 1,
          expectedToday: directory.today,
          reason: '',
        })
        serverToday = scenario.today
        current = {
          ...current,
          version: scenario.name === '서버 날짜 변경' ? 1 : 2,
          currentPeriodVersion: scenario.name === '서버 날짜 변경' ? 1 : 2,
          status: scenario.name === '서버 날짜 변경' ? 'paused' : 'active',
        }
        history = {
          ...history,
          pauses: history.pauses.map((pause) => ({
            ...pause,
            currentPurchaseCount: scenario.purchases,
          })),
        }
        return route.fulfill({ status: 409, json: { code: 'CONFLICT' } })
      },
    )
    await page.goto('/admin/suwon/members/synthetic-registered-member')
    await openMembershipHistory(page, '휴회 이력')
    await page
      .getByRole('button', { name: '휴회 취소 2026-11-10 ~ 2026-11-12', exact: true })
      .click()
    const form = page.getByRole('dialog', { name: '휴회 취소', exact: true })
    await form.getByRole('checkbox').check()
    await form.getByRole('button', { name: '저장', exact: true }).click()
    const warning = page.getByRole('alertdialog', { name: '이번 변경은 저장되지 않았어요.' })
    if (scenario.name === '서버 날짜 변경') {
      await expect(form.getByRole('alert')).toContainText('최신')
      await expect(warning).toHaveCount(0)
    }
    if (scenario.name !== '서버 날짜 변경') {
      await warning.getByRole('button', { name: '최신 정보 확인', exact: true }).click()
      await expect(form.getByRole('alert')).toHaveCount(0)
    }
    await expect(form.getByLabel('취소·복귀 사유(선택)', { exact: true })).toBeEnabled()
    await page.reload()
    await openMembershipHistory(page, '휴회 이력')
    if (scenario.button) {
      await expect(page.getByRole('button', { name: scenario.button, exact: true })).toBeVisible()
      return
    }
    await expect(
      page.getByText('변경할 수 없습니다. 휴회가 끝난 뒤 가능한 처리를 다시 확인해 주세요.', {
        exact: false,
      }),
    ).toBeVisible()
    await expect(
      page.getByRole('button', { name: '휴회 취소 2026-11-10 ~ 2026-11-12', exact: true }),
    ).toHaveCount(0)
  })
}

for (const scenario of ['권한 회수', '회원 전환'] as const) {
  test(`휴회 처리 중 ${scenario}은 열린 창과 보호 초안을 제거한다`, async ({ page }) => {
    await mockSession(page)
    let denied = false
    let writes = 0
    let releaseResponse: (() => void) | undefined
    let markHandled: (() => void) | undefined
    const responseHandled = new Promise<void>((resolve) => {
      markHandled = resolve
    })
    const pendingResponse = new Promise<void>((resolve) => {
      releaseResponse = resolve
    })
    await page.route('**/api/admin/me', (route) => {
      if (denied) return route.fulfill({ status: 403, json: { code: 'ADMIN_DISABLED' } })
      return route.fallback()
    })
    const profile: ManagedMember = {
      ...member,
      currentPeriodVersion: 1,
      status: 'active',
      membership: {
        id: 'synthetic-private-period',
        productName: '가상 원구매',
        startDate: '2026-10-01',
        endDate: '2026-12-03',
        status: 'active',
        pauses: [{ startDate: '2026-11-10', endDate: '2026-11-12' }],
      },
    }
    const history: MemberHistory = {
      branchId: member.branchId,
      memberId: member.id,
      periods: [],
      purchases: [],
      payments: [],
      refunds: [],
      changes: [],
      pauses: [
        {
          id: 'synthetic-private-pause',
          periodId: 'synthetic-private-period',
          requestedStartDate: '2026-11-10',
          requestedEndDate: '2026-11-12',
          actualStartDate: '2026-11-10',
          actualEndDate: '2026-11-12',
          grantedDays: 3,
          recoveredDays: 0,
          status: 'registered',
          reason: '보호 원사유',
          registeredPurchaseCount: 1,
          currentPurchaseCount: 1,
          recordedBy: '가상 관리자',
          recordedById: 'synthetic-admin',
          recordedAt: '2026-10-07T00:00:00.000Z',
          resolvedBy: null,
          resolvedById: null,
          resolvedAt: null,
        },
      ],
    }
    await page.route(
      '**/api/admin/dojos/rouge-suwon/members/synthetic-registered-member',
      (route) =>
        route.fulfill({
          json: {
            branchId: member.branchId,
            member: profile,
            today: directory.today,
            environment: 'test',
          },
        }),
    )
    await page.route('**/members/synthetic-registered-member/history', (route) =>
      route.fulfill({ json: history }),
    )
    const nextMember = { ...member, id: 'synthetic-next-member', name: '가상 다른 회원' }
    await page.route('**/api/admin/dojos/rouge-suwon/members/synthetic-next-member', (route) =>
      route.fulfill({
        json: {
          branchId: member.branchId,
          member: nextMember,
          today: directory.today,
          environment: 'test',
        },
      }),
    )
    await page.route('**/members/synthetic-next-member/history', (route) =>
      route.fulfill({ json: { ...history, memberId: nextMember.id, pauses: [] } }),
    )
    await page.route(
      '**/members/synthetic-registered-member/pauses/synthetic-private-pause/cancel',
      async (route) => {
        writes += 1
        if (scenario === '회원 전환') {
          await pendingResponse
          await route
            .fulfill({ json: { branchId: member.branchId, targetId: member.id, version: 2 } })
            .catch(() => undefined)
          markHandled?.()
          return
        }
        denied = true
        await route.fulfill({ status: 403, json: { code: 'FORBIDDEN' } })
      },
    )
    await page.goto('/admin/suwon/members/synthetic-registered-member')
    await openMembershipHistory(page, '휴회 이력')
    await page
      .getByRole('button', { name: '휴회 취소 2026-11-10 ~ 2026-11-12', exact: true })
      .click()
    const dialog = page.getByRole('dialog', { name: '휴회 취소', exact: true })
    await dialog.getByRole('textbox').fill('보호 초안')
    await dialog.getByRole('checkbox').check()
    await dialog.getByRole('button', { name: '저장', exact: true }).click()
    await expect.poll(() => writes).toBe(1)
    if (scenario === '회원 전환') {
      await page.evaluate(() => {
        document.documentElement.dataset.pauseNavigation = 'same-document'
        window.history.pushState(null, '', '/admin/suwon/members/synthetic-next-member')
        window.dispatchEvent(new PopStateEvent('popstate'))
      })
      await expect(page.getByRole('heading', { name: '가상 다른 회원', exact: true })).toBeVisible()
      expect(await page.locator('html').getAttribute('data-pause-navigation')).toBe('same-document')
      releaseResponse?.()
      await responseHandled
      await expect(page.getByRole('heading', { name: '가상 다른 회원', exact: true })).toBeVisible()
    }
    await expect(
      page.getByRole('dialog', { name: '휴회 취소', exact: true, includeHidden: true }),
    ).toHaveCount(0)
    await expect(page.getByText('보호 원사유')).toHaveCount(0)
    expect(
      await page
        .locator('input')
        .evaluateAll((inputs) =>
          inputs.some((input) => input instanceof HTMLInputElement && input.value === '보호 초안'),
        ),
    ).toBe(false)
    expect(writes).toBe(1)
  })
}

test('기기 등록의 불명확한 응답은 같은 키로 재확인하고 해제 이력을 보존한다', async ({ page }) => {
  await mockSession(page)
  await page.route('**/products', (route) =>
    route.fulfill({
      json: {
        branchId: member.branchId,
        products: [],
      },
    }),
  )
  let devices: import('../../src/domain/kioskDevice.ts').KioskDevice[] = []
  let firstKey = ''
  let attempts = 0
  await page.route('**/kiosk-devices', (route) =>
    route.fulfill({
      json: {
        branchId: member.branchId,
        devices,
        deviceStates: deviceStates(devices),
        persistenceEnabled: true,
      },
    }),
  )
  await page.route('**/dojos/rouge-suwon/kiosk-devices', async (route) => {
    if (route.request().method() === 'GET') return route.fallback()
    const request = route.request()
    expect(request.postDataJSON()).toEqual({ name: '입구 태블릿' })
    const key = request.headers()['idempotency-key'] ?? ''
    expect(key).not.toBe('')
    attempts += 1
    if (attempts === 1) {
      firstKey = key
      await route.fulfill({ status: 503, json: { code: 'DATABASE_UNAVAILABLE' } })
      return
    }
    expect(key).toBe(firstKey)
    devices = [
      {
        id: 'synthetic-device',
        branchId: member.branchId,
        name: '입구 태블릿',
        version: 1,
        createdAt: '2026-10-07T00:00:00.000Z',
        lastUsedAt: null,
        revokedAt: null,
        credentialExpiresAt: null,
      },
    ]
    await route.fulfill({
      status: 201,
      json: { branchId: member.branchId, targetId: 'synthetic-device', version: 1 },
    })
  })
  const revokeRequests: { key?: string; body: string | null }[] = []
  await page.route('**/kiosk-devices/synthetic-device', (route) => {
    revokeRequests.push({
      key: route.request().headers()['idempotency-key'],
      body: route.request().postData(),
    })
    expect(route.request().method()).toBe('DELETE')
    expect(route.request().postDataJSON()).toEqual({ version: 1 })
    if (revokeRequests.length === 1) {
      devices = devices.map((device) => ({
        ...device,
        version: device.version + 1,
        revokedAt: '2026-10-07T01:00:00.000Z',
      }))
      return route.abort()
    }
    return route.fulfill({
      json: { branchId: member.branchId, targetId: 'synthetic-device', version: 2 },
    })
  })
  await page.goto('/admin/suwon/settings')
  await page.getByRole('tab', { name: '출석 태블릿', exact: true }).click()
  const panel = page.getByRole('region', { name: '출석 태블릿 관리' })
  await panel.getByRole('button', { name: '태블릿 등록', exact: true }).click()
  const registration = page.getByRole('dialog', { name: '태블릿 등록', exact: true })
  await expectDialogActions(page, registration, false)
  await panel.getByLabel('기기 이름', { exact: true }).fill('입구 태블릿')
  await panel.getByRole('checkbox').check()
  await registration.getByRole('button', { name: '저장', exact: true }).click()
  await expect(panel.getByLabel('기기 이름', { exact: true })).toBeDisabled()
  await adminSaveRetryDialog(page)
    .getByRole('button', { name: '같은 요청 다시 보내기', exact: true })
    .click()
  await panel.getByRole('button', { name: '입구 태블릿 해제' }).click()
  const revocation = page.getByRole('alertdialog', { name: '입구 태블릿 해제', exact: true })
  await revocation.getByRole('checkbox').check()
  await revocation.getByRole('button', { name: '해제 확정' }).click()
  await adminSaveRetryDialog(page)
    .getByRole('button', { name: '같은 요청 다시 보내기', exact: true })
    .click()
  await expect(revocation).toHaveCount(0)
  expect(revokeRequests).toHaveLength(2)
  expect(revokeRequests[0].key).toBeTruthy()
  expect(revokeRequests[1]).toEqual(revokeRequests[0])
  expect(devices[0].version).toBe(2)
  await expect(panel.getByText('해제됨', { exact: true })).toBeVisible()
  await page.reload()
  await page.getByRole('tab', { name: '출석 태블릿', exact: true }).click()
  await expect(panel.getByText('해제됨', { exact: true })).toBeVisible()
})

test('연결 코드 발급의 미확정 응답은 같은 원문·키로 확인하고 태블릿 연결 뒤 입력 원문을 지운다', async ({
  page,
}) => {
  await mockSession(page)
  await page.route('**/products', (route) =>
    route.fulfill({
      json: {
        branchId: member.branchId,
        products: [],
      },
    }),
  )
  const device = {
    id: 'credential-device',
    branchId: member.branchId,
    name: '연결 태블릿',
    version: 1,
    createdAt: '2026-10-07T00:00:00.000Z',
    lastUsedAt: null,
    revokedAt: null,
    credentialExpiresAt: null,
  }
  await page.route('**/kiosk-devices', (route) =>
    route.fulfill({
      json: {
        branchId: member.branchId,
        devices: [device],
        deviceStates: deviceStates([device]),
        persistenceEnabled: true,
      },
    }),
  )
  let issued = ''
  let firstKey = ''
  let attempts = 0
  await page.route('**/kiosk-devices/credential-device/credentials', async (route) => {
    const request = route.request()
    const payload: unknown = request.postDataJSON()
    expect(payload).toMatchObject({
      version: 1,
      credential: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
    })
    const token = parseDeviceCredential(payload).credential
    const key = request.headers()['idempotency-key'] ?? ''
    expect(key).not.toBe('')
    attempts += 1
    if (attempts === 1) {
      issued = String(token)
      firstKey = key
      await route.fulfill({ status: 503, json: { code: 'DATABASE_UNAVAILABLE' } })
      return
    }
    expect(token).toBe(issued)
    expect(key).toBe(firstKey)
    await route.fulfill({ json: { branchId: member.branchId, targetId: device.id, version: 2 } })
  })
  await page.goto('/admin/suwon/settings')
  await page.getByRole('tab', { name: '출석 태블릿', exact: true }).click()
  await page.getByRole('button', { name: '연결 태블릿 연결 코드 발급' }).click()
  const form = page.getByRole('form', { name: '기기 자격 증명 발급' })
  await form.getByRole('checkbox').check()
  const storageBeforeIssue = await captureAdminStorage(page)
  await form.getByRole('button', { name: '연결 코드 발급 확정' }).click()
  await expect(form.getByRole('checkbox')).toBeDisabled()
  await expect(adminSaveRetryDialog(page)).toBeVisible()
  await expectStorageUnchanged(page, storageBeforeIssue, issued, firstKey)
  const probeBeforeFocus = await page.evaluate(() =>
    localStorage.getItem('bjj.admin.logout.storage-probe'),
  )
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem('bjj.admin.logout.storage-probe')))
    .not.toBe(probeBeforeFocus)
  await expect(
    adminSaveRetryDialog(page).getByRole('button', { name: '같은 요청 다시 보내기', exact: true }),
  ).toBeEnabled()
  await expectStorageUnchanged(page, storageBeforeIssue, issued, firstKey)
  await adminSaveRetryDialog(page)
    .getByRole('button', { name: '같은 요청 다시 보내기', exact: true })
    .click()
  await expect(page.getByRole('textbox', { name: '태블릿 연결 코드', exact: true })).toHaveValue(
    issued,
  )
  await expectStorageUnchanged(page, storageBeforeIssue, issued, firstKey)
  await page.route('**/api/kiosk/session?branchId=*', async (route) => {
    if (route.request().method() === 'GET') {
      await route.fulfill({ status: 401, json: { code: 'DEVICE_UNAUTHORIZED' } })
      return
    }
    expect(route.request().postDataJSON()).toEqual({ credential: issued })
    await route.fulfill({
      json: {
        id: device.id,
        branchId: member.branchId,
        name: device.name,
        version: 2,
        expiresAt: '2027-01-05T00:00:00.000Z',
      },
    })
  })
  await page.goto('/kiosk/suwon')
  await page.getByLabel('태블릿 연결 코드', { exact: true }).fill(issued)
  await page.getByRole('button', { name: '기기 연결', exact: true }).click()
  await expect(page.getByRole('heading', { name: '출석 · 회원권 확인', exact: true })).toBeVisible()
  await expect(page.getByRole('region', { name: '등록 기기 회원 조회' })).toBeVisible()
  await expect(page.getByText('기기 인증을 확인했습니다', { exact: false })).toHaveCount(0)
  await expect(page.getByLabel('태블릿 연결 코드', { exact: true })).toHaveCount(0)
  await expect(
    page.getByText('수원점 · 휴대폰 번호 뒤 4자리를 입력해주세요.', { exact: true }),
  ).toBeVisible()
})

test('태블릿 지점 불일치와 해제 후 회원 확인은 회원 조회로 이어지지 않는다', async ({ page }) => {
  await mockSession(page)
  let revoked = false
  const requests: string[] = []
  await page.route('**/api/kiosk/session?branchId=*', async (route) => {
    requests.push(route.request().url())
    if (revoked || route.request().url().endsWith('rouge-gwangju')) {
      await route.fulfill({ status: 401, json: { code: 'DEVICE_UNAUTHORIZED' } })
      return
    }
    await route.fulfill({
      json: {
        id: 'device',
        branchId: member.branchId,
        name: '출석 태블릿',
        version: 2,
        expiresAt: '2027-01-05T00:00:00.000Z',
      },
    })
  })
  await observeKioskSounds(page)
  await page.route('**/api/kiosk/member-lookups?branchId=*', (route) => {
    expect(revoked).toBe(true)
    expect(route.request().method()).toBe('POST')
    expect(route.request().postDataJSON()).toEqual({ lastFour: '1001' })
    return route.fulfill({ status: 401, json: { code: 'DEVICE_UNAUTHORIZED' } })
  })
  await page.goto('/kiosk/suwon')
  await expect(page.getByRole('heading', { name: '출석 · 회원권 확인', exact: true })).toBeVisible()
  await expect(page.getByRole('region', { name: '등록 기기 회원 조회' })).toBeVisible()
  await expect(page.getByText('기기 인증을 확인했습니다', { exact: false })).toHaveCount(0)
  await expect(
    page.getByRole('button', { name: '현재 기기 권한 다시 확인', exact: true }),
  ).toHaveCount(0)
  revoked = true
  for (const digit of '1001')
    await page.getByRole('button', { name: `숫자 ${digit}`, exact: true }).click()
  await page.getByRole('button', { name: '회원 확인', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText('기기 연결이 해제됐거나 만료')
  await expect(page.getByText('기기 인증을 확인했습니다', { exact: false })).toHaveCount(0)
  await expect(page.getByRole('region', { name: '등록 기기 회원 조회' })).toHaveCount(0)
  await expect(page.getByLabel('태블릿 연결 코드', { exact: true })).toBeVisible()
  await page.goto('/kiosk/gwangju')
  await expect(page.locator('#kiosk-connection-notice')).toHaveAttribute('data-notice-tone', 'info')
  await expect(page.getByLabel('태블릿 연결 코드', { exact: true })).toHaveAccessibleDescription(
    '관리자가 발급한 이 지점의 연결 코드를 입력해주세요.',
  )
  await expect(page.getByRole('alert')).toHaveCount(0)
  expect(requests.some((url) => url.endsWith('rouge-gwangju'))).toBe(true)
  await page.setViewportSize({ width: 390, height: 844 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  )
})

const history201PeriodDate = (id: string) =>
  new Date(Date.UTC(2026, 0, 1 + Number(id))).toISOString().slice(0, 10)

async function mockMemberHistory201(page: Page) {
  await mockMemberDetail(page)
  const recording = {
    recordedBy: '가상 처리자',
    recordedById: 'synthetic-admin',
    recordedAt: '2026-10-07T00:00:00.000Z',
  }
  const indices = Array.from({ length: 201 }, (_, index) => String(index).padStart(3, '0'))
  const history: MemberHistory = {
    branchId: member.branchId,
    memberId: member.id,
    periods: indices.map((id) => ({
      id: `period-${id}`,
      startDate: history201PeriodDate(id),
      endDate: history201PeriodDate(id),
      status: 'active',
    })),
    purchases: indices.map((id) => ({
      id: `purchase-${id}`,
      periodId: `period-${id}`,
      productName: `상품 ${id}`,
      durationMonths: 1,
      calculatedStartDate: '2026-10-01',
      calculatedEndDate: '2026-10-31',
      salesTerms: '가상 조건',
      salesTermsSnapshotJson: JSON.stringify({
        version: 'v1',
        description: '가상 조건',
        startDayIncluded: true,
        weekendHolidayAutoExtension: false,
        minimumDaysGuaranteed: false,
      }),
      purchasedAt: recording.recordedAt,
      ...recording,
    })),
    payments: indices.map((id) => ({
      id: `payment-${id}`,
      purchaseId: `purchase-${id}`,
      method: 'cash',
      paidAt: recording.recordedAt,
      note: `메모 ${id}`,
      ...recording,
    })),
    refunds: indices.map((id) => ({
      id: `refund-${id}`,
      periodId: `period-${id}`,
      refundDate: '2026-10-07',
      reason: `환불 ${id}`,
      ...recording,
    })),
    pauses: indices.map((id) => ({
      id: `pause-${id}`,
      periodId: `period-${id}`,
      requestedStartDate: '2026-10-02',
      requestedEndDate: '2026-10-02',
      actualStartDate: null,
      actualEndDate: null,
      grantedDays: 1,
      recoveredDays: 1,
      status: 'cancelled',
      reason: `휴회 ${id}`,
      resolvedBy: recording.recordedBy,
      resolvedById: recording.recordedById,
      resolvedAt: recording.recordedAt,
      ...recording,
    })),
    changes: indices.map((id) => ({
      id: `period-change-${id}`,
      periodId: `period-${id}`,
      kind: 'adjustment',
      beforeStartDate: '2026-10-01',
      beforeEndDate: '2026-10-31',
      afterStartDate: '2026-10-01',
      afterEndDate: '2026-10-31',
      beforeStatus: 'active',
      afterStatus: 'active',
      durationMonths: null,
      daysDelta: 0,
      reason: `변경 ${id}`,
      createdAt: recording.recordedAt,
      ...recording,
    })),
  }
  const entries = indices.map((id) => ({
    id: `audit-${id}`,
    operation: 'member_edit',
    beforeJson: JSON.stringify({ name: `이전 ${id}` }),
    afterJson: JSON.stringify({ name: `이후 ${id}` }),
    recordedBy: recording.recordedBy,
    recordedAt: recording.recordedAt,
  }))
  const queries: string[] = []
  const historyRequests: string[] = []
  await page.route(`**/members/${member.id}/history`, (route) => {
    if (route.request().method() === 'GET') historyRequests.push(route.request().url())
    queries.push(new URL(route.request().url()).search)
    return route.fulfill({ json: history })
  })
  await page.route(`**/members/${member.id}/changes`, (route) => {
    queries.push(new URL(route.request().url()).search)
    return route.fulfill({ json: { branchId: member.branchId, memberId: member.id, entries } })
  })
  await page.goto(`/admin/suwon/members/${member.id}`)
  await openMembershipHistory(page)
  return { indices, queries, historyRequests }
}

const history201Checks = [
  { title: '구매 이력', value: (id: string) => `상품 ${id}` },
  { title: '결제 이력', value: (id: string) => `메모 ${id}` },
  {
    title: '이용기간 이력',
    value: history201PeriodDate,
  },
  { title: '휴회 이력', value: (id: string) => `휴회 ${id}` },
  { title: '환불 이력', value: (id: string) => `환불 ${id}` },
  { title: '기간 변경 이력', value: (id: string) => `변경 ${id}` },
]

test('회원 상세는 큰 화면에서 짧은 이력과 빈 이력에 세로 스크롤을 만들지 않는다', async ({
  page,
}) => {
  await mockMemberDetail(page)
  await page.goto('/admin/suwon/members/' + member.id)
  const memberHeading = page.getByRole('heading', { name: member.name, exact: true })
  const tabs = page.getByRole('tablist', { name: '회원권 이력 종류', exact: true })
  for (const viewport of [
    { width: 1440, height: 900 },
    { width: 1920, height: 930 },
  ]) {
    await page.setViewportSize(viewport)
    for (const tabName of ['구매 이력', '휴회 이력']) {
      await tabs.getByRole('tab', { name: tabName, exact: true }).click()
      await expect(memberHeading).toBeInViewport()
      const panel = page.getByRole('tabpanel', { name: tabName, exact: true })
      await expect(panel).toBeInViewport()
      expect(
        await panel.evaluate((element) => element.scrollHeight - element.clientHeight),
      ).toBeLessThanOrEqual(1)
      expect(
        await page.evaluate(() => document.documentElement.scrollHeight - innerHeight),
      ).toBeLessThanOrEqual(1)
    }
  }
})

for (const [index, check] of history201Checks.entries()) {
  test(`회원 상세 전체 이력 201건: ${check.title}을 끝까지 표시한다`, async ({
    page,
  }, testInfo) => {
    const { indices } = await mockMemberHistory201(page)
    await openMembershipHistory(page, check.title)
    const rows = page.getByRole('table', { name: check.title, exact: true }).locator('tbody tr')
    await expect(rows).toHaveCount(201)
    const text = await rows.allTextContents()
    expect(text).toEqual(indices.map((id) => expect.stringContaining(check.value(id))))
    if (check.title === '이용기간 이력') {
      const dates = indices.map(history201PeriodDate)
      for (const column of [2, 3]) {
        await expect(rows.locator(`td:nth-child(${column})`)).toHaveText(dates)
      }
    }
    await page.setViewportSize({ width: 1440, height: 900 })
    const last = rows.last()
    await verifyAdminListScroll(page, 'member-history', last, 'list')
    await expect(page.getByRole('heading', { name: member.name, exact: true })).toBeInViewport()
    expect(
      await page.evaluate(() => document.documentElement.scrollHeight - innerHeight),
    ).toBeLessThanOrEqual(1)
    await page.screenshot({ path: testInfo.outputPath(`history-${index}-last.png`) })
  })
}

test('회원 상세 전체 이력 201건: 이력 탭 왕복은 추가 history GET을 보내지 않는다', async ({
  page,
}) => {
  const { historyRequests } = await mockMemberHistory201(page)
  const initialHistoryRequests = historyRequests.length
  expect(initialHistoryRequests).toBeGreaterThan(0)
  for (const check of history201Checks) {
    await openMembershipHistory(page, check.title)
  }
  await openMembershipHistory(page, history201Checks[0].title)
  expect(historyRequests).toHaveLength(initialHistoryRequests)
})

test('회원 상세 전체 이력 201건: 깊은 스크롤 뒤 가로 화면의 두 탭을 키보드로 이동한다', async ({
  page,
}, testInfo) => {
  await mockMemberHistory201(page)
  await openMembershipHistory(page, '기간 변경 이력')
  const last = page
    .getByRole('table', { name: '기간 변경 이력', exact: true })
    .locator('tbody tr')
    .last()
  await last.scrollIntoViewIfNeeded()
  await expect(last).toBeInViewport()
  await page.setViewportSize({ width: 844, height: 390 })
  const mainTabs = page.getByRole('tablist', { name: '회원 상세 보기', exact: true })
  const firstMain = mainTabs.getByRole('tab', { name: '회원권', exact: true })
  const lastMain = mainTabs.getByRole('tab', { name: '출석', exact: true })
  const historyTabs = page.getByRole('tablist', { name: '회원권 이력 종류', exact: true })
  const firstHistory = historyTabs.getByRole('tab', { name: '구매 이력', exact: true })
  const lastHistory = historyTabs.getByRole('tab', { name: '기간 변경 이력', exact: true })
  async function expectFocusedInsideViewport(tab: typeof firstMain) {
    await expect(tab).toBeFocused()
    await expect(tab).toHaveAttribute('aria-selected', 'true')
    expect(
      await tab.evaluate((element) => {
        const bounds = element.getBoundingClientRect()
        return (
          bounds.left >= 0 &&
          bounds.right <= innerWidth &&
          bounds.top >= 0 &&
          bounds.bottom <= innerHeight
        )
      }),
    ).toBe(true)
  }
  await firstMain.focus()
  await firstMain.press('End')
  await expectFocusedInsideViewport(lastMain)
  await page.screenshot({ path: testInfo.outputPath('landscape-main-last-844x390.png') })
  await lastMain.press('Home')
  await expectFocusedInsideViewport(firstMain)
  await firstHistory.focus()
  await firstHistory.press('End')
  await expectFocusedInsideViewport(lastHistory)
  await page.screenshot({ path: testInfo.outputPath('landscape-history-last-844x390.png') })
  await lastHistory.press('Home')
  await expectFocusedInsideViewport(firstHistory)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.screenshot({ path: testInfo.outputPath('landscape-history-tabs-844x390.png') })
})

test('회원 상세 전체 이력 201건: 회원 정보 변경과 가로 화면 편집을 확인한다', async ({
  page,
}, testInfo) => {
  const { indices, queries } = await mockMemberHistory201(page)
  await page.setViewportSize({ width: 844, height: 390 })
  await page.getByRole('tab', { name: '회원 정보', exact: true }).click()
  const table = page.getByRole('table', { name: '회원 정보 변경 내역', exact: true })
  const tableScroll = table.locator('..')
  expect(await tableScroll.evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(
    true,
  )
  await tableScroll.evaluate((element) => {
    element.scrollLeft = element.scrollWidth
  })
  expect(await tableScroll.evaluate((element) => element.scrollLeft > 0)).toBe(true)
  await table.getByRole('columnheader', { name: '변경 후', exact: true }).scrollIntoViewIfNeeded()
  expect(await tableScroll.evaluate((element) => element.scrollLeft > 0)).toBe(true)
  await page.screenshot({ path: testInfo.outputPath('landscape-audit-scroll-844x390.png') })
  const trigger = page.getByRole('button', { name: '회원 정보 수정', exact: true })
  await trigger.click()
  const editor = page.getByRole('dialog', { name: '회원 정보 수정', exact: true })
  await expect(editor).toBeVisible()
  await editor.getByRole('button', { name: '닫기', exact: true }).click()
  await expect(editor).not.toBeVisible()
  await expect(trigger).toBeFocused()
  const entriesInTable = table.locator('tbody')
  await expect(entriesInTable).toHaveCount(201)
  const text = await entriesInTable.allTextContents()
  expect(text).toEqual(indices.map((id) => expect.stringContaining(`이전 ${id}`)))
  expect(text).toEqual(indices.map((id) => expect.stringContaining(`이후 ${id}`)))
  await entriesInTable.last().scrollIntoViewIfNeeded()
  await expect(entriesInTable.last()).toBeInViewport()
  await page.screenshot({ path: testInfo.outputPath('audit-last.png') })
  expect(queries.length).toBeGreaterThanOrEqual(2)
  expect(queries.every((query) => query === '')).toBe(true)
})

test('회원 정렬은 응답 대기 중인 검색을 유지하고 상세에서 목록으로 돌아올 때 복원한다', async ({
  page,
}) => {
  await mockMemberDetail(page)
  const other = {
    ...member,
    id: 'synthetic-newer-member',
    name: '가상 최근 등록',
    registeredDate: '2026-10-08',
  }
  const queries: string[] = []
  let releaseSearch: () => void = () => undefined
  const pendingSearch = new Promise<void>((resolve) => {
    releaseSearch = resolve
  })
  await page.route('**/api/admin/dojos/rouge-suwon/members?*', async (route) => {
    const query = new URL(route.request().url()).searchParams.get('q') ?? ''
    queries.push(query)
    if (query) await pendingSearch
    await route.fulfill({ json: { ...directory, members: [member, other] } })
  })
  await page.goto('/admin/suwon/members')
  const rows = page.locator('.admin-directory-table tbody tr')
  const sort = page.getByRole('combobox', { name: '정렬', exact: true })
  const search = page.getByRole('textbox', { name: '회원 이름 또는 전화번호 검색' })
  try {
    await expect(rows.first()).toContainText(member.name)
    const beforeSort = queries.length
    await sort.selectOption('registered')
    await expect(rows.first().getByRole('cell', { name: other.name, exact: true })).toBeVisible()
    await expect(
      rows.first().getByRole('cell', { name: other.registeredDate, exact: true }),
    ).toBeVisible()
    expect(queries).toHaveLength(beforeSort)
    await search.fill('가상')
    await expect.poll(() => queries.at(-1)).toBe('가상')
    await expect(sort).toBeDisabled()
  } finally {
    releaseSearch()
  }
  await expect(sort).toBeEnabled()
  await expect(sort).toHaveValue('registered')
  await page.getByRole('link', { name: `${member.name}`, exact: true }).click()
  const back = page.getByRole('main').getByRole('link', { name: '회원 목록', exact: true })
  await back.click()
  await expect(sort).toHaveValue('registered')
  await expect(search).toHaveValue('가상')
  await expect(rows.first()).toContainText(other.name)
  await page.reload()
  await expect(sort).toHaveValue('registered')
  await expect(search).toHaveValue('가상')
})

for (const width of [390, 1280]) {
  test(`${width}px 회원 목록·상세에서 긴 이름을 줄여 표시하고 수정 모달에서 원문을 유지한다`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 })
    const longMember = { ...member, name: '가나다라마바사아자카타파하'.repeat(7) }
    await mockMemberDetail(page, longMember)
    await page.route('**/api/admin/dojos/rouge-suwon/members?*', (route) =>
      route.fulfill({
        json: { ...directory, members: [longMember, { ...member, id: 'short-member' }] },
      }),
    )
    const priorName = '가상 이전 이름' + longMember.name
    await page.route(`**/members/${longMember.id}/changes`, (route) =>
      route.fulfill({
        json: {
          branchId: longMember.branchId,
          memberId: longMember.id,
          entries: [
            {
              id: 'synthetic-name-change',
              operation: 'member_edit',
              beforeJson: JSON.stringify({ name: priorName }),
              afterJson: JSON.stringify({ name: longMember.name }),
              recordedBy: '가상 기록 관리자',
              recordedAt: '2026-10-07T00:10:00.000Z',
            },
          ],
        },
      }),
    )
    await page.goto('/admin/suwon/members')
    const longCell = page
      .locator('.member-directory-scroll .truncated-text')
      .filter({ hasText: new RegExp('^' + longMember.name + '$') })
    const shortCell = page
      .locator('.member-directory-scroll .truncated-text')
      .filter({ hasText: new RegExp('^' + member.name + '$') })
    const isEllipsized = (element: Element) =>
      getComputedStyle(element).textOverflow === 'ellipsis' &&
      element.scrollWidth > element.clientWidth
    await expect(longCell).toHaveText(longMember.name)
    expect(await longCell.evaluate(isEllipsized)).toBe(true)
    expect(await shortCell.evaluate(isEllipsized)).toBe(false)
    await page.getByRole('link', { name: longMember.name, exact: true }).click()
    const heading = page.getByRole('heading', { name: longMember.name, exact: true })
    await expect(heading).toBeVisible()
    expect(await heading.evaluate(isEllipsized)).toBe(true)
    await page.getByRole('button', { name: '회원 정보 수정', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: '회원 정보 수정', exact: true })
    await expect(dialog).toHaveAccessibleDescription('회원 정보 수정 및 탈퇴')
    await expect(dialog.locator('.person-name, .member-dialog-phone')).toHaveCount(0)
    await expect(dialog.getByRole('textbox', { name: '이름', exact: true })).toHaveValue(
      longMember.name,
    )
    await dialog.getByRole('button', { name: '닫기', exact: true }).click()
    const changes = page.getByRole('table', { name: '회원 정보 변경 내역', exact: true })
    for (const name of [priorName, longMember.name]) {
      const changeValue = changes.locator('.member-change-value .person-name').filter({
        hasText: new RegExp('^' + name + '$'),
      })
      await expect(changeValue).toHaveText(name)
      expect(await changeValue.evaluate(isEllipsized)).toBe(true)
    }
  })
}

test('#259 저장 경계 기준 · 버전 변화 없이 한국 자정이 지나 만료된 횟수권', async ({ page }) => {
  let detailToday = '2026-11-30'
  const profile: ManagedMember = {
    ...member,
    status: 'active',
    currentPeriodVersion: 2,
    membership: previousPurchasePeriod('sessions', '2026-11-30', '2026-11-01', 2),
  }
  await mockPurchaseDetail(page, () => ({ current: profile, today: detailToday }))
  let writes = 0
  await page.route(`**/members/${profile.id}/session-adjustments`, (route) => {
    writes += 1
    detailToday = '2026-12-01'
    profile.status = 'expired'
    return route.fulfill({
      status: 409,
      json: { code: 'CONFLICT', message: '변경할 수 있는 이용기간이 아닙니다.' },
    })
  })
  await page.goto(`/admin/suwon/members/${profile.id}`)
  await openMembershipActions(page)
  await page.getByRole('button', { name: '남은 횟수 변경', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '남은 횟수 변경', exact: true })
  await dialog.getByLabel('변경할 남은 횟수', { exact: true }).fill('3')
  await dialog.getByLabel('변경 사유', { exact: true }).fill('가상 정정 검수')
  await dialog.getByRole('button', { name: '저장', exact: true }).click()
  const alert = page.getByRole('alertdialog', {
    name: '이번 변경은 저장되지 않았어요.',
    exact: true,
  })
  await expect(alert).toHaveAccessibleDescription(
    '이용이 종료된 회원권은 남은 횟수를 변경할 수 없어요.',
    { timeout: 2000 },
  )
  await alert.getByRole('button', { name: '확인', exact: true }).click()
  await expect(dialog).toBeHidden()
  const summary = page.getByRole('region', { name: '회원 요약', exact: true })
  await expect(summary.getByText('만료', { exact: true })).toBeVisible()
  expect(writes).toBe(1)
  expect(profile.version).toBe(member.version)
})

test('#259 저장 경계 기준 · 이용 시작 전 0회 인라인 안내', async ({ page }) => {
  const profile: ManagedMember = {
    ...member,
    status: 'upcoming',
    currentPeriodVersion: 2,
    membership: previousPurchasePeriod('sessions', '2026-12-20', '2026-12-04', 2),
  }
  await mockPurchaseDetail(page, () => ({ current: profile, today: '2026-12-01' }))
  await page.goto(`/admin/suwon/members/${profile.id}`)
  await openMembershipActions(page)
  await expect(page.getByRole('button', { name: '이용기간 변경', exact: true })).toBeDisabled()
  await page.getByRole('button', { name: '남은 횟수 변경', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '남은 횟수 변경', exact: true })
  const count = dialog.getByLabel('변경할 남은 횟수', { exact: true })
  await dialog.getByLabel('변경 사유', { exact: true }).fill('가상 정정 검수')
  await count.fill('0')
  await expect
    .soft(count)
    .toHaveAccessibleDescription('이용기간이 시작된 뒤에 남은 횟수를 0회로 변경할 수 있습니다.', {
      timeout: 1500,
    })
  await expect
    .soft(dialog.getByRole('button', { name: '저장', exact: true }))
    .toBeDisabled({ timeout: 1500 })
  await count.fill('5')
  await expect(dialog.getByRole('button', { name: '저장', exact: true })).toBeEnabled()
})

test('#330 다른 처리 메뉴는 바깥 클릭으로 닫히고 작업 창의 초점을 복구한다', async ({ page }) => {
  const current: ManagedMember = {
    ...member,
    status: 'active',
    currentPeriodVersion: 1,
    membership: previousPurchasePeriod('sessions', '2026-12-31', '2026-12-01', 4),
  }
  await mockPurchaseDetail(page, () => ({ current, today: '2026-12-22' }))
  await page.goto(`/admin/suwon/members/${member.id}`)
  const other = page.getByText('다른 처리', { exact: true })
  const menu = page.locator('.member-other-actions-menu')
  await other.click()
  await expect(menu).toBeVisible()
  await page.getByRole('heading', { name: member.name, exact: true }).click()
  await expect(menu).toBeHidden()
  await other.click()
  await page.getByRole('button', { name: '회원 정보 수정', exact: true }).click()
  const editDialog = page.getByRole('dialog', { name: '회원 정보 수정', exact: true })
  await expect(editDialog).toBeVisible()
  await expect(menu).toBeHidden()
  await editDialog.getByRole('button', { name: '닫기', exact: true }).click()

  await other.click()
  await other.click()
  await expect(menu).toBeHidden()
  await other.focus()
  await other.press('Enter')
  const adjust = menu.getByRole('button', { name: '이용기간 변경', exact: true })
  await page.keyboard.press('Tab')
  await expect(menu.getByRole('button', { name: '휴회 등록', exact: true })).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(adjust).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(menu).toBeHidden()
  await expect(other).toBeFocused()

  await other.press('Space')
  await adjust.click()
  const adjustment = page.getByRole('dialog', { name: '이용기간 변경', exact: true })
  await expect(adjustment).toBeVisible()
  await expect(menu).toBeHidden()
  await adjustment.getByRole('button', { name: '취소', exact: true }).click()
  await expect(adjustment).toBeHidden()
  await expect(menu).toBeHidden()
  await expect(other).toBeFocused()
})

test('#330 메뉴는 구매 안내 위에 뜨고 화면 높이에 맞춰 위치와 스크롤을 조정한다', async ({
  page,
}, testInfo) => {
  let current: ManagedMember = {
    ...member,
    status: 'active',
    currentPeriodVersion: 1,
    membership: previousPurchasePeriod('sessions', '2026-12-31', '2026-12-01', 4),
    reservation: {
      type: 'membership',
      periodId: 'floating-menu-reserved-period',
      periodVersion: 1,
      productName: '가상 5회권',
      startDate: '2027-01-01',
      endDate: '2027-01-30',
      estimatedStart: true,
    },
  }
  await mockPurchaseDetail(page, () => ({ current, today: '2026-12-22' }))
  await page.goto(`/admin/suwon/members/${member.id}`)
  const summary = page.getByRole('region', { name: '회원 요약', exact: true })
  const other = summary.getByRole('button', { name: '다른 처리', exact: true })
  const menu = summary.locator('.member-other-actions-menu')
  const notice = summary.locator('.member-summary-session-purchase-notice')
  const purchase = summary.getByRole('button', { name: '회원권 예약 구매', exact: true })
  const period = summary.locator('.member-current-period').filter({
    has: page.getByRole('heading', { name: '현재 이용기간', exact: true }),
  })
  await expect(notice).toBeVisible()

  for (const width of [1920, 1280]) {
    await page.setViewportSize({ width, height: 900 })
    if (width === 1280) {
      await notice.evaluate((element) => {
        element.style.fontSize = '40px'
      })
      expect(
        await notice.evaluate(
          (element) =>
            element.getBoundingClientRect().height >
            Number.parseFloat(getComputedStyle(element).lineHeight),
        ),
      ).toBe(true)
    }
    const initialPeriod = await period.boundingBox()
    const initialNotice = await notice.boundingBox()
    const button = await other.boundingBox()
    if (!button || !initialNotice || !initialPeriod) throw new Error('회원 요약 배치가 없습니다.')
    expect(button.x + button.width).toBeCloseTo(initialPeriod.x + initialPeriod.width, 0)
    expect(initialNotice.x).toBeCloseTo((await purchase.boundingBox())?.x ?? -1, 0)
    await other.click()
    await expect(menu).toBeVisible()
    await expect
      .poll(async () => (await menu.boundingBox())?.y)
      .toBeCloseTo(button.y + button.height + 6, 0)
    expect(await period.boundingBox()).toEqual(initialPeriod)
    expect(await notice.boundingBox()).toEqual(initialNotice)
    const overlap = await menu.evaluate((element, noticeBounds) => {
      const surface = element.getBoundingClientRect()
      const overlapTop = Math.max(surface.top, noticeBounds.y)
      const overlapBottom = Math.min(surface.bottom, noticeBounds.y + noticeBounds.height)
      const overlapLeft = Math.max(surface.left, noticeBounds.x)
      const overlapRight = Math.min(surface.right, noticeBounds.x + noticeBounds.width)
      if (overlapTop >= overlapBottom || overlapLeft >= overlapRight) return false
      return element.contains(
        document.elementFromPoint(
          (overlapLeft + overlapRight) / 2,
          (overlapTop + overlapBottom) / 2,
        ),
      )
    }, initialNotice)
    expect(overlap).toBe(true)
    await page.screenshot({ path: testInfo.outputPath(`floating-menu-${width}.png`) })
    await other.press('Escape')
    await expect(menu).toBeHidden()
  }

  current = { ...current, reservation: undefined }
  await page.reload()
  await page.setViewportSize({ width: 1280, height: 390 })
  await other.click()
  await expect(menu).toBeVisible()
  for (const [height, triggerTop] of [
    [390, 195],
    [255, 100],
  ]) {
    await page.setViewportSize({ width: 1280, height })
    await other.evaluate((element, top) => {
      window.scrollBy(0, element.getBoundingClientRect().top - top)
    }, triggerTop)
    const button = await other.boundingBox()
    if (!button) throw new Error('다른 처리 버튼이 없습니다.')
    await expect
      .poll(async () => {
        const bounds = await menu.boundingBox()
        return bounds ? bounds.y + bounds.height : null
      })
      .toBeCloseTo(button.y - 6, 0)
  }
  await expect
    .poll(() => menu.evaluate((element) => element.scrollHeight > element.clientHeight))
    .toBe(true)
  const originalPageScroll = await page.evaluate(() => window.scrollY)
  for (const name of ['휴회 등록', '이용기간 변경', '환불 처리', '남은 횟수 변경']) {
    await page.keyboard.press('Tab')
    const action = menu.getByRole('button', { name, exact: true })
    await expect(action).toBeFocused()
    await expect(action).toBeInViewport()
  }
  expect(await menu.evaluate((element) => element.scrollTop)).toBeGreaterThan(0)
  expect(await page.evaluate(() => window.scrollY)).toBe(originalPageScroll)
  await page.screenshot({ path: testInfo.outputPath('floating-menu-short-viewport.png') })

  await page.setViewportSize({ width: 1280, height: 180 })
  await other.evaluate((element) => {
    element.focus({ preventScroll: true })
    window.scrollBy(0, element.getBoundingClientRect().top - 24)
  })
  const trigger = await other.boundingBox()
  if (!trigger) throw new Error('다른 처리 버튼이 없습니다.')
  await expect
    .poll(async () => (await menu.boundingBox())?.y)
    .toBeCloseTo(trigger.y + trigger.height + 6, 0)
  await expect
    .poll(() => menu.evaluate((element) => element.scrollHeight > element.clientHeight))
    .toBe(true)
  for (const name of ['휴회 등록', '이용기간 변경', '환불 처리', '남은 횟수 변경']) {
    await page.keyboard.press('Tab')
    const action = menu.getByRole('button', { name, exact: true })
    await expect(action).toBeFocused()
    await expect(action).toBeInViewport({ ratio: 0.95 })
  }
  await other.click()
  await expect(menu).toBeHidden()
})

test.describe('#330 좁은 터치 화면', () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } })

  test('다른 처리 메뉴가 화면에 들어오고 빈 곳을 터치하면 닫힌다', async ({ page }, testInfo) => {
    const current: ManagedMember = {
      ...member,
      name: '가나다라마바사아자차카타파하가나다라마바',
      status: 'active',
      currentPeriodVersion: 1,
      membership: previousPurchasePeriod('sessions', '2026-12-31', '2026-12-01', 4),
    }
    await mockPurchaseDetail(page, () => ({ current, today: '2026-12-22' }))
    await page.goto(`/admin/suwon/members/${member.id}`)
    const other = page.getByRole('button', { name: '다른 처리', exact: true })
    const menu = page.locator('.member-other-actions-menu')
    await other.tap()
    await expect(menu).toBeVisible()
    const bounds = await menu.boundingBox()
    if (!bounds) throw new Error('다른 처리 메뉴가 없습니다.')
    expect(bounds.x).toBeGreaterThanOrEqual(0)
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(390)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
    for (const name of ['휴회 등록', '이용기간 변경', '환불 처리', '남은 횟수 변경']) {
      await page.keyboard.press('Tab')
      await expect(menu.getByRole('button', { name, exact: true })).toBeFocused()
    }
    await page.screenshot({ path: testInfo.outputPath('floating-menu-touch-390.png') })
    await page.getByRole('heading', { name: current.name, exact: true }).tap()
    await expect(menu).toBeHidden()
  })
})

test('#262 예약 휴회가 끝나야 시작일을 고정한 마지막 이용일 변경을 저장한다', async ({
  page,
}, testInfo) => {
  let today = '2026-11-20'
  let period = {
    ...previousPurchasePeriod('months', '2026-12-04', '2026-11-01'),
    pauses: [{ startDate: '2026-11-21', endDate: '2026-11-24' }],
  }
  let version = 2
  let saves = 0
  await mockPurchaseDetail(page, () => ({
    current: {
      ...member,
      name: '가나다라마바사아자차카타파하가나다라마바',
      status: today === '2026-11-22' ? 'paused' : 'active',
      version,
      currentPeriodVersion: version,
      membership: period,
    },
    today,
  }))
  await page.route(`**/members/${member.id}/membership-schedule`, (route) => {
    saves += 1
    expect(route.request().method()).toBe('PATCH')
    expect(route.request().postDataJSON()).toEqual({
      memberVersion: 2,
      periodVersion: 2,
      periodId: period.id,
      endDate: '2026-12-10',
      reason: '가상 기간 점검',
    })
    period = { ...period, endDate: '2026-12-10' }
    version += 1
    return route.fulfill({ json: { branchId: member.branchId, targetId: member.id, version } })
  })
  await page.goto(`/admin/suwon/members/${member.id}`)
  const summary = page.getByRole('region', { name: '회원 요약' })
  const noticeText =
    '예약 휴회(2026-11-21 ~ 2026-11-24)가 있습니다. 취소 가능 여부는 휴회 이력에서 확인할 수 있습니다. 취소할 수 없으면 휴회가 끝난 뒤 다시 확인해 주세요.'
  const notice = summary.getByRole('status').filter({ hasText: noticeText })
  const fullNotice = summary.getByText(noticeText, { exact: true }).filter({ visible: true })
  const menuNotice = summary.getByText('예약 휴회로 일부 처리가 제한됩니다.', { exact: true })
  const phone = summary.getByText('010-1111-5678', { exact: true })
  const registered = summary.getByText('등록일', { exact: true })
  const purchase = summary.getByRole('button', { name: '회원권 예약 구매', exact: true })
  const edit = summary.getByRole('button', { name: '회원 정보 수정', exact: true })
  const other = summary.getByText('다른 처리', { exact: true })
  const menu = summary.locator('.member-other-actions-menu')
  const trigger = summary.getByRole('button', { name: '이용기간 변경', exact: true })
  const refund = summary.getByRole('button', { name: '환불 처리', exact: true })

  await expect(notice).toHaveText(noticeText)
  await expect(purchase).toBeDisabled()
  for (const width of [1280, 768, 380, 320]) {
    await page.setViewportSize({ width, height: 900 })
    await expect(fullNotice).toBeVisible()
    await expect(menuNotice).toBeHidden()
    await edit.focus()
    await page.keyboard.press('Tab')
    await expect(other).toBeFocused()
    const buttons = [purchase, edit, other]
    const before = await Promise.all(buttons.map((button) => button.boundingBox()))
    const registrationBefore = await registered.boundingBox()
    const [noticeBounds, phoneBounds, actionBounds] = await Promise.all([
      notice.boundingBox(),
      phone.boundingBox(),
      other.boundingBox(),
    ])
    if (!noticeBounds || !phoneBounds || !actionBounds) {
      throw new Error('예약 휴회 안내와 작업 버튼의 위치를 확인할 수 없습니다.')
    }
    expect(noticeBounds.y).toBeGreaterThanOrEqual(phoneBounds.y + phoneBounds.height)
    if (width >= 768) {
      expect(noticeBounds.y).toBeGreaterThanOrEqual(actionBounds.y + actionBounds.height)
    }
    if (width <= 380) {
      expect(actionBounds.y).toBeGreaterThanOrEqual(noticeBounds.y + noticeBounds.height)
    }
    if (width === 380) {
      expect(before.map((bounds) => bounds?.y)).toEqual(Array(3).fill(actionBounds.y))
    }

    const toggleKey = width === 380 ? 'Space' : 'Enter'
    await expect(other).toHaveCSS('outline-style', 'solid')
    await page.keyboard.press(toggleKey)
    await expect(menuNotice).toBeVisible()
    await expect(fullNotice).toHaveCount(1)
    await expect(trigger).toBeDisabled()
    await expect(summary.getByRole('button', { name: '휴회 등록', exact: true })).toBeDisabled()
    await expect(summary.getByRole('button', { name: '보상 일수 연장', exact: true })).toHaveCount(
      0,
    )
    expect(await Promise.all(buttons.map((button) => button.boundingBox()))).toEqual(before)
    expect(
      await menuNotice.evaluate((element) => {
        const lineHeight = Number.parseFloat(getComputedStyle(element).lineHeight)
        return element.getBoundingClientRect().height <= lineHeight
      }),
    ).toBe(true)
    const menuBounds = await menu.boundingBox()
    const detailsBounds = await registered.boundingBox()
    if (!menuBounds || !detailsBounds) throw new Error('열린 메뉴 위치를 확인할 수 없습니다.')
    expect(menuBounds.y).toBeGreaterThanOrEqual(actionBounds.y + actionBounds.height)
    expect(menuBounds.x).toBeGreaterThanOrEqual(0)
    expect(menuBounds.x + menuBounds.width).toBeLessThanOrEqual(width)
    if (width >= 768) {
      expect(menuBounds.x).toBeGreaterThanOrEqual(noticeBounds.x + noticeBounds.width)
    }
    expect(detailsBounds).toEqual(registrationBefore)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width,
    )
    if (width === 380 || width === 1280) {
      await summary.screenshot({ path: testInfo.outputPath(`reserved-pause-open-${width}.png`) })
    }

    await page.keyboard.press('Tab')
    await expect(refund).toBeFocused()
    if (width === 380) {
      await page.keyboard.press('Enter')
      const refundDialog = page.getByRole('dialog', { name: '환불 처리', exact: true })
      await expect(refundDialog).toBeVisible()
      await refundDialog.press('Escape')
      await expect(refundDialog).toBeHidden()
      await expect(other).toBeFocused()
    }
    if (width !== 380) {
      await page.keyboard.press('Escape')
      await expect(other).toBeFocused()
    }
    await expect(menuNotice).toBeHidden()
    expect(await registered.boundingBox()).toEqual(registrationBefore)
    if (width === 380 || width === 1280) {
      await summary.screenshot({ path: testInfo.outputPath(`reserved-pause-closed-${width}.png`) })
    }
  }
  await edit.click()
  const editDialog = page.getByRole('dialog', { name: '회원 정보 수정', exact: true })
  await expect(editDialog).toBeVisible()
  await editDialog.press('Escape')
  await expect(editDialog).toBeHidden()
  expect(saves).toBe(0)

  today = '2026-11-22'
  await page.reload()
  await expect(summary.getByText('휴회', { exact: true })).toBeVisible()
  await expect(fullNotice).toHaveCount(0)
  await expect(purchase).toBeDisabled()
  await openMembershipActions(page)
  await expect(trigger).toBeDisabled()
  await expect(refund).toBeEnabled()

  today = '2026-11-25'
  await page.reload()
  await openMembershipActions(page)
  await expect(fullNotice).toHaveCount(0)
  await expect(menuNotice).toHaveCount(0)
  await trigger.click()
  const dialog = page.getByRole('dialog', { name: '이용기간 변경', exact: true })
  const last = dialog.getByLabel('새 마지막 이용일', { exact: true })
  const save = dialog.getByRole('button', { name: '저장', exact: true })
  await expect(dialog.getByLabel('시작일', { exact: true })).toHaveAttribute('readonly', '')
  await expect(last).toHaveAttribute('min', today)
  await dialog.getByLabel('변경 사유', { exact: true }).fill('가상 기간 점검')
  await dialog.getByRole('checkbox').check()
  await expect(save).toBeDisabled()
  await last.fill('2026-11-24')
  await dialog.getByRole('checkbox').check()
  await expect(last).toHaveAccessibleDescription(
    '마지막 이용일은 2026-11-25 이상으로 선택해 주세요.',
  )
  await expect(save).toBeDisabled()

  await last.fill('2026-12-10')
  await expect(dialog.getByText('2026-11-01 ~ 2026-12-04', { exact: true })).toBeVisible()
  await expect(dialog.getByText('2026-11-01 ~ 2026-12-10', { exact: true })).toBeVisible()
  await expect(dialog.getByText('6일 연장')).toBeVisible()
  await dialog.getByRole('checkbox').check()
  await save.click()
  await expectMemberPeriodEnd(page, '2026-12-10')
  expect(saves).toBe(1)
})

test('#259 이력 기준 검증 · 현재 개월권이어도 이전 횟수권을 표시한다', async ({ page }) => {
  const profile: ManagedMember = {
    ...member,
    status: 'active',
    currentPeriodVersion: 2,
    membership: {
      ...previousPurchasePeriod('months', '2026-12-31', '2026-12-01'),
      id: 'current-months',
    },
  }
  const recording = {
    recordedById: 'synthetic-admin',
    recordedBy: '가상 관리자',
    recordedAt: '2026-11-30T02:00:00.000Z',
  }
  const history: MemberHistory = {
    branchId: profile.branchId,
    memberId: profile.id,
    periods: [
      {
        id: 'prior-five',
        type: 'sessions',
        startDate: '2026-11-01',
        endDate: '2026-11-30',
        status: 'active',
      },
      {
        id: 'prior-ten',
        type: 'sessions',
        startDate: '2026-10-01',
        endDate: '2026-10-31',
        status: 'active',
      },
    ],
    purchases: [
      {
        id: 'prior-five-purchase',
        periodId: 'prior-five',
        productName: '가상 5회권',
        durationMonths: null,
        totalSessions: 5,
        initialRemainingSessions: 5,
        initialRemainingReason: '',
        calculatedStartDate: '2026-11-01',
        calculatedEndDate: '2026-11-30',
        purchasedAt: '2026-11-01T00:00:00.000Z',
        salesTerms: '',
        salesTermsSnapshotJson: JSON.stringify({
          version: 'fixture',
          startDayIncluded: true,
          weekendHolidayAutoExtension: false,
          minimumDaysGuaranteed: false,
          description: '',
        }),
        ...recording,
        recordedAt: '2026-11-01T00:00:00.000Z',
      },
    ],
    payments: [],
    refunds: [],
    pauses: [],
    changes: [],
    sessionAdjustments: [
      {
        id: 'prior-five-adjustment',
        periodId: 'prior-five',
        beforeRemainingSessions: 3,
        afterRemainingSessions: 2,
        reason: '가상 잔여 정정',
        ...recording,
      },
    ],
  }
  await mockPurchaseDetail(page, () => ({ current: profile, today: '2026-12-01' }))
  await page.route(`**/members/${profile.id}/history`, (route) => route.fulfill({ json: history }))
  await page.goto(`/admin/suwon/members/${profile.id}`)
  await openMembershipHistory(page)
  const panel = page.getByRole('region', { name: '회원권 이력', exact: true })
  await expect(panel.getByText('회원권 이력을 불러오지 못했습니다.', { exact: true })).toHaveCount(
    0,
  )
  const tab = panel.getByRole('tab', { name: '횟수권 통합 이력', exact: true })
  await expect(tab).toBeVisible({ timeout: 2000 })
  await tab.click()
  const adjustment = panel.getByRole('row').filter({ hasText: '가상 잔여 정정' })
  await expect(adjustment).toContainText('가상 5회권')
  await expect(adjustment).toContainText('2026-11-01 ~ 2026-11-30')
  await expect(adjustment).not.toContainText(/이전 ·|현재 ·/)
})

for (const method of ['예약 구매', '만료 후 구매'] as const) {
  test(`#379 같은 이용기간도 구매 당시의 방식으로 구분한다 · ${method}`, async ({ page }) => {
    const membership = previousPurchasePeriod('sessions', '2026-11-30')
    const current: ManagedMember = {
      ...member,
      status: 'active',
      membership,
      currentPeriodVersion: 1,
    }
    const history: MemberHistory = {
      branchId: current.branchId,
      memberId: current.id,
      periods: [
        {
          id: membership.id,
          type: 'sessions',
          startDate: membership.startDate,
          endDate: membership.endDate,
          status: 'active',
        },
      ],
      purchases: [
        {
          id: 'session-purchase',
          periodId: membership.id,
          productName: '가상 10회권',
          durationMonths: null,
          totalSessions: 10,
          initialRemainingSessions: 10,
          initialRemainingReason: '',
          calculatedStartDate: membership.startDate,
          calculatedEndDate: membership.endDate,
          purchasedAt: '2026-11-01T00:00:00.000Z',
          recordedAt: '2026-11-01T00:00:00.000Z',
          recordedById: 'synthetic-admin',
          recordedBy: '가상 관리자',
          salesTerms: '',
          salesTermsSnapshotJson: createSessionPurchaseSalesTerms('', {
            reservationTerm: method === '예약 구매' ? { mode: 'days', value: 30 } : undefined,
            purchasedAfterExpiry: method === '만료 후 구매',
          }),
        },
      ],
      payments: [],
      refunds: [],
      pauses: [],
      changes: [],
    }
    await mockPurchaseDetail(page, () => ({ current, today: '2026-11-10' }))
    await page.route(`**/members/${current.id}/history`, (route) =>
      route.fulfill({ json: history }),
    )
    await page.goto(`/admin/suwon/members/${current.id}`)
    await openMembershipHistory(page)
    const name = '횟수권 통합 이력'
    await page.getByRole('tab', { name, exact: true }).click()
    const panel = page.getByRole('tabpanel', { name, exact: true })
    const row = panel.getByRole('row').filter({ hasText: '가상 10회권' })
    await expect(row.getByRole('cell').nth(1)).toHaveText(method)
    await expect(row).toContainText('2026-11-01 ~ 2026-11-30')
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 844 })
      await panel.scrollIntoViewIfNeeded()
      const summary = page.getByRole('region', { name: '회원 요약', exact: true })
      await expect(
        summary.getByRole('heading', { name: '현재 이용기간', exact: true }),
      ).toBeVisible()
      for (const value of ['2026-11-01', '2026-11-30', '1회']) {
        await expect(summary.getByText(value, { exact: true })).toBeVisible()
      }
      await expect(panel.getByText(/현재 남은 횟수|현재 이용기간/)).toHaveCount(0)
      await expect(panel.getByText(method, { exact: true })).toHaveCount(1)
      await expect(row.getByRole('cell', { name: method, exact: true })).toBeInViewport()
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        width,
      )
    }
  })
}

test('#259 이력 기준 검증 · 기록이 없으면 현재 횟수권이어도 탭을 숨긴다', async ({ page }) => {
  const profile: ManagedMember = {
    ...member,
    status: 'active',
    currentPeriodVersion: 2,
    membership: previousPurchasePeriod('sessions', '2026-12-20', '2026-11-01', 2),
  }
  await mockPurchaseDetail(page, () => ({ current: profile, today: '2026-12-01' }))
  await page.goto(`/admin/suwon/members/${profile.id}`)
  await openMembershipHistory(page)
  const panel = page.getByRole('region', { name: '회원권 이력', exact: true })
  await expect(panel.getByText('회원권 이력을 불러오지 못했습니다.', { exact: true })).toHaveCount(
    0,
  )
  await expect(panel.getByRole('tab', { name: '횟수권 통합 이력', exact: true })).toHaveCount(0, {
    timeout: 2000,
  })
})

function reservationAuditPeriod() {
  const period = previousPurchasePeriod('months', '2027-03-09', '2026-12-08')
  const schedule = (id: string, startDate: string, endDate: string, isAdvance: boolean) => ({
    id,
    startDate,
    endDate,
    isAdvance,
    protectedEndDate: endDate,
    productName: id,
    durationMonths: 1,
    weeklyAttendanceDays: 7,
  })
  return {
    ...period,
    schedules: [
      schedule('current', '2026-12-08', '2027-01-06', false),
      schedule('first-reservation', '2027-01-07', '2027-02-06', true),
      schedule('second-reservation', '2027-02-10', '2027-03-09', true),
    ],
  }
}

async function openScheduleAudit(page: Page, scheduleId: string) {
  await page.goto(`/admin/suwon/members/${member.id}`)
  await openMembershipActions(page)
  await page.getByRole('button', { name: '이용기간 변경', exact: true }).click()
  const form = page.getByRole('dialog', { name: '이용기간 변경', exact: true })
  await form.getByLabel('변경할 회원권').selectOption(scheduleId)
  return form
}

test('#307 달력은 앞뒤 순서와 구매 개월 전체가 들어가는 시작일을 제한한다', async ({ page }) => {
  const period = reservationAuditPeriod()
  await mockPurchaseDetail(page, () => ({
    current: { ...member, status: 'active', currentPeriodVersion: 1, membership: period },
    today: '2027-01-05',
  }))
  const form = await openScheduleAudit(page, 'first-reservation')
  const start = form.getByLabel('시작일', { exact: true })
  const end = form.getByLabel('새 마지막 이용일', { exact: true })
  const save = form.getByRole('button', { name: '저장', exact: true })
  await expect(start).toHaveAttribute('min', '2027-01-07')
  await expect(start).toHaveAttribute('max', '2027-01-10')
  await start.fill('2027-01-10')
  await expect(end).toHaveValue('2027-02-09')
  await form.getByLabel('변경 사유').fill('가상 시작일 확인')
  const dateFields = form.getByRole('group', { name: '변경할 이용기간' })
  await dateFields.getByRole('button', { name: '두 날짜 되돌리기' }).click()
  await expect(start).toHaveValue('2027-01-07')
  await expect(start).toBeFocused()
  await expect(end).toHaveValue('2027-02-06')
  await expect(form.getByLabel('변경 사유')).toHaveValue('가상 시작일 확인')
  await start.fill('2027-01-10')
  await form.getByRole('checkbox').check()
  await expect(save).toBeEnabled()
  for (const rejected of ['2027-01-11', '2027-03-10']) {
    await start.fill(rejected)
    await expect(start).toHaveAccessibleDescription(/2027-01-10까지/)
    await expect(save).toBeDisabled()
  }
  await form.getByLabel('변경할 회원권').selectOption('second-reservation')
  await start.fill('2027-01-07')
  await expect(start).toHaveAccessibleDescription(/2027-02-07부터/)
  await expect(save).toBeDisabled()
  await form.press('Escape')
  await expect(form).toHaveCount(0)
  await openMembershipActions(page)
  await page.getByRole('button', { name: '이용기간 변경', exact: true }).click()
  const selected = form.getByLabel('변경할 회원권')
  await expect(selected).not.toHaveValue('second-reservation')
  await expect(form.getByLabel('변경 사유')).toHaveValue('')
  await expect(form.getByRole('checkbox')).not.toBeChecked()
  await selected.selectOption('first-reservation')
  await expect(start).toHaveValue('2027-01-07')
  await expect(end).toHaveValue('2027-02-06')
})

test('#307 새 시작일이 없으면 휴회로 이동한 보호 종료일을 유지한다', async ({ page }) => {
  const period = reservationAuditPeriod()
  const [current, first, second] = period.schedules
  period.endDate = '2027-04-28'
  period.schedules = [
    { ...current, endDate: '2027-02-28', protectedEndDate: '2027-02-28' },
    { ...first, startDate: '2027-03-01', endDate: '2027-03-28', protectedEndDate: '2027-03-28' },
    { ...second, startDate: '2027-03-29', endDate: '2027-04-28', protectedEndDate: '2027-04-28' },
  ]
  await mockPurchaseDetail(page, () => ({
    current: { ...member, status: 'active', currentPeriodVersion: 1, membership: period },
    today: '2027-02-28',
  }))
  const form = await openScheduleAudit(page, 'first-reservation')
  const start = form.getByLabel('시작일', { exact: true })
  const end = form.getByLabel('새 마지막 이용일', { exact: true })
  await expect(start).toHaveValue('2027-03-01')
  await expect(start).toHaveAttribute('readonly', '')
  await expect(start).toHaveAccessibleDescription(
    /구매한 기간 전체가 들어갈 수 있는 새 시작일이 없습니다/,
  )
  await expect(end).toHaveAttribute('min', '2027-03-28')
  await expect(end).toHaveAttribute('max', '2027-03-28')
  await expect(end).toHaveAttribute('readonly', '')
})

for (const started of [false, true]) {
  test(`#307 ${started ? '이용 시작' : '다른 관리자 저장'} 후 초안을 보존하고 최신 일정으로 검증한다`, async ({
    page,
  }) => {
    const period = reservationAuditPeriod()
    let today = '2027-01-05'
    let version = 1
    let writes = 0
    let failLookup = true
    await mockPurchaseDetail(page, () => ({
      current: {
        ...member,
        status: 'active',
        version,
        currentPeriodVersion: version,
        membership: period,
      },
      today,
    }))
    await page.route(`**/api/admin/dojos/${member.branchId}/members/${member.id}`, (route) => {
      if (writes === 1 && failLookup)
        return route.fulfill({ status: 503, json: { code: 'DATABASE_UNAVAILABLE' } })
      return route.fallback()
    })
    await page.route(`**/members/${member.id}/membership-schedule`, (route) => {
      writes += 1
      const input = route.request().postDataJSON()
      if (writes === 1) {
        expect(input).toMatchObject({
          expectedPending: true,
          startDate: '2027-01-10',
          reason: '초안 보존',
        })
        if (started) today = '2027-01-07'
        if (!started) {
          version = 2
          period.schedules[2].startDate = '2027-02-08'
        }
        return route.fulfill({ status: 409, json: { code: 'CONFLICT' } })
      }
      expect(input).toMatchObject({
        memberVersion: version,
        periodVersion: version,
        reason: '초안 보존',
      })
      if (started) expect(input).not.toHaveProperty('startDate')
      if (!started) expect(input.startDate).toBe('2027-01-08')
      return route.fulfill({
        json: { branchId: member.branchId, targetId: member.id, version: version + 1 },
      })
    })
    const form = await openScheduleAudit(page, 'first-reservation')
    const start = form.getByLabel('시작일', { exact: true })
    const end = form.getByLabel('새 마지막 이용일', { exact: true })
    const reason = form.getByLabel('변경 사유')
    const save = form.getByRole('button', { name: '저장', exact: true })
    await start.fill('2027-01-10')
    await reason.fill('초안 보존')
    await form.getByRole('checkbox').check()
    await save.click()
    await page.getByRole('alertdialog').getByRole('button', { name: '최신 정보 확인' }).click()
    const retry = form.getByRole('button', { name: '다시 불러오기' })
    await expect(retry).toBeVisible()
    await expect(start).toHaveValue('2027-01-10')
    await expect(end).toHaveValue('2027-02-09')
    await expect(reason).toHaveValue('초안 보존')
    await expect(save).toBeDisabled()
    failLookup = false
    await retry.click()
    if (started) {
      await expect(start).toHaveAccessibleDescription(/이용이 시작되어/)
      await expect(end).toHaveAttribute('readonly', '')
      await form.getByRole('button', { name: '현재 시작일 2027-01-07 확인' }).click()
      await expect(start).toHaveValue('2027-01-07')
      await expect(start).toHaveAttribute('readonly', '')
      await expect(end).toHaveValue('2027-02-06')
      await form.getByRole('checkbox').check()
      await expect(save).toBeDisabled()
      await end.fill('2027-02-07')
    }
    if (!started) {
      await expect(start).toHaveAccessibleDescription(/2027-01-08까지/)
      await start.fill('2027-01-08')
      await expect(end).toHaveValue('2027-02-07')
    }
    await expect(reason).toHaveValue('초안 보존')
    await expect(save).toBeDisabled()
    expect(writes).toBe(1)
    await form.getByRole('checkbox').check()
    await save.click()
    await expect(form).toBeHidden()
    expect(writes).toBe(2)
  })
}

for (const state of ['자연 만료', '실제 소진', '이관 초기 0회', '진행 중 휴회'] as const) {
  test(`#307 횟수권 ${state}의 이용기간 변경과 구매 메뉴를 구분한다`, async ({ page }) => {
    let today = '2026-12-09'
    const paused = state === '진행 중 휴회'
    const consumed = state === '실제 소진'
    const imported = state === '이관 초기 0회'
    const endDates = {
      '자연 만료': '2026-12-08',
      '실제 소진': today,
      '이관 초기 0회': '2026-12-20',
      '진행 중 휴회': '2026-12-20',
    }
    const membership = previousPurchasePeriod(
      'sessions',
      endDates[state],
      '2026-11-01',
      consumed || imported ? 0 : 2,
    )
    const current: ManagedMember = {
      ...member,
      status: paused ? 'paused' : 'expired',
      currentPeriodVersion: 1,
      membership: {
        ...membership,
        ...(consumed ? { sessionsEndedOn: today } : {}),
        pauses: paused ? [{ startDate: today, endDate: '2026-12-11' }] : [],
      },
    }
    await mockPurchaseDetail(page, () => ({ current, today }))
    await page.goto(`/admin/suwon/members/${member.id}`)
    const summary = page.getByRole('region', { name: '회원 요약' })
    const expected = {
      '자연 만료': '만료 · 마지막 이용일 2026-12-08',
      '실제 소진': '횟수 소진으로 2026-12-09에 이용이 종료되었습니다.',
      '이관 초기 0회': '남은 횟수가 없어 만료된 회원권입니다.',
      '진행 중 휴회': '마지막 이용일 2026-12-20 · 휴회 중에는 이용할 수 없습니다.',
    }
    await expect(summary.getByText(expected[state], { exact: true })).toBeVisible()
    await openMembershipActions(page)
    await expect(summary.getByRole('button', { name: '이용기간 변경', exact: true })).toBeDisabled()
    await expect(summary.getByRole('button', { name: '환불 처리', exact: true })).toBeEnabled()
    await page.keyboard.press('Escape')
    const purchase = summary.getByRole('button', { name: '새 회원권 등록', exact: true })
    if (paused) {
      await expect(
        summary.getByRole('button', { name: '회원권 추가 구매', exact: true }),
      ).toBeDisabled()
      return
    }
    if (imported) {
      await expect(purchase).toBeDisabled()
      await expect(purchase).toHaveAccessibleDescription(/계약 종료일 다음 날부터/)
      today = '2026-12-21'
      await page.reload()
    }
    await expect(purchase).toBeEnabled()
    await purchase.click()
    const dialog = page.getByRole('dialog', { name: '새 회원권 등록' })
    const sessionProduct = purchaseProducts.find((item) => item.type === 'sessions')
    if (!sessionProduct) throw new Error('횟수권 상품 준비 누락')
    await dialog
      .getByRole('combobox', { name: '상품', exact: true })
      .selectOption(sessionProduct.id)
    const expectedStart = {
      '자연 만료': '2026-12-09',
      '실제 소진': '2026-12-10',
      '이관 초기 0회': '2026-12-21',
    }
    const start = dialog.getByLabel('시작일', { exact: true })
    await expect(start).toHaveValue(expectedStart[state])
    await expect(start).toHaveAttribute('min', expectedStart[state])
  })
}

const purchaseBlockNotice = {
  months: {
    upcoming: /이용이 종료된 뒤 새 회원권을 구매/,
  },
  sessions: {
    upcoming: /아직 시작하지 않은 횟수권.*종료되면 새로 구매/,
  },
}
for (const type of ['months', 'sessions'] as const) {
  test(`#319 이용 전 ${type} 회원권은 예약과 구매를 막고 종료 후 구매 가능하다고 안내한다`, async ({
    page,
  }) => {
    const today = '2026-12-22'
    await mockPurchaseDetail(page, () => ({
      current: {
        ...member,
        status: 'upcoming',
        currentPeriodVersion: 1,
        membership: previousPurchasePeriod(type, '2027-01-22', '2026-12-23'),
      },
      today,
    }))
    await page.goto(`/admin/suwon/members/${member.id}`)
    const summary = page.getByRole('region', { name: '회원 요약' })
    const purchase = summary.getByRole('button', { name: '회원권 추가 구매', exact: true })
    await expect(purchase).toBeDisabled()
    await expect(purchase).toHaveAccessibleDescription(purchaseBlockNotice[type].upcoming)
    await expect(page.getByRole('dialog')).toHaveCount(0)
  })
}

test('#317 처음 구매할 개월권의 두 날짜와 실제 결제일을 확인한다', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await mockPurchaseDetail(page, () => ({
    current: { ...member, currentPeriodVersion: null },
    today: '2026-12-22',
  }))
  const dialog = await openPurchaseWithProduct(page, 'months')
  const start = dialog.getByLabel('시작일', { exact: true })
  const end = dialog.getByLabel('마지막 이용일', { exact: true })
  await expect(dialog.getByLabel('실제 결제일')).toHaveValue('2026-12-22')
  await start.fill('2026-12-23')
  await expect(end).toHaveValue('2027-01-22')
  await end.fill('2027-01-10')
  await expect(dialog.getByLabel('마지막 이용일 변경 사유')).toBeVisible()
  await start.fill('2026-12-24')
  await expect(end).toHaveValue('2027-01-23')
  await expect(dialog.getByLabel('마지막 이용일 변경 사유')).toHaveCount(0)
})

test('#317 미래 시작일을 앞당겨 두 날짜를 편집하고 처음 등록한 일정을 복원한다', async ({
  page,
}) => {
  const today = '2026-12-22'
  const startDate = '2027-01-20'
  const endDate = '2027-02-10'
  const schedule = {
    id: 'planned-first',
    productName: '가상 1개월권',
    durationMonths: 1,
    startDate,
    endDate,
    protectedEndDate: endDate,
    isAdvance: false,
    canCorrectStart: true,
  }
  await mockPurchaseDetail(page, () => ({
    current: {
      ...member,
      status: 'upcoming',
      currentPeriodVersion: 1,
      membership: {
        ...previousPurchasePeriod('months', endDate, startDate),
        schedules: [schedule],
      },
    },
    today,
  }))
  await page.goto(`/admin/suwon/members/${member.id}`)
  await openMembershipActions(page)
  await page.getByRole('button', { name: '이용기간 변경', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '이용기간 변경' })
  const start = dialog.getByLabel('시작일', { exact: true })
  const end = dialog.getByLabel('새 마지막 이용일')
  await start.fill(today)
  await expect(end).toHaveValue('2027-01-21')
  await end.fill('2027-01-10')
  await dialog.getByLabel('변경 사유').fill('회원과 시작일 확인')
  await dialog.getByRole('checkbox').check()
  await expect(dialog.getByRole('button', { name: '저장', exact: true })).toBeEnabled()
  await dialog.getByRole('button', { name: '두 날짜 되돌리기' }).click()
  await expect(start).toHaveValue(startDate)
  await expect(end).toHaveValue(endDate)
  await end.fill('2027-02-12')
  await dialog.getByRole('button', { name: '취소', exact: true }).click()
  await openMembershipActions(page)
  await page.getByRole('button', { name: '이용기간 변경', exact: true }).click()
  await expect(start).toHaveValue(startDate)
  await expect(end).toHaveValue(endDate)
  await expect(dialog.getByLabel('변경 사유')).toHaveValue('')
  await expect(dialog.getByRole('checkbox')).not.toBeChecked()
})

for (const conflict of [false, true]) {
  test(`#344 결제일 정정은 닫은 입력을 버리고 최신 결제일을 다시 표시한다 (충돌 ${conflict})`, async ({
    page,
  }) => {
    await mockMemberDetail(page, { ...member, currentPeriodVersion: null })
    const recordedAt = '2026-10-07T02:00:00.000Z'
    const payment = {
      id: 'first-payment',
      purchaseId: 'first-purchase',
      method: 'cash',
      paidAt: recordedAt,
      recordedAt,
      recordedBy: '등록 관리자',
      recordedById: 'first-admin',
    }
    let date: string | null = null
    const writes: { key?: string; body: string | null }[] = []
    await page.route(`**/members/${member.id}/history`, (route) =>
      route.fulfill({
        json: {
          branchId: member.branchId,
          memberId: member.id,
          periods: [],
          purchases: [],
          payments: [
            {
              ...payment,
              actualPaidDate: date,
              dateChanges: date
                ? [
                    {
                      sequence: 1,
                      beforeDate: null,
                      afterDate: date,
                      reason: '영수증 확인',
                      recordedAt,
                      recordedBy: '정정 관리자',
                      recordedById: 'second-admin',
                    },
                  ]
                : [],
            },
          ],
          refunds: [],
          pauses: [],
          changes: [],
        },
      }),
    )
    await page.route('**/payments/first-payment/date', async (route) => {
      expect(route.request().postDataJSON()).toEqual({
        date: '2026-10-06',
        sequence: 0,
        reason: '영수증 확인',
      })
      writes.push({
        key: route.request().headers()['idempotency-key'],
        body: route.request().postData(),
      })
      if (writes.length === 1) {
        await route.abort()
        return
      }
      date = '2026-10-06'
      if (conflict) {
        await route.fulfill({ status: 409, json: { code: 'VERSION_CONFLICT' } })
        return
      }
      await route.fulfill({ json: { branchId: member.branchId, targetId: payment.id, version: 1 } })
    })
    await page.goto(`/admin/suwon/members/${member.id}`)
    await openMembershipHistory(page, '결제 이력')
    await expect(page.getByRole('cell', { name: '미확인' })).toBeVisible()
    await page.getByRole('button', { name: '결제일 정정' }).click()
    const dialog = page.getByRole('dialog', { name: '결제일 정정' })
    await dialog.getByLabel('새 실제 결제일').fill('2026-10-05')
    await dialog.getByLabel('정정 사유').fill('저장하지 않은 사유')
    await dialog.press('Escape')
    await expect(dialog).toHaveCount(0)
    await page.getByRole('button', { name: '결제일 정정' }).click()
    await expect(dialog.getByLabel('새 실제 결제일')).toHaveValue('')
    await expect(dialog.getByLabel('정정 사유')).toHaveValue('')
    expect(date).toBeNull()
    await dialog.getByLabel('새 실제 결제일').fill('2026-10-06')
    await dialog.getByLabel('정정 사유').fill('영수증 확인')
    await dialog.getByRole('button', { name: '저장', exact: true }).click()
    await adminSaveRetryDialog(page)
      .getByRole('button', { name: '같은 요청 다시 보내기', exact: true })
      .click()
    await expect(adminSaveRetryDialog(page)).toHaveCount(0)
    expect(writes).toHaveLength(2)
    expect(writes[0].key).toBeTruthy()
    expect(writes[1]).toEqual(writes[0])
    if (conflict) {
      await expect(dialog.getByRole('alert')).toContainText('다른 변경이 반영됐습니다.')
      await expect(dialog.getByLabel('정정 사유')).toHaveValue('영수증 확인')
      const cancel = dialog.getByRole('button', { name: '취소', exact: true })
      await expect(cancel).toBeFocused()
      await page.keyboard.press('Tab')
      await expect(dialog.getByRole('button', { name: '결제 이력 다시 조회' })).toBeFocused()
      await cancel.click()
    }
    await expect(dialog).toBeHidden()
    await expect(page.getByRole('cell', { name: '2026-10-06', exact: true })).toBeVisible()
    await page.getByRole('button', { name: '결제일 정정' }).click()
    await expect(dialog.getByLabel('새 실제 결제일')).toHaveValue('2026-10-06')
    await expect(dialog.getByLabel('정정 사유')).toHaveValue('')
    await dialog.press('Escape')
    const historyButton = page.getByRole('button', { name: '정정 이력 보기' })
    await historyButton.click()
    const history = page.getByRole('dialog', { name: '결제일 정정 이력' })
    await expect(history.getByText('미확인', { exact: true })).toBeVisible()
    await expect(history.getByText('2026-10-06', { exact: true })).toBeVisible()
    await expect(history.getByText('영수증 확인', { exact: true })).toBeVisible()
    await expect(history.getByText('정정 관리자', { exact: true })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(historyButton).toBeFocused()
  })
}

for (const width of [320, 390, 430, 1440]) {
  test(`#356 정정 기록 수에 따라 모달이 최대 높이까지만 늘어난다 ${width}px`, async ({ page }) => {
    const viewportHeight = width === 320 ? 500 : 900
    await page.setViewportSize({ width, height: viewportHeight })
    await mockMemberDetail(page, member)
    const recordedAt = '2026-10-07T02:00:00.000Z'
    const payment: PaymentHistory = {
      id: 'payment',
      purchaseId: 'purchase',
      method: 'cash',
      paidAt: recordedAt,
      recordedAt,
      recordedBy: '등록 관리자',
      recordedById: 'registration-admin',
    }
    const dates = [
      null,
      '2026-10-01',
      '2026-10-02',
      '2026-10-03',
      '2026-10-04',
      '2026-10-06',
      '2026-10-05',
    ]
    const longReason =
      '가상 영수증과 카드 청구 내역에서 실제 결제일과 처리 날짜를 다시 확인했습니다.'
    const changes = dates.slice(1).map((afterDate, index): PaymentDateChange => ({
      sequence: index + 1,
      beforeDate: dates[index],
      afterDate: afterDate ?? '2026-10-01',
      reason: index === 0 ? '첫 영수증 확인' : longReason,
      recordedAt,
      recordedBy: '정정 관리자',
      recordedById: 'correction-admin',
    }))
    await page.route(`**/members/${member.id}/history`, (route) =>
      route.fulfill({
        json: {
          branchId: member.branchId,
          memberId: member.id,
          periods: [],
          purchases: [],
          payments: [
            { ...payment, actualPaidDate: '2026-10-05', dateChanges: [...changes].reverse() },
            {
              ...payment,
              id: 'one-correction',
              actualPaidDate: '2026-10-01',
              dateChanges: changes.slice(0, 1),
            },
            { ...payment, id: 'cancelled', actualPaidDate: '2026-09-28', cancelled: true },
          ],
          refunds: [],
          pauses: [],
          changes: [],
        } satisfies MemberHistory,
      }),
    )
    const writes: string[] = []
    page.on('request', (request) => {
      if (request.url().includes('/payments/') && request.method() !== 'GET') {
        writes.push(request.url())
      }
    })
    await page.goto(`/admin/suwon/members/${member.id}`)
    await openMembershipHistory(page, '결제 이력')
    const table = page.getByRole('table', { name: '결제 이력' })
    await expect(table.getByRole('columnheader')).toHaveText([
      '실제 결제일',
      '결제 수단',
      '상태',
      '결제 메모',
      '처리 관리자',
      '기록 시각',
      '관리',
    ])
    const cancelled = table.getByRole('row').filter({ hasText: '취소됨' })
    await expect(cancelled.getByRole('cell').last()).toBeEmpty()
    const one = table.getByRole('row').filter({ hasText: '2026-10-01' })
    const oneButton = one.getByRole('button', { name: '정정 이력 보기' })
    const dialog = page.getByRole('dialog', { name: '결제일 정정 이력' })
    const list = dialog.getByRole('list', { name: '결제일 정정 기록' })
    await oneButton.click()
    await expect(list.getByRole('listitem')).toHaveCount(1)
    await expect(list.getByText('정정 관리자', { exact: true }).last()).toHaveAttribute(
      'title',
      'correction-admin',
    )
    const oneHeight = await dialog.evaluate((element) => element.getBoundingClientRect().height)
    expect(await list.evaluate((element) => element.scrollHeight)).toBe(
      await list.evaluate((element) => element.clientHeight),
    )
    await dialog.getByRole('button', { name: '닫기', exact: true }).last().click()
    await expect(oneButton).toBeFocused()
    await oneButton.click()
    await dialog.getByRole('button', { name: '닫기', exact: true }).first().click()
    await expect(oneButton).toBeFocused()

    const many = table.getByRole('row').filter({ hasText: '2026-10-05' })
    const manyButton = many.getByRole('button', { name: '정정 이력 보기' })
    const rowHeight = await many.evaluate((element) => element.getBoundingClientRect().height)
    await manyButton.click()
    const records = list.getByRole('listitem')
    await expect(records).toHaveCount(6)
    await expect(records.first().getByText('2026-10-06', { exact: true })).toBeVisible()
    await expect(records.first().getByText('2026-10-05', { exact: true })).toBeVisible()
    const manyHeight = await dialog.evaluate((element) => element.getBoundingClientRect().height)
    expect(manyHeight).toBeGreaterThan(oneHeight)
    expect(manyHeight).toBeCloseTo(Math.min(540, viewportHeight - 48), 0)
    expect(await list.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true)
    const heading = dialog.getByRole('heading')
    const close = dialog.getByRole('button', { name: '닫기', exact: true }).last()
    const headingY = (await heading.boundingBox())?.y
    const closeY = (await close.boundingBox())?.y
    const tableScroll = page.getByRole('region', { name: '결제 이력 표 스크롤' })
    const scrollBefore = await tableScroll.evaluate((element) => ({
      x: element.scrollLeft,
      y: element.scrollTop,
      documentY: window.scrollY,
    }))
    const reason = records.first().getByText(longReason, { exact: true })
    const reasonLayout = await reason.evaluate((element) => {
      const range = document.createRange()
      range.selectNodeContents(element)
      const left = element.getBoundingClientRect().left
      const starts = new Map<number, number>()
      for (const rect of range.getClientRects()) {
        if (!rect.width) continue
        starts.set(rect.top, Math.min(starts.get(rect.top) ?? rect.left, rect.left))
      }
      return [...starts.values()].map((start) => Math.abs(start - left))
    })
    if (width < 500) expect(reasonLayout.length).toBeGreaterThan(1)
    expect(reasonLayout.every((start) => start <= 1)).toBe(true)
    await list.evaluate((element) => {
      element.scrollTop = element.scrollHeight
    })
    expect(await list.evaluate((element) => element.scrollTop)).toBeGreaterThan(0)
    await expect(records.last().getByText('미확인', { exact: true })).toBeInViewport()
    expect((await heading.boundingBox())?.y).toBe(headingY)
    expect((await close.boundingBox())?.y).toBe(closeY)
    expect(await dialog.evaluate((element) => element.scrollTop)).toBe(0)
    expect(
      await tableScroll.evaluate((element) => ({
        x: element.scrollLeft,
        y: element.scrollTop,
        documentY: window.scrollY,
      })),
    ).toEqual(scrollBefore)
    expect(await many.evaluate((element) => element.getBoundingClientRect().height)).toBe(rowHeight)
    await page.keyboard.press('Escape')
    await expect(manyButton).toBeFocused()
    if (width === 320) {
      await page.setViewportSize({ width, height: 180 })
      await manyButton.click()
      expect(await list.evaluate((element) => element.clientHeight)).toBeGreaterThan(25)
      await expect(heading).toBeInViewport({ ratio: 1 })
      await expect(close).toBeInViewport({ ratio: 1 })
      await close.click()
      await expect(manyButton).toBeFocused()
    }
    expect(writes).toEqual([])
  })
}

test('#340 회원 등록은 두 전체 붙여넣기 형식과 오류 위치를 지원한다', async ({ page }) => {
  await mockSession(page)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.route('**/api/admin/dojos/rouge-suwon/members?*', (route) =>
    route.fulfill({ json: directory }),
  )
  let requests = 0
  await page.route('**/api/admin/dojos/rouge-suwon/members', (route) => {
    requests += 1
    expect(route.request().postDataJSON()).toMatchObject({ phone: '0171234567' })
    return route.fulfill({ status: 400, json: { code: 'INVALID_INPUT' } })
  })
  await page.goto('/admin/suwon/members')
  await page.getByRole('button', { name: '회원 등록', exact: true }).click()
  const form = page.getByRole('dialog', { name: '회원 등록', exact: true })
  const group = form.getByRole('group', { name: '전화번호', exact: true })
  const prefix = group.getByRole('combobox')
  const middle = memberPhoneMiddle(group)
  await expect(prefix).toHaveValue('010')
  await expect(prefix.locator('option')).toHaveText(['010', '011', '016', '017', '018', '019'])
  await form.getByLabel('이름', { exact: true }).fill('가상 전화 입력')
  await middle.fill('123')
  await group.getByRole('textbox', { name: '전화번호 마지막' }).fill('4567')
  await expect(group.getByRole('alert')).toHaveCount(0)
  await form.getByLabel('등록일', { exact: true }).focus()
  await expect(middle).toHaveAccessibleDescription('가운데 번호를 4자리로 입력해주세요.')
  await form.getByRole('button', { name: '저장', exact: true }).click()
  expect(requests).toBe(0)

  for (const value of ['0171234567', '017-123-4567']) {
    await middle.evaluate((input, number) => {
      const clipboardData = new DataTransfer()
      clipboardData.setData('text/plain', number)
      input.dispatchEvent(
        new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }),
      )
    }, value)
    await expectMemberPhone(group, '0171234567')
  }
  await expect(group.getByRole('alert')).toHaveCount(0)
  expect(await group.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true)
  await form.getByRole('button', { name: '저장', exact: true }).click()
  await expect(form.getByRole('alert')).toContainText('저장 입력을 확인해주세요.')
  await expectMemberPhone(group, '0171234567')
  await form.getByRole('button', { name: '닫기', exact: true }).click()
  await page.getByRole('button', { name: '회원 등록', exact: true }).click()
  await expect(prefix).toHaveValue('010')
  await expect(middle).toHaveValue('')
  await expect(form.getByRole('alert')).toHaveCount(0)
  expect(requests).toBe(1)
})

test('#340 기존 유선번호는 바로 세 칸에 보이고 메모 저장 때 그대로 전송된다', async ({ page }) => {
  const existing = { ...member, phone: '020000000' }
  await mockMemberDetail(page, existing)
  const saves: unknown[] = []
  await page.route(`**/api/admin/dojos/${member.branchId}/members/${member.id}`, (route) => {
    if (route.request().method() !== 'PATCH') return route.fallback()
    saves.push(route.request().postDataJSON())
    return route.fulfill({ json: { branchId: member.branchId, targetId: member.id, version: 2 } })
  })
  await page.goto(`/admin/suwon/members/${member.id}`)
  await page.getByRole('button', { name: '회원 정보 수정', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '회원 정보 수정' })
  await expectMemberPhone(dialog, existing.phone)
  await memberPhoneMiddle(dialog).fill('123')
  const save = dialog.getByRole('button', { name: '저장', exact: true })
  await save.click()
  await expect(dialog.getByRole('alert')).toContainText('휴대전화 앞번호를 선택해주세요.')
  expect(saves).toHaveLength(0)
  await memberPhoneMiddle(dialog).fill('000')
  await dialog.getByRole('textbox', { name: '메모', exact: true }).fill('가상 메모 수정')
  await save.click()
  await expect(dialog).toHaveCount(0)
  expect(saves).toEqual([
    expect.objectContaining({ phone: existing.phone, note: '가상 메모 수정' }),
  ])
})

test('#329 회원 관리 표와 카드는 확정한 열 순서와 회원권 정보를 표시한다', async ({ page }) => {
  const sessions = {
    ...member,
    name: '가상 횟수권 회원',
    status: 'expired' as const,
    membership: previousPurchasePeriod('sessions', '2026-09-30', '2026-09-01', 0),
  }
  const monthly = {
    ...member,
    id: 'monthly-upcoming',
    name: '가상 이용 예정',
    status: 'upcoming' as const,
    membership: previousPurchasePeriod('months', '2026-11-07', '2026-10-08'),
  }
  await mockMemberDetail(page, sessions)
  await page.route('**/api/admin/dojos/rouge-suwon/members?*', (route) =>
    route.fulfill({ json: { ...directory, members: [sessions, monthly] } }),
  )
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/admin/suwon/members')
  const table = page.locator('.admin-directory-table')
  const columns = [
    '회원',
    '상태',
    '예약',
    '회원권 유형',
    '회원권 상품',
    '시작일',
    '종료일',
    '남은 횟수',
    '전화번호',
    '등록일',
  ]
  await expect(table.getByRole('columnheader')).toHaveText(columns)
  const expired = table.getByRole('row').filter({ hasText: sessions.name })
  await expect(expired.getByRole('cell').nth(3)).toHaveText('횟수권')
  await expect(expired.getByRole('cell').nth(5)).toHaveText('2026-09-01')
  await expect(expired.getByRole('cell').nth(7)).toHaveText('0회')
  const upcoming = table.getByRole('row').filter({ hasText: monthly.name })
  await expect(upcoming.getByRole('cell').nth(1)).toHaveText('이용 예정')
  await expect(upcoming.getByRole('cell').nth(3)).toHaveText('개월권')
  await expect(upcoming.getByRole('cell').nth(5)).toHaveText('2026-10-08')
  await expect(upcoming.getByRole('cell').nth(7)).toHaveText('—')
  await page.setViewportSize({ width: 390, height: 844 })
  const card = page.locator('.managed-member-card').filter({ hasText: sessions.name })
  await expect(card.locator('dt')).toHaveText(columns.slice(1))
  await expect(card.getByRole('link')).toHaveCount(1)
  const name = card.getByRole('link', { name: sessions.name, exact: true })
  await expect(name).toHaveCSS('text-decoration-line', 'underline')
  await name.focus()
  await expect(name).toHaveCSS('outline-style', 'solid')
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(new RegExp('/members/' + sessions.id + '$'))
})

test('#366 회원 정보와 출석 이력의 목록 끝까지 접근한다', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 950 })
  await mockMemberHistory201(page)
  const entries: AttendanceList['entries'] = Array.from({ length: 25 }, (_, index) => ({
    id: `layout-attendance-${index}`,
    memberId: member.id,
    name: member.name,
    attendanceDate: history201PeriodDate(String(index)),
    checkedInAt: `${history201PeriodDate(String(index))}T09:00:00.000Z`,
    source: 'admin',
    reason: '합성 출석',
    version: 1,
  }))
  await page.route(`**/members/${member.id}/attendances`, (route) =>
    route.fulfill({
      json: {
        branchId: member.branchId,
        memberId: member.id,
        today: directory.today,
        date: null,
        entries,
      } satisfies AttendanceList,
    }),
  )
  await page.route(`**/members/${member.id}/attendances/changes`, (route) =>
    route.fulfill({
      json: {
        branchId: member.branchId,
        memberId: member.id,
        entries: entries.map((entry) => ({
          id: `change-${entry.id}`,
          attendanceId: entry.id,
          operation: 'attendance.created',
          beforeJson: null,
          afterJson: JSON.stringify({
            id: entry.id,
            memberId: entry.memberId,
            checkedInAt: entry.checkedInAt,
          }),
          reason: '합성 출석 변경',
          recordedBy: '가상 처리자',
          recordedById: 'synthetic-admin',
          recordedAt: entry.checkedInAt,
        })),
      } satisfies AttendanceChanges,
    }),
  )
  await page.reload()
  const info = page.getByRole('tab', { name: '회원 정보', exact: true })
  const attendance = page.getByRole('tab', { name: '출석', exact: true })
  const changes = page.getByRole('tab', { name: '출석 변경 이력', exact: true })
  const entryRows = page.getByRole('table', { name: '출석 기록', exact: true }).locator('tbody tr')
  const changeRows = page
    .getByRole('table', { name: '출석 변경 이력', exact: true })
    .locator('tbody tr')
  await info.click()
  const infoRows = page
    .getByRole('table', { name: '회원 정보 변경 내역', exact: true })
    .locator('tbody')
  await expect(infoRows).toHaveCount(201)
  await verifyAdminListScroll(page, 'member-changes', infoRows.last(), 'list')
  await attendance.click()
  await expect(entryRows).toHaveCount(25)
  await verifyAdminListScroll(page, 'member-attendance', entryRows.last(), 'list')
  await changes.click()
  await expect(changeRows).toHaveCount(25)
  await verifyAdminListScroll(page, 'member-attendance-changes', changeRows.last(), 'list')
  await page.setViewportSize({ width: 1440, height: 450 })
  await verifyAdminListScroll(page, 'member-attendance-changes', changeRows.last(), 'page-and-list')
  await page.setViewportSize({ width: 390, height: 844 })
  await verifyAdminListScroll(page, 'member-attendance-changes', changeRows.last(), 'page')
})

test('#379 횟수권 예약의 세 이용기간 방식과 직접 지정일을 확인한다', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 700 })
  const today = '2027-02-10'
  await page.clock.setFixedTime(new Date(today + 'T03:00:00.000Z'))
  const current: ManagedMember = {
    ...member,
    version: 2,
    currentPeriodVersion: 1,
    status: 'active',
    membership: previousPurchasePeriod('sessions', '2027-02-28', '2027-02-01', 1),
  }
  await mockPurchaseDetail(page, () => ({ current, today }))
  const secondSessionProduct = { ...purchaseProducts[1], id: 'another-session-product' }
  await page.route(`**/api/admin/dojos/${member.branchId}/products`, (route) =>
    route.fulfill({
      json: { branchId: member.branchId, products: [...purchaseProducts, secondSessionProduct] },
    }),
  )
  const writes: unknown[] = []
  await page.route(`**/members/${member.id}/purchases`, (route) => {
    writes.push(route.request().postDataJSON())
    return route.fulfill({ json: { branchId: member.branchId, targetId: member.id, version: 3 } })
  })
  await page.goto(`/admin/suwon/members/${member.id}`)
  await page.getByRole('button', { name: '회원권 예약 구매', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '회원권 예약 구매' })
  await expect(dialog.getByText('예상 시작일', { exact: true })).toBeVisible()
  await expect(dialog.getByRole('button', { name: '저장', exact: true })).toBeDisabled()
  const products = dialog.getByRole('combobox', { name: '상품' })
  await products.selectOption(purchaseProducts[1].id)
  const modes = dialog.getByRole('group', { name: '이용기간 설정' })
  const months = dialog.getByRole('combobox', { name: '이용기간 (개월)', exact: true })
  const days = dialog.getByRole('spinbutton', { name: '이용기간 (일)', exact: true })
  const lastDay = dialog.getByLabel('마지막 이용일', { exact: true })
  const save = dialog.getByRole('button', { name: '저장', exact: true })
  const firstMode = modes.getByRole('button', { name: '일수', exact: true })
  const modeError = dialog.getByText('이용기간 설정 방식을 선택해 주세요.', { exact: true })
  await expect(modes).toHaveAccessibleName('이용기간 설정 필수')
  for (const mode of await modes.getByRole('button').all())
    await expect.poll(async () => (await mode.boundingBox())?.height).toBeGreaterThanOrEqual(44)
  await expect(modeError).toHaveCount(0)
  await expect(modes.getByRole('button', { pressed: true })).toHaveCount(0)
  await expect(save).toBeDisabled()
  await expect(dialog.getByText('예상 시작일', { exact: true })).toBeVisible()
  await expect(dialog.locator('time[datetime="2027-03-01"]')).toBeVisible()
  await expect(dialog.getByText('현재권의 남은 횟수가 0회가 되면', { exact: false })).toBeVisible()
  await firstMode.focus()
  await page.keyboard.press('Tab')
  await expect(modes.getByRole('button', { name: '개월', exact: true })).toBeFocused()
  await expect(modeError).toHaveCount(0)
  await dialog.getByRole('textbox', { name: '메모 (선택)', exact: true }).focus()
  await expect(modeError).toBeVisible()
  await expect(modes).toHaveAttribute('aria-invalid', 'true')
  await expect(modes).toHaveAccessibleDescription('이용기간 설정 방식을 선택해 주세요.')
  await expect(save).toBeDisabled()
  await products.selectOption(secondSessionProduct.id)
  await expect(modeError).toHaveCount(0)
  await expect(save).toBeDisabled()
  await firstMode.focus()
  await dialog.getByRole('textbox', { name: '메모 (선택)', exact: true }).focus()
  await expect(modeError).toBeVisible()
  await firstMode.click()
  await expect(modeError).toHaveCount(0)
  await expect(modes).not.toHaveAttribute('aria-invalid', 'true')
  const dayError = '이용 가능한 날짜 범위에 맞춰 1일 이상의 정수로 입력해 주세요.'
  for (const invalid of ['0', '1.5', '10000000']) {
    await days.fill(invalid)
    await expect(days).toHaveAttribute('aria-invalid', 'true')
    await expect(days).toHaveAccessibleDescription(dayError)
    await expect(save).toBeDisabled()
  }
  await days.fill('30')
  await expect(days).not.toHaveAttribute('aria-invalid', 'true')
  await expect(dialog.getByText(dayError)).toHaveCount(0)
  await expect(modes.getByRole('button', { pressed: true })).toHaveText('일수')
  await modes.getByRole('button', { name: '개월', exact: true }).click()
  await expect(days).toHaveCount(0)
  await expect(months.locator('option')).toHaveText([
    '개월을 선택해주세요',
    ...Array.from({ length: 12 }, (_, index) => `${index + 1}개월`),
  ])
  await months.scrollIntoViewIfNeeded()
  const dialogBounds = await dialog.boundingBox()
  const saveBounds = await save.boundingBox()
  await months.click()
  await expect(months).toHaveJSProperty('value', '')
  await expect.poll(() => months.evaluate((element) => element.matches(':open'))).toBe(true)
  expect(await dialog.boundingBox()).toEqual(dialogBounds)
  expect(await save.boundingBox()).toEqual(saveBounds)
  await page.keyboard.press('End')
  await page.keyboard.press('Enter')
  await expect(months).toHaveValue('12')
  await expect(modes.getByRole('button', { pressed: true })).toHaveText('개월')
  await modes.getByRole('button', { name: '마지막 이용일 직접 지정' }).click()
  await expect(months).toHaveCount(0)
  await expect(lastDay).toHaveAttribute('min', '2027-03-01')
  await lastDay.fill('2027-02-28')
  await expect(lastDay).toHaveAttribute('aria-invalid', 'true')
  await expect(save).toBeDisabled()
  await lastDay.fill('2027-03-25')
  await expect(dialog.getByText('지정한 마지막 이용일은 그대로 적용됩니다.')).toBeVisible()
  await dialog.getByRole('checkbox').check()
  await save.click()
  await expect
    .poll(() => writes)
    .toEqual([
      expect.objectContaining({
        reserveNext: true,
        sessionReservation: { mode: 'fixed', endDate: '2027-03-25' },
      }),
    ])
})

test('#379 횟수권 예약 태그에 예상 시작일과 직접 지정한 종료일을 표시한다', async ({ page }) => {
  await mockSession(page)
  const membership = previousPurchasePeriod('sessions', '2027-02-28', '2027-02-01', 1)
  const next: NonNullable<ManagedMember['reservation']> = {
    type: 'membership',
    periodId: 'next-session-period',
    periodVersion: 1,
    productName: '가상 예약 횟수권',
    startDate: '2027-03-01',
    endDate: '2027-03-30',
    estimatedStart: true,
  }
  const first = {
    ...member,
    status: 'active',
    membership,
    reservation: next,
  } satisfies ManagedMember
  const fixed = {
    ...first,
    id: 'fixed-reservation',
    name: '가상 직접 지정 회원',
    reservation: { ...next, endDate: '2027-03-25', fixedEnd: true },
  } satisfies ManagedMember
  let activeMembers: ManagedMember[] = [first, fixed]
  let today = '2027-02-25'
  await page.route('**/api/admin/dojos/*/members*', (route) =>
    route.fulfill({ json: { ...directory, members: activeMembers, today } }),
  )
  await page.goto('/admin/suwon/members')
  const list = page.getByRole('region', { name: '회원 목록 표' })
  const tag = (name: string) =>
    list.getByRole('row').filter({ hasText: name }).getByRole('button', { name: '회원권 예약' })
  const tip = page.getByRole('tooltip')
  await tag(first.name).hover()
  await expect(tip).toContainText('예상 시작일 2027-03-01')
  await expect(tip).toContainText('예약권 시작일이 앞당겨질 수 있습니다.')
  await expect(tip).not.toContainText('2027-03-30')
  await tag(fixed.name).hover()
  await expect(tip).toContainText('예상 시작일 2027-03-01')
  await expect(tip).toContainText('지정한 마지막 이용일 2027-03-25')
  await expect(tip).toContainText('예약권 시작일이 앞당겨질 수 있습니다.')
  today = '2027-03-01'
  activeMembers = [
    {
      ...first,
      membership: previousPurchasePeriod('sessions', '2027-03-30', '2027-03-01', 5),
      reservation: undefined,
    },
  ]
  await page.reload()
  const active = list.getByRole('row').filter({ hasText: first.name })
  await expect(active.getByText('2027-03-01', { exact: true })).toBeVisible()
  await expect(active.getByText('2027-03-30', { exact: true })).toBeVisible()
  await expect(tag(first.name)).toHaveCount(0)
})

for (const width of [1280, 390]) {
  test(`#370 예약 구매·다른 처리 제한·필수 환불일을 한 회원에서 확인한다 (${width}px)`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 860 })
    const today = '2027-02-25'
    await page.clock.setFixedTime(new Date(today + 'T03:00:00.000Z'))
    const active = previousPurchasePeriod('months', '2027-02-28', '2027-02-01')
    let current: ManagedMember = {
      ...member,
      version: 2,
      currentPeriodVersion: 1,
      status: 'active',
      membership: active,
    }
    await mockPurchaseDetail(page, () => ({ current, today }))
    const purchases: unknown[] = []
    const refunds: unknown[] = []
    await page.route(`**/members/${member.id}/purchases`, (route) => {
      purchases.push(route.request().postDataJSON())
      current = {
        ...current,
        version: 3,
        reservation: {
          type: 'membership',
          periodId: 'prepaid-b',
          periodVersion: 1,
          productName: '가상 1개월권',
          startDate: '2027-03-01',
          endDate: '2027-03-31',
        },
      }
      return route.fulfill({ json: { branchId: member.branchId, targetId: member.id, version: 3 } })
    })
    await page.route(`**/members/${member.id}/reservation-refunds`, (route) => {
      refunds.push(route.request().postDataJSON())
      current = { ...current, version: 4, reservation: undefined }
      return route.fulfill({ json: { branchId: member.branchId, targetId: member.id, version: 4 } })
    })
    await page.goto(`/admin/suwon/members/${member.id}`)
    const reserve = page.getByRole('button', { name: '회원권 예약 구매', exact: true })
    const summary = page.getByRole('region', { name: '회원 요약', exact: true })
    await expect(reserve).toBeEnabled()
    await openMembershipActions(page)
    await expect(
      summary.getByRole('button', { name: '예약 회원권 환불', exact: true }),
    ).toBeDisabled()
    await reserve.click()
    const purchase = page.getByRole('dialog', { name: '회원권 예약 구매' })
    await expect(purchase.getByRole('combobox', { name: '상품' }).getByRole('option')).toHaveText([
      '상품을 선택해주세요',
      /가상 1개월권/,
      /회/,
    ])
    await purchase.getByRole('combobox', { name: '상품' }).selectOption(purchaseProducts[0].id)
    const start = purchase.getByLabel('시작일', { exact: true })
    const end = purchase.getByLabel('마지막 이용일', { exact: true })
    await expect(start).toHaveValue('2027-03-01')
    await expect(start).not.toBeEditable()
    await expect(end).toHaveValue('2027-03-31')
    await expect(end).not.toBeEditable()
    const actualPaid = purchase.getByLabel('실제 결제일', { exact: true })
    await expect(actualPaid).toHaveValue(today)
    await actualPaid.fill('2027-02-24')
    await purchase.getByRole('checkbox').check()
    await purchase.getByRole('button', { name: '저장', exact: true }).click()
    await expect(purchase).toHaveCount(0)
    expect(purchases).toEqual([
      {
        memberVersion: 2,
        periodId: active.id,
        periodVersion: 1,
        productId: purchaseProducts[0].id,
        productVersion: 1,
        method: 'cash',
        note: '',
        reserveNext: true,
        actualPaidDate: '2027-02-24',
        expectedToday: today,
        termsConfirmed: true,
      },
    ])
    const previous = summary
      .getByRole('heading', { name: '현재 이용기간', exact: true })
      .locator('..')
    await expect(previous.getByText('2027-02-28')).toBeVisible()
    const next = summary.getByRole('heading', { name: '예약 회원권', exact: true }).locator('..')
    await expect(next.getByText('가상 1개월권')).toBeVisible()
    await expect(next.getByText('2027-03-31')).toBeVisible()
    await expect(reserve).toBeDisabled()
    await expect(reserve).toHaveAccessibleDescription('이미 예약된 회원권이 있습니다.')
    await summary.getByRole('button', { name: '회원 정보 수정', exact: true }).click()
    const edit = page.getByRole('dialog', { name: '회원 정보 수정' })
    await expect(edit.getByRole('button', { name: '탈퇴 처리', exact: true })).toBeDisabled()
    await expect(edit.getByText('탈퇴하려면 예약 회원권을 먼저 환불해주세요.')).toBeVisible()
    await edit.getByRole('button', { name: '취소', exact: true }).click()
    await openMembershipActions(page)
    for (const name of ['휴회 등록', '이용기간 변경', '환불 처리'])
      await expect(summary.getByRole('button', { name, exact: true })).toBeDisabled()
    await summary.getByRole('button', { name: '예약 회원권 환불', exact: true }).click()
    const refund = page.getByRole('dialog', { name: '예약 회원권 환불' })
    await expect(refund.getByText('2027-03-01 ~ 2027-03-31')).toBeVisible()
    const refundDate = refund.getByLabel('실제 환불일', { exact: true })
    const payoutConfirmation = refund.getByRole('checkbox', { name: /지급 또는 카드 취소/ })
    const saveRefund = refund.getByRole('button', { name: '저장', exact: true })
    await expect(refundDate).toHaveValue(today)
    await expect(refund.getByRole('checkbox')).toHaveCount(1)
    await expect(payoutConfirmation).not.toBeChecked()
    await expect(saveRefund).toBeDisabled()
    await refundDate.fill('')
    await refund.getByLabel('환불 사유').fill('저장하지 않은 사유')
    await refund.getByRole('button', { name: '취소', exact: true }).click()
    await openMembershipActions(page)
    await summary.getByRole('button', { name: '예약 회원권 환불', exact: true }).click()
    await expect(refundDate).toHaveValue(today)
    await expect(refund.getByLabel('환불 사유')).toHaveValue('')
    await refund.getByLabel('환불 사유').fill('가상 지급 완료')
    await expect(saveRefund).toBeDisabled()
    await payoutConfirmation.check()
    await expect(saveRefund).toBeEnabled()
    await refundDate.fill('')
    await expect(refundDate).toHaveValue('')
    await expect(payoutConfirmation).not.toBeChecked()
    await payoutConfirmation.check()
    await expect(saveRefund).toBeDisabled()
    await refundDate.fill(today)
    await expect(payoutConfirmation).not.toBeChecked()
    await payoutConfirmation.check()
    await saveRefund.click()
    await expect(refund).toHaveCount(0)
    await expect(next).toHaveCount(0)
    await expect(previous.getByText('2027-02-28')).toBeVisible()
    await expect(reserve).toBeEnabled()
    expect(refunds).toEqual([
      {
        memberVersion: 3,
        periodId: 'prepaid-b',
        periodVersion: 1,
        refundDate: today,
        reason: '가상 지급 완료',
        uncollected: false,
      },
    ])
    await openMembershipActions(page)
    for (const name of ['휴회 등록', '이용기간 변경', '환불 처리'])
      await expect(summary.getByRole('button', { name, exact: true })).toBeEnabled()
    await expect(
      summary.getByRole('button', { name: '예약 회원권 환불', exact: true }),
    ).toBeDisabled()
  })
}

for (const width of [1920, 390]) {
  test(`#370 회원 목록 예약 태그의 위치·설명·정렬이 행과 카드를 유지한다 (${width}px)`, async ({
    browser,
  }) => {
    const touch = width === 390
    const context = await browser.newContext({ viewport: { width, height: 750 }, hasTouch: touch })
    try {
      const page = await context.newPage()
      await mockSession(page)
      const today = '2027-02-25'
      const membership = previousPurchasePeriod('months', '2027-02-28', '2027-02-01')
      const reservation: ManagedMember['reservation'] = {
        type: 'membership',
        periodId: 'next-one',
        periodVersion: 1,
        productName: '가상 다음 3개월권',
        startDate: '2027-03-01',
        endDate: '2027-05-31',
      }
      const first = {
        ...member,
        id: 'prepaid-list',
        name: '가상 다음 이용권',
        status: 'active',
        membership,
        reservation,
      } satisfies ManagedMember
      const paused = {
        ...member,
        id: 'paused-list',
        name: '가상 휴회 일정',
        status: 'active',
        membership: { ...membership, endDate: '2027-03-10' },
        reservation: { type: 'pause', startDate: '2027-02-26', endDate: '2027-02-27' },
      } satisfies ManagedMember
      const plain = {
        ...member,
        id: 'plain-list',
        name: '가상 미예약',
        status: 'active',
        membership: { ...membership, endDate: '2027-03-31' },
      } satisfies ManagedMember
      let activeMembers = [first, paused, plain]
      await page.route('**/api/admin/dojos/*/members*', (route) =>
        route.fulfill({
          json: { ...directory, members: activeMembers, today },
        }),
      )
      await page.goto('/admin/suwon/members')
      const list = page.getByRole('region', { name: '회원 목록 표' })
      const tags = [
        list.getByRole('button', { name: '회원권 예약', exact: true }),
        list.getByRole('button', { name: '휴회 예약', exact: true }),
      ]
      const firstRow = list.locator(touch ? 'article' : 'tbody tr').filter({ hasText: first.name })
      const layout = await firstRow.boundingBox()
      expect(layout).toBeTruthy()
      if (!touch) {
        const headings = await list.getByRole('columnheader').allTextContents()
        expect(headings.slice(1, 3)).toEqual(['상태', '예약'])
        await tags[0].hover()
      }
      if (touch) {
        const fields = await firstRow.locator('dt').allTextContents()
        expect(fields.slice(0, 2)).toEqual(['상태', '예약'])
        await tags[0].tap()
      }
      const tip = page.getByRole('tooltip')
      await expect(tip).toHaveText(/가상 다음 3개월권.*2027-03-01 ~ 2027-05-31/)
      const tooltip = await tip.boundingBox()
      expect(tooltip).toBeTruthy()
      if (tooltip) {
        expect(tooltip.x).toBeGreaterThanOrEqual(0)
        expect(tooltip.x + tooltip.width).toBeLessThanOrEqual(width)
        expect(tooltip.y).toBeGreaterThanOrEqual(0)
        expect(tooltip.y + tooltip.height).toBeLessThanOrEqual(750)
      }
      expect((await firstRow.boundingBox())?.height).toBe(layout?.height)
      if (touch) await tags[1].tap()
      if (!touch) {
        await page.mouse.move(width - 2, 2)
        await tags[0].focus()
        await expect(tip).toBeVisible()
        await page.keyboard.press('Escape')
        await expect(tip).toHaveCount(0)
        await tags[1].hover()
      }
      await expect(tip).toHaveText('2027-02-26 ~ 2027-02-27')
      await list.getByRole('link', { name: plain.name }).focus()
      await page.keyboard.press('Escape')
      const plainRow = list.locator(touch ? 'article' : 'tbody tr').filter({ hasText: plain.name })
      await expect(plainRow.getByRole('button', { name: /예약/ })).toHaveCount(0)
      await expect(tip).toHaveCount(0)
      const sort = page.getByRole('combobox', { name: '정렬', exact: true })
      await sort.selectOption('expiry')
      await expect(list.getByRole('link')).toHaveText([paused.name, plain.name, first.name])
      await expect(firstRow.getByText('2027-02-28')).toBeVisible()
      activeMembers = [{ ...first, reservation: undefined }, paused, plain]
      await page.reload()
      await expect(list.getByRole('link')).toHaveText([first.name, paused.name, plain.name])
    } finally {
      await context.close()
    }
  })
}

test('#370 같은 실제 결제일의 현재권·환불한 예약권·재예약권을 이력에서 구분한다', async ({
  page,
}) => {
  await page.setViewportSize({ width: 768, height: 740 })
  const membership = previousPurchasePeriod('months', '2027-02-28', '2027-02-01')
  const current: ManagedMember = {
    ...member,
    status: 'active',
    currentPeriodVersion: 1,
    membership,
    reservation: {
      type: 'membership',
      periodId: 'period-c',
      periodVersion: 1,
      productName: '가상 재예약 개월권',
      startDate: '2027-03-01',
      endDate: '2027-03-31',
    },
  }
  const today = '2027-02-25'
  await mockPurchaseDetail(page, () => ({ current, today }))
  const periods = [
    { id: 'period-c', startDate: '2027-03-01', endDate: '2027-03-31', status: 'active' },
    { id: 'period-b', startDate: '2027-03-01', endDate: '2027-03-31', status: 'refunded' },
    {
      id: membership.id,
      startDate: membership.startDate,
      endDate: membership.endDate,
      status: 'active',
    },
  ] satisfies MemberHistory['periods']
  const purchasedAt = '2027-02-25T03:00:00.000Z'
  const recording = {
    recordedBy: '합성 관리자',
    recordedById: 'synthetic-member-admin',
    recordedAt: purchasedAt,
  }
  const purchases = periods.map((period, index) => ({
    id: 'purchase-' + period.id,
    periodId: period.id,
    productName: ['가상 재예약 개월권', '가상 환불 예약권', '가상 현재권'][index],
    durationMonths: 1,
    calculatedStartDate: period.startDate,
    calculatedEndDate: period.endDate,
    salesTerms: '합성 1개월',
    salesTermsSnapshotJson: createPurchaseSalesTerms({
      durationMonths: 1,
      salesTerms: '합성 1개월',
    }),
    ...recording,
    purchasedAt,
  }))
  const payments = purchases.map((purchase) => ({
    id: 'payment-' + purchase.id,
    purchaseId: purchase.id,
    method: 'cash' as const,
    paidAt: purchasedAt,
    ...recording,
    actualPaidDate: today,
    note: '',
  }))
  let visiblePayments = payments
  await page.route(`**/members/${member.id}/history`, (route) =>
    route.fulfill({
      json: {
        branchId: member.branchId,
        memberId: member.id,
        periods,
        purchases,
        payments: visiblePayments,
        refunds: [
          {
            ...recording,
            id: 'refund-b',
            periodId: 'period-b',
            refundDate: today,
            reservationPayment: 'uncollected',
            reason: '관리자 오등록',
          },
          {
            ...recording,
            id: 'refund-paid',
            periodId: 'period-paid',
            refundDate: today,
            reservationPayment: 'collected',
            reason: '실제 카드 취소',
          },
        ],
        pauses: [],
        changes: [],
      } satisfies MemberHistory,
    }),
  )
  await page.goto(`/admin/suwon/members/${member.id}`)
  const purchasesTable = page.getByRole('table', { name: '구매 이력' })
  await expect(
    purchasesTable.getByRole('row').filter({ hasText: '가상 재예약 개월권' }),
  ).toContainText('예약 회원권')
  await expect(
    purchasesTable.getByRole('row').filter({ hasText: '가상 환불 예약권' }),
  ).toContainText('환불 · 이용 중지')
  await openMembershipHistory(page, '결제 이력')
  const paymentsTable = page.getByRole('table', { name: '결제 이력' })
  const rebooked = paymentsTable.getByRole('row').filter({ hasText: '가상 재예약 개월권' })
  await expect(rebooked).toContainText('예약 회원권')
  await expect(rebooked).toContainText('2027-03-01 ~ 2027-03-31')
  await expect(paymentsTable.getByRole('row').filter({ hasText: '가상 현재권' })).toContainText(
    '현재 관리 기간',
  )
  await expect(
    paymentsTable.getByRole('row').filter({ hasText: '가상 환불 예약권' }),
  ).toContainText('환불 · 이용 중지')
  await openMembershipHistory(page, '이용기간 이력')
  const periodsTable = page.getByRole('table', { name: '이용기간 이력' })
  await expect(periodsTable.getByRole('row').filter({ hasText: '예약 회원권' })).toContainText(
    '2027-03-31',
  )
  await openMembershipHistory(page, '환불 이력')
  const refundTable = page.getByRole('table', { name: '환불 이력' })
  const uncollected = refundTable.getByRole('row').filter({ hasText: '관리자 오등록' })
  const collected = refundTable.getByRole('row').filter({ hasText: '실제 카드 취소' })
  await expect(uncollected.getByRole('cell').nth(0)).toHaveText('예약 회원권 환불')
  await expect(uncollected.getByRole('cell').nth(2)).toHaveText('—')
  await expect(uncollected.getByRole('cell').nth(3)).toHaveText('—')
  await expect(collected.getByRole('cell').nth(0)).toHaveText('예약 회원권 환불')
  await expect(collected.getByRole('cell').nth(2)).toHaveText(today)
  await expect(collected.getByRole('cell').nth(3)).toHaveText('—')
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(768)

  visiblePayments = payments.slice(0, 1)
  await page.reload()
  await openMembershipHistory(page, '결제 이력')
  await expect(paymentsTable.getByRole('row')).toHaveCount(2)
  await expect(rebooked).toContainText('예약 회원권')
  await expect(rebooked).toContainText('2027-03-01 ~ 2027-03-31')

  visiblePayments = payments.slice(1, 2)
  await page.reload()
  await openMembershipHistory(page, '결제 이력')
  await expect(paymentsTable.getByRole('row')).toHaveCount(2)
  await expect(
    paymentsTable.getByRole('row').filter({ hasText: '가상 환불 예약권' }),
  ).toContainText('환불 · 이용 중지')
})
