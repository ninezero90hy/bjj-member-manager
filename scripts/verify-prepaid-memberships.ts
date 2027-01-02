import assert from 'node:assert/strict'
import type {
  D1Database,
  D1PreparedStatement,
  D1SessionConstraint,
} from '@cloudflare/workers-types'
import { addDays } from '../src/domain/membership.ts'
import { sortEndDate, sortMembers } from '../src/domain/memberSort.ts'
import { parseKioskAttendance } from '../src/domain/kioskAttendance.ts'
import { readAdminDashboard } from '../workers/dashboard/queries.ts'
import { createMembershipRefundStore } from '../workers/memberships/refunds.ts'
import { saveDashboardExpiryDays } from '../workers/dashboard/expiry-settings.ts'
import { createMemberHistoryStore } from '../workers/members/history.ts'
import { expectUnchanged } from './membership-regression/businessState.ts'
import {
  atNoon,
  FIRST_EXPIRY,
  INITIAL_DAY,
  NEXT_START,
  OTHER_DOJO,
  openIsolatedPrepaidFixture,
  type PrepaidFixture as Fixture,
  type Product,
  type Customer,
  responseBody,
} from './membership-regression/prepaid-fixture.ts'
import { verifyPrepaidMemberStates } from './membership-regression/prepaid-member-states.ts'
import { verifySessionPauses } from './membership-regression/session-pauses.ts'
import { verifySessionReservations } from './membership-regression/session-reservations.ts'
import { verifyPrepaidImports } from './membership-regression/prepaid-imports.ts'

async function verifyWeeklyTransitions(fixture: Fixture, products: Product[]) {
  const { database, addMember, buy, manual, kiosk, device, purchaseRows, assertAttendance } =
    fixture
  const monday = '2027-02-15'
  const wednesday = '2027-02-17'
  const thursday = '2027-02-18'
  const nextMonday = '2027-02-22'
  async function verifyOrder(
    oldLimit: number,
    newLimit: number,
    prior: number,
    kioskFirst: boolean,
  ) {
    try {
      const member = await addMember()
      const terminal = await device()
      await buy(member, products[oldLimit - 1], INITIAL_DAY, {
        endDate: wednesday,
        endDateReason: '합성 수요일 종료',
      })
      await buy(member, products[newLimit - 1], monday, { reserveNext: true })
      const [first, next] = await purchaseRows(member)
      for (let offset = 0; offset < prior; offset += 1) {
        const date = addDays(monday, offset)
        const id = await manual(member, atNoon(date))
        assert(id)
        await assertAttendance(member, id, date, first, offset + 1)
      }
      const before = await database
        .prepare('SELECT * FROM attendances WHERE member_id=? ORDER BY rowid')
        .bind(member.id)
        .all()
      const thursdayNoon = atNoon(thursday)
      const canCheckIn = prior < newLimit
      const status = canCheckIn ? 200 : 409
      const code = canCheckIn ? undefined : 'MEMBERSHIP_WEEKLY_LIMIT'
      const check = () => kiosk(member, terminal, thursdayNoon, status, code)
      const confirm = () => manual(member, thursdayNoon, status, code)
      const kioskResult = kioskFirst ? await check() : undefined
      const adminId = await confirm()
      const { receipt, selected } = kioskResult ?? (await check())
      assert.equal(selected.productName, next.productName)
      if (canCheckIn) {
        assert(receipt && adminId)
        assert.equal(receipt.attendanceId, adminId)
        assert.equal(receipt.outcome, kioskFirst ? 'created' : 'already_checked_in')
        await assertAttendance(
          member,
          adminId,
          thursday,
          next,
          prior + 1,
          kioskFirst ? terminal.id : undefined,
        )
      }
      if (!canCheckIn) {
        assert.deepEqual(
          await database
            .prepare('SELECT * FROM attendances WHERE member_id=? ORDER BY rowid')
            .bind(member.id)
            .all()
            .then((rows) => rows.results),
          before.results,
        )
      }
      const mondayNoon = atNoon(nextMonday)
      const nextResult = kioskFirst ? await kiosk(member, terminal, mondayNoon) : undefined
      const mondayAdminId = await manual(member, mondayNoon)
      const mondayReceipt = (nextResult ?? (await kiosk(member, terminal, mondayNoon))).receipt
      assert(mondayReceipt && mondayAdminId)
      assert.equal(mondayReceipt.attendanceId, mondayAdminId)
      assert.equal(mondayReceipt.outcome, kioskFirst ? 'created' : 'already_checked_in')
      await assertAttendance(
        member,
        mondayAdminId,
        nextMonday,
        next,
        1,
        kioskFirst ? terminal.id : undefined,
      )
      return canCheckIn
    } catch (error) {
      throw new Error(
        `주 ${oldLimit}일 → 주 ${newLimit}일, 월~수 ${prior}회, ${kioskFirst ? '키오스크' : '관리자'} 먼저`,
        { cause: error },
      )
    }
  }

  const kioskFirst: boolean[] = []
  const adminFirst: boolean[] = []
  for (let oldLimit = 1; oldLimit <= 7; oldLimit += 1) {
    for (let newLimit = 1; newLimit <= 7; newLimit += 1) {
      for (let prior = 0; prior <= Math.min(oldLimit, 3); prior += 1) {
        const results = await Promise.all([
          verifyOrder(oldLimit, newLimit, prior, true),
          verifyOrder(oldLimit, newLimit, prior, false),
        ])
        kioskFirst.push(results[0])
        adminFirst.push(results[1])
      }
    }
  }
  for (const order of [kioskFirst, adminFirst]) {
    assert.equal(order.length, 175)
    assert.equal(order.filter(Boolean).length, 141)
    assert.equal(order.filter((allowed) => !allowed).length, 34)
  }
  console.log(
    '#370 주간 전환 D1 175건 × 2순서: 순서별 목요일 허용 141·차단 34, 월요일 175건 모두 누적 1일.',
  )
}

