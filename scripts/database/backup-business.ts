import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import type { D1Database } from '@cloudflare/workers-types'
import { createAdminAccountStore, bootstrapApprovedAdmin } from '../../workers/auth/accounts.ts'
import { createAdminSessionStore } from '../../workers/auth/sessions.ts'
import { AuthError, credentialHash } from '../../workers/auth/http.ts'
import {
  createMemberRegistrationStore,
  type MemberActor,
} from '../../workers/members/registration.ts'
import { correctPaymentDate } from '../../workers/memberships/payment-dates.ts'
import { createMemberQueryStore } from '../../workers/members/queries.ts'
import { createMemberHistoryStore } from '../../workers/members/history.ts'
import { createMembershipPurchaseStore } from '../../workers/memberships/purchases.ts'
import { createMembershipPauseStore } from '../../workers/memberships/pauses.ts'
import { createMembershipPauseResolutionStore } from '../../workers/memberships/pause-resolutions.ts'
import { createMembershipAdjustmentStore } from '../../workers/memberships/adjustments.ts'
import { createMembershipCompensationStore } from '../../workers/memberships/compensations.ts'
import { createMembershipRefundStore } from '../../workers/memberships/refunds.ts'
import { lookupKioskCandidates } from '../../workers/kiosk/lookups.ts'
import type { DeviceIdentity } from '../../workers/devices/access.ts'
import { checkInKiosk } from '../../workers/attendance/store.ts'
import { readAdminDashboard } from '../../workers/dashboard/queries.ts'
import { attendanceFixture, ATTENDANCE_NOW } from '../verify-kiosk-attendance.ts'
import { readDatabaseSnapshot } from './local-backup.ts'

const DOJO = 'rouge-suwon'
const TODAY = '2026-10-07'
const MEMBER_ID = 'fixture-suwon-active'
const ORIGINAL_ATTENDANCE_KEY = 'backup-first-attendance-key'

/** 복구 전후 같은 현재 버전을 읽어 가상 업무 저장의 입력에 사용한다. */
async function currentPeriod(database: D1Database, actor: MemberActor, memberId = MEMBER_ID) {
  const member = await createMemberQueryStore(database).find(
    actor,
    DOJO,
    memberId,
    TODAY,
    ATTENDANCE_NOW,
  )
  assert(member?.membership)
  assert.equal(typeof member.currentPeriodVersion, 'number')
  assert(member.currentPeriodVersion)
  return {
    memberVersion: member.version,
    periodId: member.membership.id,
    periodVersion: member.currentPeriodVersion,
  }
}

/** 공유 번호의 모든 후보 토큰을 실제 조회로 발급하고 검증 대상 회원을 선택한다. */
async function selectBackupMember(
  database: D1Database,
  identity: DeviceIdentity,
  memberId: string,
  lastFour: string,
) {
  const lookup = await lookupKioskCandidates(database, identity, lastFour, ATTENDANCE_NOW)
  for (const candidate of lookup.candidates) {
    const hash = await credentialHash(candidate.selectionToken)
    const row = await database
      .prepare('SELECT member_id FROM kiosk_selection_tokens WHERE token_hash=?')
      .bind(hash)
      .first<{ member_id: string }>()
    if (row?.member_id === memberId) return candidate.selectionToken
  }
  throw new Error('가상 복구 검증 후보를 찾지 못했습니다.')
}

