import assert from 'node:assert/strict'
import { addDays, membershipAttendanceWeek } from '../../src/domain/membership.ts'
import { parseKioskAttendance } from '../../src/domain/kioskAttendance.ts'
import { attendanceFixture } from '../verify-kiosk-attendance.ts'
import type { RegressionFixture } from './fixture.ts'
import { legacyCases } from './legacyCases.ts'
import { purchaseCases } from './purchaseCases.ts'
import { operationalCases } from './operationalCases.ts'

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
  async function checkDaily(
    memberId: string,
    day: string,
    terminal: RegressionFixture['device'],
    limit: number,
    cumulative: number | null,
    label: string,
  ) {
    const allowed = cumulative !== null
    const result = await attend(memberId, day, true, terminal)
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
    const replay = await attend(memberId, day, true, terminal)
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
        await assertCode(
          await buy(memberId, product(afterLimit), addDays(start, -1)),
          409,
          'MEMBERSHIP_ADVANCE_PURCHASE_BLOCKED',
        )
        await assertCode(await buy(memberId, product(afterLimit), day), 200)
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
    for (const [day, allowed, cumulative] of checks) {
      const label = id + ' ' + day
      await checkDaily(memberId, day, terminal, afterLimit, allowed ? cumulative : null, label)
      await checkWeekTotal(memberId, day, cumulative, label)
    }
  }

  for (const [
    index,
    [id, day, beforeLimit, afterLimit, prior, refunded, cumulative],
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
    await assertCode(
      await buy(memberId, product(afterLimit), addDays(day, -1)),
      409,
      'MEMBERSHIP_ADVANCE_PURCHASE_BLOCKED',
    )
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
    await checkDaily(memberId, day, terminal, afterLimit, cumulative, id)
    await checkDaily(memberId, '2026-12-28', terminal, afterLimit, 1, id + ' 다음 월요일')
  }
}
