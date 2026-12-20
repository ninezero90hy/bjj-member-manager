import { afterEach, expect, it, vi } from 'vitest'
import { saveMembershipSessionAdjustment } from './membershipSessionAdjustment'
import { AdminAuthError } from './adminAuth'
import type { MembershipSessionAdjustment } from '../domain/membershipSessionAdjustment'

const input: MembershipSessionAdjustment = {
  memberVersion: 1,
  periodId: 'period',
  periodVersion: 1,
  remainingSessions: 3,
  reason: '남은 횟수 변경 사유',
}
afterEach(() => vi.unstubAllGlobals())
it('다른 회원의 남은 횟수 변경 영수증을 성공으로 인정하지 않는다', async () => {
  vi.stubGlobal(
    'fetch',
    vi
      .fn()
      .mockResolvedValue(
        new Response(JSON.stringify({ branchId: 'dojo', targetId: 'foreign', version: 2 })),
      ),
  )
  await expect(
    saveMembershipSessionAdjustment(
      'dojo',
      'member',
      input,
      'synthetic-session-adjustment-key',
      'csrf',
      1,
    ),
  ).rejects.toThrow()
})
it('남은 횟수 변경 충돌은 최신 자료 확인으로 넘긴다', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue(Response.json({ code: 'CONFLICT' }, { status: 409 })),
  )
  await expect(
    saveMembershipSessionAdjustment(
      'dojo',
      'member',
      input,
      'synthetic-session-adjustment-key',
      'csrf',
      1,
    ),
  ).rejects.toBeInstanceOf(AdminAuthError)
})
