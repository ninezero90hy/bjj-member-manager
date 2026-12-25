import { membershipAttendanceWeek, phoneLastFour } from '../src/domain/membership.ts'
import { createMembershipRefundStore } from '../workers/memberships/refunds.ts'
import { createMembershipSessionAdjustmentStore } from '../workers/memberships/session-adjustments.ts'
import { createMemberQueryStore } from '../workers/members/queries.ts'
import { createAdminAttendanceStore } from '../workers/attendance/admin-store.ts'
import {
  readAdminAttendanceMembers,
  readAdminAttendanceMemberRange,
} from '../workers/attendance/admin-queries.ts'
import assert from 'node:assert/strict'
import type {
  D1Database,
  D1PreparedStatement,
  D1SessionConstraint,
} from '@cloudflare/workers-types'
import type { MemberActor } from '../workers/members/registration.ts'
import { AuthError, credentialHash, isRecord, randomCredential } from '../workers/auth/http.ts'
import { requireDeviceIdentity } from '../workers/devices/access.ts'
import { requireAttendanceEligibility } from '../workers/attendance/eligibility.ts'
import { checkInKiosk, persistAttendance } from '../workers/attendance/store.ts'
import { kioskAttendanceResponse } from '../workers/attendance/router.ts'
import { adminAttendanceResponse } from '../workers/attendance/admin-router.ts'
import { memberManagementResponse } from '../workers/members/router.ts'
import { kioskLookupResponse } from '../workers/kiosk/router.ts'
import { kioskSessionResponse } from '../workers/devices/session-router.ts'
import { sessionCsrf } from '../workers/auth/access.ts'
import { createAdminSessionStore } from '../workers/auth/sessions.ts'
import { parseAttendanceReceipt } from '../src/domain/adminAttendance.ts'
import { parseKioskLookup, parseKioskSelection } from '../src/domain/kioskLookup.ts'
import {
  KIOSK_ATTENDANCE_CLOCK_HEADER,
  KIOSK_ATTENDANCE_DAY_HEADER,
  KIOSK_ATTENDANCE_RETRY_HEADER,
  KIOSK_RECEIPT_TERMS_HEADER,
  parseKioskAttendance,
} from '../src/domain/kioskAttendance.ts'
export const ATTENDANCE_NOW = '2026-10-07T00:00:00.000Z'
/** 출석 검증마다 서로 다른 회원·기기와 해시 선택 토큰을 격리 D1에 준비한다. */
export async function attendanceFixture(
  database: D1Database,
  actor: MemberActor,
  phone = '01099119918',
) {
  const memberId = crypto.randomUUID(),
    periodId = crypto.randomUUID()
  const deviceId = crypto.randomUUID(),
    credential = randomCredential(),
    token = randomCredential()
  await database
    .prepare(
      'INSERT INTO kiosk_devices(id,dojo_id,name,credential_hash,created_by_admin_id,created_at,credential_expires_at) VALUES(?,?,?,?,?,?,?)',
    )
    .bind(
      deviceId,
      'rouge-suwon',
      '출석 검증 기기',
      await credentialHash(credential),
      actor.adminId,
      ATTENDANCE_NOW,
      '2027-01-01T00:00:00.000Z',
    )
    .run()
  await database
    .prepare(
      'INSERT INTO members(id,dojo_id,name,phone,phone_last4,registered_date,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)',
    )
    .bind(
      memberId,
      'rouge-suwon',
      '출석검증회원',
      phone,
      phoneLastFour(phone),
      '2026-10-07',
      ATTENDANCE_NOW,
      ATTENDANCE_NOW,
    )
    .run()
  await database
    .prepare(
      "INSERT INTO membership_periods(id,dojo_id,member_id,start_date,end_date,status,created_at,updated_at) VALUES(?,?,?,'2026-10-07','2026-10-07','active',?,?)",
    )
    .bind(periodId, 'rouge-suwon', memberId, ATTENDANCE_NOW, ATTENDANCE_NOW)
    .run()
  await database
    .prepare('UPDATE members SET current_period_id=? WHERE id=?')
    .bind(periodId, memberId)
    .run()
  const tokenHash = await credentialHash(token)
  await database
    .prepare(
      'INSERT INTO kiosk_selection_tokens(token_hash,device_id,dojo_id,device_version,lookup_id,member_id,expires_at,member_version) VALUES(?,?,?,1,?,?,?,1)',
    )
    .bind(tokenHash, deviceId, 'rouge-suwon', deviceId, memberId, '2026-10-07T00:00:30.000Z')
    .run()
  const identity = await requireDeviceIdentity(database, credential, ATTENDANCE_NOW, 'rouge-suwon')
  return { memberId, periodId, deviceId, credential, token, tokenHash, identity }
}

