import assert from 'node:assert/strict'
import { addDays, membershipAttendanceWeek } from '../../src/domain/membership.ts'
import { parseKioskAttendance } from '../../src/domain/kioskAttendance.ts'
import { attendanceFixture } from '../verify-kiosk-attendance.ts'
import type { RegressionFixture } from './fixture.ts'
import { legacyCases } from './legacyCases.ts'
import { purchaseCases } from './purchaseCases.ts'
import { operationalCases } from './operationalCases.ts'
import { expectUnchanged } from './businessState.ts'

export async function verifyWeeklyTransitions(fixture: RegressionFixture) {
  const {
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
  } = fixture
  const operatingIds = new Set<string>()
  for (const { checks } of operationalCases) {
    for (const [id] of checks) operatingIds.add(id)
  }
  assert.equal([...operatingIds].filter((id) => /^O[0-9]{3}$/.test(id)).length, 223)
  assert.equal([...operatingIds].filter((id) => /^T[0-9]{3}$/.test(id)).length, 7)
  assert.equal(
    legacyCases.reduce((count, scenario) => count + scenario.checks.length, 0),
    216,
  )
  assert.equal(new Set(purchaseCases.map(([id]) => id)).size, 200)
  const product = (limit: number) => offered[limit === 3 ? 0 : 1].targetId
  async function deniedPurchase(memberId: string, productId: string, day: string, label: string) {
    const reply = await expectUnchanged(database, label, () => buy(memberId, productId, day), {
      memberId,
      requester: { adminId: actor.adminId },
    })
    await assertCode(reply, 409, 'MEMBERSHIP_ADVANCE_PURCHASE_BLOCKED')
  }
  async function purchaseEvidence(memberId: string) {
    const response = await database
      .prepare(
        'SELECT q.*, p.id AS payment_id, p.paid_at, p.actual_paid_date FROM membership_purchases q LEFT JOIN payments p ON p.purchase_id=q.id WHERE q.member_id=? ORDER BY q.id',
      )
      .bind(memberId)
      .all()
    return response.results
  }

  async function checkDaily(
    memberId: string,
    day: string,
    terminal: RegressionFixture['device'],
    limit: number,
    cumulative: number | null,
    label: string,
  ) {
    const allowed = cumulative !== null
    const checkIn = () => attend(memberId, day, true, terminal)
    const scope = { memberId, requester: { deviceId: terminal.deviceId } }
    const attempt = () => (allowed ? checkIn() : expectUnchanged(database, label, checkIn, scope))
    const result = await attempt()
    const status = allowed ? 200 : 409
    const code = allowed ? undefined : 'MEMBERSHIP_WEEKLY_LIMIT'
    assert.equal(result.status, status, label + ' ' + JSON.stringify(result.body))
    await assertCode(result, status, code)
    if (allowed) {
      const receipt = parseKioskAttendance(result.body)
      assert.equal(receipt.outcome, 'created', label)
      assert.equal(receipt.attendanceDate, day, label)
      assert.equal(receipt.attendedWeekDays, cumulative, label)
      assert.equal(receipt.weeklyAttendanceDays, limit, label)
    }
    const replay = await attempt()
    await assertCode(replay, status, code)
    if (allowed) {
      const original = parseKioskAttendance(result.body)
      const duplicate = parseKioskAttendance(replay.body)
      assert.equal(duplicate.outcome, 'already_checked_in', label)
      assert.equal(duplicate.checkedInAt, original.checkedInAt, label)
      assert.equal(duplicate.attendanceDate, original.attendanceDate, label)
    }
    const rows = await database
      .prepare(
        'SELECT source, weekly_attendance_days AS applied, attended_week_days AS cumulative FROM attendances WHERE member_id=? AND attendance_date=?',
      )
      .bind(memberId, day)
      .all()
    assert.deepEqual(
      rows.results,
      allowed ? [{ source: 'kiosk', applied: limit, cumulative }] : [],
      label,
    )
  }

  async function checkWeekTotal(
    memberId: string,
    day: string,
    cumulative: number | null,
    label: string,
  ) {
    const weekStart = membershipAttendanceWeek(day).startDate
    const count = await database
      .prepare(
        'SELECT COUNT(*) AS total FROM attendances WHERE member_id=? AND attendance_date BETWEEN ? AND ?',
      )
      .bind(memberId, weekStart, day)
      .first<number>('total')
    assert.equal(count, cumulative, label)
  }

  for (const [index, scenario] of operationalCases.entries()) {
    const { name, start, beforeLimit, afterLimit, legacy, checks } = scenario
    const memberId = await addMember(name, `0108820${8100 + index}`)
    const terminal = await attendanceFixture(database, actor, `0103320${7100 + index}`)
    const purchaseDay = '2026-11-28'
    await assertCode(
      await buy(memberId, product(beforeLimit), purchaseDay, {
        endDate: addDays(start, -1),
        endDateReason: '운영 사례 날짜 재현',
      }),
      200,
    )
    if (legacy) await legacyAdvance(memberId, product(afterLimit), purchaseDay)
    for (const [id, day, limit, cumulative, allowed] of checks) {
      const label = id + ' ' + name + ' ' + day
      if (!legacy && day === start) {
        const original = await purchaseEvidence(memberId)
        await deniedPurchase(memberId, product(afterLimit), addDays(start, -1), label)
        await assertCode(await buy(memberId, product(afterLimit), day), 200)
        const saved = await purchaseEvidence(memberId)
        assert.equal(saved.length, original.length + 1, label)
        assert.deepEqual(
          saved.filter((row) => row.id === original[0].id),
          original,
          label,
        )
      }
      await checkDaily(memberId, day, terminal, limit, allowed ? cumulative : null, label)
      await checkWeekTotal(memberId, day, cumulative, label)
    }
  }

  for (const [index, scenario] of legacyCases.entries()) {
    const { id, start, beforeLimit, afterLimit, priorDays, checks } = scenario
    const [year, month, day] = start.split('-').map(Number)
    const initialStart = new Date(Date.UTC(year, month - 2, Math.min(day, 30)))
      .toISOString()
      .slice(0, 10)
    const initialEnd = addDays(start, -1)
    const terminal = await attendanceFixture(database, actor, `0103300${7000 + index}`)
    await database
      .prepare('UPDATE kiosk_devices SET credential_expires_at=? WHERE id=?')
      .bind('2027-01-20T00:00:00.000Z', terminal.deviceId)
      .run()
    const memberId = await addMember(id, `0108800${8000 + index}`)
    await assertCode(await buy(memberId, product(beforeLimit), initialStart), 200)
    const previous = (await getRows(memberId, initialStart))[0]
    if (previous.endDate !== initialEnd) {
      await assertCode(await change(memberId, initialStart, { endDate: initialEnd }), 200)
    }
    await legacyAdvance(memberId, product(afterLimit), initialStart)
    const dates = (await getRows(memberId, initialStart)).map((row) => row.startDate)
    assert.deepEqual(dates, [initialStart, start], id)
    for (const day of priorDays) {
      await assertCode(await attend(memberId, day, false), 200)
    }
    for (const [day, limit, allowed, cumulative] of checks) {
      const label = id + ' ' + day
      await checkDaily(memberId, day, terminal, limit, allowed ? cumulative : null, label)
      await checkWeekTotal(memberId, day, cumulative, label)
    }
  }

  for (const [
    index,
    [id, day, beforeLimit, afterLimit, prior, refunded, allowed, cumulative],
  ] of purchaseCases.entries()) {
    const terminal = await attendanceFixture(database, actor, `0103390${7100 + index}`)
    const memberId = await addMember(id, `0108890${9200 + index}`)
    await assertCode(
      await buy(memberId, product(beforeLimit), '2026-11-28', {
        endDate: refunded ? day : addDays(day, -1),
        endDateReason: '재구매 주간 출석 검증',
      }),
      200,
    )
    const original = await purchaseEvidence(memberId)
    await deniedPurchase(memberId, product(afterLimit), addDays(day, -1), id)
    for (let offset = 0; offset < prior; offset++) {
      await assertCode(await attend(memberId, addDays('2026-12-21', offset), false), 200)
    }
    if (refunded) {
      await assertCode(
        await mutate(memberId, 'refunds', day, {
          ...(await version(memberId, day)),
          refundDate: day,
          reason: '재구매 주간 출석 검증',
        }),
        200,
      )
    }
    await assertCode(await buy(memberId, product(afterLimit), day, { startDate: day }), 200)
    await checkDaily(memberId, day, terminal, afterLimit, allowed ? cumulative : null, id)
    await checkWeekTotal(memberId, day, cumulative + (refunded ? prior : 0), id)
    const saved = await purchaseEvidence(memberId)
    assert.equal(saved.length, original.length + 1, id)
    assert.deepEqual(
      saved.filter((row) => row.id === original[0].id),
      original,
      id,
    )
    await checkDaily(memberId, '2026-12-28', terminal, afterLimit, 1, id + ' 다음 월요일')
  }
}