async function verifyKioskPurchaseLinks(fixture: Fixture, seven: Product, three: Product) {
  const {
    database,
    addMember,
    buy,
    device,
    kiosk,
    select,
    manual,
    profile,
    purchaseRows,
    refundBody,
    send,
    assertAttendance,
  } = fixture
  const lastOpen = FIRST_EXPIRY + 'T14:54:59.000Z'
  const firstClosed = FIRST_EXPIRY + 'T14:55:00.000Z'
  const midnight = FIRST_EXPIRY + 'T15:00:00.000Z'
  const paid = '2027-02-25'
  for (const product of [three, seven]) {
    const member = await addMember()
    const terminal = await device()
    await buy(member, seven, INITIAL_DAY)
    await buy(member, product, paid, { reserveNext: true, actualPaidDate: undefined })
    const [first, next] = await purchaseRows(member)
    assert.equal(next.paidDate, paid)
    assert.equal(next.purchasedAt, atNoon(paid))
    assert.equal(next.recordedAt, atNoon(paid))
    assert.equal(next.startDate, NEXT_START)
    const opened = await kiosk(member, terminal, lastOpen)
    assert(opened.receipt)
    assert.equal(opened.selected.productName, first.productName)
    await assertAttendance(member, opened.receipt.attendanceId, FIRST_EXPIRY, first, 1, terminal.id)
    assert.equal(
      parseKioskAttendance(await responseBody(await opened.checkIn(firstClosed, true)))
        .attendanceId,
      opened.receipt.attendanceId,
    )
    await responseBody(
      await (await select(member, terminal, lastOpen)).checkIn(firstClosed),
      409,
      'KIOSK_ATTENDANCE_CLOSED',
    )
    assert.equal(await manual(member, FIRST_EXPIRY + 'T14:59:59.999Z'), opened.receipt.attendanceId)

    const started = await profile(member, NEXT_START)
    assert.equal(started.membership?.id, next.periodId)
    assert.equal(started.reservation, undefined)
    assert.deepEqual(await purchaseRows(member), [first, next])
    for (const [index, checkInAt] of [midnight, atNoon('2027-03-02')].entries()) {
      const result = await kiosk(member, terminal, checkInAt)
      assert(result.receipt)
      assert.equal(result.selected.productName, next.productName)
      const date = addDays(NEXT_START, index)
      await assertAttendance(
        member,
        result.receipt.attendanceId,
        date,
        next,
        index + 1,
        terminal.id,
      )
      const again = await kiosk(member, terminal, checkInAt)
      assert.equal(again.receipt?.outcome, 'already_checked_in')
      assert.equal(again.receipt?.attendanceId, result.receipt.attendanceId)
    }
    await assertAttendance(member, opened.receipt.attendanceId, FIRST_EXPIRY, first, 1, terminal.id)
  }
  const refunded = await addMember()
  const terminal = await device()
  await buy(refunded, seven, INITIAL_DAY)
  await buy(refunded, three, paid, { reserveNext: true, actualPaidDate: '2027-02-23' })
  const [first, next] = await purchaseRows(refunded)
  assert.equal(next.paidDate, '2027-02-23')
  const prior = await kiosk(refunded, terminal, atNoon(paid))
  assert(prior.receipt)
  const refundDay = '2027-02-26'
  const refund = await refundBody(refunded, refundDay)
  const key = crypto.randomUUID()
  const refundReceipt = await responseBody(
    await send(refunded, '/reservation-refunds', refundDay, refund, { key }),
  )
  const reopen = await kiosk(refunded, terminal, atNoon('2027-02-27'))
  assert(reopen.receipt)
  await assertAttendance(refunded, prior.receipt.attendanceId, paid, first, 1, terminal.id)
  await assertAttendance(refunded, reopen.receipt.attendanceId, '2027-02-27', first, 2, terminal.id)
  const expired = await kiosk(refunded, terminal, midnight, 409, 'MEMBERSHIP_EXPIRED')
  assert.equal(expired.selected.status, 'expired')
  assert.equal(
    await database
      .prepare('SELECT count(*) AS total FROM attendances WHERE member_id=?')
      .bind(refunded.id)
      .first('total'),
    2,
  )
  assert.equal(
    await database
      .prepare('SELECT count(*) AS total FROM attendances WHERE contract_period_id=?')
      .bind(next.periodId)
      .first('total'),
    0,
  )
  assert.deepEqual(await purchaseRows(refunded), [first, next])
  const paidHistory = await createMemberHistoryStore(database).read(
    fixture.actor,
    fixture.branch,
    refunded.id,
    1,
    atNoon(refundDay),
  )
  assert.deepEqual(
    paidHistory?.refunds.map(({ periodId, reservationPayment, endedOn }) => ({
      periodId,
      reservationPayment,
      endedOn,
    })),
    [{ periodId: next.periodId, reservationPayment: 'collected', endedOn: undefined }],
  )
  assert.deepEqual(
    await responseBody(await send(refunded, '/reservation-refunds', NEXT_START, refund, { key })),
    refundReceipt,
  )

  const rebooked = await addMember()
  await buy(rebooked, seven, INITIAL_DAY)
  await buy(rebooked, three, paid, { reserveNext: true })
  const priorReservation = await refundBody(rebooked, refundDay)
  const rebookKey = crypto.randomUUID()
  const originalRefund = await responseBody(
    await send(rebooked, '/reservation-refunds', refundDay, priorReservation, { key: rebookKey }),
  )
  await database
    .prepare('UPDATE membership_products SET name=?, version=version+1 WHERE id=?')
    .bind('합성 재예약 상품명', three.id)
    .run()
  await buy(rebooked, { ...three, version: three.version + 1 }, refundDay, { reserveNext: true })
  const [, oldReservation, replacement] = await purchaseRows(rebooked)
  assert.equal(replacement.productId, oldReservation.productId)
  assert.notEqual(replacement.productName, oldReservation.productName)
  assert.notEqual(replacement.id, oldReservation.id)
  assert.deepEqual(
    [replacement.startDate, replacement.endDate],
    [oldReservation.startDate, oldReservation.endDate],
  )
  const refundHistory = await createMemberHistoryStore(database).read(
    fixture.actor,
    fixture.branch,
    rebooked.id,
    1,
    atNoon(refundDay),
  )
  assert.deepEqual(
    refundHistory?.refunds.map(({ periodId, reservationPayment, endedOn }) => ({
      periodId,
      reservationPayment,
      endedOn,
    })),
    [{ periodId: oldReservation.periodId, reservationPayment: 'collected', endedOn: undefined }],
  )
  assert.deepEqual(
    await responseBody(
      await send(rebooked, '/reservation-refunds', NEXT_START, priorReservation, {
        key: rebookKey,
      }),
    ),
    originalRefund,
  )
  const result = await kiosk(rebooked, terminal, midnight)
  assert(result.receipt)
  await assertAttendance(
    rebooked,
    result.receipt.attendanceId,
    NEXT_START,
    replacement,
    1,
    terminal.id,
  )
  assert.equal(
    await database
      .prepare('SELECT count(*) AS total FROM attendances WHERE contract_period_id=?')
      .bind(oldReservation.periodId)
      .first('total'),
    0,
  )
  console.log(
    '#370 등록 키오스크와 D1: 시작 전 A, 시작일·이후 B(같은 상품 포함), 환불 후 A와 만료, 같은 상품 재예약 C 대조.',
  )
}

