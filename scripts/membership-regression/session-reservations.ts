import assert from 'node:assert/strict'
import {
  addDays,
  calculateMembershipEndDate,
  type SessionReservationTerm,
} from '../../src/domain/membership.ts'
import { parseKioskAttendance } from '../../src/domain/kioskAttendance.ts'
import {
  atNoon,
  FIRST_EXPIRY,
  INITIAL_DAY,
  NEXT_START,
  responseBody,
  type PrepaidFixture,
  type Product,
} from './prepaid-fixture.ts'

const LAST_USE = '2027-02-10'
const EARLY_START = '2027-02-11'
const LAST_KIOSK_SAVE = `${LAST_USE}T14:54:59.000Z`
const AT_EARLY_START = `${LAST_USE}T15:00:00.000Z`
const SESSION_OPTIONS = [
  { term: { mode: 'days', value: 1 }, earlyEnd: EARLY_START, fixedEnd: NEXT_START },
  { term: { mode: 'days', value: 30 }, earlyEnd: '2027-03-12', fixedEnd: '2027-03-30' },
  { term: { mode: 'months', value: 1 }, earlyEnd: '2027-03-10', fixedEnd: '2027-03-31' },
  { term: { mode: 'months', value: 12 }, earlyEnd: '2028-02-10', fixedEnd: '2028-02-29' },
  {
    term: { mode: 'fixed', endDate: '2027-03-25' },
    earlyEnd: '2027-03-25',
    fixedEnd: '2027-03-25',
  },
] satisfies { term: SessionReservationTerm; earlyEnd: string; fixedEnd: string }[]

