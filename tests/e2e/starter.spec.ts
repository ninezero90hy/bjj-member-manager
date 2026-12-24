import { expect, test } from '@playwright/test'
import { contrastRatio } from './colorContrast.js'
import { expectKioskRing } from './kiosk-focus.js'
import type { Locator, Page } from '@playwright/test'
import type { BranchPreviewData } from '../../src/domain/types.ts'

const FIXTURE_REFERENCE_DATE = '2026-10-05'

test('미리보기 전화번호의 하이픈 표시와 검색은 실제 조회 원문을 보존한다', async ({
  page,
}, testInfo) => {
  const response = await page.request.get('/api/preview/branches/rouge-suwon')
  expect(response.status()).toBe(200)
  const body: unknown = await response.json()
  expect(body).toMatchObject({
    members: expect.arrayContaining([
      expect.objectContaining({ id: 'fixture-suwon-active', phone: '01000001001' }),
    ]),
  })
  await testInfo.attach('preview-phone-response.json', {
    body: JSON.stringify(body, null, 2),
    contentType: 'application/json',
  })
  await page.goto('/admin/suwon/members')
  await expect(page.locator('tbody tr')).toHaveCount(13)
  const search = page.getByRole('textbox', { name: '회원 이름 또는 전화번호 검색' })
  for (const query of ['010-0000-1001', '01000001001']) {
    await search.fill(query)
    await expect(
      page.getByRole('cell', { name: '010-0000-1001', exact: true }).first(),
    ).toBeVisible()
  }
  await page.getByRole('link', { name: '가상 정상 상세 조회', exact: true }).click()
  await expect(page.getByRole('definition').filter({ hasText: '010-0000-1001' })).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('preview-phone-detail.png'), fullPage: true })
})

/** 키오스크의 실제 입력·조회 흐름으로 뒤 네 자리 번호를 확인한다. */
async function lookupKioskMember(page: Page, lastFour: string) {
  for (const digit of lastFour) {
    await page.getByRole('button', { name: `숫자 ${digit}`, exact: true }).click()
  }
  await page.getByRole('button', { name: '회원 확인', exact: true }).click()
}

test.beforeEach(async ({ page }) => {
  await page.clock.install({ time: new Date(`${FIXTURE_REFERENCE_DATE}T03:00:00Z`) })
})

test('가상 회원 목록은 지연된 회원 조회가 끝난 뒤에만 실제 인원수를 표시한다', async ({ page }) => {
  let release: () => void = () => undefined
  const responseGate = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route('**/api/preview/branches/rouge-suwon', async (route) => {
    await responseGate
    await route.continue()
  })
  try {
    await page.goto('/admin/suwon/members')
    const loading = page.getByRole('status').filter({ hasText: '회원 정보를 불러오는 중입니다.' })
    await expect(loading).toBeVisible()
    await expect(page.getByText(/총 \d+명 · 가상 회원 데이터/)).toHaveCount(0)
    await expect(page.getByRole('heading', { name: '검색 결과가 없습니다' })).toHaveCount(0)
    release()
    await expect(page.getByText('총 13명 · 가상 회원 데이터')).toBeVisible()
    await expect(loading).toHaveCount(0)
    await expect(page.getByRole('link', { name: '가상 정상 상세 조회', exact: true })).toBeVisible()
    await page.getByRole('textbox', { name: '회원 이름 또는 전화번호 검색' }).fill('없는 합성 회원')
    await expect(page.getByText('총 0명 · 가상 회원 데이터')).toBeVisible()
    await expect(page.getByRole('heading', { name: '검색 결과가 없습니다' })).toBeVisible()
  } finally {
    release()
  }
})

test('회원 검색·상태 필터와 상세의 현재 기간·과거 이력 분리', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.goto('/admin/suwon/members')
  await expect(page.locator('tbody tr')).toHaveCount(13)
  await page.getByRole('textbox', { name: '회원 이름 또는 전화번호 검색' }).fill('1001')
  await expect(page.locator('tbody tr')).toHaveCount(2)
  await page.getByRole('textbox', { name: '회원 이름 또는 전화번호 검색' }).fill('1004')
  await page.getByRole('combobox', { name: '회원권 상태' }).selectOption('paused')
  await expect(page.locator('tbody tr')).toHaveCount(1)
  await expect(page.locator('tbody')).toContainText('가상 휴회')
  await page.getByRole('textbox', { name: '회원 이름 또는 전화번호 검색' }).fill('없는회원')
  await expect(page.getByRole('heading', { name: '검색 결과가 없습니다' })).toBeVisible()

  await page.goto('/admin/suwon/members/fixture-suwon-active')
  await expect(page.getByRole('heading', { name: '가상 정상', exact: true })).toBeVisible()
  await expect(page.locator('.detail-list').first()).toContainText('2026-10-02 ~ 2026-11-01')
  const periods = page.getByRole('table', { name: '이용기간 이력', exact: true })
  await expect(periods.getByRole('row').filter({ hasText: '현재 관리 기간' })).toContainText(
    '2026-10-02 ~ 2026-11-01',
  )
  await expect(periods.getByRole('row').filter({ hasText: '이전 관리 기간' })).toContainText(
    '2026-07-01 ~ 2026-07-31',
  )
  const purchases = page.getByRole('table', { name: '구매 이력', exact: true })
  await expect(
    purchases.getByRole('columnheader', { name: '당시 판매 조건', exact: true }),
  ).toHaveCount(0)
  await expect(purchases.getByText('2026-07-01 ~ 2026-07-31', { exact: true })).toBeVisible()
  const savedHistory = await page.request.get(
    '/api/preview/branches/rouge-suwon/members/fixture-suwon-active/history',
  )
  expect(savedHistory.status()).toBe(200)
  expect(await savedHistory.json()).toMatchObject({
    purchases: expect.arrayContaining([
      expect.objectContaining({
        salesTerms: expect.stringContaining('기존 확정 종료일 보존'),
      }),
    ]),
  })
  await expect(page.getByRole('heading', { name: '회원권 상품', exact: true })).toBeVisible()
  await expect(page.getByRole('heading', { name: '회원권 기간 계산', exact: true })).toHaveCount(0)
  await expect(page.getByLabel('시작일', { exact: true })).toHaveCount(0)
  expect(errors).toEqual([])
})

test('태블릿 단일 회원 조회·미래 휴회 구분·정보 제한·5초 초기화', async ({ page }) => {
  await page.goto('/kiosk/suwon')
  await expect(page.getByRole('button', { name: '회원 확인', exact: true })).toBeDisabled()
  for (const digit of '1008')
    await page.getByRole('button', { name: `숫자 ${digit}`, exact: true }).click()
  await page.getByRole('button', { name: '회원 확인', exact: true }).click()
  await expect(page.locator('.kiosk-result')).toBeVisible()
  await expect(page.locator('.kiosk-result')).toContainText('이용 중')
  await expect(page.locator('.kiosk-result')).toContainText('2026-12-07')
  await expect(page.locator('.kiosk-result')).toContainText('출석 기록은 저장되지 않습니다')
  await expect(page.locator('.kiosk-result')).not.toContainText('01000001008')
  await expect(page.locator('.kiosk-result')).not.toContainText('개발 검증용 가상 회원')
  await page.clock.fastForward(5000)
  await expect(page.getByRole('heading', { name: '출석 · 회원권 확인' })).toBeVisible()
  await expect(page.locator('.digit-slots')).toHaveAttribute('aria-label', '4자리 중 0자리 입력됨')
})