/** 고정 업무 날짜와 실제 요청 시각이 다를 때도 신규 저장과 과거 결과 확인을 보장한다. */
export async function verifyFixedKioskAttendanceDay(database: D1Database, actor: MemberActor) {
  // 다음 시나리오에서 같은 뒷자리의 회원 선택으로 분류되지 않도록 번호를 분리한다.
  const fixture = await attendanceFixture(database, actor, '01099119917')
  const today = '2026-10-07'
  const now = '2026-10-07T15:00:00.123Z'
  const recordedAt = '2026-10-06T15:00:00.123Z'
  const environment = {
    DB: database,
    APP_ENV: 'test',
    TEST_TODAY: today,
    AUTH_ENABLED: 'true',
    GOOGLE_CLIENT_ID: 'local-test',
    AUTH_ORIGIN: 'http://localhost:5173',
  }
  await database
    .prepare('UPDATE kiosk_selection_tokens SET expires_at=? WHERE token_hash=?')
    .bind('2026-10-07T15:00:30.000Z', fixture.tokenHash)
    .run()
  const request = (key = 'fixed-kiosk-day-first-key') =>
    new Request(`${environment.AUTH_ORIGIN}/api/kiosk/check-ins?branchId=rouge-suwon`, {
      method: 'POST',
      headers: {
        Origin: environment.AUTH_ORIGIN,
        Cookie: `bjj_kiosk=${fixture.credential}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': key,
      },
      body: JSON.stringify({ selectionToken: fixture.token }),
    })

  const first = await kioskAttendanceResponse(request(), environment, now)
  const rows = await database
    .prepare(
      'SELECT attendance_date AS day,checked_in_at AS time,created_at AS createdAt FROM attendances WHERE member_id=?',
    )
    .bind(fixture.memberId)
    .all()
  const replay = await kioskAttendanceResponse(request(), environment, now)
  assert.equal(
    first.status,
    200,
    JSON.stringify({ first: first.status, replay: replay.status, records: rows.results }),
  )
  const receipt = parseKioskAttendance(await first.json())
  assert.equal(receipt.checkedInAt, recordedAt)
  assert.equal(receipt.attendanceDate, today)
  assert.equal(receipt.outcome, 'created')
  assert.deepEqual(rows.results, [{ day: today, time: recordedAt, createdAt: now }])
  assert.equal(replay.status, 200)
  assert.deepEqual(parseKioskAttendance(await replay.json()), { ...receipt, replayed: true })

  await database.batch([
    database
      .prepare('UPDATE attendances SET checked_in_at=? WHERE id=?')
      .bind(now, receipt.attendanceId),
    database
      .prepare(
        "UPDATE idempotency_requests SET response_json=json_set(response_json,'$.checkedInAt',?) WHERE requester_kiosk_device_id=?",
      )
      .bind(now, fixture.deviceId),
  ])
  const legacy = await kioskAttendanceResponse(request(), environment, now)
  assert.equal(legacy.status, 200)
  assert.deepEqual(parseKioskAttendance(await legacy.json()), {
    ...receipt,
    checkedInAt: now,
    replayed: true,
  })
  const duplicate = await kioskAttendanceResponse(
    request('fixed-kiosk-day-new-key'),
    environment,
    now,
  )
  assert.equal(duplicate.status, 200)
  assert.deepEqual(parseKioskAttendance(await duplicate.json()), {
    ...receipt,
    checkedInAt: now,
    outcome: 'already_checked_in',
  })
  const createdCount = await database
    .prepare(
      "SELECT count(*) AS total FROM audit_logs WHERE member_id=? AND operation='attendance.created'",
    )
    .bind(fixture.memberId)
    .first<{ total: number }>()
  assert.equal(createdCount?.total, 1)
}

/** 실제 선택 HTTP부터 최초 저장과 재확인·쓰기 경계를 검증한다. */
async function verifyKioskRetryAndCutoff(database: D1Database, actor: MemberActor) {
  const fixture = await attendanceFixture(database, actor, '01000003620')
  const delayed = await attendanceFixture(database, actor, '01000003621')
  const admin = await attendanceFixture(database, actor, '01000003622')
  const origin = 'http://localhost:5173'
  const environment = {
    DB: database,
    APP_ENV: 'test',
    AUTH_ENABLED: 'true',
    GOOGLE_CLIENT_ID: 'local-test',
    AUTH_ORIGIN: origin,
  }
  const day = '2026-10-07'
  const before = day + 'T14:54:59.000Z'
  const closed = day + 'T14:55:00.000Z'
  const midnight = day + 'T15:00:00.000Z'
  for (const target of [fixture, delayed, admin])
    await database
      .prepare(
        `UPDATE membership_periods SET membership_type='sessions', weekly_attendance_days=NULL,
      remaining_sessions=1, import_source='synthetic verified statement',
      import_total_sessions=1, import_initial_remaining_sessions=1 WHERE id=?`,
      )
      .bind(target.periodId)
      .run()
  const request = (
    target: typeof fixture,
    operation: string,
    key: string,
    headers?: Record<string, string>,
  ) =>
    new Request(`${origin}/api/kiosk/${operation}?branchId=rouge-suwon`, {
      method: 'POST',
      headers: {
        Origin: origin,
        Cookie: `bjj_kiosk=${target.credential}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': key,
        [KIOSK_RECEIPT_TERMS_HEADER]: '1',
        ...headers,
      },
      body: JSON.stringify({ selectionToken: target.token }),
    })
  const save = (target: typeof fixture, key: string, now: string, retry = false, writeNow = now) =>
    kioskAttendanceResponse(
      request(target, 'check-ins', key, {
        [KIOSK_ATTENDANCE_DAY_HEADER]: day,
        ...(retry ? { [KIOSK_ATTENDANCE_RETRY_HEADER]: '1' } : {}),
      }),
      environment,
      now,
      writeNow,
    )
  const select = async (target: typeof fixture, key: string, now: string, expires: string) => {
    await database
      .prepare('UPDATE kiosk_selection_tokens SET expires_at=? WHERE token_hash=?')
      .bind(expires, target.tokenHash)
      .run()
    const selection = await kioskLookupResponse(
      request(target, 'member-selections', key),
      environment,
      now,
    )
    assert.equal(selection.status, 200)
    assert.equal(parseKioskSelection(await selection.json()).status, 'active')
  }
  const counts = (target: typeof fixture) =>
    database
      .prepare(
        `SELECT remaining_sessions AS remaining,
      (SELECT count(*) FROM attendances WHERE member_id=p.member_id) AS attendance,
      (SELECT count(*) FROM audit_logs WHERE member_id=p.member_id AND operation='attendance.created') AS audit,
      (SELECT count(*) FROM idempotency_requests WHERE requester_kiosk_device_id=?) AS writes
      FROM membership_periods p WHERE p.id=?`,
      )
      .bind(target.deviceId, target.periodId)
      .first()

  const connected = await kioskSessionResponse(
    new Request(origin + '/api/kiosk/session?branchId=rouge-suwon', {
      headers: { Origin: origin, 'X-Bjj-Request': '1', Cookie: `bjj_kiosk=${fixture.credential}` },
    }),
    environment,
    before,
  )
  assert.equal(connected.status, 200)
  assert.equal(connected.headers.get(KIOSK_ATTENDANCE_CLOCK_HEADER), before)

  const key = '362-kiosk-original-save'
  await select(fixture, key, day + 'T14:54:32.000Z', day + 'T14:54:40.000Z')
  const differentKey = await save(fixture, '362-kiosk-unprepared', before, true)
  assert.match(await differentKey.text(), /"code":"SELECTION_EXPIRED"/)
  const crossing = await save(fixture, key, before, false, closed)
  assert.match(await crossing.text(), /"code":"KIOSK_ATTENDANCE_CLOSED"/)
  assert.equal(crossing.headers.get(KIOSK_ATTENDANCE_CLOCK_HEADER), closed)
  assert.deepEqual(await counts(fixture), { remaining: 1, attendance: 0, audit: 0, writes: 0 })
  const blocked = await save(fixture, key, closed, true)
  assert.match(await blocked.text(), /"code":"KIOSK_ATTENDANCE_CLOSED"/)
  const first = await save(fixture, key, before)
  assert.equal(first.status, 200)
  const original = parseKioskAttendance(await first.json())
  assert.equal(original.checkedInAt, before)
  assert.equal(original.remainingSessions, 0)
  const replay = await save(fixture, key, closed, true)
  assert.deepEqual(parseKioskAttendance(await replay.json()), { ...original, replayed: true })
  const next = await save(fixture, '362-kiosk-stale-date', midnight, true)
  assert.match(await next.text(), /"code":"SELECTION_EXPIRED"/)
  assert.deepEqual(await counts(fixture), { remaining: 0, attendance: 1, audit: 1, writes: 1 })

  // 첫 전송이 서버에 닿지 않고 재확인 전송이 늦게 도달해도 같은 의도로 한 번 저장한다.
  const delayedKey = '362-kiosk-delayed-retry'
  await select(delayed, delayedKey, day + 'T14:53:00.000Z', day + 'T14:53:10.000Z')
  const late = day + 'T14:54:16.000Z'
  const lateFirst = await save(delayed, delayedKey, late)
  assert.match(await lateFirst.text(), /"code":"SELECTION_EXPIRED"/)
  const delayedRetry = await save(delayed, delayedKey, late, true)
  assert.equal(delayedRetry.status, 200)
  assert.equal(parseKioskAttendance(await delayedRetry.json()).checkedInAt, late)
  assert.deepEqual(await counts(delayed), { remaining: 0, attendance: 1, audit: 1, writes: 1 })

  const { credential } = await createAdminSessionStore(database).issue(actor.adminId, before)
  const manual = await adminAttendanceResponse(
    new Request(`${origin}/api/admin/dojos/rouge-suwon/members/${admin.memberId}/attendances`, {
      method: 'POST',
      headers: {
        Origin: origin,
        Cookie: `bjj_admin=${credential}`,
        'X-CSRF-Token': await sessionCsrf(credential),
        'Content-Type': 'application/json',
        'Idempotency-Key': '362-admin-cutoff-control',
      },
      body: JSON.stringify({ reason: '가상 수동 출석' }),
    }),
    { ...environment, TEST_TODAY: day },
    { now: () => new Date(closed) },
  )
  assert.equal(manual.status, 200, await manual.text())
  assert.deepEqual(await counts(admin), { remaining: 0, attendance: 1, audit: 1, writes: 0 })
  console.log(
    '#362 실제 선택 후 최초 저장·늦은 재확인·23:55 차감 및 감사 차단·관리자 저장 대조 통과.',
  )
}

async function verifyKioskSessionAdjustment(database: D1Database, actor: MemberActor) {
  const origin = 'http://localhost:5173'
  const dojoId = 'rouge-suwon'
  const environment = {
    DB: database,
    APP_ENV: 'test',
    AUTH_ENABLED: 'true',
    GOOGLE_CLIENT_ID: 'local-test',
    AUTH_ORIGIN: origin,
  }
  for (const [phone, remainingSessions, duringWrite] of [
    ['01000003623', 0, false],
    ['01000003624', 0, true],
    ['01000003625', 2, false],
  ] as const) {
    const fixture = await attendanceFixture(database, actor, phone)
    await database
      .prepare(
        `UPDATE membership_periods SET membership_type='sessions', weekly_attendance_days=NULL,
        remaining_sessions=3, import_source='synthetic verified statement',
        import_total_sessions=3, import_initial_remaining_sessions=3 WHERE id=?`,
      )
      .bind(fixture.periodId)
      .run()
    const request = (operation: string) =>
      new Request(`${origin}/api/kiosk/${operation}?branchId=${dojoId}`, {
        method: 'POST',
        headers: {
          Origin: origin,
          Cookie: `bjj_kiosk=${fixture.credential}`,
          'Content-Type': 'application/json',
          'Idempotency-Key': `362-session-adjustment-${phone}`,
          [KIOSK_RECEIPT_TERMS_HEADER]: '1',
          [KIOSK_ATTENDANCE_DAY_HEADER]: '2026-10-07',
        },
        body: JSON.stringify({ selectionToken: fixture.token }),
      })
    const selection = await kioskLookupResponse(
      request('member-selections'),
      environment,
      ATTENDANCE_NOW,
    )
    assert.equal(selection.status, 200)
    assert.equal(parseKioskSelection(await selection.json()).status, 'active')
    const adjust = async (now: string) => {
      await createMembershipSessionAdjustmentStore(database, 'request').adjust(
        actor,
        dojoId,
        fixture.memberId,
        {
          periodId: fixture.periodId,
          periodVersion: 1,
          memberVersion: 1,
          remainingSessions,
          reason: '가상 회원 잔여 입력 정정',
        },
        `362-admin-adjustment-${phone}`,
        now,
      )
    }
    let reachedWrite = false
    const databaseDuringWrite = new Proxy(database, {
      get(target, property, receiver) {
        if (property !== 'withSession') return Reflect.get(target, property, receiver)
        return (constraint: D1SessionConstraint) => {
          const session = target.withSession(constraint)
          return new Proxy(session, {
            get(targetSession, method, receiverSession) {
              if (method !== 'batch') return Reflect.get(targetSession, method, receiverSession)
              return async (statements: D1PreparedStatement[]) => {
                if (!reachedWrite) {
                  reachedWrite = true
                  await adjust('2026-10-07T00:00:03.000Z')
                }
                return targetSession.batch(statements)
              }
            },
          })
        }
      },
    })
    if (!duringWrite) await adjust('2026-10-07T00:00:01.000Z')
    const response = await kioskAttendanceResponse(
      request('check-ins'),
      { ...environment, DB: duringWrite ? databaseDuringWrite : database },
      '2026-10-07T00:00:02.000Z',
      '2026-10-07T00:00:04.000Z',
    )
    assert.equal(reachedWrite, duringWrite)
    assert.equal(response.status, 409)
    const result: unknown = await response.json()
    assert(isRecord(result))
    if (remainingSessions === 0) {
      assert.equal(result.code, 'MEMBERSHIP_SESSIONS_EXHAUSTED')
      const member = parseKioskSelection(result.member)
      assert.equal(member.status, 'expired')
      assert.equal(member.displayName, '출석검증회원')
    }
    if (remainingSessions > 0) {
      assert.equal(result.code, 'SELECTION_EXPIRED')
      assert.equal(result.member, undefined)
    }
    const counts = await database
      .prepare(
        `SELECT remaining_sessions AS remaining,
        (SELECT count(*) FROM attendances WHERE member_id=p.member_id) AS attendance,
        (SELECT count(*) FROM audit_logs WHERE member_id=p.member_id AND operation='attendance.created') AS attendanceAudit,
        (SELECT count(*) FROM audit_logs WHERE member_id=p.member_id AND operation='membership_session_adjustment') AS adjustments,
        (SELECT count(*) FROM membership_session_ends WHERE period_id=p.id AND source='adjustment') AS ends,
        (SELECT count(*) FROM idempotency_requests WHERE requester_kiosk_device_id=?) AS writes
        FROM membership_periods p WHERE p.id=?`,
      )
      .bind(fixture.deviceId, fixture.periodId)
      .first()
    assert.deepEqual(counts, {
      remaining: remainingSessions,
      attendance: 0,
      attendanceAudit: 0,
      adjustments: 1,
      ends: remainingSessions === 0 ? 1 : 0,
      writes: 0,
    })
  }
  console.log('#362 잔여 0회 정정 2건, 양수 정정 대조 및 출석·차감 차단 통과.')
}

