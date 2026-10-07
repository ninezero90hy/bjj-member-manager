import { afterEach, expect, it, vi } from 'vitest'
import { saveMembershipPause } from './membershipPause'
import { AdminAuthError } from './adminAuth'
const input = {
  memberVersion: 1,
  periodId: 'period',
  periodVersion: 1,
  startDate: '2026-11-10',
  endDate: '2026-11-12',
  expectedToday: '2026-10-07',
  reason: '휴회 사유',
}
afterEach(() => vi.unstubAllGlobals())
it('다른 회원의 휴회 영수증을 성공으로 인정하지 않는다', async () => {
  vi.stubGlobal(
    'fetch',
    vi
      .fn()
      .mockResolvedValue(
        new Response(JSON.stringify({ branchId: 'dojo', targetId: 'foreign', version: 2 })),
      ),
  )
  await expect(
    saveMembershipPause('dojo', 'member', input, 'synthetic-compensation-key', 'csrf', 1),
  ).rejects.toThrow()
})
it('휴회 충돌은 최신 자료 확인으로 넘긴다', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue(new Response(JSON.stringify({ code: 'CONFLICT' }), { status: 409 })),
  )
  await expect(
    saveMembershipPause('dojo', 'member', input, 'synthetic-compensation-key', 'csrf', 1),
  ).rejects.toBeInstanceOf(AdminAuthError)
})