test('태블릿 뒤 4자리 중복 회원 선택과 현재 휴회 상태', async ({ page }) => {
  await page.goto('/kiosk/suwon')
  await lookupKioskMember(page, '1001')
  await expect(page.getByRole('heading', { name: '본인을 선택해주세요' })).toBeVisible()
  await expect(page.locator('.candidate-button')).toHaveCount(2)
  const firstCandidate = page.locator('.candidate-button').first()
  await expect(firstCandidate).toBeFocused()
  await expect(firstCandidate).toHaveCSS('border-color', 'rgb(0, 102, 255)')
  const candidateStyle = await firstCandidate.evaluate((element) => ({
    foreground: getComputedStyle(element).color,
    background: getComputedStyle(element).backgroundColor,
    border: getComputedStyle(element).borderColor,
  }))
  expect(candidateStyle.foreground).toBe('rgb(0, 94, 235)')
  expect(candidateStyle.background).toBe('rgb(242, 247, 255)')
  expect(candidateStyle.border).toBe('rgb(0, 102, 255)')
  expect(
    contrastRatio(candidateStyle.foreground, candidateStyle.background),
  ).toBeGreaterThanOrEqual(4.5)
  await expectKioskRing(firstCandidate)
  await expect(firstCandidate.locator('span').last()).toHaveCSS('color', 'rgb(0, 94, 235)')
  await page.keyboard.press('Tab')
  await expect(page.locator('.candidate-button').nth(1)).toBeFocused()
  await expect(page.getByRole('heading', { name: '본인을 선택해주세요' })).toBeVisible()
  await page.clock.fastForward(30000)
  await expect(page.getByRole('heading', { name: '출석 · 회원권 확인' })).toBeVisible()
  await lookupKioskMember(page, '1001')
  await page.getByRole('button', { name: '가상 정상 선택', exact: true }).click()
  await expect(page.getByRole('heading', { name: '가상 정상님', exact: true })).toBeVisible()
  await expect(page.locator('.kiosk-result')).toContainText('이용 중')
  const reset = page.getByRole('button', { name: '다시 입력', exact: true })
  await expect(reset).toHaveCSS('background-color', 'rgb(255, 255, 255)')
  await expect(reset).toBeFocused()
  await reset.click()
  await lookupKioskMember(page, '1004')
  await expect(page.getByRole('heading', { name: '가상 휴회님', exact: true })).toBeVisible()
  await expect(page.locator('.kiosk-result')).toContainText('휴회')
  await expect(page.locator('.kiosk-result')).toContainText('안내 데스크')
})

test('태블릿 앞자리 0 유지·숫자 삭제·기간 없는 회원과 미등록 번호 안내', async ({ page }) => {
  await page.goto('/kiosk/suwon')
  await expect(page.getByRole('heading', { name: '출석 · 회원권 확인', exact: true })).toBeVisible()
  await expect(page.locator('.digit-slots')).toHaveAttribute('aria-label', '4자리 중 0자리 입력됨')
  for (const digit of '0007') await page.keyboard.press(digit)
  await expect(page.locator('.digit-slots')).toHaveText('0007')
  await page.getByRole('button', { name: '회원 확인', exact: true }).click()
  await expect(page.getByRole('heading', { name: '회원을 찾을 수 없습니다' })).toBeVisible()
  await page.getByRole('button', { name: '다시 입력', exact: true }).click()
  await page.keyboard.press('1')
  await page.getByRole('button', { name: '마지막 숫자 지우기' }).click()
  await expect(page.locator('.digit-slots')).toHaveAttribute('aria-label', '4자리 중 0자리 입력됨')
  await lookupKioskMember(page, '1006')
  await expect(page.locator('.kiosk-result')).toContainText('회원권 없음')
  await page.getByRole('button', { name: '다시 입력', exact: true }).click()
  await lookupKioskMember(page, '9999')
  await expect(page.getByRole('heading', { name: '회원을 찾을 수 없습니다' })).toBeVisible()
  await page.getByRole('button', { name: '다시 입력', exact: true }).click()
  await expect(page.locator('.digit-slots')).toHaveAttribute('aria-label', '4자리 중 0자리 입력됨')
})

test('기본 화면 탐색과 직접 경로 접근', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.goto('/')
  await expect(page).toHaveURL(/\/admin\/suwon$/)
  await expect(page.getByRole('heading', { name: '도장 현황', exact: true })).toBeVisible()
  await page.getByRole('link', { name: '개발 기능', exact: true }).click()
  await expect(page.getByRole('heading', { name: '개발 기능', exact: true })).toBeVisible()
  await expect(page.getByText('docs/requirements.md')).toBeVisible()
  await page.getByRole('link', { name: '출석 기록', exact: true }).click()
  await expect(
    page.getByRole('heading', { name: '출석 기록은 로그인 후 확인할 수 있습니다' }),
  ).toBeVisible()
  await expect(page.getByText('D1', { exact: false })).toHaveCount(0)
  await page.goto('/admin/suwon/settings')
  await expect(page.getByRole('heading', { name: '기본 설정', exact: true })).toBeVisible()
  await page.goto('/missing-route')
  await expect(page.getByRole('heading', { name: '페이지를 찾을 수 없습니다' })).toBeVisible()
  const missingLink = page.getByRole('link', { name: '도장 현황으로 이동', exact: true })
  await expect(missingLink).toHaveAttribute('href', '/admin')
  await expect(missingLink).toHaveAttribute('data-slot', 'button')
  await expect(page.locator('.not-found-card')).toHaveCSS('text-align', 'center')
  expect(errors).toEqual([])
})

test('가상 홈 만료 카드는 전체 폭을 채우고 기존 메뉴에서 같은 지점으로 이동한다', async ({
  page,
}) => {
  await page.goto('/admin/gwangju')
  const main = page.getByRole('main')
  const expiry = main.locator('section').filter({
    has: page.getByRole('heading', { name: '만료 예정 회원', exact: true }),
  })
  await expect(expiry).toContainText('7일 이내 만료 예정인 샘플 회원이 없습니다.')
  await expect(main.getByText('집계 기준', { exact: true })).toHaveCount(0)
  await expect(main.getByText('태블릿으로 회원권 확인', { exact: true })).toHaveCount(0)
  await expect(main.getByRole('link', { name: '출석 화면 미리보기' })).toHaveCount(0)
  await expect(main.getByRole('link', { name: '개발 범위 보기' })).toHaveCount(0)
  await expect(main.getByRole('heading', { name: '이 프로젝트에서 만들 기능' })).toBeVisible()
  for (const width of [320, 390, 1100, 1101, 1280]) {
    await page.setViewportSize({ width, height: 900 })
    const card = await expiry.boundingBox()
    const stats = await main.locator('.stats-grid').boundingBox()
    if (!card || !stats) throw new Error('만료 목록과 지표가 표시되지 않았습니다')
    expect(Math.abs(card.x - stats.x)).toBeLessThanOrEqual(1)
    expect(Math.abs(card.x + card.width - stats.x - stats.width)).toBeLessThanOrEqual(1)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  }

  await page.getByRole('link', { name: '기본 설정', exact: true }).focus()
  await page.keyboard.press('Tab')
  await expect(page.getByRole('link', { name: '개발 기능', exact: true })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/\/admin\/gwangju\/development$/)
  await page.getByRole('link', { name: '태블릿 화면', exact: true }).press('Enter')
  await expect(page).toHaveURL(/\/kiosk\/gwangju$/)
  await expect(page.getByRole('heading', { name: '출석 · 회원권 확인' })).toBeVisible()
  await page.getByRole('button', { name: '숫자 0', exact: true }).focus()
  await page.keyboard.press('Tab')
  await expect(
    page.getByRole('link', { name: '관리자 화면으로 돌아가기', exact: true }),
  ).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/\/admin\/gwangju$/)
  await expect(expiry).toBeVisible()

  await page.setViewportSize({ width: 390, height: 844 })
  const menuToggle = page.getByRole('button', { name: '관리자 메뉴 열기', exact: true })
  await menuToggle.click()
  await page.getByRole('link', { name: '개발 기능', exact: true }).click()
  await expect(page).toHaveURL(/\/admin\/gwangju\/development$/)
  await expect(page.getByRole('heading', { name: '개발 기능', exact: true })).toBeVisible()
  await menuToggle.click()
  await page.getByRole('link', { name: '태블릿 화면', exact: true }).click()
  await expect(page).toHaveURL(/\/kiosk\/gwangju$/)
})

