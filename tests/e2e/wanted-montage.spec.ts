import { adminSaveRetryDialog } from './dialog-actions.ts'
import { expectMemberPhone, fillMemberPhone } from './member-phone-field.ts'
import { expect, test, type Page, type TestInfo } from '@playwright/test'
import { contrastRatio } from './colorContrast.js'
import type { AdminSession } from '../../src/domain/admin.ts'
import type { ManagedMember } from '../../src/domain/memberManagement.ts'

const PROFILE: ManagedMember = {
  id: 'synthetic-wanted-member',
  branchId: 'rouge-suwon',
  name: '가상 김수련',
  phone: '01000001234',
  registeredDate: '2026-10-07',
  note: '가상 디자인 비교 메모\n두 번째 줄',
  belt: 'white',
  stripes: 0,
  version: 1,
  withdrawnAt: null,
  status: 'none',
  currentPeriodVersion: null,
}
const DIRECTORY = {
  branchId: PROFILE.branchId,
  members: [PROFILE],
  today: '2026-10-07',
  environment: 'test',
}

/** 개인정보와 외부 인증 없이 기존 회원 화면의 실제 동작을 열어 시범 스타일을 비교한다. */
async function prepareMemberScreens(page: Page) {
  const session: AdminSession = {
    admin: {
      id: 'synthetic-wanted-admin',
      name: '가상 관리자',
      email: 'wanted@example.test',
      role: 'branch_admin',
      version: 1,
    },
    dojos: [{ id: PROFILE.branchId, slug: 'suwon', name: '수원점' }],
    csrfToken: 'synthetic-wanted-csrf',
    expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
  }
  await page.route('**/api/admin/auth/config', (route) =>
    route.fulfill({
      json: {
        enabled: true,
        configured: true,
        previewEnabled: false,
        clientId: 'synthetic-wanted-client',
      },
    }),
  )
  await page.route('**/api/admin/me', (route) => route.fulfill({ json: session }))
  await page.route('**/api/admin/dojos/rouge-suwon/members?*', (route) =>
    route.fulfill({ json: DIRECTORY }),
  )
  await page.route('**/members/synthetic-wanted-member/history', (route) =>
    route.fulfill({
      json: {
        branchId: PROFILE.branchId,
        memberId: PROFILE.id,
        periods: [],
        purchases: [],
        payments: [],
        refunds: [],
        pauses: [],
        changes: [],
      },
    }),
  )
  await page.route('**/members/synthetic-wanted-member/changes', (route) =>
    route.fulfill({
      json: {
        branchId: PROFILE.branchId,
        memberId: PROFILE.id,
        entries: [],
      },
    }),
  )
  await page.route('**/api/admin/dojos/rouge-suwon/members/synthetic-wanted-member', (route) =>
    route.fulfill({
      json: {
        branchId: PROFILE.branchId,
        member: PROFILE,
        today: DIRECTORY.today,
        environment: 'test',
      },
    }),
  )
}

/** 같은 자료·크기·상태의 변경 전후 캡처를 파일명으로 대응시킨다. */
async function capture(page: Page, info: TestInfo, scene: string, width: number) {
  await page.evaluate(() => document.fonts.ready)
  await page.screenshot({
    path: info.outputPath(`${scene}-${width}.png`),
    fullPage: true,
    animations: 'disabled',
  })
}

