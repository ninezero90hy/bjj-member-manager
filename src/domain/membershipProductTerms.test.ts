import { describe, expect, it } from 'vitest'
import { parseMembershipProductTerms } from './membershipProductTerms'

describe('회원권 상품 유형별 이용 조건', () => {
  it('개월권의 1~7일과 횟수권의 총 횟수를 구분한다', () => {
    for (const weeklyAttendanceDays of [1, 2, 3, 4, 5, 6, 7]) {
      const terms = { type: 'months', durationMonths: 3, weeklyAttendanceDays }
      expect(parseMembershipProductTerms(terms)).toEqual(terms)
    }
    expect(parseMembershipProductTerms({ type: 'sessions', totalSessions: 10 })).toEqual({
      type: 'sessions',
      totalSessions: 10,
    })
  })

  it.each([0, 8, 3.5, '3', null, undefined])('잘못된 주 출석 가능일 %s를 거절한다', (days) => {
    expect(() =>
      parseMembershipProductTerms({
        type: 'months',
        durationMonths: 3,
        weeklyAttendanceDays: days,
      }),
    ).toThrow()
  })

  it.each([
    { type: 'sessions', totalSessions: 10, weeklyAttendanceDays: 7 },
    { type: 'sessions', totalSessions: 10, durationMonths: 1 },
    { type: 'sessions', totalSessions: 0 },
    { type: 'sessions', totalSessions: 1.5 },
    { type: 'sessions', totalSessions: '10' },
    { type: 'months', durationMonths: 3, weeklyAttendanceDays: 7, totalSessions: 10 },
    { type: 'months', durationMonths: 0, weeklyAttendanceDays: 7 },
    { type: 'unknown' },
  ])('유형에 맞지 않는 조건을 거절한다', (input) => {
    expect(() => parseMembershipProductTerms(input)).toThrow()
  })
})