test('가상 홈은 만료 목록의 로딩·긴 상품명·D-day와 조회 실패를 구분한다', async ({ page }) => {
  const productName = '가상 회원권 · 좁은 화면에서 줄바꿈을 확인하는 긴 상품 이름'
  const snapshot: BranchPreviewData = {
    branchId: 'rouge-suwon',
    members: [
      {
        id: 'synthetic-dashboard-expiry',
        branchId: 'rouge-suwon',
        name: '가상 만료 예정',
        phone: '01000000000',
        belt: 'white',
        stripes: 0,
        note: '',
        membership: {
          id: 'synthetic-dashboard-period',
          productName,
          startDate: '2026-10-01',
          endDate: '2026-10-12',
          status: 'active',
          pauses: [],
        },
      },
    ],
    products: [],
    metadata: {
      source: 'd1',
      environment: 'test',
      dataset: 'synthetic-v1',
      loadedAt: '2026-10-05T03:00:00.000Z',
      referenceDate: FIXTURE_REFERENCE_DATE,
      today: FIXTURE_REFERENCE_DATE,
    },
  }
  let finishSnapshot: () => void = () => undefined
  const pendingSnapshot = new Promise<void>((resolve) => {
    finishSnapshot = resolve
  })
  await page.route('**/api/preview/branches/rouge-suwon', async (route) => {
    await pendingSnapshot
    await route.fulfill({ json: snapshot })
  })
  await page.setViewportSize({ width: 320, height: 844 })
  try {
    await page.goto('/admin/suwon')
    await expect(page.getByText('회원 정보를 불러오는 중입니다.', { exact: true })).toBeVisible()
  } finally {
    finishSnapshot()
  }
  const row = page.getByRole('link', { name: /가상 만료 예정/ })
  await expect(row).toHaveAttribute('href', '/admin/suwon/members/synthetic-dashboard-expiry')
  await expect(row).toContainText(productName)
  await expect(row.getByText('D-7', { exact: true })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)

  await page.route('**/api/preview/branches/rouge-suwon', (route) =>
    route.fulfill({ status: 503, json: { code: 'DATABASE_UNAVAILABLE' } }),
  )
  await page.reload()
  await expect(page.getByRole('alert')).toHaveText('회원·상품 정보를 불러오지 못했습니다.')
  await expect(row).toHaveCount(0)
})

const EXPIRY_BOUNDARY_DATES = ['2026-10-05', '2026-10-06', '2026-10-12', '2026-10-13', '2026-10-14']

function expirySnapshot(
  branchId: string,
  today: string,
  endDates: readonly string[],
): BranchPreviewData {
  return {
    branchId,
    members: endDates.map((endDate) => ({
      id: `synthetic-${branchId}-${endDate}`,
      branchId,
      name: `가상 만료 회원 ${endDate.slice(-2)}`,
      phone: '01000000000',
      belt: 'white',
      stripes: 0,
      note: '',
      membership: {
        id: `synthetic-period-${branchId}-${endDate}`,
        productName: '가상 회원권 · 좁은 화면에서 줄바꿈을 확인하는 긴 상품 이름',
        startDate: '2026-10-01',
        endDate,
        status: 'active',
        pauses: [],
      },
    })),
    products: [],
    metadata: {
      source: 'd1',
      environment: 'test',
      dataset: 'synthetic-v1',
      loadedAt: `${today}T03:00:00.000Z`,
      referenceDate: FIXTURE_REFERENCE_DATE,
      today,
    },
  }
}

/** 카드 끝과 마지막 행 또는 상태 문구 사이에 내부 여백만 남는지 측정한다. */
async function expectExpiryCardToFitContent(lastContent: Locator) {
  const layout = await lastContent.evaluate((content) => {
    const card = content.closest('section')
    const stats = card?.parentElement?.querySelector('.stats-grid')
    if (!card || !stats) throw new Error('만료 카드와 지표가 표시되지 않았습니다')
    const cardBounds = card.getBoundingClientRect()
    const statsBounds = stats.getBoundingClientRect()
    const cardStyle = getComputedStyle(card)
    const bottomInset =
      Number.parseFloat(cardStyle.paddingBottom) +
      Number.parseFloat(cardStyle.borderBottomWidth) +
      Number.parseFloat(getComputedStyle(content).marginBottom)
    return {
      height: cardBounds.height,
      leftDifference: Math.abs(cardBounds.left - statsBounds.left),
      rightDifference: Math.abs(cardBounds.right - statsBounds.right),
      bottomDifference: Math.abs(
        cardBounds.bottom - content.getBoundingClientRect().bottom - bottomInset,
      ),
      hasHorizontalOverflow: document.documentElement.scrollWidth > innerWidth,
    }
  })
  expect(layout.leftDifference).toBeLessThanOrEqual(1)
  expect(layout.rightDifference).toBeLessThanOrEqual(1)
  expect(layout.bottomDifference).toBeLessThanOrEqual(1)
  expect(layout.hasHorizontalOverflow).toBe(false)
  return layout.height
}

for (const width of [320, 390, 1100, 1101, 1120, 1280]) {
  test(`가상 수원 홈 만료 카드는 상태별 콘텐츠 높이에 맞는다 (${width}px)`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    const branchId = 'rouge-suwon'
    let snapshot = expirySnapshot(branchId, FIXTURE_REFERENCE_DATE, EXPIRY_BOUNDARY_DATES)
    let unavailable = false
    let finishInitialSnapshot: () => void = () => undefined
    const initialSnapshot = new Promise<void>((resolve) => {
      finishInitialSnapshot = resolve
    })
    await page.route(`**/api/preview/branches/${branchId}`, async (route) => {
      await initialSnapshot
      if (unavailable) return route.fulfill({ status: 503, json: { code: 'DATABASE_UNAVAILABLE' } })
      return route.fulfill({ json: snapshot })
    })
    const card = page
      .getByRole('main')
      .locator('section')
      .filter({
        has: page.getByRole('heading', { name: '만료 예정 회원', exact: true }),
      })
    const rows = card.getByRole('link', { name: /^가상 만료 회원/ })
    const loading = card.getByText('회원 정보를 불러오는 중입니다.', { exact: true })
    try {
      await page.goto('/admin/suwon')
      await expect(loading).toBeVisible()
      await expect(rows).toHaveCount(0)
      await expectExpiryCardToFitContent(loading)
    } finally {
      finishInitialSnapshot()
    }

    await expect(rows).toHaveCount(3)
    await expect(rows.last().getByText('D-7', { exact: true })).toBeVisible()
    const normalHeight = await expectExpiryCardToFitContent(rows.last())

    snapshot = expirySnapshot(branchId, FIXTURE_REFERENCE_DATE, ['2026-10-12'])
    await page.reload()
    await expect(rows).toHaveCount(1)
    await expect(rows.first().getByText('D-7', { exact: true })).toBeVisible()
    const shortHeight = await expectExpiryCardToFitContent(rows.first())

    snapshot = expirySnapshot(branchId, FIXTURE_REFERENCE_DATE, ['2026-10-13'])
    await page.reload()
    const empty = card.getByText('7일 이내 만료 예정인 샘플 회원이 없습니다.', { exact: true })
    await expect(empty).toBeVisible()
    await expect(rows).toHaveCount(0)
    const emptyHeight = await expectExpiryCardToFitContent(empty)
    expect(normalHeight).toBeGreaterThan(shortHeight)
    expect(shortHeight).toBeGreaterThan(emptyHeight)

    unavailable = true
    await page.reload()
    await expect(page.getByRole('alert')).toHaveText('회원·상품 정보를 불러오지 못했습니다.')
    await expect(card).toHaveCount(0)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  })
}

