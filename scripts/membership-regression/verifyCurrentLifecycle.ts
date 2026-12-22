import assert from 'node:assert/strict'
import { addDays } from '../../src/domain/membership.ts'
import { isRecord } from '../../workers/auth/http.ts'
import { attendanceFixture } from '../verify-kiosk-attendance.ts'
import { expectUnchanged } from './businessState.ts'
import type { RegressionFixture } from './fixture.ts'

const december = (day: number) => `2026-12-${day}`
const saleDate = '2026-12-01'
const reason = '휴회·환불 뒤 재구매 검증'

export async function verifyCurrentLifecycle(fixture: RegressionFixture) {
  const { database, actor, offered, addMember, buy, mutate, version, getRows, attend, assertCode } =
    fixture
  const product = (limit: number) => offered[limit === 3 ? 0 : 1].targetId

  async function member(name: string, index: number, limit: number, end: number) {
    const id = await addMember(name, `0108840${8700 + index}`)
    await assertCode(
      await buy(id, product(limit), saleDate, {
        endDate: december(end),
        endDateReason: reason,
      }),
      200,
    )
    return id
  }
  async function check(
    id: string,
    device: RegressionFixture['device'],
    day: number,
    expected: number | string,
  ) {
    const date = december(day)
    const query = database
      .prepare(
        'SELECT id, weekly_attendance_days FROM attendances WHERE member_id=? AND attendance_date=?',
      )
      .bind(id, date)
    const before = (await query.all()).results
    const request = () => attend(id, date, true, device)
    const outcome =
      typeof expected === 'number'
        ? await request()
        : await expectUnchanged(database, date, request, {
            memberId: id,
            requester: { deviceId: device.deviceId },
          })
    const after = (await query.all()).results
    if (typeof expected === 'number') {
      await assertCode(outcome, 200)
      assert.equal(after.length, 1, date)
      assert.equal(after[0].weekly_attendance_days, expected, date)
      return
    }
    await assertCode(outcome, 409, expected)
    assert.deepEqual(after, before, date)
  }
  async function pause(id: string, day: number, start: number, end: number) {
    const date = december(day)
    await assertCode(
      await mutate(id, 'pauses', date, {
        ...(await version(id, date)),
        expectedToday: date,
        startDate: december(start),
        endDate: december(end),
        reason,
      }),
      200,
    )
  }
  async function resolve(id: string, day: number, action: 'return' | 'cancel') {
    const date = december(day)
    const pauseId = await database
      .prepare('SELECT id FROM membership_pauses WHERE member_id=?')
      .bind(id)
      .first<string>('id')
    assert(pauseId)
    await assertCode(
      await mutate(id, `pauses/${pauseId}/${action}`, date, {
        ...(await version(id, date)),
        expectedToday: date,
        reason,
      }),
      200,
    )
  }
  async function refund(id: string, day: number) {
    const date = december(day)
    const fields = { ...(await version(id, date)), refundDate: date, reason }
    const key = crypto.randomUUID()
    for (let attempt = 0; attempt < 2; attempt++) {
      await assertCode(await mutate(id, 'refunds', date, fields, 'POST', key), 200)
    }
    const result = await database
      .prepare('SELECT COUNT(*) AS total FROM membership_refunds WHERE member_id=?')
      .bind(id)
      .first<number>('total')
    assert.equal(result, 1, date)
  }
  async function blockedPurchase(
    id: string,
    day: number,
    nextLimit: number,
    code = 'MEMBERSHIP_ADVANCE_PURCHASE_BLOCKED',
  ) {
    const denied = await expectUnchanged(
      database,
      december(day),
      () => buy(id, product(nextLimit), december(day)),
      {
        memberId: id,
        requester: { adminId: actor.adminId },
      },
    )
    await assertCode(denied, 409, code)
  }

  const pauseCases = [
    {
      name: '양방향 자연 휴회 3→7',
      limit: 3,
      queued: [22, 23] as const,
      end: 23,
      action: null,
      finalEnd: 25,
      available: [24, 25],
    },
    {
      name: '양방향 자연 휴회 7→3',
      limit: 7,
      queued: [22, 23] as const,
      end: 23,
      action: null,
      finalEnd: 25,
      available: [24, 25],
    },
    {
      name: '주간 경계용 하루 휴회',
      limit: 7,
      queued: [26, 26] as const,
      end: 26,
      action: null,
      finalEnd: 27,
      available: [27],
    },
    {
      name: '예약 취소',
      limit: 3,
      queued: [23, 24] as const,
      end: 24,
      action: 'cancel',
      finalEnd: 24,
      available: [23],
    },
    {
      name: '첫날 조기 복귀',
      limit: 7,
      queued: [22, 23] as const,
      end: 23,
      action: 'return',
      finalEnd: 23,
      available: [22, 23],
    },
    {
      name: '중간 조기 복귀',
      limit: 3,
      queued: [22, 24] as const,
      end: 24,
      action: 'return',
      finalEnd: 25,
      available: [23, 24],
    },
  ] as const
  for (const [index, c] of pauseCases.entries()) {
    const id = await member(c.name, index, c.limit, c.end)
    const device = await attendanceFixture(database, actor, `0103340${7750 + index}`)
    const nextLimit = c.limit === 3 ? 7 : 3
    const [first, last] = c.queued
    await pause(id, 22, first, last)
    const extended = addDays(december(c.end), last - first + 1)
    const [schedule] = await getRows(id, december(22))
    assert.equal(schedule.endDate, extended, c.name)
    await blockedPurchase(id, 22, nextLimit, 'MEMBERSHIP_PAUSED')
    if (c.action === 'cancel') await resolve(id, 22, 'cancel')
    if (c.action === null) {
      for (let day = first; day <= last; day++) {
        await check(id, device, day, 'MEMBERSHIP_PAUSED')
      }
    }
    if (c.action === 'return') {
      await check(id, device, 22, 'MEMBERSHIP_PAUSED')
      await resolve(id, c.finalEnd === 23 ? 22 : 23, 'return')
    }
    for (const day of c.available) await check(id, device, day, c.limit)
    assert.equal((await getRows(id, december(c.finalEnd)))[0].endDate, december(c.finalEnd), c.name)
    await blockedPurchase(id, c.finalEnd, nextLimit)
    const nextDay = c.finalEnd + 1
    await assertCode(await buy(id, product(nextLimit), december(nextDay)), 200)
    await check(id, device, nextDay, nextLimit)
    assert.equal(
      await database
        .prepare('SELECT COUNT(*) AS total FROM membership_purchases WHERE member_id=?')
        .bind(id)
        .first<number>('total'),
      2,
      c.name,
    )
  }

  const gap = await member('만료 후 미래 시작과 환불', 20, 7, 22)
  const gapDevice = await attendanceFixture(database, actor, '01033407770')
  await check(gap, gapDevice, 23, 'MEMBERSHIP_EXPIRED')
  await assertCode(await buy(gap, product(3), december(23), { startDate: december(24) }), 200)
  await check(gap, gapDevice, 23, 'MEMBERSHIP_NOT_STARTED')
  await refund(gap, 23)
  await check(gap, gapDevice, 24, 'MEMBERSHIP_REFUNDED')

  for (const [index, day] of [24, 25].entries()) {
    const id = await member('새 권의 환불과 출석 보존 ' + day, 21 + index, 7, 23)
    const device = await attendanceFixture(database, actor, `0103340${7771 + index}`)
    await check(id, device, 23, 7)
    await assertCode(await buy(id, product(3), december(24)), 200)
    await check(id, device, 24, 3)
    await refund(id, day)
    await check(id, device, day, 'MEMBERSHIP_REFUNDED')
    const old = await database
      .prepare(
        'SELECT attendance_date AS day, weekly_attendance_days AS limitDays FROM attendances WHERE member_id=? ORDER BY attendance_date',
      )
      .bind(id)
      .all()
    assert.deepEqual(old.results, [
      { day: december(23), limitDays: 7 },
      { day: december(24), limitDays: 3 },
    ])
    if (day === 25) {
      await assertCode(await buy(id, product(7), december(25)), 200)
      const receipt = await attend(id, december(25), true, device)
      await assertCode(receipt, 200)
      assert(isRecord(receipt.body))
      assert.equal(receipt.body.attendedWeekDays, 1)
    }
  }

  const future = await member('자연 만료 뒤 2월 시작 공백', 23, 7, 26)
  const futureDevice = await attendanceFixture(database, actor, '01033407773')
  await check(future, futureDevice, 27, 'MEMBERSHIP_EXPIRED')
  await assertCode(await buy(future, product(3), december(27), { startDate: '2027-02-05' }), 200)
  await check(future, futureDevice, 27, 'MEMBERSHIP_NOT_STARTED')
}
