import assert from 'node:assert/strict'
import { addDays, seoulDateAt } from '../../src/domain/membership.ts'
import {
  KIOSK_RECEIPT_TERMS_HEADER,
  parseKioskAttendance,
} from '../../src/domain/kioskAttendance.ts'
import { parseKioskLookup, parseKioskSelection } from '../../src/domain/kioskLookup.ts'
import { kioskAttendanceResponse } from '../../workers/attendance/router.ts'
import { kioskLookupResponse } from '../../workers/kiosk/router.ts'
import { memberManagementResponse } from '../../workers/members/router.ts'
import { isRecord } from '../../workers/auth/http.ts'
import { attendanceFixture } from '../verify-kiosk-attendance.ts'
import { BRANCH, MEMBER_URL, ORIGIN, nowAt, type RegressionFixture } from './fixture.ts'

export async function verifyNaturalExpiry({
  database,
  actor,
  environment,
  adminHeaders,
  products,
  offered,
  addMember,
  buy,
  assertCode,
}: RegressionFixture) {
  const scenarios = [
    { name: 'E001 횟수권', sessions: 3, end: '2026-12-21', monthly: null },
    { name: 'E001 주 3일권', sessions: null, end: '2026-12-21', monthly: offered[0].targetId },
    { name: 'E001 주 7일권', sessions: null, end: '2026-12-21', monthly: offered[1].targetId },
    { name: 'Z001·Z002 횟수권', sessions: 5, end: '2026-12-22', monthly: null },
  ]

  for (const [index, scenario] of scenarios.entries()) {
    const { name, sessions, end, monthly } = scenario
    const start = '2026-11-22'
    const lastFour = String(8650 + index)
    const memberId = await addMember(name, '0108830' + lastFour)
    const terminal = await attendanceFixture(database, actor, `0103330${7650 + index}`)
    const remaining = sessions === null ? null : sessions - 1
    const product =
      monthly ??
      (
        await products.create(
          actor,
          BRANCH,
          {
            name: '자연 만료 검증 ' + name,
            type: 'sessions',
            totalSessions: sessions ?? 3,
            isActive: true,
            salesTerms: '',
          },
          crypto.randomUUID(),
          nowAt(start),
        )
      ).targetId
    await assertCode(
      await buy(
        memberId,
        product,
        start,
        monthly ? {} : { sessionPurchase: { startDate: start, endDate: end } },
      ),
      200,
    )

    function kioskRequest(path: string, body: object) {
      return new Request(`${ORIGIN}/api/kiosk/${path}?branchId=${BRANCH}`, {
        method: 'POST',
        headers: {
          Origin: ORIGIN,
          Cookie: `bjj_kiosk=${terminal.credential}`,
          'Content-Type': 'application/json',
          'Idempotency-Key': crypto.randomUUID(),
          [KIOSK_RECEIPT_TERMS_HEADER]: '1',
        },
        body: JSON.stringify(body),
      })
    }
    async function assertMemberAt(
      instant: string,
      day: string,
      status: string,
      expectedSessions: number | null,
    ) {
      const response = await memberManagementResponse(
        new Request(`${MEMBER_URL}/${memberId}`, { headers: adminHeaders }),
        { ...environment, TEST_TODAY: seoulDateAt(new Date(instant)) },
        { now: () => new Date(instant) },
      )
      assert.equal(response.status, 200, name)
      const body: unknown = await response.json()
      assert(isRecord(body) && isRecord(body.member) && isRecord(body.member.membership), name)
      assert.equal(body.today, day, name)
      assert.equal(body.member.status, status, name)
      assert.equal(body.member.membership.endDate, end, name)
      if (expectedSessions !== null) {
        const terms = body.member.membership.terms
        assert(isRecord(terms), name)
        assert.equal(terms.remainingSessions, expectedSessions, name)
      }
    }
    async function selectAt(instant: string, status: string, remainingDays: number) {
      const lookup = await kioskLookupResponse(
        kioskRequest('member-lookups', { lastFour }),
        environment,
        instant,
      )
      assert.equal(lookup.status, 200, name)
      const { candidates } = parseKioskLookup(await lookup.json())
      assert.equal(candidates.length, 1, name)
      const token = candidates[0].selectionToken
      const response = await kioskLookupResponse(
        kioskRequest('member-selections', { selectionToken: token }),
        { ...environment, TEST_TODAY: seoulDateAt(new Date(instant)) },
        instant,
      )
      assert.equal(response.status, 200, name)
      const selection = parseKioskSelection(await response.json())
      assert.equal(selection.status, status, name)
      assert.equal(selection.endDate, end, name)
      assert.equal(selection.remainingDays, remainingDays, name)
      return token
    }
    const period = () =>
      database
        .prepare(
          'SELECT start_date, end_date, remaining_sessions, sessions_ended_on FROM membership_periods WHERE member_id=?',
        )
        .bind(memberId)
        .first()
    const rows = async () =>
      (
        await database
          .prepare(
            'SELECT attendance_date, source, remaining_sessions_after FROM attendances WHERE member_id=? ORDER BY attendance_date',
          )
          .bind(memberId)
          .all()
      ).results

    const before = `${end}T14:59:59.000Z`
    const after = `${end}T15:00:00.000Z`
    const next = addDays(end, 1)
    assert.equal(seoulDateAt(new Date(before)), end, name)
    assert.equal(seoulDateAt(new Date(after)), next, name)
    await assertMemberAt(before, end, 'active', sessions)
    assert.deepEqual(await rows(), [], name)
    const valid = await selectAt(before, 'active', 1)
    const created = await kioskAttendanceResponse(
      kioskRequest('check-ins', { selectionToken: valid }),
      environment,
      before,
    )
    assert.equal(created.status, 200, name)
    const receipt = parseKioskAttendance(await created.json())
    assert.equal(receipt.outcome, 'created', name)
    assert.equal(receipt.attendanceDate, end, name)
    const expectedPeriod = {
      start_date: start,
      end_date: end,
      remaining_sessions: remaining,
      sessions_ended_on: null,
    }
    assert.deepEqual(await period(), expectedPeriod, name)
    const expectedRows = [
      { attendance_date: end, source: 'kiosk', remaining_sessions_after: remaining },
    ]
    assert.deepEqual(await rows(), expectedRows, name)
    await assertMemberAt(after, next, 'expired', remaining)
    const expired = await selectAt(after, 'expired', 0)
    const denied = await kioskAttendanceResponse(
      kioskRequest('check-ins', { selectionToken: expired }),
      environment,
      after,
    )
    await assertCode(
      { status: denied.status, body: await denied.json() },
      409,
      'MEMBERSHIP_EXPIRED',
    )
    assert.deepEqual(await rows(), expectedRows, name)
    assert.deepEqual(await period(), expectedPeriod, name)
  }
}