for (const width of [390, 1280]) {
  test(`가상 홈은 지점 전환 뒤 서버 한국 날짜의 만료 경계를 다시 표시한다 (${width}px)`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 })
    const suwon = expirySnapshot('rouge-suwon', FIXTURE_REFERENCE_DATE, EXPIRY_BOUNDARY_DATES)
    const gwangju = expirySnapshot('rouge-gwangju', '2026-10-06', EXPIRY_BOUNDARY_DATES)
    for (const snapshot of [suwon, gwangju]) {
      await page.route(`**/api/preview/branches/${snapshot.branchId}`, (route) =>
        route.fulfill({ json: snapshot }),
      )
    }
    const rows = page.getByRole('main').getByRole('link', { name: /^가상 만료 회원/ })

    await page.goto('/admin/suwon')
    await expect(rows).toHaveCount(3)
    for (const [date, label] of [
      ['2026-10-05', '오늘 만료'],
      ['2026-10-06', 'D-1'],
      ['2026-10-12', 'D-7'],
    ]) {
      const row = rows.filter({ hasText: date })
      await expect(row).toHaveAttribute(
        'href',
        `/admin/suwon/members/synthetic-rouge-suwon-${date}`,
      )
      await expect(row.getByText(label, { exact: true })).toBeVisible()
    }

    await page.getByRole('combobox', { name: '관리 지점' }).selectOption('gwangju')
    await expect(page).toHaveURL(/\/admin\/gwangju$/)
    await expect(rows).toHaveCount(3)
    for (const [date, label] of [
      ['2026-10-06', '오늘 만료'],
      ['2026-10-12', 'D-6'],
      ['2026-10-13', 'D-7'],
    ]) {
      const row = rows.filter({ hasText: date })
      await expect(row).toHaveAttribute(
        'href',
        `/admin/gwangju/members/synthetic-rouge-gwangju-${date}`,
      )
      await expect(row.getByText(label, { exact: true })).toBeVisible()
    }
  })
}

for (const viewport of [
  { width: 375, height: 812 },
  { width: 768, height: 1024 },
  { width: 1024, height: 768 },
]) {
  test(`모바일 관리자·이력과 세로·가로 태블릿에서 화면 넘침 없음 ${viewport.width}px`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport)
    for (const route of [
      '/admin/suwon',
      '/admin/suwon/members',
      '/admin/suwon/members/fixture-suwon-active',
      '/admin/suwon/development',
      '/kiosk/suwon',
    ]) {
      await page.goto(route)
      await expect(page.locator('h1')).toBeVisible()
      if (route.endsWith('/fixture-suwon-active')) {
        await expect(page.getByRole('table', { name: '이용기간 이력', exact: true })).toBeVisible()
      }
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth > window.innerWidth,
      )
      expect(overflow, `${route} at ${viewport.width}px`).toBe(false)
    }
    await page.goto('/kiosk/suwon')
    const target = await page.getByRole('button', { name: '숫자 1', exact: true }).boundingBox()
    expect(target?.height).toBeGreaterThanOrEqual(60)
  })
}

test('관리자 지점 전환·새로고침·직접 상세 접근의 데이터 분리', async ({ page }) => {
  await page.goto('/admin/suwon/members/fixture-suwon-active')
  await expect(page.getByRole('heading', { name: '가상 정상', exact: true })).toBeVisible()
  await page.getByRole('combobox', { name: '관리 지점' }).selectOption('gwangju')
  await expect(page).toHaveURL(/\/admin\/gwangju$/)
  await expect(page.getByRole('heading', { name: '가상 정상', exact: true })).toHaveCount(0)
  await page.getByRole('link', { name: '회원 관리', exact: true }).click()
  await expect(page.locator('tbody tr')).toHaveCount(1)
  await expect(page.locator('tbody')).toContainText('가상 광주')
  await page.reload()
  await expect(page.getByRole('combobox', { name: '관리 지점' })).toHaveValue('gwangju')
  await expect(page.locator('tbody')).toContainText('가상 광주')
  await expect(page.getByRole('link', { name: '태블릿 화면', exact: true })).toHaveAttribute(
    'href',
    '/kiosk/gwangju',
  )
  await page.goto('/admin/gwangju/members/fixture-suwon-active')
  await expect(page.getByRole('heading', { name: '회원을 찾을 수 없습니다' })).toBeVisible()
  await page.goto('/admin/seongnam/members')
  await expect(page.locator('tbody tr')).toHaveCount(1)
  await expect(page.locator('tbody')).toContainText('가상 성남')
})

test('주입한 관리자 조회 실패는 기존 결과를 숨기고 새로고침으로 회복한다', async ({ page }) => {
  await page.goto('/admin/suwon/members')
  await expect(page.locator('tbody tr')).toHaveCount(13)
  let failureMode: 'platform' | 'network' | 'recovered' = 'recovered'
  let lookupRequests = 0
  await page.route('**/api/preview/branches/rouge-suwon', async (route) => {
    lookupRequests += 1
    if (failureMode === 'platform') {
      await route.fulfill({
        status: 503,
        contentType: 'text/html',
        body: '<html>Injected platform failure: SQL token=fixture-secret</html>',
      })
      return
    }
    if (failureMode === 'network') {
      await route.abort('failed')
      return
    }
    await route.continue()
  })

  for (const injectedFailure of ['platform', 'network'] as const) {
    failureMode = injectedFailure
    const requestsBeforeFailure = lookupRequests
    await page.reload()
    await expect(page.getByRole('alert')).toHaveText('회원·상품 정보를 불러오지 못했습니다.')
    await expect(page.locator('tbody tr')).toHaveCount(0)
    await expect(page.getByText('가상 정상', { exact: true })).toHaveCount(0)
    await expect(
      page.getByRole('heading', { name: '검색 결과가 없습니다', exact: true }),
    ).toHaveCount(0)
    await expect(page.locator('body')).not.toContainText('fixture-secret')
    // 새로고침은 새 React 루트를 만들므로 개발 StrictMode의 최초 mount·재mount 요청을 허용한다.
    const requestsAfterFailure = lookupRequests
    expect(requestsAfterFailure).toBeGreaterThan(requestsBeforeFailure)
    expect(requestsAfterFailure - requestsBeforeFailure).toBeLessThanOrEqual(2)
    await page.clock.fastForward(1000)
    expect(lookupRequests).toBe(requestsAfterFailure)

    failureMode = 'recovered'
    await page.reload()
    await expect(page.locator('tbody tr')).toHaveCount(13)
    await expect(page.getByRole('alert')).toHaveCount(0)
    expect(lookupRequests).toBeGreaterThan(requestsAfterFailure)
    expect(lookupRequests - requestsAfterFailure).toBeLessThanOrEqual(2)
  }
})

