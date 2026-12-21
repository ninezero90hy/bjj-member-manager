import assert from 'node:assert/strict'
import type {
  D1Database,
  D1PreparedStatement,
  D1SessionConstraint,
} from '@cloudflare/workers-types'
import { readDatabaseSnapshot } from './database/local-backup.ts'
import { createAdminSessionStore } from '../workers/auth/sessions.ts'
import { createMemberRegistrationStore } from '../workers/members/registration.ts'
import { createMembershipPurchaseStore } from '../workers/memberships/purchases.ts'
import { createMembershipRefundStore } from '../workers/memberships/refunds.ts'
import { createMembershipAdjustmentStore } from '../workers/memberships/adjustments.ts'
import { createMembershipSessionAdjustmentStore } from '../workers/memberships/session-adjustments.ts'
import { createProductStore } from '../workers/products/store.ts'
import { createAdminAttendanceStore } from '../workers/attendance/admin-store.ts'
import { PURCHASE_START_OVERLAP_CODE } from '../src/domain/membershipPurchase.ts'
import { AuthError } from '../workers/auth/http.ts'

const dojoId = 'rouge-suwon'
const adminId = 'audit-259-purchase-synthetic-admin'
const firstDay = '2026-11-01'
const reason = '구매 날짜 격리 검증'
const instant = (day: string) => `${day}T03:00:00.000Z`
const issuedAt = instant(firstDay)