for (const width of [1280, 820, 390]) {
  test(`회원 목록 정상·검색·빈 상태·실패·로딩 비교 ${width}`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 })
    await prepareMemberScreens(page)
    await page.goto('/admin/suwon/members')
    await expect(
      page.locator('.member-results').getByText(PROFILE.name, { exact: true }),
    ).toBeVisible()
    await page.evaluate(() => document.fonts.ready)
    const table = page.getByRole('region', { name: '회원 목록 표', exact: true })
    const dataCell = table.getByRole(width <= 760 ? 'heading' : 'cell', {
      name: PROFILE.name,
      exact: true,
    })
    await expect(dataCell).toHaveCSS('font-size', width <= 760 ? '16px' : '14px')
    await expect(dataCell).toHaveCSS('line-height', width <= 760 ? '24px' : '20px')
    const registrationButton = page.getByRole('button', { name: '회원 등록', exact: true })
    await expect(registrationButton).toHaveCSS('font-size', '14px')
    await expect(registrationButton).toHaveCSS('line-height', '20px')
    await expect(registrationButton).toHaveCSS('font-weight', '600')
    if (width > 760) {
      await expect(table.getByRole('columnheader').first()).toHaveCSS('font-size', '12px')
      await expect(table.getByRole('columnheader').first()).toHaveCSS('line-height', '18px')
      const rowHeight = await table
        .locator('tbody tr')
        .first()
        .evaluate((row) => row.getBoundingClientRect().height)
      expect(rowHeight).toBeGreaterThanOrEqual(44)
      expect(rowHeight).toBeLessThanOrEqual(48)
    }
    const detailBounds = await table.getByRole('link', { name: `${PROFILE.name}` }).boundingBox()
    expect(detailBounds?.width).toBeGreaterThanOrEqual(44)
    expect(detailBounds?.height).toBeGreaterThanOrEqual(44)
    await capture(page, info, 'list-normal', width)
    await page.getByRole('textbox', { name: '회원 이름 또는 전화번호 검색' }).fill('김수련')
    await expect(
      page.locator('.member-results').getByText(PROFILE.name, { exact: true }),
    ).toBeVisible()
    await capture(page, info, 'list-search', width)
    await page.route('**/api/admin/dojos/rouge-suwon/members?*', (route) =>
      route.fulfill({ json: { ...DIRECTORY, members: [] } }),
    )
    await page.reload()
    await expect(page.getByRole('heading', { name: '검색 결과가 없습니다' })).toBeVisible()
    await capture(page, info, 'list-empty', width)
    await page.route('**/api/admin/dojos/rouge-suwon/members?*', (route) =>
      route.fulfill({ status: 503, json: { code: 'DATABASE_UNAVAILABLE' } }),
    )
    await page.reload()
    await expect(page.getByRole('alert')).toBeVisible()
    await capture(page, info, 'list-error', width)
    let release: () => void = () => undefined
    const waiting = new Promise<void>((resolve) => {
      release = resolve
    })
    await page.route('**/api/admin/dojos/rouge-suwon/members?*', async (route) => {
      await waiting
      await route.fulfill({ json: DIRECTORY }).catch(() => undefined)
    })
    try {
      await page.reload()
      await expect(page.getByText('회원 정보를 불러오는 중입니다.', { exact: true })).toBeVisible()
      await capture(page, info, 'list-loading', width)
    } finally {
      release()
    }
  })

  for (const operation of ['register', 'edit']) {
    test(`회원 ${operation} 모달 상태·닫기 보호 비교 ${width}`, async ({ page }, info) => {
      await page.setViewportSize({ width, height: width === 1280 ? 900 : 844 })
      await prepareMemberScreens(page)
      const editing = operation === 'edit'
      const title = editing ? '회원 정보 수정' : '회원 등록'
      const path = editing ? '/admin/suwon/members/synthetic-wanted-member' : '/admin/suwon/members'
      await page.goto(path)
      await page.getByRole('button', { name: title, exact: true }).click()
      const dialog = page.getByRole('dialog', { name: title, exact: true })
      await expect(dialog).toBeVisible()
      if (editing) await expect(dialog).toHaveAttribute('data-state', 'open')
      if (!editing) await expect(dialog).toHaveJSProperty('open', true)
      await expect(dialog.getByLabel('이름', { exact: true })).toBeFocused()
      await capture(page, info, `${operation}-normal`, width)
      const name = dialog.getByLabel('이름', { exact: true })
      await expect(name).toHaveCSS('font-size', width === 390 ? '16px' : '14px')
      await expect(name).toHaveCSS('line-height', width === 390 ? '24px' : '20px')
      await name.fill('가상 김수련')
      await fillMemberPhone(dialog, '01000001234')
      await dialog.getByRole('textbox', { name: '메모', exact: true }).fill('저장 전 합성 메모')
      const endpoint = editing
        ? '**/api/admin/dojos/rouge-suwon/members/synthetic-wanted-member'
        : '**/api/admin/dojos/rouge-suwon/members'
      await page.route(endpoint, (route) =>
        route.fulfill({ status: 400, json: { code: 'INVALID_INPUT' } }),
      )
      const save = dialog.getByRole('button', {
        name: '저장',
        exact: true,
      })
      await save.click()
      await expect(dialog.getByRole('alert')).toBeVisible()
      await expect(name).toBeEnabled()
      await capture(page, info, `${operation}-invalid`, width)
      let release: () => void = () => undefined
      const waiting = new Promise<void>((resolve) => {
        release = resolve
      })
      await page.route(endpoint, async (route) => {
        await waiting
        await route
          .fulfill({ status: 503, json: { code: 'DATABASE_UNAVAILABLE' } })
          .catch(() => undefined)
      })
      try {
        await save.click()
        await expect(name).toBeDisabled()
        await expect(dialog.getByRole('button', { name: '닫기', exact: true })).toBeDisabled()
        await capture(page, info, `${operation}-saving`, width)
        release()
        await expect(adminSaveRetryDialog(page)).toBeVisible()
        await expect(
          adminSaveRetryDialog(page).getByRole('button', {
            name: '같은 요청 다시 보내기',
            exact: true,
          }),
        ).toBeEnabled()
        await dialog.press('Escape')
        await expect(dialog).toBeVisible()
        await expect(name).toHaveValue('가상 김수련')
        await expect(name).toBeDisabled()
        await capture(page, info, `${operation}-unconfirmed`, width)
      } finally {
        release()
      }
    })
  }
}