test('주입한 키오스크 조회 실패는 이전 성공을 재사용하지 않고 수동 재시도로 회복', async ({
  page,
}) => {
  await page.goto('/kiosk/suwon')
  await lookupKioskMember(page, '1008')
  await expect(page.locator('.kiosk-result')).toContainText('2026-12-07')
  let failureMode: 'platform' | 'network' | 'recovered' = 'recovered'
  let lookupRequests = 0
  await page.route('**/api/preview/branches/rouge-suwon/kiosk', async (route) => {
    lookupRequests += 1
    if (failureMode === 'platform') {
      await route.fulfill({
        status: 429,
        contentType: 'text/html',
        body: '<html>Injected platform quota failure: SQL token=fixture-secret</html>',
        headers: { 'Retry-After': '60' },
      })
      return
    }
    if (failureMode === 'network') {
      await route.abort('failed')
      return
    }
    await route.continue()
  })

  for (const injectedFailure of ['platform', 'network'] as const) {
    failureMode = injectedFailure
    const requestsBeforeFailure = lookupRequests
    await page.getByRole('button', { name: '다시 입력', exact: true }).click()
    await lookupKioskMember(page, '1008')
    await expect(page.getByRole('alert')).toHaveText(
      '회원 정보를 확인하지 못했습니다. 다시 시도해주세요.',
    )
    await expect(page.locator('.kiosk-result')).toHaveCount(0)
    await expect(page.locator('.candidate-button')).toHaveCount(0)
    await expect(
      page.getByRole('heading', { name: '회원을 찾을 수 없습니다', exact: true }),
    ).toHaveCount(0)
    await expect(page.locator('body')).not.toContainText('fixture-secret')
    await page.clock.fastForward(1000)
    expect(lookupRequests).toBe(requestsBeforeFailure + 1)

    failureMode = 'recovered'
    await page.getByRole('button', { name: '회원 확인', exact: true }).click()
    await expect(page.locator('.kiosk-result')).toContainText('2026-12-07')
    await expect(page.locator('.kiosk-result')).toContainText('출석 기록은 저장되지 않습니다')
    await expect(page.getByRole('alert')).toHaveCount(0)
    expect(lookupRequests).toBe(requestsBeforeFailure + 2)
  }
})

test('키오스크 지점 선택·동일 번호 분리·없는 지점 안내', async ({ page }) => {
  await page.goto('/kiosk')
  await expect(page.getByRole('heading', { name: '이용 지점을 선택해주세요' })).toBeVisible()
  await page.getByRole('link', { name: '광주점', exact: true }).click()
  await expect(page).toHaveURL(/\/kiosk\/gwangju$/)
  await lookupKioskMember(page, '1001')
  await expect(page.getByRole('heading', { name: '가상 광주님', exact: true })).toBeVisible()
  await expect(page.getByRole('heading', { name: '가상 정상님', exact: true })).toHaveCount(0)
  await page.goto('/kiosk/seongnam')
  await expect(page.locator('.digit-slots')).toHaveAttribute('aria-label', '4자리 중 0자리 입력됨')
  await lookupKioskMember(page, '1001')
  await expect(page.getByRole('heading', { name: '회원을 찾을 수 없습니다' })).toBeVisible()
  await page.getByRole('button', { name: '다시 입력', exact: true }).click()
  await lookupKioskMember(page, '3001')
  await expect(page.getByRole('heading', { name: '가상 성남님', exact: true })).toBeVisible()
  for (const route of ['/kiosk/unknown', '/admin/unknown', '/kiosk/광주']) {
    await page.goto(route)
    await expect(page.getByRole('heading', { name: '페이지를 찾을 수 없습니다' })).toBeVisible()
    const link = page.getByRole('link', { name: '도장 현황으로 이동', exact: true })
    await expect(link).toHaveAttribute('href', '/admin')
    if (route.startsWith('/kiosk/')) {
      await expect(link).toHaveClass('button button-primary')
      continue
    }
    await expect(link).toHaveAttribute('data-slot', 'button')
  }
})

test('조회 API의 no-store·개월 상품·새로고침과 화면의 가상 자료 구분', async ({
  page,
  request,
}) => {
  // 브라우저 검증 동안 유휴 GET 소켓이 POST에 재사용되는 경합을 막는다.
  const previewReadOptions = { headers: { Connection: 'close' } }
  const first = await request.get('/api/preview/branches/rouge-suwon', previewReadOptions)
  expect(first.ok()).toBe(true)
  expect(first.headers()['cache-control']).toBe('no-store')
  expect(first.headers()['connection']).toBe('close')
  const firstSnapshot: unknown = await first.json()
  expect(firstSnapshot).toMatchObject({
    branchId: 'rouge-suwon',
    metadata: {
      source: 'd1',
      environment: 'test',
      dataset: 'synthetic-v1',
      today: FIXTURE_REFERENCE_DATE,
      referenceDate: FIXTURE_REFERENCE_DATE,
      loadedAt: expect.any(String),
    },
  })
  const again = await request.get('/api/preview/branches/rouge-suwon', previewReadOptions)
  expect(again.headers()['cache-control']).toBe('no-store')
  expect(again.headers()['connection']).toBe('close')
  const secondSnapshot: unknown = await again.json()
  expect(secondSnapshot).toMatchObject({
    metadata: { source: 'd1', today: FIXTURE_REFERENCE_DATE },
  })

  await page.goto('/admin/suwon/settings')
  await expect(page.locator('tbody tr')).toHaveCount(2)
  await expect(page.locator('tbody')).toContainText('1개월')
  await expect(page.locator('tbody')).toContainText('3개월')
  await expect(page.getByRole('heading', { name: '기간형 회원권 상품', exact: true })).toBeVisible()
  await expect(page.getByRole('heading', { name: '데이터 조회 상태', exact: true })).toBeVisible()
  await expect(page.getByRole('term').filter({ hasText: '조회 원본' })).toBeVisible()
  await expect(page.getByRole('definition').filter({ hasText: /^가상 자료$/ })).toBeVisible()
  await expect(page.getByText('D1', { exact: false })).toHaveCount(0)
  const refreshed = page.waitForResponse('/api/preview/branches/rouge-suwon')
  await page.reload()
  expect((await refreshed).headers()['cache-control']).toBe('no-store')
  await expect(page.locator('tbody tr')).toHaveCount(2)
  await expect(page.getByRole('button', { name: '다시 불러오기', exact: true })).toHaveCount(0)

  const response = await request.post('/api/preview/branches/rouge-gwangju/kiosk', {
    data: { lastFour: '1001' },
  })
  expect(response.headers()['cache-control']).toBe('no-store')
  const members: unknown = await response.json()
  expect(members).toEqual([
    expect.objectContaining({ displayName: '가상 광주', today: FIXTURE_REFERENCE_DATE }),
  ])
  const serializedMembers = await response.text()
  for (const privateField of ['phone', 'note', 'salesTerms', 'google_sub', 'credential', 'admin']) {
    expect(serializedMembers).not.toContain(privateField)
  }
})

test('추가 구매·기간 연장·휴회 보상을 분리한 읽기 전용 이력', async ({ page }) => {
  await page.goto('/admin/suwon/members/fixture-suwon-cross-pause')
  await expect(page.locator('.detail-list').first()).toContainText('2026-10-01 ~ 2026-12-07')
  await expect(page.locator('.status-badge').first()).toHaveText('이용 중')
  const purchases = page.getByRole('table', { name: '구매 이력', exact: true })
  await expect(purchases).toContainText('2026-10-01 ~ 2026-10-31')
  await expect(purchases).toContainText('2026-11-01 ~ 2026-11-30')
  await expect(purchases.getByRole('columnheader', { name: '구매 금액', exact: true })).toHaveCount(
    0,
  )
  const pauses = page.getByRole('table', { name: '휴회 이력', exact: true })
  await expect(pauses).toContainText('2026-10-28 ~ 2026-11-03')
  await expect(pauses).toContainText('7일')
  await expect(pauses).toContainText('0일')
  await expect(page.getByRole('table', { name: '기간 변경 이력', exact: true })).toContainText(
    '2026-10-01 ~ 2026-12-07',
  )
  await expect(page.getByRole('button', { name: '이전 페이지', exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: '다음 페이지', exact: true })).toHaveCount(0)
  await expect(page.getByText('fixture-admin', { exact: false })).toHaveCount(0)
})

