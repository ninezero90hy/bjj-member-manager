import { describe, expect, it } from 'vitest'
import { parsePurchaseInput, type PurchaseInput } from './membershipPurchase'
import {
  calculateMembershipEndDate,
  defaultMembershipPurchaseStart,
  MembershipPurchaseStartOverlap,
  SessionAdvancePurchaseBlocked,
  hasEndedForRepurchase,
  membershipPurchaseBaseForProduct,
  membershipPurchaseIsPaused,
  planMembershipPurchase,
  seoulDateAt,
} from './membership'
it('횟수권 만료 후 구매는 소진 기록이나 마지막 이용일 경과를 근거로 구분한다', () => {
  const period = {
    startDate: '2026-10-01',
    endDate: '2026-10-31',
    status: 'active',
    terms: { type: 'sessions', remainingSessions: 0 },
  } as const
  expect(hasEndedForRepurchase(period, period.endDate)).toBe(false)
  expect(hasEndedForRepurchase(period, '2026-11-01')).toBe(true)
  expect(hasEndedForRepurchase({ ...period, sessionsEndedOn: '2026-10-10' }, '2026-10-10')).toBe(
    true,
  )
  expect(hasEndedForRepurchase({ ...period, status: 'refunded' }, '2026-11-01')).toBe(false)
  expect(hasEndedForRepurchase(undefined, '2026-11-01')).toBe(false)
})

