import assert from 'node:assert/strict'
import type { D1Database } from '@cloudflare/workers-types'
import type { MemberActor } from '../workers/members/registration.ts'
import { AuthError, credentialHash, randomCredential } from '../workers/auth/http.ts'
import { requireDeviceIdentity } from '../workers/devices/access.ts'
import { requireAttendanceEligibility } from '../workers/attendance/eligibility.ts'
import { checkInKiosk, persistAttendance } from '../workers/attendance/store.ts'
import { kioskAttendanceResponse } from '../workers/attendance/router.ts'
import { parseKioskAttendance } from '../src/domain/kioskAttendance.ts'
export const ATTENDANCE_NOW = '2026-10-07T00:00:00.000Z'
/** 출석 검증마다 서로 다른 회원·기기와 해시 선택 토큰을 격리 D1에 준비한다. */
export async function attendanceFixture(database: D1Database, actor: MemberActor) {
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
      '01099119918',
      '9918',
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

/** 실제 D1에서 하루 한 건·최초 시각·과거 결과 확인·전체 롤백을 검사한다. */
export async function verifyAttendanceStorage(database: D1Database, actor: MemberActor) {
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
