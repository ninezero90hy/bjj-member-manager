import assert from 'node:assert/strict'
import { expectUnchanged } from './businessState.ts'
import type { RegressionFixture } from './fixture.ts'
import { attendanceFixture } from '../verify-kiosk-attendance.ts'

export async function verifyLifecycle({
  database,
  actor,
  offered,
  addMember,
  buy,
  mutate,
  version,
  change,
  assertCode,
  attend,
  legacyAdvance,
  getRows,
}: RegressionFixture) {
  const lifecycle = [
    ['L001', 'pause-natural37'],
    ['L002', 'pause-natural73'],
    ['L003', 'pause-weekreset'],
    ['L004', 'pause-cancel'],
    ['L005', 'pause-return-first'],
    ['L006', 'pause-return-mid'],
    ['L007', 'pause-guard-advance'],
    ['L008', 'pause-guard-active'],
    ['L009', 'refund-prior'],
    ['L010', 'refund-gap'],
    ['L011', 'refund-switch'],
    ['L012', 'refund-after'],
    ['L013', 'refund-pause-booked'],
    ['L014', 'refund-pause-first'],
    ['L015', 'refund-pause-mid'],
  ] as const
  const p = (date: number) => `2026-12-${date}`
  for (const [index, [id, label]] of lifecycle.entries()) {
    const fromLimit = [
      'pause-natural73',
      'pause-weekreset',
      'pause-return-first',
      'pause-guard-advance',
      'refund-gap',
      'refund-switch',
      'refund-pause-first',
    ].includes(label)
      ? 7
      : 3
    const nextLimit = fromLimit === 7 ? 3 : 7
    const from = offered[fromLimit === 3 ? 0 : 1]
    const to = offered[nextLimit === 3 ? 0 : 1]
    const terminal = await attendanceFixture(database, actor, `0103300${7500 + index}`)
    const memberId = await addMember(id + ' ' + label, `0108800${8500 + index}`)
    const saleDate = '2026-11-21'
    const cutoffByScenario: Record<string, number> = {
      'pause-weekreset': 26,
      'pause-cancel': 24,
      'pause-return-mid': 24,
      'pause-guard-active': 24,
      'refund-pause-mid': 24,
    }
    const cutoff = cutoffByScenario[label] ?? 23
    await assertCode(
      await buy(memberId, from.targetId, saleDate, {
        endDate: p(cutoff),
        endDateReason: '격리 사례 계약 종료일',
      }),
      200,
    )
    if (label !== 'pause-guard-active') await legacyAdvance(memberId, to.targetId, saleDate)
    if (label === 'refund-gap')
      await assertCode(await change(memberId, p(21), { endDate: p(22) }), 200)

    const adminScope = { memberId, requester: { adminId: actor.adminId } }
    async function blocked(operation: () => ReturnType<typeof mutate>, code: string) {
      const reply = await expectUnchanged(database, id, operation, adminScope)
      await assertCode(reply, 409, code)
    }
    async function pause(at: number, start: number, end: number, blockedCode?: string) {
      const input = {
        ...(await version(memberId, p(at))),
        expectedToday: p(at),
        startDate: p(start),
        endDate: p(end),
        reason: '격리 마감 사례',
      }
      const request = () => mutate(memberId, 'pauses', p(at), input)
      if (blockedCode) {
        await blocked(request, blockedCode)
        return
      }
      await assertCode(await request(), 200)
    }
    async function pauseRecord() {
      return database
        .prepare(
          'SELECT id,status,requested_start_date,requested_end_date,reason,actual_start_date,actual_end_date,granted_days,recovered_days FROM membership_pauses WHERE member_id=?',
        )
        .bind(memberId)
        .first()
    }
    async function resolve(at: number, operation: string, status = 200) {
      const record = await pauseRecord()
      assert(record)
      await assertCode(
        await mutate(memberId, `pauses/${record.id}/${operation}`, p(at), {
          ...(await version(memberId, p(at))),
          expectedToday: p(at),
          reason: '격리 마감 사례',
        }),
        status,
      )
    }
    async function check(day: number, limit: number | string) {
      const attempt = () => attend(memberId, p(day), true, terminal)
      const result =
        typeof limit === 'number'
          ? await attempt()
          : await expectUnchanged(database, id + ' ' + p(day), attempt, {
              memberId,
              requester: { deviceId: terminal.deviceId },
            })
      await assertCode(
        result,
        typeof limit === 'number' ? 200 : 409,
        typeof limit === 'number' ? undefined : limit,
      )
      const saved = await database
        .prepare(
          'SELECT weekly_attendance_days FROM attendances WHERE member_id=? AND attendance_date=?',
        )
        .bind(memberId, p(day))
        .all()
      if (typeof limit === 'number') {
        assert.deepEqual(saved.results, [{ weekly_attendance_days: limit }], label)
        return
      }
      const keptAttendance = label === 'refund-switch' && day === 24
      const expectedRows = keptAttendance ? [{ weekly_attendance_days: nextLimit }] : []
      assert.deepEqual(saved.results, expectedRows, label)
    }
    async function scheduleDates(end: number, next: number) {
      const rows = await getRows(memberId, p(21))
      assert.equal(rows[0].endDate, p(end), label)
      assert.equal(rows[1].startDate, p(next), label)
    }
    async function purchaseEvidence() {
      return (
        await database
          .prepare(
            `SELECT q.id,q.calculated_start_date,q.calculated_end_date,
        payment.id AS payment_id FROM membership_purchases q LEFT JOIN payments payment
        ON payment.purchase_id=q.id AND payment.dojo_id=q.dojo_id WHERE q.member_id=? ORDER BY q.id`,
          )
          .bind(memberId)
          .all()
      ).results
    }
    const originalPurchases = await purchaseEvidence()

    if (label === 'pause-natural37' || label === 'pause-natural73') {
      await pause(22, 22, 23)
      await scheduleDates(25, 26)
      await check(22, 'MEMBERSHIP_PAUSED')
      await check(23, 'MEMBERSHIP_PAUSED')
      await check(24, fromLimit)
      await check(25, fromLimit)
      await check(26, nextLimit)
    }
    if (label === 'pause-weekreset') {
      await pause(22, 26, 26)
      await scheduleDates(27, 28)
      await check(26, 'MEMBERSHIP_PAUSED')
      await check(27, fromLimit)
      await check(28, nextLimit)
      const monday = await database
        .prepare(
          'SELECT attended_week_days FROM attendances WHERE member_id=? AND attendance_date=?',
        )
        .bind(memberId, p(28))
        .first('attended_week_days')
      assert.equal(monday, 1)
    }
    if (label === 'pause-cancel') {
      await pause(22, 23, 24)
      await scheduleDates(26, 27)
      await resolve(22, 'cancel')
      await scheduleDates(24, 25)
      assert.equal((await pauseRecord())?.actual_start_date, null)
      assert.equal((await pauseRecord())?.recovered_days, 2)
      await check(23, fromLimit)
      await check(25, nextLimit)
    }
    if (label === 'pause-return-first') {
      await pause(22, 22, 23)
      await check(22, 'MEMBERSHIP_PAUSED')
      await resolve(22, 'return')
      await scheduleDates(23, 24)
      assert.equal((await pauseRecord())?.actual_start_date, null)
      await check(22, fromLimit)
      await check(24, nextLimit)
    }
    if (label === 'pause-return-mid') {
      await pause(22, 22, 24)
      await check(22, 'MEMBERSHIP_PAUSED')
      await resolve(23, 'return')
      await scheduleDates(25, 26)
      assert.equal((await pauseRecord())?.actual_end_date, p(22))
      await check(23, fromLimit)
      await check(26, nextLimit)
    }
    if (label === 'pause-guard-advance') {
      await pause(22, 23, 24, 'CONFLICT')
      await pause(22, 24, 25, 'CONFLICT')
      await check(22, fromLimit)
      await pause(22, 22, 22, 'CONFLICT')
      await scheduleDates(23, 24)
      assert.equal(await pauseRecord(), null)
    }
    if (label === 'pause-guard-active') {
      await pause(22, 23, 24)
      await pause(22, 24, 24, 'CONFLICT')
      await blocked(() => buy(memberId, to.targetId, p(22)), 'MEMBERSHIP_PAUSED')
      await blocked(() => buy(memberId, to.targetId, p(23)), 'MEMBERSHIP_PAUSED')
      await blocked(() => change(memberId, p(22), { endDate: p(25) }), 'CONFLICT')
      await check(23, 'MEMBERSHIP_PAUSED')
    }
    if (label.startsWith('refund-')) {
      const refundDays = new Map<string, number>([
        ['refund-prior', 22],
        ['refund-gap', 23],
        ['refund-switch', 24],
        ['refund-after', 25],
        ['refund-pause-booked', 22],
        ['refund-pause-first', 22],
        ['refund-pause-mid', 23],
      ])
      const day = refundDays.get(label)
      assert(day, label)
      if (label === 'refund-gap') await check(23, 'MEMBERSHIP_NOT_STARTED')
      if (label === 'refund-switch' || label === 'refund-after') await check(24, nextLimit)
      if (label === 'refund-pause-booked') await pause(22, 23, 23)
      if (label === 'refund-pause-first') {
        await pause(22, 22, 23)
        await check(22, 'MEMBERSHIP_PAUSED')
      }
      if (label === 'refund-pause-mid') {
        await check(21, fromLimit)
        await pause(22, 22, 24)
        await check(22, 'MEMBERSHIP_PAUSED')
      }
      const attendanceRows = async () =>
        (
          await database
            .prepare('SELECT * FROM attendances WHERE member_id=? ORDER BY attendance_date, id')
            .bind(memberId)
            .all()
        ).results
      const attendanceBefore = await attendanceRows()
      if (['refund-switch', 'refund-after', 'refund-pause-mid'].includes(label)) {
        assert.equal(attendanceBefore.length, 1, id)
      }
      const pauseBefore = await pauseRecord()
      const payload = {
        ...(await version(memberId, p(day))),
        refundDate: p(day),
        reason: '합성 환불 시험',
      }
      const key = `isolated-deadline-refund-${label}`
      await assertCode(await mutate(memberId, 'refunds', p(day), payload, 'POST', key), 200)
      assert.deepEqual(await attendanceRows(), attendanceBefore, id)
      await assertCode(await mutate(memberId, 'refunds', p(day), payload, 'POST', key), 200)
      assert.deepEqual(await attendanceRows(), attendanceBefore, id)
      await blocked(() => mutate(memberId, 'refunds', p(day), payload), 'CONFLICT')
      assert.equal(
        await database
          .prepare('SELECT count(*) FROM membership_refunds WHERE member_id=?')
          .bind(memberId)
          .first('count(*)'),
        1,
      )
      await check(day, 'MEMBERSHIP_REFUNDED')
      if (day < 24) await check(24, 'MEMBERSHIP_REFUNDED')
      if (label === 'refund-pause-booked' || label === 'refund-pause-first') {
        assert.equal((await pauseRecord())?.actual_start_date, null)
        assert.equal((await pauseRecord())?.actual_end_date, null)
      }
      if (label === 'refund-pause-mid') assert.equal((await pauseRecord())?.actual_end_date, p(22))
      if (label.startsWith('refund-pause-')) {
        assert(pauseBefore, id)
        const after = await pauseRecord()
        assert.equal(after?.requested_start_date, pauseBefore.requested_start_date, id)
        assert.equal(after?.requested_end_date, pauseBefore.requested_end_date, id)
        assert.equal(after?.reason, pauseBefore.reason, id)
        await resolve(day, 'cancel', 409)
      }
      assert.deepEqual(await attendanceRows(), attendanceBefore, id)
      assert.deepEqual(await purchaseEvidence(), originalPurchases, label)
      if (label === 'refund-prior') {
        await assertCode(await buy(memberId, to.targetId, p(24)), 200)
        await check(24, nextLimit)
      }
    }
    if (!label.startsWith('refund-')) {
      assert.deepEqual(await purchaseEvidence(), originalPurchases, label)
    }
  }
}
