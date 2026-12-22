import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import type {
  D1Database,
  D1PreparedStatement,
  D1SessionConstraint,
} from '@cloudflare/workers-types'
import { getPlatformProxy, unstable_splitSqlQuery } from 'wrangler'
import { createAdminSessionStore } from '../workers/auth/sessions.ts'
import { isRecord } from '../workers/auth/http.ts'
import { sessionCsrf } from '../workers/auth/access.ts'
import { createAdminAttendanceStore } from '../workers/attendance/admin-store.ts'
import { createMemberQueryStore } from '../workers/members/queries.ts'
import { createMemberRegistrationStore } from '../workers/members/registration.ts'
import { memberManagementResponse } from '../workers/members/router.ts'
import { createProductStore } from '../workers/products/store.ts'

const DOJO = 'dates-gym'
const ORIGIN = 'http://localhost:5173'
const TODAY = '2026-12-22'
const now = (day: string) => `${day}T04:00:00.000Z`
function beforeReservedWrite(
  database: D1Database,
  minimumStatements: number,
  complete: () => Promise<void>,
) {
  let intercepted = false
  return new Proxy(database, {
    get(target, property, receiver) {
      if (property !== 'withSession') return Reflect.get(target, property, receiver)
      return (constraint: D1SessionConstraint) => {
        const session = target.withSession(constraint)
        return new Proxy(session, {
          get(session, property, receiver) {
            if (property !== 'batch') return Reflect.get(session, property, receiver)
            return async (statements: D1PreparedStatement[]) => {
              if (!intercepted && statements.length >= minimumStatements) {
                intercepted = true
                await complete()
              }
              return session.batch(statements)
            }
          },
        })
      }
    },
  })
}

