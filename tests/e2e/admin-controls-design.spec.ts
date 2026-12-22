import { MAINTENANCE_PATH } from '../../src/domain/maintenance.ts'
import { expect, test, type Locator } from '@playwright/test'
import { contrastRatio } from './colorContrast.js'
import type { AttendanceMembersResult } from '../../src/domain/attendanceMembers.ts'
import type { AdminAuthConfiguration, AdminSession } from '../../src/domain/admin.ts'
import { type AdminDashboard } from '../../src/domain/adminDashboard.ts'
import { type MemberList } from '../../src/domain/memberManagement.ts'
import {
  parseAttendanceRangeSearch,
  resolveAttendanceRange,
} from '../../src/domain/adminAttendance.ts'

const TODAY = '2026-10-07'
const MIN_CONTROL_HEIGHT = 44

/** 실제 기본 select와 표시 화살표가 같은 입력을 가리지 않는지 확인한다. */
async function expectSelectAppearance(select: Locator, fontSize = '14px') {
  const appearance = await select.evaluate((element) => {
    if (!(element instanceof HTMLSelectElement)) throw new Error('선택 입력 관측 실패')
    const icon = element.parentElement?.querySelector('svg')
    if (!icon) throw new Error('선택 화살표 관측 실패')
    const style = getComputedStyle(element)
    return {
      fontFamily: style.fontFamily,
      fontSize: style.fontSize,
      height: element.getBoundingClientRect().height,
      iconPointerEvents: getComputedStyle(icon).pointerEvents,
      iconWidth: icon.getBoundingClientRect().width,
      boundary: style.borderTopColor,
      background: style.backgroundColor,
      radius: style.borderRadius,
      foreground: style.color,
    }
  })
  expect(appearance.fontFamily).toContain('Pretendard')
  expect(appearance.fontSize).toBe(fontSize)
  expect(appearance.height).toBeGreaterThanOrEqual(MIN_CONTROL_HEIGHT)
  expect(appearance.iconPointerEvents).toBe('none')
  expect(appearance.iconWidth).toBe(18)
  expect(appearance.radius).toBe('16px')
  expect(appearance.background).toBe('rgb(240, 240, 240)')
  expect(contrastRatio(appearance.foreground, appearance.background)).toBeGreaterThanOrEqual(4.5)
  expect(contrastRatio(appearance.boundary, appearance.background)).toBeGreaterThanOrEqual(3)
}

