import { expect, test, type Page } from '@playwright/test'
import type { AdminSession } from '../../src/domain/admin.ts'
import type { MemberPage } from '../../src/domain/memberManagement.ts'

const BRANCH = { id: 'rouge-suwon', slug: 'suwon', name: '수원점' }
const TODAY = '2026-10-07'

function directory(name: string): MemberPage & { environment: 'test' } {
  return {
    branchId: BRANCH.id,
    today: TODAY,
    environment: 'test',
    pagination: { page: 1, pageSize: 20, hasMore: false },
    members: [
      {
        id: 'synthetic-navigation-member',
        branchId: BRANCH.id,
        name,
        phone: '01000001234',
        belt: 'white',
        stripes: 0,
        registeredDate: TODAY,
        note: '',
        withdrawnAt: null,
        version: 1,
        status: 'none',
      },
    ],
  }
}

function gate() {
  let release: () => void = () => undefined
  const waiting = new Promise<void>((resolve) => {
    release = resolve
  })
  return { waiting, release }
}

async function authentication(page: Page) {
  const state = { checks: 0, hold: false }
  const pending = gate()
  const session: AdminSession = {
    admin: {
      id: 'synthetic-navigation-admin',
      name: '가상 전환 관리자',
      email: 'navigation@example.test',
      role: 'branch_admin',
      version: 1,
    },
    dojos: [BRANCH],
    csrfToken: 'synthetic-navigation-csrf',
    expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
  }
  await page.route('**/api/admin/auth/config', (route) =>
    route.fulfill({
      json: {
        enabled: true,
        configured: true,
        previewEnabled: false,
        clientId: 'synthetic-navigation-client',
      },
    }),
  )
  await page.route('**/api/admin/me', async (route) => {
    state.checks += 1
    if (state.hold) await pending.waiting
    await route.fulfill({ json: session }).catch(() => undefined)
  })
  return { state, release: pending.release }
}

test('메뉴와 뒤로·앞으로 이동은 문서·인증 확인을 반복하지 않고 공통 프레임을 유지한다', async ({
  page,
}) => {
  const auth = await authentication(page)
  let documents = 0
  page.on('request', (request) => {
    if (request.resourceType() === 'document') documents += 1
  })
  await page.route('**/api/admin/dojos/rouge-suwon/members?*', (route) =>
    route.fulfill({ json: directory('가상 전환 회원') }),
  )
  await page.route('**/api/admin/dojos/rouge-suwon/dashboard?*', (route) =>
    route.fulfill({
      json: {
        branchId: BRANCH.id,
        today: TODAY,
        expiryThrough: '2026-10-14',
        attendanceCount: 7,
        activeCount: 11,
        expiringCount: 0,
        members: [],
        pagination: { page: 1, pageSize: 20, hasMore: false },
      },
    }),
  )
  await page.goto('/admin/suwon/members')
  await expect(page.getByRole('cell', { name: '가상 전환 회원', exact: true })).toBeVisible()
  const shell = await page.locator('.admin-shell').elementHandle()
  const header = await page.locator('.topbar').elementHandle()
  const checks = auth.state.checks
  await page.getByRole('link', { name: '도장 현황', exact: true }).click()
  await expect(page.getByRole('article', { name: '오늘 출석 인원' })).toContainText('7명')
  await page.goBack()
  await expect(page.getByRole('cell', { name: '가상 전환 회원', exact: true })).toBeVisible()
  await page.goForward()
  await expect(page.getByRole('article', { name: '오늘 출석 인원' })).toContainText('7명')
  expect(await shell?.evaluate((element) => element.isConnected)).toBe(true)
  expect(await header?.evaluate((element) => element.isConnected)).toBe(true)
  expect(auth.state.checks).toBe(checks)
  expect(documents).toBe(1)
})

test('동일 권한 버전의 재확인도 이전 조회와 개인정보를 폐기하고 새 응답만 표시한다', async ({
  page,
}) => {
  const auth = await authentication(page)
  const previous = gate()
  const state = { phase: 'ready', held: 0, finished: 0 }
  await page.route('**/api/admin/dojos/rouge-suwon/members?*', async (route) => {
    const phase = state.phase
    if (phase === 'held') {
      state.held += 1
      await previous.waiting
    }
    const name = phase === 'held' ? '가상 폐기할 회원' : '가상 현재 회원'
    await route.fulfill({ json: directory(name) }).catch(() => undefined)
    if (phase === 'held') state.finished += 1
  })
  try {
    await page.goto('/admin/suwon/members')
    await expect(page.getByRole('cell', { name: '가상 현재 회원', exact: true })).toBeVisible()
    state.phase = 'held'
    await page.getByRole('textbox', { name: '회원 이름 또는 전화번호 검색' }).fill('가상')
    await expect.poll(() => state.held).toBeGreaterThan(0)
    auth.state.hold = true
    const checks = auth.state.checks
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await expect.poll(() => auth.state.checks).toBeGreaterThan(checks)
    await expect(page.getByText('가상 전환 관리자', { exact: true })).toHaveCount(0)
    await expect(page.getByRole('combobox', { name: '관리 지점' })).toHaveCount(0)
    await expect(page.getByRole('table')).toHaveCount(0)
    state.phase = 'fresh'
    auth.release()
    await expect(page.getByRole('cell', { name: '가상 현재 회원', exact: true })).toBeVisible()
    previous.release()
    await expect.poll(() => state.finished).toBe(state.held)
    await expect(page.getByText('가상 폐기할 회원', { exact: true })).toHaveCount(0)
    await expect(page.getByRole('progressbar', { name: '페이지 로딩' })).toHaveCount(0)
  } finally {
    previous.release()
    auth.release()
  }
})

test('인증 재확인은 열린 등록 초안과 업무 조작을 즉시 숨긴다', async ({ page }) => {
  const auth = await authentication(page)
  await page.route('**/api/admin/dojos/rouge-suwon/members?*', (route) =>
    route.fulfill({ json: directory('가상 전환 회원') }),
  )
  try {
    await page.goto('/admin/suwon/members')
    await page.getByRole('button', { name: '회원 등록', exact: true }).click()
    await page.getByRole('textbox', { name: '이름', exact: true }).fill('가상 비공개 초안')
    auth.state.hold = true
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(page.getByRole('textbox')).toHaveCount(0)
    await expect(page.getByRole('button', { name: '회원 저장', exact: true })).toHaveCount(0)
    await expect(page.getByRole('heading', { name: '로그인 상태 확인' })).toBeVisible()
    auth.release()
    await expect(page.getByRole('cell', { name: '가상 전환 회원', exact: true })).toBeVisible()
    await expect(page.getByRole('dialog')).toHaveCount(0)
  } finally {
    auth.release()
  }
})
