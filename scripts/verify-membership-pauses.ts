import { readDatabaseSnapshot } from './database/local-backup.ts'
import { createMembershipRefundStore } from '../workers/memberships/refunds.ts'
import { createMembershipCompensationStore } from '../workers/memberships/compensations.ts'
import { createMemberChangeStore } from '../workers/members/changes.ts'
import { createMembershipPauseResolutionStore } from '../workers/memberships/pause-resolutions.ts'
import { addDays, daysUntil } from '../src/domain/membership.ts'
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
      {
        name: `가상 휴회 회원 ${suffix}`,
        phone: '01099994321',
        registeredDate: TODAY,
        note: '합성 검증',
      },
      `pause-member-${suffix}`,
      NOW,
    )
    await createMembershipPurchaseStore(database, 'request').purchase(
      actor,
      DOJO,
      member.id,
      {
        productId: product.targetId,
        productVersion: 1,
        memberVersion: 1,
        periodId: null,
        periodVersion: null,
        method: 'cash',
        note: '보존할 원결제',
        expectedToday: TODAY,
        actualPaidDate: TODAY,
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
    // 이전 가입일을 가진 회원을 만든다. 공개 API의 시작일 고정은 그대로 검증한다.
    await database
      .prepare('UPDATE membership_periods SET start_date=? WHERE id=?')
      .bind('2026-10-01', first.membership.id)
      .run()
    await database
      .prepare('UPDATE membership_schedules SET start_date=? WHERE period_id=?')
      .bind('2026-10-01', first.membership.id)
      .run()
    await createMembershipAdjustmentStore(database, 'request').adjust(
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
  async function seedRegisteredPause(
    target: Awaited<ReturnType<typeof createTarget>>,
    start: string,
    end: string,
    key: string,
  ) {
    const offset = Math.max(0, daysUntil(TODAY, start))
    const input = await target.input(addDays(start, offset), addDays(end, offset))
    await createMembershipPauseStore(database, 'request').register(
      actor,
      DOJO,
      target.member.id,
      input,
      key,
      NOW,
    )
    if (offset)
      await database
        .prepare(
          `UPDATE membership_pauses SET requested_start_date=?, requested_end_date=?,
        actual_start_date=?, actual_end_date=? WHERE period_id=?`,
        )
        .bind(start, end, start, end, input.periodId)
        .run()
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
  return { createTarget, seedRegisteredPause, counts, product }
}
/** 휴회 등록의 명세 날짜·중복/겹침·버전 충돌·원자성·권한과 다음 최소 조회를 검사한다. */
export async function verifyMembershipPauses(database: D1Database, actor: MemberActor) {
  const { createTarget, counts } = await pauseFixtures(database, actor)
  const store = createMembershipPauseStore(database, 'request')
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

/** 취소·복귀가 현재 종료일에서만 회수하고 원신청·처리자·구매 제한과 재시도를 보존하는지 검사한다. */
export async function verifyPauseResolutions(database: D1Database, actor: MemberActor) {
  const { createTarget, seedRegisteredPause, counts, product } = await pauseFixtures(
    database,
    actor,
  )
  const resolution = createMembershipPauseResolutionStore(database, 'request')
  const historyStore = createMemberHistoryStore(database)
  const prepare = async (suffix: string, start = '2026-11-10', end = '2026-11-12') => {
    const target = await createTarget(`resolve-${suffix}`)
    await seedRegisteredPause(target, start, end, `resolve-register-${suffix}-key`)
    const history = await historyStore.read(actor, DOJO, target.member.id, 1, NOW)
    const pause = history?.pauses[0]
    assert(pause)
    const input = async () => {
      const saved = await target.profile()
      assert(saved.membership)
      return {
        memberVersion: saved.version,
        periodId: saved.membership.id,
        periodVersion: saved.currentPeriodVersion ?? 0,
        expectedToday: TODAY,
        reason: '',
      }
    }
    return { ...target, pause, resolutionInput: input }
  }
  for (const [suffix, start, end, action, recovered, actual] of [
    ['cancel', '2026-11-10', '2026-11-12', 'cancel', 3, null],
    ['return', '2026-10-06', '2026-10-08', 'return', 2, '2026-10-06'],
    ['first-day', '2026-10-07', '2026-10-09', 'return', 3, null],
  ] as const) {
    const target = await prepare(suffix, start, end)
    const originals = await target.immutable()
    const current = await target.profile()
    assert(current.membership)
    const adjustmentInput = {
      memberVersion: current.version,
      periodId: current.membership.id,
      periodVersion: current.currentPeriodVersion ?? 0,
      startDate: current.membership.startDate,
      endDate: '2026-12-10',
      reason: '휴회 이후 독립 직접 연장',
    }
    const adjust = () =>
      createMembershipAdjustmentStore(database, 'request').adjust(
        actor,
        DOJO,
        target.member.id,
        adjustmentInput,
        `resolve-adjust-${suffix}-key`,
        NOW,
      )
    const beforeEndDate = current.membership.endDate
    const before = await readDatabaseSnapshot(database)
    await assert.rejects(adjust, conflict)
    assert.deepEqual(await readDatabaseSnapshot(database), before)
    const input = await target.resolutionInput()
    const receipt = await resolution.resolve(
      actor,
      DOJO,
      target.member.id,
      target.pause.id,
      action,
      input,
      `resolve-first-${suffix}-key`,
      NOW,
    )
    const saved = await target.profile()
    assert.equal(saved.membership?.endDate, addDays(beforeEndDate, -recovered))
    assert.equal(saved.status, 'active')
    assert.deepEqual(await target.immutable(), originals)
    const history = await historyStore.read(actor, DOJO, target.member.id, 1, NOW)
    const pause = history?.pauses[0]
    assert(pause)
    assert.equal(pause.requestedStartDate, start)
    assert.equal(pause.requestedEndDate, end)
    assert.equal(pause.grantedDays, 3)
    assert.equal(pause.recoveredDays, recovered)
    assert.equal(pause.actualStartDate, actual)
    assert.equal(pause.actualEndDate, actual)
    assert.equal(pause.status, action === 'cancel' ? 'cancelled' : 'returned')
    assert.equal(pause.resolvedById, actor.adminId)
    assert.equal(pause.resolvedAt, NOW)
    assert(
      history?.changes.some(
        (change) =>
          change.kind === `pause_${action}` &&
          change.beforeEndDate === beforeEndDate &&
          change.afterEndDate === saved.membership?.endDate &&
          change.daysDelta === -recovered,
      ),
    )
    const after = await counts()
    assert.deepEqual(
      await resolution.resolve(
        actor,
        DOJO,
        target.member.id,
        target.pause.id,
        action,
        input,
        `resolve-first-${suffix}-key`,
        NOW,
      ),
      receipt,
    )
    assert.deepEqual(await counts(), after)
    await assert.rejects(
      () =>
        resolution.resolve(
          actor,
          DOJO,
          target.member.id,
          target.pause.id,
          action,
          { ...input, reason: 'changed' },
          `resolve-first-${suffix}-key`,
          NOW,
        ),
      conflict,
    )
    await assert.rejects(
      async () =>
        resolution.resolve(
          actor,
          DOJO,
          target.member.id,
          target.pause.id,
          action,
          await target.resolutionInput(),
          `resolve-second-${suffix}-key`,
          NOW,
        ),
      conflict,
    )
    const kiosk = (await createD1PreviewReader(database).kioskMembers(DOJO, '4321', TODAY)).find(
      (candidate) => candidate.id === target.member.id,
    )
    assert(kiosk?.membership)
    assert.equal(evaluateAttendanceMembership(kiosk.membership, TODAY).allowed, true)
    await assert.rejects(
      () =>
        createMembershipPurchaseStore(database, 'request').purchase(
          actor,
          DOJO,
          target.member.id,
          {
            productId: product.targetId,
            productVersion: 1,
            memberVersion: saved.version,
            periodId: saved.membership?.id ?? null,
            periodVersion: saved.currentPeriodVersion ?? null,
            method: 'cash',
            note: '처리 이후 구매',
            expectedToday: TODAY,
            actualPaidDate: TODAY,
            termsConfirmed: true,
          },
          `resolve-after-purchase-${suffix}`,
          NOW,
        ),
      { code: 'MEMBERSHIP_ADVANCE_PURCHASE_BLOCKED' },
    )
    const afterPurchase = await target.profile()
    const afterPurchaseCounts = await counts()
    assert.deepEqual(
      await resolution.resolve(
        actor,
        DOJO,
        target.member.id,
        target.pause.id,
        action,
        input,
        `resolve-first-${suffix}-key`,
        NOW,
      ),
      receipt,
    )
    assert.deepEqual(await target.profile(), afterPurchase)
    assert.deepEqual(await counts(), afterPurchaseCounts)
  }
  const blocked = await prepare('purchase')
  const profile = await blocked.profile()
  assert(profile.membership)
  await assert.rejects(
    () =>
      createMembershipPurchaseStore(database, 'request').purchase(
        actor,
        DOJO,
        blocked.member.id,
        {
          productId: product.targetId,
          productVersion: 1,
          memberVersion: profile.version,
          periodId: profile.membership?.id ?? null,
          periodVersion: profile.currentPeriodVersion ?? null,
          method: 'cash',
          note: '동일 시각의 등록 후 구매',
          expectedToday: TODAY,
          actualPaidDate: TODAY,
          termsConfirmed: true as const,
        },
        'resolve-block-purchase-key',
        NOW,
      ),
    (error: unknown) => error instanceof AuthError && error.code === 'MEMBERSHIP_PAUSED',
  )
  // 이전 규칙에서 추가 구매된 휴회 자료의 표식 차이를 합성한다.
  await database
    .prepare('UPDATE membership_pauses SET registered_purchase_count=0 WHERE id=?')
    .bind(blocked.pause.id)
    .run()
  const blockedInput = await blocked.resolutionInput()
  const beforeBlocked = await counts()
  await assert.rejects(
    () =>
      resolution.resolve(
        actor,
        DOJO,
        blocked.member.id,
        blocked.pause.id,
        'cancel',
        blockedInput,
        'resolve-purchase-block-key',
        NOW,
      ),
    conflict,
  )
  const blockedHistory = await historyStore.read(actor, DOJO, blocked.member.id, 1, NOW)
  assert.equal(blockedHistory?.pauses[0]?.registeredPurchaseCount, 0)
  assert.equal(blockedHistory?.pauses[0]?.currentPurchaseCount, 1)
  assert.deepEqual(await counts(), beforeBlocked)
  const ended = await prepare('ended', '2026-10-01', '2026-10-05')
  await assert.rejects(
    async () =>
      resolution.resolve(
        actor,
        DOJO,
        ended.member.id,
        ended.pause.id,
        'return',
        await ended.resolutionInput(),
        'resolve-ended-pause-key',
        NOW,
      ),
    conflict,
  )
  const rollback = await prepare('rollback')
  const input = await rollback.resolutionInput()
  const beforeRollback = await counts()
  const beforeProfile = await rollback.profile()
  const beforeHistory = await historyStore.read(actor, DOJO, rollback.member.id, 1, NOW)
  for (const [table, event] of [
    ['membership_pauses', 'UPDATE'],
    ['membership_period_changes', 'INSERT'],
    ['audit_logs', 'INSERT'],
    ['membership_periods', 'UPDATE'],
    ['members', 'UPDATE'],
  ] as const) {
    await database.exec(
      `CREATE TRIGGER reject_pause_resolution BEFORE ${event} ON ${table} BEGIN SELECT RAISE(ABORT,'synthetic resolution failure'); END`,
    )
    await assert.rejects(() =>
      resolution.resolve(
        actor,
        DOJO,
        rollback.member.id,
        rollback.pause.id,
        'cancel',
        input,
        `resolve-rollback-${table}`,
        NOW,
      ),
    )
    assert.deepEqual(await counts(), beforeRollback)
    assert.deepEqual(await rollback.profile(), beforeProfile)
    assert.deepEqual(
      await historyStore.read(actor, DOJO, rollback.member.id, 1, NOW),
      beforeHistory,
    )
    await database.exec('DROP TRIGGER reject_pause_resolution')
  }
  const race = await prepare('race')
  const raceInput = await race.resolutionInput()
  const outcomes = await Promise.allSettled([
    resolution.resolve(
      actor,
      DOJO,
      race.member.id,
      race.pause.id,
      'cancel',
      raceInput,
      'resolve-race-first-key',
      NOW,
    ),
    resolution.resolve(
      actor,
      DOJO,
      race.member.id,
      race.pause.id,
      'cancel',
      raceInput,
      'resolve-race-second-key',
      NOW,
    ),
  ])
  assert.equal(outcomes.filter((entry) => entry.status === 'fulfilled').length, 1)
  for (const entry of outcomes) if (entry.status === 'rejected') assert(conflict(entry.reason))
  const same = await prepare('same')
  const sameInput = await same.resolutionInput()
  const repeats = await Promise.all(
    Array.from({ length: 5 }, () =>
      resolution.resolve(
        actor,
        DOJO,
        same.member.id,
        same.pause.id,
        'cancel',
        sameInput,
        'resolve-concurrent-same-key',
        NOW,
      ),
    ),
  )
  assert(repeats.every((entry) => JSON.stringify(entry) === JSON.stringify(repeats[0])))
  const headers = {
    Origin: ORIGIN,
    'X-Bjj-Request': '1',
    Cookie: `bjj_admin=${actor.credential}`,
    'X-Bjj-Admin-Version': String(actor.version),
    'X-CSRF-Token': await sessionCsrf(actor.credential),
    'Content-Type': 'application/json',
    'Idempotency-Key': 'resolve-http-request-key',
  }
  const request = new Request(
    `${ORIGIN}/api/admin/dojos/${DOJO}/members/${rollback.member.id}/pauses/${rollback.pause.id}/cancel`,
    { method: 'POST', headers, body: JSON.stringify(input) },
  )
  const response = await memberManagementResponse(
    request,
    {
      APP_ENV: 'test',
      AUTH_ENABLED: 'true',
      AUTH_ORIGIN: ORIGIN,
      GOOGLE_CLIENT_ID: 'synthetic-local-client',
      DB: database,
    },
    { now: () => new Date(NOW) },
  )
  assert.equal(response.status, 200)
  console.log(
    '인증 휴회 취소·서버 오늘 조기 복귀·현재 종료일 회수·같은 시각의 구매 제한·원신청/처리자 보존·재시도/경합·SQL 롤백 검증 통과.',
  )
}

/** 구매·환불·직접 조정과 휴회가 경합해도 하나만 확정되고 보존 기록·현재 권한이 유지되는지 대조한다. */
export async function verifyPauseIntegration(database: D1Database, actor: MemberActor) {
  const { createTarget, seedRegisteredPause, counts, product } = await pauseFixtures(
    database,
    actor,
  )
  const registration = createMembershipPauseStore(database, 'request')
  const resolution = createMembershipPauseResolutionStore(database, 'request')
  const historyStore = createMemberHistoryStore(database)
  const purchaseStore = createMembershipPurchaseStore(database, 'request')
  const prepare = async (suffix: string, start = '2026-11-10', end = '2026-11-12') => {
    const target = await createTarget(`integration-${suffix}`)
    await seedRegisteredPause(target, start, end, `integration-register-${suffix}`)
    const history = await historyStore.read(actor, DOJO, target.member.id, 1, NOW)
    const pause = history?.pauses[0]
    assert(pause)
    const input = async () => {
      const saved = await target.profile()
      assert(saved.membership)
      return {
        memberVersion: saved.version,
        periodId: saved.membership.id,
        periodVersion: saved.currentPeriodVersion ?? 0,
        expectedToday: TODAY,
        reason: '통합 처리 사유',
      }
    }
    return { ...target, pause, resolutionInput: input }
  }
  const purchaseInput = async (target: Awaited<ReturnType<typeof createTarget>>) => {
    const profile = await target.profile()
    assert(profile.membership)
    return {
      productId: product.targetId,
      productVersion: 1,
      memberVersion: profile.version,
      periodId: profile.membership.id,
      periodVersion: profile.currentPeriodVersion ?? null,
      method: 'cash' as const,
      note: '휴회 통합 구매',
      expectedToday: TODAY,
      actualPaidDate: TODAY,
      termsConfirmed: true as const,
    }
  }
  const refundInput = async (target: Awaited<ReturnType<typeof createTarget>>) => {
    const profile = await target.profile()
    assert(profile.membership)
    return {
      memberVersion: profile.version,
      periodId: profile.membership.id,
      periodVersion: profile.currentPeriodVersion ?? 0,
      refundDate: TODAY,
      reason: '휴회 통합 환불',
    }
  }
  const oneCommit = (outcomes: PromiseSettledResult<unknown>[]) => {
    assert.equal(outcomes.filter((entry) => entry.status === 'fulfilled').length, 1)
    for (const entry of outcomes) if (entry.status === 'rejected') assert(conflict(entry.reason))
  }
  const purchaseRace = await prepare('purchase-race')
  const raceInput = await purchaseRace.resolutionInput()
  const purchase = await purchaseInput(purchaseRace)
  oneCommit(
    await Promise.allSettled([
      resolution.resolve(
        actor,
        DOJO,
        purchaseRace.member.id,
        purchaseRace.pause.id,
        'cancel',
        raceInput,
        'integration-cancel-race-key',
        NOW,
      ),
      purchaseStore.purchase(
        actor,
        DOJO,
        purchaseRace.member.id,
        purchase,
        'integration-purchase-race-key',
        NOW,
      ),
    ]),
  )
  const compensationRace = await prepare('compensation-race', '2026-10-06', '2026-10-08')
  const compensationInput = await compensationRace.resolutionInput()
  oneCommit(
    await Promise.allSettled([
      resolution.resolve(
        actor,
        DOJO,
        compensationRace.member.id,
        compensationRace.pause.id,
        'return',
        compensationInput,
        'integration-return-race-key',
        NOW,
      ),
      createMembershipCompensationStore(database, 'request').compensate(
        actor,
        DOJO,
        compensationRace.member.id,
        {
          memberVersion: compensationInput.memberVersion,
          periodId: compensationInput.periodId,
          periodVersion: compensationInput.periodVersion,
          days: 5,
          reason: '동시 보상',
        },
        'integration-compensation-race',
        NOW,
      ),
    ]),
  )
  const adjustRace = await prepare('adjustment-race', '2026-10-06', '2026-10-08')
  const adjustInput = await adjustRace.resolutionInput()
  const adjustProfile = await adjustRace.profile()
  assert(adjustProfile.membership)
  oneCommit(
    await Promise.allSettled([
      resolution.resolve(
        actor,
        DOJO,
        adjustRace.member.id,
        adjustRace.pause.id,
        'return',
        adjustInput,
        'integration-return-adjust-key',
        NOW,
      ),
      createMembershipAdjustmentStore(database, 'request').adjust(
        actor,
        DOJO,
        adjustRace.member.id,
        {
          memberVersion: adjustInput.memberVersion,
          periodId: adjustInput.periodId,
          periodVersion: adjustInput.periodVersion,
          startDate: adjustProfile.membership.startDate,
          endDate: '2026-12-10',
          reason: '동시 직접 조정',
        },
        'integration-adjustment-race',
        NOW,
      ),
    ]),
  )
  const refundRace = await createTarget('integration-refund-race')
  const pauseInput = await refundRace.input()
  const refund = await refundInput(refundRace)
  oneCommit(
    await Promise.allSettled([
      registration.register(
        actor,
        DOJO,
        refundRace.member.id,
        pauseInput,
        'integration-pause-refund-race',
        NOW,
      ),
      createMembershipRefundStore(database, 'request').refund(
        actor,
        DOJO,
        refundRace.member.id,
        refund,
        'integration-refund-pause-race',
        NOW,
      ),
    ]),
  )
  const stopped = await prepare('stopped')
  const stoppedOriginals = await stopped.immutable()
  await createMembershipRefundStore(database, 'request').refund(
    actor,
    DOJO,
    stopped.member.id,
    await refundInput(stopped),
    'integration-refund-stopped-key',
    NOW,
  )
  const stoppedInput = await stopped.resolutionInput()
  const stoppedBefore = await counts()
  await assert.rejects(
    async () =>
      registration.register(
        actor,
        DOJO,
        stopped.member.id,
        await stopped.input('2026-10-10', '2026-10-12'),
        'integration-stopped-register',
        NOW,
      ),
    conflict,
  )
  assert.deepEqual(await counts(), stoppedBefore)
  const stoppedSnapshot = await readDatabaseSnapshot(database)
  await assert.rejects(
    () =>
      resolution.resolve(
        actor,
        DOJO,
        stopped.member.id,
        stopped.pause.id,
        'cancel',
        stoppedInput,
        'integration-stopped-cancel-key',
        NOW,
      ),
    conflict,
  )
  assert.deepEqual(await readDatabaseSnapshot(database), stoppedSnapshot)
  const afterStop = await stopped.profile()
  assert(afterStop.membership)
  assert.equal(afterStop.status, 'refunded')
  assert.equal(afterStop.membership.endDate, '2026-12-03')
  assert.equal(evaluateAttendanceMembership(afterStop.membership, TODAY).allowed, false)
  const afterStopHistory = await historyStore.read(actor, DOJO, stopped.member.id, 1, NOW)
  assert.equal(afterStopHistory?.refunds.length, 1)
  const stoppedRows = await stopped.immutable()
  for (const [index, records] of stoppedOriginals.entries())
    for (const original of records)
      assert(
        stoppedRows[index]?.some((saved) => JSON.stringify(saved) === JSON.stringify(original)),
      )
  const pausedRefund = await prepare('active-pause-refund', '2026-10-06', '2026-10-08')
  const pausedOriginals = await pausedRefund.immutable()
  await createMembershipRefundStore(database, 'request').refund(
    actor,
    DOJO,
    pausedRefund.member.id,
    await refundInput(pausedRefund),
    'integration-active-pause-refund',
    NOW,
  )
  const pausedRefundInput = await pausedRefund.resolutionInput()
  const beforeRefundedReturn = await readDatabaseSnapshot(database)
  await assert.rejects(
    () =>
      resolution.resolve(
        actor,
        DOJO,
        pausedRefund.member.id,
        pausedRefund.pause.id,
        'return',
        pausedRefundInput,
        'integration-refunded-return',
        NOW,
      ),
    conflict,
  )
  assert.deepEqual(await readDatabaseSnapshot(database), beforeRefundedReturn)
  const pausedRefundRows = await pausedRefund.immutable()
  for (const [index, records] of pausedOriginals.entries())
    for (const original of records)
      assert(
        pausedRefundRows[index]?.some(
          (saved) => JSON.stringify(saved) === JSON.stringify(original),
        ),
      )
  const reuse = await prepare('unused-dates', '2026-10-06', '2026-10-08')
  const beforeReuse = await reuse.immutable()
  await resolution.resolve(
    actor,
    DOJO,
    reuse.member.id,
    reuse.pause.id,
    'return',
    await reuse.resolutionInput(),
    'integration-return-unused-key',
    NOW,
  )
  const returned = await reuse.profile()
  assert.equal(returned.membership?.endDate, '2026-12-01')
  await registration.register(
    actor,
    DOJO,
    reuse.member.id,
    await reuse.input('2026-10-07', '2026-10-09'),
    'integration-reuse-unused-key',
    NOW,
  )
  const reused = await reuse.profile()
  assert(reused.membership)
  assert.equal(reused.membership.endDate, '2026-12-04')
  assert.equal(reused.status, 'paused')
  const reuseHistory = await historyStore.read(actor, DOJO, reuse.member.id, 1, NOW)
  assert(
    reuseHistory?.pauses.some(
      (pause) =>
        pause.id === reuse.pause.id &&
        pause.status === 'returned' &&
        pause.actualEndDate === '2026-10-06',
    ),
  )
  await assert.rejects(
    async () =>
      registration.register(
        actor,
        DOJO,
        reuse.member.id,
        await reuse.input('2026-10-06', '2026-10-06'),
        'integration-original-day-overlap',
        NOW,
      ),
    conflict,
  )
  assert.deepEqual(await reuse.immutable(), beforeReuse)
  const legacy = await prepare('legacy')
  await database
    .prepare('UPDATE membership_pauses SET registered_purchase_count=NULL WHERE id=?')
    .bind(legacy.pause.id)
    .run()
  const legacyInput = await legacy.resolutionInput()
  const legacyBefore = await counts()
  const legacyHistory = await historyStore.read(actor, DOJO, legacy.member.id, 1, NOW)
  await assert.rejects(
    () =>
      resolution.resolve(
        actor,
        DOJO,
        legacy.member.id,
        legacy.pause.id,
        'cancel',
        legacyInput,
        'integration-legacy-cancel-key',
        NOW,
      ),
    conflict,
  )
  assert.deepEqual(await counts(), legacyBefore)
  assert.deepEqual(await historyStore.read(actor, DOJO, legacy.member.id, 1, NOW), legacyHistory)
  const privateHistory = await createD1PreviewReader(database).history(DOJO, legacy.member.id, 1)
  assert(!JSON.stringify(privateHistory).includes('PurchaseCount'))
  const withdrawn = await createTarget('integration-withdrawn')
  const withdrawnProfile = await withdrawn.profile()
  await createMemberChangeStore(database).withdraw(
    actor,
    DOJO,
    withdrawn.member.id,
    { version: withdrawnProfile.version },
    'integration-withdraw-member',
    NOW,
  )
  const withdrawCounts = await counts()
  await assert.rejects(
    async () =>
      registration.register(
        actor,
        DOJO,
        withdrawn.member.id,
        await withdrawn.input(),
        'integration-withdrawn-register',
        NOW,
      ),
    conflict,
  )
  assert.deepEqual(await counts(), withdrawCounts)
  for (const [suffix, start, end] of [
    ['expired', '2026-10-01', '2026-10-06'],
    ['upcoming', '2026-12-01', '2026-12-31'],
  ] as const) {
    const invalid = await createTarget(`integration-${suffix}`)
    const current = await invalid.profile()
    assert(current.membership)
    await database
      .prepare('UPDATE membership_periods SET start_date=?,end_date=? WHERE id=?')
      .bind(start, end, current.membership.id)
      .run()
    const beforeInvalid = await counts()
    await assert.rejects(
      async () =>
        registration.register(
          actor,
          DOJO,
          invalid.member.id,
          await invalid.input(start, end),
          `integration-register-${suffix}`,
          NOW,
        ),
      conflict,
    )
    assert.deepEqual(await counts(), beforeInvalid)
  }
  const archived = await prepare('archived')
  const originalInput = await archived.resolutionInput()
  const originalReceipt = await resolution.resolve(
    actor,
    DOJO,
    archived.member.id,
    archived.pause.id,
    'cancel',
    originalInput,
    'integration-archived-original-key',
    NOW,
  )
  await createMembershipRefundStore(database, 'request').refund(
    actor,
    DOJO,
    archived.member.id,
    await refundInput(archived),
    'integration-archive-refund-key',
    NOW,
  )
  const oldPeriod = await database
    .prepare('SELECT * FROM membership_periods WHERE id=?')
    .bind(originalInput.periodId)
    .first<Record<string, unknown>>()
  await purchaseStore.purchase(
    actor,
    DOJO,
    archived.member.id,
    await purchaseInput(archived),
    'integration-archive-new-period',
    NOW,
  )
  const replacement = await archived.profile()
  assert.notEqual(replacement.membership?.id, originalInput.periodId)
  const archiveCounts = await counts()
  assert.deepEqual(
    await resolution.resolve(
      actor,
      DOJO,
      archived.member.id,
      archived.pause.id,
      'cancel',
      originalInput,
      'integration-archived-original-key',
      NOW,
    ),
    originalReceipt,
  )
  await assert.rejects(
    async () =>
      resolution.resolve(
        actor,
        DOJO,
        archived.member.id,
        archived.pause.id,
        'cancel',
        await archived.resolutionInput(),
        'integration-archive-new-key',
        NOW,
      ),
    (error: unknown) => error instanceof AuthError && error.status === 404,
  )
  assert.deepEqual(await counts(), archiveCounts)
  assert.deepEqual(await archived.profile(), replacement)
  assert.deepEqual(
    await database
      .prepare('SELECT * FROM membership_periods WHERE id=?')
      .bind(originalInput.periodId)
      .first(),
    oldPeriod,
  )
  await database
    .prepare('UPDATE admins SET disabled_at = ? WHERE id=?')
    .bind(NOW, actor.adminId)
    .run()
  await assert.rejects(
    () =>
      resolution.resolve(
        actor,
        DOJO,
        archived.member.id,
        archived.pause.id,
        'cancel',
        originalInput,
        'integration-archived-original-key',
        NOW,
      ),
    (error: unknown) => error instanceof AuthError && error.status === 403,
  )
  await database
    .prepare('UPDATE admins SET disabled_at = NULL WHERE id=?')
    .bind(actor.adminId)
    .run()
  assert.deepEqual(await counts(), archiveCounts)
  await assert.rejects(
    () =>
      resolution.resolve(
        actor,
        DOJO,
        archived.member.id,
        archived.pause.id,
        'cancel',
        originalInput,
        'integration-archived-original-key',
        '2026-10-08T00:00:00.000Z',
      ),
    (error: unknown) => error instanceof AuthError && error.status === 403,
  )
  const http = await prepare('http')
  const httpInput = await http.resolutionInput()
  const environment = {
    APP_ENV: 'test',
    AUTH_ENABLED: 'true',
    AUTH_ORIGIN: ORIGIN,
    GOOGLE_CLIENT_ID: 'synthetic-local-client',
    DB: database,
  }
  const headers = {
    Origin: ORIGIN,
    'X-Bjj-Request': '1',
    Cookie: `bjj_admin=${actor.credential}`,
    'X-Bjj-Admin-Version': String(actor.version),
    'X-CSRF-Token': await sessionCsrf(actor.credential),
    'Content-Type': 'application/json',
    'Idempotency-Key': 'integration-http-request-key',
  }
  const url = `${ORIGIN}/api/admin/dojos/${DOJO}/members/${http.member.id}/pauses/${http.pause.id}/cancel`
  const request = (overrides: Record<string, string> = {}, body: unknown = httpInput) =>
    new Request(url, {
      method: 'POST',
      headers: { ...headers, ...overrides },
      body: JSON.stringify(body),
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
  for (const method of ['GET', 'PATCH'])
    assert.equal(
      (
        await memberManagementResponse(new Request(url, { method, headers }), environment, {
          now: () => new Date(NOW),
        })
      ).status,
      405,
    )
  assert.equal(
    (
      await memberManagementResponse(
        request({}, { ...httpInput, actualEndDate: '2026-10-06' }),
        environment,
        { now: () => new Date(NOW) },
      )
    ).status,
    400,
  )
  assert.equal(
    (
      await memberManagementResponse(
        request({}, { ...httpInput, expectedToday: '2026-10-06' }),
        environment,
        { now: () => new Date(NOW) },
      )
    ).status,
    409,
  )
  const beforeHttp = await counts()
  const httpHistory = await historyStore.read(actor, DOJO, http.member.id, 1, NOW)
  await database.exec(
    "CREATE TRIGGER reject_integration_http BEFORE UPDATE ON membership_pauses BEGIN SELECT RAISE(ABORT,'synthetic HTTP failure'); END",
  )
  const failed = await memberManagementResponse(request(), environment, {
    now: () => new Date(NOW),
  })
  assert.equal(failed.status, 503)
  assert.equal(failed.headers.get('Cache-Control'), 'no-store')
  assert.deepEqual(await counts(), beforeHttp)
  assert.deepEqual(await historyStore.read(actor, DOJO, http.member.id, 1, NOW), httpHistory)
  await database.exec('DROP TRIGGER reject_integration_http')
  const success = await memberManagementResponse(request(), environment, {
    now: () => new Date(NOW),
  })
  assert.equal(success.status, 200)
  assert.equal(success.headers.get('Cache-Control'), 'no-store')
  const afterHttp = await counts()
  assert.equal(
    (await memberManagementResponse(request(), environment, { now: () => new Date(NOW) })).status,
    200,
  )
  assert.deepEqual(await counts(), afterHttp)
  console.log(
    '휴회/구매·환불·보상·직접 조정 경합·환불 중지/탈퇴·과거 기간/원문 보존·미사용 날짜 재등록·권한 해제/만료 재시도·HTTP 503 전체 롤백/405/CSRF 통합 검증 통과.',
  )
}
