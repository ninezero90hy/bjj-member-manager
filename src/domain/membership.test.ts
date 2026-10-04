import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  addDays,
  daysUntil,
  getMembershipStatus,
  getRenewalStartDate,
  maskName,
  phoneLastFour,
  todayInSeoul,
} from './membership'
import type { CurrentMembership, Member } from './types'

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

describe('Korean operating date', () => {
  it('switches dates at Korean midnight, independently of the host timezone', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-10-03T14:59:59.000Z'))
    expect(todayInSeoul()).toBe('2026-10-03')
    vi.setSystemTime(new Date('2026-10-03T15:00:00.000Z'))
    expect(todayInSeoul()).toBe('2026-10-04')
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
