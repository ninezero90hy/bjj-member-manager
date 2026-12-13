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
it.each([
  { branchId: 'elsewhere', targetId: 'member', version: 2 },
  { branchId: 'dojo', targetId: 'foreign', version: 2 },
  { branchId: 'dojo', targetId: 'member', version: 1 },
])('구매 응답의 지점·회원·확정 버전 중 하나만 달라도 거절한다', async (receipt) => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(receipt)))
  await expect(
    saveMembershipPurchase('dojo', 'member', input, 'synthetic-purchase-key', 'csrf', 1),
  ).rejects.toThrow()
})

it.each([
  [409, 'CONFLICT'],
  [503, 'DATABASE_UNAVAILABLE'],
])('구매 오류 %s는 재조회나 같은 키 재시도를 위해 코드와 상태를 보존한다', async (status, code) => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ code }, { status })))
  const error: unknown = await saveMembershipPurchase(
    'dojo',
    'member',
    input,
    'synthetic-purchase-key',
    'csrf',
    1,
  ).catch((error: unknown) => error)
  expect(error).toBeInstanceOf(AdminAuthError)
  expect(error).toMatchObject({ code, status })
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
  expect(snapshot).toMatchObject({
    durationUnit: 'month',
    durationMonths: 3,
    endDayIncluded: true,
    salesTerms: '도복 대여 약정',
  })
  expect(snapshot).not.toHaveProperty('priceKrw')
})
