import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  addDays,
  attendanceInstantOnSeoulDate,
  calendarMonthsBefore,
  daysUntil,
  evaluateAttendanceMembership,
  evaluatePauseRequest,
  getMembershipStatus,
  getRenewalStartDate,
  maskName,
  phoneLastFour,
  seoulDateAt,
  todayInSeoul,
} from './membership'
import type { AttendanceMembershipEvaluation } from './membership'
import type { CurrentMembership, Member, MembershipPauseInterval } from './types'

const member: Member = {
  id: 'test-member',
  branchId: 'branch-test',
  name: '가상회원',
  phone: '01000000007',
  belt: '화이트',
  stripes: 0,
  note: '',
}

function withMembership(
  startDate: string,
  endDate: string,
  overrides: Partial<CurrentMembership> = {},
): Member {
  return {
    ...member,
    membership: {
      id: 'test-membership',
      productName: '테스트 회원권',
      startDate,
      endDate,
      status: 'active',
      pauses: [],
      ...overrides,
    },
  }
}

afterEach(() => {
  vi.useRealTimers()
})

describe('membership calendar dates', () => {
  it.each([
    ['2026-10-07T15:00:00.123Z', '2026-10-07', '2026-10-06T15:00:00.123Z'],
    ['2026-10-07T14:30:00Z', '1988-07-01', '1988-07-01T00:00:00.000Z'],
  ])('keeps a fixed attendance instant within its Seoul date', (now, date, expected) => {
    const checkedInAt = attendanceInstantOnSeoulDate(new Date(now), date)
    expect(checkedInAt).toBe(expected)
    expect(seoulDateAt(new Date(checkedInAt))).toBe(date)
  })

  it('handles leap days, month boundaries, and reverse arithmetic', () => {
    expect(addDays('2024-02-28', 1)).toBe('2024-02-29')
    expect(addDays('2024-02-28', 2)).toBe('2024-03-01')
    expect(addDays('2025-02-28', 1)).toBe('2025-03-01')
    expect(addDays('2026-01-01', -1)).toBe('2025-12-31')
    expect(daysUntil('2024-03-01', '2024-02-28')).toBe(2)
    expect(daysUntil('2026-10-03', '2026-10-04')).toBe(-1)
  })

  it('uses calendar days around daylight saving changes', () => {
    expect(addDays('2026-03-08', 1)).toBe('2026-03-09')
    expect(daysUntil('2026-11-02', '2026-10-31')).toBe(2)
  })

  it.each([
    '2026-02-29',
    '2026-04-31',
    '2026-13-01',
    '2026-00-01',
    '2026-1-01',
    '0000-01-01',
    'hello',
  ])('rejects invalid calendar date %s', (date) => {
    expect(() => addDays(date, 1)).toThrow(/Invalid calendar date/)
  })

  it('rejects noninteger offsets and out-of-range dates', () => {
    expect(() => addDays('2026-10-04', 0.5)).toThrow(/safe integer/)
    expect(() => addDays('9999-12-31', 1)).toThrow(/supported years/)
    expect(() => addDays('0001-01-01', -1)).toThrow(/supported years/)
  })
})

describe('출석 조회의 달력 개월 역산', () => {
  it.each([
    ['2026-10-12', 0, '2026-10-12'],
    ['2026-10-12', 1, '2026-09-12'],
    ['2026-10-12', 3, '2026-07-12'],
    ['2026-10-12', 6, '2026-04-12'],
    ['2026-10-12', 12, '2025-10-12'],
    ['2027-03-31', 1, '2027-02-28'],
    ['2028-03-31', 1, '2028-02-29'],
    ['2027-05-31', 3, '2027-02-28'],
    ['2028-02-29', 12, '2027-02-28'],
    ['2027-01-31', 3, '2026-10-31'],
    ['2027-01-01', 1, '2026-12-01'],
    ['0001-01-01', 0, '0001-01-01'],
  ])('%s에서 %i개월 역산한 날짜는 %s이다', (date, months, expected) => {
    expect(calendarMonthsBefore(date, months)).toBe(expected)
  })

  it.each([-1, 0.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER])(
    '유효하지 않은 개월 수 %s를 거절한다',
    (months) => expect(() => calendarMonthsBefore('2026-10-12', months)).toThrow(),
  )

  it('유효하지 않은 날짜와 지원 연도를 벗어나는 역산을 거절한다', () => {
    expect(() => calendarMonthsBefore('2027-02-29', 1)).toThrow(/Invalid calendar date/)
    expect(() => calendarMonthsBefore('0001-01-01', 1)).toThrow(/지원 연도/)
  })
})

