import { createProductStore } from '../workers/products/store.ts'
import { productManagementResponse } from '../workers/products/router.ts'
import { createD1PreviewReader } from '../workers/preview.ts'
import { createMemberChangeStore } from '../workers/members/changes.ts'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import type { D1Database } from '@cloudflare/workers-types'
import { getPlatformProxy } from 'wrangler'
import { seedDatabaseFixtures } from './database/fixtures.ts'
import { bootstrapApprovedAdmin, createAdminAccountStore } from '../workers/auth/accounts.ts'
import { createAdminSessionStore } from '../workers/auth/sessions.ts'
import { sessionCsrf } from '../workers/auth/access.ts'
import { AuthError, isRecord } from '../workers/auth/http.ts'
import { createMemberRegistrationStore, type MemberActor } from '../workers/members/registration.ts'
import { memberManagementResponse } from '../workers/members/router.ts'
import { createMemberQueryStore } from '../workers/members/queries.ts'
import { MEMBER_STATES, type MemberSearch } from '../src/domain/memberManagement.ts'
import { createMemberHistoryStore } from '../workers/members/history.ts'
import { createAdminManagementStore } from '../workers/auth/management.ts'

const PROJECT_ROOT = fileURLToPath(new URL('../', import.meta.url))
const CONFIG = join(PROJECT_ROOT, 'wrangler.jsonc')
const ENV_FILE = join(PROJECT_ROOT, '.env.worker.example')
const NOW = '2026-10-07T00:00:00.000Z'
const ORIGIN = 'http://localhost:5173'
const SUWON = 'rouge-suwon'
const GWANGJU = 'rouge-gwangju'
const INPUT = {
  name: '등록 검증 가상 회원',
  phone: '010-1111-5678',
  registeredDate: '2026-10-07',
  note: '검증용 자료',
}
const runExecutable = promisify(execFile)

/** 격리 D1의 회원·감사·멱등 상태를 비교하여 부분 저장과 재시도 중복을 검사한다. */
async function registrationCounts(database: D1Database) {
  const results = await database.batch<{ total: number }>([
    database.prepare('SELECT count(*) AS total FROM members'),
    database.prepare(
      "SELECT count(*) AS total FROM audit_logs WHERE operation = 'member_register'",
    ),
    database.prepare('SELECT count(*) AS total FROM idempotency_requests'),
  ])
  return results.map((result) => result.results[0]?.total)
}

/** 실제 SQL 검색이 현재 회원 상태와 일치하고 검색 문자열·페이지·지점 경계를 지키는지 검사한다. */
async function verifyMemberSearch(database: D1Database, actor: MemberActor, memberId: string) {
  const queries = createMemberQueryStore(database)
  const today = '2026-10-05'
  const criteria: MemberSearch = { q: '', status: 'all', page: 1 }
  await database
    .prepare('UPDATE members SET withdrawn_at = ? WHERE id = ?')
    .bind(NOW, memberId)
    .run()
  const all = await queries.list(actor, SUWON, criteria, today, NOW)
  assert.equal(all.pagination.hasMore, false)
  for (const status of MEMBER_STATES) {
    const filtered = await queries.list(actor, SUWON, { ...criteria, status }, today, NOW)
    assert.deepEqual(
      filtered.members.map((member) => member.id),
      all.members.filter((member) => member.status === status).map((member) => member.id),
    )
  }
  const phone = await queries.list(actor, SUWON, { ...criteria, q: '010-1111' }, today, NOW)
  assert(phone.members.length >= 2)
  assert(phone.members.every((member) => member.phone.includes('0101111')))
  for (const q of ['---', '()', '+']) {
    assert.equal(
      (await queries.list(actor, SUWON, { ...criteria, q }, today, NOW)).members.length,
      0,
      '숫자 없는 기호 검색이 전체 전화번호와 일치하면 안 됩니다.',
    )
  }
  assert.equal(
    (await queries.list(actor, SUWON, { ...criteria, q: "' OR 1=1 --" }, today, NOW)).members
      .length,
    0,
  )
  const registration = createMemberRegistrationStore(database)
  const special = await registration.register(
    actor,
    SUWON,
    { ...INPUT, name: '가상 100%_회원' },
    'member-search-literal-key',
    NOW,
  )
  assert.deepEqual(
    (await queries.list(actor, SUWON, { ...criteria, q: '%_' }, today, NOW)).members.map(
      (member) => member.id,
    ),
    [special.id],
  )
  for (let index = 0; index < 25; index += 1) {
    await registration.register(
      actor,
      SUWON,
      { ...INPUT, name: `페이징 가상 회원 ${String(index).padStart(2, '0')}` },
      `member-search-page-key-${index}`,
      NOW,
    )
  }
  const first = await queries.list(actor, SUWON, { ...criteria, q: '페이징 가상' }, today, NOW)
  const second = await queries.list(
    actor,
    SUWON,
    { ...criteria, q: '페이징 가상', page: 2 },
    today,
    NOW,
  )
  assert.equal(first.members.length, 20)
  assert.equal(first.pagination.hasMore, true)
  assert.equal(second.members.length, 5)
  assert.equal(second.pagination.hasMore, false)
  assert.equal(new Set([...first.members, ...second.members].map((member) => member.id)).size, 25)
  const empty = await queries.list(actor, GWANGJU, { ...criteria, q: '페이징 가상' }, today, NOW)
  assert.equal(empty.members.length, 0)
  const headers = {
    'X-Bjj-Request': '1',
    Cookie: `bjj_admin=${actor.credential}`,
    'X-Bjj-Admin-Version': String(actor.version),
  }
  const environment = {
    APP_ENV: 'test',
    TEST_TODAY: today,
    AUTH_ENABLED: 'true',
    AUTH_ORIGIN: ORIGIN,
    GOOGLE_CLIENT_ID: 'synthetic-local-client',
    DB: database,
  }
  const dependencies = { now: () => new Date(NOW) }
  const valid = await memberManagementResponse(
    new Request(`${ORIGIN}/api/admin/dojos/${SUWON}/members?status=withdrawn`, { headers }),
    environment,
    dependencies,
  )
  assert.equal(valid.status, 200)
  assert.equal(valid.headers.get('Cache-Control'), 'no-store')
  for (const query of ['page=1001', 'status=invalid', 'q=a&q=b']) {
    assert.equal(
      (
        await memberManagementResponse(
          new Request(`${ORIGIN}/api/admin/dojos/${SUWON}/members?${query}`, { headers }),
          environment,
          dependencies,
        )
      ).status,
      400,
    )
  }
}

