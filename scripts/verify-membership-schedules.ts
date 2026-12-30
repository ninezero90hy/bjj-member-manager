import { addDays, calculateMembershipEndDate } from '../src/domain/membership.ts'
import { createPurchaseSalesTerms } from '../src/domain/membershipPurchase.ts'
import assert from 'node:assert/strict'
import type { D1Database, D1SessionConstraint } from '@cloudflare/workers-types'
import type { MemberActor } from '../workers/members/registration.ts'
import { createAdminAttendanceStore } from '../workers/attendance/admin-store.ts'
import { mutationDayCondition } from '../workers/business/mutation.ts'
import { adminAttendanceResponse } from '../workers/attendance/admin-router.ts'
import { kioskAttendanceResponse } from '../workers/attendance/router.ts'
import { AuthError, credentialHash, isRecord, randomCredential } from '../workers/auth/http.ts'
import { sessionCsrf } from '../workers/auth/access.ts'
import { memberManagementResponse } from '../workers/members/router.ts'
import { createMemberQueryStore } from '../workers/members/queries.ts'
import { createMemberRegistrationStore } from '../workers/members/registration.ts'
import { createProductStore } from '../workers/products/store.ts'
import { readSchedules } from '../workers/memberships/schedules.ts'
import { attendanceFixture } from './verify-kiosk-attendance.ts'
import { BRANCH, FIRST_DAY, MEMBER_URL, ORIGIN, nowAt } from './membership-regression/fixture.ts'
import { expectUnchanged } from './membership-regression/businessState.ts'
import { verifyRejections } from './membership-regression/verifyRejections.ts'
import {
  verifyNaturalExpiry,
  verifyNaturalStart,
} from './membership-regression/verifyNaturalExpiry.ts'
import { verifyCurrentLifecycle } from './membership-regression/verifyCurrentLifecycle.ts'
import { verifyLifecycle } from './membership-regression/verifyLifecycle.ts'
import { verifyWeeklyTransitions } from './membership-regression/verifyWeeklyTransitions.ts'

/** 일정 조회 직전에 같은 요청의 저장을 한 번 확정해 순서가 정해진 경합을 재현한다. */
function beforeScheduleRead(database: D1Database, finish: () => Promise<void>) {
  let intercepted = false
  return new Proxy(database, {
    get(target, property, receiver) {
      if (property !== 'withSession') return Reflect.get(target, property, receiver)
      return (constraint: D1SessionConstraint) => {
        const session = target.withSession(constraint)
        return new Proxy(session, {
          get(session, property, receiver) {
            if (property !== 'prepare') return Reflect.get(session, property, receiver)
            return (sql: string) => {
              const statement = session.prepare(sql)
              if (!sql.includes('s.protected_end_date AS protectedEndDate')) return statement
              return new Proxy(statement, {
                get(statement, property, receiver) {
                  if (property !== 'bind') return Reflect.get(statement, property, receiver)
                  return (...bindings: unknown[]) => {
                    const bound = statement.bind(...bindings)
                    return new Proxy(bound, {
                      get(bound, property, receiver) {
                        if (property !== 'all') return Reflect.get(bound, property, receiver)
                        return async () => {
                          if (!intercepted) {
                            intercepted = true
                            await finish()
                          }
                          return bound.all()
                        }
                      },
                    })
                  }
                },
              })
            }
          },
        })
      }
    },
  })
}