async function verifyEligibilityAndReads(fixture: Fixture, seven: Product, three: Product) {
  const {
    actor,
    branch,
    database,
    send,
    profile,
    buy,
    addMember,
    products,
    versions,
    purchaseRows,
    refundBody,
    purchaseBody,
  } = fixture
  const day = '2027-02-25'
  const current = await addMember()
  await buy(current, seven, INITIAL_DAY)
  const sessionProduct = await products.create(
    actor,
    branch,
    { name: '합성 횟수권', type: 'sessions', totalSessions: 12, isActive: true, salesTerms: '' },
    crypto.randomUUID(),
    atNoon(INITIAL_DAY),
  )
  const sessions = { id: sessionProduct.targetId, version: sessionProduct.version }
  const future = await addMember()
  await buy(future, seven, INITIAL_DAY, { startDate: NEXT_START })
  assert.equal((await profile(future, day)).status, 'upcoming')
  assert.equal((await profile(future, day)).reservation, undefined)
  await responseBody(
    await send(
      future,
      '/purchases',
      day,
      await purchaseBody(future, seven, day, { reserveNext: true }),
    ),
    409,
    'MEMBERSHIP_ADVANCE_PURCHASE_BLOCKED',
  )
  await responseBody(
    await send(
      current,
      '/purchases',
      day,
      await purchaseBody(current, sessions, day, { reserveNext: true }),
    ),
    400,
  )
  const reserve = await purchaseBody(current, three, day, { reserveNext: true })
  await responseBody(await send(current, '/purchases', day, reserve, { unauthorized: true }), 403)
  await responseBody(
    await send(current, '/purchases', day, { ...reserve, startDate: NEXT_START }),
    400,
  )
  await responseBody(
    await send(current, '/purchases', day, { ...reserve, endDate: '2027-05-31' }),
    400,
  )
  await responseBody(
    await send(current, '/purchases', day, { ...reserve, expectedToday: INITIAL_DAY }),
    409,
  )
  const overseas = await products.create(
    fixture.unauthorized,
    OTHER_DOJO,
    {
      name: '합성 타 지점 상품',
      type: 'months',
      weeklyAttendanceDays: 7,
      durationMonths: 1,
      isActive: true,
      salesTerms: '',
    },
    crypto.randomUUID(),
    atNoon(day),
  )
  await responseBody(
    await send(current, '/purchases', day, { ...reserve, productId: overseas.targetId }),
    400,
  )

  const otherMember = await addMember()
  await buy(otherMember, seven, INITIAL_DAY)
  await buy(otherMember, seven, day, { reserveNext: true })
  const expired = await addMember()
  await buy(expired, seven, INITIAL_DAY, { endDate: '2027-02-24', endDateReason: '합성 만료' })
  await buy(expired, seven, day)
  await responseBody(await send(current, '/purchases', day, reserve))
  const [first, second] = await purchaseRows(current)
  async function cannotAssign(incorrectPeriod: string) {
    await assert.rejects(
      database
        .prepare('UPDATE members SET reserved_period_id=? WHERE id=?')
        .bind(incorrectPeriod, current.id)
        .run(),
      /reservation period must belong/,
    )
  }
  const [sameDojoPeriod] = await purchaseRows(otherMember)
  await cannotAssign(sameDojoPeriod.periodId)
  await assert.rejects(
    database
      .prepare('UPDATE membership_periods SET member_id=? WHERE id=?')
      .bind(otherMember.id, second.periodId)
      .run(),
    /reservation period must belong/,
  )
  const overseasMemberId = 'prepaid-overseas-member'
  const overseasPeriodId = 'prepaid-overseas-period'
  await database.batch([
    database
      .prepare(
        `INSERT INTO members(id,dojo_id,name,phone,phone_last4,registered_date,created_at,updated_at)
      VALUES(?,?,?,'01044441234','1234',?,?,?)`,
      )
      .bind(overseasMemberId, OTHER_DOJO, '합성 다른 지점 회원', day, atNoon(day), atNoon(day)),
    database
      .prepare(
        `INSERT INTO membership_periods(id,dojo_id,member_id,start_date,end_date,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?)`,
      )
      .bind(
        overseasPeriodId,
        OTHER_DOJO,
        overseasMemberId,
        INITIAL_DAY,
        FIRST_EXPIRY,
        atNoon(day),
        atNoon(day),
      ),
  ])
  await cannotAssign(overseasPeriodId)
  await database
    .prepare('UPDATE members SET current_period_id=? WHERE id=?')
    .bind(overseasPeriodId, overseasMemberId)
    .run()
  const overseasMember = { id: overseasMemberId, lastFour: '1234' }
  const otherBranch = { branch: OTHER_DOJO, unauthorized: true }
  await responseBody(
    await send(
      overseasMember,
      '/purchases',
      day,
      {
        ...reserve,
        memberVersion: 1,
        periodVersion: 1,
        periodId: overseasPeriodId,
        productId: overseas.targetId,
      },
      otherBranch,
    ),
  )
  await responseBody(
    await send(
      overseasMember,
      '/reservation-refunds',
      day,
      {
        memberVersion: 2,
        periodVersion: 1,
        periodId: second.periodId,
        uncollected: false,
        refundDate: day,
        reason: '다른 지점 예약 대상',
      },
      otherBranch,
    ),
    409,
  )
  const member = await profile(current, day)
  assert.equal(member.membership?.id, first.periodId)
  assert.equal(member.membership?.endDate, FIRST_EXPIRY)
  assert.equal(member.reservation?.type, 'membership')
  assert.equal(sortEndDate(member, day), second.endDate)
  const view = await createMemberHistoryStore(database).read(
    actor,
    branch,
    current.id,
    1,
    atNoon(day),
  )
  assert(view)
  assert.equal(view.periods.length, 2)
  assert.deepEqual(
    view.purchases.map((purchase) => purchase.id),
    [second.id, first.id],
  )
  assert.deepEqual(
    view.payments.map((payment) => payment.purchaseId),
    [second.id, first.id],
  )
  const filter = async (productId: string, today: string) =>
    (
      await fixture.query.list(
        actor,
        branch,
        { q: member.name, status: 'all', productIds: [productId] },
        today,
        atNoon(today),
      )
    ).members.map(({ id }) => id)

  assert.deepEqual(await filter(seven.id, day), [current.id])
  assert.deepEqual(await filter(three.id, day), [])
  const pendingVersions = await versions(current, day)
  const pendingRefund = await refundBody(current, day)
  await expectUnchanged(database, '예약 환불일 누락 및 미수납 요청 차단', async () => {
    for (const invalidRefund of [
      { ...pendingRefund, refundDate: undefined },
      { ...pendingRefund, refundDate: '' },
      { ...pendingRefund, uncollected: true },
    ]) {
      await responseBody(await send(current, '/reservation-refunds', day, invalidRefund), 400)
    }
    const beforePayment = await send(current, '/reservation-refunds', day, {
      ...pendingRefund,
      refundDate: addDays(day, -1),
    })
    assert.equal((await responseBody(beforePayment, 400)).code, 'PAYMENT_AFTER_REFUND')
  })
  const retained = { memberId: current.id, requester: { adminId: actor.adminId } }
  await expectUnchanged(
    database,
    '대기 중 업무 차단',
    async () => {
      await responseBody(
        await send(current, '/purchases', day, { ...reserve, ...pendingVersions }),
        409,
        'MEMBERSHIP_RESERVATION_PENDING',
      )
      await responseBody(
        await send(
          current,
          '/membership-schedule',
          day,
          { ...pendingVersions, endDate: NEXT_START, reason: '합성 차단' },
          { method: 'PATCH' },
        ),
        409,
      )
      await responseBody(
        await send(
          current,
          '/membership-schedule',
          day,
          {
            ...pendingRefund,
            refundDate: undefined,
            uncollected: undefined,
            endDate: '2027-06-01',
          },
          { method: 'PATCH' },
        ),
        409,
      )
      await responseBody(
        await send(current, '/pauses', day, {
          ...pendingVersions,
          startDate: day,
          endDate: day,
          reason: '합성 차단',
          expectedToday: day,
        }),
        409,
      )
      await responseBody(
        await send(current, '/refunds', day, {
          ...pendingVersions,
          refundDate: day,
          reason: '합성 차단',
        }),
        409,
      )
      await responseBody(
        await send(current, '/withdraw', day, { version: pendingVersions.memberVersion }),
        409,
      )
      await responseBody(
        await send(current, '/reservation-refunds', day, pendingRefund, { unauthorized: true }),
        403,
      )
      await responseBody(
        await send(current, '/reservation-refunds', day, pendingRefund, { branch: OTHER_DOJO }),
        403,
      )
      const otherRefund = await refundBody(otherMember, day)
      await responseBody(
        await send(otherMember, '/reservation-refunds', day, {
          ...otherRefund,
          periodId: pendingRefund.periodId,
        }),
        409,
      )
      await responseBody(
        await send(current, '/reservation-refunds', day, {
          ...pendingRefund,
          periodId: otherRefund.periodId,
        }),
        409,
      )
    },
    retained,
  )

  await database
    .prepare('UPDATE membership_products SET is_active=0, version=version+1 WHERE id=?')
    .bind(three.id)
    .run()
  await responseBody(
    await send(
      otherMember,
      '/purchases',
      day,
      await purchaseBody(otherMember, { id: three.id, version: three.version + 1 }, day, {
        reserveNext: true,
      }),
    ),
    400,
  )
  const cutoffRefund = { ...pendingRefund, periodId: second.periodId, periodVersion: 1 }
  await expectUnchanged(
    database,
    '환불 조회 후 D1 예약 전 한국 자정',
    async () => {
      const deadline = FIRST_EXPIRY + 'T14:59:59.000Z'
      await assert.rejects(
        createMembershipRefundStore(database, { today: NEXT_START }).refund(
          actor,
          branch,
          current.id,
          cutoffRefund,
          crypto.randomUUID(),
          deadline,
          true,
        ),
        { code: 'CONFLICT' },
      )
    },
    retained,
  )
  const midnight = FIRST_EXPIRY + 'T15:00:00.000Z'
  const after = await responseBody(
    await send(current, '', NEXT_START, undefined, { now: midnight }),
  )
  assert.deepEqual(after.member, await profile(current, NEXT_START))
  const activated = await profile(current, NEXT_START)
  assert.equal(activated.membership?.id, second.periodId)
  assert.equal(activated.membership?.productName, second.productName)
  assert.equal(activated.membership?.endDate, second.endDate)
  assert.deepEqual(activated.membership?.terms, {
    type: 'months',
    weeklyAttendanceDays: second.weekly,
  })
  assert.equal(activated.reservation, undefined)
  assert.deepEqual(await filter(seven.id, NEXT_START), [])
  assert.deepEqual(await filter(three.id, NEXT_START), [current.id])
  await responseBody(
    await send(current, '/reservation-refunds', NEXT_START, pendingRefund, { now: midnight }),
    409,
  )
  const correction = {
    ...(await versions(current, NEXT_START)),
    scheduleId: second.id,
    reason: '합성 시작일 정정',
  }
  await responseBody(
    await send(
      current,
      '/membership-schedule',
      NEXT_START,
      { ...correction, startDate: FIRST_EXPIRY, endDate: '2027-05-27' },
      { method: 'PATCH' },
    ),
    409,
  )
  await responseBody(
    await send(
      current,
      '/membership-schedule',
      NEXT_START,
      { ...correction, startDate: '2027-03-02', endDate: '2027-06-01' },
      { method: 'PATCH' },
    ),
  )
  const corrected = await profile(current, NEXT_START)
  assert.equal(corrected.membership?.id, second.periodId)
  assert.equal(corrected.status, 'upcoming')
  assert.equal(corrected.reservation, undefined)
  const afterAttendance = '2027-03-02'
  assert(await fixture.manual(current, atNoon(afterAttendance)))
  await responseBody(
    await send(
      current,
      '/membership-schedule',
      afterAttendance,
      {
        ...correction,
        ...(await versions(current, afterAttendance)),
        startDate: '2027-03-03',
        endDate: '2027-06-02',
      },
      { method: 'PATCH' },
    ),
    409,
  )
  await responseBody(
    await send(current, '/refunds', afterAttendance, {
      ...(await versions(current, afterAttendance)),
      refundDate: afterAttendance,
      reason: '합성 일반 환불',
    }),
  )
  assert.equal((await profile(current, afterAttendance)).membership?.id, second.periodId)
  assert.equal((await profile(current, afterAttendance)).status, 'refunded')
  const restarted = '2027-03-03'
  await buy(current, seven, restarted)
  const [, , replacement] = await purchaseRows(current)
  assert.equal((await profile(current, restarted)).membership?.id, replacement.periodId)
  const checkIn = await fixture.manual(current, atNoon(restarted))
  assert(checkIn)
  await fixture.assertAttendance(current, checkIn, restarted, replacement, 1)
  const [, activatedOther] = await purchaseRows(otherMember)
  await responseBody(
    await send(otherMember, '/pauses', NEXT_START, {
      ...(await versions(otherMember, NEXT_START)),
      startDate: NEXT_START,
      endDate: NEXT_START,
      expectedToday: NEXT_START,
      reason: '합성 이용 시작 후 휴회',
    }),
  )
  assert.equal(
    await database
      .prepare('SELECT count(*) AS count FROM attendances WHERE member_id=?')
      .bind(otherMember.id)
      .first('count'),
    0,
  )
  await expectUnchanged(database, '이용을 시작한 예약권의 휴회 중 탈퇴 거절', async () => {
    const { memberVersion } = await versions(otherMember, NEXT_START)
    await responseBody(
      await send(otherMember, '/withdraw', NEXT_START, { version: memberVersion }),
      409,
      'CONFLICT',
    )
  })
  const afterPause = '2027-03-02'
  await expectUnchanged(
    database,
    '출석 없이 후속 휴회를 거친 예약권은 시작일 정정 불가',
    async () => {
      await responseBody(
        await send(
          otherMember,
          '/membership-schedule',
          afterPause,
          {
            ...(await versions(otherMember, afterPause)),
            scheduleId: activatedOther.id,
            startDate: afterPause,
            endDate: '2027-04-01',
            reason: '합성 시작일 정정 거절',
          },
          { method: 'PATCH' },
        ),
        409,
      )
    },
    { memberId: otherMember.id, requester: { adminId: actor.adminId } },
  )
  console.log(
    '#370 상품·지점 권한·제한·목록 필터/정렬·수납 및 이력·개시일 정정·일반 환불 후 주간 하한 대조.',
  )
}

