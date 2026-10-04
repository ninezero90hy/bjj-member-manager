import { expect, test } from '@playwright/test'
import manifest from '../fixtures/database/manifest.json' with { type: 'json' }

test.beforeEach(async ({ page }) => {
  await page.clock.install({ time: new Date(`${manifest.seedDate}T03:00:00Z`) })
})

test('회원 검색·상태 필터와 상세의 포함 기간 계산', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.goto('/admin/suwon/members')
  await expect(page.locator('tbody tr')).toHaveCount(6)
  await page.getByRole('textbox', { name: '회원 이름 또는 전화번호 검색' }).fill('1234')
  await expect(page.locator('tbody tr')).toHaveCount(2)
  await page.getByRole('combobox', { name: '회원권 상태' }).selectOption('paused')
  await expect(page.locator('tbody tr')).toHaveCount(1)
  await expect(page.locator('tbody')).toContainText('최하린')
  await page.getByRole('textbox', { name: '회원 이름 또는 전화번호 검색' }).fill('없는회원')
  await expect(page.getByRole('heading', { name: '검색 결과가 없습니다' })).toBeVisible()
  await page.goto('/admin/suwon/members/demo-01')
  await expect(page.getByRole('heading', { name: '김도윤', exact: true })).toBeVisible()
  await page.getByLabel('시작일', { exact: true }).fill('2028-02-29')
  await expect(page.locator('.calculation-result')).toContainText('2028-02-29 ~ 2028-03-29')
  await page.getByLabel('회원권 상품').selectOption('90-days')
  await expect(page.locator('.calculation-result')).toContainText('2028-05-28')
  expect(errors).toEqual([])
})

test('태블릿 단일 회원 조회·정보 제한·5초 초기화', async ({ page }) => {
  await page.goto('/kiosk/suwon')
  await expect(page.getByRole('button', { name: '회원 확인', exact: true })).toBeDisabled()
  for (const digit of '5678')
    await page.getByRole('button', { name: `숫자 ${digit}`, exact: true }).click()
  await page.getByRole('button', { name: '회원 확인', exact: true }).click()
  await expect(page.getByRole('heading', { name: '이*연님' })).toBeVisible()
  await expect(page.locator('.kiosk-result')).toContainText('이용 중')
  await expect(page.locator('.kiosk-result')).toContainText('출석 기록은 저장되지 않습니다')
  await expect(page.locator('.kiosk-result')).not.toContainText('01000005678')
  await page.clock.fastForward(5000)
  await expect(page.getByRole('heading', { name: '출석 · 회원권 확인' })).toBeVisible()
  await expect(page.locator('.digit-slots')).toHaveAttribute('aria-label', '4자리 중 0자리 입력됨')
})

test('태블릿 뒤 4자리 중복 회원 선택과 휴회 상태', async ({ page }) => {
  await page.goto('/kiosk/suwon')
  for (const digit of '1234')
    await page.getByRole('button', { name: `숫자 ${digit}`, exact: true }).click()
  await page.getByRole('button', { name: '회원 확인', exact: true }).click()
  await expect(page.getByRole('heading', { name: '본인을 선택해주세요' })).toBeVisible()
  await expect(page.locator('.candidate-button')).toHaveCount(2)
  await page.clock.fastForward(30000)
  await expect(page.getByRole('heading', { name: '출석 · 회원권 확인' })).toBeVisible()
  for (const digit of '1234')
    await page.getByRole('button', { name: `숫자 ${digit}`, exact: true }).click()
  await page.getByRole('button', { name: '회원 확인', exact: true }).click()
  await page.getByRole('button', { name: '최*린 선택' }).click()
  await expect(page.getByRole('heading', { name: '최*린님' })).toBeVisible()
  await expect(page.locator('.kiosk-result')).toContainText('휴회')
  await expect(page.locator('.kiosk-result')).toContainText('안내 데스크')
})

test('태블릿 앞자리 0 유지, 숫자 삭제, 미등록 번호 안내', async ({ page }) => {
  await page.goto('/kiosk/suwon')
  for (const digit of '0007') await page.keyboard.press(digit)
  await expect(page.locator('.digit-slots')).toHaveText('0007')
  await page.getByRole('button', { name: '회원 확인', exact: true }).click()
  await expect(page.getByRole('heading', { name: '한*안님' })).toBeVisible()
  await expect(page.locator('.kiosk-result')).toContainText('회원권 없음')
  await page.getByRole('button', { name: '처음으로', exact: true }).click()
  await page.keyboard.press('1')
  await page.getByRole('button', { name: '마지막 숫자 지우기' }).click()
  await expect(page.locator('.digit-slots')).toHaveAttribute('aria-label', '4자리 중 0자리 입력됨')
  for (const digit of '9999') await page.keyboard.press(digit)
  await page.getByRole('button', { name: '회원 확인', exact: true }).click()
  await expect(page.getByRole('heading', { name: '회원을 찾을 수 없습니다' })).toBeVisible()
  await page.getByRole('button', { name: '다시 입력' }).click()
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
    page.getByRole('heading', { name: '아직 저장된 출석 기록이 없습니다' }),
  ).toBeVisible()
  await page.goto('/admin/suwon/settings')
  await expect(page.getByRole('heading', { name: '기본 설정', exact: true })).toBeVisible()
  await page.goto('/missing-route')
  await expect(page.getByRole('heading', { name: '페이지를 찾을 수 없습니다' })).toBeVisible()
  expect(errors).toEqual([])
})

