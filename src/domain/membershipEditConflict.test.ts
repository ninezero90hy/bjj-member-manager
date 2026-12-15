import { describe, expect, it } from 'vitest'
import type { CurrentMembership } from './types'
import { membershipEditConflict } from './membershipEditConflict'

const membership: CurrentMembership = {
  id: 'period',
  productName: '가상 횟수권',
  startDate: '2026-10-01',
  endDate: '2026-12-01',
  status: 'active',
  pauses: [],
  terms: { type: 'sessions', totalSessions: 5, remainingSessions: 2 },
}
const member = { withdrawnAt: null, membership }
describe('저장 거절 후 최신 회원권 자격', () => {
  it('버전이 바뀌지 않아도 마지막 이용일 다음 날 만료를 판정한다', () => {
    expect(membershipEditConflict('period', member, '2026-12-01')).toBeUndefined()
    expect(membershipEditConflict('period', member, '2026-12-02')).toBe('expired')
  })
  it('현재 기간의 실제 휴회 양끝과 환불, 소진, 탈퇴를 구분한다', () => {
    const paused = { ...membership, pauses: [{ startDate: '2026-11-10', endDate: '2026-11-12' }] }
    expect(membershipEditConflict('period', { ...member, membership: paused }, '2026-11-10')).toBe(
      'paused',
    )
    expect(membershipEditConflict('period', { ...member, membership: paused }, '2026-11-12')).toBe(
      'paused',
    )
    expect(
      membershipEditConflict('period', { ...member, membership: paused }, '2026-11-13'),
    ).toBeUndefined()
    expect(
      membershipEditConflict(
        'period',
        { ...member, membership: { ...membership, status: 'refunded' } },
        '2026-11-10',
      ),
    ).toBe('refunded')
    expect(
      membershipEditConflict(
        'period',
        {
          ...member,
          membership: {
            ...membership,
            terms: { type: 'sessions', totalSessions: 5, remainingSessions: 0 },
          },
        },
        '2026-11-10',
      ),
    ).toBe('expired')
    expect(
      membershipEditConflict(
        'period',
        { ...member, withdrawnAt: '2026-11-10T00:00:00Z' },
        '2026-11-10',
      ),
    ).toBe('withdrawn')
    expect(membershipEditConflict('other', member, '2026-12-02')).toBeUndefined()
  })
})
