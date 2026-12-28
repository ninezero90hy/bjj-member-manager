import assert from 'node:assert/strict'
import type { D1Database } from '@cloudflare/workers-types'
import {
  INITIAL_DAY,
  FIRST_EXPIRY,
  atNoon,
  responseBody,
  applyReservationMigration,
  openIsolatedPrepaidFixture,
  type PrepaidFixture,
  type Product,
} from './prepaid-fixture.ts'

const paidOn = '2027-02-20'
const scheduleStart = '2027-02-02'
const importedName = '합성 이관 개월권'
// 구매 원본은 모두 2월 28일 종료다. 전환 기준은 실제 기간이며 기대 날짜는 직접 고정한다.
const periods = [
  { kind: '기본', end: '2027-02-28', start: '2027-03-01', last: '2027-05-31', weekly: 1 },
  { kind: '단축', end: '2027-02-24', start: '2027-02-25', last: '2027-05-24', weekly: 2 },
  { kind: '연장', end: '2027-03-02', start: '2027-03-03', last: '2027-06-02', weekly: 2 },
  { kind: '일정 있음', end: '2027-02-28', start: '2027-03-01', last: '2027-05-31', weekly: 1 },
] as const
type Period = (typeof periods)[number]
const modes = ['예약 없음', '정상 전환', '예약 환불'] as const
type Mode = (typeof modes)[number]

/** 이관 당시 구매일 미확인·결제 행 없음과 선택적인 이용 일정을 0022 스키마에 재현한다. */
async function importMember(fixture: PrepaidFixture, product: Product, period: Period, mode: Mode) {
  const { database, branch, actor } = fixture
  const member = await fixture.addMember()
  const periodId = crypto.randomUUID()
  const purchaseId = crypto.randomUUID()
  const now = atNoon(INITIAL_DAY)
  const terms = JSON.stringify({
    version: 'gwangju-import-v1',
    description: '광주점 기존 계약의 확정 이용기간',
    startDayIncluded: true,
    weekendHolidayAutoExtension: null,
    minimumDaysGuaranteed: null,
  })
  const statements = [
    database
      .prepare(
        `INSERT INTO membership_periods
      (id,dojo_id,member_id,start_date,end_date,created_at,updated_at,membership_type,weekly_attendance_days)
      VALUES (?,?,?,?,?,?,?,'months',7)`,
      )
      .bind(periodId, branch, member.id, INITIAL_DAY, period.end, now, now),
    database
      .prepare('UPDATE members SET current_period_id=? WHERE dojo_id=? AND id=?')
      .bind(periodId, branch, member.id),
    database
      .prepare(
        `INSERT INTO membership_purchases
      (id,dojo_id,member_id,period_id,product_id,product_name_snapshot,duration_months_snapshot,
       sales_terms_snapshot_json,calculated_start_date,calculated_end_date,created_by_admin_id,
       purchased_at,created_at,membership_type,weekly_attendance_days,purchase_date_unknown)
       VALUES (?,?,?,?,?,?,1,?,?,?,?,?,?,'months',7,1)`,
      )
      .bind(
        purchaseId,
        branch,
        member.id,
        periodId,
        product.id,
        importedName,
        terms,
        INITIAL_DAY,
        FIRST_EXPIRY,
        actor.adminId,
        now,
        now,
      ),
  ]
  if (period.kind === '일정 있음') {
    statements.push(
      database
        .prepare(
          `INSERT INTO membership_schedules
      (id,dojo_id,member_id,period_id,purchase_id,start_date,end_date,protected_end_date,is_advance)
       VALUES (?,?,?,?,?,?,?,?,0)`,
        )
        .bind(
          crypto.randomUUID(),
          branch,
          member.id,
          periodId,
          purchaseId,
          scheduleStart,
          period.end,
          period.end,
        ),
    )
  }
  await database.batch(statements)
  return { member, periodId, purchaseId, productId: product.id, period, mode }
}

type ImportedMember = Awaited<ReturnType<typeof importMember>>

async function readOriginals(database: D1Database) {
  const rows = async (table: string) =>
    (await database.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all<Record<string, unknown>>())
      .results
  return {
    members: await rows('members'),
    periods: await rows('membership_periods'),
    purchases: await rows('membership_purchases'),
    schedules: await rows('membership_schedules'),
    payments: await rows('payments'),
    attendance: await rows('attendances'),
    refunds: await rows('membership_refunds'),
  }
}

