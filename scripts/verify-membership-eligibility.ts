import assert from 'node:assert/strict'
import type { D1Database } from '@cloudflare/workers-types'
import { AuthError } from '../workers/auth/http.ts'
import type { MemberActor } from '../workers/members/registration.ts'
import { createMembershipCompensationStore } from '../workers/memberships/compensations.ts'
import { createMembershipSessionAdjustmentStore } from '../workers/memberships/session-adjustments.ts'
import { attendanceFixture } from './verify-kiosk-attendance.ts'
import { readDatabaseSnapshot } from './database/local-backup.ts'

const DOJO = 'rouge-suwon'
const NOW = '2026-10-07T00:00:00.000Z'
const TODAY = '2026-10-07'

/** 저장 상태와 독립된 격리 시계로 날짜 경계·원장 보존을 확인한다. */
export async function verifyMembershipEligibility(database: D1Database, actor: MemberActor) {
  let fixtureNumber = 8200
  async function fixture(start: string, end: string) {
    const f = await attendanceFixture(database, actor, `0109911${fixtureNumber}`)
    fixtureNumber += 1
    await database
      .prepare('UPDATE membership_periods SET start_date=?,end_date=? WHERE id=?')
      .bind(start, end, f.periodId)
      .run()
    return f
  }
  async function denied(action: () => Promise<unknown>) {
    const before = await readDatabaseSnapshot(database)
    await assert.rejects(
      action,
      (error: unknown) => error instanceof AuthError && error.status === 409,
    )
    assert.deepEqual(await readDatabaseSnapshot(database), before)
  }
  const input = (periodId: string) => ({
    memberVersion: 1,
    periodId,
    periodVersion: 1,
    days: 1,
    reason: '경계 검증',
  })
  const expired = await fixture('2026-10-01', '2026-10-06')
  await denied(() =>
    createMembershipCompensationStore(database, 'request').compensate(
      actor,
      DOJO,
      expired.memberId,
      input(expired.periodId),
      'eligibility-expired-compensation',
      NOW,
    ),
  )
  const last = await fixture('2026-10-01', TODAY)
  const compensation = createMembershipCompensationStore(database, 'request')
  const receipt = await compensation.compensate(
    actor,
    DOJO,
    last.memberId,
    input(last.periodId),
    'eligibility-last-day',
    NOW,
  )
  assert.deepEqual(
    await compensation.compensate(
      actor,
      DOJO,
      last.memberId,
      input(last.periodId),
      'eligibility-last-day',
      NOW,
    ),
    receipt,
  )
  await denied(() =>
    compensation.compensate(
      actor,
      DOJO,
      last.memberId,
      input(last.periodId),
      'eligibility-old-version',
      NOW,
    ),
  )
  const clockRow = await database
    .prepare("SELECT date('now', '+9 hours') AS today")
    .first<{ today: string }>()
  assert(clockRow?.today)
  const staleNow = clockRow.today === TODAY ? '2026-10-06T00:00:00.000Z' : NOW
  const systemClock = await fixture('2026-10-01', '2026-10-31')
  await denied(() =>
    createMembershipCompensationStore(database).compensate(
      actor,
      DOJO,
      systemClock.memberId,
      input(systemClock.periodId),
      'eligibility-real-d1-clock',
      staleNow,
    ),
  )
  const first = await fixture(TODAY, '2026-10-31')
  await compensation.compensate(
    actor,
    DOJO,
    first.memberId,
    input(first.periodId),
    'eligibility-first-day',
    NOW,
  )
  const midnight = await fixture('2026-10-01', TODAY)
  await denied(() =>
    createMembershipCompensationStore(database, { today: '2026-10-08' }).compensate(
      actor,
      DOJO,
      midnight.memberId,
      input(midnight.periodId),
      'eligibility-midnight-change',
      NOW,
    ),
  )
  for (const [start, end, label] of [
    [TODAY, '2026-10-09', 'first'],
    ['2026-10-05', TODAY, 'last'],
  ]) {
    const paused = await fixture('2026-10-01', '2026-10-31')
    await database
      .prepare(
        `INSERT INTO membership_pauses(id,dojo_id,member_id,period_id,requested_start_date,requested_end_date,actual_start_date,actual_end_date,granted_days,reason,created_by_admin_id,created_at)
      VALUES(?,?,?,?,?,?,?,?,3,'경계 검증',?,?)`,
      )
      .bind(
        crypto.randomUUID(),
        DOJO,
        paused.memberId,
        paused.periodId,
        start,
        end,
        start,
        end,
        actor.adminId,
        NOW,
      )
      .run()
    await denied(() =>
      compensation.compensate(
        actor,
        DOJO,
        paused.memberId,
        input(paused.periodId),
        `eligibility-paused-${label}`,
        NOW,
      ),
    )
  }
  const zero = await fixture('2026-10-01', '2026-10-31')
  await database
    .prepare(
      "UPDATE membership_periods SET membership_type='sessions',weekly_attendance_days=NULL,remaining_sessions=0,import_source='synthetic',import_total_sessions=3,import_initial_remaining_sessions=0 WHERE id=?",
    )
    .bind(zero.periodId)
    .run()
  const sessions = createMembershipSessionAdjustmentStore(database, 'request')
  await denied(() =>
    sessions.adjust(
      actor,
      DOJO,
      zero.memberId,
      {
        memberVersion: 1,
        periodId: zero.periodId,
        periodVersion: 1,
        remainingSessions: 3,
        reason: '잔여 복구 거절',
      },
      'eligibility-import-zero',
      NOW,
    ),
  )
  const refunded = await fixture('2026-10-01', '2026-10-31')
  await database
    .prepare(
      "UPDATE membership_periods SET membership_type='sessions',weekly_attendance_days=NULL,remaining_sessions=3,import_source='synthetic',import_total_sessions=3,import_initial_remaining_sessions=3,status='refunded' WHERE id=?",
    )
    .bind(refunded.periodId)
    .run()
  await denied(() =>
    sessions.adjust(
      actor,
      DOJO,
      refunded.memberId,
      {
        memberVersion: 1,
        periodId: refunded.periodId,
        periodVersion: 1,
        remainingSessions: 2,
        reason: '환불 잔여 변경 거절',
      },
      'eligibility-refunded-sessions',
      NOW,
    ),
  )
  const future = await fixture('2026-10-08', '2026-10-31')
  await database
    .prepare(
      "UPDATE membership_periods SET membership_type='sessions',weekly_attendance_days=NULL,remaining_sessions=3,import_source='synthetic',import_total_sessions=3,import_initial_remaining_sessions=3 WHERE id=?",
    )
    .bind(future.periodId)
    .run()
  await denied(() =>
    sessions.adjust(
      actor,
      DOJO,
      future.memberId,
      {
        memberVersion: 1,
        periodId: future.periodId,
        periodVersion: 1,
        remainingSessions: 0,
        reason: '시작 전 소진 거절',
      },
      'eligibility-future-zero',
      NOW,
    ),
  )
  await sessions.adjust(
    actor,
    DOJO,
    future.memberId,
    {
      memberVersion: 1,
      periodId: future.periodId,
      periodVersion: 1,
      remainingSessions: 2,
      reason: '시작 전 양수 변경',
    },
    'eligibility-future-positive',
    NOW,
  )
}
