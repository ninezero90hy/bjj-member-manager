import assert from 'node:assert/strict'
import type { D1Database } from '@cloudflare/workers-types'
import type { MemberActor } from '../workers/members/registration.ts'
import { readAdminDashboard } from '../workers/dashboard/queries.ts'
import { AuthError } from '../workers/auth/http.ts'
import { attendanceFixture, ATTENDANCE_NOW } from './verify-kiosk-attendance.ts'
import { createAdminAttendanceStore } from '../workers/attendance/admin-store.ts'

const DOJO = 'rouge-suwon',
  TODAY = '2026-10-07'
/** 로컬 D1의 전체 집계·포함 경계·페이지와 현재 권한 거절을 확인한다. */
export async function verifyAdminDashboardQueries(database: D1Database, actor: MemberActor) {
  const read = (page = 1) => readAdminDashboard(database, actor, DOJO, page, TODAY, ATTENDANCE_NOW)
  const before = await read()
  const fixtures = []
  for (let index = 0; index < 22; index += 1) {
    const fixture = await attendanceFixture(database, actor)
    fixtures.push(fixture)
    await database
      .prepare('UPDATE membership_periods SET end_date=? WHERE id=?')
      .bind(index === 0 ? TODAY : '2026-10-14', fixture.periodId)
      .run()
  }
  const after = await read()
  assert.equal(after.activeCount, before.activeCount + 22)
  assert.equal(after.expiringCount, before.expiringCount + 22)
  assert.equal(after.expiryThrough, '2026-10-14')
  const ids = new Set<string>()
  for (let page = 1; page <= Math.ceil(after.expiringCount / 20); page += 1) {
    for (const member of (await read(page)).members) {
      assert(!ids.has(member.id))
      ids.add(member.id)
    }
  }
  assert.equal(ids.size, after.expiringCount)
  for (const fixture of fixtures) assert(ids.has(fixture.memberId))
  await database
    .prepare('UPDATE membership_periods SET end_date=? WHERE id=?')
    .bind('2026-10-15', fixtures[1].periodId)
    .run()
  assert.equal((await read()).expiringCount, after.expiringCount - 1)
  assert.equal((await read()).activeCount, after.activeCount)
  const saved = await createAdminAttendanceStore(database).checkIn(
    actor,
    DOJO,
    fixtures[0].memberId,
    { reason: '홈 집계 검증' },
    'dashboard-first-attendance',
    TODAY,
    ATTENDANCE_NOW,
  )
  assert.equal((await read()).attendanceCount, before.attendanceCount + 1)
  const actual = await database
    .prepare('SELECT checked_in_at AS checkedInAt FROM attendances WHERE id=?')
    .bind(saved.attendanceId)
    .first<{ checkedInAt: string }>()
  assert.equal(actual?.checkedInAt, saved.checkedInAt)
  await assert.rejects(
    () =>
      readAdminDashboard(
        database,
        { ...actor, version: actor.version + 1 },
        DOJO,
        1,
        TODAY,
        ATTENDANCE_NOW,
      ),
    (error: unknown) => error instanceof AuthError && error.status === 403,
  )
  for (const fixture of fixtures)
    await database
      .prepare('UPDATE members SET withdrawn_at=? WHERE id=?')
      .bind(ATTENDANCE_NOW, fixture.memberId)
      .run()
  assert.equal((await read()).activeCount, before.activeCount)
  assert.equal((await read()).attendanceCount, before.attendanceCount + 1)
}
