import { requestApi } from './apiRequest'
import { parseAdminDashboard, parseDashboardExpiryDays } from '../domain/adminDashboard'
import { AdminAuthError } from './adminAuth'

/** 실제 홈 응답의 지점·전체 집계 계약을 확인하고 실패를 그대로 전달한다. */
export async function loadAdminDashboard(branchId: string, version: number, signal?: AbortSignal) {
  const { response, body } = await requestApi(
    `/api/admin/dojos/${encodeURIComponent(branchId)}/dashboard`,
    {
      signal,
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { 'X-Bjj-Request': '1', 'X-Bjj-Admin-Version': String(version) },
    },
  )

  if (!response.ok) {
    const code =
      body && typeof body === 'object' && 'code' in body && typeof body.code === 'string'
        ? body.code
        : 'DASHBOARD_REQUEST_FAILED'
    throw new AdminAuthError(code, '도장 현황을 불러오지 못했습니다.', response.status)
  }
  return parseAdminDashboard(body, branchId)
}

async function requestExpirySettings(
  branchId: string,
  version: number,
  signal: AbortSignal,
  update?: { days: number; csrf: string; key: string },
) {
  const headers = new Headers({ 'X-Bjj-Request': '1', 'X-Bjj-Admin-Version': String(version) })
  if (update) {
    headers.set('Content-Type', 'application/json')
    headers.set('X-CSRF-Token', update.csrf)
    headers.set('Idempotency-Key', update.key)
  }
  const { response, body } = await requestApi(
    `/api/admin/dojos/${encodeURIComponent(branchId)}/dashboard/expiry-settings`,
    {
      signal,
      credentials: 'same-origin',
      cache: 'no-store',
      headers,
      ...(update && { method: 'PUT', body: JSON.stringify({ days: update.days }) }),
    },
  )
  if (!response.ok) {
    const code =
      body && typeof body === 'object' && 'code' in body && typeof body.code === 'string'
        ? body.code
        : 'DASHBOARD_EXPIRY_SETTINGS_FAILED'
    throw new AdminAuthError(code, '만료 예정 기간 설정을 확인하지 못했습니다.', response.status)
  }
  if (
    !body ||
    typeof body !== 'object' ||
    !('branchId' in body) ||
    body.branchId !== branchId ||
    !('days' in body) ||
    (update && body.days !== update.days)
  )
    throw new Error('만료 예정 기간 설정 응답이 일치하지 않습니다.')
  return parseDashboardExpiryDays(body.days)
}

export function loadDashboardExpirySettings(
  branchId: string,
  version: number,
  signal: AbortSignal,
) {
  return requestExpirySettings(branchId, version, signal)
}

export function saveDashboardExpirySettings(
  branchId: string,
  version: number,
  update: { days: number; csrf: string; key: string },
  signal: AbortSignal,
) {
  return requestExpirySettings(branchId, version, signal, update)
}