/** 이력의 원본 snapshot·관리자·페이지·타 지점 경계와 다른 승인 관리자 조회를 대조한다. */
async function verifyMemberHistory(database: D1Database, actor: MemberActor, registeredId: string) {
  const store = createMemberHistoryStore(database)
  const queries = createMemberQueryStore(database)
  const activeId = 'fixture-suwon-active'
  const before = await store.read(actor, SUWON, activeId, 1, NOW)
  assert(before)
  assert.equal(before.periods.length, 2)
  assert(before.periods.some((period) => period.id === 'fixture-suwon-active-prior'))
  const purchase = before.purchases[0]
  assert.equal(purchase.productName, '가상 1개월권')
  assert.equal(purchase.recordedById, 'fixture-admin')
  assert(purchase.recordedBy && purchase.recordedAt && purchase.salesTermsSnapshotJson)
  const conditions: unknown = JSON.parse(purchase.salesTermsSnapshotJson)
  assert(isRecord(conditions))
  assert.equal(conditions.startDayIncluded, true)
  assert.equal(conditions.weekendHolidayAutoExtension, false)
  await database
    .prepare(
      'UPDATE membership_products SET name = ?, price_krw = ?, duration_months = ? WHERE id = ?',
    )
    .bind('가상 수정 상품', 555000, 6, 'rouge-suwon-month-1')
    .run()
  await database
    .prepare('UPDATE members SET phone = ?, phone_last4 = ? WHERE id = ?')
    .bind('01099999999', '9999', activeId)
    .run()
  assert.deepEqual(await store.read(actor, SUWON, activeId, 1, NOW), before)
  assert.equal(
    (await queries.find(actor, SUWON, activeId, INPUT.registeredDate, NOW))?.membership
      ?.productName,
    purchase.productName,
  )
  const refundedId = 'fixture-suwon-refunded'
  const refunded = await store.read(actor, SUWON, refundedId, 1, NOW)
  assert(refunded)
  assert.equal(
    (await queries.find(actor, SUWON, refundedId, INPUT.registeredDate, NOW))?.status,
    'refunded',
  )
  assert.equal(refunded.refunds.length, 1)
  assert.equal(refunded.purchases.length, 1)
  assert.equal(refunded.payments.length, 1)
  assert(
    refunded.refunds[0].reason &&
      refunded.refunds[0].recordedById &&
      refunded.refunds[0].recordedAt,
  )
  assert.equal(refunded.purchases[0].calculatedEndDate, '2026-11-01')
  assert.equal(await store.read(actor, GWANGJU, activeId, 1, NOW), undefined)
  const rows = await database
    .prepare('SELECT id FROM members WHERE dojo_id = ?')
    .bind(SUWON)
    .all<{ id: string }>()
  let pauses = 0
  let changes = 0
  for (const { id } of rows.results) {
    const history = await store.read(actor, SUWON, id, 1, NOW)
    assert(history)
    for (const group of [
      history.purchases,
      history.payments,
      history.refunds,
      history.pauses,
      history.changes,
    ]) {
      assert(group.every((entry) => entry.recordedById && entry.recordedBy && entry.recordedAt))
    }
    for (const pause of history.pauses) {
      pauses += 1
      if (pause.status === 'registered') continue
      assert(pause.resolvedById && pause.resolvedAt)
    }
    for (const change of history.changes) {
      changes += 1
      assert(change.afterStatus === 'active' || change.afterStatus === 'refunded')
      assert(change.daysDelta === null || Number.isSafeInteger(change.daysDelta))
      if (change.kind === 'registration') assert.equal(typeof change.durationMonths, 'number')
    }
  }
  assert(pauses > 0 && changes > 0)
  const originalChangeCount = before.changes.length
  for (let index = 0; index < 25; index += 1) {
    await database
      .prepare(
        `INSERT INTO membership_period_changes
      (id, dojo_id, member_id, period_id, kind, before_start_date, before_end_date, after_start_date, after_end_date,
       before_status, after_status, days_delta, reason, created_by_admin_id, created_at)
      VALUES (?, ?, ?, ?, 'adjustment', '2026-10-02', '2026-11-01', '2026-10-02', '2026-11-01', 'active', 'active', 0, '가상 페이지 검사', ?, ?)`,
      )
      .bind(
        `synthetic-history-page-${String(index).padStart(2, '0')}`,
        SUWON,
        activeId,
        'fixture-suwon-active-period',
        actor.adminId,
        NOW,
      )
      .run()
  }
  const first = await store.read(actor, SUWON, activeId, 1, NOW)
  const second = await store.read(actor, SUWON, activeId, 2, NOW)
  assert(first && second)
  assert.equal(first.changes.length, 20)
  assert.equal(first.pagination.hasMore, true)
  assert.equal(second.changes.length, 5 + originalChangeCount)
  assert.equal(second.pagination.hasMore, false)
  assert.equal(
    new Set([...first.changes, ...second.changes].map((entry) => entry.id)).size,
    25 + originalChangeCount,
  )
  const environment = {
    APP_ENV: 'test',
    AUTH_ENABLED: 'true',
    AUTH_ORIGIN: ORIGIN,
    GOOGLE_CLIENT_ID: 'synthetic-local-client',
    DB: database,
  }
  const dependencies = { now: () => new Date(NOW) }
  const headers = {
    Cookie: `bjj_admin=${actor.credential}`,
    'X-Bjj-Request': '1',
    'X-Bjj-Admin-Version': String(actor.version),
  }
  const historyRequest = (dojoId: string, query = 'page=1') =>
    new Request(`${ORIGIN}/api/admin/dojos/${dojoId}/members/${activeId}/history?${query}`, {
      headers,
    })
  const response = await memberManagementResponse(historyRequest(SUWON), environment, dependencies)
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('Cache-Control'), 'no-store')
  assert.equal(
    (await memberManagementResponse(historyRequest(GWANGJU), environment, dependencies)).status,
    404,
  )
  for (const query of ['page=0', 'page=1001', 'page=1&page=2', 'q=invalid'])
    assert.equal(
      (await memberManagementResponse(historyRequest(SUWON, query), environment, dependencies))
        .status,
      400,
    )
  const failure = await memberManagementResponse(historyRequest(SUWON), environment, {
    ...dependencies,
    history: {
      async read() {
        throw new Error('synthetic read failure')
      },
    },
  })
  assert.equal(failure.status, 503)
  const failureBody: unknown = await failure.json()
  assert(isRecord(failureBody) && !('purchases' in failureBody))
  const requestId = await createAdminAccountStore(database).requestApproval(
    {
      sub: 'synthetic-second-member-admin',
      email: 'second-member@example.invalid',
      name: '다른 가상 관리자',
    },
    NOW,
  )
  const approved = await createAdminManagementStore(database).approve(
    actor,
    { requestId, role: 'branch_admin', dojoIds: [SUWON] },
    NOW,
  )
  const issued = await createAdminSessionStore(database).issue(approved.id, NOW)
  const anotherActor = {
    adminId: approved.id,
    credential: issued.credential,
    version: approved.version,
  }
  assert.equal(
    (await queries.find(anotherActor, SUWON, registeredId, INPUT.registeredDate, NOW))?.id,
    registeredId,
  )
  const otherProducts = await createProductStore(database).list(anotherActor, SUWON, 1, NOW)
  assert(otherProducts.products.every((product) => product.branchId === SUWON))
  await assert.rejects(
    () => createProductStore(database).list(anotherActor, GWANGJU, 1, NOW),
    (error: unknown) => error instanceof AuthError && error.status === 403,
  )
  const otherResponse = await memberManagementResponse(
    new Request(`${ORIGIN}/api/admin/dojos/${SUWON}/members/${registeredId}`, {
      headers: {
        'X-Bjj-Request': '1',
        Cookie: `bjj_admin=${issued.credential}`,
        'X-Bjj-Admin-Version': String(approved.version),
      },
    }),
    environment,
    dependencies,
  )
  assert.equal(otherResponse.status, 200)
  await assert.rejects(
    () => store.read(anotherActor, GWANGJU, activeId, 1, NOW),
    (error: unknown) => error instanceof AuthError && error.status === 403,
  )
}