describe('Korean operating date', () => {
  it('switches dates at Korean midnight, independently of the host timezone', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-10-03T14:59:59.000Z'))
    expect(todayInSeoul()).toBe('2026-10-03')
    vi.setSystemTime(new Date('2026-10-03T15:00:00.000Z'))
    expect(todayInSeoul()).toBe('2026-10-04')
  })

  it.each([
    ['2026-12-31', '2027-01-01'],
    ['2028-02-28', '2028-02-29'],
    ['2028-02-29', '2028-03-01'],
  ])('reads the current clock across the Korean %s → %s boundary', (before, after) => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(`${before}T14:59:59.999Z`))
    expect(todayInSeoul()).toBe(before)
    vi.setSystemTime(new Date(`${before}T15:00:00.000Z`))
    expect(todayInSeoul()).toBe(after)
    vi.setSystemTime(new Date(`${before}T14:59:59.999Z`))
    expect(todayInSeoul()).toBe(before)
  })
})

describe('membership status', () => {
  it('only requires membership information to determine kiosk candidate status', () => {
    const { membership } = withMembership('2026-10-01', '2026-10-30')

    expect(getMembershipStatus({ membership }, '2026-10-04')).toBe('active')
    expect(getMembershipStatus({}, '2026-10-04')).toBe('none')
  })

  it('allows both the start date and the last day of a membership', () => {
    const activeMember = withMembership('2026-10-01', '2026-10-30')
    expect(getMembershipStatus(activeMember, '2026-10-01')).toBe('active')
    expect(getMembershipStatus(activeMember, '2026-10-30')).toBe('active')
    expect(getMembershipStatus(activeMember, '2026-10-31')).toBe('expired')
  })

  it('applies zero sessions after the start boundary and before actual pauses', () => {
    const startDate = '2026-12-01'
    const endDate = '2026-12-20'
    const pauses = [{ startDate: '2026-12-12', endDate: '2026-12-14' }]
    const emptyTerms = { type: 'sessions', totalSessions: 5, remainingSessions: 0 } as const
    const empty = withMembership(startDate, endDate, { terms: emptyTerms, pauses })
    const positive = withMembership(startDate, endDate, {
      terms: { ...emptyTerms, remainingSessions: 1 },
      pauses,
    })
    const refunded = withMembership(startDate, endDate, { terms: emptyTerms, status: 'refunded' })

    expect(getMembershipStatus(empty, '2026-11-30')).toBe('upcoming')
    expect(getMembershipStatus(empty, startDate)).toBe('expired')
    expect(getMembershipStatus(empty, '2026-12-13')).toBe('expired')
    expect(getMembershipStatus(empty, endDate)).toBe('expired')
    expect(getMembershipStatus(empty, '2026-12-21')).toBe('expired')
    expect(getMembershipStatus(positive, '2026-12-13')).toBe('paused')
    expect(getMembershipStatus(positive, endDate)).toBe('active')
    expect(getMembershipStatus(refunded, '2026-12-13')).toBe('refunded')
  })

  it('distinguishes missing, upcoming, and currently paused memberships', () => {
    expect(getMembershipStatus(member, '2026-10-04')).toBe('none')
    expect(getMembershipStatus(withMembership('2026-10-05', '2026-11-03'), '2026-10-04')).toBe(
      'upcoming',
    )
    expect(
      getMembershipStatus(
        withMembership('2026-10-01', '2026-10-30', {
          pauses: [{ startDate: '2026-10-04', endDate: '2026-10-06' }],
        }),
        '2026-10-04',
      ),
    ).toBe('paused')
  })

  it('uses membership dates before pause dates on expired or future memberships', () => {
    const pausedMember = withMembership('2026-10-05', '2026-11-03', {
      pauses: [{ startDate: '2026-10-04', endDate: '2026-11-04' }],
    })
    expect(getMembershipStatus(pausedMember, '2026-10-04')).toBe('upcoming')
    expect(getMembershipStatus(pausedMember, '2026-11-04')).toBe('expired')
  })

  it('only pauses a membership on dates included in an actual pause interval', () => {
    const pausedMember = withMembership('2026-10-01', '2026-10-30', {
      pauses: [
        { startDate: '2026-10-05', endDate: '2026-10-07' },
        { startDate: '2026-10-10', endDate: '2026-10-10' },
      ],
    })

    expect(getMembershipStatus(pausedMember, '2026-10-04')).toBe('active')
    expect(getMembershipStatus(pausedMember, '2026-10-05')).toBe('paused')
    expect(getMembershipStatus(pausedMember, '2026-10-07')).toBe('paused')
    expect(getMembershipStatus(pausedMember, '2026-10-08')).toBe('active')
    expect(getMembershipStatus(pausedMember, '2026-10-10')).toBe('paused')
    expect(getMembershipStatus(pausedMember, '2026-10-11')).toBe('active')
  })

  it.each(['2026-09-30', '2026-10-04', '2026-10-31'])(
    'keeps refunded memberships unavailable on %s regardless of their dates',
    (today) => {
      const refundedMember = withMembership('2026-10-01', '2026-10-30', {
        status: 'refunded',
        pauses: [{ startDate: '2026-10-04', endDate: '2026-10-06' }],
      })

      expect(getMembershipStatus(refundedMember, today)).toBe('refunded')
    },
  )

  it('rejects contracts ending before they start', () => {
    expect(() =>
      getMembershipStatus(withMembership('2026-10-05', '2026-10-04'), '2026-10-04'),
    ).toThrow(/end date must be on or after/)
  })

  it.each([
    { startDate: '2026-02-29', endDate: '2026-10-04' },
    { startDate: '2026-10-04', endDate: '2026-04-31' },
  ])('rejects invalid pause calendar dates', (pause) => {
    const pausedMember = withMembership('2026-10-01', '2026-10-30', { pauses: [pause] })

    expect(() => getMembershipStatus(pausedMember, '2026-10-04')).toThrow(/Invalid calendar date/)
  })

  it('rejects a pause ending before it starts', () => {
    const pausedMember = withMembership('2026-10-01', '2026-10-30', {
      pauses: [{ startDate: '2026-10-05', endDate: '2026-10-04' }],
    })

    expect(() => getMembershipStatus(pausedMember, '2026-10-04')).toThrow(
      /Pause end date must be on or after/,
    )
  })

  it('uses Korean midnight for the default membership status date', () => {
    vi.useFakeTimers()
    const pausedMember = withMembership('2026-10-01', '2026-10-30', {
      pauses: [{ startDate: '2026-10-04', endDate: '2026-10-04' }],
    })

    vi.setSystemTime(new Date('2026-10-03T14:59:59.000Z'))
    expect(getMembershipStatus(pausedMember)).toBe('active')
    vi.setSystemTime(new Date('2026-10-03T15:00:00.000Z'))
    expect(getMembershipStatus(pausedMember)).toBe('paused')
  })
})

