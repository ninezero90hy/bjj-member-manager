import assert from 'node:assert/strict'
import { expectUnchanged } from './businessState.ts'
import { atNoon, responseBody, type Customer, type PrepaidFixture } from './prepaid-fixture.ts'

const today = '2027-02-15'
const now = atNoon(today)
const start = '2027-02-20'
const end = '2027-02-26'

async function legacyPause(fixture: PrepaidFixture, member: Customer) {
  const { database, actor, branch } = fixture
  const { periodId } = await fixture.versions(member, today)
  assert(periodId)
  const id = crypto.randomUUID()
  const insert = database.prepare(`INSERT INTO membership_pauses
    (id,dojo_id,member_id,period_id,requested_start_date,requested_end_date,actual_start_date,actual_end_date,
    granted_days,reason,created_by_admin_id,created_at,status,resolved_at,resolved_by_admin_id,recovered_days)
    VALUES (?,?,?,?,?,?,?,?,7,'휴회 원신청',?,?,?,?,?,?)`)
  await database.batch([
    insert.bind(
      crypto.randomUUID(),
      branch,
      member.id,
      periodId,
      start,
      end,
      null,
      null,
      actor.adminId,
      atNoon('2027-02-05'),
      'cancelled',
      atNoon('2027-02-06'),
      actor.adminId,
      7,
    ),
    insert.bind(
      id,
      branch,
      member.id,
      periodId,
      start,
      end,
      start,
      end,
      actor.adminId,
      atNoon('2027-02-07'),
      'registered',
      null,
      null,
      0,
    ),
    database
      .prepare("UPDATE membership_periods SET end_date='2027-03-07' WHERE id=?")
      .bind(periodId),
  ])
  return { id, periodId }
}

async function resolvedPauses(fixture: PrepaidFixture, member: Customer) {
  const result = await fixture.database
    .prepare('SELECT * FROM membership_pauses WHERE member_id=? AND resolved_at IS NOT NULL')
    .bind(member.id)
    .all()
  return result.results
}

