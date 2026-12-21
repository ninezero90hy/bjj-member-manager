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

  async function actor(id: string, day: string, permitted = true) {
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
    const { credential } = await createAdminSessionStore(database).issue(id, now(day))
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
      { now: () => new Date(now(day)) },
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
} finally {
  await platform.dispose()
}
