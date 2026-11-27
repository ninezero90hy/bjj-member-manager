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