export async function verifySessionPauses(fixture: PrepaidFixture) {
  const { database, sessionMember, send, versions, profile, manual, kiosk, device } = fixture
  const terminal = await device()
  async function pauseInput(member: Customer) {
    return {
      ...(await versions(member, today)),
      expectedToday: today,
      startDate: start,
      endDate: end,
      reason: '휴회 원신청',
    }
  }

  async function register(member: Customer) {
    const input = await pauseInput(member)
    const key = crypto.randomUUID()
    await responseBody(await send(member, '/pauses', today, input, { key }))
    await responseBody(await send(member, '/pauses', today, input, { key }))
    assert.equal((await profile(member, today)).membership?.endDate, '2027-03-07')
    const id = await database
      .prepare('SELECT id FROM membership_pauses WHERE period_id=?')
      .bind(input.periodId)
      .first<string>('id')
    assert(id)
    return { id, periodId: input.periodId }
  }

  for (const source of ['admin', 'kiosk', 'legacy']) {
    const member = await sessionMember()
    const { id, periodId } =
      source === 'legacy' ? await legacyPause(fixture, member) : await register(member)
    const previous = await resolvedPauses(fixture, member)
    const intent = await fixture.select(member, terminal, now)
    if (source === 'kiosk') {
      for (const [step, trigger, failure] of [
        ['취소 실패', 'BEFORE UPDATE ON membership_pauses', "ABORT,'rollback pause'"],
        ['취소 누락', 'BEFORE UPDATE OF status ON membership_pauses', 'IGNORE'],
        [
          '감사 누락',
          "BEFORE INSERT ON audit_logs WHEN NEW.operation='membership_pause_exhausted'",
          'IGNORE',
        ],
        ['소진 이력 누락', 'BEFORE INSERT ON membership_session_ends', 'IGNORE'],
        ['잔여 차감 누락', 'BEFORE UPDATE OF remaining_sessions ON membership_periods', 'IGNORE'],
      ] as const) {
        await database
          .prepare(`CREATE TRIGGER fail_pause ${trigger} BEGIN SELECT RAISE(${failure}); END`)
          .run()
        try {
          await expectUnchanged(
            database,
            '소진 ' + step + ' 전체 롤백',
            async () => {
              const response = await intent.checkIn()
              assert.equal(response.status, 503, step)
            },
            { memberId: member.id, requester: { deviceId: terminal.id } },
          )
        } finally {
          await database.prepare('DROP TRIGGER fail_pause').run()
        }
      }
    }
    const attendanceId =
      source === 'admin'
        ? await manual(member, now)
        : (await responseBody(await intent.checkIn())).attendanceId
    assert.equal(typeof attendanceId, 'string')
    if (source !== 'admin') {
      const replay = await responseBody(await intent.checkIn(now, true))
      assert.equal(replay.attendanceId, attendanceId)
    }
    const rows = await database
      .prepare(
        `SELECT a.contract_period_id AS periodId, a.id AS attendanceId,
      p.end_date AS lastDay,p.sessions_ended_on AS exhausted,p.remaining_sessions AS remaining,
      h.requested_start_date AS start,h.requested_end_date AS end,h.actual_start_date AS actualStart,
      h.actual_end_date AS actualEnd,h.reason,h.status,h.granted_days AS granted,h.recovered_days AS recovered,
      e.before_end_date AS priorEnd,log.reason AS detail,log.created_at AS resolved,
      json_extract(log.after_json,'$.resolvedBy') AS actor
      FROM membership_pauses h JOIN membership_periods p ON p.id=h.period_id
      JOIN attendances a ON a.contract_period_id=p.id JOIN membership_session_ends e ON e.attendance_id=a.id
      JOIN audit_logs log ON log.target_id=h.id AND log.operation='membership_pause_exhausted'
      WHERE h.id=?`,
      )
      .bind(id)
      .all()
    assert.deepEqual(rows.results, [
      {
        periodId,
        attendanceId,
        lastDay: today,
        exhausted: today,
        remaining: 0,
        start,
        end,
        actualStart: null,
        actualEnd: null,
        reason: '휴회 원신청',
        status: 'cancelled',
        granted: 7,
        recovered: 0,
        priorEnd: '2027-03-07',
        detail: '휴회 시작 전 마지막 출석으로 잔여 횟수가 0회가 되었습니다.',
        resolved: now,
        actor: 'system',
      },
    ])
    if (source === 'legacy') {
      assert.equal(previous.length, 1)
      assert.deepEqual(await resolvedPauses(fixture, member), previous)
    }
    const latest = await profile(member, today)
    assert.equal(latest.status, 'expired')
    assert.deepEqual(latest.membership?.pauses, [])
    assert.equal(latest.reservation, undefined)
    await responseBody(await send(member, '/withdraw', today, { version: latest.version }))
    assert.equal((await profile(member, today)).status, 'withdrawn')
  }

  for (const action of ['cancel', 'return', 'expire']) {
    const member = await sessionMember(2)
    const { id } = await register(member)
    await manual(member, now)
    assert.equal((await profile(member, today)).reservation?.type, 'pause')
    if (action !== 'cancel') {
      await manual(member, '2027-02-19T15:00:00.000Z', 409, 'MEMBERSHIP_PAUSED')
      await kiosk(member, terminal, atNoon(start), 409, 'MEMBERSHIP_PAUSED')
    }
    if (action === 'expire') {
      await kiosk(member, terminal, atNoon(end), 409, 'MEMBERSHIP_PAUSED')
      await manual(member, atNoon(end), 409, 'MEMBERSHIP_PAUSED')
      await manual(member, atNoon('2027-02-27'))
    }
    if (action !== 'expire') {
      const day = action === 'cancel' ? today : '2027-02-22'
      await responseBody(
        await send(member, `/pauses/${id}/${action}`, day, {
          ...(await versions(member, day)),
          expectedToday: day,
          reason: '합성 처리',
        }),
      )
      assert.equal(
        (await profile(member, day)).membership?.endDate,
        action === 'cancel' ? '2027-02-28' : '2027-03-02',
      )
      await kiosk(member, terminal, atNoon(action === 'cancel' ? start : day))
    }
    assert.equal(
      await database
        .prepare(
          "SELECT count(*) FROM audit_logs WHERE target_id=? AND operation='membership_pause_exhausted'",
        )
        .bind(id)
        .first('count(*)'),
      0,
    )
  }
  const offer = await fixture.product(3)
  const restored = await sessionMember()
  await register(restored)
  const after = '2027-02-27'
  await responseBody(
    await send(
      restored,
      '/membership-schedule',
      after,
      { ...(await versions(restored, after)), endDate: '2027-03-10', reason: '종료 후 연장' },
      { method: 'PATCH' },
    ),
  )
  await fixture.buy(restored, offer, after, { reserveNext: true })
  assert.equal((await profile(restored, after)).reservation?.startDate, '2027-03-11')
  const competing = await sessionMember()
  const purchase = await fixture.purchaseBody(competing, offer, today, { reserveNext: true })
  const pause = await pauseInput(competing)
  const results = await Promise.all([
    send(competing, '/pauses', today, pause),
    send(competing, '/purchases', today, purchase),
  ])
  assert.deepEqual(results.map((result) => result.status).sort(), [200, 409])
  assert.equal((await profile(competing, today)).reservation?.type === 'pause', results[0].ok)

  for (const action of ['register', 'cancel', 'refund', 'duplicate']) {
    const member = await sessionMember()
    const active = action === 'register' ? undefined : await register(member)
    const raceDevice = await device()
    const intent = await fixture.select(member, raceDevice, now)
    const ver = await versions(member, today)
    const schedule = await pauseInput(member)
    const other =
      action === 'duplicate' ? await fixture.select(member, await device(), now) : undefined
    function competingWrite() {
      if (other) return other.checkIn()
      if (action === 'refund')
        return send(member, '/refunds', today, { ...ver, refundDate: today, reason: '경합 환불' })
      if (!active) return send(member, '/pauses', today, schedule)
      return send(member, `/pauses/${active.id}/cancel`, today, {
        ...ver,
        expectedToday: today,
        reason: '경합 취소',
      })
    }
    const [checkin, write] = await Promise.all([intent.checkIn(), competingWrite()])
    assert(
      [200, 409].includes(checkin.status) && [200, 409].includes(write.status),
      action + ' ' + checkin.status + ' ' + write.status,
    )
    assert(checkin.ok || write.ok, action)
    const state = await database
      .prepare(
        `SELECT remaining_sessions AS remaining,end_date AS lastDay,
      (SELECT count(*) FROM attendances WHERE contract_period_id=p.id) AS visits,
      (SELECT count(*) FROM membership_pauses WHERE period_id=p.id AND status='registered') AS pending,
      (SELECT count(*) FROM audit_logs WHERE member_id=p.member_id AND operation='membership_pause_exhausted') AS cancellations
      FROM membership_periods p WHERE p.id=?`,
      )
      .bind(ver.periodId)
      .first()
    assert(state)
    assert.equal(state.visits, Number(checkin.ok || (action === 'duplicate' && write.ok)), action)
    if (state.visits === 1) {
      assert.equal(state.remaining, 0)
      assert.equal(state.lastDay, today)
      assert.equal(state.pending, 0)
      assert.equal(
        state.cancellations,
        Number(action === 'duplicate' || (action === 'register' ? write.ok : !write.ok)),
      )
    }
    if (!state.visits) assert.equal(state.cancellations, 0)
  }

  await verifyPauseGuards(fixture)
}

