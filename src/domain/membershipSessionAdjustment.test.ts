import { describe, expect, it } from 'vitest'
import { parseMembershipContractTerms } from './membershipProductTerms'
import {
  isValidRemainingSessionCount,
  parseMembershipSessionAdjustment,
} from './membershipSessionAdjustment'

describe('남은 횟수 변경', () => {
  it.each([12, 15, 27])('명목 %i회보다 큰 잔여도 허용한다', (total) => {
    expect(isValidRemainingSessionCount(0)).toBe(true)
    expect(isValidRemainingSessionCount(total)).toBe(true)
    expect(isValidRemainingSessionCount(total + 1)).toBe(true)
    expect(isValidRemainingSessionCount(-1)).toBe(false)
  })

  it('명목 15회와 현재 잔여 26회를 조회한다', () => {
    expect(
      parseMembershipContractTerms({ type: 'sessions', totalSessions: 15, remainingSessions: 26 }),
    ).toEqual({ type: 'sessions', totalSessions: 15, remainingSessions: 26 })
  })

  const adjustment = {
    memberVersion: 3,
    periodId: 'synthetic-period',
    periodVersion: 2,
    remainingSessions: 0,
    reason: '가상 잔여 확인',
  }

  it('0회와 필수 사유를 읽는다', () => {
    expect(parseMembershipSessionAdjustment(adjustment)).toEqual(adjustment)
  })

  it.each([-1, 1.5, '1', Number.MAX_SAFE_INTEGER + 1])(
    '잘못된 남은 횟수 %s를 거절한다',
    (remainingSessions) => {
      expect(() => parseMembershipSessionAdjustment({ ...adjustment, remainingSessions })).toThrow(
        RangeError,
      )
    },
  )

  it('사유가 비어 있거나 요청에 상한을 포함하면 거절한다', () => {
    expect(() => parseMembershipSessionAdjustment({ ...adjustment, reason: ' ' })).toThrow(
      RangeError,
    )
    expect(() => parseMembershipSessionAdjustment({ ...adjustment, totalSessions: 100 })).toThrow(
      RangeError,
    )
  })
})
