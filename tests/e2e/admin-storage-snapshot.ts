import { expect, type Page } from '@playwright/test'

async function readStorage(page: Page) {
  return page.evaluate(() => ({ local: { ...localStorage }, session: { ...sessionStorage } }))
}

function expectAdminStorageShape(storage: Awaited<ReturnType<typeof readStorage>>) {
  expect(storage).toEqual({
    local: {
      'bjj.admin.logout.guard': 'clear'.padEnd(128, ' '),
      'bjj.admin.logout.last-revoked': 'none'.padEnd(128, ' '),
      'bjj.admin.logout.storage-probe': expect.stringMatching(
        /^probe:[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12} {86}$/u,
      ),
    },
    session: {},
  })
}

/** 발급 전에 허용된 비민감 인증 표식과 전체 저장소를 확인한다. */
export async function captureAdminStorage(page: Page) {
  const storage = await readStorage(page)
  expectAdminStorageShape(storage)
  return storage
}

/** 발급과 재확인 뒤 전체 저장소와 자격 정보 부재를 비교한다. */
export async function expectStorageUnchanged(
  page: Page,
  baseline: Awaited<ReturnType<typeof captureAdminStorage>>,
  credential: string,
  idempotencyKey: string,
) {
  expect(credential).not.toBe('')
  expect(idempotencyKey).not.toBe('')
  const storage = await readStorage(page)
  for (const original of [baseline, storage]) {
    const serialized = JSON.stringify(original)
    expect(serialized).not.toContain(credential)
    expect(serialized).not.toContain(idempotencyKey)
  }
  expectAdminStorageShape(storage)
  expectAdminStorageShape(baseline)
  const normalize = (value: typeof storage) => ({
    ...value,
    local: { ...value.local, 'bjj.admin.logout.storage-probe': 'verified-probe' },
  })
  expect(normalize(storage)).toEqual(normalize(baseline))
}

/** 연결 코드 검사의 실패 메시지에는 저장소 값이나 자격 원문을 싣지 않는다. */
export async function expectStorageUnchangedRedacted(
  page: Page,
  baseline: Awaited<ReturnType<typeof captureAdminStorage>>,
  credential: string,
  idempotencyKey: string,
) {
  const storage = await readStorage(page)
  const shapeIsValid = (value: typeof storage) => {
    const local = value.local
    return (
      Object.keys(value.session).length === 0 &&
      Object.keys(local).sort().join(',') ===
        [
          'bjj.admin.logout.guard',
          'bjj.admin.logout.last-revoked',
          'bjj.admin.logout.storage-probe',
        ]
          .sort()
          .join(',') &&
      local['bjj.admin.logout.guard'] === 'clear'.padEnd(128, ' ') &&
      local['bjj.admin.logout.last-revoked'] === 'none'.padEnd(128, ' ') &&
      /^probe:[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12} {86}$/u.test(
        local['bjj.admin.logout.storage-probe'] ?? '',
      )
    )
  }
  expect(credential.length > 0 && idempotencyKey.length > 0).toBe(true)
  for (const original of [baseline, storage]) {
    const serialized = JSON.stringify(original)
    expect(!serialized.includes(credential) && !serialized.includes(idempotencyKey)).toBe(true)
    expect(shapeIsValid(original)).toBe(true)
  }
  const normalize = (value: typeof storage) => ({
    session: value.session,
    local: {
      'bjj.admin.logout.guard': value.local['bjj.admin.logout.guard'],
      'bjj.admin.logout.last-revoked': value.local['bjj.admin.logout.last-revoked'],
      'bjj.admin.logout.storage-probe': 'verified-probe',
    },
  })
  expect(JSON.stringify(normalize(storage)) === JSON.stringify(normalize(baseline))).toBe(true)
}
