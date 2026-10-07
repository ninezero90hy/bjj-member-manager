import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import type { AdminSession } from '../../src/domain/admin.ts'

const MOCK_GOOGLE_CLIENT = 'synthetic-ui-client.apps.googleusercontent.com'
const MOCK_NONCE = 'synthetic-ui-nonce'

function syntheticSession(): AdminSession {
  return {
    admin: {
      id: 'synthetic-ui-admin',
      name: '가상 승인 관리자',
      email: 'synthetic-ui@example.test',
      role: 'branch_admin',
      version: 1,
    },
    dojos: [{ id: 'rouge-suwon', slug: 'suwon', name: '수원점' }],
    csrfToken: 'synthetic-ui-csrf',
    expiresAt: new Date(Date.now() + 60 * 60 * 1_000).toISOString(),
  }
}

/** Google SDK와 인증 응답의 화면 계약만 검증한다. 실제 서명 검증은 Workers 테스트가 담당한다. */
async function mockGoogleLogin(page: Page) {
  await page.route('**/api/admin/auth/config', (route) =>
    route.fulfill({
      json: {
        enabled: true,
        configured: true,
        previewEnabled: false,
        clientId: MOCK_GOOGLE_CLIENT,
      },
    }),
  )
  await page.route('**/api/admin/me', (route) =>
    route.fulfill({
      status: 401,
      json: { code: 'AUTH_REQUIRED', message: '로그인이 필요합니다.' },
    }),
  )
  await page.route('**/api/admin/auth/challenge', (route) =>
    route.fulfill({
      json: { nonce: MOCK_NONCE, clientId: MOCK_GOOGLE_CLIENT },
    }),
  )
  await page.route('https://accounts.google.com/gsi/client', (route) =>
    route.fulfill({
      contentType: 'application/javascript',
      body: `
      let configuration;
      window.google = { accounts: { id: {
        initialize(options) { configuration = options; },
        renderButton(container) {
          const button = document.createElement('button');
          button.textContent = '가상 Google 로그인';
          button.addEventListener('click', () => {
            if (configuration.nonce !== '${MOCK_NONCE}' || configuration.auto_select !== false) {
              throw new Error('Google nonce 또는 수동 로그인 설정 불일치');
            }
            configuration.callback({ credential: 'synthetic-ui-credential' });
          });
          container.append(button);
        },
        disableAutoSelect() {}
      } } };
    `,
    }),
  )
}

test('인증 미설정 환경에서는 관리자 화면 대신 설정 안내를 표시한다', async ({ page }) => {
  await page.route('**/api/admin/auth/config', (route) =>
    route.fulfill({
      json: { enabled: true, configured: false, previewEnabled: true },
    }),
  )
  await page.goto('/admin/suwon/members')
  await expect(page).toHaveURL(/\/login$/)
  await expect(
    page.getByText('이 환경에는 관리자 로그인이 아직 설정되지 않았습니다.', { exact: false }),
  ).toBeVisible()
  await expect(page.getByRole('textbox', { name: '회원 이름 또는 전화번호 검색' })).toHaveCount(0)
})

test('인증 설정 조회 실패를 개발 미리보기로 대체하지 않는다', async ({ page }) => {
  await page.route('**/api/admin/auth/config', (route) =>
    route.fulfill({ status: 503, body: 'unavailable' }),
  )
  await page.goto('/admin/suwon/members')
  await expect(page).toHaveURL(/\/login$/)
  await expect(page.getByRole('alert')).toContainText('관리자 로그인 상태를 확인하지 못했습니다')
  await expect(page.getByRole('link', { name: '미리보기 열기' })).toHaveCount(0)
})

test('세션 없는 관리자 접근과 Google SDK 실패는 로그인 재시도를 안내한다', async ({ page }) => {
  await mockGoogleLogin(page)
  await page.route('https://accounts.google.com/gsi/client', (route) => route.abort())
  await page.goto('/admin/suwon')
  await expect(page).toHaveURL(/\/login$/)
  await expect(page.getByRole('button', { name: '로그인 다시 시도' })).toBeVisible()
  await expect(page.getByRole('alert')).toContainText('Google 로그인 화면을 불러오지 못했습니다')
})

