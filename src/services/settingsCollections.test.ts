import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ManagedProduct } from '../domain/productManagement'
import type {
  DeviceConnectionState,
  KioskDevice,
  KioskDeviceListResponse,
} from '../domain/kioskDevice'
import { productManagement } from './productManagement'
import { deviceManagement } from './deviceManagement'

const product: ManagedProduct = {
  id: 'product',
  branchId: 'dojo',
  name: '상품',
  type: 'months',
  durationMonths: 1,
  weeklyAttendanceDays: 7,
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
        deviceStates: Array.from({ length: count }, (_, index): DeviceConnectionState => ({
          id: `device-${index}`,
          status: 'unissued',
          legacyExpired: false,
        })),
        persistenceEnabled: true,
      }) satisfies KioskDeviceListResponse,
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
    if ('deviceStates' in expected) {
      expect(result).toEqual({
        devices: expected.devices,
        deviceStates: Object.fromEntries(expected.deviceStates.map((state) => [state.id, state])),
        persistenceEnabled: expected.persistenceEnabled,
      })
    }
    if (!('deviceStates' in expected)) expect(result).toEqual(expected)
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

it('기기 상태의 누락·중복·다른 ID와 불법 상태를 거절한다', async () => {
  const valid = { id: device.id, status: 'unissued', legacyExpired: false }
  const invalidStates: unknown[] = [
    undefined,
    [],
    [{ ...valid, id: 'other' }],
    [{ ...valid, status: 'unknown' }],
    [{ ...valid, legacyExpired: true }],
  ]
  for (const deviceStates of invalidStates) {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        Response.json({
          branchId: 'dojo',
          devices: [device],
          deviceStates,
          persistenceEnabled: true,
        }),
      ),
    )
    await expect(deviceManagement.list('dojo', 2)).rejects.toThrow()
  }
  const duplicate: unknown = {
    branchId: 'dojo',
    devices: [device, { ...device, id: 'device-2' }],
    deviceStates: [valid, valid],
    persistenceEnabled: true,
  }
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(duplicate)))
  await expect(deviceManagement.list('dojo', 2)).rejects.toThrow()
  for (const persistenceEnabled of [undefined, 'true', null]) {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        Response.json({
          branchId: 'dojo',
          devices: [device],
          deviceStates: [valid],
          persistenceEnabled,
        }),
      ),
    )
    await expect(deviceManagement.list('dojo', 2)).rejects.toThrow()
  }
})
