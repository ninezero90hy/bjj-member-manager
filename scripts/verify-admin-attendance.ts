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