/** 실제 인증 Workers 경로 및 격리 D1에서 구매 일정과 양방향 주 한도를 검증한다. */
export async function verifyMembershipSchedules(
  database: D1Database,
  actor: MemberActor,
  suite: 'schedule' | 'workbook' = 'schedule',
) {
  const hash = await credentialHash(actor.credential)
  const expiry = await database
    .prepare('SELECT expires_at FROM admin_sessions WHERE credential_hash=?')
    .bind(hash)
    .first<string>('expires_at')
  assert(expiry)
  await database
    .prepare('UPDATE admin_sessions SET expires_at=? WHERE credential_hash=?')
    .bind('2027-01-20T00:00:00.000Z', hash)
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
      key: string = crypto.randomUUID(),
      DB = database,
    ) {
      const response = await memberManagementResponse(
        new Request(`${MEMBER_URL}/${memberId}/${path}`, {
          method,
          headers: { ...adminHeaders, 'Idempotency-Key': key },
          body: JSON.stringify(input),
        }),
        { ...environment, DB, TEST_TODAY: day },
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
    async function buy(memberId: string, productId: string, day = FIRST_DAY, dates: object = {}) {
      return mutate(memberId, 'purchases', day, {
        ...(await version(memberId, day)),
        productId,
        productVersion: 1,
        method: 'cash',
        note: '',
        actualPaidDate: day,
        termsConfirmed: true,
        expectedToday: day,
        ...dates,
      })
    }
    // 옛 선구매 일정을 보존하는 회귀 검증용 과거 자료를 격리 D1에 재현한다.
    async function legacyAdvance(memberId: string, productId: string, day = FIRST_DAY) {
      await assertCode(
        await buy(memberId, productId, day),
        409,
        'MEMBERSHIP_ADVANCE_PURCHASE_BLOCKED',
      )
      const { periodId } = await version(memberId, day)
      assert(periodId)
      const previouslySaved = await getRows(memberId)
      const previousEnd = previouslySaved.at(-1)?.endDate
      assert(previousEnd)
      const start = addDays(previousEnd, 1)
      const end = calculateMembershipEndDate(start, 1)
      const id = crypto.randomUUID()
      const terms = createPurchaseSalesTerms({ durationMonths: 1, salesTerms: '' })
      await database.batch([
        database
          .prepare(
            `INSERT INTO membership_purchases
          (id,dojo_id,member_id,period_id,product_id,product_name_snapshot,duration_months_snapshot,
           sales_terms_snapshot_json,calculated_start_date,calculated_end_date,created_by_admin_id,purchased_at,created_at,membership_type,weekly_attendance_days)
          SELECT ?,dojo_id,?,?,id,name,duration_months,?,?,?,?,?,?,'months',weekly_attendance_days
          FROM membership_products WHERE dojo_id=? AND id=?`,
          )
          .bind(
            id,
            memberId,
            periodId,
            terms,
            start,
            end,
            actor.adminId,
            nowAt(day),
            nowAt(day),
            BRANCH,
            productId,
          ),
        database
          .prepare(
            `INSERT INTO membership_schedules
          (id,dojo_id,member_id,period_id,purchase_id,start_date,end_date,protected_end_date,is_advance)
          VALUES (?,?,?,?,?,?,?,?,1)`,
          )
          .bind(id, BRANCH, memberId, periodId, id, start, end, end),
        database
          .prepare('UPDATE membership_periods SET end_date=?,version=version+1 WHERE id=?')
          .bind(end, periodId),
        database.prepare('UPDATE members SET version=version+1 WHERE id=?').bind(memberId),
      ])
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
    async function attend(
      memberId: string,
      day: string,
      kiosk: boolean,
      terminal = device,
      instant = nowAt(day),
    ) {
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
          { now: () => new Date(instant) },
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
          terminal.deviceId,
          BRANCH,
          crypto.randomUUID(),
          memberId,
          new Date(Date.parse(instant) + 30_000).toISOString(),
          memberVersion,
        )
        .run()
      const response = await kioskAttendanceResponse(
        new Request(`${ORIGIN}/api/kiosk/check-ins?branchId=${BRANCH}`, {
          method: 'POST',
          headers: {
            Origin: ORIGIN,
            Cookie: `bjj_kiosk=${terminal.credential}`,
            'Content-Type': 'application/json',
            'Idempotency-Key': key,
            'X-Bjj-Kiosk-Receipt-Terms': '1',
            'X-Bjj-Kiosk-Receipt-Weekly': '1',
          },
          body: JSON.stringify({ selectionToken: token }),
        }),
        fixed,
        instant,
      )
      return { status: response.status, body: await response.json() }
    }

    if (suite === 'workbook') {
      // A09: 두 가상 회원에게 같은 예약권 초안을 적용해 한국 자정 양쪽 결과를 비교한다.
      for (const [index, instant] of [
        '2026-11-06T14:59:59.000Z',
        '2026-11-06T15:00:00.000Z',
      ].entries()) {
        const memberId = await addMember('A09 예약권 자정 ' + index, `0108811764${index}`)
        await assertCode(await buy(memberId, offered[0].targetId), 200)
        await legacyAdvance(memberId, offered[1].targetId)
        const [, schedule] = await getRows(memberId)
        assert.equal(schedule.startDate, '2026-11-07')
        const draft = {
          ...(await version(memberId, '2026-11-06')),
          scheduleId: schedule.id,
          startDate: '2026-11-08',
          endDate: '2026-12-07',
          reason: '시작일 약속 확인',
          expectedPending: true,
        }
        const request = async () => {
          const result = await memberManagementResponse(
            new Request(`${MEMBER_URL}/${memberId}/membership-schedule`, {
              method: 'PATCH',
              headers: { ...adminHeaders, 'Idempotency-Key': crypto.randomUUID() },
              body: JSON.stringify(draft),
            }),
            environment,
            { now: () => new Date(instant) },
          )
          return { status: result.status, body: await result.json() }
        }
        if (index === 0) {
          await assertCode(await request(), 200)
          assert.equal((await getRows(memberId))[1].startDate, draft.startDate, 'A09 자정 직전')
          continue
        }
        const denied = await expectUnchanged(database, 'A09 자정 이후', request, {
          memberId,
          requester: { adminId: actor.adminId },
        })
        await assertCode(denied, 409, 'CONFLICT')
        assert(isRecord(denied.body) && denied.body.field === 'startDate', 'A09 자정 이후')
      }

      const regression = {
        database,
        actor,
        products,
        offered,
        buy,
        addMember,
        mutate,
        version,
        change,
        assertCode,
        attend,
        legacyAdvance,
        getRows,
        device,
        environment,
        adminHeaders,
      }
      await verifyNaturalExpiry(regression)
      await verifyNaturalStart(regression)
      await verifyLifecycle(regression)
      await verifyCurrentLifecycle(regression)
      await verifyRejections(regression)
      console.log('#319 정상 차단 161건과 시작 전 양수 정정 검증 통과')
      await verifyWeeklyTransitions(regression)
      console.log('#319 날짜별 출석·재구매와 휴회·환불·자정 경계 검증 통과')

      return
    }

    // #307: 두 전환 방향을 이전 출석 0·2·3일과 다음 주 경계에서 독립적으로 확인한다.
    for (const [index, from] of offered.entries()) {
      const to = offered[1 - index]
      const [fromLimit, toLimit] = index === 0 ? [3, 7] : [7, 3]
      for (const priorDays of [0, 2, 3]) {
        const terminal = await attendanceFixture(database, actor, `010447709${index}${priorDays}`)
        const memberId = await addMember(
          `전환 ${index} ${priorDays}`,
          `010881177${index}${priorDays}`,
        )
        await assertCode(await buy(memberId, from.targetId), 200)
        await assertCode(await change(memberId, FIRST_DAY, { endDate: '2026-10-14' }), 200)
        await assertCode(
          await buy(memberId, to.targetId),
          409,
          'MEMBERSHIP_ADVANCE_PURCHASE_BLOCKED',
        )
        const stored: { day: string; limitDays: number }[] = []
        for (const day of ['2026-10-12', '2026-10-13', '2026-10-14'].slice(0, priorDays)) {
          await assertCode(await attend(memberId, day, false), 200)
          stored.push({ day, limitDays: fromLimit })
        }
        await assertCode(await buy(memberId, to.targetId, '2026-10-15'), 200)

        for (const days of [
          ['2026-10-15', '2026-10-16', '2026-10-17', '2026-10-18'],
          ['2026-10-19', '2026-10-20', '2026-10-21', '2026-10-22'],
        ]) {
          const initialCount = days[0] === '2026-10-15' ? priorDays : 0
          for (const [dayIndex, day] of days.entries()) {
            const eligible = initialCount + dayIndex < toLimit
            const kioskFirst = (priorDays + dayIndex) % 2 === 0
            for (const kiosk of [kioskFirst, !kioskFirst]) {
              const result = await attend(memberId, day, kiosk, terminal)
              await assertCode(
                result,
                eligible ? 200 : 409,
                eligible ? undefined : 'MEMBERSHIP_WEEKLY_LIMIT',
              )
            }
            if (eligible) stored.push({ day, limitDays: toLimit })
          }
        }
        const rows = await database
          .prepare(
            'SELECT attendance_date AS day, weekly_attendance_days AS limitDays FROM attendances WHERE member_id=? ORDER BY attendance_date',
          )
          .bind(memberId)
          .all<{ day: string; limitDays: number }>()
        assert.deepEqual(rows.results, stored)
      }
    }

    // 환불 뒤 첫 출석은 같은 주의 이전 출석을 보존하고도 새 기간의 1회부터 센다.
    for (const [index, from] of offered.entries()) {
      const to = offered[1 - index]
      const expectedLimit = index === 0 ? 7 : 3
      const terminal = await attendanceFixture(database, actor, `0104477080${index}`)
      const memberId = await addMember(`환불 전환 ${index}`, `0108811780${index}`)
      const priorDays = ['2026-10-12', '2026-10-13']
      const refundDay = '2026-10-14'
      await assertCode(await buy(memberId, from.targetId), 200)
      for (const day of priorDays) await assertCode(await attend(memberId, day, false), 200)
      await assertCode(
        await mutate(memberId, 'refunds', refundDay, {
          ...(await version(memberId, refundDay)),
          refundDate: refundDay,
          reason: '주간 한도 검증 환불',
        }),
        200,
      )
      await assertCode(await buy(memberId, to.targetId, refundDay), 200)
      const receipt = await attend(memberId, refundDay, true, terminal)
      await assertCode(receipt, 200)
      assert(isRecord(receipt.body))
      assert.equal(receipt.body.attendedWeekDays, 1)
      assert.equal(receipt.body.weeklyAttendanceDays, expectedLimit)
      const rows = await database
        .prepare(
          'SELECT attendance_date AS day, attended_week_days AS attended FROM attendances WHERE member_id=? ORDER BY attendance_date',
        )
        .bind(memberId)
        .all<{ day: string; attended: number }>()
      assert.deepEqual(rows.results, [
        { day: priorDays[0], attended: 1 },
        { day: priorDays[1], attended: 2 },
        { day: refundDay, attended: 1 },
      ])
    }

    // 기존 자료처럼 예약권이 둘인 상태를 만든 뒤 첫 예약권 시작 전 날짜로 검증한다.
    const orderedMember = await addMember('예약권 순서', '01088117907')
    await assertCode(await buy(orderedMember, offered[0].targetId), 200)
    await assertCode(await change(orderedMember, FIRST_DAY, { endDate: '2026-10-14' }), 200)
    await legacyAdvance(orderedMember, offered[1].targetId)
    const firstAdvance = (await getRows(orderedMember))[1]
    await assertCode(
      await change(orderedMember, FIRST_DAY, {
        scheduleId: firstAdvance.id,
        startDate: '2026-11-20',
        endDate: '2026-12-19',
      }),
      200,
    )
    await legacyAdvance(orderedMember, offered[0].targetId, '2026-11-20')
    await assertCode(await attend(orderedMember, '2026-10-13', true), 200)
    const ordered = await getRows(orderedMember)
    const gap = '2026-11-01'
    const inGap = await reader.find(actor, BRANCH, orderedMember, gap, nowAt(gap))
    assert.equal(inGap?.status, 'upcoming')
    await expectUnchanged(
      database,
      '#370 이관 일정 사이 공백에서 예약 구매 차단',
      async () => {
        await assertCode(
          await buy(orderedMember, offered[0].targetId, gap, { reserveNext: true }),
          409,
          'MEMBERSHIP_ADVANCE_PURCHASE_BLOCKED',
        )
      },
      { memberId: orderedMember, requester: { adminId: actor.adminId } },
    )
    await expectUnchanged(
      database,
      '#370 현재 일정 뒤 기존 예약 일정과 겹치면 신규 예약 거절',
      async () => {
        await assertCode(
          await buy(orderedMember, offered[1].targetId, FIRST_DAY, { reserveNext: true }),
          409,
          'MEMBERSHIP_PURCHASE_START_OVERLAP',
        )
      },
      { memberId: orderedMember, requester: { adminId: actor.adminId } },
    )
    const laterAdvance = ordered[2]
    // 이관된 일정과 원구매 정렬이 다른 자료도 날짜가 실제 앞뒤를 결정한다.
    await database
      .prepare('UPDATE membership_purchases SET purchased_at=? WHERE id=?')
      .bind('2026-10-06T00:00:00.000Z', laterAdvance.purchaseId)
      .run()
    const originalPurchaseOrder = await database
      .prepare('SELECT id FROM membership_purchases WHERE member_id=? ORDER BY purchased_at, id')
      .bind(orderedMember)
      .all<{ id: string }>()
    assert.equal(originalPurchaseOrder.results[0]?.id, laterAdvance.purchaseId)
    const retained = () =>
      database
        .batch([
          database
            .prepare('SELECT * FROM membership_purchases WHERE member_id=? ORDER BY id')
            .bind(orderedMember),
          database
            .prepare('SELECT * FROM attendances WHERE member_id=? ORDER BY id')
            .bind(orderedMember),
        ])
        .then((rows) => rows.map((row) => row.results))
    const changeCounts = () =>
      database
        .prepare(
          `SELECT
            (SELECT count(*) FROM membership_period_changes WHERE member_id=? AND kind='adjustment') AS period,
            (SELECT count(*) FROM membership_schedule_changes c JOIN membership_schedules s
              ON s.id=c.schedule_id WHERE s.member_id=? AND c.operation='direct') AS schedule`,
        )
        .bind(orderedMember, orderedMember)
        .first<{ period: number; schedule: number }>()
    const originals = await retained()
    const countBefore = await changeCounts()
    assert(countBefore)
    for (const draft of [
      { scheduleId: firstAdvance.id, startDate: '2027-01-20', endDate: '2027-02-19' },
      { scheduleId: laterAdvance.id, startDate: '2026-10-15', endDate: '2026-11-14' },
      { scheduleId: firstAdvance.id, startDate: '2026-11-21', endDate: '2026-12-20' },
    ]) {
      const result = await change(orderedMember, FIRST_DAY, draft)
      await assertCode(result, 409, 'CONFLICT')
      assert(result.body && typeof result.body === 'object' && 'field' in result.body)
      assert.equal(result.body.field, 'startDate')
    }
    assert.deepEqual(await getRows(orderedMember), ordered)
    assert.deepEqual(await changeCounts(), countBefore)

    const validDates = {
      scheduleId: firstAdvance.id,
      startDate: '2026-11-19',
      endDate: '2026-12-18',
    }
    const stale = {
      ...(await version(orderedMember, FIRST_DAY)),
      ...validDates,
      reason: '오래된 일정 조정',
    }
    await assertCode(await change(orderedMember, FIRST_DAY, validDates), 200)
    await assertCode(
      await mutate(orderedMember, 'membership-schedule', FIRST_DAY, stale, 'PATCH'),
      409,
      'CONFLICT',
    )
    const started = await change(orderedMember, '2026-11-19', {
      scheduleId: firstAdvance.id,
      startDate: '2026-11-19',
      endDate: '2026-12-19',
      expectedPending: true,
    })
    await assertCode(started, 409, 'CONFLICT')
    assert(started.body && typeof started.body === 'object' && 'field' in started.body)
    assert.equal(started.body.field, 'startDate')
    assert.deepEqual(await getRows(orderedMember), [
      ordered[0],
      {
        ...ordered[1],
        startDate: validDates.startDate,
        endDate: validDates.endDate,
        protectedEndDate: validDates.endDate,
      },
      ordered[2],
    ])
    assert.deepEqual(await changeCounts(), {
      period: countBefore.period + 1,
      schedule: countBefore.schedule + 1,
    })
    assert.deepEqual(await retained(), originals)
    await assertCode(
      await change(orderedMember, '2026-11-19', {
        scheduleId: firstAdvance.id,
        endDate: '2026-12-19',
      }),
      200,
    )

    const memberId = await addMember('휴회, 공백, 일정 변경', '01088117760')
    await assertCode(await buy(memberId, offered[0].targetId), 200)
    await assertCode(await change(memberId, FIRST_DAY, { endDate: '2026-10-14' }), 200)
    await legacyAdvance(memberId, offered[1].targetId)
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
    const replayMember = await addMember('동시 재확인', '01088117762')
    await assertCode(await buy(replayMember, offered[0].targetId), 200)
    const direct = {
      ...(await version(replayMember, FIRST_DAY)),
      endDate: '2026-10-14',
      reason: '동시 저장 결과 확인',
    }
    const directKey = crypto.randomUUID()
    const directRace = beforeScheduleRead(database, async () => {
      await assertCode(
        await mutate(replayMember, 'membership-schedule', FIRST_DAY, direct, 'PATCH', directKey),
        200,
      )
    })
    await assertCode(
      await mutate(
        replayMember,
        'membership-schedule',
        FIRST_DAY,
        direct,
        'PATCH',
        directKey,
        directRace,
      ),
      200,
    )
    const renewalDay = '2026-10-15'
    const purchase = {
      ...(await version(replayMember, renewalDay)),
      productId: offered[1].targetId,
      productVersion: 1,
      method: 'cash',
      note: '',
      actualPaidDate: renewalDay,
      termsConfirmed: true,
      expectedToday: renewalDay,
    }
    const purchaseKey = crypto.randomUUID()
    const purchases = await Promise.all(
      [1, 2].map(() =>
        mutate(replayMember, 'purchases', renewalDay, purchase, 'POST', purchaseKey),
      ),
    )
    for (const result of purchases) await assertCode(result, 200)
    assert.deepEqual(purchases[0].body, purchases[1].body)
    assert.equal((await getRows(replayMember, renewalDay)).length, 1)
    assert.equal(
      await database
        .prepare(
          `SELECT count(*) FROM membership_schedule_changes c JOIN membership_schedules s
        ON s.id=c.schedule_id WHERE s.member_id=?`,
        )
        .bind(replayMember)
        .first('count(*)'),
      1,
    )
    const crossingDay = createAdminAttendanceStore(
      database,
      mutationDayCondition({ expectedToday: renewalDay, testToday: '2026-10-16' }),
    )
    await assert.rejects(
      () =>
        crossingDay.checkIn(
          actor,
          BRANCH,
          replayMember,
          { reason: '자정 경합 검증' },
          crypto.randomUUID(),
          renewalDay,
          nowAt(renewalDay),
        ),
      (error: unknown) => error instanceof AuthError && error.status === 409,
    )
    assert.equal(
      await database
        .prepare('SELECT count(*) FROM attendances WHERE member_id=?')
        .bind(replayMember)
        .first('count(*)'),
      0,
    )
    const occupiedMember = await addMember('휴회 회수 출석 보존', '01088117763')
    await assertCode(await buy(occupiedMember, offered[0].targetId), 200)
    await assertCode(await change(occupiedMember, FIRST_DAY, { endDate: '2026-10-14' }), 200)
    await legacyAdvance(occupiedMember, offered[1].targetId)
    await assertCode(
      await mutate(occupiedMember, 'pauses', FIRST_DAY, {
        ...(await version(occupiedMember, FIRST_DAY)),
        expectedToday: FIRST_DAY,
        startDate: '2026-10-13',
        endDate: '2026-10-14',
        reason: '연결 출석 유지 검증',
      }),
      200,
    )
    // Synthetic future attendance reproduces a recovery request with incompatible existing history.
    await assertCode(await attend(occupiedMember, '2026-10-16', false), 200)
    const occupiedPause = await database
      .prepare('SELECT id FROM membership_pauses WHERE member_id=?')
      .bind(occupiedMember)
      .first<string>('id')
    const beforeConflict = await getRows(occupiedMember)
    await assertCode(
      await mutate(occupiedMember, `pauses/${occupiedPause}/cancel`, FIRST_DAY, {
        ...(await version(occupiedMember, FIRST_DAY)),
        expectedToday: FIRST_DAY,
        reason: '연결 출석이 있는 취소 검증',
      }),
      409,
    )
    assert.deepEqual(await getRows(occupiedMember), beforeConflict)

    const legacyMember = await addMember('기존 예약에 새 예약 차단', '01000002739')
    await assertCode(await buy(legacyMember, offered[0].targetId), 200)
    await legacyAdvance(legacyMember, offered[1].targetId)
    const legacyRows = await getRows(legacyMember)
    const legacyPending = legacyRows.at(-1)
    assert(legacyPending?.isAdvance)
    const reservationProduct = await products.create(
      actor,
      BRANCH,
      { name: '가상 3회권', type: 'sessions', totalSessions: 3, isActive: true, salesTerms: '' },
      crypto.randomUUID(),
      nowAt(FIRST_DAY),
    )
    const sessionReservation = {
      reserveNext: true,
      sessionReservation: { mode: 'days', value: 30 },
    }
    await assertCode(
      await buy(legacyMember, offered[0].targetId, FIRST_DAY, { reserveNext: true }),
      409,
      'MEMBERSHIP_PURCHASE_START_OVERLAP',
    )
    await assertCode(
      await buy(legacyMember, reservationProduct.targetId, FIRST_DAY, sessionReservation),
      409,
      'MEMBERSHIP_PURCHASE_START_OVERLAP',
    )
    assert.deepEqual(await getRows(legacyMember), legacyRows)
    const purchaseCount = await database
      .prepare('SELECT count(*) AS count FROM membership_purchases WHERE member_id=?')
      .bind(legacyMember)
      .first<number>('count')
    assert.equal(purchaseCount, 2)
    await assertCode(
      await buy(
        legacyMember,
        reservationProduct.targetId,
        legacyPending.startDate,
        sessionReservation,
      ),
      200,
    )
    const reserved = await reader.find(
      actor,
      BRANCH,
      legacyMember,
      legacyPending.startDate,
      nowAt(legacyPending.startDate),
    )
    assert.equal(reserved?.reservation?.startDate, addDays(legacyPending.endDate, 1))
    console.log(
      '#289 구매 시작 경계, 관리자·키오스크 주 한도, 휴회 및 구매 원문과 #379 기존 선구매의 추가 예약 차단 검증 통과.',
    )
  } finally {
    await database
      .prepare('UPDATE admin_sessions SET expires_at=? WHERE credential_hash=?')
      .bind(expiry, hash)
      .run()
  }
}