test('취소된 휴회의 원문·회수 이력과 관리자·키오스크 이용 상태', async ({ page }, testInfo) => {
  const response = await page.request.get(
    '/api/preview/branches/rouge-suwon/members/fixture-suwon-cancelled-pause/history?page=1',
  )
  expect(response.status()).toBe(200)
  expect(response.headers()['cache-control']).toBe('no-store')
  const responseBody: unknown = await response.json()
  expect(responseBody).toMatchObject({
    branchId: 'rouge-suwon',
    memberId: 'fixture-suwon-cancelled-pause',
    purchases: [{ purchasedAt: '2026-10-01T00:00:00.000Z' }],
  })
  expect(JSON.stringify(responseBody)).not.toMatch(/"(?:amount|price|priceKrw|note)":/)
  expect(responseBody).toMatchObject({ payments: [{ method: 'cash' }] })
  await testInfo.attach('preview-history-response.json', {
    body: JSON.stringify({ status: response.status(), body: responseBody }, null, 2),
    contentType: 'application/json',
  })
  await page.goto('/admin/suwon/members/fixture-suwon-cancelled-pause')
  await expect(page.getByRole('heading', { name: '가상 휴회취소', exact: true })).toBeVisible()
  await expect(page.locator('.status-badge').first()).toHaveText('이용 중')
  await expect(page.locator('.detail-list').first()).toContainText('2026-10-01 ~ 2026-10-31')

  // 공통 한국 시각 표시 요청에 따라 날짜 접두어를 바꾸며 계약 날짜·저장 원문은 보존한다.
  const purchase = page.getByRole('table', { name: '구매 이력', exact: true }).locator('tbody tr')
  await expect(purchase.getByRole('cell').nth(0)).toHaveText('2026년 10월 01일 09:00:00')
  await expect(purchase.getByRole('cell').nth(1)).toHaveText('가상 1개월권 · 1개월')
  await expect(purchase.getByRole('cell').nth(2)).toHaveText('2026-10-01 ~ 2026-10-31')
  const payment = page.getByRole('table', { name: '결제 이력', exact: true }).locator('tbody tr')
  await expect(payment.getByRole('cell').nth(0)).toContainText('2026년 10월 01일')
  await expect(payment.getByRole('cell')).toHaveCount(2)
  await expect(payment.getByRole('cell').nth(1)).toHaveText('현금')

  const pause = page.getByRole('table', { name: '휴회 이력', exact: true }).locator('tbody tr')
  await expect(pause.getByRole('cell').nth(0)).toHaveText('취소')
  await expect(pause.getByRole('cell').nth(1)).toHaveText('2026-10-04 ~ 2026-10-06')
  await expect(pause.getByRole('cell').nth(2)).toHaveText('—')
  await expect(pause.getByRole('cell').nth(3)).toHaveText('3일')
  await expect(pause.getByRole('cell').nth(4)).toHaveText('3일')

  const changes = page.getByRole('table', { name: '기간 변경 이력', exact: true })
  const registration = changes
    .getByRole('row')
    .filter({ has: page.getByRole('cell', { name: '가입', exact: true }) })
  await expect(registration.getByRole('cell').nth(3)).toHaveText('2026-10-01 ~ 2026-10-31')
  const pauseRegistration = changes
    .getByRole('row')
    .filter({ has: page.getByRole('cell', { name: '휴회', exact: true }) })
  await expect(pauseRegistration.getByRole('cell').nth(2)).toHaveText('2026-10-01 ~ 2026-10-31')
  await expect(pauseRegistration.getByRole('cell').nth(3)).toHaveText('2026-10-01 ~ 2026-11-03')
  const cancellation = changes
    .getByRole('row')
    .filter({ has: page.getByRole('cell', { name: '휴회 취소', exact: true }) })
  await expect(cancellation.getByRole('cell').nth(0)).toContainText('2026년 10월 03일')
  await expect(cancellation.getByRole('cell').nth(2)).toHaveText('2026-10-01 ~ 2026-11-03')
  await expect(cancellation.getByRole('cell').nth(3)).toHaveText('2026-10-01 ~ 2026-10-31')
  await page.screenshot({
    path: testInfo.outputPath('preview-history-korean-time.png'),
    fullPage: true,
  })

  await page.goto('/kiosk/suwon')
  await lookupKioskMember(page, '1011')
  await expect(page.locator('.kiosk-result .status-badge')).toHaveText('이용 중')
  await expect(page.locator('.kiosk-result')).toContainText('2026-10-31')
  await expect(page.locator('.kiosk-result [data-notice-tone=warning]')).toHaveCount(0)
  await expect(page.locator('.kiosk-result')).toContainText('출석 기록은 저장되지 않습니다')
  await page.screenshot({ path: testInfo.outputPath('preview-kiosk-status.png'), fullPage: true })
})

test('조기 복귀의 실제 휴회·미사용 일수 회수 이력과 복귀일 이용 상태', async ({ page }) => {
  await page.goto('/admin/suwon/members/fixture-suwon-returned-pause')
  await expect(page.getByRole('heading', { name: '가상 조기복귀', exact: true })).toBeVisible()
  await expect(page.locator('.status-badge').first()).toHaveText('이용 중')
  await expect(page.getByText('가상 이력 · 조회 전용', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: /휴회 취소|휴회 조기 복귀/ })).toHaveCount(0)
  await expect(page.locator('.detail-list').first()).toContainText('2026-10-01 ~ 2026-11-01')

  const purchase = page.getByRole('table', { name: '구매 이력', exact: true }).locator('tbody tr')
  await expect(purchase.getByRole('cell').nth(0)).toContainText('2026년 10월 01일')
  await expect(purchase.getByRole('cell').nth(1)).toHaveText('가상 1개월권 · 1개월')
  await expect(purchase.getByRole('cell').nth(2)).toHaveText('2026-10-01 ~ 2026-10-31')
  const payment = page.getByRole('table', { name: '결제 이력', exact: true }).locator('tbody tr')
  await expect(payment.getByRole('cell').nth(0)).toContainText('2026년 10월 01일')
  await expect(payment.getByRole('cell')).toHaveCount(2)
  await expect(payment.getByRole('cell').nth(1)).toHaveText('현금')

  const pause = page.getByRole('table', { name: '휴회 이력', exact: true }).locator('tbody tr')
  await expect(pause.getByRole('cell').nth(0)).toHaveText('조기 복귀')
  await expect(pause.getByRole('cell').nth(1)).toHaveText('2026-10-04 ~ 2026-10-06')
  await expect(pause.getByRole('cell').nth(2)).toHaveText('2026-10-04 ~ 2026-10-04')
  await expect(pause.getByRole('cell').nth(3)).toHaveText('3일')
  await expect(pause.getByRole('cell').nth(4)).toHaveText('2일')

  const changes = page.getByRole('table', { name: '기간 변경 이력', exact: true })
  const registration = changes
    .getByRole('row')
    .filter({ has: page.getByRole('cell', { name: '가입', exact: true }) })
  await expect(registration.getByRole('cell').nth(3)).toHaveText('2026-10-01 ~ 2026-10-31')
  const pauseRegistration = changes
    .getByRole('row')
    .filter({ has: page.getByRole('cell', { name: '휴회', exact: true }) })
  await expect(pauseRegistration.getByRole('cell').nth(2)).toHaveText('2026-10-01 ~ 2026-10-31')
  await expect(pauseRegistration.getByRole('cell').nth(3)).toHaveText('2026-10-01 ~ 2026-11-03')
  const returnChange = changes
    .getByRole('row')
    .filter({ has: page.getByRole('cell', { name: '휴회 조기 복귀', exact: true }) })
  await expect(returnChange.getByRole('cell').nth(0)).toContainText('2026년 10월 05일')
  await expect(returnChange.getByRole('cell').nth(2)).toHaveText('2026-10-01 ~ 2026-11-03')
  await expect(returnChange.getByRole('cell').nth(3)).toHaveText('2026-10-01 ~ 2026-11-01')

  await page.goto('/kiosk/suwon')
  const lookupResponse = page.waitForResponse('/api/preview/branches/rouge-suwon/kiosk')
  await lookupKioskMember(page, '1012')
  const candidates: unknown = await (await lookupResponse).json()
  expect(candidates).toMatchObject([
    {
      id: 'fixture-suwon-returned-pause',
      today: FIXTURE_REFERENCE_DATE,
      membership: {
        endDate: '2026-11-01',
        status: 'active',
        pauses: [{ startDate: '2026-10-04', endDate: '2026-10-04' }],
      },
    },
  ])
  await expect(page.locator('.kiosk-result .status-badge')).toHaveText('이용 중')
  await expect(page.locator('.kiosk-result')).toContainText('2026-11-01')
  await expect(page.locator('.kiosk-result [data-notice-tone=warning]')).toHaveCount(0)
  await expect(page.locator('.kiosk-result')).toContainText('출석 기록은 저장되지 않습니다')
})

