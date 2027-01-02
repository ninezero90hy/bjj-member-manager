import assert from 'node:assert/strict'
import type {
  D1Database,
  D1PreparedStatement,
  D1SessionConstraint,
} from '@cloudflare/workers-types'
import { AuthError } from '../workers/auth/http.ts'
import type { MemberActor } from '../workers/members/registration.ts'
import { createMemberChangeStore } from '../workers/members/changes.ts'
import { createMembershipAdjustmentStore } from '../workers/memberships/adjustments.ts'
import { createMembershipCompensationStore } from '../workers/memberships/compensations.ts'
import { createMembershipRefundStore } from '../workers/memberships/refunds.ts'
import { createMembershipPauseStore } from '../workers/memberships/pauses.ts'
import { createMembershipPauseResolutionStore } from '../workers/memberships/pause-resolutions.ts'
import { readDatabaseSnapshot } from './database/local-backup.ts'
import { attendanceFixture } from './verify-kiosk-attendance.ts'

const dojo = 'rouge-suwon'
const today = '2026-10-07'
const now = '2026-10-07T00:00:00.000Z'
const reason = '탈퇴 경계 검증'
type Fixture = Awaited<ReturnType<typeof attendanceFixture>>
type Current = { memberVersion: number; periodId: string; periodVersion: number }
type Mode = 'adjustment' | 'compensation' | 'refund' | 'cancel' | 'return'

