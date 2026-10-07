import { createAdminAttendanceStore } from '../workers/attendance/admin-store.ts'
import { readAttendanceChanges } from '../workers/attendance/admin-queries.ts'
import { parseAttendanceChanges } from '../src/domain/adminAttendance.ts'
import assert from 'node:assert/strict'
import type { D1Database } from '@cloudflare/workers-types'
import type { MemberActor } from '../workers/members/registration.ts'
import { AuthError } from '../workers/auth/http.ts'
import { readAdminAttendance } from '../workers/attendance/admin-queries.ts'
import { parseAttendancePage } from '../src/domain/adminAttendance.ts'
import { checkInKiosk } from '../workers/attendance/store.ts'
import { attendanceFixture, ATTENDANCE_NOW } from './verify-kiosk-attendance.ts'

/** 날짜별·회원별 조회가 실제 저장 ID·한국 날짜·최초 시각을 공유하며 다른 지점 접근을 막는지 검사한다. */
export async function verifyAdminAttendanceQueries(database: D1Database, actor: MemberActor) {
  const fixture = await attendanceFixture(database, actor)
  const saved = await checkInKiosk(
    database,
    fixture.identity,
    fixture.token,
    'admin-query-kiosk-key',
    '2026-10-07',
    ATTENDANCE_NOW,
  )
  const member = await readAdminAttendance(
    database,
    actor,
    'rouge-suwon',
    fixture.memberId,
    null,
    1,
    '2026-10-07',
    ATTENDANCE_NOW,
  )
  const daily = await readAdminAttendance(
    database,
    actor,
    'rouge-suwon',
    null,
    '2026-10-07',
    1,
    '2026-10-07',
    ATTENDANCE_NOW,
  )
  assert.equal(member.entries[0].id, saved.attendanceId)
  assert.equal(member.entries[0].checkedInAt, saved.checkedInAt)
  assert.deepEqual(
    daily.entries.find((entry) => entry.id === saved.attendanceId),
    member.entries[0],
  )
  assert.deepEqual(parseAttendancePage(member, 'rouge-suwon', fixture.memberId, null, 1), member)
  assert.equal(
    (
      await readAdminAttendance(
        database,
        actor,
        'rouge-suwon',
        null,
        '2026-10-08',
        1,
        '2026-10-07',
        ATTENDANCE_NOW,
      )
    ).entries.length,
    0,
  )
  assert.equal(
    (
      await readAdminAttendance(
        database,
        actor,
        'rouge-suwon',
        fixture.memberId,
        null,
        2,
        '2026-10-07',
        ATTENDANCE_NOW,
      )
    ).entries.length,
    0,
  )
  await assert.rejects(
    () =>
      readAdminAttendance(
        database,
        { ...actor, version: actor.version + 1 },
        'rouge-suwon',
        null,
        '2026-10-07',
        1,
        '2026-10-07',
        ATTENDANCE_NOW,
      ),
    (error: unknown) => error instanceof AuthError && error.status === 403,
  )
  await assert.rejects(
    () =>
      readAdminAttendance(
        database,
        actor,
        'rouge-gwangju',
        fixture.memberId,
        null,
        1,
        '2026-10-07',
        ATTENDANCE_NOW,
      ),
    (error: unknown) => error instanceof AuthError && [403, 404].includes(error.status),
  )
  await database
    .prepare('UPDATE members SET withdrawn_at=? WHERE id=?')
    .bind(ATTENDANCE_NOW, fixture.memberId)
    .run()
  assert.equal(
    (
      await readAdminAttendance(
        database,
        actor,
        'rouge-suwon',
        fixture.memberId,
        null,
        1,
        '2026-10-07',
        ATTENDANCE_NOW,
      )
    ).entries[0].id,
    saved.attendanceId,
  )
}