/** 수정 충돌·재시도·감사 실패·탈퇴 후 보존을 실제 D1에서 확인한다. */
async function verifyMemberChanges(database: D1Database, actor: MemberActor) {
  const member = await createMemberRegistrationStore(database).register(
    actor,
    SUWON,
    INPUT,
    'member-change-original',
    NOW,
  )
  const store = createMemberChangeStore(database)
  const edit = { ...INPUT, phone: '01099991234', version: 1 }
  const saved = await store.edit(actor, SUWON, member.id, edit, 'member-change-edit-key', NOW)
  assert.equal(saved.version, 2)
  assert.deepEqual(
    await store.edit(actor, SUWON, member.id, edit, 'member-change-edit-key', NOW),
    saved,
  )
  const beforeUnauthorized = await registrationCounts(database)
  await assert.rejects(
    () =>
      store.edit(
        { ...actor, version: actor.version + 1 },
        SUWON,
        member.id,
        edit,
        'member-change-revoked',
        NOW,
      ),
    (error: unknown) => error instanceof AuthError && error.status === 403,
  )
  await assert.rejects(
    () => store.edit(actor, GWANGJU, member.id, edit, 'member-change-foreign', NOW),
    (error: unknown) => error instanceof AuthError && error.status === 409,
  )
  await assert.rejects(
    () =>
      store.edit(
        actor,
        SUWON,
        member.id,
        { ...edit, phone: '01000000000' },
        'member-change-edit-key',
        NOW,
      ),
    (error: unknown) => error instanceof AuthError && error.status === 409,
  )
  assert.deepEqual(await registrationCounts(database), beforeUnauthorized)
  const beforeConflict = await registrationCounts(database)
  await assert.rejects(
    () => store.edit(actor, SUWON, member.id, edit, 'member-change-stale-key', NOW),
    (error: unknown) => error instanceof AuthError && error.status === 409,
  )
  assert.deepEqual(await registrationCounts(database), beforeConflict)
  const races = await Promise.allSettled(
    [2, 3].map((index) =>
      store.edit(
        actor,
        SUWON,
        member.id,
        { ...edit, version: 2, name: `동시 수정 ${index}` },
        `member-change-race-${index}`,
        NOW,
      ),
    ),
  )
  assert.equal(races.filter((result) => result.status === 'fulfilled').length, 1)
  const beforeFailure = await database
    .prepare('SELECT * FROM members WHERE id = ?')
    .bind(member.id)
    .first()
  await database.exec(
    "CREATE TRIGGER reject_member_change BEFORE INSERT ON audit_logs WHEN NEW.operation = 'member_edit' BEGIN SELECT RAISE(ABORT, 'synthetic audit failure'); END",
  )
  await assert.rejects(() =>
    store.edit(actor, SUWON, member.id, { ...edit, version: 3 }, 'member-change-rollback', NOW),
  )
  assert.deepEqual(
    await database.prepare('SELECT * FROM members WHERE id = ?').bind(member.id).first(),
    beforeFailure,
  )
  assert.equal(
    await database
      .prepare('SELECT id FROM idempotency_requests WHERE idempotency_key = ?')
      .bind('member-change-rollback')
      .first(),
    null,
  )
  await database.exec('DROP TRIGGER reject_member_change')
  const withdrawal = await store.withdraw(
    actor,
    SUWON,
    member.id,
    { version: 3 },
    'member-withdraw-key',
    NOW,
  )
  assert.equal(withdrawal.version, 4)
  assert.deepEqual(
    await store.withdraw(actor, SUWON, member.id, { version: 3 }, 'member-withdraw-key', NOW),
    withdrawal,
  )
  const current = await createMemberQueryStore(database).find(
    actor,
    SUWON,
    member.id,
    INPUT.registeredDate,
    NOW,
  )
  assert.equal(current?.status, 'withdrawn')
  assert.equal(current?.phone, edit.phone)
  const audits = await database
    .prepare(
      "SELECT before_json, after_json, actor_admin_id FROM audit_logs WHERE member_id = ? AND operation IN ('member_edit', 'member_withdraw')",
    )
    .bind(member.id)
    .all<{ before_json: string; after_json: string; actor_admin_id: string }>()
  assert.equal(audits.results.length, 3)
  assert(
    audits.results.every(
      (audit) => audit.actor_admin_id === actor.adminId && audit.before_json && audit.after_json,
    ),
  )
  await assert.rejects(
    () => store.edit(actor, SUWON, member.id, { ...edit, version: 4 }, 'member-withdraw-edit', NOW),
    (error: unknown) => error instanceof AuthError && error.status === 409,
  )
}

