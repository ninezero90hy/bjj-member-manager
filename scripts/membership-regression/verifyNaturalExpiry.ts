import assert from 'node:assert/strict'
import { mock } from 'node:test'
import { expectUnchanged } from './businessState.ts'
import { addDays, seoulDateAt } from '../../src/domain/membership.ts'
import {
  KIOSK_RECEIPT_TERMS_HEADER,
  parseKioskAttendance,
} from '../../src/domain/kioskAttendance.ts'
import { parseKioskLookup, parseKioskSelection } from '../../src/domain/kioskLookup.ts'
import { kioskAttendanceResponse } from '../../workers/attendance/router.ts'
import { kioskLookupResponse } from '../../workers/kiosk/router.ts'
import { memberManagementResponse } from '../../workers/members/router.ts'
import { createMemberQueryStore } from '../../workers/members/queries.ts'
import { isRecord } from '../../workers/auth/http.ts'
import { attendanceFixture } from '../verify-kiosk-attendance.ts'
import { BRANCH, MEMBER_URL, ORIGIN, nowAt, type RegressionFixture } from './fixture.ts'

// 조회 라우터가 운영과 같은 방식으로 한국 날짜를 결정하도록 분리된 실행에서 Date만 고정한다.
async function atInstant<T>(instant: string, operation: () => Promise<T>) {
  const clock = mock.timers
  clock.enable({ apis: ['Date'], now: new Date(instant) })
  try {
    return await operation()
  } finally {
    clock.reset()
  }
}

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
      const response = await atInstant(instant, () =>
        memberManagementResponse(
          new Request(`${MEMBER_URL}/${memberId}`, { headers: adminHeaders }),
          environment,
          { now: () => new Date(instant) },
        ),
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
      const response = await atInstant(instant, () =>
        kioskLookupResponse(
          kioskRequest('member-selections', { selectionToken: token }),
          environment,
          instant,
        ),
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

    const lastCheckIn = `${end}T14:54:59.000Z`
    const before = `${end}T14:59:59.000Z`
    const after = `${end}T15:00:00.000Z`
    const next = addDays(end, 1)
    assert.equal(seoulDateAt(new Date(before)), end, name)
    assert.equal(seoulDateAt(new Date(after)), next, name)
    await assertMemberAt(before, end, 'active', sessions)
    assert.deepEqual(await rows(), [], name)
    const valid = await selectAt(lastCheckIn, 'active', 1)
    const created = await kioskAttendanceResponse(
      kioskRequest('check-ins', { selectionToken: valid }),
      environment,
      lastCheckIn,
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
    const cutoff = await kioskLookupResponse(
      kioskRequest('member-lookups', { lastFour }),
      environment,
      before,
    )
    await assertCode(
      { status: cutoff.status, body: await cutoff.json() },
      409,
      'KIOSK_ATTENDANCE_CLOSED',
    )
    await assertMemberAt(after, next, 'expired', remaining)
    const expired = await selectAt(after, 'expired', 0)
    const denied = await expectUnchanged(
      database,
      name,
      () =>
        kioskAttendanceResponse(
          kioskRequest('check-ins', { selectionToken: expired }),
          environment,
          after,
        ),
      { memberId, requester: { deviceId: terminal.deviceId } },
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
  const {
    database,
    actor,
    offered,
    products,
    addMember,
    buy,
    attend,
    assertCode,
    environment,
    change,
  } = fixture
  const reader = createMemberQueryStore(database)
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

  async function assertStatus(
    memberId: string,
    lastFour: string,
    day: string,
    status: 'active' | 'upcoming' | 'expired',
    device: RegressionFixture['device'],
  ) {
    const instant = nowAt(day)
    const admin = await reader.find(actor, BRANCH, memberId, day, instant)
    assert.equal(admin?.status, status, memberId + ' ' + day)
    function request(path: string, input: object) {
      return new Request(`${ORIGIN}/api/kiosk/${path}?branchId=${BRANCH}`, {
        method: 'POST',
        headers: {
          Origin: ORIGIN,
          Cookie: `bjj_kiosk=${device.credential}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(input),
      })
    }
    const lookup = await kioskLookupResponse(
      request('member-lookups', { lastFour }),
      environment,
      instant,
    )
    assert.equal(lookup.status, 200)
    const { candidates } = parseKioskLookup(await lookup.json())
    assert.equal(candidates.length, 1)
    const selectionToken = candidates[0].selectionToken
    const selection = await atInstant(instant, () =>
      kioskLookupResponse(request('member-selections', { selectionToken }), environment, instant),
    )
    assert.equal(selection.status, 200)
    assert.equal(parseKioskSelection(await selection.json()).status, status)
  }

  const activationCases = [
    { id: 'W019 주 3일', product: offered[0].targetId, start },
    { id: 'W019 주 7일', product: offered[1].targetId, start },
    { id: 'W019 횟수권', product: targetId, start },
    { id: 'W005·W006 새 횟수권', product: targetId, start: before },
  ]
  for (const [index, activation] of activationCases.entries()) {
    const isCount = activation.product === targetId
    const lastFour = String(8660 + index)
    const member = await addMember(activation.id, '0108850' + lastFour)
    const device = await attendanceFixture(database, actor, `0103350${7780 + index}`)
    const priorDay = addDays(activation.start, -1)
    const terms = isCount
      ? { sessionPurchase: { startDate: activation.start, endDate: end } }
      : { startDate: activation.start }
    if (activation.start === before) {
      await assertCode(await buy(member, offered[0].targetId, '2026-11-22'), 200)
      await assertCode(await buy(member, activation.product, activation.start, terms), 200)
    }
    if (activation.start !== before) {
      await assertCode(await buy(member, activation.product, priorDay, terms), 200)
      await assertStatus(member, lastFour, priorDay, 'upcoming', device)
    }
    const scope = { memberId: member, requester: { deviceId: device.deviceId } }
    if (activation.start !== before) {
      const early = await expectUnchanged(
        database,
        activation.id,
        () => attend(member, priorDay, true, device),
        scope,
      )
      await assertCode(early, 409, 'MEMBERSHIP_NOT_STARTED')
    }
    await assertStatus(member, lastFour, activation.start, 'active', device)
    const remainingSessions = () =>
      database
        .prepare(
          'SELECT remaining_sessions FROM membership_periods WHERE member_id=? AND status=? ORDER BY start_date DESC LIMIT 1',
        )
        .bind(member, 'active')
        .first<number>('remaining_sessions')
    const first = await attend(member, activation.start, true, device)
    await assertCode(first, 200)
    if (isCount) assert.equal(await remainingSessions(), 4, activation.id)
    const replay = await attend(
      member,
      activation.start,
      true,
      device,
      `${activation.start}T00:00:09.000Z`,
    )
    await assertCode(replay, 200)
    if (isCount) assert.equal(await remainingSessions(), 4, activation.id)
    const firstReceipt = parseKioskAttendance(first.body)
    const replayReceipt = parseKioskAttendance(replay.body)
    assert.equal(firstReceipt.outcome, 'created')
    assert.equal(firstReceipt.checkedInAt, nowAt(activation.start))
    assert.equal(replayReceipt.outcome, 'already_checked_in')
    assert.equal(replayReceipt.checkedInAt, firstReceipt.checkedInAt)
    assert.equal(replayReceipt.attendanceDate, firstReceipt.attendanceDate)
    assert.equal(replayReceipt.attendanceId, firstReceipt.attendanceId)
    if (isCount) {
      assert.equal(firstReceipt.remainingSessions, 4, activation.id)
      assert.equal(replayReceipt.remainingSessions, 4, activation.id)
    }
    const rows = await database
      .prepare(
        'SELECT attendance_date, checked_in_at, source, remaining_sessions_after FROM attendances WHERE member_id=?',
      )
      .bind(member)
      .all()
    assert.deepEqual(
      rows.results,
      [
        {
          attendance_date: activation.start,
          checked_in_at: nowAt(activation.start),
          source: 'kiosk',
          remaining_sessions_after: isCount ? 4 : null,
        },
      ],
      'W005 W006 W019',
    )
  }

  const device = await attendanceFixture(database, actor, '01033507787')
  const correctionMember = await addMember('C003 미래 시작 첫 3개월권', '01088508667')
  const longProduct = await products.create(
    actor,
    BRANCH,
    {
      name: '첫 3개월권 시작일 정정',
      type: 'months',
      durationMonths: 3,
      weeklyAttendanceDays: 7,
      isActive: true,
      salesTerms: '',
    },
    crypto.randomUUID(),
    nowAt(before),
  )
  await assertCode(
    await buy(correctionMember, longProduct.targetId, before, { startDate: start }),
    200,
  )
  await assertStatus(correctionMember, '8667', before, 'upcoming', device)
  const scope = { memberId: correctionMember, requester: { deviceId: device.deviceId } }
  const noEarlyAttendance = await expectUnchanged(
    database,
    'C003',
    () => attend(correctionMember, before, true, device),
    scope,
  )
  await assertCode(noEarlyAttendance, 409, 'MEMBERSHIP_NOT_STARTED')
  const blockedPurchase = await expectUnchanged(
    database,
    'C003',
    () => buy(correctionMember, longProduct.targetId, before),
    {
      memberId: correctionMember,
      requester: { adminId: actor.adminId },
    },
  )
  await assertCode(blockedPurchase, 409, 'MEMBERSHIP_ADVANCE_PURCHASE_BLOCKED')
  const originalRecords = async () =>
    (
      await database
        .prepare(
          'SELECT q.id, q.calculated_start_date, q.calculated_end_date, p.id AS payment_id, p.actual_paid_date, p.paid_at FROM membership_purchases q JOIN payments p ON p.purchase_id=q.id WHERE q.member_id=?',
        )
        .bind(correctionMember)
        .all()
    ).results
  const original = await originalRecords()
  assert.equal(original.length, 1)
  await assertCode(
    await change(correctionMember, before, { startDate: before, endDate: '2027-03-21' }),
    200,
  )
  await assertStatus(correctionMember, '8667', before, 'active', device)
  const admitted = await attend(correctionMember, before, true, device)
  await assertCode(admitted, 200)
  assert.equal(parseKioskAttendance(admitted.body).attendanceDate, before)
  const count = (table: 'attendances' | 'membership_period_changes') =>
    database
      .prepare(`SELECT COUNT(*) FROM ${table} WHERE member_id=?`)
      .bind(correctionMember)
      .first<number>('COUNT(*)')
  assert.equal(await count('attendances'), 1, 'C003')
  assert.equal(await count('membership_period_changes'), 2, 'C003 등록과 시작일 정정')
  assert.deepEqual(await originalRecords(), original, 'C003')

  const importDevice = await attendanceFixture(database, actor, '01033507789')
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
    await assertStatus(imported, '8669', day, 'expired', importDevice)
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
    const receipt = await expectUnchanged(
      database,
      'W031 ' + day,
      () => attend(imported, day, true, importDevice),
      {
        memberId: imported,
        requester: { deviceId: importDevice.deviceId },
      },
    )
    await assertCode(
      receipt,
      409,
      day === importedEnd ? 'MEMBERSHIP_SESSIONS_EXHAUSTED' : 'MEMBERSHIP_EXPIRED',
    )
    const rows = await database
      .prepare('SELECT id FROM attendances WHERE member_id=?')
      .bind(imported)
      .all()
    assert.deepEqual(rows.results, [], 'W031 ' + day)
  }
}
