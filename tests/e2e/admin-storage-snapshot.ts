import { expect, type Page } from '@playwright/test'

async function readStorage(page: Page) {
  return page.evaluate(() => ({ local: { ...localStorage }, session: { ...sessionStorage } }))
}

type AdminStorage = Awaited<ReturnType<typeof readStorage>>

function hasAdminStorageShape(storage: AdminStorage) {
  const local = storage.local
  return (
    Object.keys(storage.session).length === 0 &&
    Object.keys(local).sort().join(',') ===
      ['bjj.admin.logout.guard', 'bjj.admin.logout.last-revoked', 'bjj.admin.logout.storage-probe']
        .sort()
        .join(',') &&
    local['bjj.admin.logout.guard'] === 'clear'.padEnd(128, ' ') &&
    local['bjj.admin.logout.last-revoked'] === 'none'.padEnd(128, ' ') &&
    /^probe:[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12} {86}$/u.test(
      local['bjj.admin.logout.storage-probe'] ?? '',
    )
  )
}

function normalize(storage: AdminStorage) {
  return {
    session: storage.session,
    local: {
      'bjj.admin.logout.guard': storage.local['bjj.admin.logout.guard'],
      'bjj.admin.logout.last-revoked': storage.local['bjj.admin.logout.last-revoked'],
      'bjj.admin.logout.storage-probe': 'verified-probe',
    },
  }
}

/** 발급 전에 허용된 비민감 인증 표식과 전체 저장소를 확인한다. */
export async function captureAdminStorage(page: Page) {
  const storage = await readStorage(page)
  expect(hasAdminStorageShape(storage), '관리자 저장소 형태').toBe(true)
  return storage
}

/** 발급과 재확인 뒤 저장소를 비교하며 실패 메시지에는 원문을 싣지 않는다. */
export async function expectStorageUnchanged(
  page: Page,
  baseline: AdminStorage,
  credential: string,
  idempotencyKey: string,
) {
  expect(credential.length > 0, '자격 원문 존재').toBe(true)
  expect(idempotencyKey.length > 0, '멱등 키 존재').toBe(true)
  const storage = await readStorage(page)
  for (const original of [baseline, storage]) {
    const serialized = JSON.stringify(original)
    expect(!serialized.includes(credential), '저장소에 자격 원문 없음').toBe(true)
    expect(!serialized.includes(idempotencyKey), '저장소에 멱등 키 없음').toBe(true)
    expect(hasAdminStorageShape(original), '관리자 저장소 형태').toBe(true)
  }
  expect(
    JSON.stringify(normalize(storage)) === JSON.stringify(normalize(baseline)),
    '관리자 저장소 불변',
  ).toBe(true)
}
