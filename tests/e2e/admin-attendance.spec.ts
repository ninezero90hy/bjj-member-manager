import { test, expect, type Page } from '@playwright/test'
const date = '2026-10-07'
async function session(page: Page) {
  await page.clock.install({ time: new Date('2026-10-07T00:00:00Z') })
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
  await page.route('**/api/admin/me', (route) =>
    route.fulfill({
      json: {
        admin: {
          id: 'synthetic-admin',
          name: '가상 관리자',
          email: 'attendance@example.test',
          role: 'branch_admin',
          version: 1,
        },
        dojos: [{ id: 'rouge-suwon', slug: 'suwon', name: '수원점' }],
        csrfToken: 'synthetic-csrf',
        expiresAt: '2026-10-08T00:00:00.000Z',
      },
    }),
  )
}
test('날짜별 조회는 한국 시각·저장 회원을 표시하고 날짜 변경은 첫 페이지부터 조회한다', async ({
  page,
}) => {
  await session(page)
  const queries: string[] = []
  await page.route('**/api/admin/dojos/rouge-suwon/attendances?*', (route) => {
    const url = new URL(route.request().url()),
      requested = url.searchParams.get('date')
    queries.push(url.search)
    return route.fulfill({
      json: {
        branchId: 'rouge-suwon',
        memberId: null,
        date: requested,
        today: date,
        entries:
          requested === date
            ? [
                {
                  id: 'saved',
                  memberId: 'member',
                  name: '가상 출석 회원',
                  attendanceDate: date,
                  checkedInAt: '2026-10-07T00:00:00.000Z',
                  source: 'kiosk',
                  reason: '',
                },
              ]
            : [],
        pagination: { page: Number(url.searchParams.get('page')), pageSize: 20, hasMore: true },
      },
    })
  })
  await page.goto('/admin/suwon/attendance')
  await expect(page.getByText('가상 출석 회원')).toBeVisible()
  await expect(page.getByText('09:00:00', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: '다음 출석 페이지' }).click()
  await expect.poll(() => queries.at(-1)).toContain('page=2')
  await page.getByLabel('출석 조회 날짜').fill('2026-10-08')
  await expect(page.getByText('저장된 출석이 없습니다', { exact: true })).toBeVisible()
  expect(queries.at(-1)).toContain('page=1')
})
test('출석 조회 실패는 빈 출석으로 표시하지 않고 다시 조회한다', async ({ page }) => {
  await session(page)
  await page.route('**/api/admin/dojos/rouge-suwon/attendances?*', (route) =>
    route.fulfill({ status: 503, json: { code: 'DATABASE_UNAVAILABLE' } }),
  )
  await page.goto('/admin/suwon/attendance')
  await expect(page.getByRole('alert')).toContainText('출석 기록을 불러오지 못했습니다')
  await expect(page.getByText('저장된 출석이 없습니다', { exact: true })).toHaveCount(0)
})