test('중립 입력·버튼의 기본 스타일과 native 등록 모달의 포커스 유지', async ({ page }) => {
  await prepareMemberScreens(page)
  await page.goto('/admin/suwon/members')
  const trigger = page.getByRole('button', { name: '회원 등록', exact: true })
  await expect(trigger).toBeEnabled()
  await expect(trigger).toHaveCSS('border-top-width', '0px')
  await expect(page.getByRole('button', { name: '이전 페이지', exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: '다음 페이지', exact: true })).toHaveCount(0)
  await expect(trigger).toHaveCSS('background-color', 'rgb(23, 23, 23)')
  await expect(trigger).toHaveCSS('border-radius', '16px')
  await trigger.click()
  const dialog = page.getByRole('dialog', { name: '회원 등록', exact: true })
  await expect(dialog).toHaveJSProperty('tagName', 'DIALOG')
  const field = dialog.getByLabel('이름', { exact: true })
  await expect(field).toBeFocused()
  await expect(dialog.locator('[data-slot="input"]')).toHaveCount(5)
  await expect(dialog.getByRole('combobox', { name: '전화번호 앞번호' })).toHaveValue('010')
  await expect(dialog.getByLabel('메모', { exact: true })).toHaveJSProperty('tagName', 'INPUT')
  const fields = dialog.locator('[data-slot="input"], [data-slot="native-select"]')
  for (const input of await fields.all()) {
    expect((await input.boundingBox())?.height).toBeGreaterThanOrEqual(44)
  }
  await expect(field).toHaveCSS('outline-style', 'solid')
  await expect(field).toHaveCSS('outline-width', '1px')
  await expect(field).toHaveCSS('outline-offset', '-1px')
  await expect(field).toHaveCSS('box-shadow', 'none')
  await dialog.press('Escape')
  await expect(dialog).not.toBeVisible()
  await expect(trigger).toBeFocused()
})

test('중립 필드의 식별 경계와 이름·전화·날짜·메모 포커스는 흰 모달에서 3:1을 충족한다', async ({
  page,
}) => {
  await prepareMemberScreens(page)
  await page.goto('/admin/suwon/members')
  await page.getByRole('button', { name: '회원 등록', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '회원 등록', exact: true })
  const background = await dialog.evaluate((element) => getComputedStyle(element).backgroundColor)
  expect(background).toBe('rgb(255, 255, 255)')

  for (const label of ['이름', '전화번호 가운데', '전화번호 마지막', '등록일', '메모']) {
    const field = dialog.getByLabel(label, { exact: true })
    await field.focus()
    const appearance = await field.evaluate((element) => {
      const style = getComputedStyle(element)
      return {
        borderColor: style.borderColor,
        borderStyle: style.borderStyle,
        borderWidth: style.borderWidth,
        background: style.backgroundColor,
        outlineWidth: style.outlineWidth,
        outlineStyle: style.outlineStyle,
        outlineColor: style.outlineColor,
        outlineOffset: style.outlineOffset,
        boxShadow: style.boxShadow,
      }
    })
    expect(appearance.background).toBe('rgb(240, 240, 240)')
    expect(contrastRatio(appearance.borderColor, appearance.background)).toBeGreaterThanOrEqual(3)
    expect(appearance.borderStyle).toBe('solid')
    expect(appearance.borderWidth).toBe('1px')
    expect(contrastRatio(appearance.borderColor, background)).toBeGreaterThanOrEqual(3)
    expect(appearance.outlineStyle).toBe('solid')
    expect(appearance.outlineWidth).toBe('1px')
    expect(appearance.outlineOffset).toBe('-1px')
    expect(appearance.boxShadow).toBe('none')
    expect(contrastRatio(appearance.outlineColor, background)).toBeGreaterThanOrEqual(3)
  }
})

