import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RouterContextProvider, type LoaderFunctionArgs } from 'react-router'
import type { AdminSession } from '../domain/admin'
import type { AdminDirectory } from '../domain/adminManagement'
import { loadAccountsRoute, parseAccountsPage } from './accountsRoutes'
import { adminAuth } from './adminAuth'
import { adminManagement } from './adminManagement'
import { adminSession, createAdminSession } from './adminSession'

const SESSION: AdminSession = {
  admin: {
    id: 'synthetic-accounts-admin',
    name: '가상 총관리자',
    email: 'accounts-route@example.test',
    role: 'super_admin',
    version: 2,
  },
  dojos: [],
  csrfToken: 'synthetic-accounts-csrf',
  expiresAt: '2027-01-01T00:00:00.000Z',
}
const DIRECTORY: AdminDirectory = {
  admins: [],
  requests: [],
  dojos: [],
}
const INVALID_QUERIES: { reason: string; search: string }[] = [
  { reason: '0페이지', search: '?page=0' },
  { reason: '상한을 넘는 페이지', search: '?page=1001' },
  { reason: '중복 페이지', search: '?page=2&page=3' },
  { reason: '회원 이름 검색 혼입', search: '?page=2&q=synthetic' },
  { reason: '회원 상태 검색 혼입', search: '?page=2&status=none' },
]

function args(search = ''): LoaderFunctionArgs {
  const url = new URL(`https://mat.example.test/admin/accounts${search}`)
  return {
    request: new Request(url),
    url,
    pattern: '/admin/accounts',
    params: {},
    context: new RouterContextProvider(),
  }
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
  vi.spyOn(adminManagement, 'list').mockResolvedValue(DIRECTORY)
})
afterEach(() => vi.restoreAllMocks())

describe('계정 브라우저 loader', () => {
  it('페이지 파서는 기본값과 기존 페이지 상한을 유지한다', () => {
    expect(parseAccountsPage(new URLSearchParams())).toBe(1)
    expect(parseAccountsPage(new URLSearchParams('page=2'))).toBe(2)
    expect(parseAccountsPage(new URLSearchParams('page=1000'))).toBe(1000)
  })

  it('배정 지점 없는 총관리자도 기본 1페이지를 한 번 조회한다', async () => {
    const result = await loadAccountsRoute(args())
    expect(result).toEqual({ epoch: 1, search: '', result: DIRECTORY })
    expect(result).not.toHaveProperty('branchId')
    expect(adminManagement.list).toHaveBeenCalledExactlyOnceWith(expect.any(AbortSignal))
  })

  it('유효한 기존 URL은 전체 목록을 조회한다', async () => {
    expect(await loadAccountsRoute(args('?page=2'))).toEqual({
      epoch: 1,
      search: '?page=2',
      result: DIRECTORY,
    })
    expect(adminManagement.list).toHaveBeenCalledExactlyOnceWith(expect.any(AbortSignal))
  })

  it.each(INVALID_QUERIES)('$reason 입력은 파서와 loader에서 거절한다', async ({ search }) => {
    expect(() => parseAccountsPage(new URLSearchParams(search))).toThrow(RangeError)
    const result = await loadAccountsRoute(args(search))
    expect(result).toEqual({ epoch: 1, search, error: expect.any(String) })
    expect(result.result).toBeUndefined()
    expect(adminManagement.list).not.toHaveBeenCalled()
  })

  it('지점 관리자와 미리보기는 계정 API를 호출하지 않는다', async () => {
    const branchSession: AdminSession = {
      ...SESSION,
      admin: { ...SESSION.admin, role: 'branch_admin' },
      dojos: [{ id: 'synthetic-dojo', slug: 'synthetic', name: '가상 지점' }],
    }
    vi.mocked(adminAuth.session).mockResolvedValueOnce(branchSession)
    expect(await loadAccountsRoute(args('?page=2'))).toEqual({ epoch: 1, search: '?page=2' })
    vi.mocked(adminAuth.configuration).mockResolvedValueOnce({
      enabled: false,
      configured: false,
      previewEnabled: true,
    })
    await adminSession.refreshSession()
    expect(await loadAccountsRoute(args())).toEqual({ epoch: 2, search: '' })
    expect(adminManagement.list).not.toHaveBeenCalled()
  })

  it('목록 실패는 해당 페이지의 오류로 남기며 빈 성공 목록으로 바꾸지 않는다', async () => {
    vi.mocked(adminManagement.list).mockRejectedValueOnce(new Error('계정 응답 실패'))
    const result = await loadAccountsRoute(args('?page=2'))
    expect(result).toEqual({ epoch: 1, search: '?page=2', error: '계정 응답 실패' })
    expect(result.result).toBeUndefined()
    expect(adminManagement.list).toHaveBeenCalledTimes(1)
  })
})
