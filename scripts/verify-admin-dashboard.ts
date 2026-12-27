import { readDatabaseSnapshot } from './database/local-backup.ts'
import { verifyDashboardRecentExpiry } from './verify-admin-dashboard-recent.ts'
import { verifyDashboardDisplay } from './verify-admin-dashboard-display.ts'
import {
  assertRawAdminDashboard,
  verifyRawAdminDashboardGuards,
} from './verify-admin-dashboard-raw.ts'
import { createMemberQueryStore } from '../workers/members/queries.ts'
import { getMemberState } from '../src/domain/memberManagement.ts'
import { daysUntil } from '../src/domain/membership.ts'
import { createMembershipAdjustmentStore } from '../workers/memberships/adjustments.ts'
import { createMembershipPauseStore } from '../workers/memberships/pauses.ts'
import { createMembershipPauseResolutionStore } from '../workers/memberships/pause-resolutions.ts'
import { createMembershipRefundStore } from '../workers/memberships/refunds.ts'
import { createMembershipPurchaseStore } from '../workers/memberships/purchases.ts'
import { createProductStore } from '../workers/products/store.ts'
import { createMemberChangeStore } from '../workers/members/changes.ts'
import { checkInKiosk } from '../workers/attendance/store.ts'
import { readAdminAttendance } from '../workers/attendance/admin-queries.ts'
import { createAdminAccountStore } from '../workers/auth/accounts.ts'
import { createAdminManagementStore } from '../workers/auth/management.ts'
import { createAdminSessionStore } from '../workers/auth/sessions.ts'
import { sessionCsrf } from '../workers/auth/access.ts'
import { adminDashboardResponse } from '../workers/dashboard/router.ts'
import { parseAdminDashboard } from '../src/domain/adminDashboard.ts'
import assert from 'node:assert/strict'
import type { D1Database } from '@cloudflare/workers-types'
import type { MemberActor } from '../workers/members/registration.ts'
import { readAdminDashboard } from '../workers/dashboard/queries.ts'
import { AuthError } from '../workers/auth/http.ts'
import { attendanceFixture, ATTENDANCE_NOW } from './verify-kiosk-attendance.ts'
import { createAdminAttendanceStore } from '../workers/attendance/admin-store.ts'

const DOJO = 'rouge-suwon',
  TODAY = '2026-10-07'
/** 합성 미래 날짜에서 정확히 0·20·21명의 정렬과 전체 ID를 대조한다. */
async function verifyDashboardExactSizes(database: D1Database, actor: MemberActor) {
  const today = '2040-01-01'
  const read = () => readAdminDashboard(database, actor, DOJO, today, ATTENDANCE_NOW)
  const fixtures: Awaited<ReturnType<typeof attendanceFixture>>[] = []
  const verify = async () => {
    const result = await read()
    const expected = fixtures
      .map((fixture, index) => ({
        id: fixture.memberId,
        name: '출석검증회원',
        endDate: index === 0 ? today : '2040-01-08',
        phone: '01099119918',
        phoneLast4: '9918',
        registeredDate: TODAY,
        updatedAt: ATTENDANCE_NOW,
        lastAttendanceDate: null,
        attendanceCount: 0,
        productName: null,
      }))
      .sort((a, b) => {
        if (a.endDate !== b.endDate) return a.endDate < b.endDate ? -1 : 1
        if (a.id === b.id) return 0
        return a.id < b.id ? -1 : 1
      })
    assert.equal(result.expiringCount, fixtures.length)
    assert.deepEqual(result.members, expected)
    assert.equal(new Set(result.members.map((member) => member.id)).size, expected.length)
    assert.equal(result.members.at(-1)?.id, expected.at(-1)?.id)
  }
  await verify()
  for (let index = 0; index < 21; index += 1) {
    const fixture = await attendanceFixture(database, actor)
    fixtures.push(fixture)
    await database
      .prepare('UPDATE membership_periods SET start_date=?, end_date=? WHERE id=?')
      .bind(today, index === 0 ? today : '2040-01-08', fixture.periodId)
      .run()
    if (fixtures.length === 20 || fixtures.length === 21) await verify()
  }
  for (const fixture of fixtures)
    await database
      .prepare('UPDATE members SET withdrawn_at=? WHERE id=?')
      .bind(ATTENDANCE_NOW, fixture.memberId)
      .run()
}