describe('attendance membership evaluation', () => {
  const currentMembership: CurrentMembership = {
    id: 'attendance-test-period',
    productName: '테스트 1개월권',
    startDate: '2026-10-01',
    endDate: '2026-10-31',
    status: 'active',
    pauses: [],
  }
  const today = '2026-10-05'
  const stateExamples: {
    name: string
    membership: CurrentMembership | undefined
    expected: AttendanceMembershipEvaluation
  }[] = [
    {
      name: 'missing membership',
      membership: undefined,
      expected: { allowed: false, status: 'none', code: 'INVALID_INPUT' },
    },
    {
      name: 'active membership',
      membership: currentMembership,
      expected: { allowed: true, status: 'active' },
    },
    {
      name: 'upcoming membership',
      membership: { ...currentMembership, startDate: '2026-10-10', endDate: '2026-11-09' },
      expected: { allowed: false, status: 'upcoming', code: 'MEMBERSHIP_NOT_STARTED' },
    },
    {
      name: 'expired membership',
      membership: { ...currentMembership, startDate: '2026-09-01', endDate: '2026-09-30' },
      expected: { allowed: false, status: 'expired', code: 'MEMBERSHIP_EXPIRED' },
    },
    {
      name: 'currently paused membership',
      membership: {
        ...currentMembership,
        pauses: [{ startDate: '2026-10-04', endDate: '2026-10-06' }],
      },
      expected: { allowed: false, status: 'paused', code: 'MEMBERSHIP_PAUSED' },
    },
    {
      name: 'refunded membership',
      membership: { ...currentMembership, status: 'refunded' },
      expected: { allowed: false, status: 'refunded', code: 'MEMBERSHIP_REFUNDED' },
    },
  ]

  it.each(stateExamples)('maps $name to its membership condition result', (example) => {
    expect(evaluateAttendanceMembership(example.membership, today)).toEqual(example.expected)
  })

  it('allows both period boundaries and rejects the immediately surrounding dates', () => {
    expect(evaluateAttendanceMembership(currentMembership, '2026-10-01')).toEqual({
      allowed: true,
      status: 'active',
    })
    expect(evaluateAttendanceMembership(currentMembership, '2026-10-31')).toEqual({
      allowed: true,
      status: 'active',
    })
    expect(evaluateAttendanceMembership(currentMembership, '2026-09-30')).toEqual({
      allowed: false,
      status: 'upcoming',
      code: 'MEMBERSHIP_NOT_STARTED',
    })
    expect(evaluateAttendanceMembership(currentMembership, '2026-11-01')).toEqual({
      allowed: false,
      status: 'expired',
      code: 'MEMBERSHIP_EXPIRED',
    })
  })

  it('uses the refund denial before upcoming, paused, or expired date conditions', () => {
    const refundedMembership: CurrentMembership = {
      ...currentMembership,
      status: 'refunded',
      pauses: [{ startDate: '2026-10-04', endDate: '2026-10-06' }],
    }

    for (const operatingDate of ['2026-09-30', '2026-10-05', '2026-11-01']) {
      expect(evaluateAttendanceMembership(refundedMembership, operatingDate)).toEqual({
        allowed: false,
        status: 'refunded',
        code: 'MEMBERSHIP_REFUNDED',
      })
    }
  })

  it.each(['2026-10-04', '2026-10-06'])(
    'denies the inclusive actual pause boundary %s',
    (operatingDate) => {
      const membership: CurrentMembership = {
        ...currentMembership,
        pauses: [{ startDate: '2026-10-04', endDate: '2026-10-06' }],
      }

      expect(evaluateAttendanceMembership(membership, operatingDate)).toEqual({
        allowed: false,
        status: 'paused',
        code: 'MEMBERSHIP_PAUSED',
      })
    },
  )

  it('denies a one-day actual pause and allows the following day', () => {
    const membership: CurrentMembership = {
      ...currentMembership,
      pauses: [{ startDate: '2026-10-10', endDate: '2026-10-10' }],
    }

    expect(evaluateAttendanceMembership(membership, '2026-10-10')).toEqual({
      allowed: false,
      status: 'paused',
      code: 'MEMBERSHIP_PAUSED',
    })
    expect(evaluateAttendanceMembership(membership, '2026-10-11')).toEqual({
      allowed: true,
      status: 'active',
    })
  })

  it('allows the membership condition before a future pause starts', () => {
    const membership: CurrentMembership = {
      ...currentMembership,
      pauses: [{ startDate: '2026-10-10', endDate: '2026-10-12' }],
    }

    expect(evaluateAttendanceMembership(membership, '2026-10-09')).toEqual({
      allowed: true,
      status: 'active',
    })
  })

  it('allows the membership condition when no actual pause remains after cancellation', () => {
    const cancelledPauseMembership: CurrentMembership = { ...currentMembership, pauses: [] }

    expect(evaluateAttendanceMembership(cancelledPauseMembership, today)).toEqual({
      allowed: true,
      status: 'active',
    })
  })

  it('denies the retained actual pause day and allows the early return date', () => {
    const returnedMembership: CurrentMembership = {
      ...currentMembership,
      endDate: '2026-11-01',
      pauses: [{ startDate: '2026-10-04', endDate: '2026-10-04' }],
    }

    expect(evaluateAttendanceMembership(returnedMembership, '2026-10-04')).toEqual({
      allowed: false,
      status: 'paused',
      code: 'MEMBERSHIP_PAUSED',
    })
    expect(evaluateAttendanceMembership(returnedMembership, today)).toEqual({
      allowed: true,
      status: 'active',
    })
  })

  it('uses the server-supplied Korean date across midnight', () => {
    vi.useFakeTimers()
    const membership: CurrentMembership = { ...currentMembership, startDate: '2026-10-04' }

    vi.setSystemTime(new Date('2026-10-03T14:59:59.000Z'))
    expect(evaluateAttendanceMembership(membership, todayInSeoul())).toEqual({
      allowed: false,
      status: 'upcoming',
      code: 'MEMBERSHIP_NOT_STARTED',
    })
    vi.setSystemTime(new Date('2026-10-03T15:00:00.000Z'))
    expect(evaluateAttendanceMembership(membership, todayInSeoul())).toEqual({
      allowed: true,
      status: 'active',
    })
  })

  it('does not change the membership or its actual pause intervals', () => {
    const membership: CurrentMembership = {
      ...currentMembership,
      pauses: [{ startDate: '2026-10-04', endDate: '2026-10-06' }],
    }
    const originalMembership = structuredClone(membership)
    Object.freeze(membership)
    Object.freeze(membership.pauses)
    for (const pause of membership.pauses) Object.freeze(pause)

    expect(evaluateAttendanceMembership(membership, today)).toEqual({
      allowed: false,
      status: 'paused',
      code: 'MEMBERSHIP_PAUSED',
    })
    expect(membership).toEqual(originalMembership)
  })

  it('propagates an invalid explicit operating date instead of allowing the condition', () => {
    expect(() => evaluateAttendanceMembership(currentMembership, '2026-02-29')).toThrow(RangeError)
  })

  it('propagates a reversed membership period', () => {
    const membership: CurrentMembership = { ...currentMembership, startDate: '2026-11-01' }

    expect(() => evaluateAttendanceMembership(membership, today)).toThrow(RangeError)
  })

  it('propagates invalid or reversed actual pause intervals', () => {
    const invalidMembership: CurrentMembership = {
      ...currentMembership,
      pauses: [{ startDate: '2026-02-29', endDate: '2026-10-06' }],
    }
    const reversedMembership: CurrentMembership = {
      ...currentMembership,
      pauses: [{ startDate: '2026-10-06', endDate: '2026-10-04' }],
    }

    expect(() => evaluateAttendanceMembership(invalidMembership, today)).toThrow(RangeError)
    expect(() => evaluateAttendanceMembership(reversedMembership, today)).toThrow(RangeError)
  })
})

