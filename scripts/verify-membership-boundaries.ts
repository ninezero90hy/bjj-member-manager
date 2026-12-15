import assert from 'node:assert/strict'
import type {
  D1Database,
  D1PreparedStatement,
  D1SessionConstraint,
} from '@cloudflare/workers-types'
import { AuthError } from '../workers/auth/http.ts'
import { createAdminSessionStore } from '../workers/auth/sessions.ts'
import type { MemberActor } from '../workers/members/registration.ts'
import { createAdminAttendanceStore } from '../workers/attendance/admin-store.ts'
import { createMembershipAdjustmentStore } from '../workers/memberships/adjustments.ts'
import { createMembershipPauseStore } from '../workers/memberships/pauses.ts'
import { createMembershipPauseResolutionStore } from '../workers/memberships/pause-resolutions.ts'
import { readDatabaseSnapshot } from './database/local-backup.ts'
import { attendanceFixture } from './verify-kiosk-attendance.ts'

const DOJO = 'rouge-suwon'
const TODAY = '2026-10-07'
const NOW = '2026-10-07T00:10:00.000Z'
const REASON = '기간 경계 검증'

/** 실제 D1 저장 조건과 거절 시 원장 보존을 검증한다. */
export async function verifyMembershipBoundaries(database: D1Database, actor: MemberActor) {
  type Fixture = Awaited<ReturnType<typeof attendanceFixture>>
  let number = 9000
  async function fixture() {
    const result = await attendanceFixture(database, actor, `0109911${number}`)
    number += 1
    await database
      .prepare('UPDATE membership_periods SET start_date=?,end_date=? WHERE id=?')
      .bind('2026-10-01', '2026-10-31', result.periodId)
      .run()
    return result
  }
  async function current(f: Fixture) {
    const value = await database
      .prepare(
        `SELECT m.version AS memberVersion,p.id AS periodId,p.version AS periodVersion
      FROM members m JOIN membership_periods p ON p.id=m.current_period_id WHERE m.id=? AND m.dojo_id=?`,
      )
      .bind(f.memberId, DOJO)
      .first<{ memberVersion: number; periodId: string; periodVersion: number }>()
    assert(value)
    return value
  }
  const attendance = createAdminAttendanceStore(database)
  async function checkIn(f: Fixture, key: string) {
    return attendance.checkIn(actor, DOJO, f.memberId, { reason: REASON }, key, TODAY, NOW)
  }
  async function adjust(f: Fixture, startDate: string, endDate: string, key: string) {
    return createMembershipAdjustmentStore(database, 'request').adjust(
      actor,
      DOJO,
      f.memberId,
      { ...(await current(f)), startDate, endDate, reason: REASON },
      key,
      NOW,
    )
  }
  async function schedule(f: Fixture, startDate: string, endDate: string, key: string) {
    return createMembershipPauseStore(database, 'request').register(
      actor,
      DOJO,
      f.memberId,
      { ...(await current(f)), startDate, endDate, expectedToday: TODAY, reason: REASON },
      key,
      NOW,
    )
  }
  async function denied(action: () => Promise<unknown>, expected = 409, detail?: string) {
    const before = await readDatabaseSnapshot(database)
    await assert.rejects(
      action,
      (error: unknown) =>
        error instanceof AuthError &&
        error.status === expected &&
        (!detail || error.message.includes(detail)),
    )
    assert.deepEqual(await readDatabaseSnapshot(database), before)
  }
  async function archivedPeriod(f: Fixture, endDate: string, exhausted = false) {
    await database
      .prepare(
        `INSERT INTO membership_periods
        (id,dojo_id,member_id,start_date,end_date,status,created_at,updated_at,membership_type,weekly_attendance_days,remaining_sessions,sessions_ended_on)
        VALUES (?,?,?,'2026-09-01',?,'active',?,?,'sessions',NULL,0,?)`,
      )
      .bind(crypto.randomUUID(), DOJO, f.memberId, endDate, NOW, NOW, exhausted ? endDate : null)
      .run()
  }
  const archived = await fixture()
  await archivedPeriod(archived, '2026-09-30')
  await denied(() => adjust(archived, '2026-09-30', '2026-10-31', 'boundary-prior-overlap'))
  await denied(() => adjust(archived, '2026-09-10', '2026-09-20', 'boundary-prior-contained'))
  await adjust(archived, '2026-10-01', '2026-11-01', 'boundary-prior-adjacent')

  const sameDay = await fixture()
  await archivedPeriod(sameDay, '2026-10-01', true)
  await denied(() => adjust(sameDay, '2026-09-30', '2026-10-31', 'boundary-exhaustion-earlier'))
  const preservedInput = {
    ...(await current(sameDay)),
    startDate: '2026-10-01',
    endDate: '2026-11-01',
    reason: REASON,
  }
  const preservedStore = createMembershipAdjustmentStore(database, 'request')
  const preserved = await preservedStore.adjust(
    actor,
    DOJO,
    sameDay.memberId,
    preservedInput,
    'boundary-exhaustion-preserved',
    NOW,
  )
  await archivedPeriod(sameDay, '2026-10-02')
  const beforePreservedReplay = await readDatabaseSnapshot(database)
  assert.deepEqual(
    await preservedStore.adjust(
      actor,
      DOJO,
      sameDay.memberId,
      preservedInput,
      'boundary-exhaustion-preserved',
      NOW,
    ),
    preserved,
  )
  assert.deepEqual(await readDatabaseSnapshot(database), beforePreservedReplay)
  const zeroWithoutEnd = await fixture()
  await archivedPeriod(zeroWithoutEnd, '2026-10-01')
  await denied(() => adjust(zeroWithoutEnd, '2026-10-01', '2026-11-01', 'boundary-zero-no-end'))

  // 예약 전에 다른 미환불 기간이 확인되면 현재 버전이 같아도 조정 전체를 거절한다.
  const overlapRace = await fixture()
  const overlapInput = {
    ...(await current(overlapRace)),
    startDate: '2026-10-01',
    endDate: '2026-11-01',
    reason: REASON,
  }
  let overlapIntercepted = false
  let overlapCommitted: Awaited<ReturnType<typeof readDatabaseSnapshot>> | undefined
  const overlapRaceDb = new Proxy(database, {
    get(target, property, receiver) {
      if (property !== 'withSession') return Reflect.get(target, property, receiver)
      return (constraint: D1SessionConstraint) => {
        const session = target.withSession(constraint)
        return new Proxy(session, {
          get(sessionTarget, sessionProperty, sessionReceiver) {
            if (sessionProperty !== 'batch')
              return Reflect.get(sessionTarget, sessionProperty, sessionReceiver)
            return async (statements: D1PreparedStatement[]) => {
              if (statements.length > 3 && !overlapIntercepted) {
                overlapIntercepted = true
                await archivedPeriod(overlapRace, '2026-10-01')
                overlapCommitted = await readDatabaseSnapshot(database)
              }
              return sessionTarget.batch(statements)
            }
          },
        })
      }
    },
  })
  await assert.rejects(
    () =>
      createMembershipAdjustmentStore(overlapRaceDb, 'request').adjust(
        actor,
        DOJO,
        overlapRace.memberId,
        overlapInput,
        'boundary-prior-race',
        NOW,
      ),
    (error: unknown) => error instanceof AuthError && error.status === 409,
  )
  assert(overlapIntercepted && overlapCommitted)
  assert.deepEqual(await readDatabaseSnapshot(database), overlapCommitted)

  const attended = await fixture()
  await checkIn(attended, 'boundary-attendance-original')
  await denied(() => adjust(attended, '2026-10-01', '2026-10-06', 'boundary-date-past'), 400)
  await denied(() => adjust(attended, '2026-10-08', '2026-10-31', 'boundary-attendance-start'))
  await adjust(attended, '2026-10-01', TODAY, 'boundary-attendance-inclusive')
  await denied(() => adjust(attended, '2026-10-01', TODAY, 'boundary-no-op'), 400)

  for (const end of ['2026-10-08', '2026-10-09', '2026-10-10', '2026-10-11']) {
    const f = await fixture()
    await schedule(f, '2026-10-08', '2026-10-10', `boundary-pause-create-${end}`)
    await denied(
      () => adjust(f, '2026-10-01', end, `boundary-pause-end-${end}`),
      409,
      '2026-10-08~2026-10-10',
    )
  }
  const pauseDateBounds = await fixture()
  await denied(
    () => schedule(pauseDateBounds, '2026-10-06', '2026-10-08', 'boundary-pause-retroactive'),
    409,
    '지난 날짜',
  )
  await denied(
    () => schedule(pauseDateBounds, '2026-10-31', '2026-11-01', 'boundary-pause-overrun'),
    409,
    '현재 이용기간',
  )
  await checkIn(pauseDateBounds, 'boundary-pause-with-attendance')
  await denied(() => schedule(pauseDateBounds, TODAY, '2026-10-08', 'boundary-pause-attended'))
  await schedule(pauseDateBounds, '2026-10-31', '2026-10-31', 'boundary-pause-final-day')
  const booked = await fixture()
  await schedule(booked, '2026-10-08', '2026-10-10', 'boundary-pause-first')
  await denied(
    () => schedule(booked, '2026-10-12', '2026-10-14', 'boundary-pause-second'),
    409,
    '2026-10-08~2026-10-10',
  )
  // 진단 시점에 날짜가 바뀌면 전날 끝난 휴회를 아직 열린 휴회로 안내하지 않는다.
  const elapsedPause = await fixture()
  await schedule(elapsedPause, TODAY, TODAY, 'boundary-day-race-pause-first')
  const elapsedInput = {
    ...(await current(elapsedPause)),
    startDate: '2026-10-08',
    endDate: '2026-10-10',
    expectedToday: TODAY,
    reason: REASON,
  }
  const beforeElapsedPause = await readDatabaseSnapshot(database)
  await assert.rejects(
    () =>
      createMembershipPauseStore(database, { today: '2026-10-08' }).register(
        actor,
        DOJO,
        elapsedPause.memberId,
        elapsedInput,
        'boundary-day-race-pause-second',
        NOW,
      ),
    (error: unknown) =>
      error instanceof AuthError &&
      error.code === 'CONFLICT' &&
      error.status === 409 &&
      !error.message.includes(`${TODAY}~${TODAY}`),
  )
  assert.deepEqual(await readDatabaseSnapshot(database), beforeElapsedPause)
  const cancellation = await fixture()
  await checkIn(cancellation, 'boundary-cancel-attendance')
  await schedule(cancellation, '2026-10-12', '2026-10-14', 'boundary-cancel-reservation')
  // 예전 서버가 저장할 수 있었던 휴회 이후 단축 상태를 합성한다.
  await database
    .prepare('UPDATE membership_periods SET end_date=? WHERE id=?')
    .bind('2026-10-08', cancellation.periodId)
    .run()
  const pause = await database
    .prepare('SELECT id FROM membership_pauses WHERE member_id=?')
    .bind(cancellation.memberId)
    .first<{ id: string }>()
  assert(pause)
  await denied(
    async () =>
      createMembershipPauseResolutionStore(database, 'request').resolve(
        actor,
        DOJO,
        cancellation.memberId,
        pause.id,
        'cancel',
        { ...(await current(cancellation)), expectedToday: TODAY, reason: REASON },
        'boundary-cancel-recovery',
        NOW,
      ),
    409,
    TODAY,
  )

  // 과거 저장된 조기 복귀 자료에서도 회수 후 출석 보존을 검사한다.
  const returning = await fixture()
  await checkIn(returning, 'boundary-return-attendance')
  await schedule(returning, '2026-10-08', '2026-10-10', 'boundary-return-pause')
  await database
    .prepare(
      'UPDATE membership_pauses SET requested_start_date=?, actual_start_date=?, granted_days=4 WHERE period_id=?',
    )
    .bind(TODAY, TODAY, returning.periodId)
    .run()
  await database
    .prepare('UPDATE membership_periods SET end_date=? WHERE id=?')
    .bind('2026-10-08', returning.periodId)
    .run()
  const returnPause = await database
    .prepare('SELECT id FROM membership_pauses WHERE member_id=?')
    .bind(returning.memberId)
    .first<{ id: string }>()
  assert(returnPause)
  await denied(
    async () =>
      createMembershipPauseResolutionStore(database, 'request').resolve(
        actor,
        DOJO,
        returning.memberId,
        returnPause.id,
        'return',
        { ...(await current(returning)), expectedToday: TODAY, reason: REASON },
        'boundary-return-recovery',
        NOW,
      ),
    409,
    TODAY,
  )

  const replay = await fixture()
  const payload = {
    ...(await current(replay)),
    startDate: '2026-10-01',
    endDate: TODAY,
    reason: REASON,
  }
  const store = createMembershipAdjustmentStore(database, 'request')
  const saved = await store.adjust(
    actor,
    DOJO,
    replay.memberId,
    payload,
    'boundary-success-retry',
    NOW,
  )
  // 과거에 저장된 출석을 합성하여 성공 이후 조건이 바뀐 재시도를 검증한다.
  await database
    .prepare('UPDATE membership_periods SET end_date=? WHERE id=?')
    .bind('2026-10-31', replay.periodId)
    .run()
  await checkIn(replay, 'boundary-retry-attendance')
  assert.deepEqual(
    await store.adjust(actor, DOJO, replay.memberId, payload, 'boundary-success-retry', NOW),
    saved,
  )
  await denied(
    () =>
      store.adjust(
        { ...actor, credential: 'invalid' },
        DOJO,
        replay.memberId,
        payload,
        'boundary-success-retry',
        NOW,
      ),
    403,
  )

  // 동일한 출석 이탈 요청도 기간이 만료되면 출석일보다 변경 자격을 먼저 거절한다.
  // 당일에는 위에서 출석일 안내를 확인했고, 다음 날에도 같은 키의 성공 결과는 유지한다.
  const later = '2026-10-08T00:10:00.000Z'
  const laterSession = await createAdminSessionStore(database).issue(actor.adminId, later)
  const laterActor = { ...actor, credential: laterSession.credential }
  const expiredInput = {
    ...(await current(attended)),
    startDate: '2026-10-01',
    endDate: '2026-10-06',
    reason: REASON,
  }
  const beforeExpired = await readDatabaseSnapshot(database)
  await assert.rejects(
    () =>
      store.adjust(
        laterActor,
        DOJO,
        attended.memberId,
        expiredInput,
        'boundary-expired-attendance-priority',
        later,
      ),
    (error: unknown) =>
      error instanceof AuthError &&
      error.code === 'CONFLICT' &&
      error.status === 409 &&
      !error.message.includes(TODAY),
  )
  assert.deepEqual(await readDatabaseSnapshot(database), beforeExpired)

  // 요청 시에는 유효하지만 쓰기 예약 시 한국 날짜가 바뀌면 만료된 기간의 출석일을 노출하지 않는다.
  const beforeDayRace = await readDatabaseSnapshot(database)
  await assert.rejects(
    () =>
      createMembershipAdjustmentStore(database, { today: '2026-10-08' }).adjust(
        actor,
        DOJO,
        attended.memberId,
        { ...expiredInput, endDate: '2026-10-08' },
        'boundary-reservation-day-attendance-priority',
        NOW,
      ),
    (error: unknown) =>
      error instanceof AuthError &&
      error.code === 'CONFLICT' &&
      error.status === 409 &&
      !error.message.includes(TODAY),
  )
  assert.deepEqual(await readDatabaseSnapshot(database), beforeDayRace)
  assert.deepEqual(
    await store.adjust(laterActor, DOJO, replay.memberId, payload, 'boundary-success-retry', later),
    saved,
  )
  assert.deepEqual(await readDatabaseSnapshot(database), beforeExpired)

  const racing = await fixture()
  let intercepted = false
  let committed: Awaited<ReturnType<typeof readDatabaseSnapshot>> | undefined
  const concurrent = new Proxy(database, {
    get(target, property, receiver) {
      if (property !== 'withSession') return Reflect.get(target, property, receiver)
      return (constraint: D1SessionConstraint) => {
        const session = target.withSession(constraint)
        return new Proxy(session, {
          get(sessionTarget, sessionProperty, sessionReceiver) {
            if (sessionProperty !== 'batch')
              return Reflect.get(sessionTarget, sessionProperty, sessionReceiver)
            return async (statements: D1PreparedStatement[]) => {
              if (statements.length > 3 && !intercepted) {
                intercepted = true
                await checkIn(racing, 'boundary-race-attendance')
                await database
                  .prepare('UPDATE attendances SET attendance_date=? WHERE member_id=?')
                  .bind('2026-10-08', racing.memberId)
                  .run()
                committed = await readDatabaseSnapshot(database)
              }
              return sessionTarget.batch(statements)
            }
          },
        })
      }
    },
  })
  await assert.rejects(
    async () =>
      createMembershipAdjustmentStore(concurrent, 'request').adjust(
        actor,
        DOJO,
        racing.memberId,
        {
          ...(await current(racing)),
          startDate: '2026-10-01',
          endDate: TODAY,
          reason: REASON,
        },
        'boundary-race-adjustment',
        NOW,
      ),
    (error: unknown) => error instanceof AuthError && error.status === 409,
  )
  assert(intercepted && committed)
  assert.deepEqual(await readDatabaseSnapshot(database), committed)

  // 최초 snapshot 뒤 동일 요청이 먼저 커밋되어 휴회 목록에 나타나더라도 결과를 재확인한다.
  const sameKey = await fixture()
  const sameInput = {
    ...(await current(sameKey)),
    startDate: '2026-10-08',
    endDate: '2026-10-10',
    expectedToday: TODAY,
    reason: REASON,
  }
  let sameReceipt: Awaited<ReturnType<typeof pausesRegister>> | undefined
  async function pausesRegister() {
    return createMembershipPauseStore(database, 'request').register(
      actor,
      DOJO,
      sameKey.memberId,
      sameInput,
      'boundary-same-key-race',
      NOW,
    )
  }
  const retryDatabase = new Proxy(database, {
    get(target, property, receiver) {
      if (property !== 'withSession') return Reflect.get(target, property, receiver)
      return (constraint: D1SessionConstraint) => {
        const session = target.withSession(constraint)
        return new Proxy(session, {
          get(sessionTarget, sessionProperty, sessionReceiver) {
            if (sessionProperty !== 'prepare')
              return Reflect.get(sessionTarget, sessionProperty, sessionReceiver)
            return (sql: string) => {
              const statement = sessionTarget.prepare(sql)
              if (!sql.startsWith('SELECT actual_start_date AS startDate')) return statement
              return new Proxy(statement, {
                get(statementTarget, statementProperty, statementReceiver) {
                  if (statementProperty !== 'bind')
                    return Reflect.get(statementTarget, statementProperty, statementReceiver)
                  return (...values: (string | number | null)[]) => {
                    const bound = statementTarget.bind(...values)
                    return new Proxy(bound, {
                      get(boundTarget, boundProperty, boundReceiver) {
                        if (boundProperty !== 'all')
                          return Reflect.get(boundTarget, boundProperty, boundReceiver)
                        return async () => {
                          assert.equal(sameReceipt, undefined)
                          sameReceipt = await pausesRegister()
                          return boundTarget.all()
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
  const sameResult = await createMembershipPauseStore(retryDatabase, 'request').register(
    actor,
    DOJO,
    sameKey.memberId,
    sameInput,
    'boundary-same-key-race',
    NOW,
  )
  assert(sameReceipt)
  assert.deepEqual(sameResult, sameReceipt)

  await denied(() =>
    createMembershipPauseStore(database, 'request').register(
      actor,
      DOJO,
      sameKey.memberId,
      { ...sameInput, reason: '다른 입력' },
      'boundary-same-key-race',
      NOW,
    ),
  )

  for (const action of ['cancel', 'return'] as const) {
    const f = await fixture()
    await schedule(
      f,
      action === 'cancel' ? '2026-10-08' : TODAY,
      '2026-10-10',
      `boundary-replay-${action}-pause`,
    )
    const row = await database
      .prepare('SELECT id FROM membership_pauses WHERE member_id=?')
      .bind(f.memberId)
      .first<{ id: string }>()
    assert(row)
    const resolutionInput = { ...(await current(f)), expectedToday: TODAY, reason: REASON }
    const key = `boundary-replay-${action}-race`
    const execute = () =>
      createMembershipPauseResolutionStore(database, 'request').resolve(
        actor,
        DOJO,
        f.memberId,
        row.id,
        action,
        resolutionInput,
        key,
        NOW,
      )
    let resolved: Awaited<ReturnType<typeof execute>> | undefined
    const resolutionDatabase = new Proxy(database, {
      get(target, property, receiver) {
        if (property !== 'withSession') return Reflect.get(target, property, receiver)
        return (constraint: D1SessionConstraint) => {
          const session = target.withSession(constraint)
          return new Proxy(session, {
            get(sessionTarget, sessionProperty, sessionReceiver) {
              if (sessionProperty !== 'prepare')
                return Reflect.get(sessionTarget, sessionProperty, sessionReceiver)
              return (sql: string) => {
                const statement = sessionTarget.prepare(sql)
                if (!sql.startsWith('SELECT requested_start_date AS requestedStartDate'))
                  return statement
                return new Proxy(statement, {
                  get(statementTarget, statementProperty, statementReceiver) {
                    if (statementProperty !== 'bind')
                      return Reflect.get(statementTarget, statementProperty, statementReceiver)
                    return (...values: (string | number | null)[]) => {
                      const bound = statementTarget.bind(...values)
                      return new Proxy(bound, {
                        get(boundTarget, boundProperty, boundReceiver) {
                          if (boundProperty !== 'first')
                            return Reflect.get(boundTarget, boundProperty, boundReceiver)
                          return async () => {
                            assert.equal(resolved, undefined)
                            resolved = await execute()
                            return boundTarget.first()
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
    const duplicate = await createMembershipPauseResolutionStore(
      resolutionDatabase,
      'request',
    ).resolve(actor, DOJO, f.memberId, row.id, action, resolutionInput, key, NOW)
    assert(resolved)
    assert.deepEqual(duplicate, resolved)
    await schedule(f, '2026-10-12', '2026-10-13', `boundary-after-${action}`)
    const history = await database
      .prepare('SELECT count(*) AS n FROM membership_pauses WHERE period_id=?')
      .bind(f.periodId)
      .first<{ n: number }>()
    assert.equal(history?.n, 2)
  }
  // 과거 완료된 등록 이력은 열려 있는 휴회로 취급하지 않는다.
  const ended = await fixture()
  await schedule(ended, '2026-10-08', '2026-10-10', 'boundary-ended-pause')
  await database
    .prepare(
      'UPDATE membership_pauses SET requested_start_date=?, requested_end_date=?, actual_start_date=?, actual_end_date=? WHERE period_id=?',
    )
    .bind('2026-10-04', '2026-10-06', '2026-10-04', '2026-10-06', ended.periodId)
    .run()
  await schedule(ended, '2026-10-12', '2026-10-13', 'boundary-after-natural-end')
  const endedCount = await database
    .prepare('SELECT count(*) AS n FROM membership_pauses WHERE period_id=?')
    .bind(ended.periodId)
    .first<{ n: number }>()
  assert.equal(endedCount?.n, 2)

  // 이관 출석(NULL)과 다른 이용기간의 출석은 현재 기간 조정에 영향을 주지 않는다.
  for (const kind of ['unlinked', 'other-period'] as const) {
    const f = await fixture()
    const oldPeriod = crypto.randomUUID()
    if (kind === 'other-period') {
      await database
        .prepare(
          `INSERT INTO membership_periods(id, dojo_id, member_id, start_date, end_date, status, created_at, updated_at)
        VALUES(?,?,?,?,?,'refunded',?,?)`,
        )
        .bind(oldPeriod, DOJO, f.memberId, '2026-10-01', '2026-10-31', NOW, NOW)
        .run()
    }
    const id = crypto.randomUUID()
    await database
      .prepare(
        `INSERT INTO attendances(id, dojo_id, member_id, attendance_date, checked_in_at, source, created_by_admin_id, reason, created_at, contract_period_id, contract_type, weekly_attendance_days, attended_week_days)
      VALUES(?,?,?,?,?,'admin',?,?,?,?,?,?,?)`,
      )
      .bind(
        id,
        DOJO,
        f.memberId,
        '2026-10-08',
        NOW,
        actor.adminId,
        REASON,
        NOW,
        kind === 'unlinked' ? null : oldPeriod,
        kind === 'unlinked' ? null : 'months',
        kind === 'unlinked' ? null : 1,
        kind === 'unlinked' ? null : 1,
      )
      .run()
    await adjust(f, '2026-10-01', TODAY, `boundary-ignore-${kind}`)
    const row = await database
      .prepare('SELECT contract_period_id AS periodId FROM attendances WHERE id=?')
      .bind(id)
      .first<{ periodId: string | null }>()
    assert.equal(row?.periodId, kind === 'unlinked' ? null : oldPeriod)
  }

  // 조회 후 예약 직전에 출석이 먼저 확정되어도 회수 쓰기 전체가 거절된다.
  for (const action of ['cancel', 'return'] as const) {
    const f = await fixture()
    await schedule(
      f,
      action === 'cancel' ? '2026-10-12' : TODAY,
      action === 'cancel' ? '2026-10-14' : '2026-10-10',
      `boundary-recovery-race-pause-${action}`,
    )
    await database
      .prepare('UPDATE membership_periods SET end_date=? WHERE id=?')
      .bind('2026-10-08', f.periodId)
      .run()
    const row = await database
      .prepare('SELECT id FROM membership_pauses WHERE period_id=?')
      .bind(f.periodId)
      .first<{ id: string }>()
    assert(row)
    const input = { ...(await current(f)), expectedToday: TODAY, reason: REASON }
    let called = false
    let savedSnapshot: Awaited<ReturnType<typeof readDatabaseSnapshot>> | undefined
    const raceDb = new Proxy(database, {
      get(target, property, receiver) {
        if (property !== 'withSession') return Reflect.get(target, property, receiver)
        return (constraint: D1SessionConstraint) => {
          const session = target.withSession(constraint)
          return new Proxy(session, {
            get(sessionTarget, sessionProperty, sessionReceiver) {
              if (sessionProperty !== 'batch')
                return Reflect.get(sessionTarget, sessionProperty, sessionReceiver)
              return async (statements: D1PreparedStatement[]) => {
                if (statements.length > 3 && !called) {
                  called = true
                  await database
                    .prepare(
                      `INSERT INTO attendances(id, dojo_id, member_id, attendance_date, checked_in_at, source, created_by_admin_id, reason, created_at, contract_period_id, contract_type, weekly_attendance_days, attended_week_days)
                VALUES(?,?,?,?,?,'admin',?,?,?,?,'months',1,1)`,
                    )
                    .bind(
                      crypto.randomUUID(),
                      DOJO,
                      f.memberId,
                      TODAY,
                      NOW,
                      actor.adminId,
                      REASON,
                      NOW,
                      f.periodId,
                    )
                    .run()
                  savedSnapshot = await readDatabaseSnapshot(database)
                }
                return sessionTarget.batch(statements)
              }
            },
          })
        }
      },
    })
    await assert.rejects(
      () =>
        createMembershipPauseResolutionStore(raceDb, 'request').resolve(
          actor,
          DOJO,
          f.memberId,
          row.id,
          action,
          input,
          `boundary-recovery-race-${action}`,
          NOW,
        ),
      (error: unknown) =>
        error instanceof AuthError && error.status === 409 && error.message.includes(TODAY),
    )
    assert(called && savedSnapshot)
    assert.deepEqual(await readDatabaseSnapshot(database), savedSnapshot)
  }

  // 사유 날짜를 읽기 직전 권한·현재 기간·버전이 바뀌면 이전 정보를 공개하지 않는다.
  for (const kind of ['authority', 'period', 'member-version', 'period-version'] as const) {
    const f = await fixture()
    await checkIn(f, `boundary-diagnostic-attendance-${kind}`)
    await database
      .prepare('UPDATE attendances SET attendance_date=? WHERE member_id=?')
      .bind('2026-10-08', f.memberId)
      .run()
    const initial = {
      ...(await current(f)),
      startDate: '2026-10-01',
      endDate: TODAY,
      reason: REASON,
    }
    const adminId = crypto.randomUUID()
    await database
      .prepare(
        "INSERT INTO admins(id,google_sub,role,created_at,updated_at) VALUES (?,?,'super_admin',?,?)",
      )
      .bind(adminId, adminId, NOW, NOW)
      .run()
    const issued = await createAdminSessionStore(database).issue(adminId, NOW)
    const diagnosticActor = { adminId, credential: issued.credential, version: 1 }
    let called = false
    let savedSnapshot: Awaited<ReturnType<typeof readDatabaseSnapshot>> | undefined
    const diagnosticDb = new Proxy(database, {
      get(target, property, receiver) {
        if (property !== 'withSession') return Reflect.get(target, property, receiver)
        return (constraint: D1SessionConstraint) => {
          const session = target.withSession(constraint)
          return new Proxy(session, {
            get(sessionTarget, sessionProperty, sessionReceiver) {
              if (sessionProperty !== 'prepare')
                return Reflect.get(sessionTarget, sessionProperty, sessionReceiver)
              return (sql: string) => {
                const statement = sessionTarget.prepare(sql)
                if (!sql.includes('(SELECT a.attendance_date FROM attendances')) return statement
                return new Proxy(statement, {
                  get(statementTarget, statementProperty, statementReceiver) {
                    if (statementProperty !== 'bind')
                      return Reflect.get(statementTarget, statementProperty, statementReceiver)
                    return (...values: (string | number | null)[]) => {
                      const bound = statementTarget.bind(...values)
                      return new Proxy(bound, {
                        get(boundTarget, boundProperty, boundReceiver) {
                          if (boundProperty !== 'first')
                            return Reflect.get(boundTarget, boundProperty, boundReceiver)
                          return async () => {
                            assert.equal(called, false)
                            called = true
                            if (kind === 'authority')
                              await database
                                .prepare('UPDATE admins SET disabled_at=? WHERE id=?')
                                .bind(NOW, adminId)
                                .run()
                            if (kind === 'member-version')
                              await database
                                .prepare('UPDATE members SET version=version+1 WHERE id=?')
                                .bind(f.memberId)
                                .run()
                            if (kind === 'period-version')
                              await database
                                .prepare(
                                  'UPDATE membership_periods SET version=version+1 WHERE id=?',
                                )
                                .bind(f.periodId)
                                .run()
                            if (kind === 'period') {
                              const newId = crypto.randomUUID()
                              await database
                                .prepare(
                                  'INSERT INTO membership_periods(id,dojo_id,member_id,start_date,end_date,created_at,updated_at) VALUES(?,?,?,?,?,?,?)',
                                )
                                .bind(newId, DOJO, f.memberId, '2026-10-01', '2026-10-31', NOW, NOW)
                                .run()
                              await database
                                .prepare('UPDATE members SET current_period_id=? WHERE id=?')
                                .bind(newId, f.memberId)
                                .run()
                            }
                            savedSnapshot = await readDatabaseSnapshot(database)
                            return boundTarget.first()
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
    await assert.rejects(
      () =>
        createMembershipAdjustmentStore(diagnosticDb, 'request').adjust(
          diagnosticActor,
          DOJO,
          f.memberId,
          initial,
          `boundary-diagnostic-race-${kind}`,
          NOW,
        ),
      (error: unknown) =>
        error instanceof AuthError &&
        error.status === (kind === 'authority' ? 403 : 409) &&
        !error.message.includes(TODAY),
    )
    assert(called && savedSnapshot)
    assert.deepEqual(await readDatabaseSnapshot(database), savedSnapshot)
  }

  // 열린 휴회 범위를 조회하는 순간 권한이 해제되면 해당 날짜를 공개하지 않는다.
  const openRace = await fixture()
  await schedule(openRace, '2026-10-08', '2026-10-10', 'boundary-open-auth-existing')
  const openInput = {
    ...(await current(openRace)),
    startDate: '2026-10-12',
    endDate: '2026-10-14',
    expectedToday: TODAY,
    reason: REASON,
  }
  const openAdmin = crypto.randomUUID()
  await database
    .prepare(
      "INSERT INTO admins(id,google_sub,role,created_at,updated_at) VALUES (?,?,'super_admin',?,?)",
    )
    .bind(openAdmin, openAdmin, NOW, NOW)
    .run()
  const openSession = await createAdminSessionStore(database).issue(openAdmin, NOW)
  const openActor = { adminId: openAdmin, credential: openSession.credential, version: 1 }
  let openIntercepted = false
  let openSnapshot: Awaited<ReturnType<typeof readDatabaseSnapshot>> | undefined
  const openDb = new Proxy(database, {
    get(target, property, receiver) {
      if (property !== 'withSession') return Reflect.get(target, property, receiver)
      return (constraint: D1SessionConstraint) => {
        const session = target.withSession(constraint)
        return new Proxy(session, {
          get(sessionTarget, sessionProperty, sessionReceiver) {
            if (sessionProperty !== 'prepare')
              return Reflect.get(sessionTarget, sessionProperty, sessionReceiver)
            return (sql: string) => {
              const statement = sessionTarget.prepare(sql)
              if (!sql.includes('SELECT h.actual_start_date AS startDate')) return statement
              return new Proxy(statement, {
                get(statementTarget, statementProperty, statementReceiver) {
                  if (statementProperty !== 'bind')
                    return Reflect.get(statementTarget, statementProperty, statementReceiver)
                  return (...values: (string | number | null)[]) => {
                    const bound = statementTarget.bind(...values)
                    return new Proxy(bound, {
                      get(boundTarget, boundProperty, boundReceiver) {
                        if (boundProperty !== 'first')
                          return Reflect.get(boundTarget, boundProperty, boundReceiver)
                        return async () => {
                          assert.equal(openIntercepted, false)
                          openIntercepted = true
                          await database
                            .prepare('UPDATE admins SET disabled_at=? WHERE id=?')
                            .bind(NOW, openAdmin)
                            .run()
                          openSnapshot = await readDatabaseSnapshot(database)
                          return boundTarget.first()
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
  await assert.rejects(
    () =>
      createMembershipPauseStore(openDb, 'request').register(
        openActor,
        DOJO,
        openRace.memberId,
        openInput,
        'boundary-open-auth-race',
        NOW,
      ),
    (error: unknown) =>
      error instanceof AuthError &&
      error.status === 403 &&
      !error.message.includes('2026-10-08') &&
      !error.message.includes('2026-10-10'),
  )
  assert(openIntercepted && openSnapshot)
  assert.deepEqual(await readDatabaseSnapshot(database), openSnapshot)

  const parallel = await fixture()
  const input = { ...(await current(parallel)), expectedToday: TODAY, reason: REASON }
  let arrivals = 0
  let release = () => {}
  const barrier = new Promise<void>((resolve) => {
    release = resolve
  })
  const barrierDb = new Proxy(database, {
    get(target, property, receiver) {
      if (property !== 'withSession') return Reflect.get(target, property, receiver)
      return (constraint: D1SessionConstraint) => {
        const session = target.withSession(constraint)
        return new Proxy(session, {
          get(sessionTarget, sessionProperty, sessionReceiver) {
            if (sessionProperty !== 'batch')
              return Reflect.get(sessionTarget, sessionProperty, sessionReceiver)
            return async (statements: D1PreparedStatement[]) => {
              if (statements.length > 3) {
                arrivals += 1
                if (arrivals === 2) release()
                await barrier
              }
              return sessionTarget.batch(statements)
            }
          },
        })
      }
    },
  })
  const pauses = createMembershipPauseStore(barrierDb, 'request')
  const results = await Promise.allSettled([
    pauses.register(
      actor,
      DOJO,
      parallel.memberId,
      { ...input, startDate: '2026-10-08', endDate: '2026-10-10' },
      'boundary-parallel-pause-one',
      NOW,
    ),
    pauses.register(
      actor,
      DOJO,
      parallel.memberId,
      { ...input, startDate: '2026-10-12', endDate: '2026-10-14' },
      'boundary-parallel-pause-two',
      NOW,
    ),
  ])
  assert.equal(arrivals, 2)
  assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1)
  assert(
    results.some(
      (result) =>
        result.status === 'rejected' &&
        result.reason instanceof AuthError &&
        result.reason.status === 409,
    ),
  )
  const count = await database
    .prepare('SELECT count(*) AS n FROM membership_pauses WHERE period_id=?')
    .bind(parallel.periodId)
    .first<{ n: number }>()
  assert.equal(count?.n, 1)
  console.log('기간 출석·휴회 경계, 원장 보존·쓰기 경쟁·권한·재시도 검증 통과.')
}