/** 실제 D1에서 관리자 중복·정정 버전·감사 전후·재확인·원자적 롤백을 검사한다. */
export async function verifyAdminAttendanceWrites(database: D1Database, actor: MemberActor) {
  const store = createAdminAttendanceStore(database)
  const fixture = await attendanceFixture(database, actor)
  const today = '2026-10-07',
    now = '2026-10-07T00:10:00.000Z'
  const key = 'manual-attendance-first-key'
  const input = { reason: '태블릿 대체 수동 기록' }
  const first = await store.checkIn(
    actor,
    'rouge-suwon',
    fixture.memberId,
    input,
    key,
    today,
    ATTENDANCE_NOW,
  )
  assert.equal(first.outcome, 'created')
  assert.equal(first.version, 1)
  const repeated = await store.checkIn(
    actor,
    'rouge-suwon',
    fixture.memberId,
    input,
    key,
    today,
    now,
  )
  assert.deepEqual(repeated, { ...first, replayed: true })
  const duplicate = await store.checkIn(
    actor,
    'rouge-suwon',
    fixture.memberId,
    { reason: '새 요청' },
    'manual-attendance-duplicate',
    today,
    now,
  )
  assert.equal(duplicate.attendanceId, first.attendanceId)
  assert.equal(duplicate.checkedInAt, first.checkedInAt)
  assert.equal(duplicate.outcome, 'already_checked_in')
  const correction = {
    version: 1,
    checkedInAt: '2026-10-07T00:05:00.000Z',
    reason: '시각 오기 정정',
  }
  const corrected = await store.correct(
    actor,
    'rouge-suwon',
    fixture.memberId,
    first.attendanceId,
    correction,
    'manual-correction-first-key',
    now,
  )
  assert.equal(corrected.version, 2)
  assert.equal(corrected.attendanceId, first.attendanceId)
  assert.equal(corrected.attendanceDate, today)
  assert.equal(corrected.checkedInAt, correction.checkedInAt)
  assert.equal(corrected.outcome, 'corrected')
  assert.deepEqual(
    await store.correct(
      actor,
      'rouge-suwon',
      fixture.memberId,
      first.attendanceId,
      correction,
      'manual-correction-first-key',
      now,
    ),
    { ...corrected, replayed: true },
  )
  await assert.rejects(
    () =>
      store.correct(
        actor,
        'rouge-suwon',
        fixture.memberId,
        first.attendanceId,
        correction,
        'manual-stale-correction-key',
        now,
      ),
    (error: unknown) => error instanceof AuthError && error.status === 409,
  )
  await assert.rejects(
    () =>
      store.correct(
        actor,
        'rouge-suwon',
        fixture.memberId,
        first.attendanceId,
        { ...correction, version: 2, checkedInAt: '2026-10-06T00:00:00.000Z' },
        'manual-wrong-day-key',
        now,
      ),
    (error: unknown) => error instanceof AuthError && error.status === 409,
  )
  await assert.rejects(
    () =>
      store.checkIn(
        actor,
        'rouge-suwon',
        fixture.memberId,
        { reason: ' ' },
        'manual-empty-reason-key',
        today,
        now,
      ),
    RangeError,
  )
  await assert.rejects(
    () =>
      store.checkIn(
        actor,
        'rouge-suwon',
        fixture.memberId,
        { reason: '다른 본문' },
        key,
        today,
        now,
      ),
    (error: unknown) => error instanceof AuthError && error.status === 409,
  )
  const changes = await readAttendanceChanges(
    database,
    actor,
    'rouge-suwon',
    fixture.memberId,
    1,
    today,
    now,
  )
  const parsed = parseAttendanceChanges(changes, 'rouge-suwon', fixture.memberId, 1)
  assert.equal(parsed.entries.length, 2)
  const changed = parsed.entries.find((entry) => entry.operation === 'attendance.corrected')
  assert(changed)
  assert.equal(changed.recordedById, actor.adminId)
  assert.equal(changed.reason, correction.reason)
  assert.equal(JSON.parse(changed.beforeJson ?? '{}').checkedInAt, first.checkedInAt)
  assert.equal(JSON.parse(changed.afterJson).checkedInAt, correction.checkedInAt)
  assert.deepEqual(
    await store.checkIn(actor, 'rouge-suwon', fixture.memberId, input, key, today, now),
    { ...first, replayed: true },
  )
  await database
    .prepare("UPDATE membership_periods SET status='refunded' WHERE id=?")
    .bind(fixture.periodId)
    .run()
  await assert.rejects(
    () =>
      store.checkIn(
        actor,
        'rouge-suwon',
        fixture.memberId,
        input,
        'manual-refunded-new-key',
        today,
        now,
      ),
    (error: unknown) => error instanceof AuthError && error.code === 'MEMBERSHIP_REFUNDED',
  )
  assert.deepEqual(
    await store.checkIn(actor, 'rouge-suwon', fixture.memberId, input, key, today, now),
    { ...first, replayed: true },
  )
  await database
    .prepare('UPDATE members SET withdrawn_at=? WHERE id=?')
    .bind(ATTENDANCE_NOW, fixture.memberId)
    .run()
  const rolling = await attendanceFixture(database, actor)
  await database
    .prepare(
      `CREATE TRIGGER reject_admin_attendance_audit BEFORE INSERT ON audit_logs WHEN NEW.member_id='${rolling.memberId}' AND NEW.operation='attendance.created' BEGIN SELECT RAISE(ABORT,'synthetic admin audit failure'); END`,
    )
    .run()
  await assert.rejects(() =>
    store.checkIn(
      actor,
      'rouge-suwon',
      rolling.memberId,
      input,
      'manual-rollback-first-key',
      today,
      now,
    ),
  )
  assert.equal(
    (
      await database
        .prepare('SELECT count(*) AS total FROM attendances WHERE member_id=?')
        .bind(rolling.memberId)
        .first<{ total: number }>()
    )?.total,
    0,
  )
  assert.equal(
    (
      await database
        .prepare(
          'SELECT count(*) AS total FROM idempotency_requests WHERE requester_admin_id=? AND idempotency_key=?',
        )
        .bind(actor.adminId, 'manual-rollback-first-key')
        .first<{ total: number }>()
    )?.total,
    0,
  )
  await database.prepare('DROP TRIGGER reject_admin_attendance_audit').run()
  const recovered = await store.checkIn(
    actor,
    'rouge-suwon',
    rolling.memberId,
    input,
    'manual-rollback-first-key',
    today,
    now,
  )
  await database
    .prepare(
      `CREATE TRIGGER reject_admin_correction_audit BEFORE INSERT ON audit_logs WHEN NEW.member_id='${rolling.memberId}' AND NEW.operation='attendance.corrected' BEGIN SELECT RAISE(ABORT,'synthetic correction audit failure'); END`,
    )
    .run()
  await assert.rejects(() =>
    store.correct(
      actor,
      'rouge-suwon',
      rolling.memberId,
      recovered.attendanceId,
      correction,
      'manual-correction-rollback',
      now,
    ),
  )
  const unchanged = await readAdminAttendance(
    database,
    actor,
    'rouge-suwon',
    rolling.memberId,
    null,
    1,
    today,
    now,
  )
  assert.equal(unchanged.entries[0].version, 1)
  assert.equal(unchanged.entries[0].checkedInAt, recovered.checkedInAt)
  await database.prepare('DROP TRIGGER reject_admin_correction_audit').run()
  await database
    .prepare('UPDATE members SET withdrawn_at=? WHERE id=?')
    .bind(ATTENDANCE_NOW, rolling.memberId)
    .run()
  console.log(
    '관리자 출석 사유·하루 한 건·최초 ID/시각·명시적 정정 버전·감사 전후·본문 충돌·환불 후 과거 결과·SQL 전체 롤백 검증 통과.',
  )
}