async function migrateAndCheckOriginals(database: D1Database) {
  const before = await readOriginals(database)
  assert.equal(before.members.length, 12)
  assert.equal(before.purchases.length, 12)
  assert.equal(before.schedules.length, 3)
  assert.equal(before.payments.length, 0)
  await applyReservationMigration(database)
  const after = await readOriginals(database)
  const members = after.members.map(({ reserved_period_id, reserved_start_date, ...original }) => {
    assert.equal(reserved_period_id, null)
    assert.equal(reserved_start_date, null)
    return original
  })
  assert.deepEqual({ ...after, members }, before, '0022 → 0023 이관 원본 보존')
  return before
}

async function reserveOrRefund(fixture: PrepaidFixture, record: ImportedMember, next: Product) {
  const { member, mode, period, periodId } = record
  if (mode === '예약 없음') return
  await fixture.buy(member, next, paidOn, { reserveNext: true })
  const booked = await fixture.profile(member, paidOn)
  assert.equal(booked.membership?.id, periodId)
  const reservation = booked.reservation
  assert(reservation?.type === 'membership')
  assert.notEqual(reservation.periodId, periodId)
  const paid = await fixture.purchaseRows(member)
  assert.equal(paid.length, 1)
  const [purchase] = paid
  assert.equal(purchase.periodId, reservation.periodId)
  assert.equal(purchase.productId, next.id)
  assert.deepEqual([purchase.startDate, purchase.endDate], [period.start, period.last])
  assert.deepEqual([reservation.startDate, reservation.endDate], [period.start, period.last])
  if (mode === '예약 환불') {
    await responseBody(
      await fixture.send(
        member,
        '/reservation-refunds',
        paidOn,
        await fixture.refundBody(member, paidOn),
      ),
    )
    const current = await fixture.profile(member, paidOn)
    assert.equal(current.reservation, undefined)
    assert.equal(current.membership?.id, periodId)
    const refund = await fixture.database
      .prepare('SELECT period_id FROM membership_refunds WHERE member_id=?')
      .bind(member.id)
      .all()
    assert.deepEqual(refund.results, [{ period_id: reservation.periodId }])
  }
  return purchase
}

/** 일정이 없는 이관권의 출석은 계약 기간과 상품으로 유일한 이관 구매를 찾아 대조한다. */
async function readImportedAttendance(fixture: PrepaidFixture, record: ImportedMember) {
  return (
    await fixture.database
      .prepare(
        `SELECT a.id,a.source,a.kiosk_device_id AS deviceId,
    a.contract_period_id AS periodId,a.contract_product_id AS productId,
    json_extract(a.contract_receipt_json,'$.startDate') AS startDate,
    json_extract(a.contract_receipt_json,'$.endDate') AS endDate,
    json_extract(a.contract_receipt_json,'$.productName') AS productName,q.id AS purchaseId,
    s.purchase_id AS scheduledPurchaseId
    FROM attendances a JOIN membership_purchases q ON q.dojo_id=a.dojo_id AND q.member_id=a.member_id
      AND q.period_id=a.contract_period_id AND q.product_id=a.contract_product_id
    LEFT JOIN membership_schedules s ON s.dojo_id=a.dojo_id AND s.member_id=a.member_id
      AND s.period_id=a.contract_period_id AND a.attendance_date BETWEEN s.start_date AND s.end_date
    WHERE a.dojo_id=? AND a.member_id=? AND a.attendance_date=?`,
      )
      .bind(fixture.branch, record.member.id, record.period.end)
      .all()
  ).results
}

