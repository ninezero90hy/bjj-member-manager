import type { LoaderFunctionArgs } from 'react-router'
import { parseDashboardSearch, type AdminDashboard } from '../domain/adminDashboard'
import { loadAdminDashboard } from './adminDashboard'
import { loadAdminRouteQuery, type AdminRouteData } from './adminRouteData'

export type DashboardRouteData = AdminRouteData<AdminDashboard>

/** 기존 홈 URL 조건을 검증하고 현재 인증 지점의 서버 집계를 준비한다. */
export async function loadDashboardRoute({
  request,
  context,
  params,
}: LoaderFunctionArgs): Promise<DashboardRouteData> {
  let inputError: string | undefined
  try {
    const parameters = new URL(request.url).searchParams
    parameters.delete('sort')
    parseDashboardSearch(parameters)
  } catch (error) {
    inputError = error instanceof Error ? error.message : '홈 조회 조건을 확인해주세요.'
  }
  const data = await loadAdminRouteQuery({
    request,
    context,
    branchSlug: params.branchSlug,
    resource: 'dashboard',
    load: ({ branchId, version, signal }) => {
      if (inputError) throw new RangeError(inputError)
      return loadAdminDashboard(branchId, version, signal)
    },
    errorMessage: '도장 현황을 불러오지 못했습니다. 다시 확인해주세요.',
  })
  return data
}
