import assert from 'node:assert/strict'
import type { D1Database } from '@cloudflare/workers-types'
import { PRODUCT_TERMS_HEADER } from '../src/domain/productManagement.ts'
import { sessionCsrf } from '../workers/auth/access.ts'
import { createAdminSessionStore } from '../workers/auth/sessions.ts'
import { createMemberHistoryStore } from '../workers/members/history.ts'
import { createMemberQueryStore } from '../workers/members/queries.ts'
import { createMemberRegistrationStore, type MemberActor } from '../workers/members/registration.ts'
import { memberManagementResponse } from '../workers/members/router.ts'
import { createMembershipPurchaseStore } from '../workers/memberships/purchases.ts'
import { createMembershipRefundStore } from '../workers/memberships/refunds.ts'
import { createProductStore } from '../workers/products/store.ts'
import { readDatabaseSnapshot } from './database/local-backup.ts'

const DOJO = 'rouge-suwon'
const ORIGIN = 'http://localhost:5173'
const NOW = '2026-10-07T00:00:00.000Z'
const TODAY = '2026-10-07'
const REFUND_DATE = '2026-10-02'
const PURCHASE_DAY = '2026-10-01'
const PURCHASE_NOW = `${PURCHASE_DAY}T00:00:00.000Z`

/** 기존 휴회가 남은 두 유형의 환불을 인증 API와 격리 원장에서 대조한다. */
export async function verifyRefundPauseResolutions(database: D1Database, actor: MemberActor) {
  const { credential } = await createAdminSessionStore(database).issue(actor.adminId, PURCHASE_NOW)
  const purchaseActor = { ...actor, credential }
  const products = createProductStore(database)
  const months = await products.create(
    purchaseActor,
    DOJO,
    {
      name: '가상 환불 개월권',
      type: 'months',
      durationMonths: 1,
      weeklyAttendanceDays: 7,
      isActive: true,
      salesTerms: '',
    },
    'refund-pause-product-months',
    PURCHASE_NOW,
  )
  const sessions = await products.create(
    purchaseActor,
    DOJO,
    {
      name: '가상 환불 횟수권',
      type: 'sessions',
      totalSessions: 5,
      isActive: true,
      salesTerms: '',
    },
    'refund-pause-product-sessions',
    PURCHASE_NOW,
  )
  const queries = createMemberQueryStore(database)
  const histories = createMemberHistoryStore(database)
  const csrf = await sessionCsrf(actor.credential)
  const environment = {
    APP_ENV: 'test',
    AUTH_ENABLED: 'true',
    AUTH_ORIGIN: ORIGIN,
    GOOGLE_CLIENT_ID: 'synthetic-local-client',
    DB: database,
    TEST_TODAY: TODAY,
  }
  const dependencies = { now: () => new Date(NOW) }
  const headers = {
    Origin: ORIGIN,
    Cookie: `bjj_admin=${actor.credential}`,
    'X-Bjj-Request': '1',
    'X-Bjj-Admin-Version': String(actor.version),
    'X-CSRF-Token': csrf,
    'Content-Type': 'application/json',
    [PRODUCT_TERMS_HEADER]: '1',
  }

  async function fixture(
    label: string,
    pauseStart: string,
    pauseEnd: string,
    legacySessions = false,
  ) {
    const member = await createMemberRegistrationStore(database).register(
      purchaseActor,
      DOJO,
      {
        name: `가상 환불 휴회 회원 ${label}`,
        phone: '01000000001',
        registeredDate: PURCHASE_DAY,
        note: '',
      },
      `refund-pause-member-${label}`,
      PURCHASE_NOW,
    )
    await createMembershipPurchaseStore(database, 'request').purchase(
      purchaseActor,
      DOJO,
      member.id,
      {
        productId: legacySessions ? sessions.targetId : months.targetId,
        productVersion: 1,
        memberVersion: member.version,
        periodId: null,
        periodVersion: null,
        method: 'cash',
        note: '합성 결제 원문',
        expectedToday: PURCHASE_DAY,
        actualPaidDate: PURCHASE_DAY,
        termsConfirmed: true,
        ...(legacySessions
          ? { sessionPurchase: { startDate: PURCHASE_DAY, endDate: '2026-11-01' } }
          : { startDate: PURCHASE_DAY }),
      },
      `refund-pause-purchase-${label}`,
      PURCHASE_NOW,
    )
    const profile = await queries.find(actor, DOJO, member.id, TODAY, NOW)
    assert(profile?.membership && profile.currentPeriodVersion)
    const periodId = profile.membership.id
    const pauseId = `refund-pause-${label}`
    await database
      .prepare(
        `INSERT INTO membership_pauses
          (id,dojo_id,member_id,period_id,requested_start_date,requested_end_date,actual_start_date,actual_end_date,
           granted_days,reason,created_by_admin_id,created_at)
         VALUES (?,?,?,?,?,?,?,?,1,'원래 휴회 사유',?,?)`,
      )
      .bind(
        pauseId,
        DOJO,
        member.id,
        periodId,
        pauseStart,
        pauseEnd,
        pauseStart,
        pauseEnd,
        actor.adminId,
        NOW,
      )
      .run()
    const input = {
      memberVersion: profile.version,
      periodVersion: profile.currentPeriodVersion,
      periodId,
      refundDate: REFUND_DATE,
      reason: '합성 환불 증빙',
    }
    const memberUrl = `${ORIGIN}/api/admin/dojos/${DOJO}/members/${member.id}`
    const key = `refund-pause-save-${label}`
    const post = () =>
      memberManagementResponse(
        new Request(`${memberUrl}/refunds`, {
          method: 'POST',
          headers: { ...headers, 'Idempotency-Key': key },
          body: JSON.stringify(input),
        }),
        environment,
        dependencies,
      )
    return {
      memberId: member.id,
      pauseId,
      membership: profile.membership,
      input,
      post,
      memberUrl,
      key,
    }
  }

  for (const scenario of [
    {
      name: 'future',
      start: '2026-10-08',
      end: '2026-10-10',
      actual: [null, null],
      resolution: 'cancelled',
    },
    { name: 'first', start: TODAY, end: '2026-10-10', actual: [null, null], resolution: 'ended' },
    {
      name: 'during',
      start: '2026-10-05',
      end: TODAY,
      actual: ['2026-10-05', '2026-10-06'],
      resolution: 'ended',
    },
    {
      name: 'elapsed',
      start: '2026-10-01',
      end: '2026-10-04',
      actual: ['2026-10-01', '2026-10-04'],
      resolution: undefined,
    },
  ] as const) {
    const current = await fixture(
      scenario.name,
      scenario.start,
      scenario.end,
      scenario.name === 'during',
    )
    const before = await histories.read(actor, DOJO, current.memberId, 1, NOW)
    assert(before)
    const results = await Promise.all([current.post(), current.post()])
    assert.deepEqual(
      results.map((result) => result.status),
      [200, 200],
    )
    assert.deepEqual(await results[0].json(), await results[1].json())
    const profile = await queries.find(actor, DOJO, current.memberId, TODAY, NOW)
    assert.equal(profile?.status, 'refunded')
    assert.deepEqual(profile.membership?.terms, current.membership.terms)
    assert.equal(profile.membership?.startDate, current.membership.startDate)
    assert.equal(profile.membership?.endDate, current.membership.endDate)

    const response = await memberManagementResponse(
      new Request(`${current.memberUrl}/history`, { headers }),
      environment,
      dependencies,
    )
    assert.equal(response.status, 200)
    const saved = await histories.read(actor, DOJO, current.memberId, 1, NOW)
    assert(saved)
    assert.deepEqual(await response.json(), saved)
    assert.deepEqual(saved.purchases, before.purchases)
    assert.deepEqual(saved.payments, before.payments)
    assert.equal(saved.refunds.length, 1)
    assert.equal(saved.refunds[0].refundDate, REFUND_DATE)
    const [pause] = saved.pauses
    assert.deepEqual([pause.actualStartDate, pause.actualEndDate], scenario.actual)
    assert.equal(pause.refundResolution, scenario.resolution)
    assert.equal(pause.resolvedAt, scenario.resolution ? NOW : null)
    assert.equal(pause.resolvedById, scenario.resolution ? actor.adminId : null)
    assert.equal(pause.requestedStartDate, before.pauses[0].requestedStartDate)
    assert.equal(pause.requestedEndDate, before.pauses[0].requestedEndDate)
    assert.equal(pause.reason, before.pauses[0].reason)
    assert.equal(pause.grantedDays, before.pauses[0].grantedDays)
    assert.equal(pause.recoveredDays, 0)
    const audit = await database
      .prepare(
        "SELECT reason FROM audit_logs WHERE dojo_id=? AND member_id=? AND target_id=? AND target_type='membership_pause'",
      )
      .bind(DOJO, current.memberId, current.pauseId)
      .all()
    if (!scenario.resolution) assert.deepEqual(audit.results, [])
    if (scenario.resolution === 'cancelled')
      assert.deepEqual(audit.results, [{ reason: '회원권 환불로 자동 취소' }])
    if (scenario.resolution === 'ended')
      assert.deepEqual(audit.results, [{ reason: '회원권 환불로 휴회 종료' }])
  }

  const nextDay = '2026-10-08'
  const midnight = await fixture('midnight', nextDay, '2026-10-10')
  await createMembershipRefundStore(database, { today: nextDay }).refund(
    actor,
    DOJO,
    midnight.memberId,
    midnight.input,
    midnight.key,
    NOW,
  )
  const changedAtMidnight = await histories.read(actor, DOJO, midnight.memberId, 1, NOW)
  assert.equal(changedAtMidnight?.pauses[0].refundResolution, 'ended')
  assert.equal(changedAtMidnight?.pauses[0].actualStartDate, null)

  for (const [step, trigger] of [
    ['pause-update', 'BEFORE UPDATE OF resolved_at ON membership_pauses'],
    [
      'pause-audit',
      "BEFORE INSERT ON audit_logs WHEN NEW.operation='membership_pause_refund_cancelled'",
    ],
  ] as const) {
    const rejected = await fixture(step, '2026-10-08', '2026-10-10')
    await database
      .prepare(`CREATE TRIGGER ignore_refund_pause ${trigger} BEGIN SELECT RAISE(IGNORE); END`)
      .run()
    try {
      const before = await readDatabaseSnapshot(database)
      assert.equal((await rejected.post()).status, 503)
      assert.deepEqual(await readDatabaseSnapshot(database), before)
    } finally {
      await database.prepare('DROP TRIGGER ignore_refund_pause').run()
    }
    assert.equal((await rejected.post()).status, 200)
  }
  console.log('환불·휴회 동시 저장: 인증 HTTP 예약 전·첫날·진행 중·종료·자정 및 0행 롤백 확인.')
}
