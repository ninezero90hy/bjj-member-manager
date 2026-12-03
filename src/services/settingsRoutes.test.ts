import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RouterContextProvider, type LoaderFunctionArgs } from 'react-router'
import type { AdminSession } from '../domain/admin'
import { adminAuth } from './adminAuth'
import { adminSession, createAdminSession } from './adminSession'
import { deviceManagement } from './deviceManagement'
import { productManagement } from './productManagement'
import { loadSettingsRoute, settingsRouteSearch } from './settingsRoutes'

const SESSION: AdminSession = {
  admin: {
    id: 'synthetic-settings-admin',
    name: '가상 관리자',
    email: 'settings-route@example.test',
    role: 'branch_admin',
    version: 2,
  },
  dojos: [{ id: 'synthetic-dojo', slug: 'synthetic', name: '가상 지점' }],
  csrfToken: 'synthetic-settings-csrf',
  expiresAt: '2027-01-01T00:00:00.000Z',
}
const PRODUCTS: Awaited<ReturnType<typeof productManagement.list>> = {
  products: [],
}
const DEVICES: Awaited<ReturnType<typeof deviceManagement.list>> = {
  devices: [],
  deviceStates: {},
  persistenceEnabled: true,
}
const INVALID_INTERNAL_QUERIES: string[] = [
  '?page=2&revision=1',
  '?resource=unsupported&page=2&revision=1',
  '?resource=products&resource=devices',
  '?resource=products&page=2&page=3',
  '?resource=devices&revision=1&revision=2',
  '?resource=devices&revision=9007199254740992',
  '?resource=products&page=0',
  '?resource=products&page=1001',
  '?resource=products&page=abc',
]

function args(search = '', branchSlug = 'synthetic'): LoaderFunctionArgs {
  const url = new URL(`https://mat.example.test/admin/${branchSlug}/settings${search}`)
  return {
    request: new Request(url),
    url,
    pattern: '/admin/:branchSlug/settings',
    params: { branchSlug },
    context: new RouterContextProvider(),
  }
}

function expectNoSettingsQueries() {
  expect(productManagement.list).not.toHaveBeenCalled()
  expect(deviceManagement.list).not.toHaveBeenCalled()
}

beforeEach(() => {
  const auth = createAdminSession()
  vi.spyOn(adminSession, 'getSnapshot').mockImplementation(auth.getSnapshot)
  vi.spyOn(adminSession, 'ready').mockImplementation(auth.ready)
  vi.spyOn(adminSession, 'getScopeSignal').mockImplementation(auth.getScopeSignal)
  vi.spyOn(adminSession, 'isCurrentApproval').mockImplementation(auth.isCurrentApproval)
  vi.spyOn(adminSession, 'registerRouteSignal').mockImplementation(auth.registerRouteSignal)
  vi.spyOn(adminSession, 'refreshSession').mockImplementation(auth.refreshSession)
  vi.spyOn(adminSession, 'invalidateAccess').mockImplementation(auth.invalidateAccess)
  vi.spyOn(adminAuth, 'configuration').mockResolvedValue({
    enabled: true,
    configured: true,
    previewEnabled: false,
  })
  vi.spyOn(adminAuth, 'session').mockResolvedValue(SESSION)
  vi.spyOn(productManagement, 'list').mockResolvedValue(PRODUCTS)
  vi.spyOn(deviceManagement, 'list').mockResolvedValue(DEVICES)
})
afterEach(() => vi.restoreAllMocks())

