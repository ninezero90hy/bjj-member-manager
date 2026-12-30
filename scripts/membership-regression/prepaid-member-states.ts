import assert from 'node:assert/strict'
import { addDays } from '../../src/domain/membership.ts'
import { expectUnchanged } from './businessState.ts'
import {
  atNoon,
  INITIAL_DAY,
  NEXT_START,
  responseBody,
  type Customer,
  type PrepaidFixture,
  type Product,
} from './prepaid-fixture.ts'

const today = '2027-02-25'
const unavailable = 'MEMBERSHIP_ADVANCE_PURCHASE_BLOCKED'
const paused = 'MEMBERSHIP_PAUSED'
const withdrawn = 'MEMBER_WITHDRAWN'

// 같은 현재권 상태에서 다음 개월권과 횟수권의 자격을 각각 검증한다.
const cases = [
  ['none', 'none', 'none', unavailable],
  ['none', 'withdrawn', 'withdrawn', withdrawn],
  ['months', 'active', 'active', 'allow'],
  ['months', 'upcoming', 'upcoming', unavailable],
  ['months', 'paused', 'paused', paused],
  ['months', 'scheduled', 'active', paused],
  ['months', 'expired', 'expired', unavailable],
  ['months', 'refunded', 'refunded', unavailable],
  ['months', 'withdrawn', 'withdrawn', withdrawn],
  ['months', 'reserved', 'active', 'MEMBERSHIP_RESERVATION_PENDING'],
  ['sessions', 'active', 'active', 'allow'],
  ['sessions', 'upcoming', 'upcoming', unavailable],
  ['sessions', 'paused', 'paused', paused],
  ['sessions', 'scheduled', 'active', paused],
  ['sessions', 'expired', 'expired', unavailable],
  ['sessions', 'refunded', 'refunded', unavailable],
  ['sessions', 'withdrawn', 'withdrawn', withdrawn],
  ['sessions', 'initial-zero', 'expired', unavailable],
  ['sessions', 'exhausted', 'expired', unavailable],
] as const

type StateCase = (typeof cases)[number]
type Offers = { months: Product; sessions: Product; next: Product }