for (const width of [1280, 390, 320]) {
  test(`수정 모달의 긴 메모 표시·붙여넣기·원문 저장 ${width}`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: width === 1280 ? 900 : 844 })
    await prepareMemberScreens(page)
    const longNote = Array.from(
      { length: 12 },
      (_, index) =>
        `가상 메모 ${index + 1}: 업무 화면의 긴 메모와 줄바꿈·입력·스크롤을 확인하는 테스트 자료입니다.`,
    ).join('\n')
    const pastedNote = '새 메모 '.repeat(140).trim()
    const writes: unknown[] = []
    let profile = { ...PROFILE, note: longNote }
    await page.route('**/api/admin/dojos/rouge-suwon/members/synthetic-wanted-member', (route) => {
      if (route.request().method() === 'PATCH') {
        const payload: unknown = route.request().postDataJSON()
        writes.push(payload)
        const note = writes.length === 1 ? longNote : pastedNote
        expect(payload).toMatchObject({ name: '가상 이름 변경', note, version: profile.version })
        profile = { ...profile, name: '가상 이름 변경', note, version: profile.version + 1 }
        return route.fulfill({
          json: { branchId: profile.branchId, targetId: profile.id, version: profile.version },
        })
      }
      return route.fulfill({
        json: {
          branchId: profile.branchId,
          member: profile,
          today: DIRECTORY.today,
          environment: 'test',
        },
      })
    })
    await page.goto('/admin/suwon/members/synthetic-wanted-member')
    await page.getByRole('button', { name: '회원 정보 수정', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: '회원 정보 수정', exact: true })
    const memo = dialog.getByRole('textbox', { name: '메모', exact: true })
    await expect(memo).toHaveJSProperty('tagName', 'INPUT')
    await expect(memo).toHaveValue(longNote.split('\n').join(' '))
    const save = dialog.getByRole('button', { name: '저장', exact: true })
    await dialog.getByLabel('이름', { exact: true }).fill('가상 이름 변경')
    await save.click()
    await expect(dialog).toBeHidden()
    await expect(page.getByRole('heading', { name: '가상 이름 변경', exact: true })).toBeVisible()
    await page.getByRole('button', { name: '회원 정보 수정', exact: true }).click()
    await expect(memo).toHaveValue(longNote.split('\n').join(' '))
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
    await page.evaluate((value) => navigator.clipboard.writeText(value), pastedNote)
    await memo.focus()
    await memo.press('ControlOrMeta+A')
    await memo.press('ControlOrMeta+V')
    await expect(memo).toHaveValue(pastedNote)
    await page.evaluate(() => navigator.clipboard.writeText(''))
    await save.scrollIntoViewIfNeeded()
    await expect(save).toBeInViewport()
    await expect(save).toBeEnabled()
    expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
      true,
    )
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await capture(page, info, 'edit-long-note', width)
    await save.click()
    await expect(dialog).toBeHidden()
    expect(writes).toHaveLength(2)
  })
}

