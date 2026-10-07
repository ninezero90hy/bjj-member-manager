import { expect, test, type Page } from '@playwright/test'
import writeXlsxFile from 'write-excel-file/node'
import readXlsxFile from 'read-excel-file/node'
import { MEMBER_TRANSFER_HEADERS } from '../../src/domain/memberTransfer.ts'

const branchId = 'rouge-suwon'
const first = {
  id: 'synthetic-transfer-first',
  branchId,
  name: '가상가',
  phone: '01011111234',
  registeredDate: '2026-10-07',
  note: '=SUM(1,2)',
  belt: 'white',
  stripes: 0,
  version: 1,
  withdrawnAt: null,
  status: 'none',
}
const second = { ...first, id: 'synthetic-transfer-second', name: '가상나' }
const spreadsheetId = 'synthetic-spreadsheet-123456'
async function setup(page: Page) {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'google', {
      value: {
        accounts: {
          id: {},
          oauth2: {
            hasGrantedAllScopes: () => true,
            initTokenClient: (options: { callback: (value: unknown) => void }) => ({
              requestAccessToken: () =>
                options.callback({ access_token: 'synthetic-sheets-token' }),
            }),
          },
        },
      },
    })
  })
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
          email: 'transfer@example.test',
          role: 'branch_admin',
          version: 2,
        },
        dojos: [{ id: branchId, slug: 'suwon', name: '수원점' }],
        csrfToken: 'synthetic-csrf',
        expiresAt: new Date(Date.now() + 3600000).toISOString(),
      },
    }),
  )
  await page.route('**/api/admin/dojos/*/members?*', (route) =>
    route.fulfill({
      json: {
        branchId,
        members: [first],
        today: '2026-10-07',
        environment: 'test',
        pagination: { page: 1, pageSize: 20, hasMore: false },
      },
    }),
  )
  await page.route('**/api/admin/dojos/*/member-export', (route) =>
    route.fulfill({
      json: {
        branchId,
        members: [first, second].map(({ id, name, phone, registeredDate, note }) => ({
          id,
          name,
          phone,
          registeredDate,
          note,
        })),
      },
    }),
  )
  await page.goto('/admin/suwon/members')
  await page.getByRole('button', { name: '회원 가져오기·내보내기', exact: true }).click()
}
async function importFile(page: Page, rows: string[][]) {
  const buffer = await writeXlsxFile(
    [[...MEMBER_TRANSFER_HEADERS], ...rows].map((row) =>
      row.map((value) => ({ type: String, value })),
    ),
    { sheet: '회원' },
  ).toBuffer()
  await page.getByLabel('신규 회원 XLSX 선택').setInputFiles({
    name: 'synthetic.xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer,
  })
}
test('XLSX 내보내기는 전체 기본정보·문자열 전화번호와 수식처럼 보이는 메모를 보존한다', async ({
  page,
}) => {
  await setup(page)
  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: '지점 전체 엑셀 내보내기' }).click()
  const file = await download
  expect(file.suggestedFilename()).toBe('MAT-suwon-회원.xlsx')
  const path = await file.path()
  expect(path).not.toBeNull()
  if (!path) throw new Error('다운로드 파일 없음')
  const sheets = await readXlsxFile(path)
  expect(sheets[0].data[1]).toEqual([
    'synthetic-transfer-first',
    '가상가',
    '01011111234',
    '2026-10-07',
    '=SUM(1,2)',
  ])
  expect(sheets[0].data).toHaveLength(3)
})
test('오류 행이 있으면 저장하지 않고 부분 저장 이후 미확정 행만 같은 키로 확인한다', async ({
  page,
}) => {
  await setup(page)
  const attempts: { key: string; body: unknown }[] = []
  await page.route('**/api/admin/dojos/rouge-suwon/members', (route) => {
    attempts.push({
      key: route.request().headers()['idempotency-key'],
      body: route.request().postDataJSON(),
    })
    if (attempts.length === 2) return route.fulfill({ status: 503, body: 'platform failure' })
    const input: unknown = route.request().postDataJSON()
    const base = attempts.length === 1 ? first : second
    return route.fulfill({
      status: 201,
      json: { member: { ...base, ...(input && typeof input === 'object' ? input : {}) } },
    })
  })
  await importFile(page, [['existing', '가상가', '01011111234', '2026-10-07', '']])
  await expect(
    page.getByText('회원 ID가 있는 행은 기존 회원입니다. 신규 가져오기에 사용할 수 없습니다.'),
  ).toBeVisible()
  await expect(page.getByRole('button', { name: '1명 신규 등록' })).toBeDisabled()
  expect(attempts).toHaveLength(0)
  await importFile(page, [
    ['', '가상가', '01011111234', '2026-10-07', ''],
    ['', '가상나', '01011111234', '2026-10-07', ''],
  ])
  await page.getByRole('button', { name: '2명 신규 등록' }).click()
  await expect(page.getByText('저장 결과가 미확정입니다.', { exact: false })).toBeVisible()
  await expect(page.getByText('검토 2행 · 오류 0행 · 저장 확인 1명')).toBeVisible()
  expect(attempts).toHaveLength(2)
  await page.getByRole('button', { name: '같은 가져오기 다시 확인' }).click()
  await expect(page.getByText('검토 2행 · 오류 0행 · 저장 확인 2명')).toBeVisible()
  expect(attempts).toHaveLength(3)
  expect(attempts[2]).toEqual(attempts[1])
  expect(attempts[0].key).not.toBe(attempts[1].key)
  expect(await page.evaluate(() => Object.keys(localStorage))).toEqual([])
})
test('Google 시트는 지정 문서에만 새 탭으로 문자열 기록하고 성공 응답을 확인한다', async ({
  page,
}) => {
  await setup(page)
  const writes: unknown[] = []
  await page.route('https://sheets.googleapis.com/**', (route) => {
    const input: unknown = route.request().postDataJSON()
    writes.push(input)
    if (
      !input ||
      typeof input !== 'object' ||
      !('requests' in input) ||
      !Array.isArray(input.requests)
    )
      throw new Error('Google 요청 형식')
    const properties = input.requests[0].addSheet.properties
    expect(route.request().headers()['authorization']).toBe('Bearer synthetic-sheets-token')
    expect(input.requests[1].updateCells.rows[1].values[2].userEnteredValue).toEqual({
      stringValue: '01011111234',
    })
    expect(input.requests[1].updateCells.rows[1].values[4].userEnteredValue).toEqual({
      stringValue: '=SUM(1,2)',
    })
    return route.fulfill({ json: { spreadsheetId, replies: [{ addSheet: { properties } }, {}] } })
  })
  await page
    .getByLabel('Google 스프레드시트 주소 또는 문서 ID')
    .fill(`https://docs.google.com/spreadsheets/d/${spreadsheetId}/edit`)
  await page.getByRole('checkbox').check()
  const send = page.getByRole('button', { name: 'Google 동의 후 새 탭 내보내기' })
  await expect(send).toBeEnabled()
  await send.click()
  await expect(page.getByText('2명 Google 시트 내보내기를 확인했습니다.')).toBeVisible()
  expect(writes).toHaveLength(1)
  await expect(send).toBeDisabled()
  expect(await page.evaluate(() => Object.keys(localStorage))).toEqual([])
})
test('Google 시트 기록 실패는 완료로 표시하지 않고 대상 확인 링크를 유지하며 재전송하지 않는다', async ({
  page,
}) => {
  await setup(page)
  const attempts: string[] = []
  await page.route('https://sheets.googleapis.com/**', (route) => {
    attempts.push(route.request().url())
    return route.fulfill({ status: 503, json: { error: 'synthetic-private-error' } })
  })
  await page.getByLabel('Google 스프레드시트 주소 또는 문서 ID').fill(spreadsheetId)
  await page.getByRole('checkbox').check()
  const send = page.getByRole('button', { name: 'Google 동의 후 새 탭 내보내기' })
  await expect(send).toBeEnabled()
  await send.click()
  await expect(
    page.getByText('Google 시트 기록 결과를 확인하지 못했습니다.', { exact: false }),
  ).toBeVisible()
  await expect(page.getByRole('link', { name: 'Google 대상 탭 확인' })).toHaveAttribute(
    'href',
    new RegExp(`^https://docs.google.com/spreadsheets/d/${spreadsheetId}/edit#gid=\\d+$`),
  )
  await expect(send).toBeDisabled()
  expect(attempts).toHaveLength(1)
  await expect(page.getByText('synthetic-private-error')).toHaveCount(0)
})