async function verifyDashboardAndMidnight(fixture: Fixture, seven: Product) {
  const {
    actor,
    branch,
    database,
    send,
    addMember,
    buy,
    refundBody,
    profile,
    purchaseRows,
    device,
    select,
    manual,
    assertAttendance,
  } = fixture
  const expiry = (day: string) => readAdminDashboard(database, actor, branch, day, atNoon(day))
  for (const [days, offset, appears] of [
    [1, 0, true],
    [7, 7, true],
    [14, 15, false],
    [30, 30, true],
  ] as const) {
    const day = '2027-02-04'
    const member = await addMember()
    const end = addDays(day, offset)
    await buy(member, seven, INITIAL_DAY, { endDate: end, endDateReason: '합성 집계 경계' })
    await saveDashboardExpiryDays(database, actor, branch, days, crypto.randomUUID(), atNoon(day))
    const before = await expiry(day)
    const fits = (rows: typeof before.members) => rows.some(({ id }) => id === member.id)
    assert.equal(fits(before.members), appears)
    await buy(member, seven, day, { reserveNext: true })
    const reserved = await expiry(day)
    assert.equal(fits(reserved.members), false)
    assert.equal(reserved.expiringCount, before.expiringCount - Number(appears))
    await responseBody(
      await send(member, '/reservation-refunds', day, await refundBody(member, day)),
    )
    const refunded = await expiry(day)
    assert.equal(fits(refunded.members), appears)
    assert.equal(refunded.expiringCount, before.expiringCount)
  }
  const sortedToday = '2027-02-25'
  const ranked = await addMember()
  const benchmark = await addMember()
  await buy(ranked, seven, INITIAL_DAY)
  await buy(benchmark, seven, INITIAL_DAY, {
    endDate: '2027-03-10',
    endDateReason: '합성 비교 대상',
  })
  const rank = async () => {
    const members = await Promise.all(
      [ranked, benchmark].map((member) => profile(member, sortedToday)),
    )
    return sortMembers(
      members.map((member) => ({ ...member, endDate: sortEndDate(member, sortedToday) })),
      'expiry',
      sortedToday,
    ).map(({ id }) => id)
  }
  assert.deepEqual(await rank(), [ranked.id, benchmark.id])
  await buy(ranked, seven, sortedToday, { reserveNext: true })
  assert.deepEqual(await rank(), [benchmark.id, ranked.id])
  await responseBody(
    await send(ranked, '/reservation-refunds', sortedToday, await refundBody(ranked, sortedToday)),
  )
  assert.deepEqual(await rank(), [ranked.id, benchmark.id])
  const horizonMember = await addMember()
  const monthEndsOnHorizon = '2027-03-31'
  await buy(horizonMember, seven, '2027-03-01')
  await buy(horizonMember, seven, monthEndsOnHorizon, { reserveNext: true })
  const [, horizon] = await purchaseRows(horizonMember)
  const horizonDashboard = await expiry(monthEndsOnHorizon)
  assert.equal(horizonDashboard.expiryThrough, horizon.endDate)
  assert(!horizonDashboard.members.some(({ id }) => id === horizonMember.id))

  const member = await addMember()
  await buy(member, seven, INITIAL_DAY)
  await buy(member, seven, FIRST_EXPIRY, { reserveNext: true })
  const [first, next] = await purchaseRows(member)
  const kioskDevice = await device()
  const intent = await select(member, kioskDevice, FIRST_EXPIRY + 'T14:54:59.999Z')
  await responseBody(
    await intent.checkIn(FIRST_EXPIRY + 'T14:55:00.000Z'),
    409,
    'KIOSK_ATTENDANCE_CLOSED',
  )
  await responseBody(
    await intent.checkIn(FIRST_EXPIRY + 'T14:59:59.999Z'),
    409,
    'KIOSK_ATTENDANCE_CLOSED',
  )
  assert.equal(
    await database
      .prepare('SELECT count(*) AS total FROM attendances WHERE member_id=?')
      .bind(member.id)
      .first('total'),
    0,
  )
  const before = await manual(member, FIRST_EXPIRY + 'T14:59:59.999Z')
  assert(before)
  await assertAttendance(member, before, FIRST_EXPIRY, first, 1)
  assert.equal((await profile(member, FIRST_EXPIRY)).membership?.id, first.periodId)
  assert.equal((await profile(member, NEXT_START)).membership?.id, next.periodId)
  const post = await select(member, kioskDevice, FIRST_EXPIRY + 'T15:00:00.000Z')
  assert.equal(post.selected.today, NEXT_START)
  const receipt = parseKioskAttendance(await responseBody(await post.checkIn()))
  await assertAttendance(member, receipt.attendanceId, NEXT_START, next, 1, kioskDevice.id)
  const dashboard = await expiry(NEXT_START)
  assert(dashboard.members.some(({ id, endDate }) => id === member.id && endDate === next.endDate))
  assert(!dashboard.recentlyExpiredMembers?.some(({ id }) => id === member.id))
  console.log(
    '#370 한국 자정·키오스크 23:55 차단·관리자 예외·조회 전환과 만료 집계 포함 경계 대조.',
  )
}