/** 기존 성공 재확인, 탈퇴 후 신규 요청, 실제 탈퇴가 먼저 끝나는 예약 경합을 검사한다. */
export async function verifyWithdrawnMembership(database: D1Database, actor: MemberActor) {
  const current = async (fixture: Fixture) => {
    const row = await database
      .prepare(
        'SELECT m.version AS memberVersion, p.id AS periodId, p.version AS periodVersion FROM members m JOIN membership_periods p ON p.id=m.current_period_id WHERE m.id=? AND m.dojo_id=?',
      )
      .bind(fixture.memberId, dojo)
      .first<Current>()
    assert(row)
    return row
  }
  const prepare = async (mode: Mode, label: string) => {
    const fixture = await attendanceFixture(database, actor)
    let pauseId = ''
    if (mode === 'cancel' || mode === 'return') {
      await database
        .prepare("UPDATE membership_periods SET end_date='2026-10-31' WHERE id=?")
        .bind(fixture.periodId)
        .run()
      await createMembershipPauseStore(database, 'request').register(
        actor,
        dojo,
        fixture.memberId,
        {
          ...(await current(fixture)),
          startDate: mode === 'return' ? today : '2026-10-08',
          endDate: '2026-10-10',
          expectedToday: today,
          reason,
        },
        `withdrawn-prepare-${mode}-${label}`,
        now,
      )
      const pause = await database
        .prepare('SELECT id FROM membership_pauses WHERE member_id=? AND period_id=?')
        .bind(fixture.memberId, fixture.periodId)
        .first<{ id: string }>()
      assert(pause)
      pauseId = pause.id
    }
    return { fixture, pauseId }
  }
  const execute = (
    db: D1Database,
    mode: Mode,
    fixture: Fixture,
    input: Current,
    pauseId: string,
    key: string,
    requester: MemberActor = actor,
  ) => {
    if (mode === 'adjustment')
      return createMembershipAdjustmentStore(db, 'request').adjust(
        requester,
        dojo,
        fixture.memberId,
        { ...input, startDate: today, endDate: '2026-10-20', reason },
        key,
        now,
      )
    if (mode === 'compensation')
      return createMembershipCompensationStore(db, 'request').compensate(
        requester,
        dojo,
        fixture.memberId,
        { ...input, days: 2, reason },
        key,
        now,
      )
    if (mode === 'refund')
      return createMembershipRefundStore(db).refund(
        requester,
        dojo,
        fixture.memberId,
        { ...input, refundDate: today, reason },
        key,
        now,
      )
    return createMembershipPauseResolutionStore(db, 'request').resolve(
      requester,
      dojo,
      fixture.memberId,
      pauseId,
      mode,
      { ...input, expectedToday: today, reason },
      key,
      now,
    )
  }
  const withdraw = async (fixture: Fixture, key: string) =>
    createMemberChangeStore(database, 'request').withdraw(
      actor,
      dojo,
      fixture.memberId,
      { version: (await current(fixture)).memberVersion },
      key,
      now,
    )
  // 정책 적용 전에 미해결 휴회를 남기고 탈퇴한 회원도 후속 쓰기를 거절해야 한다.
  async function prepareWithdrawn(target: Awaited<ReturnType<typeof prepare>>, key: string) {
    if (!target.pauseId) {
      await withdraw(target.fixture, key)
      return
    }
    await database
      .prepare('UPDATE members SET withdrawn_at=?, version=version+1 WHERE dojo_id=? AND id=?')
      .bind(now, dojo, target.fixture.memberId)
      .run()
  }
  const conflict = (error: unknown) =>
    error instanceof AuthError && error.code === 'CONFLICT' && error.status === 409
  const modes: Mode[] = ['adjustment', 'compensation', 'refund', 'cancel', 'return']
  for (const mode of modes) {
    const prior = await prepare(mode, 'prior')
    const priorInput = await current(prior.fixture)
    const priorKey = `withdrawn-prior-success-${mode}`
    const success = await execute(
      database,
      mode,
      prior.fixture,
      priorInput,
      prior.pauseId,
      priorKey,
    )
    await withdraw(prior.fixture, `withdrawn-prior-withdraw-${mode}`)
    const beforeReplay = await readDatabaseSnapshot(database)
    assert.deepEqual(
      await execute(database, mode, prior.fixture, priorInput, prior.pauseId, priorKey),
      success,
    )
    assert.deepEqual(await readDatabaseSnapshot(database), beforeReplay)
    await assert.rejects(
      () =>
        execute(database, mode, prior.fixture, priorInput, prior.pauseId, priorKey, {
          ...actor,
          version: actor.version + 1,
        }),
      (error: unknown) =>
        error instanceof AuthError && error.code === 'FORBIDDEN' && error.status === 403,
    )
    await assert.rejects(
      () =>
        execute(
          database,
          mode,
          prior.fixture,
          { ...priorInput, memberVersion: priorInput.memberVersion + 1 },
          prior.pauseId,
          priorKey,
        ),
      conflict,
    )
    assert.deepEqual(await readDatabaseSnapshot(database), beforeReplay)

    const candidate = await prepare(mode, 'new')
    await prepareWithdrawn(candidate, `withdrawn-new-withdraw-${mode}`)
    const beforeNew = await readDatabaseSnapshot(database)
    const latest = await current(candidate.fixture)
    await assert.rejects(
      () =>
        execute(
          database,
          mode,
          candidate.fixture,
          latest,
          candidate.pauseId,
          `withdrawn-new-attempt-${mode}`,
        ),
      conflict,
    )
    assert.deepEqual(await readDatabaseSnapshot(database), beforeNew)

    for (const variant of ['race', 'eligibility'] as const) {
      const race = await prepare(mode, variant)
      const raceInput = await current(race.fixture)
      let intercepted = false
      let afterWithdrawal: Awaited<ReturnType<typeof readDatabaseSnapshot>> | undefined
      const concurrent = new Proxy(database, {
        get(target, property, receiver) {
          if (property !== 'withSession') return Reflect.get(target, property, receiver)
          return (constraint: D1SessionConstraint) => {
            const session = target.withSession(constraint)
            return new Proxy(session, {
              get(session, property, receiver) {
                if (property !== 'batch') return Reflect.get(session, property, receiver)
                return async (statements: D1PreparedStatement[]) => {
                  if (statements.length > 3) {
                    assert.equal(intercepted, false)
                    intercepted = true
                    await prepareWithdrawn(race, `withdrawn-${variant}-withdraw-${mode}`)
                    // 버전 충돌이 아닌 탈퇴 조건 자체도 따로 검증하는 합성 상태다.
                    if (variant === 'eligibility')
                      await database
                        .prepare('UPDATE members SET version=? WHERE id=?')
                        .bind(raceInput.memberVersion, race.fixture.memberId)
                        .run()
                    afterWithdrawal = await readDatabaseSnapshot(database)
                  }
                  return session.batch(statements)
                }
              },
            })
          }
        },
      })
      await assert.rejects(
        () =>
          execute(
            concurrent,
            mode,
            race.fixture,
            raceInput,
            race.pauseId,
            `withdrawn-${variant}-attempt-${mode}`,
          ),
        conflict,
      )
      assert(intercepted && afterWithdrawal)
      assert.deepEqual(await readDatabaseSnapshot(database), afterWithdrawal)
    }
  }
}
