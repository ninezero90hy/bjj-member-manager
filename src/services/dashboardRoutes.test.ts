import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RouterContextProvider, type LoaderFunctionArgs } from 'react-router'
import type { AdminSession } from '../domain/admin'
import type { AdminDashboard } from '../domain/adminDashboard'
import { adminAuth } from './adminAuth'
import { adminSession, createAdminSession } from './adminSession'
import * as dashboard from './adminDashboard'
import { loadDashboardRoute } from './dashboardRoutes'

const SESSION: AdminSession = {
  admin: {
    id: 'synthetic-dashboard-admin',
    name: '가상 관리자',
    email: 'dashboard-route@example.test',
    role: 'branch_admin',
    version: 2,
  },
  dojos: [{ id: 'synthetic-dojo', slug: 'synthetic', name: '가상 지점' }],
  csrfToken: 'synthetic-dashboard-csrf',
  expiresAt: '2027-01-01T00:00:00.000Z',
}
const RESULT: AdminDashboard = {
  branchId: 'synthetic-dojo',
  today: '2026-10-07',
  expiryThrough: '2026-10-14',
  attendanceCount: 3,
  activeCount: 1,
  expiringCount: 1,
  members: [{ id: 'synthetic-member', name: '가상 회원', endDate: '2026-10-14' }],
}

function args(search = '', branchSlug = 'synthetic'): LoaderFunctionArgs {
  const url = new URL(`https://mat.example.test/admin/${branchSlug}${search}`)
  return {
    request: new Request(url),
    url,
    pattern: '/admin/:branchSlug',
    params: { branchSlug },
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
  vi.spyOn(dashboard, 'loadAdminDashboard').mockResolvedValue(RESULT)
})
afterEach(() => vi.restoreAllMocks())

describe('대시보드 브라우저 loader', () => {
  it('기존 URL·현재 지점·권한 버전으로 조회하고 서버 날짜와 전체 집계를 유지한다', async () => {
    expect(await loadDashboardRoute(args('?page=2'))).toEqual({
      epoch: 1,
      branchId: 'synthetic-dojo',
      result: RESULT,
    })
    expect(dashboard.loadAdminDashboard).toHaveBeenCalledWith(
      'synthetic-dojo',
      2,
      expect.any(AbortSignal),
    )
  })

  it('잘못된 URL은 인증 범위의 오류를 반환하며 업무 API를 호출하지 않는다', async () => {
    expect(await loadDashboardRoute(args('?page=2&page=3'))).toMatchObject({
      epoch: 1,
      branchId: 'synthetic-dojo',
      error: '홈 조회 조건을 확인해주세요.',
    })
    expect(dashboard.loadAdminDashboard).not.toHaveBeenCalled()
  })

  it('미배정 지점과 미리보기는 실제 집계를 조회하지 않는다', async () => {
    expect(await loadDashboardRoute(args('?page=2', 'unassigned'))).toEqual({
      epoch: 1,
    })
    vi.mocked(adminAuth.configuration).mockResolvedValueOnce({
      enabled: false,
      configured: false,
      previewEnabled: true,
    })
    await adminSession.refreshSession()
    expect(await loadDashboardRoute(args())).toEqual({ epoch: 2 })
    expect(dashboard.loadAdminDashboard).not.toHaveBeenCalled()
  })

  it('집계 실패는 0명 집계로 바꾸지 않고 오류만 반환한다', async () => {
    vi.mocked(dashboard.loadAdminDashboard).mockRejectedValueOnce(new Error('집계 응답 실패'))
    const result = await loadDashboardRoute(args('?page=2'))
    expect(result).toEqual({
      epoch: 1,
      branchId: 'synthetic-dojo',
      error: '집계 응답 실패',
    })
    expect(result.result).toBeUndefined()
  })
})