for (const width of [1280, 390]) {
  test(`사이드바의 Rhea 중립 색상·아이콘·기존 탐색 유지 ${width}`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 })
    await prepareMemberScreens(page)
    await page.goto('/admin/suwon/members')
    await expect(
      page.locator('.member-results').getByText(PROFILE.name, { exact: true }),
    ).toBeVisible()
    if (width === 390)
      await page.getByRole('button', { name: '관리자 메뉴 열기', exact: true }).click()
    const menu = page.getByRole('navigation', { name: '관리자 메뉴', exact: true })
    const active = menu.getByRole('link', { name: '회원 관리', exact: true })
    await expect(active).toHaveAttribute('aria-current', 'page')
    await expect(active).toHaveCSS(
      'background-color',
      width === 390 ? 'rgb(245, 245, 245)' : 'rgb(255, 255, 255)',
    )
    await expect(active).toHaveCSS('color', 'rgb(23, 23, 23)')
    await expect(active.locator('svg')).toHaveCSS('stroke', 'rgb(23, 23, 23)')
    await expect(menu.getByRole('link', { name: '기본 설정', exact: true })).not.toHaveAttribute(
      'aria-current',
      'page',
    )
    await page.keyboard.press('Tab')
    await active.focus()
    await expect(active).toBeFocused()
    await expect(active).toHaveCSS('outline-style', 'solid')
    await active.press('Enter')
    await expect(page).toHaveURL(/\/admin\/suwon\/members$/)
    if (width === 390) await page.keyboard.press('Escape')
    await expect(page.getByRole('heading', { name: '회원 관리', exact: true })).toBeVisible()
    await page.getByRole('heading', { name: '회원 관리', exact: true }).click()
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth),
    ).toBe(false)
    await capture(page, info, 'sidebar-brand', width)
  })
}

for (const width of [1280, 768, 390, 320]) {
  test(`표면 비교 회원 목록·등록 ${width}`, async ({ page }, info) => {
    const height = width <= 390 ? 844 : 900
    await page.setViewportSize({ width, height })
    await prepareMemberScreens(page)
    await page.goto('/admin/suwon/members')
    await expect(
      page.locator('.member-results').getByText(PROFILE.name, { exact: true }),
    ).toBeVisible()
    const search = page.getByRole('textbox', { name: '회원 이름 또는 전화번호 검색' })
    await expect(search).toBeInViewport()
    await expect(search.locator('..')).toHaveCSS('border-radius', '16px')
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await capture(page, info, 'surfaces-members', width)
    await page.getByRole('button', { name: '회원 등록', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: '회원 등록', exact: true })
    await expect(dialog).toHaveCSS('border-radius', '24px')
    await expect(dialog.getByLabel('이름', { exact: true })).toBeFocused()
    const close = dialog.getByRole('button', { name: '닫기', exact: true })
    const closeBounds = await close.boundingBox()
    expect(closeBounds?.width).toBeGreaterThanOrEqual(44)
    expect(closeBounds?.height).toBeGreaterThanOrEqual(44)
    await capture(page, info, 'surfaces-register', width)
    await dialog.press('Escape')
    await expect(dialog).not.toBeVisible()
  })
}