describe('설정 브라우저 loader', () => {
  it('내부 조회 URL은 자원·세대 순서로 정규화한다', () => {
    expect(settingsRouteSearch({ resource: 'products', revision: 3 })).toBe(
      'resource=products&revision=3',
    )
  })

  it('빈 URL은 인증·허용 지점만 확인하고 두 목록은 조회하지 않는다', async () => {
    expect(await loadSettingsRoute(args())).toEqual({
      epoch: 1,
      branchId: 'synthetic-dojo',
      queryKey: '',
    })
    expect(adminSession.ready).toHaveBeenCalledWith(expect.any(AbortSignal))
    expect(adminAuth.session).toHaveBeenCalledTimes(1)
    expectNoSettingsQueries()
  })

  it('상품 조회는 내부 조건을 분리하고 현재 지점·권한 버전만 전달한다', async () => {
    expect(await loadSettingsRoute(args('?revision=3&page=2&resource=products'))).toEqual({
      epoch: 1,
      branchId: 'synthetic-dojo',
      resource: 'products',
      revision: 3,
      queryKey: 'resource=products&revision=3',
      result: PRODUCTS,
    })
    expect(productManagement.list).toHaveBeenCalledExactlyOnceWith(
      'synthetic-dojo',
      2,
      expect.any(AbortSignal),
    )
    expect(deviceManagement.list).not.toHaveBeenCalled()
  })

  it('기기 조회는 상품을 함께 조회하지 않고 기본 세대를 반환한다', async () => {
    expect(await loadSettingsRoute(args('?resource=devices'))).toEqual({
      epoch: 1,
      branchId: 'synthetic-dojo',
      resource: 'devices',
      revision: 0,
      queryKey: 'resource=devices&revision=0',
      result: DEVICES,
    })
    expect(deviceManagement.list).toHaveBeenCalledExactlyOnceWith(
      'synthetic-dojo',
      2,
      expect.any(AbortSignal),
    )
    expect(productManagement.list).not.toHaveBeenCalled()
  })

  it('누락·중복·미지원 내부 조건과 잘못된 페이지는 원문 키의 오류로 반환한다', async () => {
    for (const search of INVALID_INTERNAL_QUERIES) {
      const result = await loadSettingsRoute(args(search))
      expect(result, search).toEqual({
        epoch: 1,
        branchId: 'synthetic-dojo',
        queryKey: search.slice(1),
        error: expect.any(String),
      })
      expect(result.result, search).toBeUndefined()
      expectNoSettingsQueries()
    }
  })

  it('회원 검색의 q·status를 설정 검색 조건으로 우회해 전달하지 못한다', async () => {
    const queries: string[] = [
      '?revision=2&resource=products&q=synthetic',
      '?revision=2&resource=devices&status=none',
    ]
    for (const search of queries) {
      expect(await loadSettingsRoute(args(search)), search).toEqual({
        epoch: 1,
        branchId: 'synthetic-dojo',
        queryKey: search.slice(1),
        error: expect.any(String),
      })
      expectNoSettingsQueries()
    }
  })

  it('상품 실패는 해당 자원·세대의 오류를 유지한다', async () => {
    vi.mocked(productManagement.list).mockRejectedValueOnce(new Error('상품 응답 실패'))
    const result = await loadSettingsRoute(args('?resource=products&revision=3'))
    expect(result).toEqual({
      epoch: 1,
      branchId: 'synthetic-dojo',
      resource: 'products',
      revision: 3,
      queryKey: 'resource=products&revision=3',
      error: '상품 응답 실패',
    })
    expect(result.result).toBeUndefined()
    expect(productManagement.list).toHaveBeenCalledTimes(1)
    expect(deviceManagement.list).not.toHaveBeenCalled()
  })

  it('기기 실패를 빈 성공 목록이나 상품 오류로 바꾸지 않는다', async () => {
    vi.mocked(deviceManagement.list).mockRejectedValueOnce(new Error('기기 응답 실패'))
    const result = await loadSettingsRoute(args('?resource=devices&revision=4'))
    expect(result).toEqual({
      epoch: 1,
      branchId: 'synthetic-dojo',
      resource: 'devices',
      revision: 4,
      queryKey: 'resource=devices&revision=4',
      error: '기기 응답 실패',
    })
    expect(result.result).toBeUndefined()
    expect(deviceManagement.list).toHaveBeenCalledTimes(1)
    expect(productManagement.list).not.toHaveBeenCalled()
  })

  it('미배정 지점과 미리보기는 조회 원문 키만 유지하며 업무 API를 호출하지 않는다', async () => {
    expect(
      await loadSettingsRoute(args('?resource=products&page=2&revision=3', 'unassigned')),
    ).toEqual({
      epoch: 1,
      queryKey: 'resource=products&page=2&revision=3',
    })
    vi.mocked(adminAuth.configuration).mockResolvedValueOnce({
      enabled: false,
      configured: false,
      previewEnabled: true,
    })
    await adminSession.refreshSession()
    expect(await loadSettingsRoute(args('?resource=devices&page=1&revision=2'))).toEqual({
      epoch: 2,
      queryKey: 'resource=devices&page=1&revision=2',
    })
    expectNoSettingsQueries()
  })
})