async function verifyPauseGuards(fixture: PrepaidFixture) {
  const { sessionMember, device, send, versions, database } = fixture
  const terminal = await device()
  const offer = await fixture.product(3)
  const guarded = await sessionMember()
  const request = {
    ...(await versions(guarded, today)),
    startDate: start,
    endDate: end,
    expectedToday: today,
    reason: '권한 검증',
  }
  const key = crypto.randomUUID()
  await responseBody(await send(guarded, '/pauses', today, request, { key }))
  for (const day of [today, start]) {
    const ver = await versions(guarded, day)
    await responseBody(
      await send(guarded, '/withdraw', day, { version: ver.memberVersion }),
      409,
      'CONFLICT',
    )
    await responseBody(
      await send(
        guarded,
        '/membership-schedule',
        day,
        { ...ver, endDate: '2027-03-10', reason: '연장' },
        { method: 'PATCH' },
      ),
      409,
    )
    await responseBody(
      await send(guarded, '/session-adjustments', day, {
        ...ver,
        remainingSessions: 2,
        reason: '잔여',
      }),
      409,
    )
    await responseBody(
      await send(
        guarded,
        '/purchases',
        day,
        await fixture.purchaseBody(guarded, offer, day, { reserveNext: true }),
      ),
      409,
    )
  }
  const check = await fixture.select(guarded, terminal, now)
  await responseBody(await check.checkIn())
  const fresh = await fixture.select(await sessionMember(), terminal, now)
  await database
    .prepare('UPDATE kiosk_devices SET revoked_at=? WHERE id=?')
    .bind(now, terminal.id)
    .run()
  for (const response of [await fresh.checkIn(), await check.checkIn(now, true)])
    assert([401, 403].includes(response.status), String(response.status))
  const adminMember = await sessionMember()
  await responseBody(
    await send(adminMember, '/pauses', today, {
      ...request,
      ...(await versions(adminMember, today)),
    }),
  )
  const attendanceKey = crypto.randomUUID()
  const manualAttempt = (key: string, status: number, unauthorized = false) =>
    fixture.manual(adminMember, now, status, undefined, { key, unauthorized })
  const first = await manualAttempt(attendanceKey, 200)
  assert(first)
  assert.equal(await manualAttempt(attendanceKey, 200), first)
  assert.deepEqual(
    (
      await database
        .prepare(
          `SELECT a.id, p.remaining_sessions AS remaining, h.status,
    json_extract(log.after_json,'$.attendanceId') AS logged
    FROM attendances a JOIN membership_periods p ON p.id=a.contract_period_id
    JOIN membership_pauses h ON h.period_id=p.id
    JOIN audit_logs log ON log.target_id=h.id AND log.operation='membership_pause_exhausted'
    WHERE a.member_id=?`,
        )
        .bind(adminMember.id)
        .all()
    ).results,
    [{ id: first, remaining: 0, status: 'cancelled', logged: first }],
  )
  for (const attempt of [attendanceKey, crypto.randomUUID()])
    await manualAttempt(attempt, 403, true)
  const admin = fixture.actor.adminId
  await database
    .prepare('DELETE FROM admin_dojo_permissions WHERE admin_id=? AND dojo_id=?')
    .bind(admin, fixture.branch)
    .run()
  try {
    for (const attempt of [attendanceKey, crypto.randomUUID()]) await manualAttempt(attempt, 403)
    for (const attempt of [key, crypto.randomUUID()]) {
      await responseBody(await send(guarded, '/pauses', today, request, { key: attempt }), 403)
      await responseBody(
        await send(guarded, '/pauses', today, request, { key: attempt, unauthorized: true }),
        403,
      )
    }
  } finally {
    await database
      .prepare('INSERT INTO admin_dojo_permissions(admin_id,dojo_id,created_at) VALUES (?,?,?)')
      .bind(admin, fixture.branch, now)
      .run()
  }
  console.log('#382 등록·소진·기존 휴회·관리자/키오스크·재확인·실패 롤백·취소·복귀·자정 통과')
}