/** 원구매·이전 기간이 있는 가상 회원에 실제 업무 저장·감사·멱등·환불 전 출석을 만든다. */
export async function prepareBackupBusiness(database: D1Database) {
  const requestId = await createAdminAccountStore(database).requestApproval(
    { sub: 'synthetic-backup-admin', email: 'backup@example.invalid', name: '가상 복구 관리자' },
    ATTENDANCE_NOW,
  )
  const adminId = await bootstrapApprovedAdmin(database, requestId, ATTENDANCE_NOW)
  const issued = await createAdminSessionStore(database).issue(adminId, ATTENDANCE_NOW)
  const actor: MemberActor = { adminId, credential: issued.credential, version: 1 }
  const purchaser = await createMemberRegistrationStore(database).register(
    actor,
    DOJO,
    { name: '가상 복구 신규 구매', phone: '01099118813', registeredDate: TODAY, note: '' },
    'backup-new-purchase-member-key',
    ATTENDANCE_NOW,
  )
  await createMembershipPurchaseStore(database, 'request').purchase(
    actor,
    DOJO,
    purchaser.id,
    {
      memberVersion: 1,
      periodId: null,
      periodVersion: null,
      productId: 'rouge-suwon-month-1',
      productVersion: 1,
      method: 'cash',
      note: '가상 복구 결제',
      expectedToday: TODAY,
      actualPaidDate: TODAY,
      termsConfirmed: true,
    },
    'backup-purchase-request-key',
    ATTENDANCE_NOW,
  )
  const paymentId = await database
    .prepare('SELECT id FROM payments WHERE dojo_id=? AND member_id=?')
    .bind(DOJO, purchaser.id)
    .first<string>('id')
  assert(paymentId)
  await correctPaymentDate(
    database,
    actor,
    DOJO,
    purchaser.id,
    paymentId,
    {
      date: '2026-10-06',
      sequence: 0,
      reason: '가상 복구 영수증 확인',
    },
    'backup-payment-date-correction-key',
    ATTENDANCE_NOW,
  )
  await createMembershipPauseStore(database, 'request').register(
    actor,
    DOJO,
    MEMBER_ID,
    {
      ...(await currentPeriod(database, actor)),
      startDate: '2026-10-08',
      endDate: '2026-10-10',
      expectedToday: TODAY,
      reason: '가상 복구 휴회',
    },
    'backup-pause-request-key',
    ATTENDANCE_NOW,
  )
  const pause = await database
    .prepare('SELECT id FROM membership_pauses WHERE member_id=? ORDER BY created_at DESC LIMIT 1')
    .bind(MEMBER_ID)
    .first<{ id: string }>()
  assert(pause)
  await createMembershipPauseResolutionStore(database, 'request').resolve(
    actor,
    DOJO,
    MEMBER_ID,
    pause.id,
    'cancel',
    {
      ...(await currentPeriod(database, actor)),
      expectedToday: TODAY,
      reason: '가상 복구 취소',
    },
    'backup-pause-cancel-request-key',
    ATTENDANCE_NOW,
  )
  await createMembershipCompensationStore(database, 'request').compensate(
    actor,
    DOJO,
    MEMBER_ID,
    {
      ...(await currentPeriod(database, actor)),
      days: 2,
      reason: '가상 복구 보상',
    },
    'backup-compensation-request-key',
    ATTENDANCE_NOW,
  )
  await createMembershipAdjustmentStore(database, 'request').adjust(
    actor,
    DOJO,
    MEMBER_ID,
    {
      ...(await currentPeriod(database, actor)),
      endDate: '2026-10-29',
      reason: '가상 복구 날짜 정정',
    },
    'backup-adjustment-request-key',
    ATTENDANCE_NOW,
  )
  const refundedDevice = await attendanceFixture(database, actor)
  const period = await currentPeriod(database, actor)
  const refundToken = await selectBackupMember(database, refundedDevice.identity, MEMBER_ID, '1001')
  const beforeRefundAttendance = await checkInKiosk(
    database,
    refundedDevice.identity,
    refundToken,
    'backup-before-refund-attendance',
    TODAY,
    ATTENDANCE_NOW,
  )
  assert.equal(beforeRefundAttendance.outcome, 'created')
  await createMembershipRefundStore(database).refund(
    actor,
    DOJO,
    MEMBER_ID,
    {
      ...period,
      refundDate: TODAY,
      reason: '가상 복구 환불 지급 기록',
    },
    'backup-refund-request-key',
    ATTENDANCE_NOW,
  )
  const normalDevice = await attendanceFixture(database, actor)
  await database
    .prepare('UPDATE members SET name=? WHERE id=?')
    .bind('가상 복구 정상', normalDevice.memberId)
    .run()
  const normalToken = await selectBackupMember(
    database,
    normalDevice.identity,
    normalDevice.memberId,
    '9918',
  )
  const firstAttendance = await checkInKiosk(
    database,
    normalDevice.identity,
    normalToken,
    ORIGINAL_ATTENDANCE_KEY,
    TODAY,
    ATTENDANCE_NOW,
  )
  assert.equal(firstAttendance.outcome, 'created')
  const sessionDevice = await attendanceFixture(database, actor, '01099119923')
  const originalSessionEnd = '2026-10-20'
  await database
    .prepare(
      `UPDATE membership_periods SET membership_type='sessions', weekly_attendance_days=NULL,
      remaining_sessions=1, import_source='synthetic-backup', import_total_sessions=1,
      import_initial_remaining_sessions=1, end_date=? WHERE id=?`,
    )
    .bind(originalSessionEnd, sessionDevice.periodId)
    .run()
  const finalSession = await checkInKiosk(
    database,
    sessionDevice.identity,
    sessionDevice.token,
    'backup-final-session-attendance',
    TODAY,
    ATTENDANCE_NOW,
  )
  assert.equal(finalSession.outcome, 'created')
  assert.equal(finalSession.remainingSessions, 0)
  await database
    .prepare(
      "CREATE TRIGGER backup_rehearsal_payment_guard BEFORE UPDATE ON payments BEGIN SELECT RAISE(ABORT, 'synthetic restore guard'); END",
    )
    .run()
  return {
    actor,
    normalDevice: { ...normalDevice, token: normalToken },
    refundedDevice,
    firstAttendance,
    beforeRefundAttendance,
    purchasePayment: { memberId: purchaser.id, paymentId },
    endedSession: {
      memberId: sessionDevice.memberId,
      periodId: sessionDevice.periodId,
      attendanceId: finalSession.attendanceId,
      originalSessionEnd,
    },
  }
}
export type BackupBusinessFixture = Awaited<ReturnType<typeof prepareBackupBusiness>>