test('직접 기간 조정의 전후 날짜·사유와 원구매·이전 기간 보존', async ({ page }) => {
  await page.goto('/admin/suwon/members/fixture-suwon-adjusted-period')
  await expect(page.getByRole('heading', { name: '가상 기간조정', exact: true })).toBeVisible()
  await expect(page.locator('.status-badge').first()).toHaveText('이용 중')
  await expect(page.locator('.detail-list').first()).toContainText('2026-10-02 ~ 2026-11-03')

  const periods = page.getByRole('table', { name: '이용기간 이력', exact: true })
  await expect(periods.locator('tbody tr')).toHaveCount(2)
  await expect(periods.getByRole('row').filter({ hasText: '현재 관리 기간' })).toContainText(
    '2026-10-02 ~ 2026-11-03',
  )
  await expect(periods.getByRole('row').filter({ hasText: '이전 관리 기간' })).toContainText(
    '2026-07-01 ~ 2026-07-31',
  )
  const purchases = page.getByRole('table', { name: '구매 이력', exact: true })
  await expect(purchases.locator('tbody tr')).toHaveCount(2)
  const currentPurchase = purchases
    .getByRole('row')
    .filter({ has: page.getByRole('cell', { name: '2026-10-01 ~ 2026-10-31', exact: true }) })
  await expect(currentPurchase.getByRole('cell').nth(0)).toContainText('2026년 10월 01일')
  const priorPurchase = purchases
    .getByRole('row')
    .filter({ has: page.getByRole('cell', { name: '2026-07-01 ~ 2026-07-31', exact: true }) })
  await expect(priorPurchase.getByRole('cell').nth(0)).toContainText('2026년 07월 01일')
  await expect(currentPurchase.getByRole('cell')).toHaveCount(3)
  await expect(priorPurchase.getByRole('cell')).toHaveCount(3)
  const savedHistory = await page.request.get(
    '/api/preview/branches/rouge-suwon/members/fixture-suwon-adjusted-period/history',
  )
  expect(savedHistory.status()).toBe(200)
  expect(await savedHistory.json()).toMatchObject({
    purchases: expect.arrayContaining([
      expect.objectContaining({
        id: 'fixture-suwon-adjusted-period-purchase',
        salesTerms: expect.stringContaining('시작일 포함·달력 개월'),
      }),
      expect.objectContaining({
        id: 'fixture-suwon-adjusted-period-prior-purchase',
        salesTerms: expect.stringContaining('기존 확정 종료일 보존'),
      }),
    ]),
  })
  const payments = page.getByRole('table', { name: '결제 이력', exact: true })
  await expect(payments.locator('tbody tr')).toHaveCount(2)
  await expect(payments.locator('tbody tr').nth(0).getByRole('cell').nth(0)).toContainText(
    '2026년 10월 01일',
  )
  await expect(payments.locator('tbody tr').nth(1).getByRole('cell').nth(0)).toContainText(
    '2026년 07월 01일',
  )

  const changes = page.getByRole('table', { name: '기간 변경 이력', exact: true })
  const compensation = changes.getByRole('row').filter({ hasText: '가상 시설 휴관 보상' })
  await expect(compensation.getByRole('cell').nth(0)).toContainText('2026년 10월 02일')
  await expect(compensation.getByRole('cell').nth(1)).toHaveText('기간 조정')
  await expect(compensation.getByRole('cell').nth(2)).toHaveText('2026-10-01 ~ 2026-10-31')
  await expect(compensation.getByRole('cell').nth(3)).toHaveText('2026-10-01 ~ 2026-11-05')
  const correction = changes.getByRole('row').filter({ hasText: '가상 이용기간 입력 오류 정정' })
  await expect(correction.getByRole('cell').nth(0)).toContainText('2026년 10월 03일')
  await expect(correction.getByRole('cell').nth(1)).toHaveText('기간 조정')
  await expect(correction.getByRole('cell').nth(2)).toHaveText('2026-10-01 ~ 2026-11-05')
  await expect(correction.getByRole('cell').nth(3)).toHaveText('2026-10-02 ~ 2026-11-03')

  await page.goto('/kiosk/suwon')
  const lookupResponse = page.waitForResponse('/api/preview/branches/rouge-suwon/kiosk')
  await lookupKioskMember(page, '1013')
  const response = await lookupResponse
  const candidates: unknown = await response.json()
  expect(candidates).toEqual([
    {
      id: 'fixture-suwon-adjusted-period',
      displayName: '가상 기간조정',
      today: FIXTURE_REFERENCE_DATE,
      membership: {
        id: 'fixture-suwon-adjusted-period-period',
        productName: '가상 1개월권',
        startDate: '2026-10-02',
        endDate: '2026-11-03',
        status: 'active',
        pauses: [],
      },
    },
  ])
  const serializedCandidates = await response.text()
  for (const privateField of ['phone', 'note', 'amount', 'salesTerms', 'payments', 'changes']) {
    expect(serializedCandidates).not.toContain(privateField)
  }
  expect(serializedCandidates).not.toContain('01000001013')
  expect(serializedCandidates).not.toContain('가상 시설 휴관 보상')
  expect(serializedCandidates).not.toContain('가상 이용기간 입력 오류 정정')
  await expect(page.getByRole('heading', { name: '가상 기간조정님', exact: true })).toBeVisible()
  await expect(page.locator('.kiosk-result .status-badge')).toHaveText('이용 중')
  await expect(page.locator('.kiosk-result')).toContainText('2026-11-03')
  await expect(page.locator('.kiosk-result')).not.toContainText('가상 시설 휴관 보상')
  await expect(page.locator('.kiosk-result [data-notice-tone=warning]')).toHaveCount(0)
  await expect(page.locator('.kiosk-result')).toContainText('출석 기록은 저장되지 않습니다')
})

test('만료·환불 회원의 이용 불가 안내와 환불일·사유 이력', async ({ page }) => {
  await page.goto('/kiosk/suwon')
  await lookupKioskMember(page, '1003')
  await expect(page.locator('.kiosk-result')).toContainText('만료')
  await expect(page.locator('.kiosk-result')).toContainText('안내 데스크')
  await page.getByRole('button', { name: '다시 입력', exact: true }).click()
  await lookupKioskMember(page, '1007')
  await expect(page.locator('.kiosk-result')).toContainText('환불')
  await expect(page.locator('.kiosk-result')).toContainText('안내 데스크')
  await page.goto('/admin/suwon/members/fixture-suwon-refunded')
  await expect(page.locator('.status-badge').first()).toContainText('환불')
  await expect(page.getByRole('table', { name: '환불 이력', exact: true })).toContainText(
    '2026-10-04',
  )
  await expect(page.getByRole('columnheader', { name: '환불 금액', exact: true })).toHaveCount(0)
  await expect(page.getByRole('table', { name: '기간 변경 이력', exact: true })).toContainText(
    '환불',
  )
})