function interceptWrite(database: D1Database, before?: () => Promise<void>, loseResponse = false) {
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
              if (intercepted || statements.length < 5) return session.batch(statements)
              intercepted = true
              await before?.()
              const result = await session.batch(statements)
              if (loseResponse) throw new Error('합성 응답 유실')
              return result
            }
          },
        })
      }
    },
  })
}

async function verifyRestrictionsAndRaces(fixture: Fixture, seven: Product, three: Product) {
  const {
    database,
    actor,
    branch,
    send,
    buy,
    addMember,
    versions,
    purchaseBody,
    refundBody,
    profile,
    purchaseRows,
  } = fixture
  const day = '2027-02-23'
  async function initial() {
    const member = await addMember()
    await buy(member, seven, INITIAL_DAY)
    return member
  }
  const scope = (member: Customer) => ({
    memberId: member.id,
    requester: { adminId: actor.adminId },
  })
  const pauseInput = async (member: Customer, startDate: string, endDate: string, today = day) => ({
    ...(await versions(member, today)),
    startDate,
    endDate,
    expectedToday: today,
    reason: '합성 휴회',
  })

  for (const { start, end, action, checkDay, kept } of [
    { start: '2027-02-24', end: '2027-02-25', action: 'cancel', checkDay: day, kept: 0 },
    { start: day, end: '2027-02-25', action: 'return', checkDay: day, kept: 0 },
    { start: day, end: '2027-02-25', action: 'return', checkDay: '2027-02-24', kept: 1 },
    { start: day, end: '2027-02-25', action: 'expire', checkDay: '2027-02-26', kept: 3 },
    { start: '2027-02-24', end: '2027-02-25', action: 'expire', checkDay: '2027-02-26', kept: 2 },
    { start: FIRST_EXPIRY, end: FIRST_EXPIRY, action: 'expire', checkDay: NEXT_START, kept: 1 },
  ]) {
    const member = await initial()
    await responseBody(await send(member, '/pauses', day, await pauseInput(member, start, end)))
    await expectUnchanged(
      database,
      '열린 휴회 뒤 예약 거절',
      async () => {
        await responseBody(
          await send(
            member,
            '/purchases',
            day,
            await purchaseBody(member, three, day, { reserveNext: true }),
          ),
          409,
          'MEMBERSHIP_PAUSED',
        )
      },
      scope(member),
    )
    if (action !== 'expire') {
      const pauseId = await database
        .prepare('SELECT id FROM membership_pauses WHERE member_id=?')
        .bind(member.id)
        .first<string>('id')
      assert(pauseId)
      await responseBody(
        await send(member, `/pauses/${pauseId}/${action}`, checkDay, {
          ...(await versions(member, checkDay)),
          expectedToday: checkDay,
          reason: '합성 해결',
        }),
      )
    }
    assert.equal((await profile(member, checkDay)).membership?.endDate, addDays(FIRST_EXPIRY, kept))
    await buy(member, three, checkDay, { reserveNext: true })
    assert.equal(
      (await profile(member, checkDay)).reservation?.startDate,
      addDays(FIRST_EXPIRY, kept + 1),
    )
  }

  for (const action of ['pause_now', 'pause_later', 'adjustment', 'refund', 'withdraw'] as const) {
    for (const purchaseWins of [true, false]) {
      const member = await initial()
      const reserve = await purchaseBody(member, three, day, { reserveNext: true })
      const ver = await versions(member, day)
      const request = (() => {
        switch (action) {
          case 'pause_now':
            return {
              endpoint: '/pauses',
              body: {
                ...ver,
                startDate: day,
                endDate: day,
                expectedToday: day,
                reason: '경합 휴회',
              },
            }
          case 'pause_later':
            return {
              endpoint: '/pauses',
              body: {
                ...ver,
                startDate: '2027-02-25',
                endDate: '2027-02-25',
                expectedToday: day,
                reason: '경합 휴회',
              },
            }
          case 'adjustment':
            return {
              endpoint: '/membership-schedule',
              method: 'PATCH',
              body: { ...ver, endDate: '2027-03-02', reason: '경합 정정' },
            }
          case 'refund':
            return { endpoint: '/refunds', body: { ...ver, refundDate: day, reason: '경합 환불' } }
          case 'withdraw':
            return { endpoint: '/withdraw', body: { version: ver.memberVersion } }
        }
      })()
      const competing = (db?: D1Database) =>
        send(member, request.endpoint, day, request.body, { method: request.method, db })
      const purchasing = (db?: D1Database) => send(member, '/purchases', day, reserve, { db })
      const [winner, loser] = purchaseWins ? [purchasing, competing] : [competing, purchasing]
      let verified = false
      await responseBody(
        await loser(
          interceptWrite(database, async () => {
            await responseBody(await winner())
            verified = true
          }),
        ),
        409,
      )
      assert(verified)
      const after = await profile(member, day)
      assert.equal(after.reservation?.type === 'membership', purchaseWins)
      assert.equal((await purchaseRows(member)).length, purchaseWins ? 2 : 1)
      if (purchaseWins) {
        const refundKey = crypto.randomUUID()
        const refund = await refundBody(member, day)
        await responseBody(
          await send(member, '/reservation-refunds', day, refund, { key: refundKey }),
        )
        const cleared = await versions(member, day)
        await responseBody(
          await send(
            member,
            request.endpoint,
            day,
            {
              ...request.body,
              ...(action === 'withdraw' ? { version: cleared.memberVersion } : cleared),
            },
            { method: request.method },
          ),
        )
      }
    }
  }

  for (const reuseKey of [true, false]) {
    const member = await initial()
    const reserve = await purchaseBody(member, three, day, { reserveNext: true })
    const key = crypto.randomUUID()
    const results = await Promise.all([
      send(member, '/purchases', day, reserve, { key }),
      send(member, '/purchases', day, reserve, { key: reuseKey ? key : crypto.randomUUID() }),
    ])
    assert.deepEqual(results.map(({ status }) => status).sort(), reuseKey ? [200, 200] : [200, 409])
    if (reuseKey) assert.deepEqual(await results[0].json(), await results[1].json())
    assert.equal((await purchaseRows(member)).length, 2)
    const refund = await refundBody(member, day)
    const refundKey = crypto.randomUUID()
    const refunds = await Promise.all([
      send(member, '/reservation-refunds', day, refund, { key: refundKey }),
      send(member, '/reservation-refunds', day, refund, {
        key: reuseKey ? refundKey : crypto.randomUUID(),
      }),
    ])
    assert.deepEqual(refunds.map(({ status }) => status).sort(), reuseKey ? [200, 200] : [200, 409])
    assert.equal(
      await database
        .prepare('SELECT count(*) AS total FROM membership_refunds WHERE member_id=?')
        .bind(member.id)
        .first('total'),
      1,
    )
  }

  const overlap = await initial()
  const id = 'prepaid-archived-overlap'
  await database
    .prepare(
      `INSERT INTO membership_periods(id,dojo_id,member_id,start_date,end_date,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?)`,
    )
    .bind(id, branch, overlap.id, NEXT_START, '2027-03-02', atNoon(day), atNoon(day))
    .run()
  await expectUnchanged(
    database,
    '이전 유효 이용기간과 겹침',
    async () => {
      await responseBody(
        await send(
          overlap,
          '/purchases',
          day,
          await purchaseBody(overlap, three, day, { reserveNext: true }),
        ),
        409,
        'MEMBERSHIP_PURCHASE_START_OVERLAP',
      )
    },
    scope(overlap),
  )
  console.log(
    '#370 휴회 예약·진행·해결 여섯 가지와 휴회·정정·환불·탈퇴 경합, 중복·재시도·기존 일정 겹침 대조.',
  )
}