export async function verifyPurchaseHistoryBoundaries(database: D1Database) {
  await database
    .prepare(
      "INSERT INTO admins(id,google_sub,role,created_at,updated_at) VALUES (?,?,'super_admin',?,?)",
    )
    .bind(adminId, adminId, issuedAt, issuedAt)
    .run()
  async function actorAt(day: string) {
    const { credential } = await createAdminSessionStore(database).issue(adminId, instant(day))
    return { adminId, credential, version: 1 }
  }
  const productActor = await actorAt(firstDay)
  const products = createProductStore(database)
  const months = await products.create(
    productActor,
    dojoId,
    {
      name: '가상 1개월권',
      type: 'months',
      durationMonths: 1,
      weeklyAttendanceDays: 7,
      isActive: true,
      salesTerms: '',
    },
    'audit259-product-months',
    issuedAt,
  )
  const sessions = await products.create(
    productActor,
    dojoId,
    { name: '가상 5회권', type: 'sessions', totalSessions: 5, isActive: true, salesTerms: '' },
    'audit259-sessions',
    issuedAt,
  )
  const store = {
    members: createMemberRegistrationStore(database),
    purchases: createMembershipPurchaseStore(database, 'request'),
    refunds: createMembershipRefundStore(database),
    adjustments: createMembershipAdjustmentStore(database, 'request'),
    remaining: createMembershipSessionAdjustmentStore(database, 'request'),
    attendance: createAdminAttendanceStore(database),
  }
  const loadVersion = async (id: string) => {
    const version = await database
      .prepare(
        'SELECT m.version AS memberVersion, p.id AS periodId, p.version AS periodVersion FROM members m LEFT JOIN membership_periods p ON m.current_period_id=p.id AND p.dojo_id=m.dojo_id AND p.member_id=m.id WHERE m.dojo_id=? AND m.id=?',
      )
      .bind(dojoId, id)
      .first<{ memberVersion: number; periodId: string | null; periodVersion: number | null }>()
    assert(version)
    return version
  }
  const fixtures = new Map<string, string>()
  async function member(label: string, remaining: number, endDay = '2026-12-20') {
    const actor = await actorAt(firstDay)
    const registered = await store.members.register(
      actor,
      dojoId,
      { name: `가상 날짜 회원 ${label}`, phone: '01000000001', registeredDate: firstDay, note: '' },
      `${label}-member`,
      issuedAt,
    )
    fixtures.set(label, registered.id)
    await buy(label, firstDay, 'sessions', firstDay, endDay, remaining)
    return registered.id
  }
  const memberId = (label: string) => {
    const id = fixtures.get(label)
    assert(id)
    return id
  }
  async function buy(
    label: string,
    day: string,
    type: 'sessions' | 'months',
    startDay?: string,
    endDay = '2026-12-31',
    remaining?: number,
    existingActor?: Awaited<ReturnType<typeof actorAt>>,
    purchaseDatabase: D1Database = database,
  ) {
    if (type === 'sessions') assert(startDay)
    const actor = existingActor ?? (await actorAt(day))
    const id = memberId(label)
    const version = await loadVersion(id)
    assert(version)
    return createMembershipPurchaseStore(purchaseDatabase, 'request').purchase(
      actor,
      dojoId,
      id,
      {
        ...version,
        productId: type === 'sessions' ? sessions.targetId : months.targetId,
        productVersion: 1,
        method: 'cash',
        note: '',
        expectedToday: day,
        actualPaidDate: day,
        termsConfirmed: true,
        ...(type === 'months' && startDay ? { startDate: startDay } : {}),
        ...(type === 'sessions'
          ? {
              sessionPurchase: {
                startDate: startDay ?? '',
                endDate: endDay,
                ...(remaining === undefined
                  ? {}
                  : {
                      initialRemainingSessions: remaining,
                      initialRemainingReason: '가상 이관 잔여',
                    }),
              },
            }
          : {}),
      },
      `${label}-buy-${day}-${type}-${startDay ?? 'default'}`,
      instant(day),
    )
  }
  async function refund(label: string, day: string) {
    const id = memberId(label)
    const actor = await actorAt(day)
    const version = await loadVersion(id)
    assert(version.periodId && version.periodVersion !== null)
    return store.refunds.refund(
      actor,
      dojoId,
      id,
      {
        ...version,
        periodId: version.periodId,
        periodVersion: version.periodVersion,
        refundDate: day,
        reason,
      },
      `${label}-refund`,
      instant(day),
    )
  }
  async function exhaust(label: string, day: string) {
    const id = memberId(label)
    const actor = await actorAt(day)
    return store.remaining.adjust(
      actor,
      dojoId,
      id,
      { ...(await loadVersion(id)), remainingSessions: 0, reason },
      `${label}-exhaust`,
      instant(day),
    )
  }
  async function rejected(
    label: string,
    attempt: () => Promise<unknown>,
    expected: string = PURCHASE_START_OVERLAP_CODE,
  ) {
    const before = await readDatabaseSnapshot(database)
    await assert.rejects(
      attempt,
      (error: unknown) =>
        error instanceof AuthError && error.status === 409 && error.code === expected,
    )
    assert.deepEqual(await readDatabaseSnapshot(database), before)
    console.log(`${label}: ${expected}; unchanged=true`)
  }
  const overlap = await member('archived-overlap', 2, '2026-11-30')
  await buy('archived-overlap', '2026-12-01', 'months')
  const adjustActor = await actorAt('2026-12-01')
  const overlapVersion = await loadVersion(overlap)
  assert(overlapVersion.periodId && overlapVersion.periodVersion !== null)
  const overlapPeriod = {
    ...overlapVersion,
    periodId: overlapVersion.periodId,
    periodVersion: overlapVersion.periodVersion,
  }
  // 레거시 과거 계약의 끝이 현재 개월권 첫날과 맞닿는 경우를 합성한다.
  await database
    .prepare(
      `UPDATE membership_periods SET end_date='2026-12-01'
    WHERE dojo_id=? AND member_id=? AND id<>? AND membership_type='sessions'`,
    )
    .bind(dojoId, overlap, overlapPeriod.periodId)
    .run()
  await rejected(
    '2 months adjustment overlaps an archived unrefunded session period',
    () =>
      store.adjustments.adjust(
        adjustActor,
        dojoId,
        overlap,
        { ...overlapPeriod, endDate: '2026-12-30', reason },
        'audit259-archived-overlap-adjust',
        instant('2026-12-01'),
      ),
    'CONFLICT',
  )

  const exhausted = 'exhausted-refund'
  await member(exhausted, 2)
  await exhaust(exhausted, '2026-12-13')
  await refund(exhausted, '2026-12-13')
  const exhaustedActor = await actorAt('2026-12-13')
  await rejected('3 same-day new sessions after exhaustion and direct refund', () =>
    buy(exhausted, '2026-12-13', 'sessions', '2026-12-13', '2026-12-31', undefined, exhaustedActor),
  )
  const exhaustedBefore = await loadVersion(memberId(exhausted))
  await buy(exhausted, '2026-12-14', 'sessions', '2026-12-14')
  assert.notEqual((await loadVersion(memberId(exhausted))).periodId, exhaustedBefore.periodId)
  assert.deepEqual(
    await database
      .prepare(
        'SELECT sessions_ended_on AS ended,remaining_sessions AS remaining,status FROM membership_periods WHERE id=?',
      )
      .bind(exhaustedBefore.periodId)
      .first(),
    { ended: '2026-12-13', remaining: 0, status: 'refunded' },
  )

  const intervening = 'intervening-refund'
  await member(intervening, 2)
  await exhaust(intervening, '2026-12-13')
  await buy(intervening, '2026-12-13', 'months')
  await refund(intervening, '2026-12-13')
  const interveningActor = await actorAt('2026-12-13')
  await rejected('3 same-day new sessions after exhaustion and intervening months refund', () =>
    buy(
      intervening,
      '2026-12-13',
      'sessions',
      '2026-12-13',
      '2026-12-31',
      undefined,
      interveningActor,
    ),
  )
  const interveningBefore = await loadVersion(memberId(intervening))
  await buy(intervening, '2026-12-14', 'sessions', '2026-12-14')
  assert.notEqual((await loadVersion(memberId(intervening))).periodId, interveningBefore.periodId)
  const interveningEnds = await database
    .prepare(
      'SELECT sessions_ended_on AS ended,remaining_sessions AS remaining FROM membership_periods WHERE dojo_id=? AND member_id=? AND sessions_ended_on IS NOT NULL',
    )
    .bind(dojoId, memberId(intervening))
    .all()
  assert.deepEqual(interveningEnds.results, [{ ended: '2026-12-13', remaining: 0 }])

  const attendanceLabel = 'ordinary-refund'
  const attended = await member(attendanceLabel, 3)
  const attendanceActor = await actorAt('2026-12-03')
  await store.attendance.checkIn(
    attendanceActor,
    dojoId,
    attended,
    { reason },
    'audit259-attended-before-refund',
    '2026-12-03',
    instant('2026-12-03'),
  )
  await refund(attendanceLabel, '2026-12-05')
  const ordinaryActor = await actorAt('2026-12-05')
  await rejected('3A new sessions overlap a used day before ordinary refund', () =>
    buy(
      attendanceLabel,
      '2026-12-05',
      'sessions',
      '2026-12-03',
      '2026-12-31',
      undefined,
      ordinaryActor,
    ),
  )
  const dateExpired = 'date-expired-intervening-refund'
  await member(dateExpired, 2, '2026-11-30')
  await buy(dateExpired, '2026-12-01', 'months')
  await refund(dateExpired, '2026-12-01')
  const dateExpiredActor = await actorAt('2026-12-01')
  await rejected(
    '3 archived date-expired 2 sessions block retroactive purchase after intervening months refund',
    () =>
      buy(
        dateExpired,
        '2026-12-01',
        'sessions',
        '2026-11-15',
        '2026-12-31',
        undefined,
        dateExpiredActor,
      ),
  )
  for (const [label, remaining] of [
    ['purchase-after-calendar-expiry', 2],
    ['purchase-after-imported-zero-expiry', 0],
  ] as const) {
    const id = await member(label, remaining, '2026-12-31')
    const previous = await loadVersion(id)
    const yearEndActor = await actorAt('2026-12-31')
    const before = await readDatabaseSnapshot(database)
    await assert.rejects(
      () =>
        buy(label, '2026-12-31', 'sessions', '2027-01-01', '2027-01-31', undefined, yearEndActor),
      { code: 'MEMBERSHIP_ADVANCE_PURCHASE_BLOCKED' },
    )
    assert.deepEqual(await readDatabaseSnapshot(database), before)
    await buy(label, '2027-01-01', 'sessions', '2027-01-01', '2027-01-31')
    assert.notEqual((await loadVersion(id)).periodId, previous.periodId)
    const old = await database
      .prepare(
        'SELECT remaining_sessions AS remaining, sessions_ended_on AS endedOn FROM membership_periods WHERE id=?',
      )
      .bind(previous.periodId)
      .first()
    assert.deepEqual(old, { remaining, endedOn: null })
  }
  for (const [label, registeredDay, startDay] of [
    ['purchase-requested-later-start', '2026-12-21', '2027-01-01'],
    ['purchase-recorded-late', '2027-01-05', '2026-12-22'],
  ] as const) {
    const id = await member(label, 2, '2026-12-31')
    const previous = await loadVersion(id)
    await exhaust(label, '2026-12-21')
    await buy(label, registeredDay, 'sessions', startDay, '2027-01-31')
    const current = await loadVersion(id)
    assert.notEqual(current.periodId, previous.periodId)
    const purchase = await database
      .prepare(
        `SELECT calculated_start_date AS startDay, purchased_at AS registeredAt,
        initial_remaining_sessions AS remaining FROM membership_purchases WHERE period_id=?`,
      )
      .bind(current.periodId)
      .first()
    assert.deepEqual(purchase, { startDay, registeredAt: instant(registeredDay), remaining: 5 })
  }
  console.log('횟수권 자연 만료·이관 0회 연도 경계, 늦은 시작일과 지연 등록 기록 검증 통과.')

  const activeSessions = await member('positive-renewal', 2)
  const advanceInput = {
    ...(await loadVersion(activeSessions)),
    productId: sessions.targetId,
    productVersion: 1,
    method: 'cash' as const,
    note: '',
    expectedToday: '2026-12-05',
    actualPaidDate: '2026-12-05',
    termsConfirmed: true as const,
    sessionPurchase: { startDate: '2026-12-21', endDate: '2027-01-20' },
  }
  const advanceActor = await actorAt('2026-12-05')
  const beforeAdvance = await readDatabaseSnapshot(database)
  for (const key of ['advance-attempt', 'advance-retry', 'advance-attempt']) {
    await assert.rejects(
      () =>
        store.purchases.purchase(
          advanceActor,
          dojoId,
          activeSessions,
          advanceInput,
          key,
          instant('2026-12-05'),
        ),
      { code: 'MEMBERSHIP_ADVANCE_PURCHASE_BLOCKED' },
    )
  }
  assert.deepEqual(await readDatabaseSnapshot(database), beforeAdvance)

  // 최초 구매 스냅샷 이후 권한을 철회하고 거절 뒤 업무 원장이 그대로인지 확인한다.
  const authorizationFailures: string[] = []
  for (const boundary of ['before-history', 'before-replay'] as const) {
    const label = `authorization-${boundary}`
    const id = await member(label, 3, '2026-11-30')
    const actor = await actorAt('2026-12-01')
    const input = {
      ...(await loadVersion(id)),
      productId: sessions.targetId,
      productVersion: 1,
      method: 'cash' as const,
      note: '',
      expectedToday: '2026-12-01',
      actualPaidDate: '2026-12-01',
      termsConfirmed: true as const,
      sessionPurchase: { startDate: '2026-12-01', endDate: '2026-12-31' },
    }
    const key = `${label}-purchase-key`
    let insertedReplay = false
    let revoked = false
    let afterRevocation: Awaited<ReturnType<typeof readDatabaseSnapshot>> | undefined
    const insertReplay = async () => {
      if (boundary === 'before-replay' && !insertedReplay) {
        insertedReplay = true
        await store.purchases.purchase(actor, dojoId, id, input, key, instant('2026-12-01'))
      }
    }
    const revoke = async () => {
      if (revoked) return
      revoked = true
      await database
        .prepare('UPDATE admins SET disabled_at=? WHERE id=?')
        .bind(issuedAt, adminId)
        .run()
      afterRevocation = await readDatabaseSnapshot(database)
    }
    const racingDatabase = new Proxy(database, {
      get(target, property, receiver) {
        if (property !== 'withSession') return Reflect.get(target, property, receiver)
        return (constraint: D1SessionConstraint) => {
          const session = target.withSession(constraint)
          return new Proxy(session, {
            get(sessionTarget, sessionProperty, sessionReceiver) {
              if (sessionProperty === 'batch') {
                return async (statements: D1PreparedStatement[]) => {
                  // 수정본은 권한·이력·재확인을 한 batch로 읽는다.
                  if (statements.length === 3 && !revoked) {
                    await insertReplay()
                    if (boundary === 'before-history') await revoke()
                    const result = await sessionTarget.batch(statements)
                    if (boundary === 'before-replay') await revoke()
                    return result
                  }
                  return sessionTarget.batch(statements)
                }
              }
              if (sessionProperty !== 'prepare')
                return Reflect.get(sessionTarget, sessionProperty, sessionReceiver)
              return (sql: string) => {
                const statement = sessionTarget.prepare(sql)
                const isHistory = sql.includes('SELECT NOT EXISTS')
                const isReplay = sql.includes('SELECT id AS replayId')
                if (!isHistory && !isReplay) return statement
                return new Proxy(statement, {
                  get(statementTarget, statementProperty, statementReceiver) {
                    if (statementProperty !== 'bind')
                      return Reflect.get(statementTarget, statementProperty, statementReceiver)
                    return (...bindings: unknown[]) => {
                      const bound = statementTarget.bind(...bindings)
                      return new Proxy(bound, {
                        get(boundTarget, boundProperty, boundReceiver) {
                          if (boundProperty !== 'first')
                            return Reflect.get(boundTarget, boundProperty, boundReceiver)
                          return async () => {
                            if (isHistory) {
                              await insertReplay()
                              if (boundary === 'before-history') await revoke()
                            }
                            if (isReplay && boundary === 'before-replay') await revoke()
                            return boundTarget.first()
                          }
                        },
                      })
                    }
                  },
                })
              }
            },
          })
        }
      },
    })
    try {
      await assert.rejects(
        () =>
          createMembershipPurchaseStore(racingDatabase, 'request').purchase(
            actor,
            dojoId,
            id,
            input,
            key,
            instant('2026-12-01'),
          ),
        (error: unknown) =>
          error instanceof AuthError && error.status === 403 && error.code === 'FORBIDDEN',
      )
    } catch (error) {
      authorizationFailures.push(`${label}: ${String(error)}`)
      console.error(authorizationFailures.at(-1))
    }
    assert(revoked && afterRevocation)
    if (boundary === 'before-replay') assert(insertedReplay)
    assert.deepEqual(await readDatabaseSnapshot(database), afterRevocation)
    if (authorizationFailures.length === 0) console.log(`${label}: FORBIDDEN; unchanged=true`)
    await database.prepare('UPDATE admins SET disabled_at=NULL WHERE id=?').bind(adminId).run()
  }
  assert.deepEqual(authorizationFailures, [])

  const retryId = await member('history-replay-race', 3, '2026-11-30')
  const retryActor = await actorAt('2026-12-01')
  const retryInput = {
    ...(await loadVersion(retryId)),
    productId: sessions.targetId,
    productVersion: 1,
    method: 'cash' as const,
    note: '',
    expectedToday: '2026-12-01',
    actualPaidDate: '2026-12-01',
    termsConfirmed: true as const,
    sessionPurchase: { startDate: '2026-12-01', endDate: '2026-12-31' },
  }
  let replayRace = false
  let firstRaceReceipt: Awaited<ReturnType<typeof store.purchases.purchase>> | undefined
  const replayDb = new Proxy(database, {
    get(target, property, receiver) {
      if (property !== 'withSession') return Reflect.get(target, property, receiver)
      return (constraint: D1SessionConstraint) => {
        const session = target.withSession(constraint)
        return new Proxy(session, {
          get(sessionTarget, sessionProperty, sessionReceiver) {
            if (sessionProperty !== 'batch')
              return Reflect.get(sessionTarget, sessionProperty, sessionReceiver)
            return async (statements: D1PreparedStatement[]) => {
              if (statements.length === 3 && !replayRace) {
                replayRace = true
                firstRaceReceipt = await store.purchases.purchase(
                  retryActor,
                  dojoId,
                  retryId,
                  retryInput,
                  'history-replay-race-key',
                  instant('2026-12-01'),
                )
              }
              return sessionTarget.batch(statements)
            }
          },
        })
      }
    },
  })
  const replayRaceReceipt = await createMembershipPurchaseStore(replayDb, 'request').purchase(
    retryActor,
    dojoId,
    retryId,
    retryInput,
    'history-replay-race-key',
    instant('2026-12-01'),
  )
  assert(replayRace && firstRaceReceipt)
  assert.deepEqual(replayRaceReceipt, firstRaceReceipt)

  const replaySnapshot = await readDatabaseSnapshot(database)
  await assert.rejects(
    () =>
      store.purchases.purchase(
        retryActor,
        dojoId,
        retryId,
        { ...retryInput, note: '변경된 요청' },
        'history-replay-race-key',
        instant('2026-12-01'),
      ),
    (error: unknown) =>
      error instanceof AuthError && error.status === 409 && error.code === 'CONFLICT',
  )
  assert.deepEqual(await readDatabaseSnapshot(database), replaySnapshot)
  await database.prepare('UPDATE admins SET disabled_at=? WHERE id=?').bind(issuedAt, adminId).run()
  const disabledReplaySnapshot = await readDatabaseSnapshot(database)
  await assert.rejects(
    () =>
      store.purchases.purchase(
        retryActor,
        dojoId,
        retryId,
        retryInput,
        'history-replay-race-key',
        instant('2026-12-01'),
      ),
    (error: unknown) =>
      error instanceof AuthError && error.status === 403 && error.code === 'FORBIDDEN',
  )
  assert.deepEqual(await readDatabaseSnapshot(database), disabledReplaySnapshot)
  await database.prepare('UPDATE admins SET disabled_at=NULL WHERE id=?').bind(adminId).run()
  console.log('same-key replay, changed payload conflict, and revoked replay: unchanged=true')

  // 이력 조회가 끝난 뒤, 예약 직전에 별도 쓰기가 들어오는 순서를 강제로 만든다.
  async function race(label: string, insert: (id: string) => Promise<void>) {
    const id = await member(label, 3)
    const raceActor = await actorAt('2026-12-03')
    await store.attendance.checkIn(
      raceActor,
      dojoId,
      id,
      { reason },
      `${label}-attendance`,
      '2026-12-03',
      instant('2026-12-03'),
    )
    await refund(label, '2026-12-05')
    const purchaseActor = await actorAt('2026-12-05')
    let intercepted = false
    let afterConcurrent: Awaited<ReturnType<typeof readDatabaseSnapshot>> | undefined
    const racingDb = new Proxy(database, {
      get(target, property, receiver) {
        if (property !== 'withSession') return Reflect.get(target, property, receiver)
        return (constraint: D1SessionConstraint) => {
          const session = target.withSession(constraint)
          return new Proxy(session, {
            get(sessionTarget, sessionProperty, sessionReceiver) {
              if (sessionProperty !== 'batch')
                return Reflect.get(sessionTarget, sessionProperty, sessionReceiver)
              return async (statements: D1PreparedStatement[]) => {
                if (statements.length > 4 && !intercepted) {
                  intercepted = true
                  await insert(id)
                  afterConcurrent = await readDatabaseSnapshot(database)
                }
                return sessionTarget.batch(statements)
              }
            },
          })
        }
      },
    })
    await assert.rejects(
      () =>
        buy(
          label,
          '2026-12-05',
          'sessions',
          '2026-12-04',
          '2026-12-31',
          undefined,
          purchaseActor,
          racingDb,
        ),
      (error: unknown) => error instanceof Error && 'status' in error && error.status === 409,
    )
    assert(intercepted && afterConcurrent)
    assert.deepEqual(await readDatabaseSnapshot(database), afterConcurrent)
  }
  await race('race-history-period', async (id) => {
    await database
      .prepare(
        `INSERT INTO membership_periods
      (id, dojo_id, member_id, start_date, end_date, created_at, updated_at, membership_type, weekly_attendance_days, remaining_sessions)
      VALUES ('race-history-period-row', ?, ?, '2026-11-01', '2026-12-04', ?, ?, 'sessions', NULL, 2)`,
      )
      .bind(dojoId, id, issuedAt, issuedAt)
      .run()
  })
  await race('race-history-attendance', async (id) => {
    await database
      .prepare(
        `INSERT INTO attendances
      (id,dojo_id,member_id,attendance_date,checked_in_at,source,created_by_admin_id,reason,created_at,
       contract_period_id,contract_product_id,contract_type,weekly_attendance_days,attended_week_days,remaining_sessions_after,contract_receipt_json)
      SELECT 'race-history-attendance-row',dojo_id,member_id,'2026-12-04',?,source,created_by_admin_id,reason,?,
       contract_period_id,contract_product_id,contract_type,weekly_attendance_days,attended_week_days,remaining_sessions_after,contract_receipt_json
      FROM attendances WHERE dojo_id=? AND member_id=? AND attendance_date='2026-12-03'`,
      )
      .bind(instant('2026-12-04'), instant('2026-12-04'), dojoId, id)
      .run()
  })

  const ordinaryAllowed = 'ordinary-refund-next-day'
  const permitted = await member(ordinaryAllowed, 3)
  const beforeRefund = await loadVersion(permitted)
  const validAttendanceActor = await actorAt('2026-12-03')
  await store.attendance.checkIn(
    validAttendanceActor,
    dojoId,
    permitted,
    { reason },
    'audit259-valid-attendance-before-refund',
    '2026-12-03',
    instant('2026-12-03'),
  )
  await refund(ordinaryAllowed, '2026-12-05')
  await buy(ordinaryAllowed, '2026-12-05', 'sessions', '2026-12-04')
  const afterRefund = await loadVersion(permitted)
  assert.notEqual(afterRefund.periodId, beforeRefund.periodId)
  const preserved = await database
    .prepare(
      'SELECT p.status, p.end_date AS endDate, p.remaining_sessions AS remaining, (SELECT count(*) FROM attendances a WHERE a.dojo_id=p.dojo_id AND a.member_id=p.member_id AND a.contract_period_id=p.id) AS attendanceCount FROM membership_periods p WHERE p.dojo_id=? AND p.member_id=? AND p.id=?',
    )
    .bind(dojoId, permitted, beforeRefund.periodId)
    .first()
  const newPeriod = await database
    .prepare(
      'SELECT start_date AS startDate, remaining_sessions AS remaining FROM membership_periods WHERE dojo_id=? AND member_id=? AND id=?',
    )
    .bind(dojoId, permitted, afterRefund.periodId)
    .first()
  assert.deepEqual(preserved, {
    status: 'refunded',
    endDate: '2026-12-20',
    remaining: 2,
    attendanceCount: 1,
  })
  assert.deepEqual(newPeriod, { startDate: '2026-12-04', remaining: 5 })
  console.log('3A next day after last attendance is valid; old 2 and new 5 remain independent')

  const legacy = 'ordinary-refund-legacy-attendance'
  const legacyId = await member(legacy, 3)
  await database
    .prepare(
      `INSERT INTO attendances
    (id,dojo_id,member_id,attendance_date,checked_in_at,source,created_by_admin_id,reason,created_at)
    VALUES ('legacy-unlinked-attendance',?,?,'2026-12-03',?,'admin',?,?,?)`,
    )
    .bind(dojoId, legacyId, instant('2026-12-03'), adminId, reason, instant('2026-12-03'))
    .run()
  await refund(legacy, '2026-12-05')
  const legacyActor = await actorAt('2026-12-05')
  await rejected('3A legacy attendance within the refunded period protects its actual day', () =>
    buy(legacy, '2026-12-05', 'sessions', '2026-12-03', '2026-12-31', undefined, legacyActor),
  )
  await buy(legacy, '2026-12-05', 'sessions', '2026-12-04', '2026-12-31', undefined, legacyActor)

  const migration = 'migration-zero-from-start'
  const migrated = await member(migration, 0, '2026-11-30')
  const migratedPeriod = await loadVersion(migrated)
  const migratedActor = await actorAt('2026-12-01')
  await rejected('10 imported zero uses recorded period end without inventing exhaustion', () =>
    buy(migration, '2026-12-01', 'sessions', '2026-11-30', '2026-12-31', undefined, migratedActor),
  )
  await buy(migration, '2026-12-01', 'sessions', '2026-12-01')
  const savedImport = await database
    .prepare(
      'SELECT sessions_ended_on AS ended, end_date AS endDate, remaining_sessions AS remaining FROM membership_periods WHERE dojo_id=? AND member_id=? AND id=?',
    )
    .bind(dojoId, migrated, migratedPeriod.periodId)
    .first()
  assert.deepEqual(savedImport, { ended: null, endDate: '2026-11-30', remaining: 0 })
  console.log('10 recorded imported zero period remains unchanged; next day purchase is valid')
  const importedForMonths = 'migration-zero-months-overlap'
  await member(importedForMonths, 0, '2026-11-30')
  const importedMonthsActor = await actorAt('2026-11-20')
  await rejected(
    '2 monthly same-day exception requires recorded actual exhaustion, imported zero remains bounded by its recorded end',
    () =>
      buy(
        importedForMonths,
        '2026-11-20',
        'months',
        undefined,
        undefined,
        undefined,
        importedMonthsActor,
      ),
    'MEMBERSHIP_ADVANCE_PURCHASE_BLOCKED',
  )
  const importedMonthsBefore = await loadVersion(memberId(importedForMonths))
  await buy(importedForMonths, '2026-12-01', 'months')
  const importedMonthsAfter = await loadVersion(memberId(importedForMonths))
  assert.notEqual(importedMonthsAfter.periodId, importedMonthsBefore.periodId)
  assert.deepEqual(
    await database
      .prepare(
        'SELECT sessions_ended_on AS ended,end_date AS endDate,remaining_sessions AS remaining FROM membership_periods WHERE id=?',
      )
      .bind(importedMonthsBefore.periodId)
      .first(),
    { ended: null, endDate: '2026-11-30', remaining: 0 },
  )
}
