import { createPurchaseSalesTerms } from '../domain/membershipPurchase'
import { readSalesTermsSnapshot } from './memberHistory'
import { afterEach, expect, it, vi } from 'vitest'
import { saveMembershipPurchase } from './membershipPurchase'
import { AdminAuthError } from './adminAuth'
import type { PurchaseInput } from '../domain/membershipPurchase'
const input: PurchaseInput = {
  productId: 'product',
  productVersion: 1,
  memberVersion: 1,
  periodId: null,
  periodVersion: null,
  method: 'cash',
  note: '',
  expectedToday: '2026-10-07',
  termsConfirmed: true,
}
afterEach(() => vi.unstubAllGlobals())
it('구매 결과의 다른 회원·버전은 확정 성공으로 인정하지 않는다', async () => {
  vi.stubGlobal(
    'fetch',
    vi
      .fn()
      .mockResolvedValue(
        new Response(JSON.stringify({ branchId: 'dojo', targetId: 'foreign', version: 2 })),
      ),
  )
  await expect(
    saveMembershipPurchase('dojo', 'member', input, 'synthetic-purchase-key', 'csrf', 1),
  ).rejects.toThrow()
})
it('구매 충돌과 서버 오류를 보존해 재조회 또는 같은 키 재시도로 넘긴다', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue(Response.json({ code: 'CONFLICT' }, { status: 409 })),
  )
  await expect(
    saveMembershipPurchase('dojo', 'member', input, 'synthetic-purchase-key', 'csrf', 1),
  ).rejects.toBeInstanceOf(AdminAuthError)
})

it('새 구매 스냅샷을 기존 보존 이력 조회 형식으로 다시 읽는다', () => {
  const serialized = createPurchaseSalesTerms({
    durationMonths: 3,
    salesTerms: '도복 대여 약정',
  })
  expect(readSalesTermsSnapshot(serialized)).toMatchObject({
    version: 'calendar-months-v1',
    startDayIncluded: true,
    weekendHolidayAutoExtension: false,
    minimumDaysGuaranteed: false,
  })
  expect(readSalesTermsSnapshot(serialized).description).toContain('도복 대여 약정')
  const snapshot: unknown = JSON.parse(serialized)
  expect(snapshot).not.toHaveProperty('priceKrw')
})
