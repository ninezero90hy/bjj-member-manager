import { afterEach, expect, it, vi } from 'vitest'
import { saveMembershipPauseResolution } from './membershipPauseResolution'
import { AdminAuthError } from './adminAuth'
const input = {
  memberVersion: 1,
  periodId: 'period',
  periodVersion: 1,
  expectedToday: '2026-10-07',
  reason: '',
}
afterEach(() => vi.unstubAllGlobals())
it('다른 회원의 취소·복귀 영수증은 성공으로 인정하지 않는다', async () => {
  vi.stubGlobal(
    'fetch',
    vi
      .fn()
      .mockResolvedValue(
        new Response(JSON.stringify({ branchId: 'dojo', targetId: 'foreign', version: 2 })),
      ),
  )
  await expect(
    saveMembershipPauseResolution(
      'dojo',
      'member',
      'pause',
      'cancel',
      input,
      'synthetic-resolution-key',
      'csrf',
      1,
    ),
  ).rejects.toThrow()
})
it('취소·복귀 충돌은 최신 상태 확인으로 넘긴다', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue(new Response(JSON.stringify({ code: 'CONFLICT' }), { status: 409 })),
  )
  await expect(
    saveMembershipPauseResolution(
      'dojo',
      'member',
      'pause',
      'return',
      input,
      'synthetic-resolution-key',
      'csrf',
      1,
    ),
  ).rejects.toBeInstanceOf(AdminAuthError)
})
