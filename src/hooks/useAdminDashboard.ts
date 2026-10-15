import { useLoaderData } from 'react-router'
import { useAdminAuth } from './useAdminAuth'
import type { DashboardRouteData } from '../services/dashboardRoutes'

/** 현재 권한·지점·확정 URL 페이지와 일치하는 loader 집계만 표시한다. */
export function useAdminDashboard(branchId: string, page: number) {
  const { epoch } = useAdminAuth()
  const loaded = useLoaderData<DashboardRouteData>()
  if (loaded.epoch !== epoch || loaded.branchId !== branchId || loaded.page !== page)
    return { loading: true }
  return { loading: false, result: loaded.result, error: loaded.error }
}
