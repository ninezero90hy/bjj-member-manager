import { expect, test, type Page } from '@playwright/test'
import type { AdminSession } from '../../src/domain/admin.ts'
import type { ManagedMember } from '../../src/domain/memberManagement.ts'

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
  pagination: { page: 1, pageSize: 20, hasMore: false },
}
async function mockSession(page: Page) {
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
    expiresAt: new Date(Date.now() + 3600000).toISOString(),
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
  await page.route('**/api/admin/me', (route) => route.fulfill({ json: session }))
}

test('미확정 등록은 같은 키로 확인하고 성공 후 직접 상세와 새로고침에서 저장 회원을 표시한다', async ({
  page,
}) => {
  await mockSession(page)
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
    if (requests.length === 1)
      return route.fulfill({ status: 503, json: { code: 'DATABASE_UNAVAILABLE' } })
    return route.fulfill({ status: 201, json: { member } })
  })
  await page.route('**/api/admin/dojos/rouge-suwon/members/synthetic-registered-member', (route) =>
    route.fulfill({
      json: { branchId: member.branchId, member, today: directory.today, environment: 'test' },
    }),
  )
  await page.goto('/admin/suwon/members')
  await page.getByRole('button', { name: '회원 등록', exact: true }).click()
  const form = page.getByRole('region', { name: '회원 등록', exact: true })
  await form.getByLabel('이름', { exact: true }).fill(member.name)
  await form.getByLabel('전화번호', { exact: true }).fill('010-1111-5678')
  await form.getByLabel('메모', { exact: true }).fill(member.note)
  await form.getByRole('button', { name: '회원 저장', exact: true }).click()
  await expect(form.getByRole('alert')).toContainText('확정되지 않았습니다')
  await expect(form.getByLabel('이름', { exact: true })).toBeDisabled()
  await page.getByRole('textbox', { name: '회원 이름 또는 전화번호 검색' }).fill('가상')
  await expect(page.getByRole('button', { name: '다시 불러오기', exact: true })).toBeEnabled()
  await expect(form.getByLabel('이름', { exact: true })).toBeDisabled()
  await form.getByRole('button', { name: '같은 요청 다시 확인' }).click()
  await expect(page).toHaveURL(/members\/synthetic-registered-member$/)
  await expect(page.getByRole('heading', { name: member.name, exact: true })).toBeVisible()
  expect(requests).toHaveLength(2)
  expect(requests[0]).toEqual(requests[1])
  expect(requests[0].key).toBeTruthy()
  await page.reload()
  await expect(page.getByRole('heading', { name: member.name, exact: true })).toBeVisible()
  await expect(page.getByText(member.note, { exact: true })).toBeVisible()
})

test('서버 검색·상태·페이지를 요청하며 조회 실패를 빈 목록으로 표시하지 않는다', async ({
  page,
}) => {
  await mockSession(page)
  let failed = false
  const parameters: string[] = []
  await page.route('**/api/admin/dojos/rouge-suwon/members?*', (route) => {
    const query = new URL(route.request().url()).searchParams
    parameters.push(query.toString())
    if (failed) return route.fulfill({ status: 503, json: { code: 'DATABASE_UNAVAILABLE' } })
    const pageNumber = Number(query.get('page'))
    return route.fulfill({
      json: {
        ...directory,
        pagination: { page: pageNumber, pageSize: 20, hasMore: pageNumber === 1 },
      },
    })
  })
  await page.goto('/admin/suwon/members')
  await expect(page.getByText(member.name, { exact: true })).toBeVisible()
  await page.getByRole('button', { name: '다음 페이지', exact: true }).click()
  await expect.poll(() => parameters.some((query) => query.includes('page=2'))).toBe(true)
  await page.getByLabel('회원권 상태', { exact: true }).selectOption('none')
  await expect
    .poll(() => parameters.some((query) => query.includes('status=none&page=1')))
    .toBe(true)
  await page.getByRole('textbox', { name: '회원 이름 또는 전화번호 검색' }).fill('010-1111')
  await expect.poll(() => parameters.some((query) => query.includes('q=010-1111'))).toBe(true)
  await expect(page.getByText(member.name, { exact: true })).toBeVisible()
  failed = true
  await page.getByRole('button', { name: '다시 불러오기', exact: true }).click()
  await expect(page.getByRole('alert')).toBeVisible()
  await expect(page.getByText(member.name, { exact: true })).toHaveCount(0)
  await expect(page.getByRole('heading', { name: '검색 결과가 없습니다' })).toHaveCount(0)
})
