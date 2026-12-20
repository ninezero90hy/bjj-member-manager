import assert from 'node:assert/strict'
import type { D1Database } from '@cloudflare/workers-types'
import type { MemberActor } from '../workers/members/registration.ts'
import { adminAttendanceResponse } from '../workers/attendance/admin-router.ts'
import { kioskAttendanceResponse } from '../workers/attendance/router.ts'
import { credentialHash, randomCredential } from '../workers/auth/http.ts'
import { sessionCsrf } from '../workers/auth/access.ts'
import { memberManagementResponse } from '../workers/members/router.ts'
import { createMemberQueryStore } from '../workers/members/queries.ts'
import { createMemberRegistrationStore } from '../workers/members/registration.ts'
import { createProductStore } from '../workers/products/store.ts'
import { readSchedules } from '../workers/memberships/schedules.ts'
import { attendanceFixture } from './verify-kiosk-attendance.ts'

const BRANCH = 'rouge-suwon'
const ORIGIN = 'http://localhost:5173'
const MEMBER_URL = `${ORIGIN}/api/admin/dojos/${BRANCH}/members`
const FIRST_DAY = '2026-10-07'
const nowAt = (day: string) => `${day}T00:00:00.000Z`

/** 실제 인증 Workers 경로 및 격리 D1에서 구매 일정과 양방향 주 한도를 검증한다. */
export async function verifyMembershipSchedules(database: D1Database, actor: MemberActor) {
  const hash = await credentialHash(actor.credential)
  const expiry = await database
    .prepare('SELECT expires_at FROM admin_sessions WHERE credential_hash=?')
    .bind(hash)
    .first<string>('expires_at')
  assert(expiry)
  await database
    .prepare('UPDATE admin_sessions SET expires_at=? WHERE credential_hash=?')
    .bind('2027-01-01T00:00:00.000Z', hash)
    .run()
  try {
    const adminHeaders = {
      Origin: ORIGIN,
      Cookie: `bjj_admin=${actor.credential}`,
      'X-CSRF-Token': await sessionCsrf(actor.credential),
      'X-Bjj-Request': '1',
      'X-Bjj-Admin-Version': String(actor.version),
      'Content-Type': 'application/json',
    }
    const environment = {
      DB: database,
      APP_ENV: 'test',
      AUTH_ENABLED: 'true',
      GOOGLE_CLIENT_ID: 'synthetic-local-client',
      AUTH_ORIGIN: ORIGIN,
    }
    const device = await attendanceFixture(database, actor, '01044770068')
    const products = createProductStore(database)
    const memberStore = createMemberRegistrationStore(database)
    const reader = createMemberQueryStore(database)
    const offered = await Promise.all(
      [3, 7].map((limit) =>
        products.create(
          actor,
          BRANCH,
          {
            name: `일정 검증 주 ${limit}일권`,
            type: 'months',
            weeklyAttendanceDays: limit,
            durationMonths: 1,
            isActive: true,
            salesTerms: '',
          },
          `schedule-product-${limit}`,
          nowAt(FIRST_DAY),
        ),
      ),
    )
    async function addMember(label: string, phone: string) {
      const member = await memberStore.register(
        actor,
        BRANCH,
        {
          name: `일정 검증 ${label}`,
          phone,
          registeredDate: FIRST_DAY,
          note: '',
        },
        crypto.randomUUID(),
        nowAt(FIRST_DAY),
      )
      return member.id
    }
    async function mutate(
      memberId: string,
      path: string,
      day: string,
      input: object,
      method = 'POST',
      key = crypto.randomUUID(),
    ) {
      const response = await memberManagementResponse(
        new Request(`${MEMBER_URL}/${memberId}/${path}`, {
          method,
          headers: { ...adminHeaders, 'Idempotency-Key': key },
          body: JSON.stringify(input),
        }),
        { ...environment, TEST_TODAY: day },
        { now: () => new Date(nowAt(day)) },
      )
      return { status: response.status, body: await response.json() }
    }
    async function version(memberId: string, day: string) {
      const member = await reader.find(actor, BRANCH, memberId, day, nowAt(day))
      assert(member)
      return {
        memberVersion: member.version,
        periodVersion: member.currentPeriodVersion ?? null,
        periodId: member.membership?.id ?? null,
      }
    }
    async function buy(memberId: string, productId: string, day = FIRST_DAY) {
      return mutate(memberId, 'purchases', day, {
        ...(await version(memberId, day)),
        productId,
        productVersion: 1,
        method: 'cash',
        note: '',
        termsConfirmed: true,
        expectedToday: day,
      })
    }
    async function change(memberId: string, day: string, dates: object) {
      return mutate(
        memberId,
        'membership-schedule',
        day,
        {
          ...(await version(memberId, day)),
          reason: '일정 검증',
          ...dates,
        },
        'PATCH',
      )
    }
    async function getRows(memberId: string, day = FIRST_DAY) {
      const { periodId } = await version(memberId, day)
      assert(periodId)
      return readSchedules(database.withSession('first-primary'), BRANCH, memberId, periodId)
    }
    async function assertCode(
      response: { status: number; body: unknown },
      status: number,
      code?: string,
    ) {
      assert.equal(response.status, status, JSON.stringify(response.body))
      if (code) {
        assert(response.body && typeof response.body === 'object' && 'code' in response.body)
        assert.equal(response.body.code, code)
      }
    }
    async function attend(memberId: string, day: string, kiosk: boolean) {
      const key = crypto.randomUUID()
      const fixed = { ...environment, TEST_TODAY: day }
      if (!kiosk) {
        const response = await adminAttendanceResponse(
          new Request(`${ORIGIN}/api/admin/dojos/${BRANCH}/members/${memberId}/attendances`, {
            method: 'POST',
            headers: { ...adminHeaders, 'Idempotency-Key': key },
            body: '{"reason":"일정 검증 수동 출석"}',
          }),
          fixed,
          { now: () => new Date(nowAt(day)) },
        )
        return { status: response.status, body: await response.json() }
      }
      const token = randomCredential()
      const { memberVersion } = await version(memberId, day)
      await database
        .prepare(
          `INSERT INTO kiosk_selection_tokens(token_hash,device_id,dojo_id,device_version,lookup_id,member_id,expires_at,member_version)
          VALUES(?,?,?,1,?,?,?,?)`,
        )
        .bind(
          await credentialHash(token),
          device.deviceId,
          BRANCH,
          crypto.randomUUID(),
          memberId,
          `${day}T00:00:30.000Z`,
          memberVersion,
        )
        .run()
      const response = await kioskAttendanceResponse(
        new Request(`${ORIGIN}/api/kiosk/check-ins?branchId=${BRANCH}`, {
          method: 'POST',
          headers: {
            Origin: ORIGIN,
            Cookie: `bjj_kiosk=${device.credential}`,
            'Content-Type': 'application/json',
            'Idempotency-Key': key,
            'X-Bjj-Kiosk-Receipt-Terms': '1',
          },
          body: JSON.stringify({ selectionToken: token }),
        }),
        fixed,
        nowAt(day),
      )
      return { status: response.status, body: await response.json() }
    }

    for (const [index, from] of offered.entries()) {
      const to = offered[1 - index]
      const memberId = await addMember(`전환 ${index}`, `0108811773${index}`)
      await assertCode(await buy(memberId, from.targetId), 200)
      await assertCode(await change(memberId, FIRST_DAY, { endDate: '2026-10-14' }), 200)
      await assertCode(await buy(memberId, to.targetId), 200)
      await assertCode(await buy(memberId, to.targetId), 409, 'MEMBERSHIP_ADVANCE_PURCHASE_BLOCKED')
      for (const [dayIndex, day] of ['2026-10-12', '2026-10-13', '2026-10-14'].entries())
        await assertCode(await attend(memberId, day, dayIndex % 2 === 0), 200)
      const expected = index === 0 ? 200 : 409
      await assertCode(
        await attend(memberId, '2026-10-15', true),
        expected,
        index ? 'MEMBERSHIP_WEEKLY_LIMIT' : undefined,
      )
      await assertCode(
        await attend(memberId, '2026-10-16', false),
        expected,
        index ? 'MEMBERSHIP_WEEKLY_LIMIT' : undefined,
      )
      await assertCode(await attend(memberId, '2026-10-19', false), 200)
      const rows = await database
        .prepare(
          'SELECT attendance_date AS day, weekly_attendance_days AS limitDays FROM attendances WHERE member_id=? ORDER BY attendance_date',
        )
        .bind(memberId)
        .all<{ day: string; limitDays: number }>()
      assert.deepEqual(
        rows.results.map((row) => row.limitDays),
        index === 0 ? [3, 3, 3, 7, 7, 7] : [7, 7, 7, 3],
      )
    }

    const memberId = await addMember('휴회, 공백, 일정 변경', '01088117760')
    await assertCode(await buy(memberId, offered[0].targetId), 200)
    await assertCode(await change(memberId, FIRST_DAY, { endDate: '2026-10-14' }), 200)
    await assertCode(await buy(memberId, offered[1].targetId), 200)
    const [current, upcoming] = await getRows(memberId)
    assert(current && upcoming?.isAdvance)
    await assertCode(
      await change(memberId, FIRST_DAY, { scheduleId: current.id, endDate: '2026-10-15' }),
      409,
    )
    await assertCode(
      await change(memberId, FIRST_DAY, { scheduleId: upcoming.id, endDate: '2026-11-18' }),
      200,
    )
    const pauseInput = {
      ...(await version(memberId, FIRST_DAY)),
      expectedToday: FIRST_DAY,
      startDate: '2026-10-13',
      endDate: '2026-10-14',
      reason: '휴회 경계 검증',
    }
    await assertCode(
      await mutate(memberId, 'pauses', FIRST_DAY, { ...pauseInput, endDate: '2026-10-15' }),
      409,
    )
    const before = await getRows(memberId)
    await database.exec(
      `CREATE TRIGGER schedule_rollback_proof BEFORE INSERT ON membership_schedule_changes WHEN NEW.operation='pause' AND NEW.before_start_date<>NEW.after_start_date BEGIN SELECT RAISE(ABORT, 'schedule rollback proof'); END`,
    )
    try {
      await assertCode(await mutate(memberId, 'pauses', FIRST_DAY, pauseInput), 503)
      assert.deepEqual(await getRows(memberId), before)
      assert.equal(
        await database
          .prepare('SELECT count(*) FROM membership_pauses WHERE member_id=?')
          .bind(memberId)
          .first<number>('count(*)'),
        0,
      )
    } finally {
      await database.exec('DROP TRIGGER schedule_rollback_proof')
    }
    const pauseKey = crypto.randomUUID()
    await assertCode(await mutate(memberId, 'pauses', FIRST_DAY, pauseInput, 'POST', pauseKey), 200)
    await assertCode(await mutate(memberId, 'pauses', FIRST_DAY, pauseInput, 'POST', pauseKey), 200)
    const moved = await getRows(memberId)
    assert.deepEqual(
      moved.map(({ startDate, endDate }) => [startDate, endDate]),
      [
        ['2026-10-07', '2026-10-16'],
        ['2026-10-17', '2026-11-20'],
      ],
    )
    assert.equal(moved[1].protectedEndDate, '2026-11-16')
    await assertCode(await attend(memberId, '2026-10-13', true), 409, 'MEMBERSHIP_PAUSED')
    const pauseId = await database
      .prepare('SELECT id FROM membership_pauses WHERE member_id=?')
      .bind(memberId)
      .first<string>('id')
    assert(pauseId)
    const returningDay = '2026-10-14'
    await assertCode(
      await mutate(memberId, `pauses/${pauseId}/return`, returningDay, {
        ...(await version(memberId, returningDay)),
        expectedToday: returningDay,
        reason: '조기 복귀 검증',
      }),
      200,
    )
    const returned = await getRows(memberId)
    assert.equal(returned[1].startDate, '2026-10-16')
    assert.equal(returned[1].protectedEndDate, '2026-11-15')
    await assertCode(
      await change(memberId, returningDay, { scheduleId: current.id, endDate: returningDay }),
      200,
    )
    await assertCode(await attend(memberId, '2026-10-15', false), 409, 'MEMBERSHIP_NOT_STARTED')
    await assertCode(await attend(memberId, '2026-10-15', true), 409, 'MEMBERSHIP_NOT_STARTED')
    await assertCode(
      await change(memberId, '2026-10-15', {
        scheduleId: upcoming.id,
        startDate: '2026-10-15',
        endDate: '2026-11-14',
      }),
      200,
    )
    await assertCode(await attend(memberId, '2026-10-15', true), 200)
    await assertCode(
      await change(memberId, '2026-10-15', {
        scheduleId: upcoming.id,
        startDate: '2026-10-16',
        endDate: '2026-11-15',
      }),
      409,
    )
    const immutable = await database
      .prepare(
        'SELECT calculated_start_date AS startDate, calculated_end_date AS endDate FROM membership_purchases WHERE id=?',
      )
      .bind(upcoming.purchaseId)
      .first()
    assert.deepEqual(immutable, { startDate: '2026-10-15', endDate: '2026-11-14' })
    console.log(
      '#289 구매 시작 경계, 관리자·키오스크 주 한도, 공백, 휴회 이동·복귀·롤백·재확인 및 구매 원문 검증 통과.',
    )
  } finally {
    await database
      .prepare('UPDATE admin_sessions SET expires_at=? WHERE credential_hash=?')
      .bind(expiry, hash)
      .run()
  }
}
