import { adminAttendanceResponse } from '../workers/attendance/admin-router.ts'
import { createAdminAccountStore } from '../workers/auth/accounts.ts'
import { createAdminManagementStore } from '../workers/auth/management.ts'
import { createAdminSessionStore } from '../workers/auth/sessions.ts'
import { sessionCsrf } from '../workers/auth/access.ts'
import {
  createAdminAttendanceStore,
  persistAdminAttendance,
  adminAttendanceMemberCondition,
} from '../workers/attendance/admin-store.ts'
import { readAttendanceChanges } from '../workers/attendance/admin-queries.ts'
import { parseAttendanceChanges, parseAttendanceReceipt } from '../src/domain/adminAttendance.ts'
import assert from 'node:assert/strict'
import type {
  D1Database,
  D1PreparedStatement,
  D1SessionConstraint,
} from '@cloudflare/workers-types'
import type { MemberActor } from '../workers/members/registration.ts'
import { AuthError, isRecord } from '../workers/auth/http.ts'
import { readAdminAttendance } from '../workers/attendance/admin-queries.ts'
import { parseAttendanceList } from '../src/domain/adminAttendance.ts'
import { checkInKiosk } from '../workers/attendance/store.ts'
import { createMemberChangeStore } from '../workers/members/changes.ts'
import { readDatabaseSnapshot } from './database/local-backup.ts'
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
    '2026-10-07',
    ATTENDANCE_NOW,
  )
  const daily = await readAdminAttendance(
    database,
    actor,
    'rouge-suwon',
    null,
    '2026-10-07',
    '2026-10-07',
    ATTENDANCE_NOW,
  )
  assert.equal(member.entries[0].id, saved.attendanceId)
  assert.equal(member.entries[0].checkedInAt, saved.checkedInAt)
  assert.deepEqual(
    daily.entries.find((entry) => entry.id === saved.attendanceId),
    member.entries[0],
  )
  assert.deepEqual(parseAttendanceList(member, 'rouge-suwon', fixture.memberId, null), member)
  assert.equal(
    (
      await readAdminAttendance(
        database,
        actor,
        'rouge-suwon',
        null,
        '2026-10-08',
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
  const changes = await readAttendanceChanges(database, actor, 'rouge-suwon', fixture.memberId, now)
  const parsed = parseAttendanceChanges(changes, 'rouge-suwon', fixture.memberId)
  assert.equal(parsed.entries.length, 2)
  const changed = parsed.entries.find((entry) => entry.operation === 'attendance.corrected')
  assert(changed)
  assert.equal(changed.recordedById, actor.adminId)
  assert.equal(changed.reason, correction.reason)
  const beforeCorrection = JSON.parse(changed.beforeJson ?? '{}')
  const afterCorrection = JSON.parse(changed.afterJson)
  const snapshotKeys = [
    'attendanceDate',
    'checkedInAt',
    'id',
    'memberId',
    'reason',
    'source',
    'version',
  ]
  assert.deepEqual(Object.keys(beforeCorrection).sort(), snapshotKeys)
  assert.deepEqual(Object.keys(afterCorrection).sort(), snapshotKeys)
  assert.equal(beforeCorrection.checkedInAt, first.checkedInAt)
  assert.equal(afterCorrection.checkedInAt, correction.checkedInAt)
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
  const refreshed = await createAdminSessionStore(database).issue(
    actor.adminId,
    '2026-10-07T14:00:00.000Z',
  )
  assert.deepEqual(
    await store.checkIn(
      { ...actor, credential: refreshed.credential },
      'rouge-suwon',
      fixture.memberId,
      input,
      key,
      '2026-10-08',
      '2026-10-07T15:00:00.000Z',
    ),
    { ...first, replayed: true },
  )
  // 환불은 탈퇴가 아니므로 과거 출석의 시각 정정은 계속 허용한다.
  const refundedCorrection = {
    version: corrected.version,
    checkedInAt: '2026-10-07T00:06:00.000Z',
    reason: '환불 회원 과거 출석 정정',
  }
  const refundedReceipt = await store.correct(
    actor,
    'rouge-suwon',
    fixture.memberId,
    first.attendanceId,
    refundedCorrection,
    'manual-refunded-correction-key',
    now,
  )
  assert.equal(refundedReceipt.version, corrected.version + 1)
  assert.equal(refundedReceipt.attendanceDate, today)
  const member = await database
    .prepare('SELECT version FROM members WHERE dojo_id=? AND id=?')
    .bind('rouge-suwon', fixture.memberId)
    .first<{ version: number }>()
  assert(member)
  await createMemberChangeStore(database).withdraw(
    actor,
    'rouge-suwon',
    fixture.memberId,
    { version: member.version },
    'manual-correction-withdraw-key',
    now,
  )
  const withdrawnSnapshot = await readDatabaseSnapshot(database)
  assert.deepEqual(
    await store.correct(
      actor,
      'rouge-suwon',
      fixture.memberId,
      first.attendanceId,
      refundedCorrection,
      'manual-refunded-correction-key',
      now,
    ),
    { ...refundedReceipt, replayed: true },
  )
  assert.equal(
    (await readAdminAttendance(database, actor, 'rouge-suwon', fixture.memberId, null, today, now))
      .entries[0].id,
    first.attendanceId,
  )
  await assert.rejects(
    () =>
      store.correct(
        actor,
        'rouge-suwon',
        fixture.memberId,
        first.attendanceId,
        {
          version: refundedReceipt.version,
          checkedInAt: '2026-10-07T00:07:00.000Z',
          reason: '탈퇴 후 정정',
        },
        'manual-withdrawn-correction-key',
        now,
      ),
    (error: unknown) =>
      error instanceof AuthError &&
      error.code === 'ATTENDANCE_MEMBER_WITHDRAWN' &&
      error.status === 404,
  )
  await assert.rejects(
    () =>
      store.correct(
        { ...actor, version: actor.version + 1 },
        'rouge-suwon',
        fixture.memberId,
        first.attendanceId,
        refundedCorrection,
        'manual-refunded-correction-key',
        now,
      ),
    (error: unknown) => error instanceof AuthError && error.status === 403,
  )
  await assert.rejects(
    () =>
      store.correct(
        actor,
        'rouge-suwon',
        fixture.memberId,
        first.attendanceId,
        { ...refundedCorrection, reason: '다른 본문' },
        'manual-refunded-correction-key',
        now,
      ),
    (error: unknown) => error instanceof AuthError && error.code === 'CONFLICT',
  )
  assert.deepEqual(await readDatabaseSnapshot(database), withdrawnSnapshot)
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

/** 관리자·기기 경합 및 저장 직전 변경을 검사하여 출석/감사의 누락과 중복을 막는다. */
export async function verifyAdminAttendanceBoundaries(database: D1Database, actor: MemberActor) {
  const dojo = 'rouge-suwon',
    today = '2026-10-07',
    now = '2026-10-07T00:10:00.000Z'
  const store = createAdminAttendanceStore(database),
    input = { reason: '경계 검증' }
  const fixture = await attendanceFixture(database, actor)
  const [manual, kiosk] = await Promise.all([
    store.checkIn(
      actor,
      dojo,
      fixture.memberId,
      input,
      'manual-kiosk-racing-key',
      today,
      ATTENDANCE_NOW,
    ),
    checkInKiosk(
      database,
      fixture.identity,
      fixture.token,
      'kiosk-manual-racing-key',
      today,
      ATTENDANCE_NOW,
    ),
  ])
  assert.equal(manual.attendanceId, kiosk.attendanceId)
  assert.equal([manual, kiosk].filter((receipt) => receipt.outcome === 'created').length, 1)
  const corrections = await Promise.allSettled(
    [1, 2].map((index) =>
      store.correct(
        actor,
        dojo,
        fixture.memberId,
        manual.attendanceId,
        {
          version: 1,
          checkedInAt: `2026-10-07T00:0${index}:00.000Z`,
          reason: `동시 정정 ${index}`,
        },
        `manual-racing-correction-${index}`,
        now,
      ),
    ),
  )
  assert.equal(corrections.filter((result) => result.status === 'fulfilled').length, 1)
  const rejected = corrections.find((result) => result.status === 'rejected')
  assert(
    rejected?.status === 'rejected' &&
      rejected.reason instanceof AuthError &&
      rejected.reason.status === 409,
  )
  const current = (
    await readAdminAttendance(database, actor, dojo, fixture.memberId, null, today, now)
  ).entries[0]
  const [corrected, duplicate] = await Promise.all([
    store.correct(
      actor,
      dojo,
      fixture.memberId,
      current.id,
      { version: 2, checkedInAt: '2026-10-07T00:03:00.000Z', reason: '태블릿 동시 정정' },
      'manual-kiosk-correction-key',
      now,
    ),
    checkInKiosk(
      database,
      fixture.identity,
      fixture.token,
      'kiosk-correction-racing-key',
      today,
      ATTENDANCE_NOW,
    ),
  ])
  assert.equal(corrected.version, 3)
  assert.equal(duplicate.attendanceId, current.id)
  const audit = await readAttendanceChanges(database, actor, dojo, fixture.memberId, now)
  assert.equal(audit.entries.filter((entry) => entry.operation === 'attendance.created').length, 1)
  assert.equal(
    audit.entries.filter((entry) => entry.operation === 'attendance.corrected').length,
    2,
  )
  parseAttendanceChanges(audit, dojo, fixture.memberId)
  assert.equal(
    (
      await database
        .prepare('SELECT count(*) AS total FROM attendances WHERE member_id=?')
        .bind(fixture.memberId)
        .first<{ total: number }>()
    )?.total,
    1,
  )
  await assert.rejects(
    () =>
      store.checkIn(
        { ...actor, version: actor.version + 1 },
        dojo,
        fixture.memberId,
        input,
        'manual-kiosk-racing-key',
        today,
        now,
      ),
    (error: unknown) => error instanceof AuthError && error.status === 403,
  )
  await assert.rejects(
    () =>
      store.correct(
        actor,
        'rouge-gwangju',
        fixture.memberId,
        current.id,
        { version: 3, checkedInAt: current.checkedInAt, reason: '지점 위조' },
        'manual-wrong-dojo-key',
        now,
      ),
    (error: unknown) => error instanceof AuthError && [403, 404].includes(error.status),
  )
  await database
    .prepare('UPDATE members SET withdrawn_at=? WHERE id=?')
    .bind(ATTENDANCE_NOW, fixture.memberId)
    .run()
  // 조회가 끝난 뒤 실제 탈퇴가 먼저 커밋된 상태로 정정 예약 batch를 실행한다.
  const withdrawing = await attendanceFixture(database, actor)
  const beforeWithdrawal = await store.checkIn(
    actor,
    dojo,
    withdrawing.memberId,
    input,
    'manual-withdraw-race-check-in',
    today,
    now,
  )
  let batchIntercepted = false
  let committedSnapshot: Awaited<ReturnType<typeof readDatabaseSnapshot>> | undefined
  const concurrentDatabase = new Proxy(database, {
    get(target, property, receiver) {
      if (property !== 'withSession') return Reflect.get(target, property, receiver)
      return (constraint: D1SessionConstraint) => {
        const session = target.withSession(constraint)
        return new Proxy(session, {
          get(session, property, receiver) {
            if (property !== 'batch') return Reflect.get(session, property, receiver)
            return async (statements: D1PreparedStatement[]) => {
              if (statements.length > 2) {
                assert.equal(batchIntercepted, false)
                batchIntercepted = true
                const member = await database
                  .prepare('SELECT version FROM members WHERE dojo_id=? AND id=?')
                  .bind(dojo, withdrawing.memberId)
                  .first<{ version: number }>()
                assert(member)
                await createMemberChangeStore(database).withdraw(
                  actor,
                  dojo,
                  withdrawing.memberId,
                  { version: member.version },
                  'manual-withdraw-race-member-key',
                  now,
                )
                committedSnapshot = await readDatabaseSnapshot(database)
              }
              return session.batch(statements)
            }
          },
        })
      }
    },
  })
  await assert.rejects(
    () =>
      createAdminAttendanceStore(concurrentDatabase).correct(
        actor,
        dojo,
        withdrawing.memberId,
        beforeWithdrawal.attendanceId,
        {
          version: beforeWithdrawal.version,
          checkedInAt: '2026-10-07T00:01:00.000Z',
          reason: '탈퇴 경합 정정',
        },
        'manual-withdraw-race-correction',
        now,
      ),
    (error: unknown) =>
      error instanceof AuthError &&
      error.code === 'ATTENDANCE_MEMBER_WITHDRAWN' &&
      error.status === 409,
  )
  assert(batchIntercepted && committedSnapshot)
  assert.deepEqual(await readDatabaseSnapshot(database), committedSnapshot)
  const sameKey = await attendanceFixture(database, actor)
  const receipts = await Promise.all(
    Array.from({ length: 4 }, () =>
      store.checkIn(
        actor,
        dojo,
        sameKey.memberId,
        input,
        'manual-same-key-race',
        today,
        ATTENDANCE_NOW,
      ),
    ),
  )
  assert.equal(new Set(receipts.map((receipt) => receipt.attendanceId)).size, 1)
  assert.equal(receipts.filter((receipt) => !receipt.replayed).length, 1)
  const differentBodies = await Promise.allSettled(
    [1, 2].map((index) =>
      store.checkIn(
        actor,
        dojo,
        sameKey.memberId,
        { reason: `다른 본문 ${index}` },
        'manual-conflicting-body-race',
        today,
        ATTENDANCE_NOW,
      ),
    ),
  )
  assert.equal(differentBodies.filter((result) => result.status === 'fulfilled').length, 1)
  assert.equal(
    differentBodies.filter(
      (result) =>
        result.status === 'rejected' &&
        result.reason instanceof AuthError &&
        result.reason.status === 409,
    ).length,
    1,
  )
  assert.equal(
    (await readAttendanceChanges(database, actor, dojo, sameKey.memberId, now)).entries.length,
    1,
  )
  await database
    .prepare('UPDATE members SET withdrawn_at=? WHERE id=?')
    .bind(ATTENDANCE_NOW, sameKey.memberId)
    .run()
  const blocked = await attendanceFixture(database, actor)
  for (const [date, code] of [
    ['2026-10-06', 'MEMBERSHIP_NOT_STARTED'],
    ['2026-10-08', 'MEMBERSHIP_EXPIRED'],
  ]) {
    await assert.rejects(
      () =>
        store.checkIn(
          actor,
          dojo,
          blocked.memberId,
          input,
          `manual-blocked-date-${date}`,
          date,
          ATTENDANCE_NOW,
        ),
      (error: unknown) => error instanceof AuthError && error.code === code,
    )
  }
  const pauseId = crypto.randomUUID()
  await database
    .prepare(
      `INSERT INTO membership_pauses(id,dojo_id,member_id,period_id,requested_start_date,requested_end_date,actual_start_date,actual_end_date,granted_days,created_by_admin_id,created_at)
    VALUES(?,?,?,?,'2026-10-06','2026-10-07','2026-10-06','2026-10-07',2,?,?)`,
    )
    .bind(pauseId, dojo, blocked.memberId, blocked.periodId, actor.adminId, ATTENDANCE_NOW)
    .run()
  await assert.rejects(
    () =>
      store.checkIn(
        actor,
        dojo,
        blocked.memberId,
        input,
        'manual-paused-new-key',
        today,
        ATTENDANCE_NOW,
      ),
    (error: unknown) => error instanceof AuthError && error.code === 'MEMBERSHIP_PAUSED',
  )
  await database
    .prepare(
      "UPDATE membership_periods SET start_date='2026-10-01',end_date='2026-11-01',version=version+1 WHERE id=?",
    )
    .bind(blocked.periodId)
    .run()
  await assert.rejects(
    () =>
      store.checkIn(
        actor,
        dojo,
        blocked.memberId,
        { reason: '기간을 조정해도 예외 없음' },
        'manual-adjusted-pause-key',
        today,
        ATTENDANCE_NOW,
      ),
    (error: unknown) => error instanceof AuthError && error.code === 'MEMBERSHIP_PAUSED',
  )
  await database
    .prepare(
      "UPDATE membership_pauses SET status='returned',actual_end_date='2026-10-06',recovered_days=1 WHERE id=?",
    )
    .bind(pauseId)
    .run()
  const returned = await store.checkIn(
    actor,
    dojo,
    blocked.memberId,
    input,
    'manual-return-day-key',
    today,
    ATTENDANCE_NOW,
  )
  assert.equal(returned.outcome, 'created')
  await database
    .prepare(
      "UPDATE membership_pauses SET status='cancelled',actual_start_date=NULL,actual_end_date=NULL,recovered_days=2 WHERE id=?",
    )
    .bind(pauseId)
    .run()
  assert.equal(
    (
      await store.checkIn(
        actor,
        dojo,
        blocked.memberId,
        input,
        'manual-cancelled-pause-key',
        today,
        now,
      )
    ).outcome,
    'already_checked_in',
  )
  await database
    .prepare(
      "UPDATE membership_periods SET status='refunded',start_date='2026-10-01',end_date='2026-12-01',version=version+1 WHERE id=?",
    )
    .bind(blocked.periodId)
    .run()
  await assert.rejects(
    () =>
      store.checkIn(
        actor,
        dojo,
        blocked.memberId,
        input,
        'manual-date-change-refund-key',
        today,
        now,
      ),
    (error: unknown) => error instanceof AuthError && error.code === 'MEMBERSHIP_REFUNDED',
  )
  assert.equal(
    (await store.checkIn(actor, dojo, blocked.memberId, input, 'manual-return-day-key', today, now))
      .replayed,
    true,
  )
  await database
    .prepare('UPDATE members SET withdrawn_at=? WHERE id=?')
    .bind(ATTENDANCE_NOW, blocked.memberId)
    .run()

  // 의도적으로 조회 뒤 상태를 바꾸어 실제 예약 SQL의 모든 조건을 직접 검증한다.
  const stale = await attendanceFixture(database, actor)
  const condition = adminAttendanceMemberCondition(
    dojo,
    stale.memberId,
    1,
    stale.periodId,
    1,
    today,
  )
  await database
    .prepare("UPDATE membership_periods SET status='refunded' WHERE id=?")
    .bind(stale.periodId)
    .run()
  await assert.rejects(
    () =>
      persistAdminAttendance(
        database,
        actor,
        dojo,
        stale.memberId,
        'manual-stale-refund-key',
        'synthetic-hash',
        input.reason,
        today,
        ATTENDANCE_NOW,
        condition,
      ),
    (error: unknown) => error instanceof AuthError && error.status === 409,
  )
  assert.equal(
    (await readAdminAttendance(database, actor, dojo, stale.memberId, null, today, now)).entries
      .length,
    0,
  )
  assert.equal(
    (await readAttendanceChanges(database, actor, dojo, stale.memberId, now)).entries.length,
    0,
  )
  await database
    .prepare("UPDATE membership_periods SET status='active',version=version+1 WHERE id=?")
    .bind(stale.periodId)
    .run()
  await assert.rejects(
    () =>
      persistAdminAttendance(
        database,
        actor,
        dojo,
        stale.memberId,
        'manual-stale-version-key',
        'synthetic-hash',
        input.reason,
        today,
        ATTENDANCE_NOW,
        condition,
      ),
    (error: unknown) => error instanceof AuthError && error.status === 409,
  )
  await database
    .prepare('UPDATE members SET withdrawn_at=? WHERE id=?')
    .bind(ATTENDANCE_NOW, stale.memberId)
    .run()
  const transitions: {
    name: string
    change: (memberId: string, periodId: string) => Promise<unknown>
  }[] = [
    {
      name: 'pause',
      change: (memberId, periodId) =>
        database
          .prepare(
            `INSERT INTO membership_pauses(id,dojo_id,member_id,period_id,requested_start_date,requested_end_date,actual_start_date,actual_end_date,granted_days,created_by_admin_id,created_at) VALUES(?,?,?,?,'2026-10-07','2026-10-07','2026-10-07','2026-10-07',1,?,?)`,
          )
          .bind(crypto.randomUUID(), dojo, memberId, periodId, actor.adminId, ATTENDANCE_NOW)
          .run(),
    },
    {
      name: 'start',
      change: (_memberId, periodId) =>
        database
          .prepare(
            "UPDATE membership_periods SET start_date='2026-10-08',end_date='2026-10-08' WHERE id=?",
          )
          .bind(periodId)
          .run(),
    },
    {
      name: 'end',
      change: (_memberId, periodId) =>
        database
          .prepare(
            "UPDATE membership_periods SET start_date='2026-10-06',end_date='2026-10-06' WHERE id=?",
          )
          .bind(periodId)
          .run(),
    },
    {
      name: 'member-version',
      change: (memberId) =>
        database.prepare('UPDATE members SET version=version+1 WHERE id=?').bind(memberId).run(),
    },
    {
      name: 'withdrawn',
      change: (memberId) =>
        database
          .prepare('UPDATE members SET withdrawn_at=? WHERE id=?')
          .bind(ATTENDANCE_NOW, memberId)
          .run(),
    },
    {
      name: 'no-period',
      change: (memberId) =>
        database
          .prepare('UPDATE members SET current_period_id=NULL WHERE id=?')
          .bind(memberId)
          .run(),
    },
  ]
  for (const transition of transitions) {
    const changed = await attendanceFixture(database, actor)
    await transition.change(changed.memberId, changed.periodId)
    await assert.rejects(
      () =>
        persistAdminAttendance(
          database,
          actor,
          dojo,
          changed.memberId,
          `manual-stale-${transition.name}-key`,
          'synthetic-hash',
          input.reason,
          today,
          ATTENDANCE_NOW,
          adminAttendanceMemberCondition(dojo, changed.memberId, 1, changed.periodId, 1, today),
        ),
      (error: unknown) => error instanceof AuthError && error.status === 409,
    )
    assert.equal(
      (await readAdminAttendance(database, actor, dojo, changed.memberId, null, today, now)).entries
        .length,
      0,
    )
    assert.equal(
      (await readAttendanceChanges(database, actor, dojo, changed.memberId, now)).entries.length,
      0,
    )
    assert.equal(
      (
        await database
          .prepare('SELECT count(*) AS total FROM idempotency_requests WHERE idempotency_key=?')
          .bind(`manual-stale-${transition.name}-key`)
          .first<{ total: number }>()
      )?.total,
      0,
    )
    await database
      .prepare('UPDATE members SET withdrawn_at=? WHERE id=?')
      .bind(ATTENDANCE_NOW, changed.memberId)
      .run()
  }
  console.log(
    '관리자/기기 동시 생성·정정/기기·동시 정정·같은 키/본문 충돌·지점/권한·만료/시작 전·실제 휴회/복귀/취소·기간 조정과 환불 중지·저장 직전 상태 검증 통과.',
  )
}

/** 현재 지점 권한 해제·세션 만료·Origin/CSRF·잘못된 HTTP 입력을 실제 인증 저장소로 검사한다. */
export async function verifyAdminAttendanceHttp(database: D1Database, rootActor: MemberActor) {
  const dojo = 'rouge-suwon',
    today = '2026-10-07',
    origin = 'http://localhost:5173'
  const approvalId = await createAdminAccountStore(database).requestApproval(
    {
      sub: 'synthetic-attendance-branch-admin',
      email: 'attendance-branch@example.test',
      name: '출석 검증 관리자',
    },
    ATTENDANCE_NOW,
  )
  const approved = await createAdminManagementStore(database).approve(
    rootActor,
    { requestId: approvalId, role: 'branch_admin', dojoIds: [dojo] },
    ATTENDANCE_NOW,
  )
  const issued = await createAdminSessionStore(database).issue(approved.id, ATTENDANCE_NOW)
  const actor = { adminId: approved.id, version: approved.version, credential: issued.credential }
  const fixture = await attendanceFixture(database, rootActor)
  const environment = {
    APP_ENV: 'test',
    TEST_TODAY: today,
    AUTH_ENABLED: 'true',
    AUTH_ORIGIN: origin,
    GOOGLE_CLIENT_ID: 'synthetic-local-client',
    DB: database,
  }
  const dependencies = { now: () => new Date(ATTENDANCE_NOW) }
  const headers = {
    Origin: origin,
    Cookie: `bjj_admin=${actor.credential}`,
    'X-Bjj-Request': '1',
    'X-Bjj-Admin-Version': String(actor.version),
    'X-CSRF-Token': await sessionCsrf(actor.credential),
    'Content-Type': 'application/json',
    'Idempotency-Key': 'manual-http-first-key',
  }
  const path = `/api/admin/dojos/${dojo}/members/${fixture.memberId}/attendances`
  const invoke = (
    suffix = '',
    method = 'GET',
    extraHeaders: Record<string, string> = {},
    body?: unknown,
  ) =>
    adminAttendanceResponse(
      new Request(`${origin}${path}${suffix}`, {
        method,
        headers: { ...headers, ...extraHeaders },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      }),
      environment,
      dependencies,
    )
  assert.equal((await invoke('', 'DELETE')).status, 405)
  assert.equal((await invoke('', 'POST', {}, { reason: ' ' })).status, 400)
  assert.equal((await invoke('?date=2026-10-06', 'POST', {}, { reason: '날짜 입력' })).status, 400)
  assert.equal(
    (await invoke('', 'POST', { Origin: 'http://invalid.example' }, { reason: '기록' })).status,
    403,
  )
  assert.equal(
    (await invoke('', 'POST', { 'X-CSRF-Token': 'wrong' }, { reason: '기록' })).status,
    403,
  )
  assert.equal((await invoke('?page=1', 'GET', { Cookie: '' })).status, 401)
  assert.equal((await invoke('?page=1&page=2')).status, 400)
  assert.equal((await invoke('?date=2026-10-07')).status, 400)
  const response = await invoke('', 'POST', {}, { reason: 'HTTP 수동 출석' })
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('Cache-Control'), 'no-store')
  const receipt = parseAttendanceReceipt(await response.json(), dojo)
  assert.equal(receipt.outcome, 'created')
  const memberResponse = await invoke('?page=1')
  assert.equal(memberResponse.status, 200)
  const full = parseAttendanceList(await memberResponse.json(), dojo, fixture.memberId, null)
  assert.equal(full.entries[0].id, receipt.attendanceId)
  for (const page of [2, 10000]) {
    const legacy = await invoke(`?page=${page}`)
    assert.equal(legacy.status, 200)
    assert.deepEqual(parseAttendanceList(await legacy.json(), dojo, fixture.memberId, null), full)
  }
  const wrongDojo = new Request(
    `${origin}/api/admin/dojos/rouge-gwangju/members/${fixture.memberId}/attendances`,
    { method: 'POST', headers, body: JSON.stringify({ reason: '다른 지점' }) },
  )
  assert.equal((await adminAttendanceResponse(wrongDojo, environment, dependencies)).status, 403)
  const store = createAdminAttendanceStore(database)
  await database
    .prepare('DELETE FROM admin_dojo_permissions WHERE admin_id=? AND dojo_id=?')
    .bind(actor.adminId, dojo)
    .run()
  assert.equal((await invoke('?page=1')).status, 403)
  assert.equal((await invoke('', 'POST', {}, { reason: 'HTTP 수동 출석' })).status, 403)
  await assert.rejects(
    () =>
      persistAdminAttendance(
        database,
        actor,
        dojo,
        fixture.memberId,
        'manual-revoked-batch-key',
        'synthetic-hash',
        '권한 해제',
        today,
        ATTENDANCE_NOW,
        { sql: '1', bindings: [] },
      ),
    (error: unknown) => error instanceof AuthError && error.status === 403,
  )
  await database
    .prepare('INSERT INTO admin_dojo_permissions(admin_id,dojo_id,created_at) VALUES(?,?,?)')
    .bind(actor.adminId, dojo, ATTENDANCE_NOW)
    .run()
  assert.equal(
    (
      await store.checkIn(
        actor,
        dojo,
        fixture.memberId,
        { reason: 'HTTP 수동 출석' },
        'manual-http-first-key',
        today,
        ATTENDANCE_NOW,
      )
    ).replayed,
    true,
  )
  await assert.rejects(
    () =>
      store.checkIn(
        actor,
        dojo,
        fixture.memberId,
        { reason: 'HTTP 수동 출석' },
        'manual-http-first-key',
        '2026-10-08',
        '2026-10-08T00:00:00.000Z',
      ),
    (error: unknown) => error instanceof AuthError && error.status === 403,
  )
  await database
    .prepare('UPDATE admins SET disabled_at=? WHERE id=?')
    .bind(ATTENDANCE_NOW, actor.adminId)
    .run()
  assert.equal((await invoke('?page=1')).status, 401)
  for (const suffix of ['', `/${receipt.attendanceId}`, '/changes']) {
    const closed = await adminAttendanceResponse(
      new Request(`${origin}${path}${suffix}`, { headers }),
      { ...environment, AUTH_ENABLED: 'false' },
      dependencies,
    )
    assert.equal(closed.status, 404)
  }
  const unavailable = await adminAttendanceResponse(
    new Request(`${origin}${path}?page=1`, {
      headers: {
        ...headers,
        Cookie: `bjj_admin=${rootActor.credential}`,
        'X-Bjj-Admin-Version': String(rootActor.version),
      },
    }),
    {
      ...environment,
      DB: new Proxy(database, {
        get(target, property, receiver) {
          if (property === 'withSession')
            return () => {
              throw new Error('synthetic database unavailable')
            }
          return Reflect.get(target, property, receiver)
        },
      }),
    },
    dependencies,
  )
  assert.equal(unavailable.status, 503)
  const failure: unknown = await unavailable.json()
  assert(isRecord(failure) && !('entries' in failure))
  await database
    .prepare('UPDATE members SET withdrawn_at=? WHERE id=?')
    .bind(ATTENDANCE_NOW, fixture.memberId)
    .run()
  console.log(
    '관리자 출석 HTTP Origin/CSRF/본문/메서드/중복 조건·실제 지점 권한 해제·batch 권한·만료/비활성 과거 결과 차단·미리보기 404·DB 실패 검증 통과.',
  )
}