for (const width of [1280, 390]) {
  test(`공식 표면·사이드바 가독성·모달 유지 ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 })
    await prepareMemberScreens(page)
    await page.goto('/admin/suwon/members')
    await expect(page.getByRole('heading', { name: '회원 관리', exact: true })).toBeVisible()
    await expect(page.locator('html')).toHaveCSS('background-color', 'rgb(255, 255, 255)')
    if (width === 390) {
      await page.getByRole('button', { name: '관리자 메뉴 열기', exact: true }).click()
      await expect(page.locator('.mobile-navigation-panel')).toHaveCSS(
        'background-color',
        'rgb(255, 255, 255)',
      )
      await page.keyboard.press('Escape')
    }
    if (width === 1280)
      await expect(page.locator('.sidebar')).toHaveCSS('background-color', 'rgb(245, 245, 245)')
    const brand = page.locator(width === 390 ? '.topbar .brand' : '.admin-brand')
    await expect(brand).toHaveCSS('color', 'rgb(23, 23, 23)')
    await expect(page.locator('.topbar')).toHaveCSS('background-color', 'rgb(255, 255, 255)')
    const headerBounds = await page.locator('.topbar').boundingBox()
    expect(headerBounds).not.toBeNull()
    if (!headerBounds) throw new Error('콘솔 헤더 배치 관측 실패')
    const brandBounds = await brand.boundingBox()
    if (!brandBounds) throw new Error('브랜드 배치 관측 실패')
    expect(headerBounds.x).toBe(width === 390 ? 0 : brandBounds.x + brandBounds.width)
    expect(headerBounds.x + headerBounds.width).toBe(
      await page.evaluate(() => document.body.clientWidth),
    )
    if (width === 1280) {
      const sidebarBounds = await page.locator('.sidebar').boundingBox()
      if (!sidebarBounds) throw new Error('콘솔 메뉴 배치 관측 실패')
      expect(sidebarBounds.y).toBeGreaterThanOrEqual(headerBounds.y + headerBounds.height)
    }
    if (width === 390) {
      await expect(page.locator('.sidebar')).toHaveCount(0)
      expect(headerBounds.height).toBe(64)
    }
    const branchSelect = page.getByRole('combobox', { name: '관리 지점', exact: true })
    await expect(branchSelect).toBeVisible()
    await expect(branchSelect).toHaveValue('suwon')
    expect(
      await branchSelect.evaluate((element) => element.getBoundingClientRect().height),
    ).toBeGreaterThanOrEqual(44)
    await expect(brand).toHaveCount(1)
    const trigger = page.getByRole('button', { name: '회원 등록', exact: true })
    await trigger.click()
    const dialog = page.getByRole('dialog', { name: '회원 등록', exact: true })
    await expect(dialog).toHaveCSS('background-color', 'rgb(255, 255, 255)')
    await expect(dialog).toHaveJSProperty('tagName', 'DIALOG')
    await expect(dialog.getByLabel('이름', { exact: true })).toBeFocused()
    await dialog.press('Escape')
    await expect(trigger).toBeFocused()
    expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false)
  })
  for (const screen of [
    { name: 'login', route: '/login' },
    { name: 'dashboard', route: '/admin/suwon' },
    { name: 'settings', route: '/admin/suwon/settings' },
    { name: 'kiosk', route: '/kiosk/suwon' },
  ]) {
    test(`표면 비교 ${screen.name} ${width}`, async ({ page }, info) => {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 })
      await page.goto(screen.route)
      await expect(page.locator('h1')).toBeVisible()
      if (screen.name === 'login') {
        const panel = page.locator('.login-panel')
        const explanation = panel.locator('.login-card > [data-notice-tone=info]')
        await expect(explanation).toContainText('가상 자료 미리보기입니다.')
        await expect(explanation).toHaveCSS('font-size', '12px')
        await expect(explanation).toHaveCSS('line-height', '18px')
        await expect(panel.locator('.login-brand')).toHaveCSS(
          'font-size',
          width === 390 ? '21px' : '28px',
        )
        await expect(panel.getByRole('link', { name: '키오스크 지점 선택' })).toHaveCount(0)
      }
      if (screen.name === 'kiosk') {
        const keys = page.getByRole('button', { name: /^숫자 \d$/ })
        await expect(keys).toHaveCount(10)
        for (const key of await keys.all()) {
          const bounds = await key.boundingBox()
          expect(bounds?.height).toBeGreaterThanOrEqual(48)
          expect(bounds?.width).toBeGreaterThanOrEqual(48)
        }
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(
        false,
      )
      await expect(page.getByRole('progressbar', { name: '페이지 로딩' })).not.toBeVisible()
      await capture(page, info, `surfaces-${screen.name}`, width)
    })
  }
}

test('독립 로그인 오류는 역할 타이포와 재시도 버튼의 실제 조작 영역을 유지한다', async ({
  page,
}) => {
  await page.route('**/api/admin/auth/config', (route) =>
    route.fulfill({ status: 503, json: { code: 'SYNTHETIC_CONFIGURATION_UNAVAILABLE' } }),
  )
  await page.goto('/login')
  const error = page.locator('.login-panel .login-error')
  await expect(error).toBeVisible()
  for (const width of [1280, 820, 390]) {
    await page.setViewportSize({ width, height: 900 })
    await expect(error).toHaveCSS('font-size', '14px')
    await expect(error).toHaveCSS('line-height', '21px')
    const retry = page.getByRole('button', { name: '다시 확인', exact: true })
    const bounds = await retry.boundingBox()
    expect(bounds?.width).toBeGreaterThanOrEqual(44)
    expect(bounds?.height).toBeGreaterThanOrEqual(44)
    await retry.focus()
    await expect(retry).toBeFocused()
    await expect(page.getByRole('link', { name: '키오스크 지점 선택' })).toHaveCount(0)
    expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false)
  }
  await Promise.all([
    page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === '/api/admin/auth/config' && response.status() === 503,
    ),
    page.keyboard.press('Enter'),
  ])
  await expect(error).toBeVisible()
  await expect(page).toHaveURL(/\/login$/)
})

for (const width of [768, 390]) {
  test(`좁은 회원 목록은 메뉴·긴 이름·상세 이동과 키보드 스크롤을 유지한다 ${width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: width === 768 ? 1024 : 844 })
    await prepareMemberScreens(page)
    const longName = '가상 김수련 긴 이름 표시 확인'
    await page.route('**/api/admin/dojos/rouge-suwon/members?*', (route) =>
      route.fulfill({ json: { ...DIRECTORY, members: [{ ...PROFILE, name: longName }] } }),
    )
    await page.goto('/admin/suwon/members')
    const directory = page.getByRole('region', { name: '회원 목록 표', exact: true })
    const memberName = directory.getByRole(width <= 760 ? 'heading' : 'cell', {
      name: longName,
      exact: true,
    })
    const detail = directory.getByRole('link', { name: `${longName}`, exact: true })
    await expect(memberName).toBeInViewport()
    await expect(detail).toBeInViewport()
    expect((await memberName.boundingBox())?.width).toBeGreaterThanOrEqual(160)
    const heading = await page
      .getByRole('heading', { name: '회원 관리', exact: true })
      .boundingBox()
    if (!heading) throw new Error('본문 배치를 관측하지 못했습니다.')
    if (width === 768) {
      const menu = await page.getByRole('navigation', { name: '관리자 메뉴' }).boundingBox()
      if (!menu) throw new Error('메뉴 배치를 관측하지 못했습니다.')
      expect(heading.y).toBeGreaterThanOrEqual(menu.y + menu.height)
    }
    if (width === 390) {
      await expect(
        page.getByRole('button', { name: '관리자 메뉴 열기', exact: true }),
      ).toBeVisible()
      await expect(page.getByRole('navigation', { name: '관리자 메뉴' })).toHaveCount(0)
      const header = await page.locator('.topbar').boundingBox()
      if (!header) throw new Error('모바일 헤더 배치를 관측하지 못했습니다.')
      expect(heading.y).toBeGreaterThanOrEqual(header.y + header.height)
    }
    await directory.focus()
    await expect(directory).toBeFocused()
    await directory.press('ArrowRight')
    if (width > 760) {
      await expect
        .poll(() => directory.evaluate((element) => element.scrollLeft))
        .toBeGreaterThan(0)
    }
    if (width <= 760) {
      expect(await directory.evaluate((element) => element.scrollLeft)).toBe(0)
      await expect(directory.getByText('남은 횟수', { exact: true })).toBeVisible()
    }
    await expect(detail).toBeInViewport()
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await detail.focus()
    await detail.press('Enter')
    await expect(page).toHaveURL(/\/members\/synthetic-wanted-member$/)
  })
}

