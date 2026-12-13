import assert from 'node:assert/strict'
import type { D1Database } from '@cloudflare/workers-types'
import { parseAttendanceReceipt } from '../src/domain/adminAttendance.ts'
import {
  PURCHASE_START_OVERLAP_CODE,
  type PurchaseInput,
} from '../src/domain/membershipPurchase.ts'
import { PRODUCT_TERMS_HEADER } from '../src/domain/productManagement.ts'
import type { MembershipSessionEndHistory } from '../src/domain/types.ts'
import { readAdminAttendanceMembers } from '../workers/attendance/admin-queries.ts'
import { adminAttendanceResponse } from '../workers/attendance/admin-router.ts'
import { sessionCsrf } from '../workers/auth/access.ts'
import { createAdminSessionStore } from '../workers/auth/sessions.ts'
import { readAdminDashboard } from '../workers/dashboard/queries.ts'
import { createMemberHistoryStore } from '../workers/members/history.ts'
import { createMemberQueryStore } from '../workers/members/queries.ts'
import { createMemberRegistrationStore, type MemberActor } from '../workers/members/registration.ts'
import { memberManagementResponse } from '../workers/members/router.ts'
import { createMembershipPurchaseStore } from '../workers/memberships/purchases.ts'
import { createProductStore } from '../workers/products/store.ts'
import { readDatabaseSnapshot } from './database/local-backup.ts'

const DOJO = 'rouge-suwon'
const ORIGIN = 'http://localhost:5173'
const FIRST_DATE = '2026-10-01'
const ORIGINAL_END = '2026-12-20'
const END_DATE = '2026-12-13'
const RESTART_DATE = '2026-12-14'
const BEFORE_MIDNIGHT = '2026-12-13T14:59:59.999Z'
const AT_MIDNIGHT = '2026-12-13T15:00:00.000Z'
const ADJUSTMENT_REASON = '가상 잔여 횟수 정정'

/** 횟수 소진 이력 저장에 실패하면 출석·잔여·감사·멱등도 같은 배치에서 되돌린다. */
async function verifyEndRollback(database: D1Database, finish: () => Promise<Response>) {
  await database
    .prepare(
      `CREATE TRIGGER reject_session_end BEFORE INSERT ON membership_session_ends
      BEGIN SELECT RAISE(ABORT, 'synthetic session end failure'); END`,
    )
    .run()
  try {
    const before = await readDatabaseSnapshot(database)
    assert.equal((await finish()).status, 503)
    assert.deepEqual(await readDatabaseSnapshot(database), before)
  } finally {
    await database.prepare('DROP TRIGGER reject_session_end').run()
  }
}

