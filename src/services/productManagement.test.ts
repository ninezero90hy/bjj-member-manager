import { afterEach, expect, it, vi } from 'vitest'
import { productManagement } from './productManagement'
import { AdminAuthError } from './adminAuth'
afterEach(() => vi.unstubAllGlobals())
it('교차 지점 목록을 거절하고 실패 응답을 빈 목록으로 바꾸지 않는다', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          branchId: 'foreign',
          products: [],
        }),
      ),
    ),
  )
  await expect(productManagement.list('dojo', 1)).rejects.toThrow()
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue(Response.json({ code: 'FORBIDDEN' }, { status: 403 })),
  )
  await expect(productManagement.list('dojo', 1)).rejects.toBeInstanceOf(AdminAuthError)
})
it('상품 저장의 오래된 버전 영수증을 성공으로 인정하지 않는다', async () => {
  vi.stubGlobal(
    'fetch',
    vi
      .fn()
      .mockResolvedValue(
        new Response(JSON.stringify({ branchId: 'dojo', targetId: 'product', version: 1 })),
      ),
  )
  await expect(
    productManagement.save(
      'dojo',
      'product',
      {
        name: '1개월권',
        type: 'months',
        durationMonths: 1,
        weeklyAttendanceDays: 7,
        isActive: false,
        salesTerms: '',
        version: 1,
      },
      'synthetic-product-key',
      'csrf',
      1,
    ),
  ).rejects.toThrow()
})
