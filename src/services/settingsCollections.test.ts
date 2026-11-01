import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ManagedProduct } from '../domain/productManagement'
import type { KioskDevice } from '../domain/kioskDevice'
import { productManagement } from './productManagement'
import { deviceManagement } from './deviceManagement'

const product: ManagedProduct = {
  id: 'product',
  branchId: 'dojo',
  name: '상품',
  durationMonths: 1,
  isActive: true,
  salesTerms: '',
  version: 1,
}
const device: KioskDevice = {
  id: 'device',
  branchId: 'dojo',
  name: '기기',
  version: 1,
  createdAt: '2026-01-01T00:00:00.000Z',
  lastUsedAt: null,
  revokedAt: null,
  credentialExpiresAt: null,
}
const resources = [
  {
    field: 'products',
    item: product,
    list: productManagement.list,
    endpoint: 'products',
    response: (count: number) =>
      ({
        branchId: 'dojo',
        products: Array.from({ length: count }, (_, index) => ({
          ...product,
          id: `product-${index}`,
        })),
      }) satisfies { branchId: string; products: ManagedProduct[] },
  },
  {
    field: 'devices',
    item: device,
    list: deviceManagement.list,
    endpoint: 'kiosk-devices',
    response: (count: number) =>
      ({
        branchId: 'dojo',
        devices: Array.from({ length: count }, (_, index) => ({
          ...device,
          id: `device-${index}`,
        })),
      }) satisfies { branchId: string; devices: KioskDevice[] },
  },
] as const

afterEach(() => vi.unstubAllGlobals())

describe.each(resources)('$field 전체 목록 경계', ({ field, item, list, endpoint, response }) => {
  it.each([0, 20, 21])('%i개 전체를 순서와 ID 그대로 받고 page 없이 요청한다', async (count) => {
    const body = response(count)
    const fetch = vi.fn().mockResolvedValue(Response.json(body))
    vi.stubGlobal('fetch', fetch)
    const result = await list('dojo', 2)
    const { branchId, ...expected } = body
    expect(branchId).toBe('dojo')
    expect(result).toEqual(expected)
    expect(fetch.mock.calls[0][0]).toBe(`/api/admin/dojos/dojo/${endpoint}`)
  })
  it('구 페이지 DTO와 중복 ID, 다른 지점, 잘린 JSON을 거절한다', async () => {
    const entries: unknown[] = [
      {
        branchId: 'dojo',
        [field]: Array.from({ length: 20 }, (_, index) => ({ ...item, id: `${item.id}-${index}` })),
        pagination: { page: 1, pageSize: 20, hasMore: false },
      },
      { branchId: 'dojo', [field]: [item], page: 1, pageSize: 20, hasMore: false },
      { branchId: 'dojo', [field]: [item, item] },
      { branchId: 'dojo', [field]: [{ ...item, id: 'invalid/id' }] },
      { branchId: 'foreign', [field]: [] },
      { branchId: 'dojo', [field]: [{ ...item, branchId: 'foreign' }] },
    ]
    for (const entry of entries) {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(entry)))
      await expect(list('dojo', 2)).rejects.toThrow()
    }
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(new Response('{', { headers: { 'Content-Type': 'application/json' } })),
    )
    await expect(list('dojo', 2)).rejects.toThrow()
  })
})