test('인증 관리자 선택·기간·회원 페이지 컨트롤의 공통 스타일과 실제 조회·지점 이동', async ({
  page,
}, testInfo) => {
  await page.clock.install({ time: new Date(`${TODAY}T03:00:00.000Z`) })
  const authConfiguration: AdminAuthConfiguration = {
    enabled: true,
    configured: true,
    previewEnabled: false,
    clientId: 'synthetic-admin-controls-client',
  }
  const session: AdminSession = {
    admin: {
      id: 'synthetic-admin-controls',
      name: '가상 컨트롤 관리자',
      email: 'controls@example.test',
      role: 'branch_admin',
      version: 1,
    },
    dojos: [
      { id: 'rouge-suwon', slug: 'suwon', name: '수원점' },
      { id: 'rouge-gwangju', slug: 'gwangju', name: '광주점' },
    ],
    csrfToken: 'synthetic-admin-controls-csrf',
    expiresAt: '2026-10-08T00:00:00.000Z',
  }
  const memberQueries: string[] = []
  const attendanceQueries: string[] = []
  const unexpectedApiRequests: string[] = []
  await page.route('**/api/**', (route) => {
    if (new URL(route.request().url()).pathname === MAINTENANCE_PATH) return route.continue()
    unexpectedApiRequests.push(new URL(route.request().url()).pathname)
    return route.fulfill({ status: 404, json: { code: 'SYNTHETIC_ROUTE_REQUIRED' } })
  })
  await page.route('**/api/admin/auth/config', (route) =>
    route.fulfill({ json: authConfiguration }),
  )
  await page.route('**/api/admin/me', (route) => route.fulfill({ json: session }))
  await page.route('**/api/admin/dojos/*/members?*', (route) => {
    const url = new URL(route.request().url())
    memberQueries.push(url.search)
    const directory: MemberList & { environment: 'test' } = {
      branchId: url.pathname.split('/')[4],
      today: TODAY,
      members: [],
      environment: 'test',
    }
    return route.fulfill({ json: directory })
  })
  await page.route('**/api/admin/dojos/*/dashboard', (route) => {
    const url = new URL(route.request().url())
    const dashboard: AdminDashboard = {
      branchId: url.pathname.split('/')[4],
      today: TODAY,
      expiryThrough: '2026-10-14',
      attendanceCount: 0,
      activeCount: 0,
      expiringCount: 0,
      members: [],
    }
    return route.fulfill({ json: dashboard })
  })
  await page.route('**/api/admin/dojos/*/attendances/members?*', (route) => {
    const url = new URL(route.request().url())
    attendanceQueries.push(url.search)
    const rangeSearch = new URLSearchParams(url.searchParams)
    rangeSearch.delete('q')
    rangeSearch.delete('includeExpired')
    rangeSearch.delete('selectedMemberId')
    const requested = resolveAttendanceRange(parseAttendanceRangeSearch(rangeSearch, TODAY), TODAY)
    const result: AttendanceMembersResult = {
      branchId: url.pathname.split('/')[4],
      ...requested,
      today: TODAY,
      q: url.searchParams.get('q') ?? '',
      includeExpired: url.searchParams.get('includeExpired') !== 'false',
      ...(url.searchParams.has('selectedMemberId') ? { excludedSelectedMemberId: null } : {}),
      members: Array.from({ length: 21 }, (_, index) => ({
        memberId: `synthetic-member-${index}`,
        name: `가상 출석 ${index}`,
        phoneLast4: '1234',
        count: requested.startDate <= TODAY && TODAY <= requested.endDate ? 1 : 0,
        expired: false,
      })),
    }
    return route.fulfill({ json: result })
  })
  await page.goto('/admin/suwon/members')
  await expect(page.getByText('검색 결과가 없습니다', { exact: true })).toBeVisible()
  const status = page.getByRole('combobox', { name: '회원권 상태', exact: true })
  const branch = page.getByRole('combobox', { name: '관리 지점', exact: true })
  await expectSelectAppearance(status)
  await expectSelectAppearance(branch)
  const search = page.getByRole('textbox', { name: '회원 이름 또는 전화번호 검색' })
  const searchBoundary = await search.evaluate((element) => {
    const field = element.closest('.search-field')
    if (!field) throw new Error('검색 입력 경계 관측 실패')
    const panel = field.closest('[data-slot="card"].panel')
    if (!panel) throw new Error('검색 입력 표면 관측 실패')
    return {
      boundary: getComputedStyle(field).borderTopColor,
      background: getComputedStyle(panel).backgroundColor,
    }
  })
  expect(contrastRatio(searchBoundary.boundary, searchBoundary.background)).toBeGreaterThanOrEqual(
    3,
  )
  await search.focus()
  await page.keyboard.press('Tab')
  await expect(page.getByRole('button', { name: /회원권 상품/ })).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(status).toBeFocused()
  expect(await status.evaluate((element) => getComputedStyle(element).outlineWidth)).toBe('3px')
  await status.selectOption('none')
  await expect(status).toHaveValue('none')
  await expect.poll(() => memberQueries.at(-1)).toContain('status=none')
  await expect(page.getByRole('navigation', { name: '회원 목록 페이지' })).toHaveCount(0)
  await page.setViewportSize({ width: 390, height: 844 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.screenshot({
    path: testInfo.outputPath('mat-admin-selects-mobile.png'),
    fullPage: true,
  })
  await branch.selectOption('gwangju')
  await expect(page).toHaveURL(/\/admin\/gwangju$/)
  await expect(
    page.getByRole('heading', { name: '7일 이내 만료 예정 회원이 없습니다', exact: true }),
  ).toBeVisible()
  await expect(page.getByText(`${TODAY} · 한국 시간`, { exact: true })).toHaveCount(0)
  await expect(page.getByLabel('오늘 출석 인원')).toContainText('0명')
  await page.getByRole('button', { name: '관리자 메뉴 열기', exact: true }).click()
  await page.getByRole('link', { name: '출석 기록', exact: true }).click()
  await expect(page).toHaveURL(/\/admin\/gwangju\/attendance$/)
  await expect(
    page.getByRole('button', { name: '가상 출석 0 출석 기록 보기', exact: true }),
  ).toBeVisible()
  const date = page.getByLabel('시작일', { exact: true })
  const dateAppearance = await date.evaluate((element) => {
    if (!(element instanceof HTMLInputElement)) throw new Error('날짜 입력 관측 실패')
    const label = element.labels?.[0]
    if (!label) throw new Error('날짜 레이블 관측 실패')
    return {
      type: element.type,
      required: element.required,
      height: element.getBoundingClientRect().height,
      fontSize: getComputedStyle(element).fontSize,
      fontFamily: getComputedStyle(element).fontFamily,
      labelFontSize: getComputedStyle(label).fontSize,
    }
  })
  expect(dateAppearance.type).toBe('date')
  expect(dateAppearance.required).toBe(true)
  expect(dateAppearance.height).toBeGreaterThanOrEqual(MIN_CONTROL_HEIGHT)
  expect(dateAppearance.fontSize).toBe('16px')
  expect(dateAppearance.fontFamily).toContain('Pretendard')
  expect(dateAppearance.labelFontSize).toBe('14px')
  await date.focus()
  await date.press('ArrowRight')
  await expect(date).toHaveCSS('outline-width', '1px')
  await expect(date).toHaveCSS('box-shadow', 'none')
  const attendance = page.getByRole('region', { name: '기간별 출석 기록', exact: true })
  const period = attendance.getByRole('combobox', { name: '조회 기간', exact: true })
  const endDate = attendance.getByLabel('종료일', { exact: true })
  const sort = attendance.getByRole('combobox', { name: '정렬', exact: true })
  const apply = attendance.getByRole('button', { name: '조회', exact: true })
  await expectSelectAppearance(period, '16px')
  await expect(attendance.getByRole('button', { name: /출석 기록 보기$/ })).toHaveCount(21)
  const initialAttendanceRequests = attendanceQueries.length
  expect(initialAttendanceRequests).toBeGreaterThan(0)
  for (const query of attendanceQueries)
    expect(Object.fromEntries(new URLSearchParams(query))).toMatchObject({
      period: 'today',
      includeExpired: 'false',
    })
  await expect(attendance.getByRole('navigation')).toHaveCount(0)
  await period.focus()
  await page.keyboard.press('Tab')
  await expect(date).toBeFocused()
  await endDate.focus()
  // native date의 월·일·연도 세그먼트와 달력 버튼도 키보드 탐색에 포함한다.
  for (let remainingSegments = 7; remainingSegments > 0; remainingSegments -= 1) {
    if (await sort.evaluate((element) => element === document.activeElement)) break
    await page.keyboard.press('Tab')
  }
  await expect(sort).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(apply).toBeFocused()
  expect((await apply.boundingBox())?.height).toBeGreaterThanOrEqual(MIN_CONTROL_HEIGHT)
  await period.selectOption('1m')
  await expect(date).toHaveValue('2026-09-07')
  await expect(endDate).toHaveValue(TODAY)
  expect(attendanceQueries).toHaveLength(initialAttendanceRequests)
  await apply.click()
  await expect
    .poll(() => Object.fromEntries(new URLSearchParams(attendanceQueries.at(-1) ?? '')))
    .toMatchObject({ period: '1m', includeExpired: 'false' })
  expect(attendanceQueries).toHaveLength(initialAttendanceRequests + 1)
  await expect(attendance).toHaveAttribute('aria-busy', 'false')
  await expect(attendance.getByRole('button', { name: /출석 기록 보기$/ })).toHaveCount(21)
  await expect(attendance.getByText(/조회 기간: /)).toHaveCount(0)
  await date.fill('2026-10-09')
  await endDate.fill('2026-10-08')
  await apply.click()
  await expect(date).toHaveAttribute('aria-invalid', 'true')
  await period.focus()
  await page.keyboard.press('Tab')
  await expect(date).toBeFocused()
  await expect(date).toHaveCSS('outline-width', '1px')
  await expect(date).toHaveCSS('outline-color', 'rgb(82, 82, 82)')
  await expect(date).toHaveCSS('outline-offset', '-3px')
  await expect(date).toHaveCSS('border-top-color', 'rgb(180, 35, 50)')
  expect(attendanceQueries).toHaveLength(initialAttendanceRequests + 1)

  await date.fill('2026-10-08')
  await expect(period).toHaveValue('custom')
  await expect(attendance.getByRole('button', { name: /출석 기록 보기$/ })).toHaveCount(21)
  await apply.click()
  await expect(attendance.getByText('0회', { exact: true })).toHaveCount(21)
  await expect
    .poll(() => Object.fromEntries(new URLSearchParams(attendanceQueries.at(-1) ?? '')))
    .toMatchObject({ startDate: '2026-10-08', endDate: '2026-10-08', includeExpired: 'false' })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.screenshot({
    path: testInfo.outputPath('mat-admin-date-range-mobile.png'),
    fullPage: true,
  })
  await page.setViewportSize({ width: 1280, height: 900 })
  const navigation = page.getByRole('navigation', { name: '관리자 메뉴', exact: true })
  await navigation.getByRole('link', { name: '도장 현황', exact: true }).click()
  await expect(page.getByLabel('오늘 출석 인원')).toContainText('0명')
  const attendanceLink = navigation.getByRole('link', { name: '출석 기록', exact: true })
  await navigation.getByRole('link', { name: '회원 관리', exact: true }).focus()
  await page.keyboard.press('Tab')
  await expect(attendanceLink).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/\/admin\/gwangju\/attendance$/)
  await expect(
    page.getByRole('button', { name: '가상 출석 0 출석 기록 보기', exact: true }),
  ).toBeVisible()

  await page.goto('/admin/gwangju/development')
  await expect(page).toHaveURL(/\/admin\/gwangju$/)
  await expect(page.getByLabel('오늘 출석 인원')).toContainText('0명')
  expect(unexpectedApiRequests).toEqual([])
})
