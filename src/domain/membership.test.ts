import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  addDays,
  calculateMembershipDates,
  daysUntil,
  getMembershipStatus,
  getRenewalStartDate,
  maskName,
  phoneLastFour,
  todayInSeoul,
} from './membership'
import type { Member } from './types'

const member: Member = {
  id: 'test-member',
  branchId: 'branch-test',
  name: '가상회원',
  phone: '01000000007',
  belt: '화이트',
  stripes: 0,
  note: '',
}

function withMembership(startDate: string, endDate: string, paused = false): Member {
  return {
    ...member,
    membership: { productName: '테스트 회원권', startDate, endDate, paused },
  }
}

afterEach(() => {
  vi.useRealTimers()
})

describe('membership calendar dates', () => {
  it('calculates a duration including the start and end dates', () => {
    expect(calculateMembershipDates('2026-11-01', 30)).toEqual({
      startDate: '2026-11-01',
      endDate: '2026-11-30',
    })
    expect(calculateMembershipDates('2026-10-04', 1).endDate).toBe('2026-10-04')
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

  it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])(
    'rejects an invalid membership duration of %s',
    (duration) => {
      expect(() => calculateMembershipDates('2026-10-04', duration)).toThrow(/positive integer/)
    },
  )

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
      getMembershipStatus(withMembership('2026-10-01', '2026-10-30', true), '2026-10-04'),
    ).toBe('paused')
  })

  it('uses the dates before a pause flag on expired or future contracts', () => {
    const pausedMember = withMembership('2026-10-05', '2026-11-03', true)
    expect(getMembershipStatus(pausedMember, '2026-10-04')).toBe('upcoming')
    expect(getMembershipStatus(pausedMember, '2026-11-04')).toBe('expired')
  })

  it('rejects contracts ending before they start', () => {
    expect(() =>
      getMembershipStatus(withMembership('2026-10-05', '2026-10-04'), '2026-10-04'),
    ).toThrow(/end date must be on or after/)
  })
})

describe('renewal rules', () => {
  it('starts after a current or future contract without losing paid days', () => {
    expect(getRenewalStartDate('2026-10-31', '2026-10-04')).toBe('2026-11-01')
    expect(getRenewalStartDate('2026-10-04', '2026-10-04')).toBe('2026-10-05')
    expect(
      calculateMembershipDates(getRenewalStartDate('2026-10-31', '2026-10-04'), 30).endDate,
    ).toBe('2026-11-30')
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