export async function verifyAttendanceStorage(database: D1Database, actor: MemberActor) {
  await verifyFixedKioskAttendanceDay(database, actor)
  await verifyKioskRetryAndCutoff(database, actor)
  await verifyKioskSessionAdjustment(database, actor)
  const fixture = await attendanceFixture(database, actor)
  const today = '2026-10-07',
    key = 'attendance-first-request'
  const save = (requestKey = key, token = fixture.token, date = today, now = ATTENDANCE_NOW) =>
    checkInKiosk(database, fixture.identity, token, requestKey, date, now)
  const count = async (table: string) =>
    (
      await database
        .prepare(
          `SELECT count(*) AS total FROM ${table} WHERE ${table === 'idempotency_requests' ? 'requester_kiosk_device_id' : 'member_id'}=?`,
        )
        .bind(table === 'idempotency_requests' ? fixture.deviceId : fixture.memberId)
        .first<{ total: number }>()
    )?.total
  const first = await save()
  assert.equal(first.outcome, 'created')
  assert.equal(first.replayed, false)
  assert.equal(first.remainingDays, 1)
  assert.equal(first.displayName, '출석검증회원')
  assert.equal(first.fullNameReceipt, true)
  const createdAudit = await database
    .prepare(
      "SELECT json_extract(after_json, '$.displayName') AS displayName FROM audit_logs WHERE member_id=?",
    )
    .bind(fixture.memberId)
    .first<{ displayName: string }>()
  assert.equal(createdAudit?.displayName, '출****원')
  for (const result of await Promise.all(Array.from({ length: 4 }, () => save()))) {
    assert.equal(result.attendanceId, first.attendanceId)
    assert.equal(result.checkedInAt, first.checkedInAt)
    assert.equal(result.replayed, true)
  }
  for (const result of await Promise.all(
    Array.from({ length: 4 }, (_, index) => save(`attendance-new-key-${index}`)),
  )) {
    assert.equal(result.outcome, 'already_checked_in')
    assert.equal(result.attendanceId, first.attendanceId)
    assert.equal(result.checkedInAt, first.checkedInAt)
  }
  assert.equal(await count('attendances'), 1)
  assert.equal(await count('audit_logs'), 1)
  assert.equal(await count('idempotency_requests'), 5)
  await assert.rejects(
    () => save(key, randomCredential()),
    (error: unknown) => error instanceof AuthError && error.code === 'IDEMPOTENCY_CONFLICT',
  )
  const midnight = await save(key, fixture.token, '2026-10-08', '2026-10-07T15:00:00.000Z')
  await assert.rejects(
    () => save('attendance-expired-new', fixture.token, today, '2026-10-07T00:00:30.000Z'),
    (error: unknown) => error instanceof AuthError && error.code === 'SELECTION_EXPIRED',
  )
  assert.deepEqual(midnight, { ...first, replayed: true })
  await database
    .prepare("UPDATE membership_periods SET status='refunded',version=version+1 WHERE id=?")
    .bind(fixture.periodId)
    .run()
  await assert.rejects(
    () => save('attendance-refunded-new'),
    (error: unknown) => error instanceof AuthError && error.code === 'MEMBERSHIP_REFUNDED',
  )
  assert.deepEqual(await save(), { ...first, replayed: true })
  await database
    .prepare('UPDATE members SET withdrawn_at=?,version=version+1 WHERE id=?')
    .bind(ATTENDANCE_NOW, fixture.memberId)
    .run()
  assert.deepEqual(await save(), { ...first, replayed: true })
  assert.equal(await count('attendances'), 1)
  assert.equal(await count('audit_logs'), 1)
  await database
    .prepare('UPDATE kiosk_devices SET revoked_at=? WHERE id=?')
    .bind(ATTENDANCE_NOW, fixture.deviceId)
    .run()
  await assert.rejects(
    () => save(),
    (error: unknown) => error instanceof AuthError && error.code === 'DEVICE_UNAUTHORIZED',
  )

  const racing = await attendanceFixture(database, actor)
  const eligible = await requireAttendanceEligibility(
    database.withSession('first-primary'),
    racing.identity,
    racing.tokenHash,
    today,
    ATTENDANCE_NOW,
  )
  const racingHash = await credentialHash(
    JSON.stringify({
      operation: 'kiosk.attendance',
      branchId: racing.identity.branchId,
      tokenHash: racing.tokenHash,
    }),
  )
  await database
    .prepare("UPDATE membership_periods SET status='refunded',version=version+1 WHERE id=?")
    .bind(racing.periodId)
    .run()
  await assert.rejects(
    () =>
      persistAttendance(
        database,
        racing.identity,
        racing.tokenHash,
        'attendance-racing-new',
        racingHash,
        eligible,
        today,
        ATTENDANCE_NOW,
      ),
    (error: unknown) => error instanceof AuthError && error.code === 'MEMBERSHIP_REFUNDED',
  )
  assert.equal(
    (
      await database
        .prepare('SELECT count(*) AS total FROM attendances WHERE member_id=?')
        .bind(racing.memberId)
        .first<{ total: number }>()
    )?.total,
    0,
  )
  assert.equal(
    (
      await database
        .prepare(
          'SELECT count(*) AS total FROM idempotency_requests WHERE requester_kiosk_device_id=?',
        )
        .bind(racing.deviceId)
        .first<{ total: number }>()
    )?.total,
    0,
  )
  await database
    .prepare("UPDATE membership_periods SET status='active' WHERE id=?")
    .bind(racing.periodId)
    .run()
  await database
    .prepare(
      "CREATE TRIGGER attendance_audit_failure BEFORE INSERT ON audit_logs WHEN NEW.operation='attendance.created' BEGIN SELECT RAISE(ABORT,'synthetic attendance audit failure'); END",
    )
    .run()
  const environment = {
    DB: database,
    APP_ENV: 'test',
    TEST_TODAY: today,
    AUTH_ENABLED: 'true',
    GOOGLE_CLIENT_ID: 'local-test',
    AUTH_ORIGIN: 'http://localhost:5173',
  }
  const request = () =>
    new Request('http://localhost:5173/api/kiosk/check-ins?branchId=rouge-suwon', {
      method: 'POST',
      headers: {
        Origin: environment.AUTH_ORIGIN,
        Cookie: `bjj_kiosk=${racing.credential}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': 'attendance-rollback-key',
      },
      body: JSON.stringify({ selectionToken: racing.token }),
    })
  try {
    const failed = await kioskAttendanceResponse(request(), environment, ATTENDANCE_NOW)
    assert.equal(failed.status, 503)
    assert.equal(
      (
        await database
          .prepare('SELECT count(*) AS total FROM attendances WHERE member_id=?')
          .bind(racing.memberId)
          .first<{ total: number }>()
      )?.total,
      0,
    )
    assert.equal(
      (
        await database
          .prepare(
            'SELECT count(*) AS total FROM idempotency_requests WHERE requester_kiosk_device_id=?',
          )
          .bind(racing.deviceId)
          .first<{ total: number }>()
      )?.total,
      0,
    )
  } finally {
    await database.prepare('DROP TRIGGER attendance_audit_failure').run()
  }
  await database
    .prepare('UPDATE members SET name=? WHERE id=?')
    .bind('합*성', racing.memberId)
    .run()
  const recovered = await kioskAttendanceResponse(request(), environment, ATTENDANCE_NOW)
  assert.equal(recovered.status, 200)
  assert.equal(recovered.headers.get('Cache-Control'), 'no-store')
  assert.equal(recovered.headers.get('X-Bjj-Kiosk-Receipt-Format'), 'full-name-v1')
  assert.match(recovered.headers.get('Set-Cookie') ?? '', /Max-Age=31536000/i)
  const decoded: unknown = await recovered.json()
  const original = parseKioskAttendance(decoded)
  assert.equal(original.displayName, '합*성')
  const literalNameAudit = await database
    .prepare(
      "SELECT json_extract(after_json, '$.displayName') AS displayName FROM audit_logs WHERE member_id=?",
    )
    .bind(racing.memberId)
    .first<{ displayName: string }>()
  assert.equal(literalNameAudit?.displayName, '회원 이름 숨김')
  await database
    .prepare('UPDATE members SET name=? WHERE id=?')
    .bind('다른가상이름', racing.memberId)
    .run()
  const replay = await kioskAttendanceResponse(request(), environment, ATTENDANCE_NOW)
  assert.equal(replay.headers.get('X-Bjj-Kiosk-Receipt-Format'), 'full-name-v1')
  assert.deepEqual(parseKioskAttendance(await replay.json()), { ...original, replayed: true })
  await database
    .prepare(
      "UPDATE idempotency_requests SET id=?, response_json=json_set(response_json, '$.displayName', ?) WHERE requester_kiosk_device_id=?",
    )
    .bind(crypto.randomUUID(), '출****원', racing.deviceId)
    .run()
  const legacy = await kioskAttendanceResponse(request(), environment, ATTENDANCE_NOW)
  assert.equal(legacy.status, 200)
  assert.equal(legacy.headers.get('X-Bjj-Kiosk-Receipt-Format'), null)
  assert.deepEqual(parseKioskAttendance(await legacy.json()), {
    ...original,
    displayName: '출****원',
    replayed: true,
  })
  assert(!JSON.stringify(decoded).includes(racing.memberId))
  assert(!JSON.stringify(decoded).includes(racing.token))
  await database
    .prepare('UPDATE members SET withdrawn_at=? WHERE id=?')
    .bind(ATTENDANCE_NOW, racing.memberId)
    .run()
  console.log(
    '출석·생성 감사 1건·최초 시각·같은/새 키 경합·자정/환불/탈퇴 후 재확인·본문 충돌·기기 해제·저장 전 환불·SQL 전체 롤백 검증 통과.',
  )
}

/** 여러 기기의 경합과 조회 뒤 상태 변경을 실제 SQL 저장 조건으로 거절한다. */
export async function verifyAttendanceConcurrency(database: D1Database, actor: MemberActor) {
  const fixture = await attendanceFixture(database, actor)
  const otherDevice = crypto.randomUUID(),
    otherCredential = randomCredential(),
    otherToken = randomCredential()
  await database
    .prepare(
      'INSERT INTO kiosk_devices(id,dojo_id,name,credential_hash,created_by_admin_id,created_at,credential_expires_at) VALUES(?,?,?,?,?,?,?)',
    )
    .bind(
      otherDevice,
      'rouge-suwon',
      '출석 경합 검증 기기',
      await credentialHash(otherCredential),
      actor.adminId,
      ATTENDANCE_NOW,
      '2027-01-01T00:00:00.000Z',
    )
    .run()
  await database
    .prepare(
      'INSERT INTO kiosk_selection_tokens(token_hash,device_id,dojo_id,device_version,lookup_id,member_id,expires_at,member_version) VALUES(?,?,?,1,?,?,?,1)',
    )
    .bind(
      await credentialHash(otherToken),
      otherDevice,
      'rouge-suwon',
      otherDevice,
      fixture.memberId,
      '2026-10-07T00:00:30.000Z',
    )
    .run()
  const otherIdentity = await requireDeviceIdentity(
    database,
    otherCredential,
    ATTENDANCE_NOW,
    'rouge-suwon',
  )
  const results = await Promise.all([
    checkInKiosk(
      database,
      fixture.identity,
      fixture.token,
      'same-key-across-devices',
      '2026-10-07',
      ATTENDANCE_NOW,
    ),
    checkInKiosk(
      database,
      otherIdentity,
      otherToken,
      'same-key-across-devices',
      '2026-10-07',
      ATTENDANCE_NOW,
    ),
  ])
  assert.equal(results.filter((result) => result.outcome === 'created').length, 1)
  assert.equal(results.filter((result) => result.outcome === 'already_checked_in').length, 1)
  assert.equal(results[0]!.attendanceId, results[1]!.attendanceId)
  assert.equal(results[0]!.checkedInAt, results[1]!.checkedInAt)
  assert.equal(
    (
      await database
        .prepare('SELECT count(*) AS total FROM audit_logs WHERE member_id=?')
        .bind(fixture.memberId)
        .first<{ total: number }>()
    )?.total,
    1,
  )
  const thirdToken = randomCredential()
  await database
    .prepare(
      'INSERT INTO kiosk_selection_tokens(token_hash,device_id,dojo_id,device_version,lookup_id,member_id,expires_at,member_version) VALUES(?,?,?,1,?,?,?,1)',
    )
    .bind(
      await credentialHash(thirdToken),
      fixture.deviceId,
      'rouge-suwon',
      fixture.deviceId,
      fixture.memberId,
      '2026-10-07T00:00:30.000Z',
    )
    .run()
  const conflict = await Promise.allSettled(
    [fixture.token, thirdToken].map((token) =>
      checkInKiosk(
        database,
        fixture.identity,
        token,
        'concurrent-different-body-key',
        '2026-10-07',
        ATTENDANCE_NOW,
      ),
    ),
  )
  assert.equal(conflict.filter((result) => result.status === 'fulfilled').length, 1)
  const rejected = conflict.find((result) => result.status === 'rejected')
  assert(
    rejected?.status === 'rejected' &&
      rejected.reason instanceof AuthError &&
      rejected.reason.code === 'IDEMPOTENCY_CONFLICT',
  )
  await database
    .prepare('UPDATE members SET withdrawn_at=? WHERE id=?')
    .bind(ATTENDANCE_NOW, fixture.memberId)
    .run()

  const changing = await attendanceFixture(database, actor)
  const hash = await credentialHash(
    JSON.stringify({
      operation: 'kiosk.attendance',
      branchId: changing.identity.branchId,
      tokenHash: changing.tokenHash,
    }),
  )
  const snapshot = () =>
    requireAttendanceEligibility(
      database.withSession('first-primary'),
      changing.identity,
      changing.tokenHash,
      '2026-10-07',
      ATTENDANCE_NOW,
    )
  const attempt = async (change: () => Promise<unknown>, code: string, key: string) => {
    const eligible = await snapshot()
    await change()
    await assert.rejects(
      () =>
        persistAttendance(
          database,
          changing.identity,
          changing.tokenHash,
          key,
          hash,
          eligible,
          '2026-10-07',
          ATTENDANCE_NOW,
        ),
      (error: unknown) => error instanceof AuthError && error.code === code,
    )
    assert.equal(
      (
        await database
          .prepare(
            'SELECT count(*) AS total FROM idempotency_requests WHERE requester_kiosk_device_id=?',
          )
          .bind(changing.deviceId)
          .first<{ total: number }>()
      )?.total,
      0,
    )
    assert.equal(
      (
        await database
          .prepare('SELECT count(*) AS total FROM attendances WHERE member_id=?')
          .bind(changing.memberId)
          .first<{ total: number }>()
      )?.total,
      0,
    )
  }
  await attempt(
    () =>
      database
        .prepare('UPDATE membership_periods SET version=version+1 WHERE id=?')
        .bind(changing.periodId)
        .run(),
    'ATTENDANCE_CHANGED',
    'changed-period-version-key',
  )
  const pauseId = crypto.randomUUID()
  await attempt(
    () =>
      database
        .prepare(
          `INSERT INTO membership_pauses(id,dojo_id,member_id,period_id,requested_start_date,requested_end_date,actual_start_date,actual_end_date,granted_days,created_by_admin_id,created_at)
    VALUES(?,?,?,?,'2026-10-07','2026-10-07','2026-10-07','2026-10-07',1,?,?)`,
        )
        .bind(
          pauseId,
          'rouge-suwon',
          changing.memberId,
          changing.periodId,
          actor.adminId,
          ATTENDANCE_NOW,
        )
        .run(),
    'MEMBERSHIP_PAUSED',
    'changed-pause-state-key',
  )
  await database
    .prepare(
      "UPDATE membership_pauses SET status='cancelled',actual_start_date=NULL,actual_end_date=NULL WHERE id=?",
    )
    .bind(pauseId)
    .run()
  await attempt(
    () =>
      database
        .prepare('UPDATE members SET current_period_id=NULL WHERE id=?')
        .bind(changing.memberId)
        .run(),
    'INVALID_INPUT',
    'changed-current-period-key',
  )
  await database
    .prepare('UPDATE members SET current_period_id=? WHERE id=?')
    .bind(changing.periodId, changing.memberId)
    .run()
  await attempt(
    () =>
      database
        .prepare('UPDATE members SET version=version+1 WHERE id=?')
        .bind(changing.memberId)
        .run(),
    'SELECTION_EXPIRED',
    'changed-member-version-key',
  )
  await database.prepare('UPDATE members SET version=1 WHERE id=?').bind(changing.memberId).run()
  await attempt(
    () =>
      database
        .prepare('UPDATE members SET withdrawn_at=? WHERE id=?')
        .bind(ATTENDANCE_NOW, changing.memberId)
        .run(),
    'SELECTION_EXPIRED',
    'changed-withdrawal-key',
  )
  await database
    .prepare('UPDATE members SET withdrawn_at=NULL WHERE id=?')
    .bind(changing.memberId)
    .run()
  await attempt(
    () =>
      database
        .prepare('UPDATE kiosk_devices SET version=version+1 WHERE id=?')
        .bind(changing.deviceId)
        .run(),
    'DEVICE_UNAUTHORIZED',
    'changed-device-version-key',
  )
  await database
    .prepare('UPDATE kiosk_devices SET version=1 WHERE id=?')
    .bind(changing.deviceId)
    .run()
  await attempt(
    () =>
      database
        .prepare('UPDATE kiosk_devices SET credential_expires_at=? WHERE id=?')
        .bind(ATTENDANCE_NOW, changing.deviceId)
        .run(),
    'DEVICE_UNAUTHORIZED',
    'changed-device-expiry-key',
  )
  await database
    .prepare('UPDATE members SET withdrawn_at=? WHERE id=?')
    .bind(ATTENDANCE_NOW, changing.memberId)
    .run()
  console.log(
    '다른 기기·동일 키 범위·다른 본문 동시 충돌·저장 직전 기간/휴회/현재 기간/회원/탈퇴/기기 버전·만료 경계 검증 통과.',
  )
}
/** 시작·종료 포함, 환불·실제 휴회·기기·선택 경계를 저장 없이 검사한다. */
export async function verifyAttendanceEligibility(database: D1Database, actor: MemberActor) {
  const fixture = await attendanceFixture(database, actor)
  const session = database.withSession('first-primary')
  const check = (today = '2026-10-07', now = ATTENDANCE_NOW) =>
    requireAttendanceEligibility(session, fixture.identity, fixture.tokenHash, today, now)
  assert.equal((await check()).remainingDays, 1)
  const pauseId = crypto.randomUUID()
  await database
    .prepare(
      `INSERT INTO membership_pauses(id,dojo_id,member_id,period_id,requested_start_date,requested_end_date,actual_start_date,actual_end_date,granted_days,created_by_admin_id,created_at)
    VALUES(?,?,?,?,'2026-10-06','2026-10-07','2026-10-06','2026-10-07',2,?,?)`,
    )
    .bind(pauseId, 'rouge-suwon', fixture.memberId, fixture.periodId, actor.adminId, ATTENDANCE_NOW)
    .run()
  await assert.rejects(
    () => check(),
    (error: unknown) => error instanceof AuthError && error.code === 'MEMBERSHIP_PAUSED',
  )
  await database
    .prepare(
      "UPDATE membership_pauses SET status='returned',actual_end_date='2026-10-06',recovered_days=1 WHERE id=?",
    )
    .bind(pauseId)
    .run()
  assert.equal((await check()).remainingDays, 1)
  await database
    .prepare(
      "UPDATE membership_pauses SET status='cancelled',actual_start_date=NULL,actual_end_date=NULL,recovered_days=2 WHERE id=?",
    )
    .bind(pauseId)
    .run()
  assert.equal((await check()).remainingDays, 1)
  for (const [today, code] of [
    ['2026-10-06', 'MEMBERSHIP_NOT_STARTED'],
    ['2026-10-08', 'MEMBERSHIP_EXPIRED'],
  ])
    await assert.rejects(
      () => check(today),
      (error: unknown) => error instanceof AuthError && error.code === code,
    )
  await database
    .prepare("UPDATE membership_periods SET status='refunded' WHERE id=?")
    .bind(fixture.periodId)
    .run()
  await assert.rejects(
    () => check(),
    (error: unknown) => error instanceof AuthError && error.code === 'MEMBERSHIP_REFUNDED',
  )
  await database
    .prepare("UPDATE membership_periods SET status='active' WHERE id=?")
    .bind(fixture.periodId)
    .run()
  await assert.rejects(
    () => check('2026-10-07', '2026-10-07T00:00:30.000Z'),
    (error: unknown) => error instanceof AuthError && error.code === 'SELECTION_EXPIRED',
  )
  await database
    .prepare('UPDATE members SET version=version+1 WHERE id=?')
    .bind(fixture.memberId)
    .run()
  await assert.rejects(
    () => check(),
    (error: unknown) => error instanceof AuthError && error.code === 'SELECTION_EXPIRED',
  )
  await database
    .prepare('UPDATE members SET version=1,withdrawn_at=? WHERE id=?')
    .bind(ATTENDANCE_NOW, fixture.memberId)
    .run()
  await assert.rejects(
    () => check(),
    (error: unknown) => error instanceof AuthError && error.code === 'SELECTION_EXPIRED',
  )
  await database
    .prepare('UPDATE kiosk_devices SET revoked_at=? WHERE id=?')
    .bind(ATTENDANCE_NOW, fixture.deviceId)
    .run()
  await assert.rejects(
    () => check(),
    (error: unknown) => error instanceof AuthError && error.code === 'DEVICE_UNAUTHORIZED',
  )
  assert.equal(
    (
      await database
        .prepare('SELECT count(*) AS total FROM attendances WHERE member_id=?')
        .bind(fixture.memberId)
        .first<{ total: number }>()
    )?.total,
    0,
  )
  console.log('출석 자격의 확정 시작·종료일·환불·선택 만료·회원 버전·탈퇴·기기 해제 검증 통과.')
}

/** 먼저 반환할 빈 멱등 조회를 읽고, 이어지는 자격 조회 전에 다른 요청을 확정한다. */
function afterFirstAttendanceReplayRead(
  database: D1Database,
  source: 'admin' | 'kiosk',
  complete: () => Promise<void>,
): D1Database {
  let intercepted = false
  async function afterRead<T>(read: Promise<T>): Promise<T> {
    const result = await read
    intercepted = true
    await complete()
    return result
  }
  return new Proxy(database, {
    get(database, property, receiver) {
      if (property !== 'withSession') return Reflect.get(database, property, receiver)
      return (constraint: D1SessionConstraint) => {
        const session = database.withSession(constraint)
        if (intercepted) return session
        return new Proxy(session, {
          get(session, method, receiver) {
            if (source === 'admin' && method === 'batch')
              return (statements: D1PreparedStatement[]) => afterRead(session.batch(statements))
            if (source === 'kiosk' && method === 'prepare')
              return (sql: string) => ({
                bind: (...bindings: unknown[]) => ({
                  first: () =>
                    afterRead(
                      session
                        .prepare(sql)
                        .bind(...bindings)
                        .first(),
                    ),
                }),
              })
            return Reflect.get(session, method, receiver)
          },
        })
      }
    },
  })
}

async function verifyLastSessionSameKey(database: D1Database, actor: MemberActor) {
  for (const [source, phone] of [
    ['admin', '01099119461'],
    ['kiosk', '01099119462'],
  ] as const) {
    const fixture = await attendanceFixture(database, actor, phone)
    await database
      .prepare(
        `UPDATE membership_periods SET membership_type='sessions', weekly_attendance_days=NULL,
        remaining_sessions=1, import_source='synthetic verified statement',
        import_total_sessions=1, import_initial_remaining_sessions=1 WHERE id=?`,
      )
      .bind(fixture.periodId)
      .run()
    const today = '2026-10-07'
    const key = `same-key-last-session-${source}`
    const check = (binding: D1Database, idempotencyKey: string) =>
      source === 'admin'
        ? createAdminAttendanceStore(binding).checkIn(
            actor,
            'rouge-suwon',
            fixture.memberId,
            { reason: '가상 마지막 출석' },
            idempotencyKey,
            today,
            ATTENDANCE_NOW,
          )
        : checkInKiosk(
            binding,
            fixture.identity,
            fixture.token,
            idempotencyKey,
            today,
            ATTENDANCE_NOW,
          )
    const receipts: Awaited<ReturnType<typeof check>>[] = []
    const interleaved = afterFirstAttendanceReplayRead(database, source, async () => {
      receipts.push(await check(database, key))
    })
    const replay = await check(interleaved, key)
    assert.equal(receipts.length, 1)
    assert.equal(receipts[0].outcome, 'created')
    assert.deepEqual(replay, { ...receipts[0], replayed: true })
    await assert.rejects(() => check(database, `${key}-new`), {
      code: 'MEMBERSHIP_SESSIONS_EXHAUSTED',
    })
    const records = await database
      .prepare(
        `SELECT (SELECT count(*) FROM attendances WHERE member_id=?) AS attendances,
        (SELECT count(*) FROM membership_session_ends WHERE period_id=?) AS ends,
        (SELECT remaining_sessions FROM membership_periods WHERE id=?) AS remaining`,
      )
      .bind(fixture.memberId, fixture.periodId, fixture.periodId)
      .first()
    assert.deepEqual(records, { attendances: 1, ends: 1, remaining: 0 })
  }
  console.log('관리자·키오스크 마지막 1회 경합: 동일 키 성공 재확인과 새 키의 만료 거절 검증 통과.')
}

/** 환불 기록과 동시에 이용이 끝나는지 상품 유형과 사용 여부별로 확인한다. */
async function verifyRefundAttendanceMatrix(database: D1Database, actor: MemberActor) {
  const dojoId = 'rouge-suwon'
  const today = '2026-10-07'
  const manual = createAdminAttendanceStore(database)
  const queries = createMemberQueryStore(database)
  const refunds = createMembershipRefundStore(database, 'request')
  for (const [type, used, phone] of [
    ['months', false, '01099119471'],
    ['months', true, '01099119472'],
    ['sessions', false, '01099119473'],
    ['sessions', true, '01099119474'],
  ] as const) {
    const fixture = await attendanceFixture(database, actor, phone)
    await database
      .prepare(
        "UPDATE membership_periods SET start_date='2026-10-01', end_date='2026-10-12' WHERE id=?",
      )
      .bind(fixture.periodId)
      .run()
    if (type === 'sessions')
      await database
        .prepare(
          `UPDATE membership_periods SET membership_type='sessions',weekly_attendance_days=NULL,
          remaining_sessions=2, import_source='synthetic verified statement', import_total_sessions=2,
          import_initial_remaining_sessions=2 WHERE id=?`,
        )
        .bind(fixture.periodId)
        .run()
    const key = `refund-attendance-${type}-${used ? 'used' : 'unused'}`
    const input = { reason: '가상 환불 대상 출석' }
    if (used) {
      const prior = await manual.checkIn(
        actor,
        dojoId,
        fixture.memberId,
        input,
        `${key}-before`,
        today,
        ATTENDANCE_NOW,
      )
      assert.equal(prior.outcome, 'created')
    }
    const current = await queries.find(actor, dojoId, fixture.memberId, today, ATTENDANCE_NOW)
    assert(current?.membership && current.currentPeriodVersion)
    await refunds.refund(
      actor,
      dojoId,
      fixture.memberId,
      {
        memberVersion: current.version,
        periodId: fixture.periodId,
        periodVersion: current.currentPeriodVersion,
        refundDate: '2026-10-06',
        reason: '가상 유형별 환불',
      },
      `${key}-refund`,
      ATTENDANCE_NOW,
    )
    const refunded = await queries.find(actor, dojoId, fixture.memberId, today, ATTENDANCE_NOW)
    assert(refunded?.membership)
    assert.equal(refunded.membership.refundEndedOn, today)
    assert.equal(refunded.membership.endDate, '2026-10-12')
    // 가상 기기 토큰을 최신 회원 버전에 연결해 조회 경합과 환불 거절을 분리한다.
    await database
      .prepare('UPDATE kiosk_selection_tokens SET member_version=? WHERE token_hash=?')
      .bind(refunded.version, fixture.tokenHash)
      .run()
    await assert.rejects(
      () =>
        manual.checkIn(
          actor,
          dojoId,
          fixture.memberId,
          input,
          `${key}-admin`,
          today,
          ATTENDANCE_NOW,
        ),
      { code: 'MEMBERSHIP_REFUNDED' },
    )
    await assert.rejects(
      () =>
        checkInKiosk(
          database,
          fixture.identity,
          fixture.token,
          `${key}-kiosk`,
          today,
          ATTENDANCE_NOW,
        ),
      { code: 'MEMBERSHIP_REFUNDED' },
    )
    const count = await database
      .prepare('SELECT count(*) AS total FROM attendances WHERE member_id=?')
      .bind(fixture.memberId)
      .first<{ total: number }>()
    assert.equal(count?.total, used ? 1 : 0)
  }
  console.log(
    '개월권·횟수권과 사용·미사용 4개 조합: 환불 직후 관리자·키오스크 출석 차단 및 날짜 보존 검증 통과.',
  )
}

/** 양쪽 저장의 마지막 1회 경합·같은 주 기존 행 합산·상품 선택과 상세 전체를 확인한다. */
export async function verifyTypedAttendance(database: D1Database, actor: MemberActor) {
  const dojoId = 'rouge-suwon'
  const credential = randomCredential()
  await database
    .prepare(
      `INSERT INTO admin_sessions(id,admin_id,credential_hash,expires_at,created_at)
    VALUES(?,?,?,?,?)`,
    )
    .bind(
      crypto.randomUUID(),
      actor.adminId,
      await credentialHash(credential),
      '2026-10-13T00:00:00.000Z',
      ATTENDANCE_NOW,
    )
    .run()
  const weekActor = { ...actor, credential }
  const today = '2026-10-07'
  await verifyLastSessionSameKey(database, actor)
  await verifyRefundAttendanceMatrix(database, actor)
  const sessions = await attendanceFixture(database, actor)
  await database
    .prepare('UPDATE members SET phone=?,phone_last4=? WHERE id=?')
    .bind('01000004329', '4329', sessions.memberId)
    .run()
  await database
    .prepare(
      `UPDATE membership_periods SET end_date='2026-10-12',
    membership_type='sessions',weekly_attendance_days=NULL,remaining_sessions=1,
    import_source='synthetic verified statement',import_total_sessions=1,import_initial_remaining_sessions=1
    WHERE id=?`,
    )
    .bind(sessions.periodId)
    .run()
  const manual = createAdminAttendanceStore(database)
  const input = { reason: '가상 계약 출석' }
  const kioskCheck = (key: string) =>
    checkInKiosk(database, sessions.identity, sessions.token, key, today, ATTENDANCE_NOW)
  const adminCheck = (key: string) =>
    manual.checkIn(actor, dojoId, sessions.memberId, input, key, today, ATTENDANCE_NOW)
  const kioskKey = 'typed-session-kiosk-key'
  const adminKey = 'typed-session-admin-key'
  const [kiosk, admin] = await Promise.allSettled([kioskCheck(kioskKey), adminCheck(adminKey)])
  const winner = kiosk.status === 'fulfilled' ? kiosk : admin
  const loser = kiosk.status === 'fulfilled' ? admin : kiosk
  assert.equal(winner.status, 'fulfilled')
  assert.equal(loser.status, 'rejected')
  const rejection: unknown = loser.reason
  assert(rejection instanceof AuthError)
  assert.equal(rejection.code, 'MEMBERSHIP_SESSIONS_EXHAUSTED')
  assert.equal(winner.value.outcome, 'created')
  if (kiosk.status === 'fulfilled') assert.equal(kiosk.value.remainingSessions, 0)
  const winnerCheck = kiosk.status === 'fulfilled' ? kioskCheck : adminCheck
  const winnerKey = kiosk.status === 'fulfilled' ? kioskKey : adminKey
  assert.deepEqual(await winnerCheck(winnerKey), { ...winner.value, replayed: true })
  const saved = await database
    .prepare(
      'SELECT idempotency_key AS key FROM idempotency_requests WHERE idempotency_key IN (?,?)',
    )
    .bind(kioskKey, adminKey)
    .all<{ key: string }>()
  assert.deepEqual(saved.results, [{ key: winnerKey }])
  assert.equal(
    (
      await database
        .prepare('SELECT remaining_sessions AS remaining FROM membership_periods WHERE id=?')
        .bind(sessions.periodId)
        .first<{ remaining: number }>()
    )?.remaining,
    0,
  )
  const nextDate = '2026-10-08'
  const nextNow = `${nextDate}T00:00:00.000Z`
  await assert.rejects(
    () =>
      manual.checkIn(
        weekActor,
        dojoId,
        sessions.memberId,
        input,
        'typed-session-empty-next',
        nextDate,
        nextNow,
      ),
    (error: unknown) => error instanceof AuthError && error.code === 'MEMBERSHIP_EXPIRED',
  )
  const monthly = await attendanceFixture(database, actor)
  await database
    .prepare('UPDATE members SET phone=?,phone_last4=? WHERE id=?')
    .bind('01000004328', '4328', monthly.memberId)
    .run()
  await database
    .prepare(
      `UPDATE membership_periods SET start_date='2026-10-01',end_date='2026-10-31',
    weekly_attendance_days=3 WHERE id=?`,
    )
    .bind(monthly.periodId)
    .run()
  const productId = 'rouge-suwon-month-1'
  await database
    .prepare(
      `INSERT INTO membership_purchases
    (id,dojo_id,member_id,period_id,product_id,product_name_snapshot,duration_months_snapshot,
     sales_terms_snapshot_json,calculated_start_date,calculated_end_date,created_by_admin_id,purchased_at,created_at,weekly_attendance_days)
    VALUES(?,?,?,?,?,'가상 주3 상품',1,'{}','2026-10-01','2026-10-31',?,?,?,3)`,
    )
    .bind(
      crypto.randomUUID(),
      dojoId,
      monthly.memberId,
      monthly.periodId,
      productId,
      actor.adminId,
      '2026-10-01T00:00:00.000Z',
      '2026-10-01T00:00:00.000Z',
    )
    .run()
  for (const date of ['2026-10-05', '2026-10-06']) {
    await database
      .prepare(
        `INSERT INTO attendances
      (id,dojo_id,member_id,attendance_date,checked_in_at,source,created_by_admin_id,reason,created_at)
      VALUES(?,?,?,?,?,'admin',?,'구 출석 가상 자료',?)`,
      )
      .bind(
        crypto.randomUUID(),
        dojoId,
        monthly.memberId,
        date,
        `${date}T00:00:00.000Z`,
        actor.adminId,
        `${date}T00:00:00.000Z`,
      )
      .run()
  }
  await manual.checkIn(
    weekActor,
    dojoId,
    monthly.memberId,
    input,
    'typed-week-wednesday',
    today,
    ATTENDANCE_NOW,
  )
  await assert.rejects(
    () =>
      manual.checkIn(
        weekActor,
        dojoId,
        monthly.memberId,
        input,
        'typed-week-thursday',
        nextDate,
        nextNow,
      ),
    (error: unknown) => error instanceof AuthError && error.code === 'MEMBERSHIP_WEEKLY_LIMIT',
  )
  const environment = {
    DB: database,
    APP_ENV: 'test',
    TEST_TODAY: nextDate,
    AUTH_ENABLED: 'true',
    GOOGLE_CLIENT_ID: 'local-test',
    AUTH_ORIGIN: 'http://localhost:5173',
  }
  for (const { fixture, code, legacyCode } of [
    { fixture: sessions, code: 'MEMBERSHIP_EXPIRED', legacyCode: 'MEMBERSHIP_EXPIRED' },
    { fixture: monthly, code: 'MEMBERSHIP_WEEKLY_LIMIT', legacyCode: 'ATTENDANCE_CHANGED' },
  ]) {
    await database
      .prepare('UPDATE kiosk_selection_tokens SET expires_at=? WHERE token_hash=?')
      .bind(`${nextDate}T00:00:30.000Z`, fixture.tokenHash)
      .run()
    for (const supportsTerms of [false, true]) {
      const response = await kioskAttendanceResponse(
        new Request(`${environment.AUTH_ORIGIN}/api/kiosk/check-ins?branchId=${dojoId}`, {
          method: 'POST',
          headers: {
            Origin: environment.AUTH_ORIGIN,
            Cookie: `bjj_kiosk=${fixture.credential}`,
            'Content-Type': 'application/json',
            'Idempotency-Key': `typed-denied-${supportsTerms}`,
            ...(supportsTerms ? { [KIOSK_RECEIPT_TERMS_HEADER]: '1' } : {}),
          },
          body: JSON.stringify({ selectionToken: fixture.token }),
        }),
        environment,
        nextNow,
      )
      assert.equal(response.status, 409)
      const body = await response.json()
      assert(body && typeof body === 'object' && 'code' in body)
      assert.equal(body.code, supportsTerms ? code : legacyCode)
    }
    const denied = await database
      .prepare('SELECT id FROM attendances WHERE member_id=? AND attendance_date=?')
      .bind(fixture.memberId, nextDate)
      .first()
    assert.equal(denied, null)
  }
  const range = { startDate: '2026-10-05', endDate: '2026-10-07' }
  const filtered = await readAdminAttendanceMembers(
    database,
    actor,
    dojoId,
    range,
    '',
    true,
    today,
    ATTENDANCE_NOW,
    null,
    [productId],
  )
  assert(
    filtered.members.some((member) => member.memberId === monthly.memberId && member.count === 3),
  )
  assert(!filtered.members.some((member) => member.memberId === sessions.memberId))
  const detail = await readAdminAttendanceMemberRange(
    database,
    actor,
    dojoId,
    monthly.memberId,
    range,
    today,
    ATTENDANCE_NOW,
  )
  assert.equal(detail.entries.length, 3)
  assert.deepEqual(detail.entries[0].contract, {
    type: 'months',
    weeklyAttendanceDays: 3,
    attendedWeekDays: 3,
  })
  assert.equal(detail.entries[1].contract, undefined)
  const earlierDate = '2026-10-05'
  const originalPeriod = 'typed-product-filter-earlier-period'
  const sessionProductId = 'typed-product-filter-session-product'
  const setEarlierSnapshot = (restore: boolean) => {
    if (restore)
      return database
        .prepare(
          'UPDATE attendances SET contract_period_id=NULL,contract_product_id=NULL,contract_type=NULL,remaining_sessions_after=NULL WHERE dojo_id=? AND member_id=? AND attendance_date=?',
        )
        .bind(dojoId, monthly.memberId, earlierDate)
    return database
      .prepare(
        "UPDATE attendances SET contract_period_id=?,contract_product_id=?,contract_type='sessions',remaining_sessions_after=1 WHERE dojo_id=? AND member_id=? AND attendance_date=?",
      )
      .bind(originalPeriod, sessionProductId, dojoId, monthly.memberId, earlierDate)
  }
  await database.batch([
    database
      .prepare(
        "INSERT INTO membership_products (id,dojo_id,name,membership_type,weekly_attendance_days,total_sessions,created_at,updated_at) VALUES(?,?,?,'sessions',NULL,5,?,?)",
      )
      .bind(sessionProductId, dojoId, '가상 이전 횟수권', ATTENDANCE_NOW, ATTENDANCE_NOW),
    database
      .prepare(
        "INSERT INTO membership_periods (id,dojo_id,member_id,start_date,end_date,membership_type,weekly_attendance_days,remaining_sessions,created_at,updated_at) VALUES(?,?,?,?,?,'sessions',NULL,1,?,?)",
      )
      .bind(
        originalPeriod,
        dojoId,
        monthly.memberId,
        earlierDate,
        earlierDate,
        ATTENDANCE_NOW,
        ATTENDANCE_NOW,
      ),
    setEarlierSnapshot(false),
  ])
  try {
    const byProduct = (productIds: string[], startDate = range.startDate) =>
      readAdminAttendanceMembers(
        database,
        actor,
        dojoId,
        { ...range, startDate },
        '',
        true,
        today,
        ATTENDANCE_NOW,
        monthly.memberId,
        productIds,
      )
    for (const products of [[sessionProductId], [productId], [sessionProductId, productId], []]) {
      const result = await byProduct(products)
      const matching = result.members.filter((member) => member.memberId === monthly.memberId)
      assert.equal(matching.length, 1)
      assert.equal(matching[0].contract?.type, 'months')
      assert.equal(matching[0].count, 3)
      if (products.length === 1 && products[0] === sessionProductId)
        assert.deepEqual(
          result.members.map((member) => member.memberId),
          [monthly.memberId],
        )
    }
    const afterLastSession = await byProduct([sessionProductId], '2026-10-06')
    assert.equal(afterLastSession.members.length, 0)
    const snapshot = await readAdminAttendanceMemberRange(
      database,
      actor,
      dojoId,
      monthly.memberId,
      range,
      today,
      ATTENDANCE_NOW,
    )
    assert.deepEqual(
      snapshot.entries.map((entry) => entry.contract?.type),
      ['months', undefined, 'sessions'],
    )
  } finally {
    await database.batch([
      setEarlierSnapshot(true),
      database.prepare('DELETE FROM membership_periods WHERE id=?').bind(originalPeriod),
      database.prepare('DELETE FROM membership_products WHERE id=?').bind(sessionProductId),
    ])
  }
  console.log(
    '#341 출석 당시 상품·현재 유형·기간 전체 횟수·기간 경계·복수 선택·미기록 자료 대조 통과.',
  )
  await assert.rejects(
    () =>
      readAdminAttendanceMembers(
        database,
        actor,
        dojoId,
        range,
        '',
        true,
        today,
        ATTENDANCE_NOW,
        null,
        ['rouge-gwangju-month-1'],
      ),
    (error: unknown) => error instanceof AuthError && error.code === 'INVALID_ATTENDANCE_PRODUCT',
  )
  const future = await attendanceFixture(database, actor)
  await database
    .prepare('UPDATE members SET phone=?,phone_last4=? WHERE id=?')
    .bind('01000004327', '4327', future.memberId)
    .run()
  await database
    .prepare(
      `UPDATE membership_periods SET end_date='2026-10-16', membership_type='sessions',
    weekly_attendance_days=NULL,remaining_sessions=2,import_source='synthetic statement',
    import_total_sessions=1,import_initial_remaining_sessions=1 WHERE id=?`,
    )
    .bind(future.periodId)
    .run()
  await database
    .prepare(
      `INSERT INTO membership_purchases
    (id,dojo_id,member_id,period_id,product_id,product_name_snapshot,
     sales_terms_snapshot_json,calculated_start_date,calculated_end_date,created_by_admin_id,purchased_at,created_at,
     membership_type,weekly_attendance_days,total_sessions,initial_remaining_sessions)
    VALUES(?,?,?,?,?,'가상 미래 구간','{"version":"synthetic"}','2026-10-12','2026-10-16',?,?,?,'sessions',NULL,1,1)`,
    )
    .bind(
      crypto.randomUUID(),
      dojoId,
      future.memberId,
      future.periodId,
      productId,
      actor.adminId,
      ATTENDANCE_NOW,
      ATTENDANCE_NOW,
    )
    .run()
  const importedReceipt = await manual.checkIn(
    weekActor,
    dojoId,
    future.memberId,
    input,
    'typed-import-before-extension',
    today,
    ATTENDANCE_NOW,
  )
  const importedSnapshot = await database
    .prepare('SELECT contract_product_id AS productId FROM attendances WHERE id=?')
    .bind(importedReceipt.attendanceId)
    .first<{ productId: string | null }>()
  assert(importedSnapshot)
  assert.equal(importedSnapshot.productId, null)
  const nextMonday = '2026-10-12'
  await manual.checkIn(
    weekActor,
    dojoId,
    monthly.memberId,
    input,
    'typed-week-next-monday',
    nextMonday,
    `${nextMonday}T00:00:00.000Z`,
  )
  assert.deepEqual(membershipAttendanceWeek('2027-01-01'), {
    startDate: '2026-12-28',
    endDate: '2027-01-03',
  })
  console.log(
    '동일일 키오스크/관리자 마지막 1회 원자 차감과 과거 영수증, 구 행 합산·주 한도·다음 월요일, 구·신 기기 응답과 차단 시 미저장, 상품별 출석 집계 검증 통과.',
  )
  await verifyAdjustedAttendance(database, actor, 0, 'both')
  await verifyAdjustedAttendance(database, actor, 2, 'both')
  for (const target of [6, 26, 1] as const) {
    for (const path of ['kiosk', 'admin'] as const) {
      await verifyAdjustedAttendance(database, actor, target, path)
    }
  }
}

/** 관리자 잔여 정정 직후 두 인증 출석 경로가 같은 횟수권을 사용하는지 대조한다. */
async function verifyAdjustedAttendance(
  database: D1Database,
  actor: MemberActor,
  target: number,
  path: 'both' | 'kiosk' | 'admin',
) {
  const fixture = await attendanceFixture(database, actor)
  const dojoId = fixture.identity.branchId
  const origin = 'http://localhost:5173'
  const lastFour = String(5300 + target * 2 + (path === 'admin' ? 1 : 0))
  const keyPrefix = `adjust-attendance-${target}-${path}`
  await database.batch([
    database
      .prepare('UPDATE members SET phone=?,phone_last4=? WHERE id=?')
      .bind(`0100000${lastFour}`, lastFour, fixture.memberId),
    database
      .prepare(
        `UPDATE membership_periods SET membership_type='sessions',weekly_attendance_days=NULL,
          remaining_sessions=2,import_source='synthetic verified statement',
          import_total_sessions=4,import_initial_remaining_sessions=2 WHERE id=?`,
      )
      .bind(fixture.periodId),
  ])
  const environment = {
    DB: database,
    APP_ENV: 'test',
    TEST_TODAY: '2026-10-07',
    AUTH_ENABLED: 'true',
    GOOGLE_CLIENT_ID: 'local-test',
    AUTH_ORIGIN: origin,
  }
  const dependencies = { now: () => new Date(ATTENDANCE_NOW) }
  const memberUrl = `${origin}/api/admin/dojos/${dojoId}/members/${fixture.memberId}`
  const adminHeaders = {
    Cookie: `bjj_admin=${actor.credential}`,
    'X-CSRF-Token': await sessionCsrf(actor.credential),
  }
  const kioskHeaders = {
    Cookie: `bjj_kiosk=${fixture.credential}`,
    [KIOSK_RECEIPT_TERMS_HEADER]: '1',
  }
  const request = (url: string, headers: Record<string, string>, key: string, body: unknown) =>
    new Request(url, {
      method: 'POST',
      headers: {
        ...headers,
        Origin: origin,
        'Content-Type': 'application/json',
        'Idempotency-Key': key,
      },
      body: JSON.stringify(body),
    })
  const adjust = (remainingSessions: number, version: number) =>
    memberManagementResponse(
      request(
        `${memberUrl}/session-adjustments`,
        adminHeaders,
        `${keyPrefix}-remaining-${version}`,
        {
          memberVersion: version,
          periodId: fixture.periodId,
          periodVersion: version,
          remainingSessions,
          reason: '가상 잔여와 출석 확인',
        },
      ),
      environment,
      dependencies,
    )
  const read = () =>
    database
      .prepare(
        `SELECT p.remaining_sessions AS remaining, p.version,
          (SELECT count(*) FROM attendances a WHERE a.dojo_id = p.dojo_id AND a.member_id = p.member_id) AS attendances
        FROM membership_periods p WHERE p.id = ?`,
      )
      .bind(fixture.periodId)
      .first<{ remaining: number; version: number; attendances: number }>()
  const checkIn = async () => {
    const kioskUrl = (path: string) => `${origin}/api/kiosk/${path}?branchId=${dojoId}`
    const lookup = await kioskLookupResponse(
      request(kioskUrl('member-lookups'), kioskHeaders, `${keyPrefix}-lookup`, {
        lastFour,
      }),
      environment,
      ATTENDANCE_NOW,
    )
    assert.equal(lookup.status, 200)
    const candidates = parseKioskLookup(await lookup.json())
    assert.equal(candidates.candidates.length, 1)
    const [selected] = candidates.candidates
    assert(selected)
    if (target === 0) {
      const details = await kioskLookupResponse(
        request(kioskUrl('member-selections'), kioskHeaders, `${keyPrefix}-select`, {
          selectionToken: selected.selectionToken,
        }),
        environment,
        ATTENDANCE_NOW,
      )
      assert.equal(details.status, 200)
      const period = parseKioskSelection(await details.json())
      assert.equal(period.status, 'expired')
      assert.equal(period.endDate, '2026-10-07')
      assert.equal(period.remainingDays, 0)
    }
    const requests = []
    if (path !== 'admin')
      requests.push(
        kioskAttendanceResponse(
          request(kioskUrl('check-ins'), kioskHeaders, `${keyPrefix}-kiosk`, {
            selectionToken: selected.selectionToken,
          }),
          environment,
          ATTENDANCE_NOW,
        ),
      )
    if (path !== 'kiosk')
      requests.push(
        adminAttendanceResponse(
          request(`${memberUrl}/attendances`, adminHeaders, `${keyPrefix}-admin`, {
            reason: '가상 수동 출석',
          }),
          environment,
          dependencies,
        ),
      )
    return Promise.all(requests)
  }

  assert.equal((await adjust(target, 1)).status, 200)
  assert.deepEqual(await read(), { remaining: target, version: 2, attendances: 0 })
  if (target === 0) {
    for (const denied of await checkIn()) {
      assert.equal(denied.status, 409)
      const body: unknown = await denied.json()
      assert(isRecord(body))
      assert.equal(body.code, 'MEMBERSHIP_SESSIONS_EXHAUSTED')
    }
    assert.equal((await adjust(2, 2)).status, 409)
    assert.deepEqual(await read(), { remaining: 0, version: 2, attendances: 0 })
    return
  }
  const directory = await readAdminAttendanceMembers(
    database,
    actor,
    dojoId,
    { startDate: '2026-10-07', endDate: '2026-10-07' },
    '',
    true,
    '2026-10-07',
    ATTENDANCE_NOW,
    fixture.memberId,
  )
  assert(!directory.members.some((member) => member.memberId === fixture.memberId))
  const receipts = await checkIn()
  for (const receipt of receipts) assert.equal(receipt.status, 200)
  if (path === 'kiosk') {
    const receipt = parseKioskAttendance(await receipts[0].json())
    assert.equal(receipt.remainingSessions, target - 1)
    assert.equal(receipt.outcome, 'created')
  }
  if (path === 'admin') {
    const receipt = parseAttendanceReceipt(await receipts[0].json(), dojoId)
    assert.equal(receipt.outcome, 'created')
  }
  if (path === 'both') {
    const kioskReceipt = parseKioskAttendance(await receipts[0].json())
    const adminReceipt = parseAttendanceReceipt(await receipts[1].json(), dojoId)
    assert.equal(kioskReceipt.attendanceId, adminReceipt.attendanceId)
    assert.deepEqual([kioskReceipt.outcome, adminReceipt.outcome].sort(), [
      'already_checked_in',
      'created',
    ])
  }
  assert.deepEqual(await read(), { remaining: target - 1, version: 3, attendances: 1 })
  const attendedDirectory = await readAdminAttendanceMembers(
    database,
    actor,
    dojoId,
    { startDate: '2026-10-07', endDate: '2026-10-07' },
    '',
    true,
    '2026-10-07',
    ATTENDANCE_NOW,
    fixture.memberId,
  )
  assert.deepEqual(
    attendedDirectory.members.find((member) => member.memberId === fixture.memberId)?.contract,
    { type: 'sessions', remainingSessions: target - 1 },
  )
  console.log(`관리자 조정 ${target}→${target - 1}: ${path} 인증 출석·차감 검증 통과.`)
}