async function preparePause(
  fixture: PrepaidFixture,
  member: Customer,
  kind: StateCase[0],
  scheduled: boolean,
) {
  const version = await fixture.versions(member, today)
  const startDate = scheduled ? '2027-02-26' : today
  const endDate = '2027-02-27'
  const request = () =>
    fixture.send(member, '/pauses', today, {
      ...version,
      startDate,
      endDate,
      expectedToday: today,
      reason: '합성 휴회',
    })
  if (kind === 'months') {
    await responseBody(await request())
    return
  }

  // 신규 횟수권은 휴회를 등록할 수 없다. 과거 휴회가 남은 상태만 별도로 재현한다.
  assert.equal(kind, 'sessions')
  await expectUnchanged(
    fixture.database,
    '횟수권 신규 휴회 차단',
    async () => {
      const body = await responseBody(await request(), 409, 'CONFLICT')
      assert.equal(body.message, '개월권만 휴회를 등록할 수 있습니다.')
    },
    { memberId: member.id, requester: { adminId: fixture.actor.adminId } },
  )
  await fixture.database
    .prepare(
      `INSERT INTO membership_pauses
      (id,dojo_id,member_id,period_id,requested_start_date,requested_end_date,
       actual_start_date,actual_end_date,granted_days,created_by_admin_id,created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    )
    .bind(
      crypto.randomUUID(),
      fixture.branch,
      member.id,
      version.periodId,
      startDate,
      endDate,
      startDate,
      endDate,
      scheduled ? 2 : 3,
      fixture.actor.adminId,
      atNoon(today),
    )
    .run()
}

async function prepareMember(fixture: PrepaidFixture, offers: Offers, scenario: StateCase) {
  const [kind, state, status] = scenario
  const member = await fixture.addMember()
  const startDate = state === 'upcoming' ? NEXT_START : INITIAL_DAY
  const expired = state === 'expired'
  if (kind === 'months') {
    await fixture.buy(member, offers.months, INITIAL_DAY, {
      startDate,
      ...(expired ? { endDate: '2027-02-24', endDateReason: '합성 만료' } : {}),
    })
  }
  if (kind === 'sessions') {
    const initialRemainingSessions = state === 'initial-zero' ? 0 : 1
    const balance =
      state === 'initial-zero' || state === 'exhausted'
        ? { initialRemainingSessions, initialRemainingReason: '합성 이관' }
        : {}
    await fixture.buy(member, offers.sessions, INITIAL_DAY, {
      sessionPurchase: { startDate, endDate: expired ? '2027-02-24' : '2027-03-31', ...balance },
    })
  }

  if (state === 'withdrawn') {
    const { memberVersion } = await fixture.versions(member, today)
    await responseBody(await fixture.send(member, '/withdraw', today, { version: memberVersion }))
  }
  if (state === 'refunded') {
    await responseBody(
      await fixture.send(member, '/refunds', today, {
        ...(await fixture.versions(member, today)),
        refundDate: today,
        reason: '합성 환불',
      }),
    )
  }
  if (state === 'reserved') await fixture.buy(member, offers.next, today, { reserveNext: true })
  if (state === 'scheduled' || state === 'paused') {
    await preparePause(fixture, member, kind, state === 'scheduled')
  }
  if (state === 'exhausted') await fixture.manual(member, atNoon(today))

  const current = await fixture.profile(member, today)
  assert.equal(current.status, status)
  assert.equal(current.membership?.terms?.type ?? 'none', kind)
  if (state === 'reserved') assert.equal(current.reservation?.type, 'membership')
  if (state === 'scheduled') assert.equal(current.reservation?.type, 'pause')
  if (state === 'exhausted' || state === 'initial-zero') {
    const terms = current.membership?.terms
    assert(terms?.type === 'sessions')
    assert.equal(terms.remainingSessions, 0)
    assert.equal(current.membership?.endDate, state === 'exhausted' ? today : '2027-03-31')
  }
  return member
}

export async function verifyPrepaidMemberStates(fixture: PrepaidFixture) {
  const sessionProduct = await fixture.products.create(
    fixture.actor,
    fixture.branch,
    { name: '합성 10회권', type: 'sessions', totalSessions: 10, isActive: true, salesTerms: '' },
    crypto.randomUUID(),
    atNoon(INITIAL_DAY),
  )
  const offers = {
    months: await fixture.product(7),
    next: await fixture.product(3, 3),
    sessions: { id: sessionProduct.targetId, version: sessionProduct.version },
  }
  const checked = new Set<string>()
  let allowed = 0
  for (const scenario of cases) {
    const [kind, state, , expected] = scenario
    const label = `${kind}/${state}`
    try {
      for (const target of ['sessions', 'months'] as const) {
        const key = `${label} → ${target}`
        checked.add(key)
        const member = await prepareMember(fixture, offers, scenario)
        const offer = target === 'months' ? offers.next : offers.sessions
        const changes =
          target === 'months'
            ? { reserveNext: true }
            : { reserveNext: true, sessionReservation: { mode: 'days', value: 30 } }
        if (expected === 'allow') {
          await fixture.buy(member, offer, today, changes)
          const saved = await fixture.profile(member, today)
          assert.equal(saved.reservation?.type, 'membership')
          assert(saved.membership)
          assert.equal(saved.reservation.startDate, addDays(saved.membership.endDate, 1))
          allowed += 1
          continue
        }
        const input = await fixture.purchaseBody(member, offer, today, changes)
        const code = expected
        const result = await expectUnchanged(
          fixture.database,
          key,
          async () => {
            return responseBody(await fixture.send(member, '/purchases', today, input), 409, code)
          },
          { memberId: member.id, requester: { adminId: fixture.actor.adminId } },
        )
        console.log('#370 상태', key, '거절', result.code, '기존 기록 유지')
      }
    } catch (error) {
      throw new Error(`#370 예약 구매 검증 실패 · ${label}`, { cause: error })
    }
  }
  assert.equal(checked.size, 38)
  assert.equal(allowed, 4)
  console.log(
    `#370 회원 상태별 예약 ${checked.size}건 통과 · 허용 ${allowed}건, 정상 차단 ${checked.size - allowed}건. 횟수권 신규 휴회 2건 별도 차단.`,
  )
}
