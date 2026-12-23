import { COMPENSATION_CORRECTIONS_HEADER } from '../src/domain/membershipCompensationCorrection.ts'
import { createMembershipCompensationCorrectionStore } from '../workers/memberships/compensation-corrections.ts'
import { verifyMembershipSchedules } from './verify-membership-schedules.ts'
import { verifyRefundPauseResolutions } from './verify-refund-pause-resolutions.ts'
import { verifyPurchaseHistoryBoundaries } from './verify-purchase-history-boundaries.ts'
import { verifyMembershipBoundaries } from './verify-membership-boundaries.ts'
import { verifyMembershipEligibility } from './verify-membership-eligibility.ts'
import { verifyWithdrawnMembership } from './verify-withdrawn-membership.ts'
import { verifyMemberHistoryBoundaries } from './verify-member-history-boundaries.ts'
import { verifyOperationalWorkflow } from './verify-operational-workflow.ts'
import { verifyAttendanceRangeMeasurements } from './verify-attendance-range.ts'
import { verifySessionEnds } from './verify-session-ends.ts'
import {
  verifyAdminDashboardQueries,
  verifyAdminDashboardMutations,
  verifyAdminDashboardHttp,
} from './verify-admin-dashboard.ts'
import {
  verifyAdminAttendanceQueries,
  verifyAdminAttendanceWrites,
  verifyAdminAttendanceBoundaries,
  verifyAdminAttendanceHttp,
} from './verify-admin-attendance.ts'
import {
  verifyAttendanceEligibility,
  verifyAttendanceStorage,
  verifyAttendanceConcurrency,
  verifyTypedAttendance,
} from './verify-kiosk-attendance.ts'
import {
  verifyKioskLookups,
  verifyKioskSelections,
  verifyKioskPrivacy,
} from './verify-kiosk-lookups.ts'
import { verifyDeviceRuntime } from './verify-device-runtime.ts'
import {
  verifyKioskDevices,
  verifyDeviceCredentials,
  verifyDeviceBoundaries,
  verifyPersistentDevice,
} from './verify-kiosk-devices.ts'
import {
  verifyMembershipPauses,
  verifyPauseResolutions,
  verifyPauseIntegration,
} from './verify-membership-pauses.ts'
import { addDays, evaluateAttendanceMembership, seoulDateAt } from '../src/domain/membership.ts'
import { createMembershipRefundStore } from '../workers/memberships/refunds.ts'
import type { MembershipRefund } from '../src/domain/membershipRefund.ts'
import { createMembershipCompensationStore } from '../workers/memberships/compensations.ts'
import type { MembershipCompensation } from '../src/domain/membershipCompensation.ts'
import { createMembershipAdjustmentStore } from '../workers/memberships/adjustments.ts'
import { createMembershipSessionAdjustmentStore } from '../workers/memberships/session-adjustments.ts'
import { createMembershipPurchaseStore } from '../workers/memberships/purchases.ts'
import {
  PURCHASE_START_OVERLAP_CODE,
  type PurchaseInput,
} from '../src/domain/membershipPurchase.ts'
import { createAdminAttendanceStore } from '../workers/attendance/admin-store.ts'
import { PRODUCT_TERMS_HEADER } from '../src/domain/productManagement.ts'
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
import type {
  D1Database,
  D1PreparedStatement,
  D1SessionConstraint,
} from '@cloudflare/workers-types'
import { getPlatformProxy } from 'wrangler'
import { seedDatabaseFixtures } from './database/fixtures.ts'
import { readDatabaseSnapshot } from './database/local-backup.ts'
import { bootstrapApprovedAdmin, createAdminAccountStore } from '../workers/auth/accounts.ts'
import { createAdminSessionStore } from '../workers/auth/sessions.ts'
import { sessionCsrf } from '../workers/auth/access.ts'
import { AuthError, isRecord, credentialHash } from '../workers/auth/http.ts'
import { createMemberRegistrationStore, type MemberActor } from '../workers/members/registration.ts'
import { memberManagementResponse } from '../workers/members/router.ts'
import { createMemberQueryStore } from '../workers/members/queries.ts'
import { MEMBER_STATES, type MemberListSearch } from '../src/domain/memberManagement.ts'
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

function registrationFixture(label: string) {
  return { ...INPUT, name: `등록 검증 가상 회원 ${label}` }
}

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

/** 같은 번호의 다른 이름이 매 batch 전에 저장될 때 대상 요청의 미저장을 확인한다. */
async function verifyRegistrationContention(database: D1Database, actor: MemberActor) {
  const original = createMemberRegistrationStore(database)
  const phone = '01077771360'
  const target = { ...registrationFixture('경합 대상'), phone }
  let otherRegistrations = 0
  const concurrentDatabase = new Proxy(database, {
    get(database, property, receiver) {
      if (property !== 'withSession') return Reflect.get(database, property, receiver)
      return (constraint: D1SessionConstraint) => {
        const session = database.withSession(constraint)
        return new Proxy(session, {
          get(session, property, receiver) {
            if (property !== 'batch') return Reflect.get(session, property, receiver)
            return async (statements: D1PreparedStatement[]) => {
              const serial = ++otherRegistrations
              await original.register(
                actor,
                SUWON,
                { ...registrationFixture(`별도 경합 회원 ${serial}`), phone },
                `registration-contention-${serial}`,
                NOW,
              )
              return session.batch(statements)
            }
          },
        })
      }
    },
  })
  const before = await registrationCounts(database)
  const key = 'registration-contention-target'
  await assert.rejects(
    () =>
      createMemberRegistrationStore(concurrentDatabase).register(actor, SUWON, target, key, NOW),
    (error: unknown) => error instanceof AuthError && error.code === 'MEMBER_REGISTRATION_BUSY',
  )
  assert.equal(otherRegistrations, 3)
  // 별도의 요청만 저장되고 경합 응답의 회원·감사·멱등은 남지 않는다.
  assert.deepEqual(
    await registrationCounts(database),
    before.map((count) => (count ?? 0) + 3),
  )
  await original.register(actor, SUWON, target, 'registration-contention-new-key', NOW)
  const afterRetry = await registrationCounts(database)
  assert.deepEqual(
    afterRetry,
    before.map((count) => (count ?? 0) + 4),
  )
}