export async function verifySessionReservations(fixture: PrepaidFixture, months: Product) {
  const { database, addMember, buy, profile, device, kiosk, manual, purchaseRows, send } = fixture
  const addProduct = (name: string) =>
    fixture.products
      .create(
        fixture.actor,
        fixture.branch,
        { name, type: 'sessions', totalSessions: 3, isActive: true, salesTerms: '' },
        crypto.randomUUID(),
        atNoon(INITIAL_DAY),
      )
      .then((result) => ({ id: result.targetId, version: result.version }))
  const currentSessions = await addProduct('가상 현재 3회권')
  const nextSessions = await addProduct('가상 예약 3회권')
  async function startCurrent(
    member: Awaited<ReturnType<typeof addMember>>,
    endDate = FIRST_EXPIRY,
  ) {
    await buy(member, currentSessions, INITIAL_DAY, {
      sessionPurchase: {
        startDate: INITIAL_DAY,
        endDate,
        initialRemainingSessions: 1,
        initialRemainingReason: '합성 잔여 1회',
      },
    })
  }

  for (const mode of SESSION_OPTIONS) {
    for (const early of [false, true]) {
      const member = await addMember()
      const terminal = await device()
      await startCurrent(member)
      await buy(member, nextSessions, LAST_USE, {
        reserveNext: true,
        sessionReservation: mode.term,
      })
      const [old, next] = await purchaseRows(member)
      const requested = await profile(member, LAST_USE)
      assert.equal(requested.reservation?.startDate, NEXT_START)
      assert.equal(requested.reservation?.endDate, mode.fixedEnd)
      assert.equal(
        requested.reservation?.type === 'membership' && requested.reservation.estimatedStart,
        true,
      )
      assert.equal(requested.membership?.id, old.periodId)
      const start = early ? EARLY_START : NEXT_START
      if (early) {
        const prior = await kiosk(member, terminal, atNoon(LAST_USE))
        assert.equal(prior.receipt?.remainingSessions, 0)
        assert.equal(prior.selected.productName, old.productName)
        const beforeStart = await profile(member, LAST_USE)
        assert.equal(beforeStart.membership?.id, old.periodId)
        assert.equal(beforeStart.membership?.endDate, LAST_USE)
        assert.equal(beforeStart.reservation?.startDate, EARLY_START)
      }
      const expectedEnd = early ? mode.earlyEnd : mode.fixedEnd
      const activated = await profile(member, start)
      assert.equal(activated.membership?.id, next.periodId)
      assert.equal(activated.membership?.startDate, start)
      assert.equal(activated.membership?.endDate, expectedEnd)
      assert.equal(activated.reservation, undefined)
      const booked = await kiosk(member, terminal, atNoon(start))
      assert.equal(booked.receipt?.remainingSessions, 2)
      assert.equal(booked.selected.productName, next.productName)
      const attendance = await database
        .prepare(
          'SELECT contract_period_id AS periodId, contract_product_id AS productId FROM attendances WHERE id=?',
        )
        .bind(booked.receipt?.attendanceId)
        .first()
      assert.deepEqual(attendance, { periodId: next.periodId, productId: next.productId })
      assert.deepEqual(await purchaseRows(member), [old, next])
    }
  }

  for (const ending of ['exhausted', 'expired', 'refunded'] as const) {
    const member = await addMember()
    await startCurrent(member)
    const start = ending === 'expired' ? NEXT_START : EARLY_START
    const purchaseDay = ending === 'exhausted' ? LAST_USE : start

    if (ending === 'exhausted') await kiosk(member, await device(), atNoon(LAST_USE))
    if (ending === 'refunded')
      await responseBody(
        await send(member, '/refunds', LAST_USE, {
          ...(await fixture.versions(member, LAST_USE)),
          refundDate: LAST_USE,
          reason: '가상 환불',
        }),
      )
    await buy(member, nextSessions, purchaseDay, {
      sessionPurchase: { startDate: start, endDate: addDays(start, 29) },
    })

    const [original, replacement] = await purchaseRows(member)
    const source = (id: string) =>
      database
        .prepare(
          "SELECT json_extract(sales_terms_snapshot_json, '$.purchasedAfterExpiry') AS afterExpiry FROM membership_purchases WHERE id=?",
        )
        .bind(id)
        .first<number | null>('afterExpiry')
    assert.equal(await source(original.id), null, '최초 구매는 만료 후 구매로 표시하지 않는다.')
    assert.equal(
      await source(replacement.id),
      ending === 'refunded' ? null : 1,
      ending + ' 후 일반 구매 당시의 처리 구분을 보존한다.',
    )
  }

  for (const [base, target] of [
    [currentSessions, months],
    [months, nextSessions],
  ] as const) {
    const member = await addMember()
    const terminal = await device()
    await buy(
      member,
      base,
      INITIAL_DAY,
      base === months
        ? {}
        : {
            sessionPurchase: {
              startDate: INITIAL_DAY,
              endDate: FIRST_EXPIRY,
              initialRemainingSessions: 1,
              initialRemainingReason: '합성',
            },
          },
    )
    await buy(
      member,
      target,
      LAST_USE,
      target === months
        ? { reserveNext: true }
        : {
            reserveNext: true,
            sessionReservation: { mode: 'days', value: 30 },
          },
    )
    const [old, next] = await purchaseRows(member)
    if (base !== months) assert(await manual(member, atNoon(LAST_USE)))
    const start = base === months ? NEXT_START : EARLY_START
    const activated = await profile(member, start)
    assert.equal(activated.membership?.id, next.periodId)
    assert.equal(
      activated.membership?.endDate,
      target === months ? calculateMembershipEndDate(start, 1) : addDays(start, 29),
    )
    const receipt = await kiosk(member, terminal, atNoon(start))
    assert.equal(receipt.selected.productName, next.productName)
    assert.notEqual(old.periodId, next.periodId)
  }

  const refunded = await addMember()
  await startCurrent(refunded)
  await buy(refunded, nextSessions, LAST_USE, {
    reserveNext: true,
    sessionReservation: { mode: 'months', value: 1 },
  })
  const adjustment = {
    ...(await fixture.versions(refunded, LAST_USE)),
    remainingSessions: 2,
    reason: '합성 조정',
  }
  await responseBody(await send(refunded, '/session-adjustments', LAST_USE, adjustment), 409)
  await responseBody(
    await send(
      refunded,
      '/reservation-refunds',
      LAST_USE,
      await fixture.refundBody(refunded, LAST_USE),
    ),
  )
  assert(await manual(refunded, atNoon(LAST_USE)))
  assert.equal((await profile(refunded, EARLY_START)).status, 'expired')

  const reservation = { reserveNext: true, sessionReservation: { mode: 'months', value: 1 } }
  for (const race of ['purchase', 'refund'] as const) {
    const member = await addMember()
    const terminal = await device()
    await startCurrent(member)
    if (race === 'refund') await buy(member, nextSessions, LAST_USE, reservation)
    const payload =
      race === 'refund'
        ? await fixture.refundBody(member, LAST_USE)
        : await fixture.purchaseBody(member, nextSessions, LAST_USE, reservation)
    const intent = await fixture.select(member, terminal, LAST_KIOSK_SAVE)
    const key = crypto.randomUUID()
    const write = () =>
      send(member, race === 'refund' ? '/reservation-refunds' : '/purchases', LAST_USE, payload, {
        key,
        now: LAST_KIOSK_SAVE,
      })
    const [attendance, reservationWrite] = await Promise.all([
      intent.checkIn(LAST_KIOSK_SAVE),
      write(),
    ])
    const saved = await (async () => {
      if (attendance.ok) return { intent, attendance }
      await responseBody(attendance, 409, 'SELECTION_EXPIRED')
      const reselected = await fixture.select(member, terminal, LAST_KIOSK_SAVE)
      return { intent: reselected, attendance: await reselected.checkIn(LAST_KIOSK_SAVE) }
    })()
    const original = parseKioskAttendance(await responseBody(saved.attendance))
    assert.equal(original.remainingSessions, 0)
    const retried = parseKioskAttendance(
      await responseBody(await saved.intent.checkIn(AT_EARLY_START, true)),
    )
    assert.equal(retried.attendanceId, original.attendanceId)
    assert.ok([200, 409].includes(reservationWrite.status), await reservationWrite.text())
    if (reservationWrite.ok) await responseBody(await write())
    const shouldActivate = race === 'purchase' ? reservationWrite.ok : !reservationWrite.ok
    const activated = await profile(member, EARLY_START)
    assert.equal(activated.status, shouldActivate ? 'active' : 'expired')
    const attendances = await database
      .prepare('SELECT count(*) AS count FROM attendances WHERE member_id=?')
      .bind(member.id)
      .first<{ count: number }>()
    assert.equal(attendances?.count, 1)
    const purchase = await purchaseRows(member)
    assert.equal(purchase.length, race === 'refund' || reservationWrite.ok ? 2 : 1)
    if (shouldActivate) {
      assert.equal(activated.membership?.id, purchase[1].periodId)
      assert.equal(activated.membership?.startDate, EARLY_START)
      const nextAttendance = await kiosk(member, terminal, AT_EARLY_START)
      const period = await database
        .prepare('SELECT contract_period_id AS id FROM attendances WHERE id=?')
        .bind(nextAttendance.receipt?.attendanceId)
        .first<string>('id')
      assert.equal(period, purchase[1].periodId)
    }
  }

  const monthEnd = await addMember()
  await startCurrent(monthEnd, '2027-04-30')
  await buy(monthEnd, nextSessions, '2027-03-30', reservation)
  assert(await manual(monthEnd, '2027-03-30T14:59:59.000Z'))
  const firstNew = await profile(monthEnd, '2027-03-31')
  assert.equal(firstNew.membership?.startDate, '2027-03-31')
  assert.equal(firstNew.membership?.endDate, calculateMembershipEndDate('2027-03-31', 1))
  await buy(monthEnd, nextSessions, '2027-03-31', reservation)
  const activeWithNext = await profile(monthEnd, '2027-03-31')
  assert.equal(activeWithNext.reservation?.startDate, '2027-05-01')
  assert.equal((await purchaseRows(monthEnd)).length, 3)

  const invalid = await addMember()
  await startCurrent(invalid)
  const invalidRequest = await fixture.purchaseBody(invalid, nextSessions, LAST_USE, {
    reserveNext: true,
    sessionReservation: { mode: 'fixed', endDate: '2027-02-28' },
  })
  await responseBody(
    await send(invalid, '/purchases', LAST_USE, invalidRequest),
    400,
    'INVALID_INPUT',
  )
  assert.equal((await purchaseRows(invalid)).length, 1)
  console.log(
    '#379 조기 소진·자연 만료, 계약 유형, 환불과 잔여 수정 제한, 마지막 출석과 구매·환불 경합 및 자정 재시도를 격리 D1에서 확인.',
  )
}
