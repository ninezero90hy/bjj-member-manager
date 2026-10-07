import assert from 'node:assert/strict'
import type { D1Database } from '@cloudflare/workers-types'
import type { MemberActor } from '../workers/members/registration.ts'
import { AuthError, credentialHash, randomCredential } from '../workers/auth/http.ts'
import { requireDeviceIdentity } from '../workers/devices/access.ts'
import { requireAttendanceEligibility } from '../workers/attendance/eligibility.ts'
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