/** 모든 가상 회원의 현재 조회·상태·이력과 모든 지점 홈 집계를 원문 대신 해시로 비교한다. */
export async function readBackupBusinessViews(database: D1Database, actor: MemberActor) {
  const members = await database
    .prepare('SELECT id,dojo_id FROM members ORDER BY dojo_id,id')
    .all<{ id: string; dojo_id: string }>()
  const views: unknown[] = []
  for (const member of members.results) {
    const profile = await createMemberQueryStore(database).find(
      actor,
      member.dojo_id,
      member.id,
      TODAY,
      ATTENDANCE_NOW,
    )
    const history = await createMemberHistoryStore(database).read(
      actor,
      member.dojo_id,
      member.id,
      1,
      ATTENDANCE_NOW,
    )
    assert(profile)
    assert(history)
    views.push(profile, history)
  }
  const dojos = await database.prepare('SELECT id FROM dojos ORDER BY id').all<{ id: string }>()
  for (const dojo of dojos.results)
    views.push(await readAdminDashboard(database, actor, dojo.id, TODAY, ATTENDANCE_NOW))
  return createHash('sha256').update(JSON.stringify(views)).digest('hex')
}

/** 복원된 원기록·일수·상태·출석 멱등과 현재 권한 거절을 실제 업무 API 저장소로 재확인한다. */
export async function verifyRestoredBusiness(database: D1Database, fixture: BackupBusinessFixture) {
  const { actor, normalDevice, refundedDevice, firstAttendance, endedSession } = fixture
  const restoredEnd = await database
    .prepare(
      `SELECT period.sessions_ended_on AS endedOn, ending.before_end_date AS originalEnd,
      ending.attendance_id AS attendanceId FROM membership_session_ends ending
      JOIN membership_periods period ON period.id=ending.period_id
      WHERE ending.dojo_id=? AND ending.member_id=? AND ending.period_id=?`,
    )
    .bind(DOJO, endedSession.memberId, endedSession.periodId)
    .first()
  assert.deepEqual(restoredEnd, {
    endedOn: TODAY,
    originalEnd: endedSession.originalSessionEnd,
    attendanceId: endedSession.attendanceId,
  })
  const history = await createMemberHistoryStore(database).read(
    actor,
    DOJO,
    MEMBER_ID,
    1,
    ATTENDANCE_NOW,
  )
  assert(history)
  assert.equal(history.periods.length, 2)
  assert(
    history.purchases.some((purchase) => purchase.id === 'fixture-suwon-active-prior-purchase'),
  )
  assert.equal(history.refunds.length, 1)
  assert(!Object.hasOwn(history.refunds[0] ?? {}, 'amount'))
  assert.equal(history.refunds[0]?.reason, '가상 복구 환불 지급 기록')
  for (const kind of ['pause', 'pause_cancel', 'compensation', 'adjustment', 'refund'])
    assert(history.changes.some((change) => change.kind === kind))
  const purchaseHistory = await createMemberHistoryStore(database).read(
    actor,
    DOJO,
    fixture.purchasePayment.memberId,
    1,
    ATTENDANCE_NOW,
  )
  assert.equal(purchaseHistory?.purchases.length, 1)
  const dateChange = purchaseHistory?.payments.find(
    (payment) => payment.id === fixture.purchasePayment.paymentId,
  )
  assert.equal(dateChange?.actualPaidDate, '2026-10-06')
  assert.equal(dateChange?.dateChanges?.[0]?.beforeDate, TODAY)
  assert.equal(dateChange?.dateChanges?.[0]?.recordedById, actor.adminId)
  const pause = history.pauses.find((pause) => pause.status === 'cancelled')
  assert(pause)
  assert.equal(pause.grantedDays, 3)
  assert.equal(pause.recoveredDays, 3)
  assert.equal(pause.actualStartDate, null)
  const returned = await createMemberHistoryStore(database).read(
    actor,
    DOJO,
    'fixture-suwon-returned-pause',
    1,
    ATTENDANCE_NOW,
  )
  assert(returned)
  assert.equal(returned.pauses[0]?.actualStartDate, '2026-10-04')
  assert.equal(returned.pauses[0]?.actualEndDate, '2026-10-04')
  assert.equal(returned.pauses[0]?.recoveredDays, 2)
  assert.equal(returned.pauses[0]?.status, 'returned')
  const paused = await createMemberQueryStore(database).find(
    actor,
    DOJO,
    'fixture-suwon-paused',
    '2026-10-05',
    ATTENDANCE_NOW,
  )
  assert.equal(paused?.status, 'paused')
  const attendance = await database
    .prepare('SELECT id,checked_in_at FROM attendances WHERE member_id=? ORDER BY checked_in_at,id')
    .bind(MEMBER_ID)
    .all<{ id: string; checked_in_at: string }>()
  assert.deepEqual(attendance.results, [
    { id: 'fixture-attendance', checked_in_at: '2026-10-05T00:00:00.000Z' },
    {
      id: fixture.beforeRefundAttendance.attendanceId,
      checked_in_at: fixture.beforeRefundAttendance.checkedInAt,
    },
  ])
  const replayed = await checkInKiosk(
    database,
    normalDevice.identity,
    normalDevice.token,
    ORIGINAL_ATTENDANCE_KEY,
    TODAY,
    ATTENDANCE_NOW,
  )
  assert.equal(replayed.replayed, true)
  assert.equal(replayed.attendanceId, firstAttendance.attendanceId)
  assert.equal(replayed.checkedInAt, firstAttendance.checkedInAt)
  const duplicated = await Promise.all(
    [1, 2, 3].map((index) =>
      checkInKiosk(
        database,
        normalDevice.identity,
        normalDevice.token,
        `backup-restored-new-key-${index}`,
        TODAY,
        ATTENDANCE_NOW,
      ),
    ),
  )
  for (const outcome of duplicated) {
    assert.equal(outcome.outcome, 'already_checked_in')
    assert.equal(outcome.attendanceId, firstAttendance.attendanceId)
    assert.equal(outcome.checkedInAt, firstAttendance.checkedInAt)
  }
  const count = await database
    .prepare('SELECT count(*) AS total FROM attendances WHERE member_id=?')
    .bind(normalDevice.memberId)
    .first<{ total: number }>()
  assert.equal(count?.total, 1)
  // 확정 7A: 복구된 환불 기간은 새 날짜 정정을 거절하고 전체 원장을 보존한다.
  const beforeRefundedAdjustment = await readDatabaseSnapshot(database)
  const refundedPeriod = await currentPeriod(database, actor)
  await assert.rejects(
    () =>
      createMembershipAdjustmentStore(database, 'request').adjust(
        actor,
        DOJO,
        MEMBER_ID,
        {
          ...refundedPeriod,
          startDate: '2026-10-01',
          endDate: '2027-01-01',
          reason: '가상 복원 후 날짜 정정',
        },
        'backup-restored-adjustment-key',
        ATTENDANCE_NOW,
      ),
    (error: unknown) => error instanceof AuthError && error.code === 'CONFLICT',
  )
  assert.deepEqual(await readDatabaseSnapshot(database), beforeRefundedAdjustment)
  // 복원본이 정상 신규 저장을 수행할 수 있는지도 별도 활성 기간으로 계속 검증한다.
  await createMembershipAdjustmentStore(database, 'request').adjust(
    actor,
    DOJO,
    normalDevice.memberId,
    {
      ...(await currentPeriod(database, actor, normalDevice.memberId)),
      startDate: TODAY,
      endDate: '2027-01-01',
      reason: '가상 복원 후 활성 기간 날짜 정정',
    },
    'backup-restored-active-adjustment-key',
    ATTENDANCE_NOW,
  )
  const restoredActive = await database
    .prepare('SELECT start_date,end_date,version FROM membership_periods WHERE id=?')
    .bind(normalDevice.periodId)
    .first<{ start_date: string; end_date: string; version: number }>()
  assert.deepEqual(restoredActive, { start_date: TODAY, end_date: '2027-01-01', version: 2 })
  const refunded = await createMemberQueryStore(database).find(
    actor,
    DOJO,
    MEMBER_ID,
    TODAY,
    ATTENDANCE_NOW,
  )
  assert.equal(refunded?.status, 'refunded')
  const versions = await currentPeriod(database, actor)
  await assert.rejects(
    () =>
      createMembershipPauseStore(database, 'request').register(
        actor,
        DOJO,
        MEMBER_ID,
        {
          ...versions,
          startDate: TODAY,
          endDate: '2026-10-09',
          expectedToday: TODAY,
          reason: '가상 환불 제한',
        },
        'backup-refunded-pause-request',
        ATTENDANCE_NOW,
      ),
    (error: unknown) => error instanceof AuthError && error.code === 'CONFLICT',
  )
  const currentRefundToken = await selectBackupMember(
    database,
    refundedDevice.identity,
    MEMBER_ID,
    '1001',
  )
  await assert.rejects(
    () =>
      checkInKiosk(
        database,
        refundedDevice.identity,
        currentRefundToken,
        'backup-refunded-attendance-key',
        TODAY,
        ATTENDANCE_NOW,
      ),
    (error: unknown) => error instanceof AuthError && error.code === 'MEMBERSHIP_REFUNDED',
  )
  await assert.rejects(
    () =>
      database.prepare('UPDATE payments SET notes=notes WHERE member_id=?').bind(MEMBER_ID).run(),
    /synthetic restore guard/,
  )
  const ownership = await database
    .prepare(
      'SELECT count(*) AS invalid FROM members m JOIN membership_periods p ON p.id=m.current_period_id WHERE m.dojo_id<>p.dojo_id OR m.id<>p.member_id',
    )
    .first<{ invalid: number }>()
  assert.equal(ownership?.invalid, 0)
  assert.equal(
    await createMemberQueryStore(database).find(
      actor,
      'rouge-gwangju',
      MEMBER_ID,
      TODAY,
      ATTENDANCE_NOW,
    ),
    undefined,
  )
  await database
    .prepare("UPDATE admins SET role='branch_admin' WHERE id=?")
    .bind(actor.adminId)
    .run()
  await database
    .prepare('INSERT INTO admin_dojo_permissions(admin_id,dojo_id,created_at) VALUES(?,?,?)')
    .bind(actor.adminId, DOJO, ATTENDANCE_NOW)
    .run()
  await assert.rejects(
    () => readAdminDashboard(database, actor, 'rouge-gwangju', TODAY, ATTENDANCE_NOW),
    (error: unknown) => error instanceof AuthError && error.code === 'FORBIDDEN',
  )
  assert(await createMemberQueryStore(database).find(actor, DOJO, MEMBER_ID, TODAY, ATTENDANCE_NOW))
  await database
    .prepare('UPDATE admin_sessions SET revoked_at=? WHERE admin_id=?')
    .bind(ATTENDANCE_NOW, actor.adminId)
    .run()
  await assert.rejects(
    () => createMemberQueryStore(database).find(actor, DOJO, MEMBER_ID, TODAY, ATTENDANCE_NOW),
    (error: unknown) => error instanceof AuthError && error.code === 'FORBIDDEN',
  )
}