describe('renewal rules', () => {
  it('starts after a current or future contract without losing paid days', () => {
    expect(getRenewalStartDate('2026-10-31', '2026-10-04')).toBe('2026-11-01')
    expect(getRenewalStartDate('2026-10-04', '2026-10-04')).toBe('2026-10-05')
  })

  it('starts today after expiry or with no previous membership', () => {
    expect(getRenewalStartDate('2026-10-03', '2026-10-04')).toBe('2026-10-04')
    expect(getRenewalStartDate(undefined, '2026-10-04')).toBe('2026-10-04')
  })

  it('rejects invalid previous dates and operating dates', () => {
    expect(() => getRenewalStartDate('', '2026-10-04')).toThrow(/Invalid calendar date/)
    expect(() => getRenewalStartDate(undefined, '2026-02-29')).toThrow(/Invalid calendar date/)
  })
})

describe('pause request evaluation', () => {
  const currentMembership: CurrentMembership = {
    id: 'pause-test-period',
    productName: '테스트 1개월권',
    startDate: '2026-10-01',
    endDate: '2026-10-31',
    status: 'active',
    pauses: [],
  }
  const today = '2026-10-05'
  const requestedPause: MembershipPauseInterval = {
    startDate: '2026-10-10',
    endDate: '2026-10-12',
  }

  it('returns the inclusive grant and an extension proposal for the current period', () => {
    expect(evaluatePauseRequest(currentMembership, requestedPause, today)).toEqual({
      allowed: true,
      periodId: 'pause-test-period',
      beforeEndDate: '2026-10-31',
      afterEndDate: '2026-11-03',
      grantedDays: 3,
    })
  })

  it('allows registration on both the first and last operating dates', () => {
    expect(evaluatePauseRequest(currentMembership, requestedPause, '2026-10-01').allowed).toBe(true)
    expect(evaluatePauseRequest(currentMembership, requestedPause, '2026-10-31').allowed).toBe(true)
  })

  it.each([
    { today: '2026-09-30', reason: 'not_started' },
    { today: '2026-11-01', reason: 'expired' },
  ])('rejects a membership that is $reason today', ({ today: operatingDate, reason }) => {
    expect(evaluatePauseRequest(currentMembership, requestedPause, operatingDate)).toEqual({
      allowed: false,
      reason,
    })
  })

  it('requires a current membership', () => {
    expect(evaluatePauseRequest(undefined, requestedPause, today)).toEqual({
      allowed: false,
      reason: 'no_membership',
    })
  })

  it('keeps refunded memberships ineligible before, during, and after their dates', () => {
    const refundedMembership: CurrentMembership = {
      ...currentMembership,
      status: 'refunded',
      pauses: [requestedPause],
    }

    for (const operatingDate of ['2026-09-30', '2026-10-10', '2026-11-01']) {
      expect(evaluatePauseRequest(refundedMembership, requestedPause, operatingDate)).toEqual({
        allowed: false,
        reason: 'refunded',
      })
    }
  })

  it('includes both membership boundaries when checking the requested start date', () => {
    for (const startDate of ['2026-10-01', '2026-10-31']) {
      expect(
        evaluatePauseRequest(currentMembership, { startDate, endDate: startDate }, today),
      ).toEqual({
        allowed: true,
        periodId: 'pause-test-period',
        beforeEndDate: '2026-10-31',
        afterEndDate: '2026-11-01',
        grantedDays: 1,
      })
    }
  })

  it.each(['2026-09-30', '2026-11-01'])(
    'rejects requested start %s outside the current period',
    (startDate) => {
      expect(
        evaluatePauseRequest(currentMembership, { startDate, endDate: startDate }, today),
      ).toEqual({
        allowed: false,
        reason: 'start_outside_period',
      })
    },
  )

  it('allows a nonoverlapping future request while the member is currently paused', () => {
    const pausedMembership: CurrentMembership = {
      ...currentMembership,
      endDate: '2026-11-03',
      pauses: [{ startDate: '2026-10-04', endDate: '2026-10-06' }],
    }

    expect(getMembershipStatus({ membership: pausedMembership }, today)).toBe('paused')
    expect(
      evaluatePauseRequest(
        pausedMembership,
        { startDate: '2026-10-07', endDate: '2026-10-09' },
        today,
      ),
    ).toEqual({
      allowed: true,
      periodId: 'pause-test-period',
      beforeEndDate: '2026-11-03',
      afterEndDate: '2026-11-06',
      grantedDays: 3,
    })
  })

  const overlappingRequests: MembershipPauseInterval[] = [
    { startDate: '2026-10-08', endDate: '2026-10-10' },
    { startDate: '2026-10-12', endDate: '2026-10-14' },
    { startDate: '2026-10-11', endDate: '2026-10-11' },
    { startDate: '2026-10-09', endDate: '2026-10-13' },
    { startDate: '2026-10-10', endDate: '2026-10-12' },
  ]

  it.each(overlappingRequests)(
    'rejects inclusive overlap for $startDate through $endDate',
    (pause) => {
      const membership: CurrentMembership = {
        ...currentMembership,
        pauses: [requestedPause],
      }

      expect(evaluatePauseRequest(membership, pause, today)).toEqual({
        allowed: false,
        reason: 'overlapping_pause',
      })
    },
  )

  it('allows adjacent dates on either side of an existing pause', () => {
    const membership: CurrentMembership = {
      ...currentMembership,
      pauses: [requestedPause],
    }

    for (const startDate of ['2026-10-09', '2026-10-13']) {
      expect(
        evaluatePauseRequest(membership, { startDate, endDate: startDate }, today).allowed,
      ).toBe(true)
    }
  })

  it('grants the whole request when its end exceeds the existing last day', () => {
    expect(
      evaluatePauseRequest(
        currentMembership,
        { startDate: '2026-10-31', endDate: '2026-11-03' },
        today,
      ),
    ).toEqual({
      allowed: true,
      periodId: 'pause-test-period',
      beforeEndDate: '2026-10-31',
      afterEndDate: '2026-11-04',
      grantedDays: 4,
    })
  })

  it('does not add an unapproved restriction requiring the start date to be today or later', () => {
    expect(
      evaluatePauseRequest(
        currentMembership,
        { startDate: '2026-10-02', endDate: '2026-10-04' },
        '2026-10-20',
      ),
    ).toEqual({
      allowed: true,
      periodId: 'pause-test-period',
      beforeEndDate: '2026-10-31',
      afterEndDate: '2026-11-03',
      grantedDays: 3,
    })
  })

  it('checks actual intervals without reusing cancelled or recovered pause days', () => {
    const originalRequest: MembershipPauseInterval = {
      startDate: '2026-10-04',
      endDate: '2026-10-06',
    }
    const returnedMembership: CurrentMembership = {
      ...currentMembership,
      endDate: '2026-11-01',
      pauses: [{ startDate: '2026-10-04', endDate: '2026-10-04' }],
    }

    expect(evaluatePauseRequest(currentMembership, originalRequest, today).allowed).toBe(true)
    expect(
      evaluatePauseRequest(
        returnedMembership,
        { startDate: '2026-10-05', endDate: '2026-10-06' },
        today,
      ),
    ).toEqual({
      allowed: true,
      periodId: 'pause-test-period',
      beforeEndDate: '2026-11-01',
      afterEndDate: '2026-11-03',
      grantedDays: 2,
    })
    expect(evaluatePauseRequest(returnedMembership, originalRequest, today)).toEqual({
      allowed: false,
      reason: 'overlapping_pause',
    })
  })

  it.each([
    { year: '2028', endDate: '2028-02-29', afterEndDate: '2028-03-03', grantedDays: 3 },
    { year: '2027', endDate: '2027-02-28', afterEndDate: '2027-03-02', grantedDays: 2 },
  ])('counts real calendar days across February in $year', (example) => {
    const membership: CurrentMembership = {
      ...currentMembership,
      startDate: `${example.year}-02-01`,
      endDate: example.endDate,
    }

    expect(
      evaluatePauseRequest(
        membership,
        { startDate: `${example.year}-02-28`, endDate: `${example.year}-03-01` },
        `${example.year}-02-01`,
      ),
    ).toEqual({
      allowed: true,
      periodId: 'pause-test-period',
      beforeEndDate: example.endDate,
      afterEndDate: example.afterEndDate,
      grantedDays: example.grantedDays,
    })
  })

  it.each([
    { startDate: '2026-1-01', endDate: '2026-10-12' },
    { startDate: '2026-10-10', endDate: '2026-02-29' },
  ])('rejects invalid request calendar dates', (pause) => {
    expect(() => evaluatePauseRequest(currentMembership, pause, today)).toThrow(RangeError)
  })

  it('rejects a request ending before it starts', () => {
    expect(() =>
      evaluatePauseRequest(
        currentMembership,
        { startDate: '2026-10-12', endDate: '2026-10-10' },
        today,
      ),
    ).toThrow(RangeError)
  })

  it('rejects malformed or reversed current membership dates', () => {
    const invalidMembership: CurrentMembership = {
      ...currentMembership,
      startDate: '2026-04-31',
    }
    const reversedMembership: CurrentMembership = {
      ...currentMembership,
      startDate: '2026-11-01',
    }

    expect(() => evaluatePauseRequest(invalidMembership, requestedPause, today)).toThrow(RangeError)
    expect(() => evaluatePauseRequest(reversedMembership, requestedPause, today)).toThrow(
      RangeError,
    )
  })

  it('rejects malformed or reversed existing actual pause intervals', () => {
    const invalidMembership: CurrentMembership = {
      ...currentMembership,
      pauses: [{ startDate: '2026-02-29', endDate: '2026-10-06' }],
    }
    const reversedMembership: CurrentMembership = {
      ...currentMembership,
      pauses: [{ startDate: '2026-10-06', endDate: '2026-10-04' }],
    }

    expect(() => evaluatePauseRequest(invalidMembership, requestedPause, today)).toThrow(RangeError)
    expect(() => evaluatePauseRequest(reversedMembership, requestedPause, today)).toThrow(
      RangeError,
    )
  })

  it('requires a valid explicitly supplied operating date', () => {
    expect(() => evaluatePauseRequest(currentMembership, requestedPause, '2026-02-29')).toThrow(
      RangeError,
    )
  })

  it('rejects an extension beyond the supported year range', () => {
    const membership: CurrentMembership = {
      ...currentMembership,
      startDate: '9999-12-30',
      endDate: '9999-12-31',
    }

    expect(() =>
      evaluatePauseRequest(
        membership,
        { startDate: '9999-12-31', endDate: '9999-12-31' },
        '9999-12-31',
      ),
    ).toThrow(RangeError)
  })

  it('leaves the current membership, actual intervals, and request unchanged', () => {
    const membership: CurrentMembership = {
      ...currentMembership,
      pauses: [{ startDate: '2026-10-04', endDate: '2026-10-04' }],
    }
    const pause: MembershipPauseInterval = { ...requestedPause }
    const originalMembership = structuredClone(membership)
    const originalRequest = structuredClone(pause)
    Object.freeze(membership)
    Object.freeze(membership.pauses)
    Object.freeze(pause)
    for (const interval of membership.pauses) Object.freeze(interval)

    expect(evaluatePauseRequest(membership, pause, today).allowed).toBe(true)
    expect(membership).toEqual(originalMembership)
    expect(pause).toEqual(originalRequest)
  })

  it('uses the Korean date supplied by the server across midnight', () => {
    vi.useFakeTimers()
    const membership: CurrentMembership = {
      ...currentMembership,
      startDate: '2026-10-04',
    }

    vi.setSystemTime(new Date('2026-10-03T14:59:59.000Z'))
    expect(evaluatePauseRequest(membership, requestedPause, todayInSeoul())).toEqual({
      allowed: false,
      reason: 'not_started',
    })
    vi.setSystemTime(new Date('2026-10-03T15:00:00.000Z'))
    expect(evaluatePauseRequest(membership, requestedPause, todayInSeoul())).toEqual({
      allowed: true,
      periodId: 'pause-test-period',
      beforeEndDate: '2026-10-31',
      afterEndDate: '2026-11-03',
      grantedDays: 3,
    })
  })
})

describe('kiosk display helpers', () => {
  it('preserves leading zeroes and removes phone formatting', () => {
    expect(phoneLastFour('010-0000-0007')).toBe('0007')
    expect(phoneLastFour('010 0000 1234')).toBe('1234')
  })

  it('masks names for display on the shared tablet', () => {
    expect(maskName('김도윤')).toBe('김*윤')
    expect(maskName('남궁도윤')).toBe('남**윤')
    expect(maskName('김윤')).toBe('김*')
    expect(maskName('김')).toBe('*')
    expect(maskName('')).toBe('')
  })
})
