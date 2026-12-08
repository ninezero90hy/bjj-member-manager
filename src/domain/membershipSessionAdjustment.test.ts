import { describe, expect, it } from 'vitest'
import {
  isValidRemainingSessionCount,
  parseMembershipSessionAdjustment,
} from './membershipSessionAdjustment'

describe('남은 횟수 변경', () => {
  it.each([12, 15, 27])('계약 총 %i회에서 0과 상한을 허용하고 범위 밖을 거절한다', (total) => {
    expect(isValidRemainingSessionCount(0, total)).toBe(true)
    expect(isValidRemainingSessionCount(total, total)).toBe(true)
    expect(isValidRemainingSessionCount(total + 1, total)).toBe(false)
    expect(isValidRemainingSessionCount(-1, total)).toBe(false)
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
