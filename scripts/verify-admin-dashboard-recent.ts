import assert from 'node:assert/strict'
import type { D1Database } from '@cloudflare/workers-types'
import { addDays } from '../src/domain/membership.ts'
import { parseAdminDashboard } from '../src/domain/adminDashboard.ts'
import { createAdminAttendanceStore } from '../workers/attendance/admin-store.ts'
import { readAdminDashboard } from '../workers/dashboard/queries.ts'
import { createMemberQueryStore } from '../workers/members/queries.ts'
import type { MemberActor } from '../workers/members/registration.ts'
import { createMembershipPurchaseStore } from '../workers/memberships/purchases.ts'
import { createProductStore } from '../workers/products/store.ts'
import { assertRawAdminDashboard } from './verify-admin-dashboard-raw.ts'
import { attendanceFixture, ATTENDANCE_NOW } from './verify-kiosk-attendance.ts'

const DOJO = 'rouge-suwon'
const TODAY = '2026-10-07'

/** 실제 출석·구매 저장 전후에 최근 만료 대상과 보존된 원본 기간을 대조한다. */
export async function verifyDashboardRecentExpiry(database: D1Database, actor: MemberActor) {
  const month = await attendanceFixture(database, actor)
  const sessions = await attendanceFixture(database, actor, '01099119363')
  const thirty = await attendanceFixture(database, actor)
  const thirtyOne = await attendanceFixture(database, actor)
  const refunded = await attendanceFixture(database, actor)
  const withdrawn = await attendanceFixture(database, actor)
  const noMembership = await attendanceFixture(database, actor)
  const dayBefore = addDays(TODAY, -1)
  const contractEnd = addDays(TODAY, 15)
  await database.batch([
    ...(
      [
        [month.periodId, dayBefore],
        [thirty.periodId, addDays(TODAY, -30)],
        [thirtyOne.periodId, addDays(TODAY, -31)],
        [refunded.periodId, dayBefore],
        [withdrawn.periodId, dayBefore],
      ] as const
    ).map(([id, end]) =>
      database
        .prepare('UPDATE membership_periods SET start_date=?,end_date=? WHERE id=?')
        .bind(addDays(end, -31), end, id),
    ),
    database
      .prepare("UPDATE membership_periods SET status='refunded' WHERE id=?")
      .bind(refunded.periodId),
    database
      .prepare('UPDATE members SET withdrawn_at=? WHERE id=?')
      .bind(ATTENDANCE_NOW, withdrawn.memberId),
    database
      .prepare('UPDATE members SET current_period_id=NULL WHERE id=?')
      .bind(noMembership.memberId),
    database
      .prepare(
        `UPDATE membership_periods SET membership_type='sessions',weekly_attendance_days=NULL,
        remaining_sessions=1,import_source='synthetic #363',import_total_sessions=1,
        import_initial_remaining_sessions=1,end_date=? WHERE id=?`,
      )
      .bind(contractEnd, sessions.periodId),
    database
      .prepare(
        `UPDATE membership_periods SET membership_type='sessions',weekly_attendance_days=NULL,
        remaining_sessions=2,import_source='synthetic #363',import_total_sessions=2,
        import_initial_remaining_sessions=2 WHERE id=?`,
      )
      .bind(thirty.periodId),
  ])

  const ownIds = new Set<string>(
    [month, sessions, thirty, thirtyOne, refunded, withdrawn, noMembership].map(
      ({ memberId }) => memberId,
    ),
  )
  const read = (day = TODAY, branch = DOJO) =>
    readAdminDashboard(database, actor, branch, day, ATTENDANCE_NOW)
  const selected = (dashboard: Awaited<ReturnType<typeof read>>) =>
    dashboard.recentlyExpiredMembers
      ?.filter(({ id }) => ownIds.has(id))
      .map(({ id, membershipType, endDate }) => ({ id, membershipType, endDate }))
  const expectedMonth = { id: month.memberId, membershipType: 'months', endDate: dayBefore }
  const expectedThirty = {
    id: thirty.memberId,
    membershipType: 'sessions',
    endDate: addDays(TODAY, -30),
  }
  const before = await read()
  assertRawAdminDashboard(before)
  assert.deepEqual(selected(before), [expectedMonth, expectedThirty])
  assert.deepEqual(selected(await read(TODAY, 'rouge-gwangju')), [])
  const recent = before.recentlyExpiredMembers?.find(({ id }) => id === month.memberId)
  assert(recent)
  for (const change of [
    [recent, recent],
    [{ ...recent, endDate: TODAY }],
    [{ ...recent, endDate: addDays(TODAY, -31) }],
    [{ ...recent, membershipType: 'unknown' }],
  ])
    assert.throws(() => parseAdminDashboard({ ...before, recentlyExpiredMembers: change }, DOJO))

  await createAdminAttendanceStore(database).checkIn(
    actor,
    DOJO,
    sessions.memberId,
    { reason: '합성 마지막 1회 출석' },
    'dashboard-363-last-session',
    TODAY,
    ATTENDANCE_NOW,
  )
  assert.deepEqual(selected(await read()), [expectedMonth, expectedThirty])
  const next = addDays(TODAY, 1)
  const nextDay = await read(next)
  assert.deepEqual(selected(nextDay), [
    { id: sessions.memberId, membershipType: 'sessions', endDate: TODAY },
    expectedMonth,
  ])
  const original = await database
    .prepare(
      'SELECT before_end_date AS originalEndDate, ended_on AS endedOn FROM membership_session_ends WHERE period_id=?',
    )
    .bind(sessions.periodId)
    .first()
  assert.deepEqual(original, { originalEndDate: contractEnd, endedOn: TODAY })

  const product = await createProductStore(database).create(
    actor,
    DOJO,
    {
      name: '합성 최근 만료 재등록 1개월권',
      durationMonths: 1,
      isActive: true,
      salesTerms: '합성 검증',
    },
    'dashboard-363-product',
    ATTENDANCE_NOW,
  )
  const purchase = createMembershipPurchaseStore(database, 'request')
  const queries = createMemberQueryStore(database)
  const futureStart = addDays(TODAY, 7)
  for (const [fixture, startDate] of [
    [thirty, TODAY],
    [month, futureStart],
  ] as const) {
    assert(selected(await read())?.some(({ id }) => id === fixture.memberId))
    const member = await queries.find(actor, DOJO, fixture.memberId, TODAY, ATTENDANCE_NOW)
    assert(member?.membership && member.currentPeriodVersion)
    await purchase.purchase(
      actor,
      DOJO,
      fixture.memberId,
      {
        memberVersion: member.version,
        periodId: member.membership.id,
        periodVersion: member.currentPeriodVersion,
        productId: product.targetId,
        productVersion: 1,
        method: 'cash',
        note: '',
        startDate,
        expectedToday: TODAY,
        actualPaidDate: TODAY,
        termsConfirmed: true,
      },
      `dashboard-363-purchase-${startDate}`,
      ATTENDANCE_NOW,
    )
    const purchased = await queries.find(actor, DOJO, fixture.memberId, TODAY, ATTENDANCE_NOW)
    assert.equal(purchased?.membership?.startDate, startDate)
    assert.equal(purchased?.status, startDate === TODAY ? 'active' : 'upcoming')
    assert(!selected(await read())?.some(({ id }) => id === fixture.memberId))
  }
  assert.deepEqual(selected(await read(next)), [
    { id: sessions.memberId, membershipType: 'sessions', endDate: TODAY },
  ])
  for (const memberId of ownIds)
    await database
      .prepare('UPDATE members SET withdrawn_at=? WHERE id=?')
      .bind(ATTENDANCE_NOW, memberId)
      .run()
  console.log(
    '#363 최근 만료: 날짜 경계·두 유형·마지막 1회·이관 회원·환불·탈퇴·지점 분리·당일 및 미래 시작 구매 후 제외 통과.',
  )
}