async function verifyAtomicRecovery(fixture: Fixture, seven: Product, three: Product) {
  const { database, actor, send, buy, addMember, purchaseBody, refundBody, profile, purchaseRows } =
    fixture
  const day = '2027-02-24'
  const member = await addMember()
  await buy(member, seven, INITIAL_DAY)
  const reserve = await purchaseBody(member, three, day, { reserveNext: true })
  const key = crypto.randomUUID()
  const scope = { memberId: member.id, requester: { adminId: actor.adminId } }
  async function failEachStage(
    endpoint: string,
    body: object,
    operations: readonly (readonly [string, string])[],
  ) {
    for (const [operation, table] of operations) {
      await database
        .prepare(
          `CREATE TRIGGER prepaid_write_failure BEFORE ${operation} ON ${table}
        BEGIN SELECT RAISE(ABORT, '합성 배치 오류'); END`,
        )
        .run()
      try {
        await expectUnchanged(
          database,
          endpoint + ' ' + table,
          async () => {
            await responseBody(await send(member, endpoint, day, body), 503)
          },
          scope,
        )
      } finally {
        await database.prepare('DROP TRIGGER prepaid_write_failure').run()
      }
    }
  }
  const common = [
    ['INSERT', 'audit_logs'],
    ['INSERT', 'membership_period_changes'],
    ['UPDATE', 'members'],
    ['INSERT', 'idempotency_requests'],
    ['UPDATE', 'idempotency_requests'],
  ] as const
  await failEachStage('/purchases', reserve, [
    ...common,
    ['INSERT', 'membership_periods'],
    ['INSERT', 'membership_purchases'],
    ['INSERT', 'payments'],
    ['INSERT', 'membership_schedules'],
  ])
  // 무변경 쓰기도 구매 전체를 되돌려야 한다.
  await database
    .prepare(
      `CREATE TRIGGER prepaid_skip_payment BEFORE INSERT ON payments BEGIN SELECT RAISE(IGNORE); END`,
    )
    .run()
  try {
    await expectUnchanged(
      database,
      '결제 0행 전체 롤백',
      async () => {
        await responseBody(await send(member, '/purchases', day, reserve), 503)
      },
      scope,
    )
  } finally {
    await database.prepare('DROP TRIGGER prepaid_skip_payment').run()
  }

  await responseBody(
    await send(member, '/purchases', day, reserve, {
      key,
      db: interceptWrite(database, undefined, true),
    }),
    503,
  )
  const [first, reserved] = await purchaseRows(member)
  assert(reserved)
  const refund = await refundBody(member, day)
  await failEachStage('/reservation-refunds', refund, [
    ...common,
    ['INSERT', 'membership_refunds'],
    ['UPDATE', 'membership_periods'],
  ])
  const refundKey = crypto.randomUUID()
  await responseBody(
    await send(member, '/reservation-refunds', day, refund, {
      key: refundKey,
      db: interceptWrite(database, undefined, true),
    }),
    503,
  )
  const cleared = await profile(member, day)
  assert.equal(cleared.reservation, undefined)
  assert.equal(cleared.membership?.id, first.periodId)
  assert.equal(
    await database
      .prepare(
        `SELECT json_extract(after_json, '$.refundDate') FROM audit_logs
    WHERE target_id=? AND operation='membership_reserved_refund'`,
      )
      .bind(reserved.periodId)
      .first("json_extract(after_json, '$.refundDate')"),
    day,
  )
  await responseBody(await send(member, '/reservation-refunds', day, refund), 409)
  await buy(member, three, day, { reserveNext: true })
  const [, original, next] = await purchaseRows(member)
  assert.deepEqual(original, reserved)
  await expectUnchanged(
    database,
    '다른 예약이 시작된 뒤 최초 구매와 환불 결과 재확인',
    async () => {
      const bought = await responseBody(
        await send(member, '/purchases', NEXT_START, reserve, { key }),
      )
      const refunded = await responseBody(
        await send(member, '/reservation-refunds', NEXT_START, refund, { key: refundKey }),
      )
      assert.equal(bought.version, 3)
      assert.equal(refunded.version, 4)
    },
    scope,
  )
  assert.equal((await profile(member, NEXT_START)).membership?.id, next.periodId)
  await buy(member, seven, NEXT_START, { reserveNext: true })
  const [, , , following] = await purchaseRows(member)
  assert.equal(following.startDate, addDays(next.endDate, 1))
  assert.equal((await profile(member, following.startDate)).membership?.id, following.periodId)
  console.log(
    '#370 예약 구매·환불 저장 단계별 D1 롤백, 응답 유실, 최초 키 재확인 및 연속 전환 대조.',
  )
}

await verifyPrepaidImports()
const { fixture, dispose } = await openIsolatedPrepaidFixture()
try {
  const products = await Promise.all([1, 2, 3, 4, 5, 6, 7].map((days) => fixture.product(days)))
  const offer = await fixture.product(3, 3)
  await verifyKioskPurchaseLinks(fixture, products[6], offer)
  await verifyDashboardAndMidnight(fixture, products[6])
  const eligibleOffer = await fixture.product(3, 3)
  await verifyEligibilityAndReads(fixture, products[6], eligibleOffer)
  const raceOffer = await fixture.product(3, 3)
  await verifyRestrictionsAndRaces(fixture, products[6], raceOffer)
  await verifyAtomicRecovery(fixture, products[6], raceOffer)
  await verifyPrepaidMemberStates(fixture)
  await verifySessionReservations(fixture, products[6])
  await verifySessionPauses(fixture)
  await verifyWeeklyTransitions(fixture, products)
} finally {
  await dispose()
}