/** 상품 저장·판매 중지·다른 관리자 조회·원구매 불변성과 감사 실패 롤백을 확인한다. */
async function verifyProducts(database: D1Database, actor: MemberActor) {
  const store = createProductStore(database)
  const input = {
    name: '가상 1개월 상품',
    durationMonths: 1,
    price: 100000,
    isActive: true,
    salesTerms: '약정한 혜택 없음',
  }
  const saved = await store.create(actor, SUWON, input, 'product-create-same-key', NOW)
  assert.deepEqual(await store.create(actor, SUWON, input, 'product-create-same-key', NOW), saved)
  const races = await Promise.all(
    Array.from({ length: 4 }, () =>
      store.create(actor, SUWON, input, 'product-create-race-key', NOW),
    ),
  )
  assert.equal(new Set(races.map((result) => result.targetId)).size, 1)
  const before = await createMemberHistoryStore(database).read(
    actor,
    SUWON,
    'fixture-suwon-refunded',
    1,
    NOW,
  )
  const originalProduct = await database
    .prepare('SELECT product_id AS id FROM membership_purchases WHERE member_id = ?')
    .bind('fixture-suwon-refunded')
    .first<{ id: string }>()
  assert(originalProduct)
  const linkedProduct = (await store.list(actor, SUWON, 1, NOW)).products.find(
    (candidate) => candidate.id === originalProduct.id,
  )
  assert(linkedProduct)
  await store.edit(
    actor,
    SUWON,
    linkedProduct.id,
    {
      name: '변경된 기존 상품',
      durationMonths: 6,
      price: 500000,
      isActive: false,
      salesTerms: '새 조건',
      version: linkedProduct.version,
    },
    'product-linked-snapshot',
    NOW,
  )

  const changed = await store.edit(
    actor,
    SUWON,
    saved.targetId,
    {
      ...input,
      name: '가상 3개월 변경 상품',
      durationMonths: 3,
      price: 270000,
      isActive: false,
      version: 1,
    },
    'product-edit-key',
    NOW,
  )
  assert.equal(changed.version, 2)
  const listed = await store.list(actor, SUWON, 1, NOW)
  const product = listed.products.find((candidate) => candidate.id === saved.targetId)
  assert.equal(product?.isActive, false)
  assert.equal(product?.durationMonths, 3)
  await database
    .prepare('INSERT INTO dojos (id, slug, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
    .bind('synthetic-empty-dojo', 'empty-dojo', '가상 빈 지점', NOW, NOW)
    .run()
  assert.equal((await store.list(actor, 'synthetic-empty-dojo', 1, NOW)).products.length, 0)
  await assert.rejects(
    () =>
      store.edit(
        actor,
        GWANGJU,
        saved.targetId,
        { ...input, version: 2 },
        'product-foreign-key',
        NOW,
      ),
    (error: unknown) => error instanceof AuthError && error.status === 409,
  )
  await assert.rejects(
    () =>
      store.edit(actor, SUWON, saved.targetId, { ...input, version: 1 }, 'product-stale-key', NOW),
    (error: unknown) => error instanceof AuthError && error.status === 409,
  )
  await assert.rejects(
    () => store.list({ ...actor, version: 2 }, SUWON, 1, NOW),
    (error: unknown) => error instanceof AuthError && error.status === 403,
  )
  await database.exec(
    "CREATE TRIGGER reject_product_edit BEFORE INSERT ON audit_logs WHEN NEW.operation = 'product_edit' BEGIN SELECT RAISE(ABORT, 'synthetic product audit failure'); END",
  )
  await assert.rejects(() =>
    store.edit(actor, SUWON, saved.targetId, { ...input, version: 2 }, 'product-rollback-key', NOW),
  )
  assert.deepEqual(
    (await store.list(actor, SUWON, 1, NOW)).products.find(
      (candidate) => candidate.id === saved.targetId,
    ),
    product,
  )
  assert.equal(
    await database
      .prepare('SELECT id FROM idempotency_requests WHERE idempotency_key = ?')
      .bind('product-rollback-key')
      .first(),
    null,
  )
  await database.exec('DROP TRIGGER reject_product_edit')
  assert.deepEqual(
    await createMemberHistoryStore(database).read(actor, SUWON, 'fixture-suwon-refunded', 1, NOW),
    before,
  )
  const headers = {
    Origin: ORIGIN,
    'X-Bjj-Request': '1',
    Cookie: `bjj_admin=${actor.credential}`,
    'X-Bjj-Admin-Version': String(actor.version),
    'X-CSRF-Token': await sessionCsrf(actor.credential),
    'Content-Type': 'application/json',
    'Idempotency-Key': 'product-api-boundary-key',
  }
  const environment = {
    APP_ENV: 'test',
    AUTH_ENABLED: 'true',
    AUTH_ORIGIN: ORIGIN,
    GOOGLE_CLIENT_ID: 'synthetic-local-client',
    DB: database,
  }
  const dependencies = { now: () => new Date(NOW) }
  for (const [override, status] of [
    [{ Origin: 'https://foreign.invalid' }, 403],
    [{ 'X-CSRF-Token': '' }, 403],
    [{ Cookie: '' }, 401],
  ] as const) {
    const response = await productManagementResponse(
      new Request(`${ORIGIN}/api/admin/dojos/${SUWON}/products`, {
        method: 'POST',
        headers: { ...headers, ...override },
        body: JSON.stringify(input),
      }),
      environment,
      dependencies,
    )
    assert.equal(response.status, status)
  }
  const success = await productManagementResponse(
    new Request(`${ORIGIN}/api/admin/dojos/${SUWON}/products`, {
      method: 'POST',
      headers,
      body: JSON.stringify(input),
    }),
    environment,
    dependencies,
  )
  assert.equal(success.status, 201)
  assert.equal(success.headers.get('Cache-Control'), 'no-store')
  for (const invalid of [
    { ...input, durationMonths: 0 },
    { ...input, price: 1.5 },
    { ...input, dojoId: GWANGJU },
  ]) {
    assert.equal(
      (
        await productManagementResponse(
          new Request(`${ORIGIN}/api/admin/dojos/${SUWON}/products`, {
            method: 'POST',
            headers,
            body: JSON.stringify(invalid),
          }),
          environment,
          dependencies,
        )
      ).status,
      400,
    )
  }
}

/** 실제 D1을 사용해 원자성·권한·동시 키 경합과 HTTP 경계의 실패를 확인한다. */
async function verifyRegistration(database: D1Database) {
  await seedDatabaseFixtures(database, 'test')
  const requestId = await createAdminAccountStore(database).requestApproval(
    {
      sub: 'synthetic-member-admin',
      email: 'member-admin@example.invalid',
      name: '가상 회원 관리자',
    },
    NOW,
  )
  const adminId = await bootstrapApprovedAdmin(database, requestId, NOW)
  const issued = await createAdminSessionStore(database).issue(adminId, NOW)
  const actor: MemberActor = { adminId, credential: issued.credential, version: 1 }
  const store = createMemberRegistrationStore(database)
  const original = await store.register(actor, SUWON, INPUT, 'registration-original-key', NOW)
  assert.equal(original.phone, '01011115678')
  const stored = await database
    .prepare('SELECT phone_last4 AS last4 FROM members WHERE id = ?')
    .bind(original.id)
    .first<{ last4: string }>()
  assert.equal(stored?.last4, '5678')
  const beforeRetry = await registrationCounts(database)
  const repeated = await store.register(actor, SUWON, INPUT, 'registration-original-key', NOW)
  assert.deepEqual(repeated, original)
  assert.deepEqual(await registrationCounts(database), beforeRetry)
  const concurrent = await Promise.all(
    Array.from({ length: 5 }, () =>
      store.register(actor, SUWON, INPUT, 'registration-concurrent-key', NOW),
    ),
  )
  assert.equal(new Set(concurrent.map((member) => member.id)).size, 1)
  const family = await store.register(
    actor,
    SUWON,
    { ...INPUT, name: '공유 번호 가상 가족' },
    'registration-family-key',
    NOW,
  )
  assert.notEqual(family.id, original.id)
  assert.equal(family.phone, original.phone)
  const sameLastFour = await store.register(
    actor,
    SUWON,
    { ...INPUT, phone: '010-9999-5678' },
    'registration-last-four-key',
    NOW,
  )
  assert.notEqual(sameLastFour.id, original.id)
  for (const [dojoId, input] of [
    [SUWON, { ...INPUT, note: '다른 입력' }],
    [GWANGJU, INPUT],
  ] as const) {
    const before = await registrationCounts(database)
    await assert.rejects(
      () => store.register(actor, dojoId, input, 'registration-original-key', NOW),
      (error: unknown) => error instanceof AuthError && error.status === 409,
    )
    assert.deepEqual(await registrationCounts(database), before)
  }
  await database
    .prepare(
      `CREATE TRIGGER reject_member_audit BEFORE INSERT ON audit_logs WHEN NEW.operation = 'member_register' BEGIN SELECT RAISE(ABORT, 'synthetic audit failure'); END`,
    )
    .run()
  const beforeFailure = await registrationCounts(database)
  await assert.rejects(() => store.register(actor, SUWON, INPUT, 'registration-rollback-key', NOW))
  assert.deepEqual(await registrationCounts(database), beforeFailure)
  await database.prepare('DROP TRIGGER reject_member_audit').run()
  const configuration = {
    APP_ENV: 'test',
    AUTH_ENABLED: 'true',
    AUTH_ORIGIN: ORIGIN,
    GOOGLE_CLIENT_ID: 'synthetic-local-client',
    DB: database,
  }
  const csrf = await sessionCsrf(actor.credential)
  const apiRequest = (headers: Record<string, string> = {}, body: unknown = INPUT) =>
    new Request(`${ORIGIN}/api/admin/dojos/${SUWON}/members`, {
      method: 'POST',
      headers: {
        Origin: ORIGIN,
        Cookie: `bjj_admin=${actor.credential}`,
        'Content-Type': 'application/json',
        'X-CSRF-Token': csrf,
        'Idempotency-Key': 'registration-http-key',
        ...headers,
      },
      body: JSON.stringify(body),
    })
  const dependencies = { now: () => new Date(NOW) }
  const savedResponse = await memberManagementResponse(apiRequest(), configuration, dependencies)
  assert.equal(savedResponse.status, 201)
  assert.equal(savedResponse.headers.get('Cache-Control'), 'no-store')
  const savedBody: unknown = await savedResponse.json()
  assert(isRecord(savedBody) && isRecord(savedBody.member))
  assert.equal(typeof savedBody.member.id, 'string')
  for (const [headers, status] of [
    [{ Origin: 'https://foreign.example.invalid' }, 403],
    [{ 'X-CSRF-Token': '' }, 403],
    [{ Cookie: '' }, 401],
    [{ 'X-Bjj-Admin-Version': '2' }, 409],
  ] as const) {
    const before = await registrationCounts(database)
    assert.equal(
      (await memberManagementResponse(apiRequest(headers), configuration, dependencies)).status,
      status,
    )
    assert.deepEqual(await registrationCounts(database), before)
  }
  assert.equal(
    (
      await memberManagementResponse(
        apiRequest({}, { ...INPUT, dojoId: GWANGJU }),
        configuration,
        dependencies,
      )
    ).status,
    400,
  )
  const queries = createMemberQueryStore(database)
  assert.equal(
    (await queries.find(actor, SUWON, original.id, INPUT.registeredDate, NOW))?.phone,
    original.phone,
  )
  assert.equal(
    await queries.find(actor, GWANGJU, original.id, INPUT.registeredDate, NOW),
    undefined,
  )
  const detailHeaders = {
    Cookie: `bjj_admin=${actor.credential}`,
    'X-Bjj-Request': '1',
    'X-Bjj-Admin-Version': '1',
  }
  const detail = await memberManagementResponse(
    new Request(`${ORIGIN}/api/admin/dojos/${SUWON}/members/${original.id}`, {
      headers: detailHeaders,
    }),
    configuration,
    dependencies,
  )
  assert.equal(detail.status, 200)
  const detailBody: unknown = await detail.json()
  assert(isRecord(detailBody) && isRecord(detailBody.member))
  assert.equal(detailBody.member.id, original.id)
  assert.equal(
    (
      await memberManagementResponse(
        new Request(`${ORIGIN}/api/admin/dojos/${GWANGJU}/members/${original.id}`, {
          headers: detailHeaders,
        }),
        configuration,
        dependencies,
      )
    ).status,
    404,
  )
  await verifyMemberChanges(database, actor)
  await verifyProducts(database, actor)
  await verifyMemberSearch(database, actor, original.id)
  await verifyMemberHistory(database, actor, original.id)
  const preservedId = 'fixture-suwon-refunded'
  const preservedHistory = await createMemberHistoryStore(database).read(
    actor,
    SUWON,
    preservedId,
    1,
    NOW,
  )
  const preserved = await createMemberQueryStore(database).find(
    actor,
    SUWON,
    preservedId,
    INPUT.registeredDate,
    NOW,
  )
  assert(preserved)
  const changeStore = createMemberChangeStore(database)
  await changeStore.edit(
    actor,
    SUWON,
    preservedId,
    {
      name: preserved.name,
      phone: '01088881234',
      registeredDate: preserved.registeredDate,
      note: preserved.note,
      version: preserved.version,
    },
    'member-preserve-phone',
    NOW,
  )
  await changeStore.withdraw(
    actor,
    SUWON,
    preservedId,
    { version: preserved.version + 1 },
    'member-preserve-withdraw',
    NOW,
  )
  assert.deepEqual(
    await createMemberHistoryStore(database).read(actor, SUWON, preservedId, 1, NOW),
    preservedHistory,
  )
  assert(
    !(await createD1PreviewReader(database).kioskMembers(SUWON, '1234', INPUT.registeredDate)).some(
      (candidate) => candidate.id === preservedId,
    ),
  )
  assert.equal((await changeStore.history(actor, SUWON, preservedId, 1, NOW)).entries.length, 2)

  await database
    .prepare('UPDATE admins SET version = version + 1 WHERE id = ?')
    .bind(actor.adminId)
    .run()
  const beforeRevocation = await registrationCounts(database)
  await assert.rejects(
    () => store.register(actor, SUWON, INPUT, 'registration-revoked-key', NOW),
    (error: unknown) => error instanceof AuthError && error.status === 403,
  )
  assert.deepEqual(await registrationCounts(database), beforeRevocation)
  await database
    .prepare("UPDATE admins SET role = 'branch_admin' WHERE id = ?")
    .bind(actor.adminId)
    .run()
  await database
    .prepare('INSERT INTO admin_dojo_permissions (admin_id, dojo_id, created_at) VALUES (?, ?, ?)')
    .bind(actor.adminId, SUWON, NOW)
    .run()
  const branchActor = { ...actor, version: 2 }
  await assert.rejects(
    () => createMemberHistoryStore(database).read(actor, SUWON, original.id, 1, NOW),
    (error: unknown) => error instanceof AuthError && error.status === 403,
  )
  await store.register(branchActor, SUWON, INPUT, 'registration-branch-key', NOW)
  const beforeForeignBranch = await registrationCounts(database)
  await assert.rejects(
    () => store.register(branchActor, GWANGJU, INPUT, 'registration-foreign-key', NOW),
    (error: unknown) => error instanceof AuthError && error.status === 403,
  )
  const foreignRequest = new Request(`${ORIGIN}/api/admin/dojos/${GWANGJU}/members`, apiRequest())
  assert.equal(
    (await memberManagementResponse(foreignRequest, configuration, dependencies)).status,
    403,
  )
  await assert.rejects(
    () =>
      store.register(
        branchActor,
        SUWON,
        INPUT,
        'registration-expired-key',
        '2026-10-08T00:00:00.000Z',
      ),
    (error: unknown) => error instanceof AuthError && error.status === 403,
  )
  await createAdminSessionStore(database).revoke(actor.credential, NOW)
  await assert.rejects(
    () => store.register(branchActor, SUWON, INPUT, 'registration-session-revoked-key', NOW),
    (error: unknown) => error instanceof AuthError && error.status === 403,
  )
  assert.deepEqual(await registrationCounts(database), beforeForeignBranch)
  return { memberId: original.id, adminId }
}

const stateRoot = await mkdtemp(join(tmpdir(), 'bjj-member-management-check-'))
try {
  await runExecutable(
    process.execPath,
    [
      join(PROJECT_ROOT, 'node_modules/wrangler/bin/wrangler.js'),
      'd1',
      'migrations',
      'apply',
      'DB',
      '--config',
      CONFIG,
      '--env',
      'test',
      '--env-file',
      ENV_FILE,
      '--local',
      '--persist-to',
      stateRoot,
    ],
    { cwd: PROJECT_ROOT, timeout: 60_000 },
  )
  const options = {
    configPath: CONFIG,
    environment: 'test',
    envFiles: [ENV_FILE],
    persist: { path: join(stateRoot, 'v3') },
    remoteBindings: false,
  }
  const platform = await getPlatformProxy<{ DB: D1Database }>(options)
  let saved: { memberId: string; adminId: string }
  try {
    saved = await verifyRegistration(platform.env.DB)
  } finally {
    await platform.dispose()
  }
  const reconnected = await getPlatformProxy<{ DB: D1Database }>(options)
  try {
    const member = await reconnected.env.DB.prepare(
      'SELECT id FROM members WHERE id = ? AND dojo_id = ?',
    )
      .bind(saved.memberId, SUWON)
      .first<{ id: string }>()
    assert.equal(member?.id, saved.memberId)
    const renewed = await createAdminSessionStore(reconnected.env.DB).issue(saved.adminId, NOW)
    const profile = await createMemberQueryStore(reconnected.env.DB).find(
      { adminId: saved.adminId, credential: renewed.credential, version: 2 },
      SUWON,
      saved.memberId,
      INPUT.registeredDate,
      NOW,
    )
    assert.equal(profile?.id, saved.memberId)
    assert.equal(profile?.phone, '01011115678')
    const products = await createProductStore(reconnected.env.DB).list(
      { adminId: saved.adminId, credential: renewed.credential, version: 2 },
      SUWON,
      1,
      NOW,
    )
    assert(
      products.products.some(
        (product) =>
          product.name === '가상 3개월 변경 상품' && !product.isActive && product.version === 2,
      ),
    )
  } finally {
    await reconnected.dispose()
  }
  console.log(
    '격리 D1 회원 등록·전화번호 중복·멱등 경합·CSRF·권한 버전·감사 롤백·검색/상세/이력·snapshot/처리자 보존·다른 승인 세션·재연결 영구 저장 검증 통과.',
  )
} finally {
  await rm(stateRoot, { recursive: true, force: true })
}
