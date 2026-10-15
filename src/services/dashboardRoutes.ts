import type { LoaderFunctionArgs } from 'react-router'
import { parseDashboardSearch, type AdminDashboard } from '../domain/adminDashboard'
import { loadAdminDashboard } from './adminDashboard'
import { loadAdminRouteQuery, type AdminRouteData } from './adminRouteData'

export type DashboardRouteData = AdminRouteData<AdminDashboard> & { page: number }

/** 홈 URL의 페이지를 검증하고 현재 인증 지점의 서버 집계를 준비한다. */
export async function loadDashboardRoute({
  request,
  params,
}: LoaderFunctionArgs): Promise<DashboardRouteData> {
  let page = 1
  let inputError: string | undefined
  try {
    page = parseDashboardSearch(new URL(request.url).searchParams)
  } catch (error) {
    inputError = error instanceof Error ? error.message : '홈 조회 조건을 확인해주세요.'
  }
  const data = await loadAdminRouteQuery({
    request,
    branchSlug: params.branchSlug,
    resource: 'dashboard',
    load: ({ branchId, version, signal }) => {
      if (inputError) throw new RangeError(inputError)
      return loadAdminDashboard(branchId, page, version, signal)
    },
    errorMessage: '도장 현황을 불러오지 못했습니다. 다시 확인해주세요.',
  })
  return { ...data, page }
}
