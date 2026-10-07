import { parseAdminDashboard } from '../domain/adminDashboard'
import { AdminAuthError } from './adminAuth'

/** 실제 홈 응답의 지점·페이지·집계 계약을 확인하고 실패를 그대로 전달한다. */
export async function loadAdminDashboard(
  branchId: string,
  page: number,
  version: number,
  signal?: AbortSignal,
) {
  const response = await fetch(
    `/api/admin/dojos/${encodeURIComponent(branchId)}/dashboard?page=${page}`,
    {
      signal,
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { 'X-Bjj-Request': '1', 'X-Bjj-Admin-Version': String(version) },
    },
  )
  const body: unknown = await response.json().catch(() => undefined)
  if (!response.ok) {
    const code =
      body && typeof body === 'object' && 'code' in body && typeof body.code === 'string'
        ? body.code
        : 'DASHBOARD_REQUEST_FAILED'
    throw new AdminAuthError(code, '도장 현황을 불러오지 못했습니다.', response.status)
  }
  return parseAdminDashboard(body, branchId, page)
}
