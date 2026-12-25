import assert from 'node:assert/strict'
import type {
  D1Database,
  D1PreparedStatement,
  D1SessionConstraint,
} from '@cloudflare/workers-types'
import { parseAttendanceReceipt } from '../src/domain/adminAttendance.ts'
import { KIOSK_RECEIPT_TERMS_HEADER, parseKioskAttendance } from '../src/domain/kioskAttendance.ts'
import { parseKioskLookup, parseKioskSelection } from '../src/domain/kioskLookup.ts'
import {
  PURCHASE_START_OVERLAP_CODE,
  type PurchaseInput,
} from '../src/domain/membershipPurchase.ts'
import { PRODUCT_TERMS_HEADER } from '../src/domain/productManagement.ts'
import type { MembershipSessionEndHistory } from '../src/domain/types.ts'
import { readAdminAttendanceMembers } from '../workers/attendance/admin-queries.ts'
import { adminAttendanceResponse } from '../workers/attendance/admin-router.ts'
import { kioskAttendanceResponse } from '../workers/attendance/router.ts'
import { sessionCsrf } from '../workers/auth/access.ts'
import { isRecord, randomCredential } from '../workers/auth/http.ts'
import { createAdminSessionStore } from '../workers/auth/sessions.ts'
import { readAdminDashboard } from '../workers/dashboard/queries.ts'
import { rotateDeviceCredential } from '../workers/devices/credentials.ts'
import { createDeviceStore } from '../workers/devices/store.ts'
import { kioskLookupResponse } from '../workers/kiosk/router.ts'
import { createMemberChangeStore } from '../workers/members/changes.ts'
import { createMemberHistoryStore } from '../workers/members/history.ts'
import { createMemberQueryStore } from '../workers/members/queries.ts'
import { createMemberRegistrationStore, type MemberActor } from '../workers/members/registration.ts'
import { memberManagementResponse } from '../workers/members/router.ts'
import { createMembershipPurchaseStore } from '../workers/memberships/purchases.ts'
import { createMembershipSessionAdjustmentStore } from '../workers/memberships/session-adjustments.ts'
import { createProductStore } from '../workers/products/store.ts'
import { readDatabaseSnapshot } from './database/local-backup.ts'

const DOJO = 'rouge-suwon'
const ORIGIN = 'http://localhost:5173'
const FIRST_DATE = '2026-10-01'
const ORIGINAL_END = '2026-12-20'
const END_DATE = '2026-12-13'
const RESTART_DATE = '2026-12-14'
const BEFORE_KIOSK_CUTOFF = '2026-12-13T14:54:59.000Z'
const BEFORE_MIDNIGHT = '2026-12-13T14:59:59.999Z'
const AT_MIDNIGHT = '2026-12-13T15:00:00.000Z'
const PRIOR_DAY = '2026-12-12'
const PRIOR_CHECK_IN = '2026-12-12T14:59:59.999Z'
const ADJUSTMENT_REASON = '가상 잔여 횟수 정정'
const EXTENSION_START = '2026-12-21'
const EXTENSION_END = '2027-01-31'

function sessionTestEnvironment(database: D1Database) {
  return {
    APP_ENV: 'test',
    AUTH_ENABLED: 'true',
    AUTH_ORIGIN: ORIGIN,
    GOOGLE_CLIENT_ID: 'synthetic-local-client',
    DB: database,
  }
}

/** 자격 조회 뒤 지정한 쓰기 배치 직전에 별도 primary 쓰기를 확정한다. */
function interceptWrite(
  database: D1Database,
  statementPrefix: string,
  beforeWrite: () => Promise<void>,
) {
  let intercepted = false
  const interleaved = new Proxy(database, {
    get(database, property, receiver) {
      if (property !== 'withSession') return Reflect.get(database, property, receiver)
      return (constraint: D1SessionConstraint) => {
        const session = database.withSession(constraint)
        let targetPrepared = false
        return new Proxy(session, {
          get(session, property, receiver) {
            if (property === 'prepare')
              return (sql: string) => {
                if (sql.trimStart().startsWith(statementPrefix)) targetPrepared = true
                return session.prepare(sql)
              }
            if (property === 'batch')
              return async (statements: D1PreparedStatement[]) => {
                if (targetPrepared && !intercepted) {
                  intercepted = true
                  await beforeWrite()
                }
                return session.batch(statements)
              }
            return Reflect.get(session, property, receiver)
          },
        })
      }
    },
  })
  return { database: interleaved, intercepted: () => intercepted }
}