/** 로컬 D1의 전체 집계·포함 경계·목록과 현재 권한 거절을 확인한다. */
export async function verifyAdminDashboardQueries(database: D1Database, actor: MemberActor) {
  await verifyDashboardDisplay(database, actor)
  await verifyDashboardExactSizes(database, actor)
  await verifyDashboardRecentExpiry(database, actor)
  const read = () => readAdminDashboard(database, actor, DOJO, TODAY, ATTENDANCE_NOW)
  const before = await read()
  const fixtures: Awaited<ReturnType<typeof attendanceFixture>>[] = []
  const verifyRows = async () => {
    const result = await read()
    const expected = [
      ...before.members,
      ...fixtures.map((fixture, index) => ({
        id: fixture.memberId,
        name: '출석검증회원',
        endDate: index === 0 ? TODAY : '2026-10-14',
        phone: '01099119918',
        phoneLast4: '9918',
        registeredDate: TODAY,
        updatedAt: ATTENDANCE_NOW,
        lastAttendanceDate: null,
        attendanceCount: 0,
        productName: null,
      })),
    ].sort((a, b) => {
      if (a.endDate !== b.endDate) return a.endDate < b.endDate ? -1 : 1
      if (a.name !== b.name) return a.name < b.name ? -1 : 1
      if (a.id === b.id) return 0
      return a.id < b.id ? -1 : 1
    })
    assert.equal(result.expiringCount, expected.length)
    assert.deepEqual(result.members, expected)
    assert.equal(new Set(result.members.map((member) => member.id)).size, expected.length)
    assert.equal(result.members.at(-1)?.id, expected.at(-1)?.id)
  }
  await verifyRows()
  for (let index = 0; index < 22; index += 1) {
    const fixture = await attendanceFixture(database, actor)
    fixtures.push(fixture)
    await database
      .prepare('UPDATE membership_periods SET end_date=? WHERE id=?')
      .bind(index === 0 ? TODAY : '2026-10-14', fixture.periodId)
      .run()
    if (fixtures.length === 20 || fixtures.length === 21) await verifyRows()
  }
  await verifyRows()
  const after = await read()
  assert.equal(after.activeCount, before.activeCount + 22)
  assert.equal(after.expiringCount, before.expiringCount + 22)
  assert.equal(after.expiryThrough, '2026-10-14')
  const ids = new Set(after.members.map((member) => member.id))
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

/** 기존 저장 서비스를 거친 변경을 상세의 도메인 상태·실제 출석과 매번 독립 대조한다. */
export async function verifyAdminDashboardMutations(database: D1Database, actor: MemberActor) {
  const queries = createMemberQueryStore(database)
  const read = () => readAdminDashboard(database, actor, DOJO, TODAY, ATTENDANCE_NOW)
  const compare = async () => {
    const dashboard = await read()
    const { members } = await queries.list(
      actor,
      DOJO,
      { q: '', status: 'all' },
      TODAY,
      ATTENDANCE_NOW,
    )
    const active = members.filter((member) => getMemberState(member, dashboard.today) === 'active')
    const expiring = active.filter(
      (member) => member.membership && daysUntil(member.membership.endDate, dashboard.today) <= 7,
    )
    const daily = await database
      .prepare(
        'SELECT COUNT(DISTINCT member_id) AS total FROM attendances WHERE dojo_id=? AND attendance_date=?',
      )
      .bind(DOJO, dashboard.today)
      .first<{ total: number }>()
    assert.equal(dashboard.activeCount, active.length)
    assert.equal(dashboard.expiringCount, expiring.length)
    assert.equal(dashboard.attendanceCount, daily?.total)
    assert.deepEqual(
      dashboard.members.map((member) => member.id),
      expiring
        .sort((first, second) => {
          const endDate = (first.membership?.endDate ?? '').localeCompare(
            second.membership?.endDate ?? '',
          )
          if (endDate) return endDate
          // SQLite BINARY 이름 정렬과 동일한 코드 포인트 순서를 사용한다.
          if (first.name !== second.name) return first.name < second.name ? -1 : 1
          return first.id < second.id ? -1 : 1
        })
        .map((member) => member.id),
    )
    return dashboard
  }
  const before = await compare()
  const fixture = await attendanceFixture(database, actor)
  const profile = async (memberId = fixture.memberId) => {
    const member = await queries.find(actor, DOJO, memberId, TODAY, ATTENDANCE_NOW)
    assert(member?.membership)
    return {
      memberVersion: member.version,
      periodId: member.membership.id,
      periodVersion: member.currentPeriodVersion ?? 0,
    }
  }
  const attendance = createAdminAttendanceStore(database)
  const receipt = await attendance.checkIn(
    actor,
    DOJO,
    fixture.memberId,
    { reason: '현황 출석' },
    'dashboard-mutation-manual',
    TODAY,
    ATTENDANCE_NOW,
  )
  const duplicates = await Promise.all([
    attendance.checkIn(
      actor,
      DOJO,
      fixture.memberId,
      { reason: '현황 출석' },
      'dashboard-mutation-manual',
      TODAY,
      ATTENDANCE_NOW,
    ),
    attendance.checkIn(
      actor,
      DOJO,
      fixture.memberId,
      { reason: '현황 출석' },
      'dashboard-mutation-new-key',
      TODAY,
      ATTENDANCE_NOW,
    ),
    checkInKiosk(
      database,
      fixture.identity,
      fixture.token,
      'dashboard-mutation-kiosk',
      TODAY,
      ATTENDANCE_NOW,
    ),
  ])
  for (const saved of duplicates) {
    assert.equal(saved.attendanceId, receipt.attendanceId)
    assert.equal(saved.checkedInAt, receipt.checkedInAt)
  }
  assert.equal((await compare()).attendanceCount, before.attendanceCount + 1)
  await attendance.correct(
    actor,
    DOJO,
    fixture.memberId,
    receipt.attendanceId,
    {
      version: receipt.version,
      checkedInAt: '2026-10-06T23:59:00.000Z',
      reason: '현황 시각 정정',
    },
    'dashboard-mutation-correction',
    ATTENDANCE_NOW,
  )
  assert.equal((await compare()).attendanceCount, before.attendanceCount + 1)
  const corrected = await readAdminAttendance(
    database,
    actor,
    DOJO,
    fixture.memberId,
    null,
    TODAY,
    ATTENDANCE_NOW,
  )
  assert.equal(corrected.entries[0].checkedInAt, '2026-10-06T23:59:00.000Z')
  assert.equal(corrected.entries[0].refundedMembership, undefined)
  const adjust = async (
    startDate: string | undefined,
    endDate: string,
    key: string,
    memberId = fixture.memberId,
  ) => {
    await createMembershipAdjustmentStore(database, 'request').adjust(
      actor,
      DOJO,
      memberId,
      {
        ...(await profile(memberId)),
        ...(startDate ? { startDate } : {}),
        endDate,
        reason: '홈 명세 기간',
      },
      key,
      ATTENDANCE_NOW,
    )
    return compare()
  }
  assert.equal(
    (await adjust(TODAY, '2026-10-14', 'dashboard-adjust-boundary')).expiringCount,
    before.expiringCount + 1,
  )
  // 출석과 연결된 이용기간은 양쪽 경계를 벗어나도록 조정할 수 없다.
  for (const [startDate, endDate, key, expectedStatus] of [
    ['2026-10-08', '2026-10-14', 'dashboard-attendance-before-start', 409],
    [undefined, '2026-10-06', 'dashboard-attendance-after-end', 400],
  ] as const) {
    const snapshot = await readDatabaseSnapshot(database)
    const dashboard = await compare()
    await assert.rejects(
      () => adjust(startDate, endDate, key),
      (error: unknown) => error instanceof AuthError && error.status === expectedStatus,
    )
    assert.deepEqual(await readDatabaseSnapshot(database), snapshot)
    assert.deepEqual(await compare(), dashboard)
  }
  // 출석 없는 별도 기간으로 예정·만료 집계와 만료 후 변경 거절을 유지한다.
  const dateFixture = await attendanceFixture(database, actor, '01088443219')
  await database
    .prepare('UPDATE membership_periods SET start_date=?,end_date=? WHERE id=?')
    .bind('2026-10-08', '2026-10-14', dateFixture.periodId)
    .run()
  assert.equal((await compare()).activeCount, before.activeCount + 1)
  await database
    .prepare('UPDATE membership_periods SET start_date=?,end_date=? WHERE id=?')
    .bind('2026-10-01', '2026-10-06', dateFixture.periodId)
    .run()
  assert.equal((await compare()).activeCount, before.activeCount + 1)
  const expiredSnapshot = await readDatabaseSnapshot(database)
  await assert.rejects(
    () =>
      adjust(undefined, '2026-10-14', 'dashboard-expired-adjust-rejected', dateFixture.memberId),
    (error: unknown) => error instanceof AuthError && error.status === 409,
  )
  assert.deepEqual(await readDatabaseSnapshot(database), expiredSnapshot)
  const product = await createProductStore(database).create(
    actor,
    DOJO,
    {
      name: '홈 추가 구매 검증',
      durationMonths: 1,
      isActive: true,
      salesTerms: '합성 명세',
    },
    'dashboard-product',
    ATTENDANCE_NOW,
  )
  await createMembershipPurchaseStore(database, 'request').purchase(
    actor,
    DOJO,
    dateFixture.memberId,
    {
      ...(await profile(dateFixture.memberId)),
      productId: product.targetId,
      productVersion: 1,
      method: 'cash',
      note: '',
      expectedToday: TODAY,
      actualPaidDate: TODAY,
      termsConfirmed: true,
    },
    'dashboard-purchase-after-expiry',
    ATTENDANCE_NOW,
  )
  assert.equal(
    (await adjust(TODAY, '2026-10-14', 'dashboard-adjust-active', dateFixture.memberId))
      .activeCount,
    before.activeCount + 2,
  )
  await createMembershipRefundStore(database).refund(
    actor,
    DOJO,
    dateFixture.memberId,
    { ...(await profile(dateFixture.memberId)), refundDate: TODAY, reason: '집계 검증 정리' },
    'dashboard-date-fixture-refund',
    ATTENDANCE_NOW,
  )
  assert.equal((await compare()).activeCount, before.activeCount + 1)
  const pause = createMembershipPauseStore(database, 'request')
  const resolution = createMembershipPauseResolutionStore(database, 'request')
  const resolveLatest = async (
    action: 'cancel' | 'return',
    key: string,
    memberId = fixture.memberId,
  ) => {
    const latest = await database
      .prepare('SELECT id FROM membership_pauses WHERE member_id=? ORDER BY rowid DESC LIMIT 1')
      .bind(memberId)
      .first<{ id: string }>()
    assert(latest)
    await resolution.resolve(
      actor,
      DOJO,
      memberId,
      latest.id,
      action,
      { ...(await profile(memberId)), expectedToday: TODAY, reason: '홈 휴회 해결' },
      key,
      ATTENDANCE_NOW,
    )
    return compare()
  }
  const beforeRejectedPause = await readDatabaseSnapshot(database)
  await assert.rejects(
    async () =>
      pause.register(
        actor,
        DOJO,
        fixture.memberId,
        {
          ...(await profile()),
          startDate: TODAY,
          endDate: TODAY,
          expectedToday: TODAY,
          reason: '오늘 출석과 겹침',
        },
        'dashboard-pause-attended',
        ATTENDANCE_NOW,
      ),
    (error: unknown) => error instanceof AuthError && error.status === 409,
  )
  assert.deepEqual(await readDatabaseSnapshot(database), beforeRejectedPause)

  const pauseFixture = await attendanceFixture(database, actor, '01088443218')
  const pauseBefore = await compare()
  await pause.register(
    actor,
    DOJO,
    pauseFixture.memberId,
    {
      ...(await profile(pauseFixture.memberId)),
      startDate: TODAY,
      endDate: TODAY,
      expectedToday: TODAY,
      reason: '오늘 휴회',
    },
    'dashboard-pause-today',
    ATTENDANCE_NOW,
  )
  assert.equal((await compare()).activeCount, pauseBefore.activeCount - 1)
  assert.equal(
    (await resolveLatest('return', 'dashboard-return-today', pauseFixture.memberId)).expiringCount,
    pauseBefore.expiringCount,
  )
  await createMembershipRefundStore(database, 'request').refund(
    actor,
    DOJO,
    pauseFixture.memberId,
    {
      ...(await profile(pauseFixture.memberId)),
      refundDate: TODAY,
      reason: '오늘 휴회 집계 검증 정리',
    },
    'dashboard-today-pause-refund',
    ATTENDANCE_NOW,
  )
  await pause.register(
    actor,
    DOJO,
    fixture.memberId,
    {
      ...(await profile()),
      startDate: '2026-10-08',
      endDate: '2026-10-09',
      expectedToday: TODAY,
      reason: '예정 휴회',
    },
    'dashboard-pause-future',
    ATTENDANCE_NOW,
  )
  assert.equal((await compare()).activeCount, before.activeCount + 1)
  assert.equal((await compare()).expiringCount, before.expiringCount)
  assert.equal(
    (await resolveLatest('cancel', 'dashboard-cancel-future')).expiringCount,
    before.expiringCount + 1,
  )
  await createMembershipRefundStore(database).refund(
    actor,
    DOJO,
    fixture.memberId,
    { ...(await profile()), refundDate: TODAY, reason: '홈 환불 중지' },
    'dashboard-refund',
    ATTENDANCE_NOW,
  )
  const refunded = await compare()
  assert.equal(refunded.activeCount, before.activeCount)
  assert.equal(refunded.expiringCount, before.expiringCount)
  assert.equal(refunded.attendanceCount, before.attendanceCount + 1)
  assert.deepEqual(
    (
      await readAdminAttendance(
        database,
        actor,
        DOJO,
        fixture.memberId,
        null,
        TODAY,
        ATTENDANCE_NOW,
      )
    ).entries,
    corrected.entries.map((entry) => ({ ...entry, refundedMembership: true })),
  )
  assert.deepEqual(
    await attendance.checkIn(
      actor,
      DOJO,
      fixture.memberId,
      { reason: '현황 출석' },
      'dashboard-mutation-manual',
      TODAY,
      ATTENDANCE_NOW,
    ),
    { ...receipt, replayed: true },
  )

  await assert.rejects(
    () =>
      attendance.checkIn(
        actor,
        DOJO,
        fixture.memberId,
        { reason: '환불 뒤 새 출석' },
        'dashboard-refund-new-checkin',
        TODAY,
        ATTENDANCE_NOW,
      ),
    (error: unknown) => error instanceof AuthError && error.code === 'MEMBERSHIP_REFUNDED',
  )
  const refundedSnapshot = await readDatabaseSnapshot(database)
  await assert.rejects(
    () => adjust(TODAY, '2026-10-14', 'dashboard-refunded-adjust'),
    (error: unknown) => error instanceof AuthError && error.status === 409,
  )
  assert.deepEqual(await readDatabaseSnapshot(database), refundedSnapshot)
  assert.equal((await compare()).activeCount, before.activeCount)
  await createMembershipPurchaseStore(database, 'request').purchase(
    actor,
    DOJO,
    fixture.memberId,
    {
      ...(await profile()),
      productId: product.targetId,
      productVersion: 1,
      method: 'cash',
      note: '',
      expectedToday: TODAY,
      startDate: '2026-10-08',
      actualPaidDate: TODAY,
      termsConfirmed: true,
    },
    'dashboard-purchase-after-refund',
    ATTENDANCE_NOW,
  )
  assert.equal((await compare()).activeCount, before.activeCount)
  assert.equal((await compare()).expiringCount, before.expiringCount)
  const current = await queries.find(actor, DOJO, fixture.memberId, TODAY, ATTENDANCE_NOW)
  assert(current)
  await createMemberChangeStore(database).withdraw(
    actor,
    DOJO,
    fixture.memberId,
    { version: current.version },
    'dashboard-withdraw',
    ATTENDANCE_NOW,
  )
  assert.equal((await compare()).activeCount, before.activeCount)
  assert.equal((await compare()).attendanceCount, before.attendanceCount + 1)

  const race = await attendanceFixture(database, actor)
  const beforeRace = await compare()
  const racing = await Promise.all([
    attendance.checkIn(
      actor,
      DOJO,
      race.memberId,
      { reason: '동시 홈 출석' },
      'dashboard-race-manual',
      TODAY,
      ATTENDANCE_NOW,
    ),
    attendance.checkIn(
      actor,
      DOJO,
      race.memberId,
      { reason: '동시 홈 출석' },
      'dashboard-race-manual',
      TODAY,
      ATTENDANCE_NOW,
    ),
    checkInKiosk(
      database,
      race.identity,
      race.token,
      'dashboard-race-kiosk',
      TODAY,
      ATTENDANCE_NOW,
    ),
  ])
  for (const saved of racing) {
    assert.equal(saved.attendanceId, racing[0].attendanceId)
    assert.equal(saved.checkedInAt, racing[0].checkedInAt)
  }
  assert.equal((await compare()).attendanceCount, beforeRace.attendanceCount + 1)
  await database
    .prepare('UPDATE members SET withdrawn_at=? WHERE id=?')
    .bind(ATTENDANCE_NOW, race.memberId)
    .run()

  const returned = await attendanceFixture(database, actor)
  await database
    .prepare('UPDATE membership_periods SET start_date=? WHERE id=?')
    .bind('2026-10-01', returned.periodId)
    .run()
  const pauseId = crypto.randomUUID()
  await database
    .prepare(
      `INSERT INTO membership_pauses(id,dojo_id,member_id,period_id,requested_start_date,requested_end_date,actual_start_date,actual_end_date,granted_days,recovered_days,status,created_by_admin_id,created_at,resolved_by_admin_id,resolved_at)
    VALUES(?,?,?,?,'2026-10-06','2026-10-07','2026-10-06','2026-10-06',2,1,'returned',?,?,?,?)`,
    )
    .bind(
      pauseId,
      DOJO,
      returned.memberId,
      returned.periodId,
      actor.adminId,
      ATTENDANCE_NOW,
      actor.adminId,
      ATTENDANCE_NOW,
    )
    .run()
  assert.equal((await compare()).activeCount, before.activeCount + 1)
  await database
    .prepare('UPDATE membership_pauses SET actual_end_date=?,recovered_days=0 WHERE id=?')
    .bind(TODAY, pauseId)
    .run()
  assert.equal((await compare()).activeCount, before.activeCount)
  await database
    .prepare('UPDATE members SET withdrawn_at=? WHERE id=?')
    .bind(ATTENDANCE_NOW, returned.memberId)
    .run()

  const noPeriod = await attendanceFixture(database, actor)
  await database
    .prepare('UPDATE members SET current_period_id=NULL WHERE id=?')
    .bind(noPeriod.memberId)
    .run()
  assert.equal((await compare()).activeCount, before.activeCount)
  await database
    .prepare('UPDATE members SET withdrawn_at=? WHERE id=?')
    .bind(ATTENDANCE_NOW, noPeriod.memberId)
    .run()
  const foreign = await readAdminDashboard(database, actor, 'rouge-gwangju', TODAY, ATTENDANCE_NOW)
  assert(!foreign.members.some((member) => member.id === fixture.memberId))
  console.log(
    '홈 집계와 회원 상세 상태·실제 하루 출석 대조, 중복/정정·기간 경계·휴회/복귀/취소·환불/재구매/탈퇴 반영 검증 통과.',
  )
}

async function verifyExpirySettings(database: D1Database, actor: MemberActor, other: MemberActor) {
  const origin = 'http://localhost:5173'
  const environment = {
    APP_ENV: 'test',
    AUTH_ENABLED: 'true',
    AUTH_ORIGIN: origin,
    GOOGLE_CLIENT_ID: 'synthetic-local-client',
    TEST_TODAY: '2026-12-26',
    DB: database,
  }
  const csrf = await sessionCsrf(actor.credential)
  const path = (branchId: string) => `/api/admin/dojos/${branchId}/dashboard`
  const request = (
    resource: string,
    current: MemberActor,
    input?: { days: unknown; key: string; csrf?: string },
  ) =>
    adminDashboardResponse(
      new Request(origin + resource, {
        method: input ? 'PUT' : 'GET',
        headers: {
          Origin: origin,
          Cookie: `bjj_admin=${current.credential}`,
          'X-Bjj-Request': '1',
          'X-Bjj-Admin-Version': String(current.version),
          ...(input && {
            'Content-Type': 'application/json',
            'Idempotency-Key': input.key,
            'X-CSRF-Token': input.csrf ?? csrf,
          }),
        },
        body: input ? JSON.stringify({ days: input.days }) : undefined,
      }),
      environment,
      { now: () => new Date(ATTENDANCE_NOW) },
    )
  const settings = `${path(DOJO)}/expiry-settings`
  const foreign = `${path('rouge-gwangju')}/expiry-settings`
  const save = (days: unknown, key = crypto.randomUUID()) => request(settings, actor, { days, key })
  assert.deepEqual(await (await request(settings, actor)).json(), { branchId: DOJO, days: 7 })
  assert.equal((await request(foreign, actor, { days: 30, key: crypto.randomUUID() })).status, 403)
  assert.equal(
    (await request(settings, actor, { days: 14, key: crypto.randomUUID(), csrf: '' })).status,
    403,
  )
  for (const invalid of [undefined, null, 0, 31, 1.5, '14'])
    assert.equal((await save(invalid)).status, 400)

  await assert.rejects(
    database.prepare('UPDATE dojos SET dashboard_expiry_days = 1.5 WHERE id = ?').bind(DOJO).run(),
    /CHECK constraint failed|SQLITE_CONSTRAINT_DATATYPE/,
  )
  assert.deepEqual(await (await request(settings, actor)).json(), { branchId: DOJO, days: 7 })

  const fixtureIds = new Map<string, string>()
  for (const end of ['2026-12-26', '2027-01-02', '2027-01-09', '2027-01-10']) {
    const fixture = await attendanceFixture(database, actor)
    await database
      .prepare('UPDATE membership_periods SET start_date=?, end_date=? WHERE id=?')
      .bind(environment.TEST_TODAY, end, fixture.periodId)
      .run()
    fixtureIds.set(end, fixture.memberId)
  }
  async function dashboard(current: MemberActor, through: string, count: number) {
    const response = await request(path(DOJO), current)
    assert.equal(response.status, 200)
    const result = parseAdminDashboard(await response.json(), DOJO)
    assert.equal(result.expiryThrough, through)
    assert.equal(result.expiringCount, result.members.length)
    assert.deepEqual(
      result.members.map(({ id }) => id).filter((id) => [...fixtureIds.values()].includes(id)),
      [...fixtureIds.values()].slice(0, count),
    )
  }
  await dashboard(actor, '2027-01-02', 2)
  const key = crypto.randomUUID()
  assert.deepEqual(await (await save(14, key)).json(), { branchId: DOJO, days: 14 })
  await dashboard(other, '2027-01-09', 3)
  assert.deepEqual(await (await request(settings, other)).json(), { branchId: DOJO, days: 14 })
  assert.deepEqual(await (await request(foreign, other)).json(), {
    branchId: 'rouge-gwangju',
    days: 7,
  })
  assert.equal((await save(30)).status, 200)
  await dashboard(actor, '2027-01-25', 4)
  assert.equal((await save(1)).status, 200)
  assert.equal((await save(14, key)).status, 200)
  await dashboard(actor, '2026-12-27', 1)
  assert.equal((await save(7)).status, 200)
  for (const memberId of fixtureIds.values()) {
    await database
      .prepare('UPDATE members SET withdrawn_at=? WHERE id=?')
      .bind(ATTENDANCE_NOW, memberId)
      .run()
  }
  console.log(
    '지점별 만료 기간 API·D1 기본값, 권한·CSRF, 지점 격리, 14일 집계 경계와 멱등 재전송 통과.',
  )
}

/** 현재 권한·서버 한국 자정·미리보기 차단·DB 실패와 HTTP 입력 계약을 확인한다. */
export async function verifyAdminDashboardHttp(database: D1Database, rootActor: MemberActor) {
  const origin = 'http://localhost:5173'
  const approvalId = await createAdminAccountStore(database).requestApproval(
    {
      sub: 'synthetic-dashboard-admin',
      email: 'dashboard-admin@example.test',
      name: '현황 검증 관리자',
    },
    ATTENDANCE_NOW,
  )
  const approved = await createAdminManagementStore(database).approve(
    rootActor,
    { requestId: approvalId, role: 'branch_admin', dojoIds: [DOJO] },
    ATTENDANCE_NOW,
  )
  const issued = await createAdminSessionStore(database).issue(approved.id, ATTENDANCE_NOW)
  const actor = { adminId: approved.id, version: approved.version, credential: issued.credential }
  const environment = {
    APP_ENV: 'test',
    AUTH_ENABLED: 'true',
    AUTH_ORIGIN: origin,
    GOOGLE_CLIENT_ID: 'synthetic-local-client',
    DB: database,
  }
  const headers = {
    Origin: origin,
    Cookie: `bjj_admin=${actor.credential}`,
    'X-Bjj-Request': '1',
    'X-Bjj-Admin-Version': String(actor.version),
  }
  const path = `/api/admin/dojos/${DOJO}/dashboard`
  const invoke = (suffix = '', method = 'GET', extraHeaders: Record<string, string> = {}) =>
    adminDashboardResponse(
      new Request(`${origin}${path}${suffix}`, {
        method,
        headers: { ...headers, ...extraHeaders },
      }),
      environment,
      { now: () => new Date(ATTENDANCE_NOW) },
    )
  const response = await invoke('?page=1')
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('Cache-Control'), 'no-store')
  const raw: unknown = await response.json()
  assertRawAdminDashboard(raw)
  verifyRawAdminDashboardGuards(raw)
  assert.deepEqual(
    parseAdminDashboard(raw, DOJO),
    await readAdminDashboard(database, actor, DOJO, TODAY, ATTENDANCE_NOW),
  )
  const expected = await readAdminDashboard(database, actor, DOJO, TODAY, ATTENDANCE_NOW)
  for (const query of ['', '?page=2', '?page=10000']) {
    const legacy = await invoke(query)
    assert.equal(legacy.status, 200)
    const legacyRaw: unknown = await legacy.json()
    assertRawAdminDashboard(legacyRaw)
    assert.deepEqual(parseAdminDashboard(legacyRaw, DOJO), expected)
  }
  for (const query of [
    '?date=2026-10-06',
    '?page=1&page=2',
    '?page=0',
    '?page=01',
    '?page=1.5',
    '?page=10001',
    '?unknown=1',
  ])
    assert.equal((await invoke(query)).status, 400)
  assert.equal((await invoke('', 'POST')).status, 405)
  assert.equal((await invoke('/unknown')).status, 404)
  assert.equal((await invoke('', 'GET', { Origin: 'https://foreign.example' })).status, 403)
  assert.equal((await invoke('', 'GET', { 'X-Bjj-Admin-Version': '999' })).status, 409)
  assert.equal(
    (
      await adminDashboardResponse(new Request(`${origin}${path}`, { headers }), {
        ...environment,
        AUTH_ENABLED: 'false',
      })
    ).status,
    404,
  )
  const foreignResponse = await adminDashboardResponse(
    new Request(`${origin}/api/admin/dojos/rouge-gwangju/dashboard`, { headers }),
    environment,
    { now: () => new Date(ATTENDANCE_NOW) },
  )
  assert.equal(foreignResponse.status, 403)
  const foreignBody = await foreignResponse.text()
  assert(!foreignBody.includes('phone'))
  assert(!foreignBody.includes('01099119918'))
  const failure = new Proxy(database, {
    get(target, property, receiver) {
      if (property === 'withSession')
        return () => {
          throw new Error('합성 DB 실패')
        }
      return Reflect.get(target, property, receiver)
    },
  })
  assert.equal(
    (
      await adminDashboardResponse(
        new Request(`${origin}${path}`, { headers }),
        { ...environment, DB: failure },
        { now: () => new Date(ATTENDANCE_NOW) },
      )
    ).status,
    503,
  )
  await verifyExpirySettings(database, actor, rootActor)
  await database
    .prepare('DELETE FROM admin_dojo_permissions WHERE admin_id=? AND dojo_id=?')
    .bind(actor.adminId, DOJO)
    .run()
  assert.equal((await invoke()).status, 403)
  await assert.rejects(
    () => readAdminDashboard(database, actor, DOJO, TODAY, ATTENDANCE_NOW),
    (error: unknown) => error instanceof AuthError && error.status === 403,
  )
  await database
    .prepare('INSERT INTO admin_dojo_permissions(admin_id,dojo_id,created_at) VALUES(?,?,?)')
    .bind(actor.adminId, DOJO, ATTENDANCE_NOW)
    .run()
  await database
    .prepare('UPDATE admins SET disabled_at=? WHERE id=?')
    .bind(ATTENDANCE_NOW, actor.adminId)
    .run()
  assert.equal((await invoke()).status, 401)
  await database.prepare('UPDATE admins SET disabled_at=NULL WHERE id=?').bind(actor.adminId).run()
  assert.equal(
    (
      await adminDashboardResponse(new Request(`${origin}${path}`, { headers }), environment, {
        now: () => new Date('2026-10-08T00:00:00.000Z'),
      })
    ).status,
    401,
  )

  const midnight = await createAdminSessionStore(database).issue(
    rootActor.adminId,
    '2026-10-07T14:00:00.000Z',
  )
  const midnightActor = { ...rootActor, credential: midnight.credential }
  const fixture = await attendanceFixture(database, rootActor)
  const midnightHeaders = {
    ...headers,
    Cookie: `bjj_admin=${midnightActor.credential}`,
    'X-Bjj-Admin-Version': String(midnightActor.version),
  }
  const readAt = async (now: string) => {
    const response = await adminDashboardResponse(
      new Request(`${origin}${path}`, { headers: midnightHeaders }),
      { ...environment, APP_ENV: 'development', TEST_TODAY: '2000-01-01' },
      { now: () => new Date(now) },
    )
    assert.equal(response.status, 200)
    return parseAdminDashboard(await response.json(), DOJO)
  }
  const lastDay = await readAt('2026-10-07T14:59:59.999Z'),
    nextDay = await readAt('2026-10-07T15:00:00.000Z')
  assert.equal(lastDay.today, TODAY)
  assert.equal(nextDay.today, '2026-10-08')
  assert.equal(lastDay.expiryThrough, '2026-10-14')
  assert.equal(nextDay.expiryThrough, '2026-10-15')
  assert(!lastDay.recentlyExpiredMembers?.some(({ id }) => id === fixture.memberId))
  assert(
    nextDay.recentlyExpiredMembers?.some(
      ({ id, endDate, membershipType }) =>
        id === fixture.memberId && endDate === TODAY && membershipType === 'months',
    ),
  )
  const expectedLast = await createMemberQueryStore(database).find(
    midnightActor,
    DOJO,
    fixture.memberId,
    lastDay.today,
    '2026-10-07T14:59:59.999Z',
  )
  const expectedNext = await createMemberQueryStore(database).find(
    midnightActor,
    DOJO,
    fixture.memberId,
    nextDay.today,
    '2026-10-07T15:00:00.000Z',
  )
  assert.equal(expectedLast?.status, 'active')
  assert.equal(expectedNext?.status, 'expired')
  assert.equal(
    (
      await readAdminDashboard(
        database,
        midnightActor,
        DOJO,
        nextDay.today,
        '2026-10-07T15:00:00.000Z',
      )
    ).activeCount,
    nextDay.activeCount,
  )
  await database
    .prepare('UPDATE members SET withdrawn_at=? WHERE id=?')
    .bind(ATTENDANCE_NOW, fixture.memberId)
    .run()
  await createAdminSessionStore(database).revoke(actor.credential, ATTENDANCE_NOW)
  const revoked = await invoke()
  assert.equal(revoked.status, 401)
  assert.equal(revoked.headers.get('Cache-Control'), 'no-store')
  console.log(
    '홈 HTTP 현재 지점/권한/버전·비활성/회수/만료·Origin·입력·no-store·DB 실패·한국 자정·운영 TEST_TODAY 무시 검증 통과.',
  )
}