for (const longName of ['가상 김수련 긴 이름 표시 확인', 'SyntheticLongName'.repeat(5)]) {
  test(`모바일 회원 수정의 긴 이름·전화번호와 닫기·복귀 포커스를 유지한다 ${longName.length}`, async ({
    page,
  }, info) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await prepareMemberScreens(page)
    await page.route('**/api/admin/dojos/rouge-suwon/members/synthetic-wanted-member', (route) =>
      route.fulfill({
        json: {
          branchId: PROFILE.branchId,
          member: { ...PROFILE, name: longName },
          today: DIRECTORY.today,
          environment: 'test',
        },
      }),
    )
    await page.goto('/admin/suwon/members/synthetic-wanted-member')
    const trigger = page.getByRole('button', { name: '회원 정보 수정', exact: true })
    await trigger.click()
    const dialog = page.getByRole('dialog', { name: '회원 정보 수정', exact: true })
    await expect(dialog.getByLabel('이름', { exact: true })).toBeFocused()
    await expect(dialog.getByLabel('이름', { exact: true })).toHaveValue(longName)
    await expectMemberPhone(dialog, PROFILE.phone)
    await expect(dialog.locator('.member-dialog-phone')).toHaveCount(0)
    expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
      true,
    )
    const close = dialog.getByRole('button', { name: '닫기', exact: true })
    await expect(close).toBeInViewport()
    expect((await close.locator('svg').boundingBox())?.width).toBeGreaterThanOrEqual(20)
    await page.screenshot({
      path: info.outputPath(`edit-name-${longName.length}-390.png`),
      fullPage: false,
      animations: 'disabled',
    })
    await dialog.press('Escape')
    await expect(dialog).not.toBeVisible()
    await expect(trigger).toBeFocused()
  })
}