/** 실제 SQL 검색이 현재 회원 상태와 일치하고 검색 문자열·페이지·지점 경계를 지키는지 검사한다. */
async function verifyMemberSearch(database: D1Database, actor: MemberActor, memberId: string) {
  const queries = createMemberQueryStore(database)
  const today = '2026-10-05'
  const criteria: MemberListSearch = { q: '', status: 'all' }
  await database
    .prepare('UPDATE members SET withdrawn_at = ? WHERE id = ?')
    .bind(NOW, memberId)
    .run()
  const all = await queries.list(actor, SUWON, criteria, today, NOW)
  for (const status of MEMBER_STATES) {
    const filtered = await queries.list(actor, SUWON, { ...criteria, status }, today, NOW)
    assert.deepEqual(
      filtered.members.map((member) => member.id),
      all.members.filter((member) => member.status === status).map((member) => member.id),
    )
  }
  const oneMonth = 'rouge-suwon-month-1'
  const threeMonths = 'rouge-suwon-month-3'
  const stoppedProduct = await database
    .prepare('SELECT name, is_active AS isActive FROM membership_products WHERE id = ?')
    .bind(oneMonth)
    .first<{ name: string; isActive: number }>()
  const otherProduct = await database
    .prepare('SELECT name FROM membership_products WHERE id = ?')
    .bind(threeMonths)
    .first<{ name: string }>()
  assert(stoppedProduct && otherProduct)
  assert.equal(stoppedProduct.isActive, 0)
  const selected = await queries.list(
    actor,
    SUWON,
    { ...criteria, productIds: [oneMonth] },
    today,
    NOW,
  )
  assert(selected.members.some((member) => member.id === 'fixture-suwon-active'))
  assert(selected.members.some((member) => member.id === 'fixture-suwon-expired'))
  assert(!selected.members.some((member) => member.id === 'fixture-suwon-none'))
  const paused = await queries.list(
    actor,
    SUWON,
    { q: '휴회', status: 'paused', productIds: [oneMonth] },
    today,
    NOW,
  )
  assert(paused.members.some((member) => member.id === 'fixture-suwon-paused'))
  const either = await queries.list(
    actor,
    SUWON,
    { ...criteria, productIds: [oneMonth, threeMonths] },
    today,
    NOW,
  )
  assert(either.members.some((member) => member.id === 'fixture-suwon-duplicate'))
  await database
    .prepare('UPDATE membership_products SET name = ? WHERE id = ?')
    .bind(stoppedProduct.name, threeMonths)
    .run()
  try {
    const phoneAndProduct = await queries.list(
      actor,
      SUWON,
      { ...criteria, q: '010-0000-1001', productIds: [oneMonth] },
      today,
      NOW,
    )
    const sameNameOtherProduct = await queries.list(
      actor,
      SUWON,
      { ...criteria, q: '010-0000-1001', productIds: [threeMonths] },
      today,
      NOW,
    )
    assert(phoneAndProduct.members.some((member) => member.id === 'fixture-suwon-active'))
    assert(!phoneAndProduct.members.some((member) => member.id === 'fixture-suwon-duplicate'))
    assert(sameNameOtherProduct.members.some((member) => member.id === 'fixture-suwon-duplicate'))
    assert(!sameNameOtherProduct.members.some((member) => member.id === 'fixture-suwon-active'))
  } finally {
    await database
      .prepare('UPDATE membership_products SET name = ? WHERE id = ?')
      .bind(otherProduct.name, threeMonths)
      .run()
  }
  await database
    .prepare(
      `INSERT INTO membership_purchases
    (id, dojo_id, member_id, period_id, product_id, product_name_snapshot, duration_months_snapshot,
     sales_terms_snapshot_json, calculated_start_date, calculated_end_date, created_by_admin_id, purchased_at, created_at,
     membership_type, weekly_attendance_days, total_sessions, initial_remaining_sessions, initial_remaining_reason)
    SELECT 'z-filter-tie', dojo_id, member_id, period_id, ?, '동일 시각 최신 상품', duration_months_snapshot,
     sales_terms_snapshot_json, calculated_start_date, calculated_end_date, created_by_admin_id, purchased_at, created_at,
     membership_type, weekly_attendance_days, total_sessions, initial_remaining_sessions, initial_remaining_reason
    FROM membership_purchases WHERE id = 'fixture-suwon-active-purchase'`,
    )
    .bind(threeMonths)
    .run()
  try {
    const newest = await queries.list(
      actor,
      SUWON,
      { ...criteria, productIds: [threeMonths] },
      today,
      NOW,
    )
    const newestMember = newest.members.find((member) => member.id === 'fixture-suwon-active')
    assert.equal(newestMember?.membership?.productName, '동일 시각 최신 상품')
    const earlier = await queries.list(
      actor,
      SUWON,
      { ...criteria, productIds: [oneMonth] },
      today,
      NOW,
    )
    assert(!earlier.members.some((member) => member.id === 'fixture-suwon-active'))
  } finally {
    await database.prepare("DELETE FROM membership_purchases WHERE id = 'z-filter-tie'").run()
  }
  await assert.rejects(
    queries.list(actor, SUWON, { ...criteria, productIds: ['rouge-gwangju-month-1'] }, today, NOW),
    (error: unknown) => error instanceof AuthError && error.status === 400,
  )
  await assert.rejects(
    queries.list({ ...actor, version: actor.version + 1 }, SUWON, criteria, today, NOW, true),
    (error: unknown) => error instanceof AuthError && error.status === 403,
  )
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
  const expectedIds: string[] = []
  assert.equal(
    (await queries.list(actor, SUWON, { ...criteria, q: '페이징 가상' }, today, NOW)).members
      .length,
    0,
  )
  for (let index = 0; index < 25; index += 1) {
    const registered = await registration.register(
      actor,
      SUWON,
      { ...INPUT, name: `페이징 가상 회원 ${String(index).padStart(2, '0')}` },
      `member-search-page-key-${index}`,
      NOW,
    )
    expectedIds.push(registered.id)
    if (expectedIds.length === 20 || expectedIds.length === 21) {
      const current = await queries.list(
        actor,
        SUWON,
        { ...criteria, q: '페이징 가상' },
        today,
        NOW,
      )
      assert.deepEqual(
        current.members.map((member) => member.id),
        expectedIds,
      )
    }
  }
  const allMatches = await queries.list(actor, SUWON, { ...criteria, q: '페이징 가상' }, today, NOW)
  assert.deepEqual(
    allMatches.members.map((member) => member.id),
    expectedIds,
  )
  assert.equal(allMatches.members.at(-1)?.id, expectedIds.at(-1))
  const sameNameIds: string[] = []
  for (let index = 0; index < 2; index += 1) {
    const registered = await registration.register(
      actor,
      SUWON,
      { ...INPUT, name: '동명 가상 회원', phone: `010777${index}5678` },
      `member-search-tie-key-${index}`,
      NOW,
    )
    sameNameIds.push(registered.id)
  }
  const sameName = await queries.list(actor, SUWON, { ...criteria, q: '동명 가상' }, today, NOW)
  assert.deepEqual(
    sameName.members.map((member) => member.id),
    sameNameIds.toSorted(),
  )
  assert.equal(new Set(sameName.members.map((member) => member.phone)).size, 2)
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
  const productResponse = await memberManagementResponse(
    new Request(
      `${ORIGIN}/api/admin/dojos/${SUWON}/members?q=${encodeURIComponent('휴회')}&status=paused&productIds=${oneMonth},${threeMonths}`,
      { headers },
    ),
    environment,
    dependencies,
  )
  assert.equal(productResponse.status, 200)
  const productBody: unknown = await productResponse.json()
  assert(isRecord(productBody) && Array.isArray(productBody.members))
  assert.deepEqual(productBody.productIds, [oneMonth, threeMonths])
  assert(
    productBody.members.some(
      (entry: unknown) => isRecord(entry) && entry.id === 'fixture-suwon-paused',
    ),
  )
  for (const query of ['productIds=bad%21', 'productIds=rouge-gwangju-month-1']) {
    const url = `${ORIGIN}/api/admin/dojos/${SUWON}/members?${query}`
    assert.equal(
      (await memberManagementResponse(new Request(url, { headers }), environment, dependencies))
        .status,
      400,
    )
    assert.equal(
      (
        await memberManagementResponse(
          new Request(url, { headers: { ...headers, Cookie: '' } }),
          environment,
          dependencies,
        )
      ).status,
      401,
    )
  }
  const tied = await memberManagementResponse(
    new Request(`${ORIGIN}/api/admin/dojos/${SUWON}/members?q=${encodeURIComponent('동명 가상')}`, {
      headers,
    }),
    environment,
    dependencies,
  )
  assert.equal(tied.status, 200)
  const tiedBody: unknown = await tied.json()
  assert(isRecord(tiedBody) && Array.isArray(tiedBody.members))
  assert.deepEqual(
    tiedBody.members.map((entry: unknown) => (isRecord(entry) ? entry.id : undefined)),
    sameNameIds.toSorted(),
  )
  const legacy = await memberManagementResponse(
    new Request(
      `${ORIGIN}/api/admin/dojos/${SUWON}/members?q=${encodeURIComponent('페이징 가상')}&page=2`,
      { headers },
    ),
    environment,
    dependencies,
  )
  assert.equal(legacy.status, 200)
  const legacyBody: unknown = await legacy.json()
  assert(isRecord(legacyBody) && Array.isArray(legacyBody.members))
  assert.deepEqual(
    legacyBody.members.map((entry: unknown) => (isRecord(entry) ? entry.id : undefined)),
    expectedIds,
  )
  assert(!('pagination' in legacyBody))
  const deniedRequests: [Record<string, string>, number][] = [
    [{ 'X-Bjj-Admin-Version': String(actor.version + 1) }, 409],
    [{ Cookie: '' }, 401],
    [{ Origin: 'https://other.example.test' }, 403],
  ]
  for (const [changedHeaders, status] of deniedRequests) {
    const denied = await memberManagementResponse(
      new Request(`${ORIGIN}/api/admin/dojos/${SUWON}/members`, {
        headers: { ...headers, ...changedHeaders },
      }),
      environment,
      dependencies,
    )
    assert.equal(denied.status, status)
  }
  await assert.rejects(
    queries.list({ ...actor, version: actor.version + 1 }, SUWON, criteria, today, NOW),
    AuthError,
  )
  await assert.rejects(
    queries.list(actor, 'unknown-member-branch', criteria, today, NOW),
    AuthError,
  )
  await assert.rejects(
    queries.list(actor, SUWON, criteria, today, '2050-01-01T00:00:00.000Z'),
    AuthError,
  )
  for (const query of [
    'page=0',
    'page=1001',
    'page=2&page=3',
    'unsupported=1',
    'status=invalid',
    'q=a&q=b',
  ]) {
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
    .prepare('UPDATE membership_products SET name = ?, duration_months = ? WHERE id = ?')
    .bind('가상 수정 상품', 6, 'rouge-suwon-month-1')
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
  assert.equal(first.changes.length, 25 + originalChangeCount)
  assert.deepEqual(second, first)
  assert.equal(new Set(first.changes.map((entry) => entry.id)).size, 25 + originalChangeCount)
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
  const otherProducts = await createProductStore(database).list(anotherActor, SUWON, NOW)
  assert(otherProducts.products.every((product) => product.branchId === SUWON))
  await assert.rejects(
    () => createProductStore(database).list(anotherActor, GWANGJU, NOW),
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

function beforeIdentityFallback(database: D1Database, complete: () => Promise<void>) {
  let called = false
  return new Proxy(database, {
    get(database, property, receiver) {
      if (property !== 'withSession') return Reflect.get(database, property, receiver)
      return (constraint: D1SessionConstraint) => {
        const session = database.withSession(constraint)
        return new Proxy(session, {
          get(session, method, receiver) {
            if (method !== 'prepare') return Reflect.get(session, method, receiver)
            return (sql: string) => {
              const statement = session.prepare(sql)
              if (called || !sql.trimStart().startsWith('SELECT name, phone,')) return statement
              return {
                bind: (...bindings: unknown[]) => ({
                  first: async () => {
                    called = true
                    await complete()
                    return statement.bind(...bindings).first()
                  },
                }),
              }
            }
          },
        })
      }
    },
  })
}

/** 같은 이름·번호를 등록과 수정이 동시에 만들지 않는지 검증한다. */
async function verifyMemberEditDuplicates(database: D1Database, actor: MemberActor) {
  const registrations = createMemberRegistrationStore(database)
  const changes = createMemberChangeStore(database)
  const fixture = (name: string, phone: string) => ({ ...INPUT, name, phone, note: '' })
  const register = (label: string, name: string, phone: string) =>
    registrations.register(
      actor,
      SUWON,
      fixture(name, phone),
      `identity-${label}-registration`,
      NOW,
    )
  const original = await register('original', '가상 홍 길동', '01080010101')
  const legacy = await register('legacy', '가상 기존 중복', '01080010102')
  await database
    .prepare('UPDATE members SET name=?,phone=?,phone_last4=? WHERE id=?')
    .bind('가상 홍   길동', original.phone, original.phone.slice(-4), legacy.id)
    .run()
  const memoOnly = await changes.edit(
    actor,
    SUWON,
    legacy.id,
    { ...fixture('가상 홍   길동', original.phone), note: '가상 담당 메모', version: 1 },
    'identity-legacy-memo-only',
    NOW,
  )
  assert.equal(memoOnly.version, 2)
  const spellingOnly = await changes.edit(
    actor,
    SUWON,
    legacy.id,
    { ...fixture('가상 홍 길동'.normalize('NFD'), original.phone), version: 2 },
    'identity-legacy-spelling-only',
    NOW,
  )
  const otherPair = await register('other-pair', '가상 별도 충돌', '01080010109')
  await assert.rejects(
    () =>
      changes.edit(
        actor,
        SUWON,
        legacy.id,
        { ...fixture(otherPair.name, otherPair.phone), version: spellingOnly.version },
        'identity-legacy-new-collision',
        NOW,
      ),
    { code: 'DUPLICATE_MEMBER' },
  )
  const resolved = await changes.edit(
    actor,
    SUWON,
    legacy.id,
    { ...fixture(original.name, '01080020101'), version: spellingOnly.version },
    'identity-legacy-resolved',
    NOW,
  )
  assert.equal(resolved.version, 4)

  const target = await register('target', '가상 정정 대상', '01080010103')
  const readTarget = () =>
    database.prepare('SELECT * FROM members WHERE id=?').bind(target.id).first()
  const before = await readTarget()
  const snapshot = await readDatabaseSnapshot(database)
  const edit = {
    ...fixture('가상 홍   길동'.normalize('NFD'), original.phone),
    version: target.version,
  }
  await assert.rejects(
    () => changes.edit(actor, SUWON, target.id, edit, 'identity-rejected-edit', NOW),
    { code: 'DUPLICATE_MEMBER' },
  )
  assert.deepEqual(await readTarget(), before)
  assert.deepEqual(await readDatabaseSnapshot(database), snapshot)

  for (const fixtureId of ['fixture-suwon-expired', 'fixture-suwon-paused']) {
    const peer = await database
      .prepare('SELECT name,phone FROM members WHERE id=?')
      .bind(fixtureId)
      .first<{ name: string; phone: string }>()
    assert(peer)
    await assert.rejects(
      () =>
        changes.edit(
          actor,
          SUWON,
          target.id,
          { ...fixture(peer.name, peer.phone), version: target.version },
          `identity-duplicate-${fixtureId}`,
          NOW,
        ),
      { code: 'DUPLICATE_MEMBER' },
    )
  }

  const alternate = await register('alternate', '가상 동시 수정', '01080010104')
  const newIdentity = fixture('가상 동시에 나온 이름', '01080010105')
  const readRaceAudits = async () =>
    (
      await database
        .prepare(
          "SELECT id,operation,target_id AS targetId FROM audit_logs WHERE operation IN ('member_register','member_edit')",
        )
        .all<{ id: string; operation: string; targetId: string }>()
    ).results
  for (const withRegistration of [false, true]) {
    const label = withRegistration ? 'create' : 'edit'
    const shared = { ...newIdentity, phone: withRegistration ? '01080010106' : newIdentity.phone }
    const current = await readTarget()
    assert(current && typeof current.version === 'number')
    const competing = withRegistration
      ? () => registrations.register(actor, SUWON, shared, 'identity-race-registration', NOW)
      : () =>
          changes.edit(
            actor,
            SUWON,
            alternate.id,
            { ...shared, version: alternate.version },
            'identity-peer-edit',
            NOW,
          )
    const previousAuditIds = new Set((await readRaceAudits()).map(({ id }) => id))
    const outcomes = await Promise.allSettled([
      changes.edit(
        actor,
        SUWON,
        target.id,
        { ...shared, version: current.version },
        `identity-${label}-race-edit`,
        NOW,
      ),
      competing(),
    ])
    assert.equal(outcomes.filter((result) => result.status === 'fulfilled').length, 1)
    for (const outcome of outcomes)
      if (outcome.status === 'rejected') {
        const error: unknown = outcome.reason
        assert(error instanceof AuthError && error.code === 'DUPLICATE_MEMBER')
      }
    const winner = outcomes.find((outcome) => outcome.status === 'fulfilled')
    assert(winner?.status === 'fulfilled')
    const result = winner.value
    const registered = 'id' in result
    const newAudits = (await readRaceAudits()).filter(({ id }) => !previousAuditIds.has(id))
    assert.deepEqual(
      newAudits.map(({ operation, targetId }) => ({ operation, targetId })),
      [
        {
          operation: registered ? 'member_register' : 'member_edit',
          targetId: registered ? result.id : result.targetId,
        },
      ],
    )
    const peers = await database
      .prepare(
        'SELECT count(*) AS total FROM members WHERE dojo_id=? AND phone=? AND name=? AND withdrawn_at IS NULL',
      )
      .bind(SUWON, shared.phone, shared.name)
      .first<{ total: number }>()
    assert.equal(peers?.total, 1)
  }
  const sameKeyTarget = await register('same-key', '가상 같은 키', '01080010108')
  const sharedEdit = {
    ...fixture(sameKeyTarget.name, original.phone),
    version: sameKeyTarget.version,
  }
  const sameKey = 'identity-deterministic-same-key'
  const completed: { version: number }[] = []
  const interleaved = beforeIdentityFallback(database, async () => {
    completed.push(await changes.edit(actor, SUWON, sameKeyTarget.id, sharedEdit, sameKey, NOW))
  })
  const replay = await createMemberChangeStore(interleaved).edit(
    actor,
    SUWON,
    sameKeyTarget.id,
    sharedEdit,
    sameKey,
    NOW,
  )
  assert.deepEqual(completed, [replay])
  assert.equal(replay.version, 2)
  const audit = await database
    .prepare(
      "SELECT count(*) AS total FROM audit_logs WHERE member_id=? AND operation='member_edit'",
    )
    .bind(sameKeyTarget.id)
    .first<{ total: number }>()
  assert.equal(audit?.total, 1)

  const withdrawn = await register('withdraw', '가상 탈퇴와 정정', '01080010119')
  const eligible = await register('withdraw-target', '가상 선행 변경', '01080010120')
  const withdrawalEdit = { ...fixture(withdrawn.name, withdrawn.phone), version: eligible.version }
  await assert.rejects(
    () =>
      changes.edit(actor, SUWON, eligible.id, withdrawalEdit, 'identity-before-withdrawal', NOW),
    { code: 'DUPLICATE_MEMBER' },
  )
  await changes.withdraw(
    actor,
    SUWON,
    withdrawn.id,
    { version: withdrawn.version },
    'identity-withdraw-peer',
    NOW,
  )
  assert.equal(
    (
      await changes.edit(
        actor,
        SUWON,
        eligible.id,
        withdrawalEdit,
        'identity-after-withdrawal',
        NOW,
      )
    ).version,
    2,
  )

  const otherDojo = await registrations.register(
    actor,
    GWANGJU,
    fixture('가상 교차 지점', '01080010121'),
    'identity-other-dojo',
    NOW,
  )
  const crossTarget = await register('cross-target', '가상 지점 수정 대상', '01080010122')
  assert.equal(
    (
      await changes.edit(
        actor,
        SUWON,
        crossTarget.id,
        {
          ...fixture(otherDojo.name, otherDojo.phone),
          version: crossTarget.version,
        },
        'identity-cross-dojo-edit',
        NOW,
      )
    ).version,
    2,
  )

  console.log(
    '회원 수정 중복: 기존 동일 조합 수정, 새 정규화 중복 거절·무변경, 등록/수정·수정/수정 경합 통과.',
  )
}

async function verifyMemberPhoneValidation(database: D1Database, actor: MemberActor) {
  const registrations = createMemberRegistrationStore(database)
  const changes = createMemberChangeStore(database)
  const input = { ...INPUT, name: '가상 전화번호 검증', phone: '017-123-4567' }
  const beforeInvalid = await registrationCounts(database)
  await assert.rejects(
    () =>
      registrations.register(
        actor,
        SUWON,
        { ...input, phone: '0101234567' },
        'phone-invalid-registration',
        NOW,
      ),
    { code: 'INVALID_MEMBER_PHONE', status: 400 },
  )
  assert.deepEqual(await registrationCounts(database), beforeInvalid)

  const member = await registrations.register(actor, SUWON, input, 'phone-validation-fixture', NOW)
  assert.equal(member.phone, '0171234567')
  await database
    .prepare("UPDATE members SET phone='020000000', phone_last4='0000' WHERE id=?")
    .bind(member.id)
    .run()
  const edit = {
    ...input,
    note: '기존 번호를 유지하는 수정',
    phone: '020000000',
    version: member.version,
  }
  const saved = await changes.edit(actor, SUWON, member.id, edit, 'phone-legacy-unchanged', NOW)
  const beforeEdit = await registrationCounts(database)
  await assert.rejects(
    () =>
      changes.edit(
        actor,
        SUWON,
        member.id,
        { ...edit, phone: '020000001', version: saved.version },
        'phone-legacy-change',
        NOW,
      ),
    { code: 'INVALID_MEMBER_PHONE', status: 400 },
  )
  assert.deepEqual(await registrationCounts(database), beforeEdit)
  const stored = await database
    .prepare('SELECT phone, notes, version FROM members WHERE id=?')
    .bind(member.id)
    .first()
  assert.deepEqual(stored, { phone: edit.phone, notes: edit.note, version: saved.version })
  console.log('회원 전화번호: 등록·변경 형식 거절, 기존 유선번호 보존, 원자적 저장 확인.')
}

/** 수정 충돌·재시도·감사 실패·탈퇴 후 보존을 실제 D1에서 확인한다. */
async function verifyMemberChanges(database: D1Database, actor: MemberActor) {
  const member = await createMemberRegistrationStore(database).register(
    actor,
    SUWON,
    registrationFixture('member-change-original'),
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
  const linkedProduct = (await store.list(actor, SUWON, NOW)).products.find(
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
      isActive: false,
      version: 1,
    },
    'product-edit-key',
    NOW,
  )
  assert.equal(changed.version, 2)
  const listed = await store.list(actor, SUWON, NOW)
  const product = listed.products.find((candidate) => candidate.id === saved.targetId)
  assert.equal(product?.isActive, false)
  assert.equal(product?.type, 'months')
  assert.equal(product.durationMonths, 3)
  await database
    .prepare('INSERT INTO dojos (id, slug, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
    .bind('synthetic-empty-dojo', 'empty-dojo', '가상 빈 지점', NOW, NOW)
    .run()
  assert.equal((await store.list(actor, 'synthetic-empty-dojo', NOW)).products.length, 0)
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
    () => store.list({ ...actor, version: 2 }, SUWON, NOW),
    (error: unknown) => error instanceof AuthError && error.status === 403,
  )
  await database.exec(
    "CREATE TRIGGER reject_product_edit BEFORE INSERT ON audit_logs WHEN NEW.operation = 'product_edit' BEGIN SELECT RAISE(ABORT, 'synthetic product audit failure'); END",
  )
  await assert.rejects(() =>
    store.edit(actor, SUWON, saved.targetId, { ...input, version: 2 }, 'product-rollback-key', NOW),
  )
  assert.deepEqual(
    (await store.list(actor, SUWON, NOW)).products.find(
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
  const beforeRetiredPrice = await readDatabaseSnapshot(database)
  const retiredPrice = await productManagementResponse(
    new Request(`${ORIGIN}/api/admin/dojos/${SUWON}/products`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ ...input, price: 100000 }),
    }),
    environment,
    dependencies,
  )
  assert.equal(retiredPrice.status, 422)
  const retiredPriceBody: unknown = await retiredPrice.json()
  assert(isRecord(retiredPriceBody) && retiredPriceBody.code === 'REQUEST_CONTRACT_CHANGED')
  assert.deepEqual(await readDatabaseSnapshot(database), beforeRetiredPrice)
  const beforeInvalidProducts = await readDatabaseSnapshot(database)
  for (const invalid of [
    { ...input, durationMonths: 0 },
    { ...input, dojoId: GWANGJU },
    ...[0, 8, 3.5, '3'].map((weeklyAttendanceDays) => ({
      ...input,
      type: 'months',
      weeklyAttendanceDays,
    })),
    {
      name: '가상 10회',
      type: 'sessions',
      totalSessions: 10,
      weeklyAttendanceDays: 7,
      isActive: true,
      salesTerms: '',
    },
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
  assert.deepEqual(await readDatabaseSnapshot(database), beforeInvalidProducts)
  for (const [key, terms] of [
    ['product-month-three', { type: 'months', durationMonths: 3, weeklyAttendanceDays: 3 }],
    ['product-session-ten', { type: 'sessions', totalSessions: 10 }],
  ] as const) {
    const response = await productManagementResponse(
      new Request(`${ORIGIN}/api/admin/dojos/${SUWON}/products`, {
        method: 'POST',
        headers: { ...headers, 'Idempotency-Key': key },
        body: JSON.stringify({ name: key, isActive: true, salesTerms: '', ...terms }),
      }),
      environment,
      dependencies,
    )
    assert.equal(response.status, 201)
    const listedProduct = (await store.list(actor, SUWON, NOW)).products.find(
      (entry) => entry.name === key,
    )
    assert(listedProduct)
    assert.equal(listedProduct.type, terms.type)
    if (listedProduct.type === 'months') assert.equal(listedProduct.weeklyAttendanceDays, 3)
    if (listedProduct.type === 'sessions') assert.equal(listedProduct.totalSessions, 10)
  }
  const productListPath = `${ORIGIN}/api/admin/dojos/${SUWON}/products`
  const legacyList = await productManagementResponse(
    new Request(productListPath, { headers }),
    environment,
    dependencies,
  )
  const legacyBody: unknown = await legacyList.json()
  assert.equal(legacyList.status, 200)
  assert(isRecord(legacyBody) && Array.isArray(legacyBody.products) && legacyBody.products.length)
  assert(
    legacyBody.products.every(
      (entry: unknown) =>
        isRecord(entry) &&
        typeof entry.durationMonths === 'number' &&
        !('type' in entry) &&
        !('weeklyAttendanceDays' in entry) &&
        !('totalSessions' in entry) &&
        entry.name !== 'product-month-three',
    ),
  )
  const typedList = await productManagementResponse(
    new Request(productListPath, { headers: { ...headers, [PRODUCT_TERMS_HEADER]: '1' } }),
    environment,
    dependencies,
  )
  const typedBody: unknown = await typedList.json()
  assert.equal(typedList.status, 200)
  assert(isRecord(typedBody) && Array.isArray(typedBody.products))
  assert(
    typedBody.products.some(
      (entry: unknown) =>
        isRecord(entry) && entry.type === 'months' && entry.weeklyAttendanceDays === 3,
    ),
  )
  assert(
    typedBody.products.some(
      (entry: unknown) =>
        isRecord(entry) && entry.type === 'sessions' && entry.totalSessions === 10,
    ),
  )
}

async function verifyTypedMembershipPurchases(database: D1Database, actor: MemberActor) {
  const products = createProductStore(database)
  const purchases = createMembershipPurchaseStore(database, 'request')
  const members = createMemberRegistrationStore(database)
  const queries = createMemberQueryStore(database)
  const history = createMemberHistoryStore(database)
  const productInfo = { isActive: true, salesTerms: '' }
  const monthly = {
    ...productInfo,
    type: 'months',
    name: '가상 주3 개월 상품',
    durationMonths: 1,
    weeklyAttendanceDays: 3,
  } as const
  const monthProduct = await products.create(actor, SUWON, monthly, 'typed-month-product', NOW)
  const sessionProduct = await products.create(
    actor,
    SUWON,
    { ...productInfo, name: '가상 15회 상품', type: 'sessions', totalSessions: 15 },
    'typed-session-product',
    NOW,
  )
  const monthMember = await members.register(
    actor,
    SUWON,
    registrationFixture('typed-month-member'),
    'typed-month-member',
    NOW,
  )
  const sessionMember = await members.register(
    actor,
    SUWON,
    registrationFixture('typed-session-member'),
    'typed-session-member',
    NOW,
  )
  const input: PurchaseInput = {
    productId: monthProduct.targetId,
    productVersion: 1,
    memberVersion: 1,
    periodId: null,
    periodVersion: null,
    method: 'cash',
    note: '',
    expectedToday: '2026-10-07',
    actualPaidDate: '2026-10-07',
    termsConfirmed: true,
  }
  const read = (memberId: string) => queries.find(actor, SUWON, memberId, input.expectedToday, NOW)
  await purchases.purchase(actor, SUWON, monthMember.id, input, 'typed-month-register', NOW)
  const first = await read(monthMember.id)
  assert(first?.membership)
  assert.deepEqual(first.membership.terms, { type: 'months', weeklyAttendanceDays: 3 })
  await products.edit(
    actor,
    SUWON,
    monthProduct.targetId,
    {
      ...monthly,
      weeklyAttendanceDays: 7,
      version: 1,
    },
    'typed-month-product-edit',
    NOW,
  )
  const monthExtension = {
    ...input,
    memberVersion: first.version,
    periodId: first.membership.id,
    periodVersion: first.currentPeriodVersion ?? null,
  }
  await assert.rejects(
    () =>
      purchases.purchase(
        actor,
        SUWON,
        monthMember.id,
        { ...monthExtension, productVersion: 2 },
        'typed-month-advance-rejected',
        NOW,
      ),
    { code: 'MEMBERSHIP_ADVANCE_PURCHASE_BLOCKED' },
  )
  const extended = await read(monthMember.id)
  assert.equal(extended?.membership?.id, first.membership.id)
  assert.deepEqual(extended?.membership?.terms, { type: 'months', weeklyAttendanceDays: 3 })
  const otherMonth = await members.register(
    actor,
    SUWON,
    registrationFixture('typed-new-month-member'),
    'typed-new-month-member',
    NOW,
  )
  await purchases.purchase(
    actor,
    SUWON,
    otherMonth.id,
    { ...input, productVersion: 2 },
    'typed-new-month-register',
    NOW,
  )
  assert.deepEqual((await read(otherMonth.id))?.membership?.terms, {
    type: 'months',
    weeklyAttendanceDays: 7,
  })

  const fiveProduct = await products.create(
    actor,
    SUWON,
    { ...productInfo, name: '가상 5회 상품', type: 'sessions', totalSessions: 5 },
    'zero-session-product',
    NOW,
  )
  const zeroMember = await members.register(
    actor,
    SUWON,
    registrationFixture('zero-session-member'),
    'zero-session-member',
    NOW,
  )
  const zeroInput: PurchaseInput = {
    ...input,
    productId: fiveProduct.targetId,
    sessionPurchase: {
      startDate: '2026-10-01',
      endDate: '2027-01-31',
      initialRemainingSessions: 0,
      initialRemainingReason: '가상 기존 사용',
    },
  }
  const zeroNoReason = {
    ...zeroInput,
    sessionPurchase: {
      ...zeroInput.sessionPurchase,
      startDate: '2026-10-01',
      endDate: '2027-01-31',
      initialRemainingReason: '',
    },
  }
  const beforeZeroInvalid = await readDatabaseSnapshot(database)
  await assert.rejects(
    () =>
      purchases.purchase(
        actor,
        SUWON,
        zeroMember.id,
        zeroNoReason,
        'typed-session-zero-no-reason',
        NOW,
      ),
    (error: unknown) => error instanceof AuthError && error.code === 'INVALID_INPUT',
  )
  assert.deepEqual(await readDatabaseSnapshot(database), beforeZeroInvalid)
  await database.exec(
    "CREATE TRIGGER reject_zero_payment BEFORE INSERT ON payments BEGIN SELECT RAISE(ABORT, 'synthetic zero purchase failure'); END",
  )
  await assert.rejects(() =>
    purchases.purchase(actor, SUWON, zeroMember.id, zeroInput, 'typed-session-zero-register', NOW),
  )
  await database.exec('DROP TRIGGER reject_zero_payment')
  assert.deepEqual(await readDatabaseSnapshot(database), beforeZeroInvalid)
  const zeroResult = await purchases.purchase(
    actor,
    SUWON,
    zeroMember.id,
    zeroInput,
    'typed-session-zero-register',
    NOW,
  )
  assert.deepEqual(
    await purchases.purchase(
      actor,
      SUWON,
      zeroMember.id,
      zeroInput,
      'typed-session-zero-register',
      NOW,
    ),
    zeroResult,
  )
  const zeroSaved = await read(zeroMember.id)
  assert(zeroSaved?.membership && zeroSaved.currentPeriodVersion)
  assert.deepEqual(zeroSaved.membership.terms, {
    type: 'sessions',
    totalSessions: 5,
    remainingSessions: 0,
  })
  assert.equal(zeroSaved.status, 'expired')
  assert.equal(zeroSaved.membership.endDate, zeroInput.sessionPurchase?.endDate)
  assert.equal(zeroSaved.membership.sessionsEndedOn, undefined)
  const zeroHistory = await history.read(actor, SUWON, zeroMember.id, 1, NOW)
  assert(zeroHistory)
  assert(
    zeroHistory.purchases.some(
      (purchase) =>
        purchase.initialRemainingSessions === 0 &&
        purchase.initialRemainingReason === '가상 기존 사용',
    ),
  )
  assert.equal(zeroHistory.sessionEnds?.length ?? 0, 0)
  const zeroPeriod = {
    memberVersion: zeroSaved.version,
    periodId: zeroSaved.membership.id,
    periodVersion: zeroSaved.currentPeriodVersion,
  }
  await assert.rejects(
    () =>
      purchases.purchase(
        actor,
        SUWON,
        zeroMember.id,
        {
          ...zeroInput,
          ...zeroPeriod,
          sessionPurchase: { startDate: '2027-02-01', endDate: '2027-02-28' },
        },
        'legacy-zero-no-actual-end',
        NOW,
      ),
    (error: unknown) =>
      error instanceof AuthError && error.code === 'MEMBERSHIP_ADVANCE_PURCHASE_BLOCKED',
  )
  const beforeZeroToMonth = await readDatabaseSnapshot(database)
  await assert.rejects(
    () =>
      purchases.purchase(
        actor,
        SUWON,
        zeroMember.id,
        { ...input, ...zeroPeriod, productVersion: 2 },
        'legacy-zero-months-same-day',
        NOW,
      ),
    (error: unknown) =>
      error instanceof AuthError && error.code === 'MEMBERSHIP_ADVANCE_PURCHASE_BLOCKED',
  )
  assert.deepEqual(await readDatabaseSnapshot(database), beforeZeroToMonth)
  const afterZeroToMonth = await history.read(actor, SUWON, zeroMember.id, 1, NOW)
  assert.equal(afterZeroToMonth?.sessionEnds?.length ?? 0, 0)
  assert.deepEqual(
    afterZeroToMonth?.purchases.filter((purchase) => purchase.periodId === zeroPeriod.periodId),
    zeroHistory.purchases,
  )

  const extensionMember = await members.register(
    actor,
    SUWON,
    registrationFixture('zero-extension-member'),
    'zero-extension-member',
    NOW,
  )
  await purchases.purchase(
    actor,
    SUWON,
    extensionMember.id,
    {
      ...zeroInput,
      sessionPurchase: {
        startDate: '2026-10-01',
        endDate: '2027-01-31',
        initialRemainingSessions: 3,
        initialRemainingReason: '가상 2회 사용',
      },
    },
    'typed-session-zero-extension-first',
    NOW,
  )
  const extensionFirst = await read(extensionMember.id)
  assert(extensionFirst?.membership)
  const extensionInput: PurchaseInput = {
    ...zeroInput,
    memberVersion: extensionFirst.version,
    periodId: extensionFirst.membership.id,
    periodVersion: extensionFirst.currentPeriodVersion ?? null,
    sessionPurchase: {
      startDate: '2027-02-01',
      endDate: '2027-04-30',
      initialRemainingSessions: 0,
      initialRemainingReason: '가상 기존 사용',
    },
  }
  const beforeAdvance = await readDatabaseSnapshot(database)
  await assert.rejects(
    () =>
      purchases.purchase(
        actor,
        SUWON,
        extensionMember.id,
        extensionInput,
        'typed-session-zero-extension-second',
        NOW,
      ),
    (error: unknown) =>
      error instanceof AuthError && error.code === 'MEMBERSHIP_ADVANCE_PURCHASE_BLOCKED',
  )
  assert.deepEqual(await readDatabaseSnapshot(database), beforeAdvance)

  const sessionInput: PurchaseInput = {
    ...input,
    productId: sessionProduct.targetId,
    sessionPurchase: {
      startDate: '2026-10-01',
      endDate: '2027-01-31',
      initialRemainingSessions: 11,
      initialRemainingReason: '가상 이력에서 기존 4회 사용',
    },
  }
  const beforeInvalid = await readDatabaseSnapshot(database)
  const invalidSession: PurchaseInput = {
    ...sessionInput,
    sessionPurchase: {
      startDate: '2026-10-01',
      endDate: '2027-01-31',
      initialRemainingSessions: 11,
    },
  }
  await assert.rejects(
    () =>
      purchases.purchase(
        actor,
        SUWON,
        sessionMember.id,
        invalidSession,
        'typed-session-no-reason',
        NOW,
      ),
    (error: unknown) => error instanceof AuthError && error.code === 'INVALID_INPUT',
  )
  assert.deepEqual(await readDatabaseSnapshot(database), beforeInvalid)
  await purchases.purchase(
    actor,
    SUWON,
    sessionMember.id,
    sessionInput,
    'typed-session-register',
    NOW,
  )
  const session = await read(sessionMember.id)
  assert(session?.membership)
  assert.deepEqual(session.membership.terms, {
    type: 'sessions',
    totalSessions: 15,
    remainingSessions: 11,
  })
  const sessionExtension: PurchaseInput = {
    ...sessionInput,
    memberVersion: session.version,
    periodId: session.membership.id,
    periodVersion: session.currentPeriodVersion ?? null,
    sessionPurchase: { startDate: '2027-02-01', endDate: '2027-04-30' },
  }
  const beforeAdvancePurchase = await readDatabaseSnapshot(database)
  await assert.rejects(
    () =>
      purchases.purchase(
        actor,
        SUWON,
        sessionMember.id,
        sessionExtension,
        'typed-session-extension',
        NOW,
      ),
    (error: unknown) =>
      error instanceof AuthError && error.code === 'MEMBERSHIP_ADVANCE_PURCHASE_BLOCKED',
  )
  assert.deepEqual(await readDatabaseSnapshot(database), beforeAdvancePurchase)
  const after = await read(sessionMember.id)
  assert(after?.membership)
  assert.deepEqual(after.membership, session.membership)
  const saved = await history.read(actor, SUWON, sessionMember.id, 1, NOW)
  assert(saved)
  assert.equal(saved.purchases.length, 1)
  assert.equal(saved.purchases[0].durationMonths, null)
  assert.equal(saved.purchases[0].totalSessions, 15)
  assert.equal(saved.purchases[0].initialRemainingSessions, 11)
  assert.equal(
    saved.purchases[0].initialRemainingReason,
    sessionInput.sessionPurchase?.initialRemainingReason,
  )
  const beforeTypeChange = await readDatabaseSnapshot(database)
  await assert.rejects(
    () =>
      purchases.purchase(
        actor,
        SUWON,
        sessionMember.id,
        {
          ...input,
          productVersion: 2,
          memberVersion: after.version,
          periodId: after.membership?.id ?? null,
          periodVersion: after.currentPeriodVersion ?? null,
        },
        'typed-session-to-month',
        NOW,
      ),
    (error: unknown) =>
      error instanceof AuthError && error.code === 'MEMBERSHIP_ADVANCE_PURCHASE_BLOCKED',
  )
  assert.deepEqual(await readDatabaseSnapshot(database), beforeTypeChange)
  const adjust = createMembershipSessionAdjustmentStore(database, 'request')
  const adjustment = {
    memberVersion: after.version,
    periodId: after.membership.id,
    periodVersion: after.currentPeriodVersion,
    remainingSessions: 0,
    reason: '가상 횟수 정정',
  }
  const adjustmentReceipt = await adjust.adjust(
    actor,
    SUWON,
    sessionMember.id,
    adjustment,
    'typed-session-adjust-zero',
    NOW,
  )
  assert.deepEqual(
    await adjust.adjust(
      actor,
      SUWON,
      sessionMember.id,
      adjustment,
      'typed-session-adjust-zero',
      NOW,
    ),
    adjustmentReceipt,
  )
  const adjusted = await read(sessionMember.id)
  assert(adjusted?.membership)
  assert.deepEqual(adjusted.membership.terms, {
    type: 'sessions',
    totalSessions: 15,
    remainingSessions: 0,
  })
  const adjustedHistory = await history.read(actor, SUWON, sessionMember.id, 1, NOW)
  assert.equal(adjustedHistory?.sessionAdjustments?.length, 1)
  assert.equal(adjustedHistory?.sessionAdjustments?.[0].beforeRemainingSessions, 11)
  assert.equal(adjustedHistory?.sessionAdjustments?.[0].afterRemainingSessions, 0)
  assert.equal(adjustedHistory?.sessionAdjustments?.[0].reason, adjustment.reason)
  await createMembershipRefundStore(database, 'request').refund(
    actor,
    SUWON,
    sessionMember.id,
    {
      memberVersion: adjusted.version,
      periodId: adjusted.membership.id,
      periodVersion: adjusted.currentPeriodVersion ?? 0,
      refundDate: input.expectedToday,
      reason: '가상 유형 변경 환불',
    },
    'typed-session-refund',
    NOW,
  )
  const refunded = await read(sessionMember.id)
  assert(refunded?.membership)
  assert.equal(refunded.membership.refundEndedOn, input.expectedToday)
  assert.equal(refunded.membership.endDate, adjusted.membership.endDate)
  await purchases.purchase(
    actor,
    SUWON,
    sessionMember.id,
    {
      ...input,
      productVersion: 2,
      memberVersion: refunded.version,
      periodId: refunded.membership.id,
      periodVersion: refunded.currentPeriodVersion ?? null,
    },
    'typed-refund-to-month',
    NOW,
  )
  const renewed = await read(sessionMember.id)
  assert(renewed?.membership)
  assert.notEqual(renewed.membership.id, adjusted.membership.id)
  assert.deepEqual(renewed.membership.terms, { type: 'months', weeklyAttendanceDays: 7 })
  const finalHistory = await history.read(actor, SUWON, sessionMember.id, 1, NOW)
  assert.equal(
    finalHistory?.purchases.filter((purchase) => purchase.periodId === adjusted.membership?.id)
      .length,
    1,
  )
  assert.deepEqual(finalHistory?.sessionAdjustments, adjustedHistory?.sessionAdjustments)
  assert.deepEqual(
    finalHistory?.refunds.map(({ periodId, refundDate, endedOn }) => ({
      periodId,
      refundDate,
      endedOn,
    })),
    [
      {
        periodId: adjusted.membership.id,
        refundDate: input.expectedToday,
        endedOn: input.expectedToday,
      },
    ],
  )

  const historyUrl = `${ORIGIN}/api/admin/dojos/${SUWON}/members/${sessionMember.id}/history`
  const historyHeaders = {
    Origin: ORIGIN,
    'X-Bjj-Request': '1',
    Cookie: `bjj_admin=${actor.credential}`,
    'X-Bjj-Admin-Version': String(actor.version),
  }
  const historyEnvironment = {
    APP_ENV: 'test',
    AUTH_ENABLED: 'true',
    AUTH_ORIGIN: ORIGIN,
    GOOGLE_CLIENT_ID: 'synthetic-local-client',
    DB: database,
  }
  const legacy = await memberManagementResponse(
    new Request(historyUrl, { headers: historyHeaders }),
    historyEnvironment,
    { now: () => new Date(NOW) },
  )
  const typed = await memberManagementResponse(
    new Request(historyUrl, { headers: { ...historyHeaders, [PRODUCT_TERMS_HEADER]: '1' } }),
    historyEnvironment,
    { now: () => new Date(NOW) },
  )
  assert.equal(legacy.status, 200)
  assert.equal(typed.status, 200)
  const legacyHistory: unknown = await legacy.json()
  assert(isRecord(legacyHistory) && Array.isArray(legacyHistory.purchases))
  assert.equal(legacyHistory.purchases.length, 1)
  assert(!('sessionAdjustments' in legacyHistory))
  assert.deepEqual(await typed.json(), finalHistory)

  const httpZeroMember = await members.register(
    actor,
    SUWON,
    registrationFixture('typed-session-http-zero-member'),
    'typed-session-http-zero-member',
    NOW,
  )
  const zeroUrl = `${ORIGIN}/api/admin/dojos/${SUWON}/members/${httpZeroMember.id}`
  const zeroHeaders = {
    ...historyHeaders,
    'Content-Type': 'application/json',
    'X-CSRF-Token': await sessionCsrf(actor.credential),
    'Idempotency-Key': 'typed-session-http-zero-purchase',
  }
  const zeroRequest = (body: unknown, headers = zeroHeaders) =>
    new Request(`${zeroUrl}/purchases`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    })
  const beforeHttpZero = await readDatabaseSnapshot(database)
  const noCsrf = { ...zeroHeaders, 'X-CSRF-Token': 'invalid' }
  assert.equal(
    (
      await memberManagementResponse(zeroRequest(zeroInput, noCsrf), historyEnvironment, {
        now: () => new Date(NOW),
      })
    ).status,
    403,
  )
  const missingReason = {
    ...zeroInput,
    sessionPurchase: {
      ...zeroInput.sessionPurchase,
      startDate: '2026-10-01',
      endDate: '2027-01-31',
      initialRemainingReason: '',
    },
  }
  assert.equal(
    (
      await memberManagementResponse(zeroRequest(missingReason), historyEnvironment, {
        now: () => new Date(NOW),
      })
    ).status,
    400,
  )
  assert.deepEqual(await readDatabaseSnapshot(database), beforeHttpZero)
  const httpZero = await memberManagementResponse(zeroRequest(zeroInput), historyEnvironment, {
    now: () => new Date(NOW),
  })
  assert.equal(httpZero.status, 200)
  const httpResult: unknown = await httpZero.json()
  assert.deepEqual(httpResult, { branchId: SUWON, targetId: httpZeroMember.id, version: 2 })
  const afterHttpZero = await readDatabaseSnapshot(database)
  const httpRetry = await memberManagementResponse(zeroRequest(zeroInput), historyEnvironment, {
    now: () => new Date(NOW),
  })
  assert.equal(httpRetry.status, 200)
  assert.deepEqual(await httpRetry.json(), httpResult)
  assert.deepEqual(await readDatabaseSnapshot(database), afterHttpZero)
  const httpZeroHistory = await memberManagementResponse(
    new Request(`${zeroUrl}/history`, {
      headers: { ...historyHeaders, [PRODUCT_TERMS_HEADER]: '1' },
    }),
    historyEnvironment,
    { now: () => new Date(NOW) },
  )
  assert.equal(httpZeroHistory.status, 200)
  const httpHistoryBody: unknown = await httpZeroHistory.json()
  assert(isRecord(httpHistoryBody) && Array.isArray(httpHistoryBody.purchases))
  assert(
    httpHistoryBody.purchases.some(
      (purchase: unknown) =>
        isRecord(purchase) &&
        purchase.initialRemainingSessions === 0 &&
        purchase.initialRemainingReason === '가상 기존 사용',
    ),
  )

  const big = await products.create(
    actor,
    SUWON,
    {
      ...productInfo,
      name: '가상 범위 상한 상품',
      type: 'sessions',
      totalSessions: Number.MAX_SAFE_INTEGER,
    },
    'typed-session-max-product',
    NOW,
  )
  const bigMember = await members.register(
    actor,
    SUWON,
    registrationFixture('typed-session-max-member'),
    'typed-session-max-member',
    NOW,
  )
  await purchases.purchase(
    actor,
    SUWON,
    bigMember.id,
    {
      ...sessionInput,
      productId: big.targetId,
      sessionPurchase: {
        startDate: '2026-10-01',
        endDate: '2027-01-31',
        initialRemainingSessions: 1,
        initialRemainingReason: '가상 횟수 범위 검사',
      },
    },
    'typed-session-max-register',
    NOW,
  )
  const beforeOverflow = await read(bigMember.id)
  assert(beforeOverflow?.membership)
  const snapshot = await readDatabaseSnapshot(database)
  await assert.rejects(
    () =>
      purchases.purchase(
        actor,
        SUWON,
        bigMember.id,
        {
          ...sessionExtension,
          memberVersion: beforeOverflow.version,
          periodId: beforeOverflow.membership?.id ?? null,
          periodVersion: beforeOverflow.currentPeriodVersion ?? null,
        },
        'typed-session-overflow',
        NOW,
      ),
    (error: unknown) =>
      error instanceof AuthError && error.code === 'MEMBERSHIP_ADVANCE_PURCHASE_BLOCKED',
  )
  assert.deepEqual(await readDatabaseSnapshot(database), snapshot)
  assert.deepEqual(await read(bigMember.id), beforeOverflow)
  await verifySessionAdjustments(database, actor, sessionInput)
  console.log(
    '개월권 약정 3→7 비소급·횟수권 선구매와 다른 유형 및 사유 누락 거절·환불 이용 종료일의 D1 원문 보존 검증 통과.',
  )
}

/** 인증 요청과 격리 D1에서 명목 초과·쓰기 가드·감사 원문을 대조한다. */
async function verifySessionAdjustments(
  database: D1Database,
  actor: MemberActor,
  purchaseInput: PurchaseInput,
) {
  const members = createMemberRegistrationStore(database)
  const purchases = createMembershipPurchaseStore(database, 'request')
  const queries = createMemberQueryStore(database)
  const history = createMemberHistoryStore(database)
  const environment = {
    APP_ENV: 'test',
    AUTH_ENABLED: 'true',
    AUTH_ORIGIN: ORIGIN,
    GOOGLE_CLIENT_ID: 'synthetic-local-client',
    TEST_TODAY: purchaseInput.expectedToday,
    DB: database,
  }
  const dependencies = { now: () => new Date(NOW) }
  const csrf = await sessionCsrf(actor.credential)
  const previousEndDate = '2026-09-30'
  const previousPurchaseAt = `${previousEndDate}T00:00:00.000Z`
  const previousPurchaseActor = {
    ...actor,
    credential: (await createAdminSessionStore(database).issue(actor.adminId, previousPurchaseAt))
      .credential,
  }

  for (const [scenario, imported, purchased, cap, remaining] of [
    ['import', true, false, 12, 4],
    ['purchase', false, true, 15, 11],
    ['combined', true, true, 27, 15],
  ] as const) {
    const key = `session-cap-${scenario}`
    const member = await members.register(
      actor,
      SUWON,
      registrationFixture(`${key}-member`),
      `${key}-member`,
      NOW,
    )
    const read = () => queries.find(actor, SUWON, member.id, purchaseInput.expectedToday, NOW)
    await purchases.purchase(
      previousPurchaseActor,
      SUWON,
      member.id,
      {
        ...purchaseInput,
        expectedToday: previousEndDate,
        actualPaidDate: previousEndDate,
        sessionPurchase: { startDate: '2026-08-01', endDate: previousEndDate },
      },
      `${key}-previous-period`,
      previousPurchaseAt,
    )
    const previous = await read()
    assert(previous?.membership)
    if (imported && !purchased) {
      const importedId = crypto.randomUUID()
      await database.batch([
        database
          .prepare(
            `INSERT INTO membership_periods
              (id, dojo_id, member_id, start_date, end_date, created_at, updated_at, membership_type,
              weekly_attendance_days, remaining_sessions, import_source, import_total_sessions,
              import_initial_remaining_sessions)
             VALUES (?, ?, ?, '2026-10-01', '2027-01-31', ?, ?, 'sessions', NULL, 4, ?, 12, 8)`,
          )
          .bind(importedId, SUWON, member.id, NOW, NOW, 'synthetic verified statement'),
        database
          .prepare(
            'UPDATE members SET current_period_id = ?, version = version + 1 WHERE dojo_id = ? AND id = ?',
          )
          .bind(importedId, SUWON, member.id),
      ])
    }
    if (purchased) {
      const current = await read()
      assert(current?.membership && current.currentPeriodVersion)
      await purchases.purchase(
        actor,
        SUWON,
        member.id,
        {
          ...purchaseInput,
          memberVersion: current.version,
          periodId: current.membership.id,
          periodVersion: current.currentPeriodVersion,
          sessionPurchase: {
            startDate: '2026-10-01',
            endDate: '2027-04-30',
            initialRemainingSessions: 11,
            initialRemainingReason: '가상 이력에서 기존 4회 사용',
          },
        },
        `${key}-current-purchase`,
        NOW,
      )
    }
    if (imported && purchased) {
      // 정책 변경 전 이관 계약에 구매가 합산된 보존 자료를 구성한다.
      const legacy = await read()
      assert(legacy?.membership)
      await database
        .prepare(
          'UPDATE membership_periods SET remaining_sessions = 15, import_source = ?, import_total_sessions = 12, import_initial_remaining_sessions = 8 WHERE id = ?',
        )
        .bind('synthetic verified statement', legacy.membership.id)
        .run()
    }
    const current = await read()
    assert(current?.membership && current.currentPeriodVersion)
    assert.notEqual(current.membership.id, previous.membership.id)
    const terms = { type: 'sessions', totalSessions: cap, remainingSessions: remaining }
    const memberUrl = `${ORIGIN}/api/admin/dojos/${SUWON}/members/${member.id}`
    const readHeaders = {
      Origin: ORIGIN,
      'X-Bjj-Request': '1',
      Cookie: `bjj_admin=${actor.credential}`,
      'X-Bjj-Admin-Version': String(actor.version),
    }
    const detail = await memberManagementResponse(
      new Request(memberUrl, { headers: readHeaders }),
      environment,
      dependencies,
    )
    assert.equal(detail.status, 200)
    const response: unknown = await detail.json()
    assert(isRecord(response) && isRecord(response.member) && isRecord(response.member.membership))
    assert.deepEqual(response.member.membership.terms, terms, scenario)

    const input = {
      memberVersion: current.version,
      periodId: current.membership.id,
      periodVersion: current.currentPeriodVersion,
      remainingSessions: cap,
      reason: '가상 계약 잔여 정정',
    }
    const adjust = (suffix: string, body: unknown = input, csrfToken = csrf) =>
      memberManagementResponse(
        new Request(`${memberUrl}/session-adjustments`, {
          method: 'POST',
          headers: {
            ...readHeaders,
            'Content-Type': 'application/json',
            'X-CSRF-Token': csrfToken,
            'Idempotency-Key': `${key}-${suffix}`,
          },
          body: JSON.stringify(body),
        }),
        environment,
        dependencies,
      )
    const before = await readDatabaseSnapshot(database)
    assert.equal((await adjust('bad-csrf', input, '')).status, 403)
    assert.equal((await adjust('negative', { ...input, remainingSessions: -1 })).status, 400)
    assert.equal((await adjust('missing-reason', { ...input, reason: '' })).status, 400)
    assert.equal(
      (await adjust('previous', { ...input, periodId: previous.membership.id })).status,
      409,
    )
    assert.deepEqual(await readDatabaseSnapshot(database), before)

    const saved = await adjust('above-nominal', { ...input, remainingSessions: cap + 1 })
    assert.equal(saved.status, 200, scenario)
    assert.equal(saved.headers.get('Cache-Control'), 'no-store')
    const savedReceipt: unknown = await saved.json()
    assert.deepEqual(savedReceipt, {
      branchId: SUWON,
      targetId: member.id,
      version: current.version + 1,
    })
    const aboveNominal = await read()
    assert(aboveNominal?.currentPeriodVersion)
    assert.deepEqual(aboveNominal.membership?.terms, { ...terms, remainingSessions: cap + 1 })
    assert.equal(aboveNominal.currentPeriodVersion, current.currentPeriodVersion + 1)
    const aboveNominalSnapshot = await readDatabaseSnapshot(database)
    const replay = await adjust('above-nominal', { ...input, remainingSessions: cap + 1 })
    assert.equal(replay.status, 200)
    assert.deepEqual(await replay.json(), savedReceipt)
    assert.equal((await adjust('stale-version')).status, 409)
    assert.deepEqual(await readDatabaseSnapshot(database), aboveNominalSnapshot)

    const zero = await adjust('zero', {
      ...input,
      memberVersion: aboveNominal.version,
      periodVersion: aboveNominal.currentPeriodVersion,
      remainingSessions: 0,
    })
    assert.equal(zero.status, 200, scenario)
    assert.deepEqual((await read())?.membership?.terms, { ...terms, remainingSessions: 0 })
    const savedHistory = await history.read(actor, SUWON, member.id, 1, NOW)
    const adjustments = savedHistory?.sessionAdjustments
    assert.equal(adjustments?.length, 2)
    for (const [from, to] of [
      [remaining, cap + 1],
      [cap + 1, 0],
    ]) {
      assert(
        adjustments?.some(
          (entry) =>
            entry.periodId === input.periodId &&
            entry.beforeRemainingSessions === from &&
            entry.afterRemainingSessions === to &&
            entry.reason === input.reason &&
            entry.recordedById === actor.adminId &&
            entry.recordedAt === NOW,
        ),
        scenario,
      )
    }
  }
  const adjustmentStore = createMembershipSessionAdjustmentStore(database, 'request')
  const productStore = createProductStore(database)
  for (const [total, final] of [
    [5, 3],
    [5, 0],
    [5, 6],
    [15, 26],
    [10, 27],
  ] as const) {
    const key = `session-final-${total}-${final}`
    const product = await productStore.create(
      actor,
      SUWON,
      {
        name: `가상 ${key}`,
        type: 'sessions',
        totalSessions: total,
        isActive: true,
        salesTerms: '',
      },
      `${key}-product`,
      NOW,
    )
    const member = await members.register(
      actor,
      SUWON,
      registrationFixture(`${key}-member`),
      `${key}-member`,
      NOW,
    )
    await purchases.purchase(
      actor,
      SUWON,
      member.id,
      {
        ...purchaseInput,
        productId: product.targetId,
        sessionPurchase: { startDate: '2026-10-01', endDate: '2027-01-31' },
      },
      `${key}-purchase`,
      NOW,
    )
    const before = await queries.find(actor, SUWON, member.id, purchaseInput.expectedToday, NOW)
    assert(before?.membership && before.currentPeriodVersion)
    const beforeHistory = await history.read(actor, SUWON, member.id, 1, NOW)
    const change = {
      memberVersion: before.version,
      periodId: before.membership.id,
      periodVersion: before.currentPeriodVersion,
      remainingSessions: final,
      reason: '가상 최종 잔여',
    }
    await adjustmentStore.adjust(actor, SUWON, member.id, change, `${key}-adjust`, NOW)
    const after = await queries.find(actor, SUWON, member.id, purchaseInput.expectedToday, NOW)
    assert(after?.membership)
    assert.deepEqual(after.membership.terms, {
      type: 'sessions',
      totalSessions: total,
      remainingSessions: final,
    })
    assert.equal(after.membership.id, before.membership.id)
    assert.equal(after.membership.startDate, before.membership.startDate)
    assert.equal(
      after.membership.endDate,
      final === 0 ? purchaseInput.expectedToday : before.membership.endDate,
    )
    assert.equal(after.status, final === 0 ? 'expired' : 'active')
    const afterHistory = await history.read(actor, SUWON, member.id, 1, NOW)
    assert.deepEqual(afterHistory?.purchases, beforeHistory?.purchases)
    assert.deepEqual(afterHistory?.payments, beforeHistory?.payments)
    assert(
      afterHistory?.sessionAdjustments?.some(
        (entry) =>
          entry.beforeRemainingSessions === total &&
          entry.afterRemainingSessions === final &&
          entry.reason === change.reason &&
          entry.recordedById === actor.adminId &&
          entry.recordedAt === NOW,
      ),
    )
  }
  const boundaryMember = await members.register(
    actor,
    SUWON,
    registrationFixture('session-boundary-member'),
    'session-boundary-member',
    NOW,
  )
  await purchases.purchase(
    actor,
    SUWON,
    boundaryMember.id,
    purchaseInput,
    'session-boundary-purchase',
    NOW,
  )
  const boundary = await queries.find(
    actor,
    SUWON,
    boundaryMember.id,
    purchaseInput.expectedToday,
    NOW,
  )
  assert(boundary?.membership && boundary.currentPeriodVersion)
  const boundaryChange = {
    memberVersion: boundary.version,
    periodId: boundary.membership.id,
    periodVersion: boundary.currentPeriodVersion,
    remainingSessions: Number.MAX_SAFE_INTEGER,
    reason: '가상 안전 정수 경계',
  }
  await database.exec(
    "CREATE TRIGGER reject_session_update BEFORE UPDATE ON membership_periods BEGIN SELECT RAISE(ABORT, 'synthetic session update failure'); END",
  )
  const failureSnapshot = await readDatabaseSnapshot(database)
  await assert.rejects(() =>
    adjustmentStore.adjust(
      actor,
      SUWON,
      boundaryMember.id,
      boundaryChange,
      'session-failed-update',
      NOW,
    ),
  )
  assert.deepEqual(await readDatabaseSnapshot(database), failureSnapshot)
  await database.exec('DROP TRIGGER reject_session_update')
  await adjustmentStore.adjust(
    actor,
    SUWON,
    boundaryMember.id,
    boundaryChange,
    'session-boundary-adjust',
    NOW,
  )
  const max = await queries.find(actor, SUWON, boundaryMember.id, purchaseInput.expectedToday, NOW)
  assert(max?.membership && max.currentPeriodVersion)
  assert.equal(
    max.membership.terms?.type === 'sessions' && max.membership.terms.remainingSessions,
    Number.MAX_SAFE_INTEGER,
  )
  const maxSnapshot = await readDatabaseSnapshot(database)
  await assert.rejects(
    () =>
      purchases.purchase(
        actor,
        SUWON,
        boundaryMember.id,
        {
          ...purchaseInput,
          memberVersion: max.version,
          periodId: max.membership?.id ?? null,
          periodVersion: max.currentPeriodVersion ?? null,
          sessionPurchase: { startDate: '2027-05-01', endDate: '2027-07-31' },
        },
        'session-remaining-overflow',
        NOW,
      ),
    (error: unknown) =>
      error instanceof AuthError && error.code === 'MEMBERSHIP_ADVANCE_PURCHASE_BLOCKED',
  )
  assert.deepEqual(await readDatabaseSnapshot(database), maxSnapshot)
  console.log(
    '최종 잔여 다섯 사례·감사·원본 보존, 조정 중간 실패와 선구매 거절 전체 snapshot 불변 검증 통과.',
  )
  console.log(
    '횟수 변경 인증 HTTP·격리 D1: 이관 12·구매 15·합산 27, 명목 초과/0 성공, 음수·사유·CSRF·이전 기간·버전 거절 및 감사·멱등 검증 통과.',
  )
}

/** 만료 경계의 인증 구매, 이전 기간 보존과 새 기간의 출석을 격리 D1에서 확인한다. */
async function verifyExpiredMembershipPurchases(database: D1Database, actor: MemberActor) {
  const purchases = createMembershipPurchaseStore(database, 'request')
  const products = createProductStore(database)
  const members = createMemberRegistrationStore(database)
  const queries = createMemberQueryStore(database)
  const history = createMemberHistoryStore(database)
  const attendance = createAdminAttendanceStore(database)
  const sessions = createAdminSessionStore(database)
  const lastDay = '2026-10-07T14:59:59.999Z'
  const nextDay = '2026-10-07T15:00:00.000Z'
  const later = '2026-10-08T15:00:00.000Z'
  const lastDate = '2026-10-07'
  const firstAllowedDate = '2026-10-08'
  const boundaryActor = {
    ...actor,
    credential: (await sessions.issue(actor.adminId, '2026-10-07T14:00:00.000Z')).credential,
  }
  const laterActor = {
    ...actor,
    credential: (await sessions.issue(actor.adminId, later)).credential,
  }
  const environment = {
    APP_ENV: 'test',
    AUTH_ENABLED: 'true',
    AUTH_ORIGIN: ORIGIN,
    GOOGLE_CLIENT_ID: 'synthetic-local-client',
    DB: database,
  }
  const product = { isActive: true, salesTerms: '' }
  const monthly = await products.create(
    actor,
    SUWON,
    {
      ...product,
      name: '만료 전환 가상 1개월권',
      type: 'months',
      durationMonths: 1,
      weeklyAttendanceDays: 7,
    },
    'expired-transition-month-product',
    NOW,
  )
  const counted = await products.create(
    actor,
    SUWON,
    { ...product, name: '만료 전환 가상 5회권', type: 'sessions', totalSessions: 5 },
    'expired-transition-session-product',
    NOW,
  )
  const types = { months: monthly.targetId, sessions: counted.targetId }
  const counts = async () => {
    const result = await database.batch<{ total: number }>(
      [
        'membership_periods',
        'membership_purchases',
        'payments',
        'membership_period_changes',
        'audit_logs',
        'idempotency_requests',
      ].map((table) => database.prepare(`SELECT count(*) AS total FROM ${table}`)),
    )
    return result.map((row) => row.results[0].total)
  }
  for (const [beforeType, afterType, savedAt] of [
    ['months', 'sessions', nextDay],
    ['sessions', 'months', nextDay],
    ['months', 'sessions', later],
    ['sessions', 'months', later],
    ['months', 'months', later],
    ['sessions', 'sessions', later],
  ] as const) {
    const key = `expired-${beforeType}-${afterType}-${savedAt === nextDay ? 'next' : 'later'}`
    const member = await members.register(
      actor,
      SUWON,
      registrationFixture(`${key}-member`),
      `${key}-member`,
      NOW,
    )
    const baseInput: PurchaseInput = {
      productId: types[beforeType],
      productVersion: 1,
      memberVersion: member.version,
      periodId: null,
      periodVersion: null,
      method: 'cash',
      note: '합성 구매',
      expectedToday: lastDate,
      actualPaidDate: lastDate,
      termsConfirmed: true,
    }
    await purchases.purchase(
      actor,
      SUWON,
      member.id,
      {
        ...baseInput,
        ...(beforeType === 'sessions'
          ? { sessionPurchase: { startDate: '2026-10-01', endDate: lastDate } }
          : {}),
      },
      `${key}-previous`,
      NOW,
    )
    const previous = await queries.find(actor, SUWON, member.id, lastDate, NOW)
    assert(previous?.membership)
    const previousId = previous.membership.id
    if (beforeType === 'months')
      await database.batch([
        database
          .prepare('UPDATE membership_periods SET end_date=? WHERE id=?')
          .bind(lastDate, previousId),
        database
          .prepare('UPDATE membership_schedules SET end_date=? WHERE period_id=?')
          .bind(lastDate, previousId),
      ])
    if (beforeType === 'sessions')
      await database
        .prepare(
          `UPDATE membership_periods SET import_source = ?, import_total_sessions = 8,
          import_initial_remaining_sessions = 3, remaining_sessions = 8 WHERE id = ?`,
        )
        .bind('synthetic verified statement', previousId)
        .run()
    const oldCheckIn = await attendance.checkIn(
      boundaryActor,
      SUWON,
      member.id,
      { reason: '이전 이용기간 검증' },
      `${key}-old-attendance`,
      lastDate,
      lastDay,
    )
    const current = await queries.find(boundaryActor, SUWON, member.id, lastDate, lastDay)
    assert(current?.membership && current.currentPeriodVersion)
    const readPeriod = () =>
      database.prepare('SELECT * FROM membership_periods WHERE id = ?').bind(previousId).first()
    const preservedPeriod = await readPeriod()
    const oldHistory = await history.read(boundaryActor, SUWON, member.id, 1, lastDay)
    assert(oldHistory)
    const purchaseInput = (startDate: string, expectedToday: string): PurchaseInput => ({
      ...baseInput,
      productId: types[afterType],
      memberVersion: current.version,
      periodId: previousId,
      periodVersion: current.currentPeriodVersion ?? null,
      expectedToday,
      ...(afterType === 'months'
        ? { startDate }
        : {
            sessionPurchase: { startDate, endDate: '2026-10-31', initialRemainingSessions: 5 },
          }),
    })
    async function request(input: PurchaseInput, suffix: string, now: string) {
      const requester = now === later ? laterActor : boundaryActor
      return memberManagementResponse(
        new Request(`${ORIGIN}/api/admin/dojos/${SUWON}/members/${member.id}/purchases`, {
          method: 'POST',
          headers: {
            Origin: ORIGIN,
            'Content-Type': 'application/json',
            'X-Bjj-Request': '1',
            'X-Bjj-Admin-Version': String(actor.version),
            'X-CSRF-Token': await sessionCsrf(requester.credential),
            Cookie: `bjj_admin=${requester.credential}`,
            'Idempotency-Key': `${key}-${suffix}`,
          },
          body: JSON.stringify(input),
        }),
        environment,
        { now: () => new Date(now) },
      )
    }
    const unchanged = await counts()
    const today = seoulDateAt(new Date(savedAt))
    if (beforeType !== afterType) {
      const blocked = await request(purchaseInput(firstAllowedDate, lastDate), 'last-day', lastDay)
      assert.equal(blocked.status, 409, key)
      assert.match(await blocked.text(), /MEMBERSHIP_ADVANCE_PURCHASE_BLOCKED/)
    }
    if (beforeType !== afterType && savedAt === nextDay) {
      const blockedInput = purchaseInput('2026-10-10', lastDate)
      const pauseId = crypto.randomUUID()
      await database
        .prepare(
          `INSERT INTO membership_pauses
        (id, dojo_id, member_id, period_id, requested_start_date, requested_end_date,
          actual_start_date, actual_end_date, granted_days, created_by_admin_id, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
        )
        .bind(
          pauseId,
          SUWON,
          member.id,
          previousId,
          lastDate,
          lastDate,
          lastDate,
          lastDate,
          actor.adminId,
          NOW,
        )
        .run()
      const paused = await request(blockedInput, 'paused', lastDay)
      assert.equal(paused.status, 409)
      assert.match(await paused.text(), /MEMBERSHIP_PAUSED/)
      await database.prepare('DELETE FROM membership_pauses WHERE id = ?').bind(pauseId).run()
      await database
        .prepare('UPDATE membership_periods SET start_date = ?, end_date = ? WHERE id = ?')
        .bind(firstAllowedDate, '2026-10-09', previousId)
        .run()
      const scheduled = await request(blockedInput, 'upcoming', lastDay)
      assert.equal(scheduled.status, 409)
      assert.match(await scheduled.text(), /MEMBERSHIP_ADVANCE_PURCHASE_BLOCKED/)
      await database
        .prepare('UPDATE membership_periods SET start_date = ?, end_date = ? WHERE id = ?')
        .bind(current.membership.startDate, lastDate, previousId)
        .run()
    }
    const midnight = await request(purchaseInput(firstAllowedDate, lastDate), 'midnight', nextDay)
    assert.equal(midnight.status, 409, key)
    for (const start of ['2026-10-06', lastDate]) {
      const overlap = await request(purchaseInput(start, today), `overlap-${start}`, savedAt)
      assert.equal(overlap.status, 409, key)
      assert.deepEqual(await overlap.json(), {
        code: PURCHASE_START_OVERLAP_CODE,
        message: '시작일이 이전 회원권 기간과 겹칩니다.',
      })
    }
    assert.deepEqual(await counts(), unchanged, key)
    const valid = purchaseInput(firstAllowedDate, today)
    if (beforeType === 'months' && afterType === 'sessions' && savedAt === nextDay) {
      await database
        .prepare(
          `CREATE TRIGGER fail_expired_purchase_audit
        BEFORE INSERT ON audit_logs
        FOR EACH ROW WHEN NEW.operation = 'membership_purchase'
        BEGIN SELECT RAISE(ABORT, 'synthetic expired purchase failure'); END`,
        )
        .run()
      try {
        const rejected = await request(valid, 'failed-audit', savedAt)
        assert.equal(rejected.status, 503)
        assert.deepEqual(await counts(), unchanged)
        const unchangedMember = await queries.find(boundaryActor, SUWON, member.id, today, savedAt)
        assert.equal(unchangedMember?.version, current.version)
        assert.equal(unchangedMember?.membership?.id, previousId)
      } finally {
        await database.prepare('DROP TRIGGER fail_expired_purchase_audit').run()
      }
    }
    const completed = await request(valid, 'new-period', savedAt)
    assert.equal(completed.status, 200, key)
    const receipt: unknown = await completed.json()
    const afterCounts = await counts()
    const repeat = await request(valid, 'new-period', savedAt)
    assert.equal(repeat.status, 200, key)
    assert.deepEqual(await repeat.json(), receipt)
    const stale = await request(valid, 'stale-period', savedAt)
    assert.equal(stale.status, 409, key)
    assert.deepEqual(await counts(), afterCounts, key)
    const savedActor = savedAt === later ? laterActor : boundaryActor
    const saved = await queries.find(savedActor, SUWON, member.id, today, savedAt)
    assert(saved?.membership)
    assert.notEqual(saved.membership.id, previousId)
    assert.equal(saved.membership.startDate, firstAllowedDate)
    assert.equal(saved.membership.endDate, afterType === 'months' ? '2026-11-07' : '2026-10-31')
    if (afterType === 'sessions')
      assert.deepEqual(saved.membership.terms, {
        type: 'sessions',
        totalSessions: 5,
        remainingSessions: 5,
      })
    const afterHistory = await history.read(savedActor, SUWON, member.id, 1, savedAt)
    assert(afterHistory)
    assert.deepEqual(
      afterHistory.periods.filter((entry) => entry.id === previousId),
      oldHistory.periods,
    )
    assert.deepEqual(
      afterHistory.purchases.filter((entry) => entry.periodId === previousId),
      oldHistory.purchases,
    )
    assert.deepEqual(
      afterHistory.payments.filter((entry) =>
        oldHistory.purchases.some((purchase) => purchase.id === entry.purchaseId),
      ),
      oldHistory.payments,
    )
    const checkIn = (attempt: string) =>
      attendance.checkIn(
        savedActor,
        SUWON,
        member.id,
        { reason: '새 이용기간 검증' },
        `${key}-new-attendance-${attempt}`,
        today,
        savedAt,
      )
    const first = await checkIn('first')
    assert.equal(first.outcome, 'created')
    const duplicate = await checkIn('duplicate')
    assert.equal(duplicate.attendanceId, first.attendanceId)
    const records = await database
      .prepare(
        `SELECT id, contract_period_id AS periodId FROM attendances
        WHERE dojo_id = ? AND member_id = ? ORDER BY attendance_date`,
      )
      .bind(SUWON, member.id)
      .all()
    assert.deepEqual(records.results, [
      { id: oldCheckIn.attendanceId, periodId: previousId },
      { id: first.attendanceId, periodId: saved.membership.id },
    ])
    assert.deepEqual(await readPeriod(), preservedPeriod)
    const attended = await queries.find(savedActor, SUWON, member.id, today, savedAt)
    if (afterType === 'sessions')
      assert.deepEqual(attended?.membership?.terms, {
        type: 'sessions',
        totalSessions: 5,
        remainingSessions: 4,
      })
  }
  console.log(
    '만료 재등록 인증 HTTP·격리 D1: 양방향 자정 경계·소급·겹침·원자 롤백·이력 보존·첫 출석 1회 차감 및 중복 방지 검증 통과.',
  )
}

/** 취소 정상 흐름과 원본 보존, 0행 롤백 및 출석 시 차단을 실제 D1에서 대조한다. */
async function verifyPurchaseCancellation(database: D1Database, actor: MemberActor) {
  const members = createMemberRegistrationStore(database)
  const purchases = createMembershipPurchaseStore(database, 'request')
  const queries = createMemberQueryStore(database)
  const histories = createMemberHistoryStore(database)
  const attendance = createAdminAttendanceStore(database)
  const today = INPUT.registeredDate
  const product = await createProductStore(database).create(
    actor,
    SUWON,
    { name: '구매 취소 검증 1개월권', durationMonths: 1, isActive: true, salesTerms: '' },
    'purchase-cancel-test-product',
    NOW,
  )
  const headers = {
    Origin: ORIGIN,
    'X-Bjj-Request': '1',
    Cookie: `bjj_admin=${actor.credential}`,
    'X-Bjj-Admin-Version': String(actor.version),
  }
  const csrf = await sessionCsrf(actor.credential)
  const environment = {
    APP_ENV: 'test',
    AUTH_ENABLED: 'true',
    AUTH_ORIGIN: ORIGIN,
    GOOGLE_CLIENT_ID: 'synthetic-local-client',
    DB: database,
    TEST_TODAY: today,
  }
  const dependencies = { now: () => new Date(NOW) }

  async function fixture(label: string) {
    const member = await members.register(
      actor,
      SUWON,
      registrationFixture(label),
      `purchase-cancel-member-${label}`,
      NOW,
    )
    await purchases.purchase(
      actor,
      SUWON,
      member.id,
      {
        productId: product.targetId,
        productVersion: 1,
        memberVersion: member.version,
        periodId: null,
        periodVersion: null,
        method: 'cash',
        note: '',
        expectedToday: today,
        actualPaidDate: today,
        termsConfirmed: true,
      },
      `purchase-cancel-purchase-${label}`,
      NOW,
    )
    const current = await queries.find(actor, SUWON, member.id, today, NOW)
    const original = await histories.read(actor, SUWON, member.id, 1, NOW)
    assert(current?.membership && current.currentPeriodVersion && original?.purchases[0])
    const purchase = original.purchases[0]
    const input = {
      memberVersion: current.version,
      periodVersion: current.currentPeriodVersion,
      reason: '상품 문의 중 잘못 저장함',
      paymentNotReceived: true,
    }
    const path = `${ORIGIN}/api/admin/dojos/${SUWON}/members/${member.id}/purchases/${purchase.id}/cancel`
    const get = () =>
      memberManagementResponse(new Request(path, { headers }), environment, dependencies)
    const post = (
      suffix: string,
      data: unknown = input,
      csrfToken = csrf,
      requestKey = `purchase-cancel-request-${label}-${suffix}`,
    ) =>
      memberManagementResponse(
        new Request(path, {
          method: 'POST',
          headers: {
            ...headers,
            'X-CSRF-Token': csrfToken,
            'Content-Type': 'application/json',
            'Idempotency-Key': requestKey,
          },
          body: JSON.stringify(data),
        }),
        environment,
        dependencies,
      )
    return { id: member.id, current, original, purchase, input, get, post }
  }

  const first = await fixture('first')
  assert.deepEqual(await (await first.get()).json(), { status: 'eligible', hasPayment: true })
  assert.equal((await first.post('no-csrf', first.input, '')).status, 403)
  assert.equal(
    (await first.post('payment-unknown', { ...first.input, paymentNotReceived: false })).status,
    400,
  )
  await database
    .prepare(
      `CREATE TRIGGER cancel_test_skip_pointer BEFORE UPDATE OF current_period_id ON members
    FOR EACH ROW WHEN NEW.current_period_id IS NULL AND OLD.current_period_id IS NOT NULL
    BEGIN SELECT RAISE(IGNORE); END`,
    )
    .run()
  try {
    assert.equal((await first.post('ignored')).status, 503)
    assert.deepEqual(await histories.read(actor, SUWON, first.id, 1, NOW), first.original)
    assert.equal(
      await database
        .prepare('SELECT id FROM idempotency_requests WHERE idempotency_key=?')
        .bind('purchase-cancel-request-first-ignored')
        .first(),
      null,
    )
  } finally {
    await database.prepare('DROP TRIGGER cancel_test_skip_pointer').run()
  }

  const result = await first.post('saved')
  assert.equal(result.status, 200)
  const receipt: unknown = await result.json()
  assert.deepEqual(receipt, {
    branchId: SUWON,
    targetId: first.id,
    version: first.input.memberVersion + 1,
  })
  const after = await queries.find(actor, SUWON, first.id, today, NOW)
  assert.equal(after?.status, 'none')
  assert.equal(after.membership, undefined)
  assert.equal(after.currentPeriodVersion, null)
  const history = await histories.read(actor, SUWON, first.id, 1, NOW)
  assert(history?.purchases[0].cancellation)
  const { cancellation, ...preservedPurchase } = history.purchases[0]
  assert.deepEqual(preservedPurchase, first.purchase)
  assert.deepEqual(history.periods, first.original.periods)
  assert.deepEqual(
    history.payments,
    first.original.payments.map((payment) => ({ ...payment, cancelled: true })),
  )
  assert.deepEqual(history.changes, first.original.changes)
  assert.deepEqual(history.refunds, first.original.refunds)
  assert.equal(cancellation.cancelledAt, NOW)
  assert.equal(cancellation.reason, first.input.reason)
  assert.deepEqual(await (await first.post('saved')).json(), receipt)
  await database
    .prepare('DELETE FROM idempotency_requests WHERE idempotency_key=?')
    .bind('purchase-cancel-request-first-saved')
    .run()
  const confirmed = await first.post('saved')
  assert.equal(confirmed.status, 200)
  assert.deepEqual(await confirmed.json(), receipt)
  assert.equal((await first.post('saved', { ...first.input, reason: '변경한 사유' })).status, 409)
  assert.equal((await first.post('duplicate')).status, 409)
  assert.deepEqual(await (await first.get()).json(), {
    status: 'blocked',
    code: 'ALREADY_CANCELLED',
  })
  await assert.rejects(() =>
    attendance.checkIn(
      actor,
      SUWON,
      first.id,
      { reason: '취소 후 출석 검증' },
      'purchase-cancel-closed-attendance',
      today,
      NOW,
    ),
  )

  const replacementProduct = await createProductStore(database).create(
    actor,
    SUWON,
    {
      name: '구매 취소 검증 5회권',
      type: 'sessions',
      totalSessions: 5,
      isActive: true,
      salesTerms: '',
    },
    'purchase-cancel-replacement-product',
    NOW,
  )
  const purchaseAfterCancellation = (
    memberId: string,
    memberVersion: number,
    requestKey: string,
    type: 'months' | 'sessions' = 'sessions',
  ) =>
    memberManagementResponse(
      new Request(`${ORIGIN}/api/admin/dojos/${SUWON}/members/${memberId}/purchases`, {
        method: 'POST',
        headers: {
          ...headers,
          'X-CSRF-Token': csrf,
          'Content-Type': 'application/json',
          'Idempotency-Key': requestKey,
        },
        body: JSON.stringify({
          productId: type === 'months' ? product.targetId : replacementProduct.targetId,
          productVersion: 1,
          memberVersion,
          periodId: null,
          periodVersion: null,
          method: 'cash',
          note: '',
          expectedToday: today,
          actualPaidDate: today,
          termsConfirmed: true,
          ...(type === 'sessions'
            ? {
                sessionPurchase: {
                  startDate: today,
                  endDate: '2026-12-31',
                  initialRemainingSessions: 5,
                },
              }
            : {}),
        }),
      }),
      environment,
      dependencies,
    )

  const partiallyCancelled = await fixture('unverifiable-cancellation')
  assert.equal((await partiallyCancelled.post('saved')).status, 200)
  const cancellationAudit = await database
    .prepare(
      `SELECT before_json AS beforeJson, after_json AS afterJson FROM audit_logs
       WHERE member_id=? AND dojo_id=? AND operation='membership_purchase_cancelled'`,
    )
    .bind(partiallyCancelled.id, SUWON)
    .first<{ beforeJson: string; afterJson: string }>()
  assert(cancellationAudit)
  for (const [label, path, forgedValue] of [
    ['period', '$.cancelledPeriodId', 'other-period'],
    ['version', '$.periodVersion', 999],
    ['remaining', '$.remainingSessions', 2],
  ] as const) {
    const isAfter = label === 'period'
    await database
      .prepare(
        `UPDATE audit_logs SET before_json=${isAfter ? '?' : 'json_set(?, ?, ?)'},
          after_json=${isAfter ? 'json_set(?, ?, ?)' : '?'}
          WHERE member_id=? AND dojo_id=? AND operation='membership_purchase_cancelled'`,
      )
      .bind(
        ...(isAfter
          ? [cancellationAudit.beforeJson, cancellationAudit.afterJson, path, forgedValue]
          : [cancellationAudit.beforeJson, path, forgedValue, cancellationAudit.afterJson]),
        partiallyCancelled.id,
        SUWON,
      )
      .run()
    const invalidBefore = await readDatabaseSnapshot(database)
    const unverifiable = await purchaseAfterCancellation(
      partiallyCancelled.id,
      partiallyCancelled.input.memberVersion + 1,
      `purchase-after-unverifiable-cancellation-${label}`,
    )
    assert.equal(unverifiable.status, 409)
    assert.deepEqual(await unverifiable.json(), {
      code: 'MEMBERSHIP_PURCHASE_START_OVERLAP',
      message: '시작일이 이전 회원권 기간과 겹칩니다.',
    })
    const preserved = await histories.read(actor, SUWON, partiallyCancelled.id, 1, NOW)
    assert.equal(preserved?.purchases.length, 1)
    assert.equal(preserved?.periods.length, 1)
    assert.deepEqual(await readDatabaseSnapshot(database), invalidBefore)
  }

  const replaceable = await fixture('replaceable')
  assert.equal((await replaceable.post('saved')).status, 200)
  const replacement = () =>
    purchaseAfterCancellation(
      replaceable.id,
      replaceable.input.memberVersion + 1,
      'purchase-after-valid-cancellation',
    )
  const registered = await replacement()
  assert.equal(registered.status, 200, '확정 취소된 기간과 시작일이 같은 신규 구매')
  const replacementReceipt: unknown = await registered.json()
  const afterReplacement = await readDatabaseSnapshot(database)
  assert.deepEqual(await (await replacement()).json(), replacementReceipt)
  assert.deepEqual(await readDatabaseSnapshot(database), afterReplacement)
  const replacedMember = await queries.find(actor, SUWON, replaceable.id, today, NOW)
  assert.equal(replacedMember?.membership?.startDate, today)
  assert.deepEqual(replacedMember?.membership?.terms, {
    type: 'sessions',
    totalSessions: 5,
    remainingSessions: 5,
  })
  assert.notEqual(replacedMember?.membership?.id, replaceable.current.membership?.id)
  const replacedHistory = await histories.read(actor, SUWON, replaceable.id, 1, NOW)
  assert.equal(replacedHistory?.purchases.length, 2)
  assert.equal(replacedHistory?.payments.length, 2)
  assert.deepEqual(
    replacedHistory?.payments.find((payment) => payment.purchaseId === replaceable.purchase.id),
    { ...replaceable.original.payments[0], cancelled: true },
  )
  assert.equal(
    replacedHistory?.payments.find((payment) => payment.purchaseId !== replaceable.purchase.id)
      ?.cancelled,
    false,
  )
  assert.equal(replacedHistory?.periods.length, 2)
  assert(
    replacedHistory?.purchases.find((item) => item.id === replaceable.purchase.id)?.cancellation,
  )

  async function currentInput(memberId: string) {
    const member = await queries.find(actor, SUWON, memberId, today, NOW)
    assert(member?.membership && member.currentPeriodVersion)
    return {
      memberVersion: member.version,
      periodId: member.membership.id,
      periodVersion: member.currentPeriodVersion,
    }
  }
  function sendChange(memberId: string, path: string, key: string, input: unknown) {
    return memberManagementResponse(
      new Request(`${ORIGIN}/api/admin/dojos/${SUWON}/members/${memberId}/${path}`, {
        method: path === 'membership-period' || path === 'membership-schedule' ? 'PATCH' : 'POST',
        headers: {
          ...headers,
          'X-CSRF-Token': csrf,
          'Content-Type': 'application/json',
          'Idempotency-Key': key,
        },
        body: JSON.stringify(input),
      }),
      environment,
      dependencies,
    )
  }
  async function expectStatus(response: Response, expected: number) {
    assert.equal(response.status, expected, await response.text())
  }

  const monthly = await fixture('monthly-follow-up')
  await expectStatus(await monthly.post('saved'), 200)
  await expectStatus(
    await purchaseAfterCancellation(
      monthly.id,
      monthly.input.memberVersion + 1,
      'cancel-rebuy-same-start-monthly',
      'months',
    ),
    200,
  )
  for (const [type, memberId, firstPurchase, newEnd] of [
    ['months', monthly.id, monthly.purchase.id, '2026-11-03'],
    ['sessions', replaceable.id, replaceable.purchase.id, '2027-01-12'],
  ] as const) {
    const input = await currentInput(memberId)
    const baseline = await histories.read(actor, SUWON, memberId, 1, NOW)
    assert(baseline)
    const body = { ...input, endDate: newEnd, reason: '재등록한 회원권의 이용기간 변경' }
    const key = `change-same-start-${type}`
    await expectStatus(await sendChange(memberId, 'membership-schedule', key, body), 200)
    const saved = await readDatabaseSnapshot(database)
    await expectStatus(await sendChange(memberId, 'membership-schedule', key, body), 200)
    await expectStatus(await sendChange(memberId, 'membership-period', key, body), 200)
    assert.deepEqual(await readDatabaseSnapshot(database), saved)
    const current = await queries.find(actor, SUWON, memberId, today, NOW)
    assert.equal(current?.membership?.id, input.periodId)
    assert.equal(current?.membership?.startDate, today)
    assert.equal(current?.membership?.endDate, newEnd)
    const after = await histories.read(actor, SUWON, memberId, 1, NOW)
    assert(after)
    assert.deepEqual(after.purchases, baseline.purchases)
    assert.deepEqual(after.payments, baseline.payments)
    assert(after.purchases.find((purchase) => purchase.id === firstPurchase)?.cancellation)

    const latest = await currentInput(memberId)
    const blockedEnd = addDays(newEnd, 3)
    const retired = [
      { path: 'membership-period', body: { ...latest, endDate: blockedEnd, reason: '기존 경로' } },
      { path: 'compensations', body: { ...latest, days: 3, reason: '기존 경로' } },
      {
        path: 'compensation-corrections',
        body: { ...latest, originalChangeId: firstPurchase, days: 3, reason: '기존 경로' },
      },
    ]
    for (const request of retired)
      await expectStatus(
        await sendChange(memberId, request.path, `retired-${type}-${request.path}`, request.body),
        409,
      )
    assert.deepEqual(await readDatabaseSnapshot(database), saved)

    const otherPeriodId = crypto.randomUUID()
    await database
      .prepare(
        `
      INSERT INTO membership_periods (id,dojo_id,member_id,start_date,end_date,status,created_at,updated_at)
      VALUES (?,?,?,?,?,'active',?,?)
    `,
      )
      .bind(otherPeriodId, SUWON, memberId, blockedEnd, addDays(blockedEnd, 5), NOW, NOW)
      .run()
    const beforeOverlap = await readDatabaseSnapshot(database)
    await expectStatus(
      await sendChange(memberId, 'membership-schedule', `date-overlap-${type}`, {
        ...latest,
        endDate: blockedEnd,
        reason: '다른 이용기간의 첫날과 겹치는 변경',
      }),
      409,
    )
    assert.deepEqual(await readDatabaseSnapshot(database), beforeOverlap)
    await database.prepare('DELETE FROM membership_periods WHERE id=?').bind(otherPeriodId).run()
  }

  const originalCompensation = {
    ...(await currentInput(monthly.id)),
    days: 5,
    reason: '이전 방식으로 확정된 가상 보상',
  }
  const compensationKey = 'synthetic-legacy-compensation-in-cancellation-test'
  const compensation = await createMembershipCompensationStore(database, 'request').compensate(
    actor,
    SUWON,
    monthly.id,
    originalCompensation,
    compensationKey,
    NOW,
  )
  const original = (await histories.read(actor, SUWON, monthly.id, 1, NOW))?.changes.find(
    (change) => change.kind === 'compensation',
  )
  assert(original)
  const correctionInput = {
    ...(await currentInput(monthly.id)),
    originalChangeId: original.id,
    days: 2,
    reason: '이전 방식으로 확정된 가상 정정',
  }
  const beforeCorrection = await readDatabaseSnapshot(database)
  await expectStatus(
    await sendChange(
      monthly.id,
      'compensation-corrections',
      'retired-correction-with-eligible-origin',
      correctionInput,
    ),
    409,
  )
  assert.deepEqual(await readDatabaseSnapshot(database), beforeCorrection)
  const correctionKey = 'synthetic-legacy-correction-in-cancellation-test'
  const correction = await createMembershipCompensationCorrectionStore(database, 'request').correct(
    actor,
    SUWON,
    monthly.id,
    correctionInput,
    correctionKey,
    NOW,
  )
  const legacySnapshot = await readDatabaseSnapshot(database)
  for (const [path, key, input, receipt] of [
    ['compensations', compensationKey, originalCompensation, compensation],
    ['compensation-corrections', correctionKey, correctionInput, correction],
  ] as const) {
    const response = await sendChange(monthly.id, path, key, input)
    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), receipt)
  }
  assert.deepEqual(await readDatabaseSnapshot(database), legacySnapshot)
  const historyUrl = `${ORIGIN}/api/admin/dojos/${SUWON}/members/${monthly.id}/history`
  const response = await memberManagementResponse(
    new Request(historyUrl, {
      headers: {
        ...headers,
        [PRODUCT_TERMS_HEADER]: '1',
        [COMPENSATION_CORRECTIONS_HEADER]: '1',
      },
    }),
    environment,
    dependencies,
  )
  assert.equal(response.status, 200)
  const historyJson: unknown = await response.json()
  assert(isRecord(historyJson) && Array.isArray(historyJson.changes))
  assert.deepEqual(
    historyJson.changes.find(
      (change: unknown) => isRecord(change) && change.kind === 'compensation_correction',
    )?.correction,
    { originalChangeId: original.id, beforeAppliedDays: 5, afterAppliedDays: 2 },
  )
  const legacyResponse = await memberManagementResponse(
    new Request(historyUrl, { headers: { ...headers, [PRODUCT_TERMS_HEADER]: '1' } }),
    environment,
    dependencies,
  )
  assert.equal(legacyResponse.status, 200)
  const legacyJson: unknown = await legacyResponse.json()
  const { correctionCandidate: _candidate, ...legacyBase } = historyJson
  assert.deepEqual(legacyJson, {
    ...legacyBase,
    changes: historyJson.changes.map((change: unknown) => {
      assert(isRecord(change))
      const { correction: _correction, ...legacyChange } = change
      if (change.kind === 'compensation_correction') return { ...legacyChange, kind: 'adjustment' }
      return legacyChange
    }),
  })
  console.log(
    '개월권·횟수권 구매 취소 → 같은 시작일 재등록 → 이용기간 변경, 이전 원본·결제 보존·이전 경로 차단·멱등 재확인 통과.',
  )

  const second = await fixture('attended')
  await attendance.checkIn(
    actor,
    SUWON,
    second.id,
    { reason: '취소 전 출석 검증' },
    'purchase-cancel-used-attendance',
    today,
    NOW,
  )
  assert.deepEqual(await (await second.get()).json(), {
    status: 'blocked',
    code: 'ATTENDANCE_EXISTS',
    detail: { label: '구매 후 출석', value: '1회' },
  })
  assert.equal((await second.post('blocked')).status, 409)

  const invalid = await fixture('invalid-audit')
  await database
    .prepare(
      `UPDATE audit_logs SET after_json=json_set(after_json,'$.periodEndDate','2026-12-01')
    WHERE dojo_id=? AND member_id=? AND operation='membership_purchase'`,
    )
    .bind(SUWON, invalid.id)
    .run()
  assert.deepEqual(await (await invalid.get()).json(), {
    status: 'blocked',
    code: 'UNVERIFIABLE_PURCHASE',
  })
  assert.equal((await invalid.post('blocked')).status, 409)

  const third = await fixture('concurrent')
  assert.equal(
    (await third.post('cross-record', third.input, csrf, 'purchase-cancel-request-first-saved'))
      .status,
    409,
  )
  assert.deepEqual(await (await third.get()).json(), { status: 'eligible', hasPayment: true })
  const races = await Promise.all([third.post('race-first'), third.post('race-second')])
  assert.deepEqual(races.map((response) => response.status).sort(), [200, 409])
  const recorded = await database
    .prepare(
      "SELECT count(*) AS count FROM audit_logs WHERE dojo_id=? AND member_id=? AND operation='membership_purchase_cancelled'",
    )
    .bind(SUWON, third.id)
    .first('count')
  assert.equal(recorded, 1)
  const concurrent = await fixture('attendance-race')
  const [cancelled, checkedIn] = await Promise.allSettled([
    concurrent.post('cancel-concurrently'),
    attendance.checkIn(
      actor,
      SUWON,
      concurrent.id,
      { reason: '출석과 취소 경합' },
      'purchase-cancel-racing-checkin',
      today,
      NOW,
    ),
  ])
  assert.equal(cancelled.status, 'fulfilled')
  if (checkedIn.status === 'fulfilled') {
    assert.equal(cancelled.value.status, 409)
    assert.deepEqual(await cancelled.value.json(), {
      code: 'ATTENDANCE_EXISTS',
      message: '이 구매 기록을 취소할 수 없습니다.',
    })
  }
  if (checkedIn.status === 'rejected') {
    assert.equal(cancelled.value.status, 200)
    assert.equal((await queries.find(actor, SUWON, concurrent.id, today, NOW))?.status, 'none')
  }
  console.log(
    '구매 기록 취소 인증 HTTP·격리 D1: 미수납 확인·원본 보존·0행 롤백·출석 차단·동시 취소·요청 만료 뒤 재확인 검증 통과.',
  )
  return first.id
}

/** 서버 달력 계산·동시 연장·재시도·각 후속 쓰기 오류 롤백과 이전 기간/구매 보존을 검사한다. */
async function verifyMembershipPurchases(database: D1Database, actor: MemberActor) {
  const purchases = createMembershipPurchaseStore(database, 'request')
  const products = createProductStore(database)
  const registration = createMemberRegistrationStore(database)
  const queries = createMemberQueryStore(database)
  const historyStore = createMemberHistoryStore(database)
  const counts = async () => {
    const tables = [
      'members',
      'membership_periods',
      'membership_purchases',
      'payments',
      'membership_period_changes',
      'audit_logs',
      'idempotency_requests',
    ]
    const results = await database.batch<{ total: number }>(
      tables.map((table) => database.prepare(`SELECT count(*) AS total FROM ${table}`)),
    )
    return results.map((result) => result.results[0]?.total)
  }
  const product = await products.create(
    actor,
    SUWON,
    {
      name: '가상 구매 1개월권',
      durationMonths: 1,
      isActive: true,
      salesTerms: '보존할 도복 대여 약정',
    },
    'purchase-product-create',
    NOW,
  )
  const member = await registration.register(
    actor,
    SUWON,
    registrationFixture('purchase-member-create'),
    'purchase-member-create',
    NOW,
  )
  const input: PurchaseInput = {
    productId: product.targetId,
    productVersion: 1,
    memberVersion: 1,
    periodId: null,
    periodVersion: null,
    method: 'cash',
    note: '가상 수기 결제',
    expectedToday: '2026-10-07',
    actualPaidDate: '2026-10-07',
    termsConfirmed: true,
  }
  const first = await purchases.purchase(actor, SUWON, member.id, input, 'purchase-first-key', NOW)
  assert.equal(first.version, 2)
  const original = await queries.find(actor, SUWON, member.id, input.expectedToday, NOW)
  assert(original?.membership)
  assert.equal(original.membership.startDate, '2026-10-07')
  assert.equal(original.membership.endDate, '2026-11-06')
  const firstHistory = await historyStore.read(actor, SUWON, member.id, 1, NOW)
  assert(firstHistory)
  assert.equal(firstHistory.payments[0].note, input.note)
  const kiosk = await createD1PreviewReader(database).kioskMembers(
    SUWON,
    INPUT.phone.slice(-4),
    input.expectedToday,
  )
  assert(kiosk.some((entry) => entry.id === member.id))
  assert(!JSON.stringify(kiosk).includes(input.note))
  assert(kiosk.every((entry) => !('payments' in entry) && !('note' in entry)))
  assert(!Object.hasOwn(firstHistory.payments[0], 'amount'))
  assert.equal(firstHistory.payments[0].purchaseId, firstHistory.purchases[0].id)
  assert.match(firstHistory.purchases[0].salesTerms, /보존할 도복 대여 약정/)
  const serializedConditions = firstHistory.purchases[0].salesTermsSnapshotJson
  assert(serializedConditions)
  const conditions: unknown = JSON.parse(serializedConditions)
  assert(isRecord(conditions))
  assert.equal(conditions.durationUnit, 'month')
  assert.equal(conditions.durationMonths, 1)
  assert.equal(conditions.startDayIncluded, true)
  assert.equal(conditions.endDayIncluded, true)
  assert.equal(conditions.weekendHolidayAutoExtension, false)
  assert.equal(conditions.minimumDaysGuaranteed, false)
  const afterFirst = await counts()
  assert.deepEqual(
    await purchases.purchase(actor, SUWON, member.id, input, 'purchase-first-key', NOW),
    first,
  )
  assert.deepEqual(await counts(), afterFirst)
  await assert.rejects(
    () => purchases.purchase(actor, SUWON, member.id, input, 'purchase-stale-key', NOW),
    (error: unknown) => error instanceof AuthError && error.status === 409,
  )
  assert.deepEqual(await counts(), afterFirst)
  const extension: PurchaseInput = {
    ...input,
    memberVersion: original.version,
    periodId: original.membership.id,
    periodVersion: original.currentPeriodVersion ?? null,
  }
  const races = await Promise.allSettled(
    [1, 2].map((index) =>
      purchases.purchase(
        actor,
        SUWON,
        member.id,
        extension,
        `purchase-extension-race-${index}`,
        NOW,
      ),
    ),
  )
  for (const result of races) {
    assert(result.status === 'rejected')
    assert(
      result.reason instanceof AuthError &&
        result.reason.code === 'MEMBERSHIP_ADVANCE_PURCHASE_BLOCKED',
    )
  }
  assert.deepEqual(await counts(), afterFirst)
  const expiry = await database
    .prepare('SELECT expires_at AS expiry FROM admin_sessions WHERE credential_hash = ?')
    .bind(await credentialHash(actor.credential))
    .first<{ expiry: string }>()
  assert(expiry)
  await database
    .prepare('UPDATE admin_sessions SET expires_at = ? WHERE credential_hash = ?')
    .bind('2099-01-01T00:00:00.000Z', await credentialHash(actor.credential))
    .run()
  const repeated = { ...extension, expectedToday: '2026-11-07', actualPaidDate: '2026-11-07' }
  const extensionStart = '2026-11-07T00:00:00.000Z'
  const repeatedResults = await Promise.all(
    Array.from({ length: 5 }, () =>
      purchases.purchase(
        actor,
        SUWON,
        member.id,
        repeated,
        'purchase-repeat-race-key',
        extensionStart,
      ),
    ),
  )
  assert.equal(new Set(repeatedResults.map((result) => result.version)).size, 1)
  const latest = await queries.find(actor, SUWON, member.id, repeated.expectedToday, extensionStart)
  assert(latest?.membership)
  assert.notEqual(latest.membership.id, original.membership.id)
  assert.equal(latest.membership.startDate, '2026-11-07')
  assert.equal(latest.membership.endDate, '2026-12-06')
  const latestInput: PurchaseInput = {
    ...repeated,
    expectedToday: '2026-12-07',
    actualPaidDate: '2026-12-07',
    memberVersion: latest.version,
    periodId: latest.membership.id,
    periodVersion: latest.currentPeriodVersion ?? null,
  }
  for (const table of [
    'membership_purchases',
    'payments',
    'membership_period_changes',
    'audit_logs',
  ]) {
    const beforeFailure = await counts()
    const beforeProfile = await queries.find(actor, SUWON, member.id, input.expectedToday, NOW)
    await database.exec(
      `CREATE TRIGGER reject_purchase_write BEFORE INSERT ON ${table} BEGIN SELECT RAISE(ABORT, 'synthetic purchase failure'); END`,
    )
    await assert.rejects(() =>
      purchases.purchase(
        actor,
        SUWON,
        member.id,
        latestInput,
        `purchase-rollback-${table}`,
        '2026-12-07T00:00:00.000Z',
      ),
    )
    assert.deepEqual(await counts(), beforeFailure)
    assert.deepEqual(
      await queries.find(actor, SUWON, member.id, input.expectedToday, NOW),
      beforeProfile,
    )
    await database.exec('DROP TRIGGER reject_purchase_write')
  }
  const beforeProductChange = await historyStore.read(actor, SUWON, member.id, 1, NOW)
  await products.edit(
    actor,
    SUWON,
    product.targetId,
    {
      name: '새 조건 상품',
      durationMonths: 3,
      isActive: false,
      salesTerms: '새 혜택',
      version: 1,
    },
    'purchase-product-disable',
    NOW,
  )
  assert.deepEqual(await historyStore.read(actor, SUWON, member.id, 1, NOW), beforeProductChange)
  assert.deepEqual(
    await purchases.purchase(actor, SUWON, member.id, input, 'purchase-first-key', NOW),
    first,
  )
  const beforeStopped = await counts()
  await assert.rejects(
    () =>
      purchases.purchase(
        actor,
        SUWON,
        member.id,
        { ...latestInput, productVersion: 2 },
        'purchase-stopped-key',
        NOW,
      ),
    (error: unknown) => error instanceof AuthError && error.status === 400,
  )
  assert.deepEqual(await counts(), beforeStopped)
  await products.edit(
    actor,
    SUWON,
    product.targetId,
    {
      name: '가상 구매 1개월권',
      durationMonths: 1,
      isActive: true,
      salesTerms: '보존할 도복 대여 약정',
      version: 2,
    },
    'purchase-product-enable',
    NOW,
  )
  const currentProductVersion = 3
  const refundedPeriodId = latest.membership.id
  await database
    .prepare(
      "UPDATE membership_periods SET status = 'refunded', version = version + 1 WHERE id = ?",
    )
    .bind(refundedPeriodId)
    .run()
  await database
    .prepare(
      'INSERT INTO membership_refunds (id, dojo_id, member_id, period_id, refund_date, reason, created_by_admin_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    )
    .bind(
      crypto.randomUUID(),
      SUWON,
      member.id,
      refundedPeriodId,
      repeated.expectedToday,
      '가상 환불 보존 검증',
      actor.adminId,
      extensionStart,
    )
    .run()
  const refundedProfile = await queries.find(
    actor,
    SUWON,
    member.id,
    repeated.expectedToday,
    extensionStart,
  )
  assert(refundedProfile?.membership)
  const refundHistory = await historyStore.read(actor, SUWON, member.id, 1, extensionStart)
  await purchases.purchase(
    actor,
    SUWON,
    member.id,
    {
      ...input,
      expectedToday: repeated.expectedToday,
      actualPaidDate: repeated.actualPaidDate,
      productVersion: currentProductVersion,
      memberVersion: refundedProfile.version,
      periodId: refundedPeriodId,
      periodVersion: refundedProfile.currentPeriodVersion ?? null,
    },
    'purchase-after-refund',
    extensionStart,
  )
  const afterRefund = await queries.find(
    actor,
    SUWON,
    member.id,
    repeated.expectedToday,
    extensionStart,
  )
  assert(afterRefund?.membership)
  assert.notEqual(afterRefund.membership.id, refundedPeriodId)
  const afterRefundHistory = await historyStore.read(actor, SUWON, member.id, 1, extensionStart)
  assert.deepEqual(afterRefundHistory?.refunds, refundHistory?.refunds)
  assert(
    afterRefundHistory?.periods.some(
      (period) =>
        period.id === refundedPeriodId &&
        period.status === 'refunded' &&
        period.endDate === latest.membership?.endDate,
    ),
  )
  for (const purchase of refundHistory?.purchases ?? [])
    assert(
      afterRefundHistory?.purchases.some(
        (saved) =>
          saved.id === purchase.id &&
          saved.salesTermsSnapshotJson === purchase.salesTermsSnapshotJson,
      ),
    )

  const adjustments = createMembershipAdjustmentStore(database, 'request')
  const beforeAdjustment = await queries.find(
    actor,
    SUWON,
    member.id,
    repeated.expectedToday,
    extensionStart,
  )
  assert(beforeAdjustment?.membership)
  await database
    .prepare(
      "UPDATE membership_periods SET status = 'refunded', version = version + 1 WHERE id = ?",
    )
    .bind(beforeAdjustment.membership.id)
    .run()
  const stopped = await queries.find(
    actor,
    SUWON,
    member.id,
    repeated.expectedToday,
    extensionStart,
  )
  assert(stopped?.membership)
  const adjustment = {
    memberVersion: stopped.version,
    periodId: stopped.membership.id,
    periodVersion: stopped.currentPeriodVersion ?? 1,
    endDate: '2026-12-10',
    reason: '가상 시설 휴관 보상',
  }
  const stoppedSnapshot = await readDatabaseSnapshot(database)
  await assert.rejects(
    () =>
      adjustments.adjust(
        actor,
        SUWON,
        member.id,
        adjustment,
        'purchase-refunded-adjustment',
        extensionStart,
      ),
    (error: unknown) => error instanceof AuthError && error.status === 409,
  )
  assert.deepEqual(await readDatabaseSnapshot(database), stoppedSnapshot)
  // Keep the subsequent rollback check on an eligible period so the trigger is reached.
  await database
    .prepare("UPDATE membership_periods SET status='active', version=version+1 WHERE id=?")
    .bind(stopped.membership.id)
    .run()
  const active = await queries.find(actor, SUWON, member.id, repeated.expectedToday, extensionStart)
  assert(active?.membership)
  const activeOriginalRecords = await historyStore.read(actor, SUWON, member.id, 1, extensionStart)
  const activeAdjustment = {
    ...adjustment,
    memberVersion: active.version,
    periodVersion: active.currentPeriodVersion ?? 1,
  }
  const adjustmentReceipt = await adjustments.adjust(
    actor,
    SUWON,
    member.id,
    activeAdjustment,
    'purchase-direct-adjustment',
    extensionStart,
  )
  assert.equal(adjustmentReceipt.version, active.version + 1)
  assert.deepEqual(
    await adjustments.adjust(
      actor,
      SUWON,
      member.id,
      activeAdjustment,
      'purchase-direct-adjustment',
      extensionStart,
    ),
    adjustmentReceipt,
  )
  const adjusted = await queries.find(
    actor,
    SUWON,
    member.id,
    repeated.expectedToday,
    extensionStart,
  )
  assert.equal(adjusted?.status, 'active')
  assert.equal(adjusted?.membership?.startDate, active.membership.startDate)
  assert.equal(adjusted?.membership?.endDate, adjustment.endDate)
  const adjustedRecords = await historyStore.read(actor, SUWON, member.id, 1, extensionStart)
  assert.deepEqual(adjustedRecords?.purchases, activeOriginalRecords?.purchases)
  assert.deepEqual(adjustedRecords?.payments, activeOriginalRecords?.payments)
  assert.deepEqual(adjustedRecords?.refunds, activeOriginalRecords?.refunds)
  assert.deepEqual(adjustedRecords?.pauses, activeOriginalRecords?.pauses)
  assert(
    adjustedRecords?.changes.some(
      (change) =>
        change.kind === 'adjustment' &&
        change.reason === adjustment.reason &&
        change.daysDelta === 4 &&
        change.beforeStatus === 'active' &&
        change.afterStatus === 'active',
    ),
  )
  const beforeOldPeriod = await counts()
  await assert.rejects(
    () =>
      adjustments.adjust(
        actor,
        SUWON,
        member.id,
        { ...adjustment, memberVersion: adjusted?.version ?? 1, periodId: refundedPeriodId },
        'purchase-archived-adjustment',
        extensionStart,
      ),
    (error: unknown) => error instanceof AuthError && error.status === 409,
  )
  assert.deepEqual(await counts(), beforeOldPeriod)
  const shortened = {
    ...adjustment,
    memberVersion: adjusted?.version ?? 1,
    periodVersion: adjusted?.currentPeriodVersion ?? 1,
    endDate: '2026-12-08',
    reason: '가상 종료일 입력 오류 정정',
  }
  await database.exec(
    "CREATE TRIGGER reject_adjustment_write BEFORE INSERT ON audit_logs WHEN NEW.operation = 'membership_adjustment' BEGIN SELECT RAISE(ABORT, 'synthetic adjustment failure'); END",
  )
  await assert.rejects(
    () =>
      adjustments.adjust(
        actor,
        SUWON,
        member.id,
        shortened,
        'purchase-adjustment-rollback',
        extensionStart,
      ),
    (error: unknown) => error instanceof Error && !(error instanceof AuthError),
  )
  assert.deepEqual(
    await queries.find(actor, SUWON, member.id, repeated.expectedToday, extensionStart),
    adjusted,
  )
  assert.deepEqual(await counts(), beforeOldPeriod)
  await database.exec('DROP TRIGGER reject_adjustment_write')
  await adjustments.adjust(
    actor,
    SUWON,
    member.id,
    shortened,
    'purchase-adjustment-shorten',
    extensionStart,
  )
  assert.equal(
    (await queries.find(actor, SUWON, member.id, repeated.expectedToday, extensionStart))?.status,
    'active',
  )
  const withdrawnMember = await registration.register(
    actor,
    SUWON,
    registrationFixture('purchase-withdrawn-member'),
    'purchase-withdrawn-member',
    NOW,
  )
  await createMemberChangeStore(database).withdraw(
    actor,
    SUWON,
    withdrawnMember.id,
    { version: 1 },
    'purchase-withdrawal',
    NOW,
  )
  const beforeWithdrawn = await counts()
  await assert.rejects(
    () =>
      purchases.purchase(
        actor,
        SUWON,
        withdrawnMember.id,
        { ...input, productVersion: currentProductVersion, memberVersion: 2 },
        'purchase-withdrawn-denied',
        NOW,
      ),
    (error: unknown) => error instanceof AuthError && error.code === 'MEMBER_WITHDRAWN',
  )
  assert.deepEqual(await counts(), beforeWithdrawn)
  await assert.rejects(
    () =>
      purchases.purchase(
        actor,
        GWANGJU,
        member.id,
        { ...input, productVersion: currentProductVersion },
        'purchase-cross-branch',
        NOW,
      ),
    (error: unknown) => error instanceof AuthError && error.status === 404,
  )
  const foreignProduct = await products.create(
    actor,
    GWANGJU,
    {
      name: '다른 지점 가상 상품',
      durationMonths: 1,
      isActive: true,
      salesTerms: '',
    },
    'purchase-foreign-product',
    NOW,
  )
  await assert.rejects(
    () =>
      purchases.purchase(
        actor,
        SUWON,
        member.id,
        { ...input, productId: foreignProduct.targetId },
        'purchase-foreign-product-denied',
        NOW,
      ),
    (error: unknown) => error instanceof AuthError && error.status === 400,
  )

  const examples: [string, number, string][] = [
    ['2026-10-02', 1, '2026-11-01'],
    ['2026-10-02', 3, '2027-01-01'],
    ['2026-10-02', 6, '2027-04-01'],
    ['2027-01-31', 1, '2027-02-28'],
    ['2028-01-31', 1, '2028-02-29'],
    ['2027-01-31', 3, '2027-04-30'],
    ['2027-01-31', 6, '2027-07-30'],
    ['2027-02-01', 1, '2027-02-28'],
    ['2027-02-28', 1, '2027-03-27'],
  ]
  for (const [index, [today, months, end]] of examples.entries()) {
    const now = `${today}T00:00:00.000Z`
    const exampleMember = await registration.register(
      actor,
      SUWON,
      registrationFixture(`purchase-example-member-${index}`),
      `purchase-example-member-${index}`,
      now,
    )
    const exampleProduct = await products.create(
      actor,
      SUWON,
      {
        name: `가상 ${months}개월 검증`,
        durationMonths: months,
        isActive: true,
        salesTerms: '',
      },
      `purchase-example-product-${index}`,
      now,
    )
    await purchases.purchase(
      actor,
      SUWON,
      exampleMember.id,
      { ...input, productId: exampleProduct.targetId, expectedToday: today, actualPaidDate: today },
      `purchase-example-save-${index}`,
      now,
    )
    assert.equal(
      (await queries.find(actor, SUWON, exampleMember.id, today, now))?.membership?.endDate,
      end,
    )
  }
  const calendarMember = await registration.register(
    actor,
    SUWON,
    registrationFixture('purchase-calendar-member'),
    'purchase-calendar-member',
    NOW,
  )
  await purchases.purchase(
    actor,
    SUWON,
    calendarMember.id,
    {
      ...input,
      productVersion: currentProductVersion,
      expectedToday: '2026-10-01',
      actualPaidDate: '2026-10-01',
    },
    'purchase-calendar-first',
    '2026-10-01T00:00:00.000Z',
  )
  const october = await queries.find(actor, SUWON, calendarMember.id, '2026-10-31', NOW)
  assert(october?.membership)
  assert.equal(october.membership.endDate, '2026-10-31')
  const octoberRecord: PurchaseInput = {
    ...input,
    productVersion: currentProductVersion,
    memberVersion: october.version,
    periodId: october.membership.id,
    periodVersion: october.currentPeriodVersion ?? null,
    expectedToday: '2026-10-31',
    actualPaidDate: '2026-10-31',
  }
  await assert.rejects(
    () =>
      purchases.purchase(
        actor,
        SUWON,
        calendarMember.id,
        octoberRecord,
        'purchase-calendar-final-day',
        '2026-10-31T00:00:00.000Z',
      ),
    (error: unknown) =>
      error instanceof AuthError && error.code === 'MEMBERSHIP_ADVANCE_PURCHASE_BLOCKED',
  )
  await purchases.purchase(
    actor,
    SUWON,
    calendarMember.id,
    {
      ...octoberRecord,
      expectedToday: '2026-11-01',
      actualPaidDate: '2026-11-01',
    },
    'purchase-calendar-next-month',
    '2026-11-01T00:00:00.000Z',
  )
  const november = await queries.find(actor, SUWON, calendarMember.id, '2026-11-01', NOW)
  assert(november?.membership)
  assert.notEqual(november.membership.id, october.membership.id)
  assert.equal(november.membership.startDate, '2026-11-01')
  assert.equal(november.membership.endDate, '2026-11-30')
  const calendarHistory = await historyStore.read(actor, SUWON, calendarMember.id, 1, NOW)
  assert(calendarHistory)
  assert(
    calendarHistory.purchases.some(
      (purchase) =>
        purchase.calculatedStartDate === '2026-11-01' &&
        purchase.calculatedEndDate === '2026-11-30',
    ),
  )
  await purchases.purchase(
    actor,
    SUWON,
    calendarMember.id,
    {
      ...input,
      productVersion: currentProductVersion,
      memberVersion: november.version,
      periodId: november.membership.id,
      periodVersion: november.currentPeriodVersion ?? null,
      expectedToday: '2026-12-01',
      actualPaidDate: '2026-12-01',
    },
    'purchase-calendar-next',
    '2026-12-01T00:00:00.000Z',
  )
  const decemberHistory = await historyStore.read(actor, SUWON, calendarMember.id, 1, NOW)
  assert(
    decemberHistory?.purchases.some(
      (purchase) =>
        purchase.calculatedStartDate === '2026-12-01' &&
        purchase.calculatedEndDate === '2026-12-31',
    ),
  )
  const expiredMember = await registration.register(
    actor,
    SUWON,
    registrationFixture('purchase-expiry-member'),
    'purchase-expiry-member',
    '2026-09-04T00:00:00.000Z',
  )
  await purchases.purchase(
    actor,
    SUWON,
    expiredMember.id,
    {
      ...input,
      productVersion: currentProductVersion,
      expectedToday: '2026-09-04',
      actualPaidDate: '2026-09-04',
    },
    'purchase-expiry-original',
    '2026-09-04T00:00:00.000Z',
  )
  const beforeExpiry = await queries.find(actor, SUWON, expiredMember.id, '2026-10-04', NOW)
  assert(beforeExpiry?.membership)
  const priorPeriod = { ...beforeExpiry.membership }
  const beforeMidnight = await counts()
  await assert.rejects(
    () =>
      purchases.purchase(
        actor,
        SUWON,
        expiredMember.id,
        {
          ...input,
          productVersion: currentProductVersion,
          memberVersion: beforeExpiry.version,
          periodId: priorPeriod.id,
          periodVersion: beforeExpiry.currentPeriodVersion ?? null,
          expectedToday: '2026-10-03',
        },
        'purchase-midnight-stale',
        '2026-10-03T15:00:00.000Z',
      ),
    (error: unknown) => error instanceof AuthError && error.status === 409,
  )
  assert.deepEqual(await counts(), beforeMidnight)
  await purchases.purchase(
    actor,
    SUWON,
    expiredMember.id,
    {
      ...input,
      productVersion: currentProductVersion,
      memberVersion: beforeExpiry.version,
      periodId: priorPeriod.id,
      periodVersion: beforeExpiry.currentPeriodVersion ?? null,
      expectedToday: '2026-10-04',
      actualPaidDate: '2026-10-04',
    },
    'purchase-expiry-renew',
    '2026-10-03T15:00:00.000Z',
  )
  const renewed = await queries.find(actor, SUWON, expiredMember.id, '2026-10-04', NOW)
  assert(renewed?.membership)
  assert.notEqual(renewed.membership.id, priorPeriod.id)
  assert.equal(renewed.membership.startDate, '2026-10-04')
  assert.equal(renewed.membership.endDate, '2026-11-03')
  const history = await historyStore.read(actor, SUWON, expiredMember.id, 1, NOW)
  assert.equal(history?.periods.length, 2)
  assert(
    history?.periods.some(
      (period) =>
        period.id === priorPeriod.id &&
        period.startDate === priorPeriod.startDate &&
        period.endDate === priorPeriod.endDate,
    ),
  )
  await database
    .prepare('UPDATE admin_sessions SET expires_at = ? WHERE credential_hash = ?')
    .bind(expiry.expiry, await credentialHash(actor.credential))
    .run()
  const headers = {
    Origin: ORIGIN,
    'X-Bjj-Request': '1',
    Cookie: `bjj_admin=${actor.credential}`,
    'X-Bjj-Admin-Version': String(actor.version),
    'X-CSRF-Token': await sessionCsrf(actor.credential),
    'Content-Type': 'application/json',
    'Idempotency-Key': 'purchase-http-retry-key',
  }
  const environment = {
    APP_ENV: 'test',
    AUTH_ENABLED: 'true',
    AUTH_ORIGIN: ORIGIN,
    GOOGLE_CLIENT_ID: 'synthetic-local-client',
    DB: database,
  }
  const dependencies = { now: () => new Date(NOW) }
  const httpMember = await registration.register(
    actor,
    SUWON,
    registrationFixture('purchase-http-member'),
    'purchase-http-member',
    NOW,
  )
  const httpInput = { ...input, productVersion: currentProductVersion }
  const positiveRequest = () =>
    new Request(`${ORIGIN}/api/admin/dojos/${SUWON}/members/${httpMember.id}/purchases`, {
      method: 'POST',
      headers,
      body: JSON.stringify(httpInput),
    })
  const httpSaved = await memberManagementResponse(positiveRequest(), environment, dependencies)
  assert.equal(httpSaved.status, 200)
  assert.equal(httpSaved.headers.get('Cache-Control'), 'no-store')
  assert.deepEqual(await httpSaved.json(), { branchId: SUWON, targetId: httpMember.id, version: 2 })
  const afterHttp = await counts()
  assert.equal(
    (await memberManagementResponse(positiveRequest(), environment, dependencies)).status,
    200,
  )
  assert.deepEqual(await counts(), afterHttp)
  const beforeRetiredAmount = await readDatabaseSnapshot(database)
  const retiredAmount = await memberManagementResponse(
    new Request(`${ORIGIN}/api/admin/dojos/${SUWON}/members/${httpMember.id}/purchases`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ ...httpInput, amount: 90000 }),
    }),
    environment,
    dependencies,
  )
  assert.equal(retiredAmount.status, 422)
  const retiredAmountBody: unknown = await retiredAmount.json()
  assert(isRecord(retiredAmountBody) && retiredAmountBody.code === 'REQUEST_CONTRACT_CHANGED')
  assert.deepEqual(await readDatabaseSnapshot(database), beforeRetiredAmount)
  for (const [override, status] of [
    [{ Origin: 'https://foreign.invalid' }, 403],
    [{ 'X-CSRF-Token': '' }, 403],
    [{ Cookie: '' }, 401],
  ] as const) {
    assert.equal(
      (
        await memberManagementResponse(
          new Request(`${ORIGIN}/api/admin/dojos/${SUWON}/members/${member.id}/purchases`, {
            method: 'POST',
            headers: { ...headers, ...override },
            body: JSON.stringify(input),
          }),
          environment,
          dependencies,
        )
      ).status,
      status,
    )
  }
  assert.equal(
    (
      await memberManagementResponse(
        new Request(`${ORIGIN}/api/admin/dojos/${SUWON}/members/${member.id}/purchases`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ ...input, endDate: '2026-02-30' }),
        }),
        environment,
        dependencies,
      )
    ).status,
    400,
  )
}

/** 실제 격리 D1에서 환불 원자성·재시도·현재 기간 경계와 원문 보존을 검증한다. */
async function verifyMembershipRefunds(database: D1Database, actor: MemberActor) {
  const product = await createProductStore(database).create(
    actor,
    SUWON,
    {
      name: '가상 환불 검증 상품',
      durationMonths: 1,
      isActive: true,
      salesTerms: '환불 원문 보존',
    },
    'refund-product-key',
    NOW,
  )
  const queries = createMemberQueryStore(database)
  const store = createMembershipRefundStore(database)
  const purchases = createMembershipPurchaseStore(database, 'request')
  const createTarget = async (suffix: string) => {
    const member = await createMemberRegistrationStore(database).register(
      actor,
      SUWON,
      registrationFixture(`refund-member-${suffix}`),
      `refund-member-${suffix}`,
      NOW,
    )
    await purchases.purchase(
      actor,
      SUWON,
      member.id,
      {
        productId: product.targetId,
        productVersion: 1,
        memberVersion: 1,
        periodId: null,
        periodVersion: null,
        method: 'cash',
        note: '환불 후 보존 메모',
        expectedToday: '2026-10-07',
        actualPaidDate: '2026-10-07',
        termsConfirmed: true,
      },
      `refund-purchase-${suffix}`,
      NOW,
    )
    const profile = await queries.find(actor, SUWON, member.id, '2026-10-07', NOW)
    assert(profile?.membership)
    const input: MembershipRefund = {
      memberVersion: profile.version,
      periodId: profile.membership.id,
      periodVersion: profile.currentPeriodVersion ?? 0,
      refundDate: '2026-10-07',
      reason: '가상 환불 원문 검증',
    }
    return { member, profile, input }
  }
  const counts = async () =>
    (
      await database.batch<{ total: number }>(
        [
          'members',
          'membership_periods',
          'membership_purchases',
          'payments',
          'membership_refunds',
          'membership_period_changes',
          'audit_logs',
          'idempotency_requests',
        ].map((table) => database.prepare(`SELECT count(*) AS total FROM ${table}`)),
      )
    ).map((result) => result.results[0]?.total)
  const target = await createTarget('original')
  const archivedId = crypto.randomUUID()
  await database
    .prepare(
      "INSERT INTO membership_periods (id, dojo_id, member_id, start_date, end_date, created_at, updated_at) VALUES (?, ?, ?, '2026-07-01', '2026-07-31', ?, ?)",
    )
    .bind(archivedId, SUWON, target.member.id, NOW, NOW)
    .run()
  await database
    .prepare(
      "INSERT INTO attendances (id, dojo_id, member_id, attendance_date, checked_in_at, source, created_by_admin_id, reason, created_at) VALUES (?, ?, ?, '2026-10-07', ?, 'admin', ?, '보존할 가상 출석', ?)",
    )
    .bind(crypto.randomUUID(), SUWON, target.member.id, NOW, actor.adminId, NOW)
    .run()
  await database
    .prepare(
      "INSERT INTO membership_pauses (id, dojo_id, member_id, period_id, requested_start_date, requested_end_date, actual_start_date, actual_end_date, granted_days, created_by_admin_id, created_at) VALUES (?, ?, ?, ?, '2026-10-08', '2026-10-09', '2026-10-08', '2026-10-09', 2, ?, ?)",
    )
    .bind(crypto.randomUUID(), SUWON, target.member.id, target.input.periodId, actor.adminId, NOW)
    .run()
  const immutable = async () =>
    (
      await database.batch<Record<string, unknown>>([
        ...['membership_purchases', 'payments', 'membership_pauses', 'attendances'].map((table) =>
          database
            .prepare(`SELECT * FROM ${table} WHERE dojo_id = ? AND member_id = ? ORDER BY id`)
            .bind(SUWON, target.member.id),
        ),
        database.prepare('SELECT * FROM membership_periods WHERE id = ?').bind(archivedId),
      ])
    ).map((result) => result.results)
  const before = await immutable()
  const receipt = await store.refund(
    actor,
    SUWON,
    target.member.id,
    target.input,
    'refund-original-key',
    NOW,
  )
  const stopped = await queries.find(actor, SUWON, target.member.id, '2026-10-07', NOW)
  assert(stopped?.membership)
  assert.equal(stopped.membership.status, 'refunded')
  assert.equal(stopped.status, 'refunded')
  assert.deepEqual(evaluateAttendanceMembership(stopped.membership, '2026-10-07'), {
    allowed: false,
    status: 'refunded',
    code: 'MEMBERSHIP_REFUNDED',
  })
  const kiosk = (
    await createD1PreviewReader(database).kioskMembers(SUWON, '5678', '2026-10-07')
  ).find((candidate) => candidate.id === target.member.id)
  assert.equal(kiosk?.membership?.status, 'refunded')
  assert(!JSON.stringify(kiosk).includes('73000'))
  assert(!JSON.stringify(kiosk).includes(target.input.reason))
  assert(!JSON.stringify(kiosk).includes('환불 후 보존 메모'))
  assert.equal(stopped.membership.startDate, target.profile.membership?.startDate)
  assert.equal(stopped.membership.endDate, target.profile.membership?.endDate)
  assert.equal(stopped.phone, target.profile.phone)
  assert.equal(stopped.withdrawnAt, target.profile.withdrawnAt)
  assert.deepEqual(await immutable(), before)
  const history = await createMemberHistoryStore(database).read(
    actor,
    SUWON,
    target.member.id,
    1,
    NOW,
  )
  assert(!Object.hasOwn(history?.refunds[0] ?? {}, 'amount'))
  assert.equal(history?.refunds[0]?.reason, target.input.reason)
  assert.equal(history?.refunds[0]?.recordedById, actor.adminId)
  assert(
    history?.changes.some(
      (change) =>
        change.kind === 'refund' &&
        change.beforeStatus === 'active' &&
        change.afterStatus === 'refunded' &&
        change.daysDelta === 0,
    ),
  )
  const after = await counts()
  assert.deepEqual(
    await store.refund(actor, SUWON, target.member.id, target.input, 'refund-original-key', NOW),
    receipt,
  )
  assert.deepEqual(await counts(), after)
  const conflict = (error: unknown) => error instanceof AuthError && error.status === 409
  await assert.rejects(
    () =>
      store.refund(
        actor,
        SUWON,
        target.member.id,
        { ...target.input, reason: '다른 사유' },
        'refund-original-key',
        NOW,
      ),
    conflict,
  )
  await assert.rejects(
    () =>
      store.refund(
        actor,
        SUWON,
        target.member.id,
        {
          ...target.input,
          memberVersion: stopped.version,
          periodVersion: stopped.currentPeriodVersion ?? 0,
        },
        'refund-second-key',
        NOW,
      ),
    conflict,
  )
  await database
    .prepare("UPDATE membership_periods SET status = 'active' WHERE id = ?")
    .bind(target.input.periodId)
    .run()
  await assert.rejects(
    () =>
      store.refund(
        actor,
        SUWON,
        target.member.id,
        {
          ...target.input,
          memberVersion: stopped.version,
          periodVersion: stopped.currentPeriodVersion ?? 0,
        },
        'refund-existing-row-key',
        NOW,
      ),
    conflict,
  )
  assert.deepEqual(await counts(), after)
  await database
    .prepare("UPDATE membership_periods SET status = 'refunded' WHERE id = ?")
    .bind(target.input.periodId)
    .run()
  const rollback = await createTarget('rollback')
  const rollbackCounts = await counts()
  for (const [table, event] of [
    ['membership_refunds', 'INSERT'],
    ['membership_period_changes', 'INSERT'],
    ['audit_logs', 'INSERT'],
    ['membership_periods', 'UPDATE'],
    ['members', 'UPDATE'],
  ] as const) {
    await database.exec(
      `CREATE TRIGGER reject_refund_write BEFORE ${event} ON ${table} BEGIN SELECT RAISE(ABORT, 'synthetic refund failure'); END`,
    )
    await assert.rejects(() =>
      store.refund(
        actor,
        SUWON,
        rollback.member.id,
        rollback.input,
        `refund-rollback-${table}`,
        NOW,
      ),
    )
    assert.deepEqual(await counts(), rollbackCounts)
    assert.deepEqual(
      await queries.find(actor, SUWON, rollback.member.id, '2026-10-07', NOW),
      rollback.profile,
    )
    await database.exec('DROP TRIGGER reject_refund_write')
  }
  await assert.rejects(
    () =>
      store.refund(
        actor,
        SUWON,
        target.member.id,
        { ...target.input, periodId: archivedId },
        'refund-archived-key',
        NOW,
      ),
    conflict,
  )
  await assert.rejects(
    () =>
      store.refund(actor, GWANGJU, rollback.member.id, rollback.input, 'refund-foreign-key', NOW),
    (error: unknown) => error instanceof AuthError && error.status === 404,
  )
  await assert.rejects(
    () =>
      store.refund(
        { ...actor, version: actor.version + 1 },
        SUWON,
        target.member.id,
        target.input,
        'refund-original-key',
        NOW,
      ),
    (error: unknown) => error instanceof AuthError && error.status === 403,
  )
  assert.deepEqual(await counts(), rollbackCounts)
  const same = await createTarget('same-key')
  const repeats = await Promise.all(
    Array.from({ length: 5 }, () =>
      store.refund(actor, SUWON, same.member.id, same.input, 'refund-concurrent-same', NOW),
    ),
  )
  assert(repeats.every((result) => JSON.stringify(result) === JSON.stringify(repeats[0])))
  const race = await createTarget('different-key')
  const outcomes = await Promise.allSettled([
    store.refund(actor, SUWON, race.member.id, race.input, 'refund-concurrent-first', NOW),
    store.refund(actor, SUWON, race.member.id, race.input, 'refund-concurrent-second', NOW),
  ])
  assert.equal(outcomes.filter((result) => result.status === 'fulfilled').length, 1)
  for (const result of outcomes) if (result.status === 'rejected') assert(conflict(result.reason))
  const mixed = await createTarget('compensation-race')
  const mixedOutcomes = await Promise.allSettled([
    store.refund(actor, SUWON, mixed.member.id, mixed.input, 'refund-comp-race-key', NOW),
    createMembershipCompensationStore(database, 'request').compensate(
      actor,
      SUWON,
      mixed.member.id,
      {
        memberVersion: mixed.input.memberVersion,
        periodId: mixed.input.periodId,
        periodVersion: mixed.input.periodVersion,
        days: 3,
        reason: '동시 보상',
      },
      'comp-refund-race-key',
      NOW,
    ),
  ])
  assert.equal(mixedOutcomes.filter((result) => result.status === 'fulfilled').length, 1)
  for (const result of mixedOutcomes)
    if (result.status === 'rejected') assert(conflict(result.reason))
  const purchaseRace = await createTarget('purchase-race')
  const purchaseOutcomes = await Promise.allSettled([
    store.refund(
      actor,
      SUWON,
      purchaseRace.member.id,
      purchaseRace.input,
      'refund-purchase-race-key',
      NOW,
    ),
    purchases.purchase(
      actor,
      SUWON,
      purchaseRace.member.id,
      {
        productId: product.targetId,
        productVersion: 1,
        memberVersion: purchaseRace.input.memberVersion,
        periodId: purchaseRace.input.periodId,
        periodVersion: purchaseRace.input.periodVersion,
        method: 'cash',
        note: '경합 구매',
        expectedToday: '2026-10-07',
        actualPaidDate: '2026-10-07',
        termsConfirmed: true,
      },
      'purchase-refund-race-key',
      NOW,
    ),
  ])
  assert.equal(purchaseOutcomes.filter((result) => result.status === 'fulfilled').length, 1)
  for (const result of purchaseOutcomes)
    if (result.status === 'rejected') assert(conflict(result.reason))
  const headers = {
    Origin: ORIGIN,
    'X-Bjj-Request': '1',
    Cookie: `bjj_admin=${actor.credential}`,
    'X-Bjj-Admin-Version': String(actor.version),
    'X-CSRF-Token': await sessionCsrf(actor.credential),
    'Content-Type': 'application/json',
    'Idempotency-Key': 'refund-http-request-key',
  }
  const environment = {
    APP_ENV: 'test',
    AUTH_ENABLED: 'true',
    AUTH_ORIGIN: ORIGIN,
    GOOGLE_CLIENT_ID: 'synthetic-local-client',
    DB: database,
  }
  const request = (overrides: Record<string, string> = {}, payload: unknown = rollback.input) =>
    new Request(`${ORIGIN}/api/admin/dojos/${SUWON}/members/${rollback.member.id}/refunds`, {
      method: 'POST',
      headers: { ...headers, ...overrides },
      body: JSON.stringify(payload),
    })
  for (const [overrides, status] of [
    [{ Origin: 'https://foreign.invalid' }, 403],
    [{ 'X-CSRF-Token': '' }, 403],
    [{ Cookie: '' }, 401],
  ] as const)
    assert.equal(
      (
        await memberManagementResponse(request(overrides), environment, {
          now: () => new Date(NOW),
        })
      ).status,
      status,
    )
  assert.equal(
    (
      await memberManagementResponse(
        request({}, { ...rollback.input, status: 'active' }),
        environment,
        { now: () => new Date(NOW) },
      )
    ).status,
    400,
  )
  const beforeRetiredRefund = await readDatabaseSnapshot(database)
  const retiredRefund = await memberManagementResponse(
    request({}, { ...rollback.input, amount: 73000 }),
    environment,
    { now: () => new Date(NOW) },
  )
  assert.equal(retiredRefund.status, 422)
  const retiredRefundBody: unknown = await retiredRefund.json()
  assert(isRecord(retiredRefundBody) && retiredRefundBody.code === 'REQUEST_CONTRACT_CHANGED')
  assert.deepEqual(await readDatabaseSnapshot(database), beforeRetiredRefund)
  await database.exec(
    "CREATE TRIGGER reject_refund_http BEFORE INSERT ON membership_refunds BEGIN SELECT RAISE(ABORT, 'synthetic HTTP rollback'); END",
  )
  const failedHttpCounts = await counts()
  assert.equal(
    (await memberManagementResponse(request(), environment, { now: () => new Date(NOW) })).status,
    503,
  )
  assert.deepEqual(await counts(), failedHttpCounts)
  await database.exec('DROP TRIGGER reject_refund_http')
  assert.equal(
    (await memberManagementResponse(request(), environment, { now: () => new Date(NOW) })).status,
    200,
  )
  const afterHttp = await counts()
  assert.equal(
    (await memberManagementResponse(request(), environment, { now: () => new Date(NOW) })).status,
    200,
  )
  assert.deepEqual(await counts(), afterHttp)
  const beforeRefundedCompensation = await readDatabaseSnapshot(database)
  await assert.rejects(
    () =>
      createMembershipCompensationStore(database, 'request').compensate(
        actor,
        SUWON,
        target.member.id,
        {
          memberVersion: stopped.version,
          periodId: target.input.periodId,
          periodVersion: stopped.currentPeriodVersion ?? 0,
          days: 2,
          reason: '환불 상태 보존',
        },
        'refund-after-comp-key',
        NOW,
      ),
    (error: unknown) => error instanceof AuthError && error.status === 409,
  )
  assert.deepEqual(await readDatabaseSnapshot(database), beforeRefundedCompensation)
  const compensated = await queries.find(actor, SUWON, target.member.id, '2026-10-07', NOW)
  assert(compensated?.membership)
  assert.equal(compensated.status, 'refunded')
  await purchases.purchase(
    actor,
    SUWON,
    target.member.id,
    {
      productId: product.targetId,
      productVersion: 1,
      memberVersion: compensated.version,
      periodId: compensated.membership.id,
      periodVersion: compensated.currentPeriodVersion ?? null,
      method: 'cash',
      note: '새 이용기간',
      expectedToday: '2026-10-07',
      actualPaidDate: '2026-10-07',
      startDate: '2026-10-08',
      termsConfirmed: true,
    },
    'refund-new-period-key',
    NOW,
  )
  const renewed = await queries.find(actor, SUWON, target.member.id, '2026-10-07', NOW)
  assert(renewed?.membership)
  assert.notEqual(renewed.membership.id, target.input.periodId)
  assert.equal(renewed.membership.startDate, '2026-10-08')
  assert.equal(renewed.status, 'upcoming')
  assert.equal(
    (await queries.find(actor, SUWON, target.member.id, '2026-10-08', NOW))?.status,
    'active',
  )
  const finalCounts = await counts()
  assert.deepEqual(
    await store.refund(actor, SUWON, target.member.id, target.input, 'refund-original-key', NOW),
    receipt,
  )
  assert.deepEqual(await counts(), finalCounts)
  assert.deepEqual(await queries.find(actor, SUWON, target.member.id, '2026-10-07', NOW), renewed)
  const finalOriginals = await immutable()
  for (const [index, records] of before.entries())
    for (const record of records)
      assert(
        finalOriginals[index]?.some((saved) => JSON.stringify(saved) === JSON.stringify(record)),
      )
  const finalHistory = await createMemberHistoryStore(database).read(
    actor,
    SUWON,
    target.member.id,
    1,
    NOW,
  )
  assert.deepEqual(finalHistory?.refunds, history?.refunds)
}

/** 보상은 구매 원문·보관 기간을 유지하며 동시 요청·불명확한 재시도·오류를 원자적으로 처리한다. */
async function verifyMembershipCompensations(database: D1Database, actor: MemberActor) {
  const product = await createProductStore(database).create(
    actor,
    SUWON,
    {
      name: '가상 보상 검증 상품',
      durationMonths: 1,
      isActive: true,
      salesTerms: '보존 약정',
    },
    'compensation-product-key',
    NOW,
  )
  const member = await createMemberRegistrationStore(database).register(
    actor,
    SUWON,
    registrationFixture('compensation-member-key'),
    'compensation-member-key',
    NOW,
  )
  await createMembershipPurchaseStore(database, 'request').purchase(
    actor,
    SUWON,
    member.id,
    {
      productId: product.targetId,
      productVersion: 1,
      memberVersion: 1,
      periodId: null,
      periodVersion: null,
      method: 'cash',
      note: '보존할 결제 메모',
      expectedToday: '2026-10-07',
      actualPaidDate: '2026-10-07',
      termsConfirmed: true,
    },
    'compensation-purchase-key',
    NOW,
  )
  const queries = createMemberQueryStore(database)
  const historyStore = createMemberHistoryStore(database)
  const store = createMembershipCompensationStore(database, 'request')
  const profile = async () => {
    const saved = await queries.find(actor, SUWON, member.id, '2026-10-07', NOW)
    assert(saved?.membership)
    return saved
  }
  const original = await profile()
  assert(original.membership)
  const periodId = original.membership.id
  const archivedId = crypto.randomUUID()
  const reservedPauseId = crypto.randomUUID()
  await database
    .prepare(
      `INSERT INTO membership_periods (id, dojo_id, member_id, start_date, end_date, created_at, updated_at)
    VALUES (?, ?, ?, '2026-07-01', '2026-07-31', ?, ?)`,
    )
    .bind(archivedId, SUWON, member.id, NOW, NOW)
    .run()
  await database
    .prepare(
      `INSERT INTO membership_pauses (id, dojo_id, member_id, period_id, requested_start_date, requested_end_date,
    actual_start_date, actual_end_date, granted_days, created_by_admin_id, created_at) VALUES (?, ?, ?, ?, '2026-10-08', '2026-10-09', '2026-10-08', '2026-10-09', 2, ?, ?)`,
    )
    .bind(reservedPauseId, SUWON, member.id, periodId, actor.adminId, NOW)
    .run()
  await database
    .prepare('UPDATE membership_periods SET end_date = ?, version = version + 1 WHERE id = ?')
    .bind('2026-11-08', periodId)
    .run()
  const immutable = async () =>
    (
      await database.batch<Record<string, unknown>>([
        ...['membership_purchases', 'payments', 'membership_pauses', 'membership_refunds'].map(
          (table) =>
            database
              .prepare(`SELECT * FROM ${table} WHERE dojo_id = ? AND member_id = ? ORDER BY id`)
              .bind(SUWON, member.id),
        ),
        database.prepare('SELECT * FROM membership_periods WHERE id = ?').bind(archivedId),
      ])
    ).map((result) => result.results)
  const counts = async () =>
    (
      await database.batch<{ total: number }>(
        [
          'membership_periods',
          'membership_purchases',
          'payments',
          'membership_period_changes',
          'membership_refunds',
          'audit_logs',
          'idempotency_requests',
        ].map((table) => database.prepare(`SELECT count(*) AS total FROM ${table}`)),
      )
    ).map((result) => result.results[0]?.total)
  const nextInput = async (days = 1): Promise<MembershipCompensation> => {
    const current = await profile()
    assert(current.membership)
    return {
      memberVersion: current.version,
      periodId: current.membership.id,
      periodVersion: current.currentPeriodVersion ?? 0,
      days,
      reason: '가상 과거 보상',
    }
  }
  const reservedBefore = await readDatabaseSnapshot(database)
  await assert.rejects(
    async () =>
      store.compensate(
        actor,
        SUWON,
        member.id,
        await nextInput(),
        'compensation-reserved-denied',
        NOW,
      ),
    (error: unknown) => error instanceof AuthError && error.status === 409,
  )
  assert.deepEqual(await readDatabaseSnapshot(database), reservedBefore)
  await database
    .prepare(
      `UPDATE membership_pauses SET status='cancelled', actual_start_date=NULL, actual_end_date=NULL
    WHERE id=?`,
    )
    .bind(reservedPauseId)
    .run()
  const preserved = await immutable()
  const input = await nextInput(5)
  const first = await store.compensate(
    actor,
    SUWON,
    member.id,
    input,
    'compensation-first-key',
    NOW,
  )
  const after = await profile()
  assert(after.membership)
  assert.equal(after.membership.id, periodId)
  assert.equal(after.membership.startDate, '2026-10-07')
  assert.equal(after.membership.endDate, '2026-11-13')
  assert.deepEqual(await immutable(), preserved)
  const history = await historyStore.read(actor, SUWON, member.id, 1, NOW)
  assert(
    history?.changes.some(
      (change) =>
        change.kind === 'compensation' &&
        change.beforeEndDate === '2026-11-08' &&
        change.afterEndDate === '2026-11-13' &&
        change.daysDelta === 5 &&
        change.reason === input.reason &&
        change.recordedById === actor.adminId,
    ),
  )
  const beforeRepeat = await counts()
  assert.deepEqual(
    await store.compensate(actor, SUWON, member.id, input, 'compensation-first-key', NOW),
    first,
  )
  assert.deepEqual(await counts(), beforeRepeat)
  await assert.rejects(
    () =>
      store.compensate(
        actor,
        SUWON,
        member.id,
        { ...input, days: 6 },
        'compensation-first-key',
        NOW,
      ),
    (error: unknown) => error instanceof AuthError && error.status === 409,
  )
  await assert.rejects(
    () => store.compensate(actor, SUWON, member.id, input, 'compensation-stale-key', NOW),
    (error: unknown) => error instanceof AuthError && error.status === 409,
  )
  assert.deepEqual(await counts(), beforeRepeat)
  const raceInput = await nextInput()
  const races = await Promise.allSettled(
    [1, 2].map((index) =>
      store.compensate(actor, SUWON, member.id, raceInput, `compensation-race-${index}`, NOW),
    ),
  )
  assert.equal(races.filter((result) => result.status === 'fulfilled').length, 1)
  for (const result of races)
    if (result.status === 'rejected')
      assert(result.reason instanceof AuthError && result.reason.status === 409)
  const sameInput = await nextInput()
  const receipts = await Promise.all(
    Array.from({ length: 5 }, () =>
      store.compensate(actor, SUWON, member.id, sameInput, 'compensation-same-key', NOW),
    ),
  )
  assert(receipts.every((receipt) => receipt.version === receipts[0].version))
  const beforeRollback = await counts()
  const beforeProfile = await profile()
  const rollbackInput = await nextInput()
  for (const table of ['membership_period_changes', 'audit_logs']) {
    await database.exec(
      `CREATE TRIGGER reject_compensation_write BEFORE INSERT ON ${table} BEGIN SELECT RAISE(ABORT, 'synthetic compensation failure'); END`,
    )
    await assert.rejects(() =>
      store.compensate(
        actor,
        SUWON,
        member.id,
        rollbackInput,
        `compensation-rollback-${table}`,
        NOW,
      ),
    )
    assert.deepEqual(await counts(), beforeRollback)
    assert.deepEqual(await profile(), beforeProfile)
    await database.exec('DROP TRIGGER reject_compensation_write')
  }
  await assert.rejects(
    () =>
      store.compensate(
        actor,
        SUWON,
        member.id,
        { ...rollbackInput, periodId: archivedId, periodVersion: 1 },
        'compensation-archived-key',
        NOW,
      ),
    (error: unknown) => error instanceof AuthError && error.status === 409,
  )
  await assert.rejects(
    () =>
      store.compensate(actor, GWANGJU, member.id, rollbackInput, 'compensation-foreign-key', NOW),
    (error: unknown) => error instanceof AuthError && error.status === 404,
  )
  await assert.rejects(
    () =>
      store.compensate(
        { ...actor, version: actor.version + 1 },
        SUWON,
        member.id,
        rollbackInput,
        'compensation-revoked-key',
        NOW,
      ),
    (error: unknown) => error instanceof AuthError && error.status === 403,
  )
  assert.deepEqual(await counts(), beforeRollback)
  const headers = {
    Origin: ORIGIN,
    'X-Bjj-Request': '1',
    Cookie: `bjj_admin=${actor.credential}`,
    'X-Bjj-Admin-Version': String(actor.version),
    'X-CSRF-Token': await sessionCsrf(actor.credential),
    'Content-Type': 'application/json',
    'Idempotency-Key': 'compensation-http-key',
  }
  const environment = {
    APP_ENV: 'test',
    AUTH_ENABLED: 'true',
    AUTH_ORIGIN: ORIGIN,
    GOOGLE_CLIENT_ID: 'synthetic-local-client',
    DB: database,
  }
  const request = (overrides: Record<string, string> = {}, payload: unknown = rollbackInput) =>
    new Request(`${ORIGIN}/api/admin/dojos/${SUWON}/members/${member.id}/compensations`, {
      method: 'POST',
      headers: { ...headers, ...overrides },
      body: JSON.stringify(payload),
    })
  for (const [overrides, status] of [
    [{ Origin: 'https://foreign.invalid' }, 403],
    [{ 'X-CSRF-Token': '' }, 403],
    [{ Cookie: '' }, 401],
  ] as const)
    assert.equal(
      (
        await memberManagementResponse(request(overrides), environment, {
          now: () => new Date(NOW),
        })
      ).status,
      status,
    )
  assert.equal(
    (
      await memberManagementResponse(
        request({}, { ...rollbackInput, endDate: '2099-12-31' }),
        environment,
        { now: () => new Date(NOW) },
      )
    ).status,
    400,
  )
  const beforeRetiredRequest = await counts()
  assert.equal(
    (await memberManagementResponse(request(), environment, { now: () => new Date(NOW) })).status,
    409,
  )
  assert.deepEqual(await counts(), beforeRetiredRequest)
  await store.compensate(actor, SUWON, member.id, rollbackInput, headers['Idempotency-Key'], NOW)
  const afterHttp = await counts()
  assert.equal(
    (await memberManagementResponse(request(), environment, { now: () => new Date(NOW) })).status,
    200,
  )
  assert.deepEqual(await counts(), afterHttp)
  await database
    .prepare(
      "UPDATE membership_periods SET status = 'refunded', version = version + 1 WHERE id = ?",
    )
    .bind(periodId)
    .run()
  const refundInput = await nextInput()
  const beforeRefundedCompensation = await readDatabaseSnapshot(database)
  await assert.rejects(
    () => store.compensate(actor, SUWON, member.id, refundInput, 'compensation-refunded-key', NOW),
    (error: unknown) => error instanceof AuthError && error.status === 409,
  )
  assert.deepEqual(await readDatabaseSnapshot(database), beforeRefundedCompensation)
  const refunded = await profile()
  assert(refunded.membership)
  assert.equal(refunded.membership.status, 'refunded')
  assert.equal(refunded.status, 'refunded')
  assert.deepEqual(await immutable(), preserved)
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
  await assert.rejects(
    () => store.register(actor, SUWON, INPUT, 'registration-duplicate-member', NOW),
    (error: unknown) =>
      error instanceof AuthError && error.status === 409 && error.code === 'DUPLICATE_MEMBER',
  )
  assert.deepEqual(await registrationCounts(database), beforeRetry)
  const queries = createMemberQueryStore(database)
  const expired = await queries.find(
    actor,
    SUWON,
    'fixture-suwon-expired',
    INPUT.registeredDate,
    NOW,
  )
  assert(expired?.status === 'expired')
  await assert.rejects(
    () =>
      store.register(
        actor,
        SUWON,
        { ...INPUT, name: expired.name, phone: expired.phone },
        'registration-expired-duplicate',
        NOW,
      ),
    (error: unknown) => error instanceof AuthError && error.code === 'DUPLICATE_MEMBER',
  )
  const concurrent = await Promise.all(
    Array.from({ length: 5 }, () =>
      store.register(
        actor,
        SUWON,
        registrationFixture('같은 요청'),
        'registration-concurrent-key',
        NOW,
      ),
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
  const raceInput = { ...INPUT, name: '가상  공유 회원', phone: '010-7777-1357' }
  const variant = { ...raceInput, name: '가상 공유 회원'.normalize('NFD'), phone: '01077771357' }
  const secondRequest = await createAdminAccountStore(database).requestApproval(
    {
      sub: 'synthetic-duplicate-race-admin',
      email: 'duplicate-race@example.invalid',
      name: '중복 경합 가상 관리자',
    },
    NOW,
  )
  const secondAdmin = await createAdminManagementStore(database).approve(
    actor,
    { requestId: secondRequest, role: 'branch_admin', dojoIds: [SUWON] },
    NOW,
  )
  const secondSession = await createAdminSessionStore(database).issue(secondAdmin.id, NOW)
  const secondActor = {
    adminId: secondAdmin.id,
    credential: secondSession.credential,
    version: secondAdmin.version,
  }
  const beforeRace = await registrationCounts(database)
  const results = await Promise.allSettled([
    store.register(actor, SUWON, raceInput, 'duplicate-race-first', NOW),
    store.register(secondActor, SUWON, variant, 'duplicate-race-second', NOW),
  ])
  const duplicates = results.filter((result) => result.status === 'rejected')
  assert.equal(duplicates.length, 1)
  const duplicate: unknown = duplicates[0]?.reason
  assert(duplicate instanceof AuthError && duplicate.code === 'DUPLICATE_MEMBER')
  assert.deepEqual(
    await registrationCounts(database),
    beforeRace.map((count) => (count ?? 0) + 1),
  )
  const winner = results.find((result) => result.status === 'fulfilled')?.value
  assert(winner)
  assert([raceInput.name, variant.name].includes(winner.name))
  const differentBranch = await store.register(
    actor,
    GWANGJU,
    raceInput,
    'duplicate-other-dojo',
    NOW,
  )
  assert.notEqual(differentBranch.id, winner.id)
  const [withdrawal, attemptedRejoin] = await Promise.allSettled([
    createMemberChangeStore(database).withdraw(
      actor,
      SUWON,
      winner.id,
      { version: 1 },
      'duplicate-withdraw-member',
      NOW,
    ),
    store.register(secondActor, SUWON, variant, 'duplicate-member-rejoin', NOW),
  ])
  assert.equal(withdrawal.status, 'fulfilled')
  if (attemptedRejoin.status === 'rejected') {
    const error: unknown = attemptedRejoin.reason
    assert(error instanceof AuthError && error.code === 'DUPLICATE_MEMBER')
  }
  const rejoined = await store.register(secondActor, SUWON, variant, 'duplicate-member-rejoin', NOW)
  assert.notEqual(rejoined.id, winner.id)
  if (attemptedRejoin.status === 'fulfilled') assert.deepEqual(rejoined, attemptedRejoin.value)
  const archived = await database
    .prepare('SELECT withdrawn_at AS withdrawnAt FROM members WHERE id = ?')
    .bind(winner.id)
    .first<{ withdrawnAt: string }>()
  assert.equal(archived?.withdrawnAt, NOW)
  const originalRaceReceipt =
    results[0].status === 'fulfilled'
      ? await store.register(actor, SUWON, raceInput, 'duplicate-race-first', NOW)
      : await store.register(secondActor, SUWON, variant, 'duplicate-race-second', NOW)
  assert.deepEqual(originalRaceReceipt, winner)
  await assert.rejects(
    () => store.register(actor, SUWON, raceInput, 'duplicate-active-and-withdrawn', NOW),
    (error: unknown) => error instanceof AuthError && error.code === 'DUPLICATE_MEMBER',
  )
  await createMemberChangeStore(database).withdraw(
    actor,
    SUWON,
    rejoined.id,
    { version: 1 },
    'duplicate-second-withdrawal',
    NOW,
  )
  const thirdRegistration = await store.register(actor, SUWON, raceInput, 'duplicate-third-id', NOW)
  assert.notEqual(thirdRegistration.id, winner.id)
  assert.notEqual(thirdRegistration.id, rejoined.id)
  const priorMemberCount = await database
    .prepare(
      'SELECT count(*) AS total FROM members WHERE id IN (?, ?) AND withdrawn_at IS NOT NULL',
    )
    .bind(winner.id, rejoined.id)
    .first<{ total: number }>()
  assert.equal(priorMemberCount?.total, 2)
  const sharedInputs = Array.from({ length: 6 }, (_, index) => ({
    ...registrationFixture(`가족 ${index}`),
    phone: '01077771359',
  }))
  const sharedKeys = sharedInputs.map((_, index) => `same-phone-family-${index}`)
  const beforeSharedRace = await registrationCounts(database)
  const sharedRace = await Promise.allSettled(
    sharedInputs.map((input, index) => store.register(actor, SUWON, input, sharedKeys[index], NOW)),
  )
  const sharedSuccesses = sharedRace.filter((result) => result.status === 'fulfilled').length
  assert.deepEqual(
    await registrationCounts(database),
    beforeSharedRace.map((count) => (count ?? 0) + sharedSuccesses),
  )
  for (const [index, result] of sharedRace.entries()) {
    if (result.status === 'fulfilled') continue
    const error: unknown = result.reason
    assert(error instanceof AuthError && error.code === 'MEMBER_REGISTRATION_BUSY')
    await store.register(actor, SUWON, sharedInputs[index], sharedKeys[index], NOW)
  }
  assert.deepEqual(
    await registrationCounts(database),
    beforeSharedRace.map((count) => (count ?? 0) + sharedInputs.length),
  )
  await verifyRegistrationContention(database, actor)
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
  await assert.rejects(() =>
    store.register(
      actor,
      SUWON,
      registrationFixture('감사 실패'),
      'registration-rollback-key',
      NOW,
    ),
  )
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
  const apiInput = registrationFixture('HTTP 등록')
  const apiRequest = (headers: Record<string, string> = {}, body: unknown = apiInput) =>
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
  const beforeDuplicate = await registrationCounts(database)
  const duplicateResponse = await memberManagementResponse(
    apiRequest({ 'Idempotency-Key': 'registration-http-duplicate' }),
    configuration,
    dependencies,
  )
  assert.equal(duplicateResponse.status, 409)
  const duplicateBody: unknown = await duplicateResponse.json()
  assert(isRecord(duplicateBody) && duplicateBody.code === 'DUPLICATE_MEMBER')
  assert.deepEqual(Object.keys(duplicateBody).sort(), ['code', 'message'])
  assert.deepEqual(await registrationCounts(database), beforeDuplicate)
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
  await verifyMemberPhoneValidation(database, actor)
  await verifyMemberEditDuplicates(database, actor)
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
  await verifyMembershipSchedules(database, actor)
  await verifyMembershipPurchases(database, actor)
  await verifyTypedMembershipPurchases(database, actor)
  await verifyWithdrawnMembership(database, actor)
  await verifyMembershipEligibility(database, actor)
  await verifyPurchaseHistoryBoundaries(database)
  await verifyMembershipCompensations(database, actor)
  await verifyMembershipRefunds(database, actor)
  await verifyMembershipPauses(database, actor)
  await verifyPauseResolutions(database, actor)
  await verifyPauseIntegration(database, actor)
  await verifyKioskDevices(database, actor)
  await verifyDeviceCredentials(database, actor)
  await verifyDeviceBoundaries(database, actor)
  await verifyKioskLookups(database, actor)
  await verifyKioskSelections(database, actor)
  await verifyKioskPrivacy(database, actor)
  await verifyAttendanceEligibility(database, actor)
  await verifyAttendanceStorage(database, actor)
  await verifyAttendanceConcurrency(database, actor)
  await verifyTypedAttendance(database, actor)
  await verifyAdminAttendanceQueries(database, actor)
  await verifyAdminAttendanceWrites(database, actor)
  await verifyAdminAttendanceBoundaries(database, actor)
  await verifyAdminAttendanceHttp(database, actor)
  await verifyAttendanceRangeMeasurements(database, actor, '2026-10-07', NOW)
  await verifyAdminDashboardQueries(database, actor)
  await verifyAdminDashboardMutations(database, actor)
  await verifyAdminDashboardHttp(database, actor)
  await verifyDeviceRuntime(CONFIG, stateRoot, actor, database)
  await verifyOperationalWorkflow(database, actor)

  await verifyPersistentDevice(database, actor)

  await verifyMemberHistoryBoundaries(database, actor)
  // 날짜 경계에 합성한 출석과 휴회는 기존 지점별 출석 집계 검증 이후에 추가한다.
  await verifyMembershipBoundaries(database, actor)
  await verifyRefundPauseResolutions(database, actor)
  await verifyExpiredMembershipPurchases(database, actor)
  const sessionEnds = await verifySessionEnds(database, actor)
  const cancelledPurchaseMemberId = await verifyPurchaseCancellation(database, actor)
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
  await store.register(
    branchActor,
    SUWON,
    registrationFixture('지점 권한'),
    'registration-branch-key',
    NOW,
  )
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
  const deviceRecords = await database
    .prepare('SELECT * FROM kiosk_devices ORDER BY id')
    .all<Record<string, unknown>>()
  return {
    memberId: original.id,
    adminId,
    deviceRecords: deviceRecords.results,
    cancelledPurchaseMemberId,
    sessionEnds,
  }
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
  let saved: Awaited<ReturnType<typeof verifyRegistration>>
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
    assert.deepEqual(
      (
        await reconnected.env.DB.prepare('SELECT * FROM kiosk_devices ORDER BY id').all<
          Record<string, unknown>
        >()
      ).results,
      saved.deviceRecords,
    )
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
      NOW,
    )
    assert(
      products.products.some(
        (product) =>
          product.name === '가상 3개월 변경 상품' && !product.isActive && product.version === 2,
      ),
    )
    const financialRows = await reconnected.env.DB.prepare(
      "SELECT member_id AS memberId, period_id AS periodId FROM membership_refunds WHERE reason = '가상 환불 원문 검증' ORDER BY id",
    ).all<{ memberId: string; periodId: string }>()
    assert(financialRows.results.length >= 4)
    const authorized = { adminId: saved.adminId, credential: renewed.credential, version: 2 }
    for (const { memberId, event } of saved.sessionEnds) {
      const history = await createMemberHistoryStore(reconnected.env.DB).read(
        authorized,
        SUWON,
        memberId,
        1,
        NOW,
      )
      assert.deepEqual(history?.sessionEnds, [event])
    }
    const cancelledHistory = await createMemberHistoryStore(reconnected.env.DB).read(
      authorized,
      SUWON,
      saved.cancelledPurchaseMemberId,
      1,
      NOW,
    )
    assert.equal(cancelledHistory?.purchases[0].cancellation?.reason, '상품 문의 중 잘못 저장함')
    assert.equal(cancelledHistory?.payments[0].purchaseId, cancelledHistory?.purchases[0].id)
    const cancelledMember = await createMemberQueryStore(reconnected.env.DB).find(
      authorized,
      SUWON,
      saved.cancelledPurchaseMemberId,
      INPUT.registeredDate,
      NOW,
    )
    assert.equal(cancelledMember?.status, 'none')

    for (const row of financialRows.results) {
      const history = await createMemberHistoryStore(reconnected.env.DB).read(
        authorized,
        SUWON,
        row.memberId,
        1,
        NOW,
      )
      assert(
        history?.refunds.some(
          (refund) => refund.periodId === row.periodId && refund.recordedById === saved.adminId,
        ),
      )
      assert(
        history?.changes.some(
          (change) => change.kind === 'refund' && change.afterStatus === 'refunded',
        ),
      )
      assert(history?.payments.some((payment) => payment.note === '환불 후 보존 메모'))
    }
    const resolvedPauses = await reconnected.env.DB.prepare(
      'SELECT member_id AS memberId,id,status,requested_start_date AS requestedStartDate,requested_end_date AS requestedEndDate,resolved_by_admin_id AS resolvedById FROM membership_pauses WHERE registered_purchase_count IS NOT NULL AND resolved_at IS NOT NULL ORDER BY id',
    ).all<{
      memberId: string
      id: string
      status: string
      requestedStartDate: string
      requestedEndDate: string
      resolvedById: string
    }>()
    assert(resolvedPauses.results.length >= 6)
    for (const pause of resolvedPauses.results) {
      const history = await createMemberHistoryStore(reconnected.env.DB).read(
        authorized,
        SUWON,
        pause.memberId,
        1,
        NOW,
      )
      const resolution = history?.pauses.find((entry) => entry.id === pause.id)
      assert(resolution)
      assert.equal(resolution.status, pause.status)
      assert.equal(resolution.requestedStartDate, pause.requestedStartDate)
      assert.equal(resolution.requestedEndDate, pause.requestedEndDate)
      assert.equal(resolution.resolvedById, pause.resolvedById)
      assert.notEqual(resolution.registeredPurchaseCount, null)
      assert(
        history?.changes.some(
          (change) =>
            change.periodId === resolution.periodId &&
            (resolution.refundResolution
              ? change.kind === 'refund'
              : change.kind === 'pause_cancel' || change.kind === 'pause_return'),
        ),
      )
    }
  } finally {
    await reconnected.dispose()
  }
  console.log(
    '격리 D1 회원 등록/수정/탈퇴·상품·구매/수기 결제/기간 조정·보상·환불 기록/중지·달력 명세 9개 저장·동시 버전/멱등 경합·SQL 오류 롤백·현재 권한/CSRF·이력 보존·재연결 영구 저장 검증 통과.',
  )
} finally {
  await rm(stateRoot, { recursive: true, force: true })
}