const examples: [string, number, string][] = [
  ['2026-10-02', 1, '2026-11-01'],
  ['2026-10-02', 3, '2027-01-01'],
  ['2026-10-02', 6, '2027-04-01'],
  ['2027-01-31', 1, '2027-02-28'],
  ['2028-01-31', 1, '2028-02-29'],
  ['2027-01-31', 3, '2027-04-30'],
  ['2027-01-31', 6, '2027-07-30'],
  ['2027-02-01', 1, '2027-02-28'],
  ['2027-02-28', 1, '2027-03-27'],
]
describe('달력 개월 구매 계획', () => {
  it.each(examples)('%s의 %s개월은 %s까지다', (start, months, end) => {
    expect(calculateMembershipEndDate(start, months)).toBe(end)
  })
  it.each([
    ['2027-01-29', '2027-02-28'],
    ['2027-01-30', '2027-02-28'],
    ['2028-01-29', '2028-02-28'],
    ['2028-01-30', '2028-02-29'],
  ])('월말 %s을 한 번 계산한다', (start, end) =>
    expect(calculateMembershipEndDate(start, 1)).toBe(end),
  )
  it('원래 시작일을 유지하고 다음 날부터 구매별로 계산한다', () => {
    const period = { startDate: '2026-10-01', endDate: '2026-10-31', status: 'active' as const }
    const plan = planMembershipPurchase(period, 1, '2026-10-04')
    expect(plan).toMatchObject({
      extending: true,
      periodStartDate: '2026-10-01',
      periodEndDate: '2026-11-30',
      calculatedStartDate: '2026-11-01',
      daysDelta: 30,
    })
    expect(
      planMembershipPurchase({ ...period, endDate: plan.periodEndDate }, 1, '2026-10-04')
        .calculatedStartDate,
    ).toBe('2026-12-01')
    expect(planMembershipPurchase(period, 1, period.endDate).extending).toBe(true)
    expect(
      planMembershipPurchase({ ...period, startDate: '2026-10-20' }, 1, '2026-10-04').extending,
    ).toBe(true)
  })
  it('만료·환불 기간은 오늘부터 새 기간으로 계산한다', () => {
    const expired = { startDate: '2026-09-01', endDate: '2026-10-03', status: 'active' as const }
    expect(planMembershipPurchase(expired, 1, '2026-10-04')).toMatchObject({
      extending: false,
      periodStartDate: '2026-10-04',
      periodEndDate: '2026-11-03',
    })
    expect(
      planMembershipPurchase(
        { ...expired, endDate: '2027-01-01', status: 'refunded' },
        1,
        '2026-10-04',
      ).extending,
    ).toBe(false)
  })
  it('마지막 이용일 당일에 소진된 횟수권의 다음 날 구매는 새 기간을 만든다', () => {
    const exhausted = {
      startDate: '2026-10-01',
      endDate: '2026-12-13',
      sessionsEndedOn: '2026-12-13',
      status: 'active',
      terms: { type: 'sessions', remainingSessions: 0 },
    } as const
    const today = '2026-12-13'
    const dates = { startDate: '2026-12-14', endDate: '2027-01-10' }
    const sessionBase = membershipPurchaseBaseForProduct(exhausted, 'sessions', today)
    expect(planMembershipPurchase(sessionBase, dates, today)).toMatchObject({
      extending: false,
      calculatedStartDate: '2026-12-14',
      periodStartDate: '2026-12-14',
    })
    expect(() =>
      planMembershipPurchase(sessionBase, { ...dates, startDate: today }, today),
    ).toThrow(MembershipPurchaseStartOverlap)
    expect(
      planMembershipPurchase(
        membershipPurchaseBaseForProduct(exhausted, 'months', today),
        1,
        today,
      ),
    ).toMatchObject({ extending: false, periodStartDate: today })
  })

  it('이용 중·시작 전·이관 초기 0회는 횟수권 선구매를 막고 종료 다음 날부터 새 기간을 허용한다', () => {
    const period = {
      startDate: '2026-12-01',
      endDate: '2026-12-20',
      status: 'active',
      terms: { type: 'sessions', remainingSessions: 0 },
    } as const
    const dates = { startDate: '2026-12-21', endDate: '2027-01-10' }
    for (const current of [
      period,
      { ...period, startDate: '2026-12-14' },
      { ...period, terms: { type: 'sessions', remainingSessions: 1 } as const },
    ])
      expect(() => planMembershipPurchase(current, dates, '2026-12-13')).toThrow(
        SessionAdvancePurchaseBlocked,
      )
    expect(() => planMembershipPurchase(period, dates, period.endDate)).toThrow(
      SessionAdvancePurchaseBlocked,
    )
    expect(planMembershipPurchase(period, dates, '2027-01-05')).toMatchObject({
      extending: false,
      periodStartDate: '2026-12-21',
    })
  })

  it('기존 0회 계약은 실제 휴회가 있으면 구매를 제한하고 시작 초안은 계약 경계를 지킨다', () => {
    const today = '2026-12-13'
    const imported = {
      id: 'legacy-session-period',
      productName: null,
      startDate: '2026-12-01',
      endDate: '2026-12-20',
      status: 'active',
      terms: { type: 'sessions', totalSessions: 5, remainingSessions: 0 },
      pauses: [{ startDate: today, endDate: today }],
    } as const
    const membership = { ...imported, pauses: [...imported.pauses] }
    expect(membershipPurchaseIsPaused(membership, today)).toBe(true)
    expect(membershipPurchaseIsPaused(membership, '2026-12-14')).toBe(false)
    expect(membershipPurchaseIsPaused({ ...membership, sessionsEndedOn: today }, today)).toBe(false)
    expect(defaultMembershipPurchaseStart(membership, today)).toBe('2026-12-21')
    expect(defaultMembershipPurchaseStart(undefined, today)).toBe(today)
  })

  it('한국 자정에 오늘이 바뀐다', () => {
    expect(seoulDateAt(new Date('2026-10-03T14:59:59.999Z'))).toBe('2026-10-03')
    expect(seoulDateAt(new Date('2026-10-03T15:00:00.000Z'))).toBe('2026-10-04')
  })
  it('만료 후 이전 종료일 다음 날부터 과거 개월권 기간을 계산한다', () => {
    const period = { startDate: '2025-01-01', endDate: '2025-01-30', status: 'active' as const }
    expect(
      planMembershipPurchase(period, { durationMonths: 1, startDate: '2025-01-31' }, '2026-12-09'),
    ).toMatchObject({
      extending: false,
      periodStartDate: '2025-01-31',
      periodEndDate: '2025-02-28',
    })
    expect(() =>
      planMembershipPurchase(
        period,
        { durationMonths: 1, startDate: period.endDate },
        '2026-12-09',
      ),
    ).toThrow(MembershipPurchaseStartOverlap)
  })
  it.each([0, -1, 1.5, Number.MAX_SAFE_INTEGER])(
    '무효 또는 범위 초과 개월 %s을 거절한다',
    (months) => expect(() => calculateMembershipEndDate('2026-10-01', months)).toThrow(),
  )
  it('무효 날짜와 지원 연도 초과를 거절한다', () => {
    expect(() => calculateMembershipEndDate('2027-02-29', 1)).toThrow()
    expect(() => calculateMembershipEndDate('9999-12-01', 1)).toThrow()
    expect(calculateMembershipEndDate('0001-01-01', 1)).toBe('0001-01-31')
  })
})

describe('횟수권 구매 입력', () => {
  const input = {
    productId: 'product',
    productVersion: 1,
    memberVersion: 1,
    periodId: null,
    periodVersion: null,
    method: 'cash',
    note: '',
    expectedToday: '2026-10-07',
    termsConfirmed: true,
    sessionPurchase: { startDate: '2026-10-07', endDate: '2026-12-31' },
  } satisfies PurchaseInput
  it('명시 0과 누락을 구분한다', () => {
    expect(
      parsePurchaseInput({
        ...input,
        sessionPurchase: { ...input.sessionPurchase, initialRemainingSessions: 0 },
      }).sessionPurchase?.initialRemainingSessions,
    ).toBe(0)
    expect(parsePurchaseInput(input).sessionPurchase?.initialRemainingSessions).toBeUndefined()
  })
  it.each([-1, 0.5, Number.MAX_SAFE_INTEGER + 1, '', null])(
    '무효 초기 횟수 %s를 거절한다',
    (value) => {
      expect(() =>
        parsePurchaseInput({
          ...input,
          sessionPurchase: { ...input.sessionPurchase, initialRemainingSessions: value },
        }),
      ).toThrow()
    },
  )
})