test('모바일 관리자와 세로·가로 태블릿에서 화면 넘침 없음', async ({ page }) => {
  for (const viewport of [
    { width: 375, height: 812 },
    { width: 768, height: 1024 },
    { width: 1024, height: 768 },
  ]) {
    await page.setViewportSize(viewport)
    for (const route of [
      '/admin/suwon',
      '/admin/suwon/members',
      '/admin/suwon/development',
      '/kiosk/suwon',
    ]) {
      await page.goto(route)
      await expect(page.locator('h1')).toBeVisible()
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth > window.innerWidth,
      )
      expect(overflow, `${route} at ${viewport.width}px`).toBe(false)
    }
    await page.goto('/kiosk/suwon')
    const target = await page.getByRole('button', { name: '숫자 1', exact: true }).boundingBox()
    expect(target?.height).toBeGreaterThanOrEqual(60)
  }
})

test('관리자 지점 전환·새로고침·직접 상세 접근의 데이터 분리', async ({ page }) => {
  await page.goto('/admin/suwon/members/demo-01')
  await expect(page.getByRole('heading', { name: '김도윤', exact: true })).toBeVisible()
  await page.getByRole('combobox', { name: '관리 지점' }).selectOption('gwangju')
  await expect(page).toHaveURL(/\/admin\/gwangju$/)
  await expect(page.getByRole('heading', { name: '김도윤', exact: true })).toHaveCount(0)
  await page.getByRole('link', { name: '회원 관리', exact: true }).click()
  await expect(page.locator('tbody tr')).toHaveCount(1)
  await expect(page.locator('tbody')).toContainText('윤가람')
  await page.reload()
  await expect(page.getByRole('combobox', { name: '관리 지점' })).toHaveValue('gwangju')
  await expect(page.locator('tbody')).toContainText('윤가람')
  await expect(page.getByRole('link', { name: '태블릿 화면', exact: true })).toHaveAttribute(
    'href',
    '/kiosk/gwangju',
  )
  await page.goto('/admin/gwangju/members/demo-01')
  await expect(page.getByRole('heading', { name: '회원을 찾을 수 없습니다' })).toBeVisible()
  await page.goto('/admin/seongnam/members')
  await expect(page.locator('tbody tr')).toHaveCount(1)
  await expect(page.locator('tbody')).toContainText('오하늘')
})

test('키오스크 지점 선택·동일 번호 분리·없는 지점 안내', async ({ page }) => {
  await page.goto('/kiosk')
  await expect(page.getByRole('heading', { name: '이용 지점을 선택해주세요' })).toBeVisible()
  await page.getByRole('link', { name: '광주점', exact: true }).click()
  await expect(page).toHaveURL(/\/kiosk\/gwangju$/)
  await expect(page.locator('.digit-slots')).toHaveAttribute('aria-label', '4자리 중 0자리 입력됨')
  for (const digit of '5678') await page.keyboard.press(digit)
  await page.getByRole('button', { name: '회원 확인', exact: true }).click()
  await expect(page.getByRole('heading', { name: '윤*람님' })).toBeVisible()
  await expect(page.getByRole('heading', { name: '이*연님' })).toHaveCount(0)
  await page.goto('/kiosk/seongnam')
  await expect(page.locator('.digit-slots')).toHaveAttribute('aria-label', '4자리 중 0자리 입력됨')
  for (const digit of '5678') await page.keyboard.press(digit)
  await page.getByRole('button', { name: '회원 확인', exact: true }).click()
  await expect(page.getByRole('heading', { name: '회원을 찾을 수 없습니다' })).toBeVisible()
  for (const route of ['/kiosk/unknown', '/admin/unknown', '/kiosk/광주']) {
    await page.goto(route)
    await expect(page.getByRole('heading', { name: '페이지를 찾을 수 없습니다' })).toBeVisible()
  }
})

test('조회 API의 캐시 재사용과 상품·로딩 상태 표시', async ({ page, request }) => {
  const first = await request.get('/api/preview/branches/rouge-suwon')
  expect(first.ok()).toBe(true)
  const firstSnapshot = await first.json()
  const again = await (await request.get('/api/preview/branches/rouge-suwon')).json()
  expect(again.metadata).toEqual(firstSnapshot.metadata)
  expect(firstSnapshot.metadata.source).toBe('local-test')
  await page.goto('/admin/suwon/settings')
  await expect(page.locator('tbody tr')).toHaveCount(3)
  await expect(page.getByRole('heading', { name: '데이터 조회 상태' })).toBeVisible()
  await expect(page.getByText('미연결 · 서버 재시작 시 다시 불러옵니다.')).toBeVisible()
  const response = await request.post('/api/preview/branches/rouge-gwangju/kiosk', {
    data: { lastFour: '5678' },
  })
  const members = await response.json()
  expect(members).toHaveLength(1)
  expect(members[0].displayName).toBe('윤*람')
  expect(members[0]).not.toHaveProperty('phone')
  expect(members[0]).not.toHaveProperty('note')
})
