import assert from 'node:assert/strict'
import type { D1Database } from '@cloudflare/workers-types'
import { createMemberRegistrationStore, type MemberActor } from '../workers/members/registration.ts'
import { createMemberQueryStore } from '../workers/members/queries.ts'
import { createMemberHistoryStore } from '../workers/members/history.ts'
import { createProductStore } from '../workers/products/store.ts'
import { createMembershipPurchaseStore } from '../workers/memberships/purchases.ts'
import { createMembershipAdjustmentStore } from '../workers/memberships/adjustments.ts'
import { createMembershipPauseStore } from '../workers/memberships/pauses.ts'
import { AuthError } from '../workers/auth/http.ts'
import { sessionCsrf } from '../workers/auth/access.ts'
import { memberManagementResponse } from '../workers/members/router.ts'
import { createD1PreviewReader } from '../workers/preview.ts'
import { evaluateAttendanceMembership } from '../src/domain/membership.ts'
const DOJO = 'rouge-suwon'
const NOW = '2026-10-07T00:00:00.000Z'
const TODAY = '2026-10-07'
const ORIGIN = 'http://localhost:5173'
const conflict = (error: unknown) => error instanceof AuthError && error.status === 409
/** 원래 구매/결제와 독립된 명세 기간을 준비하고 API를 통해 최신 버전 입력을 만든다. */
async function pauseFixtures(database: D1Database, actor: MemberActor) {
  const product = await createProductStore(database).create(
    actor,
    DOJO,
    {
      name: '가상 휴회 상품',
      durationMonths: 1,
      price: 100000,
      isActive: true,
      salesTerms: '보존할 약정',
    },
    'pause-fixture-product-key',
    NOW,
  )
  const queries = createMemberQueryStore(database)
  const createTarget = async (suffix: string) => {
    const member = await createMemberRegistrationStore(database).register(
      actor,
      DOJO,
      { name: '가상 휴회 회원', phone: '01099994321', registeredDate: TODAY, note: '합성 검증' },
      `pause-member-${suffix}`,
      NOW,
    )
    await createMembershipPurchaseStore(database).purchase(
      actor,
      DOJO,
      member.id,
      {
        productId: product.targetId,
        productVersion: 1,
        memberVersion: 1,
        periodId: null,
        periodVersion: null,
        amount: 100000,
        method: 'cash',
        note: '보존할 원결제',
        expectedToday: TODAY,
        termsConfirmed: true,
      },
      `pause-purchase-${suffix}`,
      NOW,
    )
    const profile = async () => {
      const saved = await queries.find(actor, DOJO, member.id, TODAY, NOW)
      assert(saved?.membership)
      return saved
    }
    const first = await profile()
    assert(first.membership)
    await createMembershipAdjustmentStore(database).adjust(
      actor,
      DOJO,
      member.id,
      {
        memberVersion: first.version,
        periodId: first.membership.id,
        periodVersion: first.currentPeriodVersion ?? 0,
        startDate: '2026-10-01',
        endDate: '2026-11-30',
        reason: '독립 명세 기간 준비',
      },
      `pause-period-${suffix}`,
      NOW,
    )
    const input = async (startDate = '2026-11-10', endDate = '2026-11-12') => {
      const saved = await profile()
      assert(saved.membership)
      return {
        memberVersion: saved.version,
        periodId: saved.membership.id,
        periodVersion: saved.currentPeriodVersion ?? 0,
        startDate,
        endDate,
        reason: '',
        expectedToday: TODAY,
      }
    }
    const immutable = async () =>
      (
        await database.batch<Record<string, unknown>>(
          ['membership_purchases', 'payments', 'attendances', 'membership_refunds'].map((table) =>
            database
              .prepare(`SELECT * FROM ${table} WHERE dojo_id=? AND member_id=? ORDER BY id`)
              .bind(DOJO, member.id),
          ),
        )
      ).map((result) => result.results)
    return { member, profile, input, immutable }
  }
  const counts = async () =>
    (
      await database.batch<{ total: number }>(
        [
          'members',
          'membership_periods',
          'membership_pauses',
          'membership_purchases',
          'payments',
          'membership_period_changes',
          'audit_logs',
          'idempotency_requests',
        ].map((table) => database.prepare(`SELECT count(*) AS total FROM ${table}`)),
      )
    ).map((result) => result.results[0]?.total)
  return { createTarget, counts, product }
}
/** 휴회 등록의 명세 날짜·중복/겹침·버전 충돌·원자성·권한과 다음 최소 조회를 검사한다. */
export async function verifyMembershipPauses(database: D1Database, actor: MemberActor) {
  const { createTarget, counts } = await pauseFixtures(database, actor)
  const store = createMembershipPauseStore(database)
  for (const [suffix, start, end, expected, days] of [
    ['seven', '2026-10-28', '2026-11-03', '2026-12-07', 7],
    ['future', '2026-11-10', '2026-11-12', '2026-12-03', 3],
  ] as const) {
    const target = await createTarget(suffix)
    const input = await target.input(start, end)
    const originals = await target.immutable()
    const receipt = await store.register(
      actor,
      DOJO,
      target.member.id,
      input,
      `pause-first-${suffix}-key`,
      NOW,
    )
    const saved = await target.profile()
    assert.equal(saved.membership?.endDate, expected)
    assert.equal(saved.membership?.startDate, '2026-10-01')
    assert.equal(saved.status, 'active')
    assert.deepEqual(await target.immutable(), originals)
    const history = await createMemberHistoryStore(database).read(
      actor,
      DOJO,
      target.member.id,
      1,
      NOW,
    )
    assert.equal(history?.pauses[0]?.grantedDays, days)
    assert.equal(history?.pauses[0]?.reason, '')
    assert.equal(history?.pauses[0]?.recordedById, actor.adminId)
    assert(
      history?.changes.some(
        (change) =>
          change.kind === 'pause' &&
          change.beforeEndDate === '2026-11-30' &&
          change.afterEndDate === expected &&
          change.daysDelta === days,
      ),
    )
    const beforeReplay = await counts()
    assert.deepEqual(
      await store.register(actor, DOJO, target.member.id, input, `pause-first-${suffix}-key`, NOW),
      receipt,
    )
    assert.deepEqual(await counts(), beforeReplay)
    await assert.rejects(
      () =>
        store.register(
          actor,
          DOJO,
          target.member.id,
          { ...input, reason: 'changed' },
          `pause-first-${suffix}-key`,
          NOW,
        ),
      conflict,
    )
    await assert.rejects(
      () => store.register(actor, DOJO, target.member.id, input, `pause-stale-${suffix}-key`, NOW),
      conflict,
    )
    const next = await target.input(start, end)
    await assert.rejects(
      () => store.register(actor, DOJO, target.member.id, next, `pause-overlap-${suffix}-key`, NOW),
      conflict,
    )
    const kiosk = (await createD1PreviewReader(database).kioskMembers(DOJO, '4321', start)).find(
      (candidate) => candidate.id === target.member.id,
    )
    assert(kiosk?.membership)
    assert.deepEqual(evaluateAttendanceMembership(kiosk.membership, start), {
      allowed: false,
      status: 'paused',
      code: 'MEMBERSHIP_PAUSED',
    })
    assert(!JSON.stringify(kiosk).includes('보존할 원결제'))
  }
  const race = await createTarget('race')
  const input = await race.input()
  const result = await Promise.allSettled([
    store.register(actor, DOJO, race.member.id, input, 'pause-race-first-key', NOW),
    store.register(actor, DOJO, race.member.id, input, 'pause-race-second-key', NOW),
  ])
  assert.equal(result.filter((entry) => entry.status === 'fulfilled').length, 1)
  for (const entry of result) if (entry.status === 'rejected') assert(conflict(entry.reason))
  const same = await createTarget('same')
  const sameInput = await same.input()
  const repeats = await Promise.all(
    Array.from({ length: 5 }, () =>
      store.register(actor, DOJO, same.member.id, sameInput, 'pause-race-same-key', NOW),
    ),
  )
  assert(repeats.every((entry) => JSON.stringify(entry) === JSON.stringify(repeats[0])))
  const rollback = await createTarget('rollback')
  const rollbackInput = await rollback.input()
  const before = await counts()
  const beforeProfile = await rollback.profile()
  for (const [table, event] of [
    ['membership_pauses', 'INSERT'],
    ['membership_period_changes', 'INSERT'],
    ['audit_logs', 'INSERT'],
    ['membership_periods', 'UPDATE'],
    ['members', 'UPDATE'],
  ] as const) {
    await database.exec(
      `CREATE TRIGGER reject_pause_write BEFORE ${event} ON ${table} BEGIN SELECT RAISE(ABORT,'synthetic pause failure'); END`,
    )
    await assert.rejects(() =>
      store.register(
        actor,
        DOJO,
        rollback.member.id,
        rollbackInput,
        `pause-rollback-${table}`,
        NOW,
      ),
    )
    assert.deepEqual(await counts(), before)
    assert.deepEqual(await rollback.profile(), beforeProfile)
    await database.exec('DROP TRIGGER reject_pause_write')
  }
  await assert.rejects(
    () =>
      store.register(
        actor,
        'rouge-gwangju',
        rollback.member.id,
        rollbackInput,
        'pause-foreign-dojo-key',
        NOW,
      ),
    (error: unknown) => error instanceof AuthError && error.status === 404,
  )
  await assert.rejects(
    () =>
      store.register(
        { ...actor, version: actor.version + 1 },
        DOJO,
        rollback.member.id,
        rollbackInput,
        'pause-old-authority-key',
        NOW,
      ),
    (error: unknown) => error instanceof AuthError && error.status === 403,
  )
  await assert.rejects(
    () =>
      store.register(
        actor,
        DOJO,
        rollback.member.id,
        { ...rollbackInput, expectedToday: '2026-10-06' },
        'pause-midnight-change-key',
        NOW,
      ),
    conflict,
  )
  await assert.rejects(
    () =>
      store.register(
        actor,
        DOJO,
        rollback.member.id,
        { ...rollbackInput, startDate: '2026-12-01', endDate: '2026-12-02' },
        'pause-outside-period-key',
        NOW,
      ),
    conflict,
  )
  const headers = {
    Origin: ORIGIN,
    'X-Bjj-Request': '1',
    Cookie: `bjj_admin=${actor.credential}`,
    'X-Bjj-Admin-Version': String(actor.version),
    'X-CSRF-Token': await sessionCsrf(actor.credential),
    'Content-Type': 'application/json',
    'Idempotency-Key': 'pause-http-request-key',
  }
  const environment = {
    APP_ENV: 'test',
    AUTH_ENABLED: 'true',
    AUTH_ORIGIN: ORIGIN,
    GOOGLE_CLIENT_ID: 'synthetic-local-client',
    DB: database,
  }
  const request = (overrides: Record<string, string> = {}, payload: unknown = rollbackInput) =>
    new Request(`${ORIGIN}/api/admin/dojos/${DOJO}/members/${rollback.member.id}/pauses`, {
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
        request({}, { ...rollbackInput, grantedDays: 99 }),
        environment,
        { now: () => new Date(NOW) },
      )
    ).status,
    400,
  )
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
  console.log(
    '인증 휴회 등록·명세 7/3일·같은 키/동시 겹침·SQL 전체 롤백·권한/CSRF·원문/키오스크 판정 검증 통과.',
  )
}