const platform = await getPlatformProxy<{ DB: D1Database }>({
  configPath: 'wrangler.jsonc',
  environment: 'test',
  envFiles: ['.env.worker.example'],
  persist: false,
  remoteBindings: false,
})
try {
  const database = platform.env.DB
  const directory = new URL('../migrations/', import.meta.url)
  for (const name of (await readdir(directory)).filter((file) => file.endsWith('.sql')).sort()) {
    const sql = await readFile(new URL(name, directory), 'utf8')
    await database.batch(
      unstable_splitSqlQuery(sql).map((statement) => database.prepare(statement)),
    )
  }
  await database
    .prepare('INSERT INTO dojos(id,slug,name,created_at,updated_at) VALUES (?,?,?,?,?)')
    .bind(DOJO, DOJO, '가상 지점', now(TODAY), now(TODAY))
    .run()

  async function actor(id: string, day: string, permitted = true, issuedAt = now(day)) {
    await database
      .prepare(
        `INSERT INTO admins(id,google_sub,role,created_at,updated_at)
      VALUES (?,?,'branch_admin',?,?) ON CONFLICT(id) DO NOTHING`,
      )
      .bind(id, id, now(day), now(day))
      .run()
    if (permitted)
      await database
        .prepare(
          `INSERT INTO admin_dojo_permissions (admin_id,dojo_id,created_at)
        VALUES (?,?,?) ON CONFLICT DO NOTHING`,
        )
        .bind(id, DOJO, now(day))
        .run()
    const { credential } = await createAdminSessionStore(database).issue(id, issuedAt)
    return { adminId: id, version: 1, credential }
  }

  const original = await actor('dates-original', TODAY)
  const correction = await actor('dates-correction', TODAY)
  const unauthorized = await actor('dates-no-permission', TODAY, false)
  const product = await createProductStore(database).create(
    original,
    DOJO,
    {
      name: '가상 주 3일 1개월권',
      type: 'months',
      weeklyAttendanceDays: 3,
      durationMonths: 1,
      salesTerms: '',
      isActive: true,
    },
    crypto.randomUUID(),
    now(TODAY),
  )

  const registration = createMemberRegistrationStore(database)
  const reader = createMemberQueryStore(database)
  const environment = {
    DB: database,
    APP_ENV: 'test',
    AUTH_ENABLED: 'true',
    GOOGLE_CLIENT_ID: 'synthetic-local-client',
    AUTH_ORIGIN: ORIGIN,
  }
  async function member(label: string, phone: string) {
    return (
      await registration.register(
        original,
        DOJO,
        {
          name: label,
          phone,
          note: '',
          registeredDate: TODAY,
        },
        crypto.randomUUID(),
        now(TODAY),
      )
    ).id
  }
  async function request(
    memberId: string,
    path: string,
    input?: object,
    method = 'POST',
    admin = original,
    day = TODAY,
    key = crypto.randomUUID(),
    DB = database,
    requestTime = now(day),
  ) {
    const response = await memberManagementResponse(
      new Request(`${ORIGIN}/api/admin/dojos/${DOJO}/members/${memberId}/${path}`, {
        method,
        headers: {
          Origin: ORIGIN,
          Cookie: `bjj_admin=${admin.credential}`,
          'X-CSRF-Token': await sessionCsrf(admin.credential),
          'X-Bjj-Request': '1',
          'X-Bjj-Admin-Version': String(admin.version),
          'Content-Type': 'application/json',
          'X-Bjj-Product-Terms': '1',
          'Idempotency-Key': key,
        },
        ...(input ? { body: JSON.stringify(input) } : {}),
      }),
      { ...environment, DB, TEST_TODAY: day },
      { now: () => new Date(requestTime) },
    )
    return { status: response.status, body: await response.json() }
  }
  async function versions(memberId: string, day = TODAY, admin = original) {
    const profile = await reader.find(admin, DOJO, memberId, day, now(day))
    assert(profile)
    return {
      memberVersion: profile.version,
      periodId: profile.membership?.id ?? null,
      periodVersion: profile.currentPeriodVersion ?? null,
    }
  }
  async function purchase(memberId: string, dates: object, day = TODAY, admin = original) {
    return request(
      memberId,
      'purchases',
      {
        ...(await versions(memberId, day, admin)),
        productId: product.targetId,
        productVersion: 1,
        method: 'card',
        note: '',
        expectedToday: day,
        termsConfirmed: true,
        ...dates,
      },
      'POST',
      admin,
      day,
    )
  }
  const sam = await member('가상 날짜 회원', '01000000031')
  assert.equal((await purchase(sam, { startDate: '2026-12-23' })).status, 400)
  assert.equal(
    (
      await purchase(sam, {
        startDate: '2026-12-23',
        endDate: '2027-01-10',
        actualPaidDate: '2026-12-20',
      })
    ).status,
    400,
  )
  const bought = await purchase(sam, {
    startDate: '2026-12-23',
    endDate: '2027-01-10',
    endDateReason: '회원과 약속한 마지막 이용일',
    actualPaidDate: '2026-12-20',
  })
  assert.equal(bought.status, 200, JSON.stringify(bought.body))
  assert.equal((await purchase(sam, { actualPaidDate: TODAY })).status, 409)
  const originalRecord = await database
    .prepare('SELECT id,paid_at,actual_paid_date FROM payments WHERE member_id=?')
    .bind(sam)
    .first<{ id: string; paid_at: string; actual_paid_date: string }>()
  assert(originalRecord)
  assert.equal(originalRecord.actual_paid_date, '2026-12-20')
  assert.equal(originalRecord.paid_at, now(TODAY))
  const later = '2026-12-23'
  const laterActor = await actor('dates-correction', later)
  const corrected = await request(
    sam,
    'membership-schedule',
    {
      ...(await versions(sam, later, laterActor)),
      startDate: '2026-12-21',
      endDate: '2027-01-15',
      reason: '이용 약속일 확인',
    },
    'PATCH',
    laterActor,
    later,
  )
  assert.equal(corrected.status, 200, JSON.stringify(corrected.body))
  const record = await database
    .prepare(
      'SELECT calculated_start_date AS start,calculated_end_date AS end,end_date_reason AS reason FROM membership_purchases WHERE member_id=?',
    )
    .bind(sam)
    .first()
  assert.deepEqual(record, {
    start: '2026-12-23',
    end: '2027-01-10',
    reason: '회원과 약속한 마지막 이용일',
  })
  await createAdminAttendanceStore(database).checkIn(
    laterActor,
    DOJO,
    sam,
    { reason: '가상 출석' },
    crypto.randomUUID(),
    later,
    now(later),
  )
  assert.equal(
    (
      await request(
        sam,
        'membership-schedule',
        {
          ...(await versions(sam, later, laterActor)),
          startDate: '2026-12-20',
          endDate: '2027-01-15',
          reason: '출석 후 변경 시도',
        },
        'PATCH',
        laterActor,
        later,
      )
    ).status,
    409,
  )
  const correctionPath = `payments/${originalRecord.id}/date`
  const paymentChange = { date: '2026-12-21', sequence: 0, reason: '카드 영수증 확인' }
  assert.equal(
    (await request(sam, correctionPath, paymentChange, 'POST', unauthorized)).status,
    403,
  )
  const key = crypto.randomUUID()
  const saved = await request(sam, correctionPath, paymentChange, 'POST', correction, TODAY, key)
  assert.equal(saved.status, 200, JSON.stringify(saved.body))
  assert.deepEqual(
    await request(sam, correctionPath, paymentChange, 'POST', correction, TODAY, key),
    saved,
  )
  assert.equal(
    (
      await request(
        sam,
        correctionPath,
        {
          date: '2026-12-19',
          sequence: 0,
          reason: '이전 정정 순서로 저장 시도',
        },
        'POST',
        correction,
      )
    ).status,
    409,
  )
  const refunded = await request(
    sam,
    'refunds',
    {
      ...(await versions(sam, later, laterActor)),
      refundDate: later,
      reason: '가상 환불',
    },
    'POST',
    laterActor,
    later,
  )
  assert.equal(refunded.status, 200, JSON.stringify(refunded.body))
  const followingDay = '2026-12-25'
  const followingActor = await actor('dates-correction', followingDay)
  const invalid = await request(
    sam,
    correctionPath,
    {
      date: '2026-12-24',
      sequence: 1,
      reason: '환불 뒤 수납일 입력',
    },
    'POST',
    followingActor,
    followingDay,
  )
  assert.equal(invalid.status, 400, JSON.stringify(invalid.body))
  const sameDay = await request(
    sam,
    correctionPath,
    {
      date: later,
      sequence: 1,
      reason: '동일 날짜 카드 내역 확인',
    },
    'POST',
    followingActor,
    followingDay,
  )
  assert.equal(sameDay.status, 200, JSON.stringify(sameDay.body))
  assert.deepEqual(
    await database
      .prepare('SELECT id,paid_at,actual_paid_date FROM payments WHERE id=?')
      .bind(originalRecord.id)
      .first(),
    originalRecord,
  )
  assert.equal(
    (
      await purchase(
        sam,
        {
          startDate: later,
          actualPaidDate: followingDay,
        },
        followingDay,
        followingActor,
      )
    ).status,
    409,
  )
  const newBought = await purchase(
    sam,
    {
      startDate: '2026-12-24',
      actualPaidDate: followingDay,
    },
    followingDay,
    followingActor,
  )
  assert.equal(newBought.status, 200, JSON.stringify(newBought.body))
  await createAdminAttendanceStore(database).checkIn(
    followingActor,
    DOJO,
    sam,
    { reason: '환불 후 새 권 출석' },
    crypto.randomUUID(),
    followingDay,
    now(followingDay),
  )
  assert.equal(
    await database
      .prepare('SELECT attended_week_days FROM attendances WHERE member_id=? AND attendance_date=?')
      .bind(sam, followingDay)
      .first('attended_week_days'),
    1,
  )
  const history = await request(sam, 'history', undefined, 'GET', followingActor, followingDay)
  assert.equal(history.status, 200, JSON.stringify(history.body))
  assert(isRecord(history.body) && Array.isArray(history.body.payments))
  const paymentRow: unknown = history.body.payments.find(
    (row: unknown) => isRecord(row) && row.id === originalRecord.id,
  )
  assert(isRecord(paymentRow) && Array.isArray(paymentRow.dateChanges))
  assert.equal(paymentRow.dateChanges.length, 2)
  assert.equal(paymentRow.dateChanges[0].recordedById, followingActor.adminId)
  assert.equal(paymentRow.dateChanges[1].recordedById, correction.adminId)
  const unused = await member('가상 미사용 환불 회원', '01000000032')
  const another = await purchase(unused, { startDate: '2026-12-18', actualPaidDate: TODAY })
  assert.equal(another.status, 200, JSON.stringify(another.body))
  const prior = await request(unused, 'refunds', {
    ...(await versions(unused)),
    refundDate: TODAY,
    reason: '가상 미사용 환불',
  })
  assert.equal(prior.status, 200, JSON.stringify(prior.body))
  assert.equal(
    (await purchase(unused, { startDate: '2026-12-17', actualPaidDate: TODAY })).status,
    409,
  )
  const second = await purchase(unused, {
    startDate: '2026-12-19',
    endDate: '2027-01-10',
    endDateReason: '합의한 기간',
    actualPaidDate: TODAY,
  })
  assert.equal(second.status, 200, JSON.stringify(second.body))
  const refundedSecond = await request(unused, 'refunds', {
    ...(await versions(unused)),
    refundDate: TODAY,
    reason: '가상 재구매 후 환불',
  })
  assert.equal(refundedSecond.status, 200, JSON.stringify(refundedSecond.body))
  assert.equal(
    (await purchase(unused, { startDate: '2026-12-18', actualPaidDate: TODAY })).status,
    409,
  )
  const third = await purchase(unused, { startDate: TODAY, actualPaidDate: TODAY })
  assert.equal(third.status, 200, JSON.stringify(third.body))
  assert.equal(
    (
      await request(
        unused,
        'membership-schedule',
        {
          ...(await versions(unused)),
          startDate: '2026-12-18',
          endDate: '2027-01-15',
          reason: '직전 환불 하한 아래',
        },
        'PATCH',
      )
    ).status,
    409,
  )
  const validCorrection = await request(
    unused,
    'membership-schedule',
    {
      ...(await versions(unused)),
      startDate: '2026-12-19',
      endDate: '2027-01-15',
      reason: '직전 환불 하한과 일치',
    },
    'PATCH',
  )
  assert.equal(validCorrection.status, 200, JSON.stringify(validCorrection.body))

  const legacyMember = await member('가상 구형 결제 회원', '01000000033')
  const legacyPurchase = await purchase(legacyMember, { startDate: TODAY, actualPaidDate: TODAY })
  assert.equal(legacyPurchase.status, 200, JSON.stringify(legacyPurchase.body))
  await database
    .prepare('UPDATE payments SET actual_paid_date=NULL WHERE member_id=?')
    .bind(legacyMember)
    .run()
  const legacyId = await database
    .prepare('SELECT id FROM payments WHERE member_id=?')
    .bind(legacyMember)
    .first<string>('id')
  assert(legacyId)
  const legacy = await request(
    legacyMember,
    `payments/${legacyId}/date`,
    {
      date: '2026-12-20',
      sequence: 0,
      reason: '구형 자료 수납 영수증 확인',
    },
    'POST',
    correction,
  )
  assert.equal(legacy.status, 200, JSON.stringify(legacy.body))
  assert.deepEqual(
    await database
      .prepare('SELECT before_date,after_date FROM payment_date_corrections WHERE payment_id=?')
      .bind(legacyId)
      .first(),
    { before_date: null, after_date: '2026-12-20' },
  )
  const concurrentMember = await member('가상 동시 출석 회원', '01000000034')
  const concurrentPurchase = await purchase(concurrentMember, {
    startDate: TODAY,
    actualPaidDate: TODAY,
  })
  assert.equal(concurrentPurchase.status, 200)
  const pendingCorrection = {
    ...(await versions(concurrentMember)),
    startDate: '2026-12-23',
    endDate: '2027-01-22',
    reason: '동시 출석과 날짜 변경',
  }
  let attendanceWon = false
  const concurrentDatabase = beforeReservedWrite(database, 5, async () => {
    attendanceWon = true
    await createAdminAttendanceStore(database).checkIn(
      original,
      DOJO,
      concurrentMember,
      { reason: '정정 예약 직전 출석' },
      crypto.randomUUID(),
      TODAY,
      now(TODAY),
    )
  })
  const rejected = await request(
    concurrentMember,
    'membership-schedule',
    pendingCorrection,
    'PATCH',
    original,
    TODAY,
    crypto.randomUUID(),
    concurrentDatabase,
  )
  assert(attendanceWon)
  assert.equal(rejected.status, 409, JSON.stringify(rejected.body))
  assert.equal(
    await database
      .prepare(
        "SELECT count(*) FROM membership_period_changes WHERE member_id=? AND kind='adjustment'",
      )
      .bind(concurrentMember)
      .first('count(*)'),
    0,
  )

  const correctedFirstMember = await member('가상 일정 변경 우선 회원', '01000000035')
  assert.equal(
    (await purchase(correctedFirstMember, { startDate: TODAY, actualPaidDate: TODAY })).status,
    200,
  )
  const changedFirst = {
    ...(await versions(correctedFirstMember)),
    startDate: '2026-12-23',
    endDate: '2027-01-22',
    reason: '출석 전에 회원과 일정 확인',
  }
  const changeKey = crypto.randomUUID()
  const changedFirstResult = await request(
    correctedFirstMember,
    'membership-schedule',
    changedFirst,
    'PATCH',
    original,
    TODAY,
    changeKey,
  )
  assert.equal(changedFirstResult.status, 200, JSON.stringify(changedFirstResult.body))
  assert.deepEqual(
    await request(
      correctedFirstMember,
      'membership-schedule',
      changedFirst,
      'PATCH',
      original,
      TODAY,
      changeKey,
    ),
    changedFirstResult,
  )
  await assert.rejects(() =>
    createAdminAttendanceStore(database).checkIn(
      original,
      DOJO,
      correctedFirstMember,
      { reason: '새 기간 시작 전 출석' },
      crypto.randomUUID(),
      TODAY,
      now(TODAY),
    ),
  )
  assert.equal(
    await database
      .prepare('SELECT count(*) FROM attendances WHERE member_id=?')
      .bind(correctedFirstMember)
      .first('count(*)'),
    0,
  )
  const refundRaceMember = await member('가상 결제일 환불 경합 회원', '01000000036')
  const paymentBeforeRefund = await purchase(refundRaceMember, {
    startDate: '2026-12-18',
    actualPaidDate: '2026-12-19',
  })
  assert.equal(paymentBeforeRefund.status, 200)
  const refundRacePaymentId = await database
    .prepare('SELECT id FROM payments WHERE member_id=?')
    .bind(refundRaceMember)
    .first<string>('id')
  assert(refundRacePaymentId)
  const refundFirst = beforeReservedWrite(database, 4, async () => {
    const result = await request(refundRaceMember, 'refunds', {
      ...(await versions(refundRaceMember)),
      refundDate: '2026-12-20',
      reason: '정정 예약 직전에 환불',
    })
    assert.equal(result.status, 200, JSON.stringify(result.body))
  })
  const rejectedPayment = await request(
    refundRaceMember,
    `payments/${refundRacePaymentId}/date`,
    { date: '2026-12-21', sequence: 0, reason: '영수증 수납일 정정' },
    'POST',
    correction,
    TODAY,
    crypto.randomUUID(),
    refundFirst,
  )
  assert.equal(rejectedPayment.status, 400)
  assert.deepEqual(rejectedPayment.body, {
    code: 'PAYMENT_AFTER_REFUND',
    message: '결제일과 환불일을 다시 확인해주세요.',
  })
  assert.equal(
    await database
      .prepare('SELECT count(*) FROM payment_date_corrections WHERE payment_id=?')
      .bind(refundRacePaymentId)
      .first('count(*)'),
    0,
  )
  console.log('#317 인증 API·격리 D1 구매/기간·출석/환불/결제 정정 및 원본 이력 검증 통과')

  const sessions = await createProductStore(database).create(
    original,
    DOJO,
    { name: '가상 5회권', type: 'sessions', totalSessions: 5, salesTerms: '', isActive: true },
    crypto.randomUUID(),
    now(TODAY),
  )
  const priorDay = '2026-12-21'
  const nextDay = '2026-12-23'
  const purchaseRows = (memberId: string) =>
    database
      .prepare(
        `SELECT
        (SELECT count(*) FROM membership_purchases WHERE member_id=?1) AS purchases,
        (SELECT count(*) FROM payments WHERE member_id=?1) AS payments,
        (SELECT count(*) FROM membership_periods WHERE member_id=?1) AS periods`,
      )
      .bind(memberId)
      .first()
  const firstDateError = {
    code: 'INVALID_INPUT',
    message: '마지막 이용일은 오늘 또는 그 이후로 선택해주세요.',
  }

  // P04 uses the same dates and first-purchase conditions as the original workbook observation.
  const p04Day = '2026-10-07'
  const p04Admin = await actor('dates-p04', p04Day)
  const p04 = await member('가상 P04', '01000000050')
  const p04Result = await purchase(
    p04,
    {
      productId: sessions.targetId,
      sessionPurchase: { startDate: '2026-10-05', endDate: '2026-10-06' },
      actualPaidDate: p04Day,
    },
    p04Day,
    p04Admin,
  )
  assert.equal(p04Result.status, 400, JSON.stringify(p04Result.body))
  assert.deepEqual(p04Result.body, firstDateError)
  assert.deepEqual(await purchaseRows(p04), { purchases: 0, payments: 0, periods: 0 })

  const sessionInput = (startDate: string, endDate: string, day = TODAY) => ({
    productId: sessions.targetId,
    actualPaidDate: day,
    sessionPurchase: { startDate, endDate },
  })
  const purchaseHistory = async (memberId: string) => {
    const results = await database.batch<{ id: string }>(
      ['membership_purchases', 'payments', 'membership_periods'].map((table) =>
        database
          .prepare(`SELECT * FROM ${table} WHERE dojo_id=? AND member_id=? ORDER BY id`)
          .bind(DOJO, memberId),
      ),
    )
    return results.map(({ results }) => results)
  }
  const refundHistory = async (memberId: string) => {
    const { results } = await database
      .prepare('SELECT * FROM membership_refunds WHERE dojo_id=? AND member_id=? ORDER BY id')
      .bind(DOJO, memberId)
      .all()
    return results
  }

  const sessionEndDateCases = [
    {
      scenario: 'first',
      suffix: '51',
      previousEndDate: null,
      startDate: '2026-12-20',
      rejectedCase: '321-F01',
      savedCase: '321-F02',
    },
    {
      scenario: 'expired',
      suffix: '52',
      previousEndDate: '2026-12-19',
      startDate: '2026-12-20',
      rejectedCase: '기존 만료 후 재등록 종료일 차단',
      savedCase: '기존 만료 후 재등록 종료일 저장',
    },
    {
      scenario: 'refunded',
      suffix: '53',
      previousEndDate: '2027-01-19',
      startDate: '2026-12-20',
      rejectedCase: '321-R01',
      savedCase: '321-R02',
    },
    {
      scenario: 'expired',
      suffix: '59',
      previousEndDate: '2026-12-20',
      startDate: '2026-12-21',
      rejectedCase: '321-E01',
      savedCase: '321-E02',
    },
  ]

  for (const {
    scenario,
    suffix,
    previousEndDate,
    startDate,
    rejectedCase,
    savedCase,
  } of sessionEndDateCases) {
    const id = await member(`가상 횟수권 ${scenario}`, `010000000${suffix}`)
    if (previousEndDate !== null) {
      const previous = await purchase(
        id,
        sessionInput('2026-11-20', previousEndDate, '2026-12-19'),
        '2026-12-19',
        await actor(`dates-before-${suffix}`, '2026-12-19'),
      )
      assert.equal(previous.status, 200, JSON.stringify(previous.body))
    }
    if (scenario === 'refunded') {
      const result = await request(id, 'refunds', {
        ...(await versions(id)),
        refundDate: TODAY,
        reason: '가상 횟수권 환불',
      })
      assert.equal(result.status, 200, JSON.stringify(result.body))
    }
    if (scenario === 'expired' && previousEndDate !== null) {
      const profile = await reader.find(original, DOJO, id, TODAY, now(TODAY))
      assert.equal(profile?.status, 'expired', rejectedCase)
      assert.equal((await purchase(id, sessionInput(previousEndDate, TODAY))).status, 409)
    }

    const expectedPriorCount = previousEndDate === null ? 0 : 1
    const originalHistory = await purchaseHistory(id)
    for (const rows of originalHistory) assert.equal(rows.length, expectedPriorCount, rejectedCase)
    const originalRefunds = await refundHistory(id)
    assert.equal(originalRefunds.length, scenario === 'refunded' ? 1 : 0, rejectedCase)

    const ended = await purchase(id, sessionInput(startDate, priorDay))
    assert.equal(ended.status, 400, `${rejectedCase}: ${JSON.stringify(ended.body)}`)
    assert.deepEqual(ended.body, firstDateError, rejectedCase)
    assert.deepEqual(await purchaseHistory(id), originalHistory, rejectedCase)
    assert.deepEqual(await refundHistory(id), originalRefunds, rejectedCase)

    const inclusive = await purchase(id, sessionInput(startDate, TODAY))
    assert.equal(inclusive.status, 200, `${savedCase}: ${JSON.stringify(inclusive.body)}`)
    const historyAfterPurchase = await purchaseHistory(id)
    for (const [index, originalRows] of originalHistory.entries()) {
      const originalIds = new Set(originalRows.map(({ id }) => id))
      const rows = historyAfterPurchase[index]
      assert.equal(rows.length, originalRows.length + 1, savedCase)
      assert.deepEqual(
        rows.filter(({ id }) => originalIds.has(id)),
        originalRows,
        savedCase,
      )
    }
    assert.deepEqual(await refundHistory(id), originalRefunds, savedCase)
    const profile = await reader.find(original, DOJO, id, TODAY, now(TODAY))
    assert.equal(profile?.membership?.startDate, startDate, savedCase)
    assert.equal(profile?.membership?.endDate, TODAY, savedCase)
  }

  const future = await member('가상 미래 시작 횟수권', '01000000054')
  assert.equal((await purchase(future, sessionInput(nextDay, TODAY))).status, 400)
  assert.deepEqual(await purchaseRows(future), { purchases: 0, payments: 0, periods: 0 })
  assert.equal((await purchase(future, sessionInput(nextDay, nextDay))).status, 200)
  assert.deepEqual(await purchaseRows(future), { purchases: 1, payments: 1, periods: 1 })

  const midnightBefore = '2026-12-22T14:59:59.999Z'
  const midnightAfter = '2026-12-22T15:00:00.000Z'
  const midnightAdmin = await actor('dates-midnight', TODAY, true, midnightBefore)
  function submitAtMidnight(id: string, input: object, key: ReturnType<typeof crypto.randomUUID>) {
    return request(
      id,
      'purchases',
      input,
      'POST',
      midnightAdmin,
      nextDay,
      key,
      database,
      midnightAfter,
    )
  }
  for (const [lastDay, suffix] of [
    [TODAY, '55'],
    [nextDay, '56'],
  ] as const) {
    const id = await member('가상 자정 횟수권', `010000000${suffix}`)
    const input = {
      ...(await versions(id)),
      ...sessionInput(TODAY, lastDay),
      productVersion: 1,
      expectedToday: TODAY,
      method: 'cash',
      termsConfirmed: true,
      note: '경계 전 구매 초안',
    }
    const key = crypto.randomUUID()
    const stale = await submitAtMidnight(id, input, key)
    assert.equal(stale.status, 409, JSON.stringify(stale.body))
    assert.deepEqual(stale.body, {
      code: 'CONFLICT',
      message: '한국 날짜가 변경됐습니다. 구매 기간을 다시 확인해주세요.',
    })
    assert.deepEqual(await purchaseRows(id), { purchases: 0, payments: 0, periods: 0 })

    const refreshed = { ...input, expectedToday: nextDay }
    if (lastDay === TODAY) {
      const invalid = await submitAtMidnight(id, refreshed, key)
      assert.equal(invalid.status, 400, JSON.stringify(invalid.body))
      assert.deepEqual(invalid.body, firstDateError)
      assert.deepEqual(await purchaseRows(id), { purchases: 0, payments: 0, periods: 0 })
      refreshed.sessionPurchase = { ...input.sessionPurchase, endDate: nextDay }
    }
    const saved = await submitAtMidnight(id, refreshed, key)
    assert.equal(saved.status, 200, JSON.stringify(saved.body))
    assert.deepEqual(await purchaseRows(id), { purchases: 1, payments: 1, periods: 1 })
  }

  const archived = await member('가상 만료 이력 횟수권', '01000000057')
  const archivedInput = {
    ...(await versions(archived)),
    ...sessionInput(priorDay, TODAY, priorDay),
    productVersion: 1,
    expectedToday: TODAY,
    method: 'card',
    termsConfirmed: true,
    note: '',
  }
  const archivedKey = crypto.randomUUID()
  const beforeMidnight = await request(
    archived,
    'purchases',
    archivedInput,
    'POST',
    midnightAdmin,
    TODAY,
    archivedKey,
    database,
    midnightBefore,
  )
  assert.equal(beforeMidnight.status, 200, JSON.stringify(beforeMidnight.body))
  const originalHistory = await request(
    archived,
    'history',
    undefined,
    'GET',
    midnightAdmin,
    TODAY,
    crypto.randomUUID(),
    database,
    midnightBefore,
  )
  assert.equal(originalHistory.status, 200, JSON.stringify(originalHistory.body))
  const replay = await submitAtMidnight(archived, archivedInput, archivedKey)
  assert.deepEqual(replay, beforeMidnight)
  assert.deepEqual(await purchaseRows(archived), { purchases: 1, payments: 1, periods: 1 })
  const archivedMember = await reader.find(midnightAdmin, DOJO, archived, nextDay, midnightAfter)
  assert.equal(archivedMember?.status, 'expired')
  assert.equal(archivedMember?.membership?.startDate, priorDay)
  assert.equal(archivedMember?.membership?.endDate, TODAY)
  const archivedHistory = await request(
    archived,
    'history',
    undefined,
    'GET',
    midnightAdmin,
    nextDay,
    crypto.randomUUID(),
    database,
    midnightAfter,
  )
  assert.equal(archivedHistory.status, 200, JSON.stringify(archivedHistory.body))
  assert.deepEqual(archivedHistory.body, originalHistory.body)
  assert(
    isRecord(archivedHistory.body) &&
      Array.isArray(archivedHistory.body.purchases) &&
      Array.isArray(archivedHistory.body.payments),
  )
  assert.equal(archivedHistory.body.purchases.length, 1)
  assert.equal(archivedHistory.body.payments.length, 1)

  const imported = await member('가상 이관 만료 횟수권', '01000000058')
  const importPeriod = crypto.randomUUID()
  await database.batch([
    database
      .prepare(
        `INSERT INTO membership_periods
      (id,dojo_id,member_id,start_date,end_date,created_at,updated_at,membership_type,weekly_attendance_days,remaining_sessions,import_source,import_total_sessions,import_initial_remaining_sessions)
      VALUES (?,?,?,?,?,?,?,'sessions',NULL,2,'synthetic import',5,5)`,
      )
      .bind(importPeriod, DOJO, imported, '2026-12-01', priorDay, now(priorDay), now(priorDay)),
    database
      .prepare('UPDATE members SET current_period_id=? WHERE dojo_id=? AND id=?')
      .bind(importPeriod, DOJO, imported),
  ])
  const importedMember = await reader.find(original, DOJO, imported, TODAY, now(TODAY))
  assert.equal(importedMember?.status, 'expired')
  assert.equal(importedMember?.membership?.startDate, '2026-12-01')
  assert.equal(importedMember?.membership?.endDate, priorDay)
  assert.deepEqual(await purchaseRows(imported), { purchases: 0, payments: 0, periods: 1 })
  const importHistory = await request(imported, 'history', undefined, 'GET')
  assert.equal(importHistory.status, 200, JSON.stringify(importHistory.body))
  assert(isRecord(importHistory.body) && Array.isArray(importHistory.body.periods))
  assert.deepEqual(importHistory.body.periods, [
    {
      id: importPeriod,
      startDate: '2026-12-01',
      endDate: priorDay,
      status: 'active',
      type: 'sessions',
    },
  ])

  console.log(
    '#321 P04·세 구매 유형·시작일 하한·한국 자정·멱등·만료/이관 이력 인증 API 및 격리 D1 검증 통과',
  )
} finally {
  await platform.dispose()
}