test('가상 키오스크의 동명이인은 이름을 노출하지 않고 다시 입력에 초점을 둔다', async ({
  page,
}) => {
  await page.route('**/api/preview/branches/rouge-suwon/kiosk', (route) =>
    route.fulfill({
      json: ['합성 동명이인', '합성  동명이인'.normalize('NFD')].map((displayName, index) => ({
        id: `synthetic-${index}`,
        displayName,
        membership: null,
        today: '2026-10-07',
      })),
    }),
  )
  await page.goto('/kiosk/suwon')
  await expect(page.getByRole('button', { name: '숫자 1', exact: true })).toBeFocused()
  await page.keyboard.type('1001')
  await page.getByRole('button', { name: '회원 확인', exact: true }).click()
  await expect(page.getByRole('heading', { name: '안내 데스크에 확인해주세요' })).toBeVisible()
  await expect(page.getByRole('button', { name: '다시 입력', exact: true })).toBeFocused()
  await expect(page.getByText('합성 동명이인')).toHaveCount(0)
  await expect(page.getByRole('button', { name: '출석 저장' })).toHaveCount(0)
  await expect(page.locator('.kiosk-card').getByRole('status')).toHaveText(
    '안내 데스크에 확인해주세요',
  )
})

for (const viewport of [
  { width: 320, height: 568 },
  { width: 390, height: 760 },
  { width: 768, height: 1024 },
  { width: 1024, height: 768 },
  { width: 1280, height: 900 },
]) {
  test(`${viewport.width}px 가상 키오스크 지점·관리자 링크는 48px 조작 영역을 유지한다`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport)
    await page.goto('/kiosk')
    const branch = page.getByRole('link', { name: '수원점', exact: true })
    await expect(branch).toHaveAttribute('href', '/kiosk/suwon')
    const branchBounds = await branch.boundingBox()
    expect(branchBounds?.width).toBeGreaterThanOrEqual(48)
    expect(branchBounds?.height).toBeGreaterThanOrEqual(48)
    await branch.click()
    const brand = page.getByRole('link', { name: 'MAT · 수원점', exact: true })
    const footer = page.getByRole('link', { name: '관리자 화면으로 돌아가기', exact: true })
    await expect(brand).toHaveAttribute('href', '/admin/suwon')
    await expect(brand.locator('img')).toHaveAttribute('src', '/mat-brand.png')
    await expect(footer).toHaveAttribute('href', '/admin/suwon')
    const help = page.getByText('이용에 문제가 있다면 안내 데스크에 문의해주세요.', {
      exact: true,
    })
    const helpBounds = await help.boundingBox()
    const footerBounds = await footer.boundingBox()
    if (!helpBounds || !footerBounds) throw new Error('문의 안내와 복귀 링크가 표시되지 않았습니다')
    expect(footerBounds.y).toBeGreaterThan(helpBounds.y + helpBounds.height)
    for (const link of [brand, footer]) {
      const bounds = await link.boundingBox()
      expect(bounds?.width).toBeGreaterThanOrEqual(48)
      expect(bounds?.height).toBeGreaterThanOrEqual(48)
      await link.focus()
      await expectKioskRing(link)
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await page.getByRole('button', { name: '숫자 0', exact: true }).focus()
    await page.keyboard.press('Tab')
    await expect(footer).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(page).toHaveURL(/\/admin\/suwon$/)
    await expect(page.getByRole('heading', { name: '도장 현황', exact: true })).toBeVisible()
  })
}

test.describe('가상 키오스크 복귀 링크의 터치 동작', () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } })

  test('광주 샘플 조회를 저장하지 않고 같은 지점 도장 현황으로 돌아간다', async ({ page }) => {
    const writes: string[] = []
    page.on('request', (request) => {
      if (new URL(request.url()).pathname === '/api/kiosk/check-ins') writes.push(request.method())
    })
    await page.goto('/kiosk/gwangju')
    await expect(page.getByText('샘플 번호: 1001', { exact: true })).toBeVisible()
    await lookupKioskMember(page, '1001')
    await expect(page.getByRole('heading', { name: '가상 광주님', exact: true })).toBeVisible()
    await expect(
      page.getByText('조회 미리보기입니다. 출석 기록은 저장되지 않습니다.'),
    ).toBeVisible()
    const back = page.getByRole('link', { name: '관리자 화면으로 돌아가기', exact: true })
    await expect(back).toHaveAttribute('href', '/admin/gwangju')
    await back.tap()
    await expect(page).toHaveURL(/\/admin\/gwangju$/)
    await expect(page.getByRole('heading', { name: '도장 현황', exact: true })).toBeVisible()
    expect(writes).toHaveLength(0)
  })
})

test('가상 회원과 도장 현황은 기존 순서를 기본으로 두고 별도 등록순을 적용한다', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1920, height: 960 })
  const branchId = 'rouge-suwon'
  const snapshot: BranchPreviewData = {
    branchId,
    members: [
      { id: 'older', name: '가상 가나다', registeredDate: '2025-03-01' },
      { id: 'newer', name: '가상 마바사', registeredDate: '2025-04-01' },
    ].map((member) => ({
      ...member,
      branchId,
      phone: '01000001009',
      belt: 'white',
      stripes: 0,
      note: '',
      membership: {
        id: `period-${member.id}`,
        productName: '가상 상품',
        startDate: '2026-10-01',
        endDate: '2026-10-08',
        status: 'active',
        pauses: [],
      },
    })),
    products: [],
    metadata: {
      source: 'd1',
      environment: 'test',
      dataset: 'synthetic-v1',
      loadedAt: '2026-10-05T03:00:00.000Z',
      referenceDate: FIXTURE_REFERENCE_DATE,
      today: FIXTURE_REFERENCE_DATE,
    },
  }
  await page.route('**/api/preview/branches/rouge-suwon', (route) =>
    route.fulfill({ json: snapshot }),
  )
  await page.goto('/admin/suwon/members')
  const sort = page.getByRole('combobox', { name: '정렬', exact: true })
  const rows = page.locator('tbody tr')
  await expect(rows.first()).toContainText('가상 가나다')
  const filters = page.locator('.member-directory .toolbar')
  await expect(filters).toHaveCSS('gap', '18px')
  const directoryFilters = await filters.boundingBox()
  const search = page.getByRole('textbox', { name: '회원 이름 또는 전화번호 검색' })
  const searchBounds = await search.boundingBox()
  const status = await page.getByRole('combobox', { name: '회원권 상태' }).boundingBox()
  if (!directoryFilters || !searchBounds || !status)
    throw new Error('가상 회원 필터를 확인할 수 없습니다.')
  expect(searchBounds.x).toBeGreaterThan(directoryFilters.x + 40)
  expect(status.x + status.width).toBeCloseTo(directoryFilters.x + directoryFilters.width, 0)
  await page.setViewportSize({ width: 390, height: 840 })
  await expect(filters).toHaveCSS('row-gap', '18px')
  await page.setViewportSize({ width: 1920, height: 960 })
  await sort.selectOption('registered')
  await expect(rows.first().getByRole('cell', { name: '가상 마바사', exact: true })).toBeVisible()
  await page.getByRole('link', { name: '가상 마바사 상세 조회' }).click()
  await page.getByRole('main').getByRole('link', { name: '회원 목록', exact: true }).click()
  await expect(sort).toHaveValue('registered')
  await expect(rows.first()).toContainText('가상 마바사')
  await page.goto('/admin/suwon')
  const expiries = page.getByRole('link', { name: /가상 (가나다|마바사)/ })
  await expect(expiries.first()).toContainText('가상 가나다')
  const dashboardSort = await sort.boundingBox()
  const membersLink = await page
    .getByRole('main')
    .getByRole('link', { name: '회원 목록으로 이동', exact: true })
    .boundingBox()
  if (!dashboardSort || !membersLink)
    throw new Error('가상 도장 현황의 정렬·링크를 확인할 수 없습니다.')
  expect(dashboardSort.x + dashboardSort.width).toBeCloseTo(membersLink.x + membersLink.width, 0)
  await sort.selectOption('registered')
  await expect(expiries.first()).toContainText('가상 마바사')
  await expect(expiries.first()).not.toContainText('등록일')
  await page.goBack()
  await expect(sort).toHaveValue('default')
  await expect(expiries.first()).toContainText('가상 가나다')
})
