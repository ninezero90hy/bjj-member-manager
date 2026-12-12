import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RouterContextProvider, type LoaderFunctionArgs } from 'react-router'
import type { AdminSession } from '../domain/admin'
import { adminAuth } from './adminAuth'
import { adminSession, createAdminSession } from './adminSession'
import { memberManagement, type MemberDirectory, type MemberProfile } from './memberManagement'
import { loadMembersRoute } from './memberRoutes'

const SESSION: AdminSession = {
  admin: {
    id: 'synthetic-member-route-admin',
    name: '가상 관리자',
    email: 'members-route@example.test',
    role: 'branch_admin',
    version: 2,
  },
  dojos: [{ id: 'synthetic-dojo', slug: 'synthetic', name: '가상 지점' }],
  csrfToken: 'synthetic-member-route-csrf',
  expiresAt: '2027-01-01T00:00:00.000Z',
}
const DIRECTORY: MemberDirectory = {
  branchId: 'synthetic-dojo',
  members: [],
  today: '2026-10-07',
  environment: 'test',
}
const PROFILE: MemberProfile = {
  branchId: 'synthetic-dojo',
  today: '2026-10-07',
  environment: 'test',
  member: {
    id: 'synthetic-member',
    branchId: 'synthetic-dojo',
    name: '가상 회원',
    phone: '01000001001',
    belt: 'white',
    stripes: 0,
    note: '',
    registeredDate: '2026-10-07',
    withdrawnAt: null,
    version: 1,
    status: 'none',
  },
}

function args(search = '', memberId?: string, branchSlug = 'synthetic'): LoaderFunctionArgs {
  const url = new URL(
    `https://mat.example.test/admin/${branchSlug}/members${memberId ? `/${memberId}` : ''}${search}`,
  )
  return {
    request: new Request(url),
    url,
    pattern: memberId ? '/admin/:branchSlug/members/:memberId' : '/admin/:branchSlug/members',
    params: { branchSlug, memberId },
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
  vi.spyOn(memberManagement, 'list').mockResolvedValue(DIRECTORY)
  vi.spyOn(memberManagement, 'find').mockResolvedValue(PROFILE)
})
afterEach(() => vi.restoreAllMocks())

describe('회원 목록·상세 브라우저 loader', () => {
  it('유효한 목록 URL을 기존 검색 계약으로 정규화하고 같은 API에 전달한다', async () => {
    const result = await loadMembersRoute(args('?q=%20%EA%B9%80%20&status=none&page=2'))
    expect(result.search).toEqual({ q: '김', status: 'none' })
    expect(result).toMatchObject({ epoch: 1, branchId: 'synthetic-dojo', result: DIRECTORY })
    expect(memberManagement.list).toHaveBeenCalledWith(
      'synthetic-dojo',
      result.search,
      2,
      expect.any(AbortSignal),
    )
    expect(memberManagement.find).not.toHaveBeenCalled()
  })

  it('상품 조건을 URL에서 로더와 API 요청으로 전달한다', async () => {
    const result = await loadMembersRoute(args('?q=kim&status=none&productIds=p1,p2'))
    expect(result.search).toEqual({ q: 'kim', status: 'none', productIds: ['p1', 'p2'] })
    expect(memberManagement.list).toHaveBeenCalledWith(
      'synthetic-dojo',
      result.search,
      2,
      expect.any(AbortSignal),
    )
  })

  it.each([
    '?productIds=a,,b',
    '?page=0',
    '?q=one&q=two',
    '?status=unknown',
    '?page=1001',
    '?page=2&page=3',
    '?unsupported=1',
  ])(
    '잘못된 목록 URL %s는 정상 인증 범위의 오류를 반환하고 회원 API를 호출하지 않는다',
    async (search) => {
      const result = await loadMembersRoute(args(search))
      expect(result).toMatchObject({
        epoch: 1,
        branchId: 'synthetic-dojo',
        error: expect.any(String),
        search: { q: '', status: 'all' },
      })
      expect(result.result).toBeUndefined()
      expect(memberManagement.list).not.toHaveBeenCalled()
      expect(memberManagement.find).not.toHaveBeenCalled()
    },
  )

  it('상세의 purchase query는 목록 검색으로 거절하거나 변경하지 않는다', async () => {
    const input = args('?purchase=1', 'synthetic-member')
    const result = await loadMembersRoute(input)
    expect(result).toMatchObject({
      epoch: 1,
      branchId: 'synthetic-dojo',
      memberId: 'synthetic-member',
      result: PROFILE,
    })
    expect(memberManagement.find).toHaveBeenCalledWith(
      'synthetic-dojo',
      'synthetic-member',
      2,
      expect.any(AbortSignal),
    )
    expect(memberManagement.list).not.toHaveBeenCalled()
    expect(new URL(input.request.url).search).toBe('?purchase=1')
  })

  it('미배정 지점 URL은 검색이 유효해도 회원 자료를 읽지 않는다', async () => {
    expect(await loadMembersRoute(args('', undefined, 'unassigned'))).toMatchObject({
      epoch: 1,
      search: { q: '', status: 'all' },
    })
    expect(memberManagement.list).not.toHaveBeenCalled()
    expect(memberManagement.find).not.toHaveBeenCalled()
  })
})