/** 인증 API·격리 D1에서 종료 원인, 당일 조회·쓰기, 다음 날 재구매·차감을 확인한다. */
export async function verifySessionEnds(database: D1Database, author: MemberActor) {
  const { credential } = await createAdminSessionStore(database).issue(
    author.adminId,
    BEFORE_MIDNIGHT,
  )
  const actor = { ...author, credential }
  const csrf = await sessionCsrf(actor.credential)
  const sessionProduct = await createProductStore(database).create(
    actor,
    DOJO,
    {
      name: '소진 검증 가상 5회권',
      type: 'sessions',
      totalSessions: 5,
      isActive: true,
      salesTerms: '',
    },
    'session-end-product',
    BEFORE_MIDNIGHT,
  )
  const history = createMemberHistoryStore(database)
  const queries = createMemberQueryStore(database)
  const savedEnds: { memberId: string; event: MembershipSessionEndHistory }[] = []
  for (const [source, initial] of [
    ['attendance', 1],
    ['adjustment', 3],
  ] as const) {
    const key = `session-end-${source}`
    const name = `소진 검증 가상 회원 ${source}`
    const member = await createMemberRegistrationStore(database).register(
      actor,
      DOJO,
      { name, phone: '01000122222', registeredDate: FIRST_DATE, note: '' },
      `${key}-member`,
      BEFORE_MIDNIGHT,
    )
    const purchaseInput: PurchaseInput = {
      productId: sessionProduct.targetId,
      productVersion: 1,
      memberVersion: member.version,
      periodId: null,
      periodVersion: null,
      method: 'cash',
      note: '보존할 가상 결제 메모',
      expectedToday: END_DATE,
      sessionPurchase: {
        startDate: FIRST_DATE,
        endDate: ORIGINAL_END,
        initialRemainingSessions: initial,
        initialRemainingReason: '가상 초기 잔여',
      },
      termsConfirmed: true,
    }
    await createMembershipPurchaseStore(database).purchase(
      actor,
      DOJO,
      member.id,
      purchaseInput,
      `${key}-purchase`,
      BEFORE_MIDNIGHT,
    )
    const lookup = (today = END_DATE, now = BEFORE_MIDNIGHT) =>
      queries.find(actor, DOJO, member.id, today, now)
    const current = await lookup()
    assert(current?.membership && current.currentPeriodVersion)
    assert.equal(current.status, 'active')
    const previousPeriod = current.membership.id
    const beforeHistory = await history.read(actor, DOJO, member.id, 1, BEFORE_MIDNIGHT)
    assert(beforeHistory)
    const beforeDashboard = await readAdminDashboard(
      database,
      actor,
      DOJO,
      END_DATE,
      BEFORE_MIDNIGHT,
    )
    assert(beforeDashboard.members.some((candidate) => candidate.id === member.id))
    const environment = {
      APP_ENV: 'test',
      AUTH_ENABLED: 'true',
      AUTH_ORIGIN: ORIGIN,
      GOOGLE_CLIENT_ID: 'synthetic-local-client',
      DB: database,
    }
    const memberUrl = `${ORIGIN}/api/admin/dojos/${DOJO}/members/${member.id}`
    const headers = {
      Origin: ORIGIN,
      'X-Bjj-Request': '1',
      'X-Bjj-Admin-Version': String(actor.version),
      'X-CSRF-Token': csrf,
      Cookie: `bjj_admin=${actor.credential}`,
      [PRODUCT_TERMS_HEADER]: '1',
    }
    const mutation = (
      path: string,
      suffix: string,
      body: unknown,
      now = BEFORE_MIDNIGHT,
      method = 'POST',
    ) => {
      const respond = path === 'attendances' ? adminAttendanceResponse : memberManagementResponse
      return respond(
        new Request(`${memberUrl}/${path}`, {
          method,
          headers: {
            ...headers,
            'Content-Type': 'application/json',
            'Idempotency-Key': `${key}-${suffix}`,
          },
          body: JSON.stringify(body),
        }),
        environment,
        { now: () => new Date(now) },
      )
    }
    const checkIn = (suffix: string, now = BEFORE_MIDNIGHT) =>
      mutation('attendances', suffix, { reason: '가상 수동 출석' }, now)
    const beforeVersion = {
      memberVersion: current.version,
      periodId: previousPeriod,
      periodVersion: current.currentPeriodVersion,
    }
    const adjustment = { ...beforeVersion, remainingSessions: 0, reason: ADJUSTMENT_REASON }
    const finish = () =>
      source === 'attendance'
        ? checkIn('last-attendance')
        : mutation('session-adjustments', 'adjust-to-zero', adjustment)
    await verifyEndRollback(database, finish)
    const completed = await finish()
    assert.equal(completed.status, 200, source)
    const receipt: unknown = await completed.json()
    const repeated = await finish()
    assert.equal(repeated.status, 200, source)
    const replay: unknown = await repeated.json()
    const lastAttendance = source === 'attendance' ? parseAttendanceReceipt(receipt, DOJO) : null
    if (lastAttendance) {
      assert.equal(lastAttendance.outcome, 'created')
      assert.deepEqual(parseAttendanceReceipt(replay, DOJO), { ...lastAttendance, replayed: true })
      const confirmed = await checkIn('same-date-before-purchase')
      assert.equal(confirmed.status, 200)
      const duplicate = parseAttendanceReceipt(await confirmed.json(), DOJO)
      assert.equal(duplicate.outcome, 'already_checked_in')
      assert.equal(duplicate.attendanceId, lastAttendance.attendanceId)
    }
    if (source === 'adjustment') assert.deepEqual(replay, receipt)

    const ended = await lookup()
    assert(ended?.membership && ended.currentPeriodVersion)
    assert.equal(ended.status, 'expired')
    assert.equal(ended.membership.id, previousPeriod)
    assert.equal(ended.membership.endDate, END_DATE)
    assert.equal(ended.membership.sessionsEndedOn, END_DATE)
    assert.deepEqual(ended.membership.terms, {
      type: 'sessions',
      totalSessions: 5,
      remainingSessions: 0,
    })
    const expired = await queries.list(
      actor,
      DOJO,
      { q: name, status: 'expired' },
      END_DATE,
      BEFORE_MIDNIGHT,
    )
    assert.deepEqual(
      expired.members.map((item) => item.id),
      [member.id],
    )
    const dashboard = await readAdminDashboard(database, actor, DOJO, END_DATE, BEFORE_MIDNIGHT)
    assert.equal(dashboard.activeCount, beforeDashboard.activeCount - 1)
    assert.equal(dashboard.expiringCount, beforeDashboard.expiringCount - 1)
    assert(!dashboard.members.some((candidate) => candidate.id === member.id))
    const directory = (includeExpired: boolean) =>
      readAdminAttendanceMembers(
        database,
        actor,
        DOJO,
        { startDate: END_DATE, endDate: END_DATE },
        name,
        includeExpired,
        END_DATE,
        BEFORE_MIDNIGHT,
      )
    assert.equal((await directory(true)).members[0]?.expired, true)
    assert.deepEqual((await directory(false)).members, [])

    const endedHistory = await history.read(actor, DOJO, member.id, 1, BEFORE_MIDNIGHT)
    assert(endedHistory)
    assert.deepEqual(endedHistory.purchases, beforeHistory.purchases)
    assert.deepEqual(endedHistory.payments, beforeHistory.payments)
    assert.equal(endedHistory.purchases[0]?.calculatedEndDate, ORIGINAL_END)
    assert.equal(endedHistory.sessionEnds?.length, 1)
    const event = endedHistory.sessionEnds[0]
    assert.equal(event.source, source)
    assert.equal(event.periodId, previousPeriod)
    assert.equal(event.beforeEndDate, ORIGINAL_END)
    assert.equal(event.endedOn, END_DATE)
    assert.equal(event.beforeRemainingSessions, initial)
    assert.equal(event.recordedAt, BEFORE_MIDNIGHT)
    if (event.source === 'attendance') {
      assert.equal(event.attendanceId, lastAttendance?.attendanceId)
      assert.equal(event.recordedBy, '시스템')
      assert.equal(event.reason, '마지막 출석으로 남은 횟수를 모두 사용했습니다.')
      assert.equal(endedHistory.sessionAttendances?.length, 1)
      assert.equal(endedHistory.sessionAttendances?.[0].remainingSessions, 0)
    }
    if (event.source === 'adjustment') {
      assert.equal(event.adjustmentId, endedHistory.sessionAdjustments?.[0]?.id)
      assert.equal(event.recordedById, actor.adminId)
      assert.equal(event.reason, ADJUSTMENT_REASON)
      assert.equal(endedHistory.sessionAdjustments?.length, 1)
      assert.equal(endedHistory.sessionAttendances?.length ?? 0, 0)
    }
    savedEnds.push({ memberId: member.id, event })

    const expiredVersion = {
      memberVersion: ended.version,
      periodId: previousPeriod,
      periodVersion: ended.currentPeriodVersion,
    }
    const unchanged = await readDatabaseSnapshot(database)
    for (const [suffix, version] of [
      ['stale', beforeVersion],
      ['current', expiredVersion],
    ] as const) {
      assert.equal(
        (
          await mutation('session-adjustments', `restore-${suffix}`, {
            ...adjustment,
            ...version,
            remainingSessions: 2,
          })
        ).status,
        409,
      )
      assert.equal(
        (
          await mutation(
            'membership-period',
            `change-period-${suffix}`,
            {
              ...version,
              startDate: FIRST_DATE,
              endDate: '2026-12-21',
              reason: ADJUSTMENT_REASON,
            },
            BEFORE_MIDNIGHT,
            'PATCH',
          )
        ).status,
        409,
      )
      assert.equal(
        (
          await mutation('compensations', `compensate-${suffix}`, {
            ...version,
            days: 1,
            reason: ADJUSTMENT_REASON,
          })
        ).status,
        409,
      )
      assert.equal(
        (
          await mutation('pauses', `pause-${suffix}`, {
            ...version,
            startDate: END_DATE,
            endDate: END_DATE,
            expectedToday: END_DATE,
            reason: ADJUSTMENT_REASON,
          })
        ).status,
        409,
      )
    }
    const repair = (startDate: string, suffix: string) =>
      mutation('purchases', suffix, {
        ...purchaseInput,
        ...expiredVersion,
        sessionPurchase: { startDate, endDate: '2027-01-31' },
      })
    const sameDatePurchase = await repair(END_DATE, 'purchase-same-date')
    assert.equal(sameDatePurchase.status, 409)
    assert.match(await sameDatePurchase.text(), new RegExp(PURCHASE_START_OVERLAP_CODE))
    assert.deepEqual(await readDatabaseSnapshot(database), unchanged)

    assert.equal((await repair(RESTART_DATE, 'purchase-restart-date')).status, 200)
    const upcoming = await lookup()
    assert(upcoming?.membership)
    assert.equal(upcoming.status, 'upcoming')
    assert.notEqual(upcoming.membership.id, previousPeriod)
    assert.equal(upcoming.membership.startDate, RESTART_DATE)
    assert.deepEqual(upcoming.membership.terms, {
      type: 'sessions',
      totalSessions: 5,
      remainingSessions: 5,
    })
    const oldDayCheckIn = await checkIn('same-date-after-purchase')
    assert.equal(oldDayCheckIn.status, 409)
    assert.match(await oldDayCheckIn.text(), /MEMBERSHIP_NOT_STARTED/)
    const replayAfterPurchase = await finish()
    assert.equal(replayAfterPurchase.status, 200)
    assert.deepEqual(await replayAfterPurchase.json(), replay)
    assert.deepEqual((await lookup())?.membership?.terms, upcoming.membership.terms)

    const firstNewDay = await checkIn('first-new-day', AT_MIDNIGHT)
    assert.equal(firstNewDay.status, 200)
    const firstNew = parseAttendanceReceipt(await firstNewDay.json(), DOJO)
    assert.equal(firstNew.attendanceDate, RESTART_DATE)
    assert.equal(firstNew.outcome, 'created')
    const duplicate = await checkIn('duplicate-new-day', AT_MIDNIGHT)
    assert.equal(duplicate.status, 200)
    const deduped = parseAttendanceReceipt(await duplicate.json(), DOJO)
    assert.equal(deduped.outcome, 'already_checked_in')
    assert.equal(deduped.attendanceId, firstNew.attendanceId)
    const restarted = await lookup(RESTART_DATE, AT_MIDNIGHT)
    assert.equal(restarted?.status, 'active')
    assert.deepEqual(restarted.membership?.terms, {
      type: 'sessions',
      totalSessions: 5,
      remainingSessions: 4,
    })
    const finalHistory = await history.read(actor, DOJO, member.id, 1, AT_MIDNIGHT)
    assert(finalHistory)
    assert.deepEqual(finalHistory.sessionEnds, [event])
    assert.deepEqual(finalHistory.sessionAdjustments, endedHistory.sessionAdjustments)
    assert.deepEqual(
      finalHistory.periods.filter((entry) => entry.id === previousPeriod),
      endedHistory.periods,
    )
    assert.deepEqual(
      finalHistory.purchases.filter((entry) => entry.periodId === previousPeriod),
      beforeHistory.purchases,
    )
    assert.deepEqual(
      finalHistory.payments.filter((entry) => entry.purchaseId === beforeHistory.purchases[0]?.id),
      beforeHistory.payments,
    )
    const newPurchase = finalHistory.purchases.find(
      (entry) => entry.periodId === upcoming.membership?.id,
    )
    assert.equal(newPurchase?.purchasedAt, BEFORE_MIDNIGHT)
    assert.equal(newPurchase.calculatedStartDate, RESTART_DATE)
    const newAttendances = finalHistory.sessionAttendances?.filter(
      (entry) => entry.periodId === newPurchase.periodId,
    )
    assert.equal(newAttendances?.length, 1)
    assert.equal(newAttendances[0].id, firstNew.attendanceId)
    assert.equal(newAttendances[0].remainingSessions, 4)
    const response = await memberManagementResponse(
      new Request(`${memberUrl}/history`, { headers }),
      environment,
      { now: () => new Date(AT_MIDNIGHT) },
    )
    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), finalHistory)
  }
  console.log(
    '인증 D1 횟수 소진: 출석·조정 원자 롤백, 즉시 만료·쓰기 차단, 한국 자정 재구매·첫 차감과 이전 구매·종료 이력 보존 확인.',
  )
  return savedEnds
}