/** 새 횟수권 선구매 차단이 두 출석 경로의 자격과 기존 횟수를 바꾸지 않는지 확인한다. */
async function verifyAttendanceDuringBlockedPurchase(
  database: D1Database,
  actor: MemberActor,
  productId: string,
) {
  const purchases = createMembershipPurchaseStore(database, 'request')
  const members = createMemberRegistrationStore(database)
  const queries = createMemberQueryStore(database)
  const history = createMemberHistoryStore(database)
  const device = await createDeviceStore(database).register(
    actor,
    DOJO,
    { name: '횟수권 연장 경합 가상 태블릿' },
    'session-renewal-race-device',
    BEFORE_KIOSK_CUTOFF,
  )
  const deviceCredential = randomCredential()
  await rotateDeviceCredential(
    database,
    actor,
    DOJO,
    device.targetId,
    { version: 1, credential: deviceCredential },
    'session-renewal-race-credential',
    BEFORE_KIOSK_CUTOFF,
  )
  const csrf = await sessionCsrf(actor.credential)
  const scenarios = [
    ['kiosk-token', 'kiosk', 'before-request', null],
    ['kiosk-write', 'kiosk', 'at-write', null],
    ['admin-write', 'admin', 'at-write', null],
    ['kiosk-member-edit', 'kiosk', 'before-request', 'member-edit'],
    ['admin-session-adjustment', 'admin', 'at-write', 'session-adjustment'],
  ] as const
  for (const [index, [scenario, source, timing, interveningChange]] of scenarios.entries()) {
    const key = `session-renewal-race-${scenario}`
    const lastFour = String(4160 + index)
    const member = await members.register(
      actor,
      DOJO,
      {
        name: `연장 경합 가상 회원 ${scenario}`,
        phone: `0101000${lastFour}`,
        registeredDate: FIRST_DATE,
        note: '',
      },
      `${key}-register`,
      BEFORE_KIOSK_CUTOFF,
    )
    const initialPurchase: PurchaseInput = {
      productId,
      productVersion: 1,
      memberVersion: member.version,
      periodId: null,
      periodVersion: null,
      method: 'cash',
      note: '연장 경합 가상 결제',
      expectedToday: END_DATE,
      actualPaidDate: END_DATE,
      sessionPurchase: {
        startDate: FIRST_DATE,
        endDate: ORIGINAL_END,
        initialRemainingSessions: 1,
        initialRemainingReason: '가상 마지막 잔여',
      },
      termsConfirmed: true,
    }
    await purchases.purchase(
      actor,
      DOJO,
      member.id,
      initialPurchase,
      `${key}-initial`,
      BEFORE_KIOSK_CUTOFF,
    )
    const readCurrent = async () => {
      const current = await queries.find(actor, DOJO, member.id, END_DATE, BEFORE_KIOSK_CUTOFF)
      assert(current?.membership && current.currentPeriodVersion, scenario)
      return {
        membership: current.membership,
        memberVersion: current.version,
        periodId: current.membership.id,
        periodVersion: current.currentPeriodVersion,
      }
    }
    const initial = await readCurrent()
    assert.equal(initial.membership.terms?.type, 'sessions')
    assert.equal(initial.membership.terms.remainingSessions, 1)
    const originalBalance = interveningChange === 'session-adjustment' ? 2 : 1
    const kioskRequest = (path: string, body: unknown) =>
      new Request(`${ORIGIN}/api/kiosk/${path}?branchId=${DOJO}`, {
        method: 'POST',
        headers: {
          Origin: ORIGIN,
          Cookie: `bjj_kiosk=${deviceCredential}`,
          'Content-Type': 'application/json',
          'Idempotency-Key': `${key}-attendance`,
          [KIOSK_RECEIPT_TERMS_HEADER]: '1',
        },
        body: JSON.stringify(body),
      })
    const memberSelection = async () => {
      const environment = sessionTestEnvironment(database)
      const lookup = await kioskLookupResponse(
        kioskRequest('member-lookups', { lastFour }),
        environment,
        BEFORE_KIOSK_CUTOFF,
      )
      assert.equal(lookup.status, 200)
      const result = parseKioskLookup(await lookup.json())
      assert.equal(result.candidates.length, 1)
      const selectionToken = result.candidates[0].selectionToken
      const response = await kioskLookupResponse(
        kioskRequest('member-selections', { selectionToken }),
        { ...environment, TEST_TODAY: END_DATE },
        BEFORE_KIOSK_CUTOFF,
      )
      assert.equal(response.status, 200)
      return { selectionToken, selected: parseKioskSelection(await response.json()) }
    }
    const selection = source === 'kiosk' ? await memberSelection() : null
    if (selection) {
      assert.equal(selection.selected.status, 'active')
      assert.equal(selection.selected.endDate, ORIGINAL_END)
    }
    const extend = async () => {
      if (interveningChange === 'member-edit')
        await createMemberChangeStore(database).edit(
          actor,
          DOJO,
          member.id,
          {
            name: member.name,
            phone: member.phone,
            registeredDate: member.registeredDate,
            note: '별도로 수정한 가상 메모',
            version: initial.memberVersion,
          },
          `${key}-edit`,
          BEFORE_KIOSK_CUTOFF,
        )
      if (interveningChange === 'session-adjustment')
        await createMembershipSessionAdjustmentStore(database, 'request').adjust(
          actor,
          DOJO,
          member.id,
          {
            periodId: initial.periodId,
            periodVersion: initial.periodVersion,
            memberVersion: initial.memberVersion,
            remainingSessions: 2,
            reason: '별도로 수정한 가상 잔여',
          },
          `${key}-adjust`,
          BEFORE_KIOSK_CUTOFF,
        )
      const { memberVersion, periodId, periodVersion } = await readCurrent()
      const before = await readDatabaseSnapshot(database)
      await assert.rejects(
        () =>
          purchases.purchase(
            actor,
            DOJO,
            member.id,
            {
              ...initialPurchase,
              memberVersion,
              periodId,
              periodVersion,
              sessionPurchase: { startDate: EXTENSION_START, endDate: EXTENSION_END },
            },
            `${key}-extend`,
            BEFORE_KIOSK_CUTOFF,
          ),
        (error: unknown) => isRecord(error) && error.code === 'MEMBERSHIP_ADVANCE_PURCHASE_BLOCKED',
      )
      assert.deepEqual(await readDatabaseSnapshot(database), before)
    }
    if (timing === 'before-request') await extend()
    const interleaved = interceptWrite(database, 'INSERT INTO attendances(', extend)
    const attend = (binding: D1Database) => {
      const environment = sessionTestEnvironment(binding)
      if (selection)
        return kioskAttendanceResponse(
          kioskRequest('check-ins', { selectionToken: selection.selectionToken }),
          environment,
          BEFORE_KIOSK_CUTOFF,
        )
      return adminAttendanceResponse(
        new Request(`${ORIGIN}/api/admin/dojos/${DOJO}/members/${member.id}/attendances`, {
          method: 'POST',
          headers: {
            Origin: ORIGIN,
            Cookie: `bjj_admin=${actor.credential}`,
            'X-Bjj-Request': '1',
            'X-Bjj-Admin-Version': String(actor.version),
            'X-CSRF-Token': csrf,
            'Content-Type': 'application/json',
            'Idempotency-Key': `${key}-attendance`,
          },
          body: JSON.stringify({ reason: '가상 연장 경합 출석' }),
        }),
        environment,
        { now: () => new Date(BEFORE_KIOSK_CUTOFF) },
      )
    }
    const response = await attend(timing === 'at-write' ? interleaved.database : database)
    assert.equal(interleaved.intercepted(), timing === 'at-write', scenario)
    if (interveningChange) {
      assert.equal(response.status, 409, scenario)
      const error: unknown = await response.json()
      assert(isRecord(error))
      assert.equal(error.code, source === 'kiosk' ? 'SELECTION_EXPIRED' : 'CONFLICT', scenario)
    }
    const remainingSessions = interveningChange ? originalBalance : originalBalance - 1
    if (!interveningChange) {
      assert.equal(response.status, 200, scenario)
      const parseReceipt = (body: unknown) =>
        source === 'kiosk' ? parseKioskAttendance(body) : parseAttendanceReceipt(body, DOJO)
      const original = parseReceipt(await response.json())
      assert.equal(original.outcome, 'created')
      if (source === 'kiosk') {
        assert('endDate' in original)
        assert.equal(original.remainingSessions, remainingSessions)
        assert.equal(original.endDate, END_DATE)
      }
      const replay = await attend(database)
      assert.equal(replay.status, 200)
      assert.deepEqual(parseReceipt(await replay.json()), { ...original, replayed: true })
    }

    const latest = await readCurrent()
    assert.equal(latest.periodId, initial.periodId)
    assert.equal(latest.membership.endDate, interveningChange ? ORIGINAL_END : END_DATE)
    assert.equal(latest.membership.sessionsEndedOn, interveningChange ? undefined : END_DATE)
    assert.deepEqual(latest.membership.terms, {
      type: 'sessions',
      totalSessions: 5,
      remainingSessions,
    })
    const records = await history.read(actor, DOJO, member.id, 1, BEFORE_KIOSK_CUTOFF)
    assert(records)
    assert.equal(records.purchases.length, 1)
    assert.equal(records.purchases[0].periodId, initial.periodId)
    assert.equal(records.sessionEnds?.length ?? 0, interveningChange ? 0 : 1)
    assert.equal(records.sessionAttendances?.length ?? 0, interveningChange ? 0 : 1, scenario)
    if (!interveningChange)
      assert.equal(records.sessionAttendances?.[0]?.remainingSessions, remainingSessions)
  }
  console.log(
    '횟수권 선구매 차단 경합: 기존 기기 토큰·진행 중 출석의 실제 1회 차감과 멱등, 다른 회원 변경 및 잔여 조정 버전 충돌 확인.',
  )
}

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
  const sessions = createAdminSessionStore(database)
  const { credential } = await sessions.issue(author.adminId, BEFORE_KIOSK_CUTOFF)
  const priorSession = await sessions.issue(author.adminId, PRIOR_CHECK_IN)
  const priorActor = { ...author, credential: priorSession.credential }
  const priorCsrf = await sessionCsrf(priorActor.credential)
  const actor = { ...author, credential }
  const csrf = await sessionCsrf(actor.credential)
  const products = createProductStore(database)
  const sessionProduct = await products.create(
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
  const device = await createDeviceStore(database).register(
    actor,
    DOJO,
    { name: '재구매 첫 출석 가상 태블릿' },
    'session-restart-device',
    BEFORE_MIDNIGHT,
  )
  const deviceCredential = randomCredential()
  await rotateDeviceCredential(
    database,
    actor,
    DOJO,
    device.targetId,
    { version: 1, credential: deviceCredential },
    'session-restart-credential',
    BEFORE_MIDNIGHT,
  )
  const history = createMemberHistoryStore(database)
  const queries = createMemberQueryStore(database)
  const savedEnds: { memberId: string; event: MembershipSessionEndHistory }[] = []
  for (const [source, initial, repurchaseType, lastFour, attendanceMode] of [
    ['attendance', 1, 'sessions', '4221', 'none'],
    ['adjustment', 3, 'sessions', '4222', 'none'],
    ['adjustment', 3, 'months', '4223', 'none'],
    ['adjustment', 3, 'months', '4224', 'same-day'],
    ['adjustment', 3, 'months', '4225', 'prior-day'],
  ] as const) {
    const key = `session-end-${source}-${repurchaseType}-${lastFour}`
    const name = `가상 소진 ${lastFour}`
    const priorDay = attendanceMode === 'prior-day'
    const purchasedAt = priorDay ? PRIOR_CHECK_IN : BEFORE_MIDNIGHT
    const buyer = priorDay ? priorActor : actor
    const member = await createMemberRegistrationStore(database).register(
      buyer,
      DOJO,
      { name, phone: `0100012${lastFour}`, registeredDate: FIRST_DATE, note: '' },
      `${key}-member`,
      purchasedAt,
    )
    const purchaseInput: PurchaseInput = {
      productId: sessionProduct.targetId,
      productVersion: 1,
      memberVersion: member.version,
      periodId: null,
      periodVersion: null,
      method: 'cash',
      note: '보존할 가상 결제 메모',
      expectedToday: priorDay ? PRIOR_DAY : END_DATE,
      actualPaidDate: priorDay ? PRIOR_DAY : END_DATE,
      sessionPurchase: {
        startDate: FIRST_DATE,
        endDate: ORIGINAL_END,
        initialRemainingSessions: initial,
        initialRemainingReason: '가상 초기 잔여',
      },
      termsConfirmed: true,
    }
    await createMembershipPurchaseStore(database, 'request').purchase(
      buyer,
      DOJO,
      member.id,
      purchaseInput,
      `${key}-purchase`,
      purchasedAt,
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
    const environment = sessionTestEnvironment(database)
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
      binding = database,
    ) => {
      const respond = path === 'attendances' ? adminAttendanceResponse : memberManagementResponse
      return respond(
        new Request(`${memberUrl}/${path}`, {
          method,
          headers: {
            ...headers,
            ...(now === PRIOR_CHECK_IN
              ? {
                  Cookie: `bjj_admin=${priorActor.credential}`,
                  'X-CSRF-Token': priorCsrf,
                }
              : {}),
            'Content-Type': 'application/json',
            'Idempotency-Key': `${key}-${suffix}`,
          },
          body: JSON.stringify(body),
        }),
        { ...environment, DB: binding },
        { now: () => new Date(now) },
      )
    }
    const checkIn = (suffix: string, now = BEFORE_MIDNIGHT) =>
      mutation('attendances', suffix, { reason: '가상 수동 출석' }, now)
    const checkInKiosk = async (suffix: string, today: string, now: string) => {
      const request = (path: string, body: unknown) =>
        new Request(`${ORIGIN}/api/kiosk/${path}?branchId=${DOJO}`, {
          method: 'POST',
          headers: {
            Origin: ORIGIN,
            Cookie: `bjj_kiosk=${deviceCredential}`,
            'Content-Type': 'application/json',
            'Idempotency-Key': `${key}-${suffix}`,
            [KIOSK_RECEIPT_TERMS_HEADER]: '1',
          },
          body: JSON.stringify(body),
        })
      const kioskEnvironment = { ...environment, TEST_TODAY: today }
      const candidates = await kioskLookupResponse(
        request('member-lookups', { lastFour }),
        kioskEnvironment,
        now,
      )
      assert.equal(candidates.status, 200)
      const { candidates: matches } = parseKioskLookup(await candidates.json())
      assert.equal(matches.length, 1)
      return kioskAttendanceResponse(
        request('check-ins', { selectionToken: matches[0].selectionToken }),
        kioskEnvironment,
        now,
      )
    }
    const earlierAttendance = async () => {
      if (attendanceMode === 'none') return undefined
      const checkedInAt = priorDay ? PRIOR_CHECK_IN : BEFORE_MIDNIGHT
      const original = await checkIn('before-zero-adjustment', checkedInAt)
      assert.equal(original.status, 200)
      const attendance = parseAttendanceReceipt(await original.json(), DOJO)
      assert.equal(attendance.outcome, 'created')
      const duplicate = await checkIn('duplicate-before-adjustment', checkedInAt)
      assert.equal(duplicate.status, 200)
      assert.equal(
        parseAttendanceReceipt(await duplicate.json(), DOJO).attendanceId,
        attendance.attendanceId,
      )
      return attendance
    }
    const earlier = await earlierAttendance()
    const beforeExhaustion = await lookup()
    assert(beforeExhaustion?.currentPeriodVersion)
    const beforeVersion = {
      memberVersion: beforeExhaustion.version,
      periodId: previousPeriod,
      periodVersion: beforeExhaustion.currentPeriodVersion,
    }
    const adjustment = { ...beforeVersion, remainingSessions: 0, reason: ADJUSTMENT_REASON }
    const finish = () =>
      source === 'attendance'
        ? checkIn('last-attendance')
        : mutation('session-adjustments', 'adjust-to-zero', adjustment)
    await verifyEndRollback(database, finish)
    const closingResponses: Response[] = []
    const interleaved = interceptWrite(database, 'INSERT INTO idempotency_requests', async () => {
      closingResponses.push(await finish())
    })
    const staleExtension = await mutation(
      'membership-schedule',
      'stale-extension-after-end',
      { ...beforeVersion, endDate: EXTENSION_END, reason: ADJUSTMENT_REASON },
      BEFORE_MIDNIGHT,
      'PATCH',
      interleaved.database,
    )
    assert.equal(interleaved.intercepted(), true, source)
    assert.equal(closingResponses.length, 1, source)
    const [completed] = closingResponses
    assert.equal(completed.status, 200, source)
    assert.equal(staleExtension.status, 409, source)
    const conflict: unknown = await staleExtension.json()
    assert(isRecord(conflict))
    assert.equal(conflict.code, 'CONFLICT', source)
    const reservedPurchase = await database
      .prepare('SELECT id FROM idempotency_requests WHERE idempotency_key = ?')
      .bind(`${key}-stale-extension-after-end`)
      .first()
    assert.equal(reservedPurchase, null, source)
    const receipt: unknown = await completed.json()
    const repeated = await finish()
    assert.equal(repeated.status, 200, source)
    const replay: unknown = await repeated.json()
    const lastAttendance = source === 'attendance' ? parseAttendanceReceipt(receipt, DOJO) : null
    if (lastAttendance) {
      assert.equal(lastAttendance.outcome, 'created')
      assert.deepEqual(parseAttendanceReceipt(replay, DOJO), { ...lastAttendance, replayed: true })
    }
    const rejected = await checkIn('same-date-before-purchase')
    assert.equal(rejected.status, 409)
    assert.match(await rejected.text(), /MEMBERSHIP_SESSIONS_EXHAUSTED/)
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
    const attendedOnEndDate = source === 'attendance' || earlier?.attendanceDate === END_DATE
    const expiredAttendees = (await directory(true)).members.map(
      ({ memberId, count, status, expired }) => ({ memberId, count, status, expired }),
    )
    assert.deepEqual(
      expiredAttendees,
      attendedOnEndDate
        ? [{ memberId: member.id, count: 1, status: 'expired', expired: true }]
        : [],
      key,
    )
    assert.deepEqual((await directory(false)).members, [], key)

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
    assert.equal(event.beforeRemainingSessions, initial - (earlier ? 1 : 0))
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
      assert.equal(endedHistory.sessionAttendances?.length ?? 0, earlier ? 1 : 0)
    }
    savedEnds.push({ memberId: member.id, event })

    const expiredVersion = {
      memberVersion: ended.version,
      periodId: previousPeriod,
      periodVersion: ended.currentPeriodVersion,
    }
    // #307: 최신 소진 버전을 사용해 폐기된 경로가 아닌 현행 기능의 자격 거절을 확인한다.
    const exhaustedExtension = await mutation(
      'membership-schedule',
      'current-extension-after-end',
      { ...expiredVersion, endDate: EXTENSION_END, reason: ADJUSTMENT_REASON },
      BEFORE_MIDNIGHT,
      'PATCH',
    )
    assert.equal(exhaustedExtension.status, 409, source)
    assert.match(await exhaustedExtension.text(), /현재 이용기간의 변경 자격/, source)
    assert.deepEqual(await lookup(), ended)
    assert.deepEqual(await history.read(actor, DOJO, member.id, 1, BEFORE_MIDNIGHT), endedHistory)
    if (repurchaseType === 'months') {
      const monthlyProduct = await products.create(
        actor,
        DOJO,
        {
          name: `소진 검증 가상 1개월권 ${lastFour}`,
          type: 'months',
          durationMonths: 1,
          weeklyAttendanceDays: priorDay ? 1 : 7,
          isActive: true,
          salesTerms: '',
        },
        `${key}-product`,
        BEFORE_MIDNIGHT,
      )
      const bought = await mutation('purchases', 'purchase-months-same-date', {
        ...expiredVersion,
        productId: monthlyProduct.targetId,
        productVersion: 1,
        method: 'cash',
        note: '소진 당일 가상 개월권',
        expectedToday: END_DATE,
        actualPaidDate: END_DATE,
        termsConfirmed: true,
      } satisfies PurchaseInput)
      assert.equal(bought.status, 200)
      const monthly = await lookup()
      assert(monthly?.membership)
      assert.equal(monthly.status, 'active')
      assert.notEqual(monthly.membership.id, previousPeriod)
      assert.equal(monthly.membership.startDate, END_DATE)
      assert.equal(monthly.membership.terms?.type, 'months')
      const afterMonths = await history.read(actor, DOJO, member.id, 1, BEFORE_MIDNIGHT)
      assert(afterMonths)
      assert.deepEqual(afterMonths.sessionEnds, [event])
      assert.deepEqual(
        afterMonths.purchases.filter((purchase) => purchase.periodId === previousPeriod),
        beforeHistory.purchases,
      )
      assert.deepEqual(
        afterMonths.payments.filter(
          (payment) => payment.purchaseId === beforeHistory.purchases[0]?.id,
        ),
        beforeHistory.payments,
      )
      const monthlyPurchase = afterMonths.purchases.find(
        (purchase) => purchase.periodId === monthly.membership?.id,
      )
      assert.equal(monthlyPurchase?.calculatedStartDate, END_DATE)
      assert.equal(monthlyPurchase.purchasedAt, BEFORE_MIDNIGHT)
      if (priorDay) {
        assert.equal(earlier?.attendanceDate, PRIOR_DAY)
        const attendanceRows = () =>
          database
            .prepare('SELECT id,attendance_date FROM attendances WHERE dojo_id=? AND member_id=?')
            .bind(DOJO, member.id)
            .all()
        const attendanceAudit = () =>
          database
            .prepare(
              "SELECT target_id AS attendanceId FROM audit_logs WHERE dojo_id=? AND member_id=? AND operation='attendance.created' ORDER BY id",
            )
            .bind(DOJO, member.id)
            .all()
        const beforeRejected = await attendanceRows()
        const beforeAudit = await attendanceAudit()
        assert.deepEqual(beforeAudit.results, [{ attendanceId: earlier?.attendanceId }])
        for (const rejection of [
          await checkIn('monthly-week-limit'),
          await checkInKiosk('monthly-kiosk-week-limit', END_DATE, BEFORE_KIOSK_CUTOFF),
        ]) {
          assert.equal(rejection.status, 409)
          assert.match(await rejection.text(), /MEMBERSHIP_WEEKLY_LIMIT/)
        }
        assert.deepEqual((await attendanceRows()).results, beforeRejected.results)
        assert.deepEqual((await attendanceAudit()).results, beforeAudit.results)
        assert.deepEqual(
          await history.read(actor, DOJO, member.id, 1, BEFORE_MIDNIGHT),
          afterMonths,
        )
        continue
      }
      const afterConversion = await checkIn('first-monthly-attendance')
      assert.equal(afterConversion.status, 200)
      const monthlyAttendance = parseAttendanceReceipt(await afterConversion.json(), DOJO)
      assert.equal(monthlyAttendance.outcome, earlier ? 'already_checked_in' : 'created')
      const kioskDuplicate = await checkInKiosk(
        'monthly-kiosk-duplicate',
        END_DATE,
        BEFORE_KIOSK_CUTOFF,
      )
      assert.equal(kioskDuplicate.status, 200)
      const kioskReceipt = parseKioskAttendance(await kioskDuplicate.json())
      assert.equal(kioskReceipt.outcome, 'already_checked_in')
      assert.equal(kioskReceipt.attendanceId, monthlyAttendance.attendanceId)
      if (earlier) {
        assert.equal(monthlyAttendance.attendanceId, earlier.attendanceId)
        const originalReplay = await checkIn('before-zero-adjustment')
        assert.equal(originalReplay.status, 200)
        assert.deepEqual(parseAttendanceReceipt(await originalReplay.json(), DOJO), {
          ...earlier,
          replayed: true,
        })
      }
      const attendanceRow = await database
        .prepare(
          `SELECT id, contract_period_id AS periodId, contract_type AS contractType
          FROM attendances WHERE dojo_id=? AND member_id=? AND attendance_date=?`,
        )
        .bind(DOJO, member.id, END_DATE)
        .all()
      assert.deepEqual(attendanceRow.results, [
        {
          id: monthlyAttendance.attendanceId,
          periodId: earlier ? previousPeriod : monthly.membership.id,
          contractType: earlier ? 'sessions' : 'months',
        },
      ])
      assert.deepEqual(
        (await history.read(actor, DOJO, member.id, 1, BEFORE_MIDNIGHT))?.sessionEnds,
        [event],
      )
      continue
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

    const concurrentPurchases = await Promise.all([
      repair(RESTART_DATE, 'purchase-restart-date'),
      repair(RESTART_DATE, 'purchase-restart-race'),
    ])
    assert.deepEqual(concurrentPurchases.map(({ status }) => status).sort(), [200, 409])
    const winnerIndex = concurrentPurchases.findIndex(({ status }) => status === 200)
    const winnerSuffix = ['purchase-restart-date', 'purchase-restart-race'][winnerIndex]
    const originalPurchaseReceipt: unknown = await concurrentPurchases[winnerIndex].json()
    const purchaseReplay = await repair(RESTART_DATE, winnerSuffix)
    assert.equal(purchaseReplay.status, 200)
    assert.deepEqual(await purchaseReplay.json(), originalPurchaseReceipt)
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
    const nextPurchase = await mutation('purchases', 'second-before-start', {
      ...purchaseInput,
      memberVersion: upcoming.version,
      periodId: upcoming.membership.id,
      periodVersion: upcoming.currentPeriodVersion,
      sessionPurchase: { startDate: '2027-02-01', endDate: '2027-02-28' },
    })
    assert.equal(nextPurchase.status, 409)
    assert.match(await nextPurchase.text(), /MEMBERSHIP_ADVANCE_PURCHASE_BLOCKED/)
    const oldDayCheckIn = await checkIn('same-date-after-purchase')
    assert.equal(oldDayCheckIn.status, 409)
    assert.match(await oldDayCheckIn.text(), /MEMBERSHIP_NOT_STARTED/)
    const replayAfterPurchase = await finish()
    assert.equal(replayAfterPurchase.status, 200)
    assert.deepEqual(await replayAfterPurchase.json(), replay)
    assert.deepEqual((await lookup())?.membership?.terms, upcoming.membership.terms)

    const checkInManuallyOnRestart = async () => {
      const response = await checkIn('first-new-day', AT_MIDNIGHT)
      assert.equal(response.status, 200)
      return parseAttendanceReceipt(await response.json(), DOJO)
    }
    const checkInKioskOnRestart = async () => {
      const response = await checkInKiosk('first-new-day-kiosk', RESTART_DATE, AT_MIDNIGHT)
      assert.equal(response.status, 200)
      return parseKioskAttendance(await response.json())
    }
    const firstNew =
      source === 'adjustment' ? await checkInKioskOnRestart() : await checkInManuallyOnRestart()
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
    '인증 D1 횟수 소진: 출석·조정 원자 롤백, 즉시 만료·오래된 연장 차단, 당일 개월권·다음 날 횟수권 시작, 첫 차감과 이전 이력 보존 확인.',
  )
  await verifyAttendanceDuringBlockedPurchase(database, actor, sessionProduct.targetId)
  return savedEnds
}