test('Google UI 대역: 승인 대기 신청 번호를 보여주고 관리자 접근을 허용하지 않는다', async ({
  page,
}) => {
  await mockGoogleLogin(page)
  await page.route('**/api/admin/auth/google', async (route) => {
    expect(route.request().postDataJSON()).toEqual({
      credential: 'synthetic-ui-credential',
      nonce: MOCK_NONCE,
    })
    await route.fulfill({
      status: 403,
      json: {
        code: 'ADMIN_APPROVAL_REQUIRED',
        message: '총관리자의 승인이 필요합니다.',
        requestId: 'synthetic-ui-request',
      },
    })
  })
  await page.goto('/login')
  await page.getByRole('button', { name: '가상 Google 로그인' }).click()
  await expect(page.getByRole('alert')).toContainText('승인이 필요합니다')
  await expect(page.getByText('synthetic-ui-request', { exact: true })).toBeVisible()
  await expect(page).toHaveURL(/\/login$/)
})

test('Google UI 대역: 승인 세션 표시·CSRF 로그아웃·브라우저 영구 저장 없음', async ({ page }) => {
  await mockGoogleLogin(page)
  await page.route('**/api/admin/auth/google', (route) =>
    route.fulfill({ json: syntheticSession() }),
  )
  await page.route('**/api/admin/auth/logout', async (route) => {
    expect(route.request().method()).toBe('POST')
    expect(route.request().headers()['x-csrf-token']).toBe('synthetic-ui-csrf')
    await route.fulfill({ status: 204 })
  })
  await page.goto('/login')
  await page.getByRole('button', { name: '가상 Google 로그인' }).click()
  await expect(page).toHaveURL(/\/admin\/suwon$/)
  await expect(page.getByText('가상 승인 관리자', { exact: true })).toBeVisible()
  expect(
    await page.evaluate(() => ({ local: localStorage.length, session: sessionStorage.length })),
  ).toEqual({ local: 0, session: 0 })
  await page.getByRole('button', { name: '로그아웃', exact: true }).click()
  await expect(page).toHaveURL(/\/login$/)
  await expect(page.getByText('가상 승인 관리자', { exact: true })).toHaveCount(0)
})

test('로그아웃 요청이 실패해도 현재 관리자 정보를 화면에서 제거한다', async ({ page }) => {
  await mockGoogleLogin(page)
  await page.route('**/api/admin/me', (route) => route.fulfill({ json: syntheticSession() }))
  await page.route('**/api/admin/auth/logout', (route) =>
    route.fulfill({
      status: 503,
      json: { code: 'DATABASE_UNAVAILABLE', message: '잠시 후 다시 시도해주세요.' },
    }),
  )
  await page.goto('/admin/suwon')
  await page.getByRole('button', { name: '로그아웃', exact: true }).click()
  await expect(page).toHaveURL(/\/login$/)
  await expect(page.getByRole('alert')).toContainText('잠시 후 다시 시도해주세요')
  await expect(page.getByText('가상 승인 관리자', { exact: true })).toHaveCount(0)
})

test('브라우저 시계가 앞서도 세션 재확인이 즉시 반복되지 않는다', async ({ page }) => {
  const serverSession = syntheticSession()
  const clientClock = new Date(Date.parse(serverSession.expiresAt) + 60 * 60 * 1_000)
  await page.clock.install({ time: clientClock })
  await page.clock.pauseAt(clientClock)
  await mockGoogleLogin(page)
  let sessionChecks = 0
  await page.route('**/api/admin/me', (route) => {
    sessionChecks += 1
    return route.fulfill({ json: serverSession })
  })
  await page.goto('/admin/suwon')
  await expect(page.getByText('가상 승인 관리자', { exact: true })).toBeVisible()
  expect(sessionChecks).toBe(1)
  await page.clock.fastForward(59_000)
  expect(sessionChecks).toBe(1)
  await page.clock.fastForward(1_000)
  await expect.poll(() => sessionChecks).toBe(2)
  await expect(page.getByText('가상 승인 관리자', { exact: true })).toBeVisible()
  await page.clock.fastForward(59_000)
  expect(sessionChecks).toBe(2)
})