export async function verifyNaturalStart(fixture: RegressionFixture) {
  const { database, actor, offered, products, addMember, buy, attend, assertCode } = fixture
  const before = '2026-12-22'
  const start = '2026-12-23'
  const end = '2027-01-22'
  const { targetId } = await products.create(
    actor,
    BRANCH,
    {
      name: '자연 시작 검증 5회권',
      type: 'sessions',
      totalSessions: 5,
      isActive: true,
      salesTerms: '',
    },
    crypto.randomUUID(),
    nowAt(before),
  )
  for (const [index, product] of [offered[0].targetId, offered[1].targetId, targetId].entries()) {
    const isCount = product === targetId
    const member = await addMember('W019 최초 자연 시작 ' + index, `0108850866${index}`)
    const terms = isCount
      ? { sessionPurchase: { startDate: start, endDate: end } }
      : { startDate: start }
    await assertCode(await buy(member, product, before, terms), 200)
    await assertCode(await attend(member, before, true), 409, 'MEMBERSHIP_NOT_STARTED')
    for (let attempt = 0; attempt < 2; attempt++) {
      await assertCode(await attend(member, start, true), 200)
    }
    const rows = await database
      .prepare(
        'SELECT attendance_date, source, remaining_sessions_after FROM attendances WHERE member_id=?',
      )
      .bind(member)
      .all()
    assert.deepEqual(
      rows.results,
      [
        {
          attendance_date: start,
          source: 'kiosk',
          remaining_sessions_after: isCount ? 4 : null,
        },
      ],
      'W005 W006 W019',
    )
  }

  const importedEnd = '2026-12-24'
  const imported = await addMember('W031 이관 0회 날짜 경계', '01088508669')
  await assertCode(
    await buy(imported, targetId, before, {
      sessionPurchase: {
        startDate: before,
        endDate: importedEnd,
        initialRemainingSessions: 0,
        initialRemainingReason: '이관 기록',
      },
    }),
    200,
  )
  for (const day of [importedEnd, addDays(importedEnd, 1)]) {
    const period = await database
      .prepare(
        'SELECT end_date, remaining_sessions, sessions_ended_on FROM membership_periods WHERE member_id=?',
      )
      .bind(imported)
      .first()
    assert.deepEqual(period, {
      end_date: importedEnd,
      remaining_sessions: 0,
      sessions_ended_on: null,
    })
    const receipt = await attend(imported, day, true)
    assert.equal(receipt.status, 409, 'W031 ' + day)
    const rows = await database
      .prepare('SELECT id FROM attendances WHERE member_id=?')
      .bind(imported)
      .all()
    assert.deepEqual(rows.results, [], 'W031 ' + day)
  }
}