async function verifyTransition(fixture: PrepaidFixture, record: ImportedMember, next: Product) {
  const { member, mode, period, periodId, purchaseId, productId } = record
  const { kiosk, profile, database } = fixture
  const before = await profile(member, paidOn)
  assert.equal(before.status, 'active')
  assert.equal(before.membership?.id, periodId)
  assert.equal(before.membership?.endDate, period.end)
  const purchase = await reserveOrRefund(fixture, record, next)
  const lastDay = await profile(member, period.end)
  assert.equal(lastDay.membership?.id, periodId)
  assert.equal(lastDay.membership?.endDate, period.end)
  // 시계를 앞뒤로 이동하는 사례끼리 기기별 조회 제한을 공유하지 않는다.
  const device = await fixture.device()
  const first = await kiosk(member, device, period.end + 'T14:54:59.999Z')
  assert(first.receipt)
  const original = await readImportedAttendance(fixture, record)
  assert.deepEqual(original, [
    {
      id: first.receipt.attendanceId,
      source: 'kiosk',
      deviceId: device.id,
      periodId,
      productId,
      startDate: period.kind === '일정 있음' ? scheduleStart : INITIAL_DAY,
      scheduledPurchaseId: period.kind === '일정 있음' ? purchaseId : null,
      endDate: period.end,
      productName: importedName,
      purchaseId,
    },
  ])

  const midnight = period.end + 'T15:00:00.000Z'
  const active = await profile(member, period.start)
  assert.equal(active.reservation, undefined)
  if (mode === '정상 전환') {
    assert(purchase)
    assert.equal(active.status, 'active')
    assert.equal(active.membership?.id, purchase.periodId)
    assert.equal(active.membership?.endDate, period.last)
    const stored = await kiosk(member, device, midnight)
    assert(stored.receipt)
    await fixture.assertAttendance(
      member,
      stored.receipt.attendanceId,
      period.start,
      purchase,
      period.weekly,
      device.id,
    )
  }
  if (mode !== '정상 전환') {
    assert.equal(active.status, 'expired')
    await kiosk(member, device, midnight, 409, 'MEMBERSHIP_EXPIRED')
  }
  assert.deepEqual(await readImportedAttendance(fixture, record), original)
  assert.deepEqual(await fixture.purchaseRows(member), purchase ? [purchase] : [])
  const ids = await database
    .prepare(
      'SELECT contract_period_id FROM attendances WHERE member_id=? ORDER BY attendance_date',
    )
    .bind(member.id)
    .all<{ contract_period_id: string }>()
  const recorded = ids.results.map((row) => row.contract_period_id)
  const expected: string[] = [periodId]
  if (mode === '정상 전환' && purchase) expected.push(purchase.periodId)
  assert.deepEqual(recorded, expected)
  console.log(
    '#370 이관',
    period.kind,
    mode,
    '기존 종료',
    original[0].endDate,
    '예약',
    purchase ? purchase.startDate + '~' + purchase.endDate : '없음',
    '자정 이후',
    active.status,
    '출석',
    recorded.length,
    '건',
    '기존권',
    periodId,
    '예약권',
    purchase?.periodId ?? '-',
    '출석에 저장된 기간',
    recorded.join(','),
  )
}

/** 예약 도입 직전의 가상 계약 4종에 예약 없음·정상 전환·시작 전 환불을 각각 대조한다. */
export async function verifyPrepaidImports() {
  const { fixture, dispose } = await openIsolatedPrepaidFixture('0022')
  try {
    const { database } = fixture
    const product = await fixture.product(7)
    const next = await fixture.product(3, 3)
    const records: ImportedMember[] = []
    for (const period of periods) {
      for (const mode of modes) records.push(await importMember(fixture, product, period, mode))
    }
    const before = await migrateAndCheckOriginals(database)
    const checked = new Set<string>()
    for (const record of records) {
      const label = record.period.kind + ' · ' + record.mode
      try {
        await verifyTransition(fixture, record, next)
        checked.add(label)
      } catch (error) {
        throw new Error('#370 가상 이관 검증 실패 · ' + label, { cause: error })
      }
    }
    const after = await readOriginals(database)
    const originals = new Set<string>(records.map((record) => record.periodId))
    assert.deepEqual(
      after.periods.filter((row) => originals.has(String(row.id))),
      before.periods,
    )
    assert.deepEqual(
      after.purchases.filter((row) => originals.has(String(row.period_id))),
      before.purchases,
    )
    assert.deepEqual(
      after.schedules.filter((row) => originals.has(String(row.period_id))),
      before.schedules,
    )
    assert.deepEqual(
      after.payments.filter((row) => originals.has(String(row.period_id))),
      [],
    )
    assert.equal(checked.size, 12)
    console.log(
      `#370 가상 이관 ${checked.size}건 통과 · 0022 → 0023 원본 보존, 마지막 날과 자정 출석 대조.`,
    )
  } finally {
    await dispose()
  }
}
