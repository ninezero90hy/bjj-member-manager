import { MAINTENANCE_CODES, MAINTENANCE_PATH } from '../domain/maintenance'

export type ServiceState = 'open' | 'maintenance' | 'checking'

/** 보호 화면을 열기 전에 최신 서버 점검 상태를 확인한다. */
export async function readMaintenanceState(signal: AbortSignal): Promise<ServiceState> {
  const response = await fetch(MAINTENANCE_PATH, { cache: 'no-store', signal })
  if (!response.ok) return 'checking'
  const body: unknown = await response.json()
  if (!body || typeof body !== 'object' || !('state' in body)) return 'checking'
  if (body.state === 'open' || body.state === 'maintenance') return body.state
  return 'checking'
}

export const MAINTENANCE_RESPONSE_EVENT = 'bjj-service-maintenance-response'

/** 주기 확인을 기다리지 않고 업무 요청의 명시적 차단 응답을 공통 화면에 알린다. */
export function publishMaintenanceResponse(status: number, body: unknown) {
  if (status !== 503 || typeof window === 'undefined') return
  if (!body || typeof body !== 'object' || !('code' in body)) return
  if (body.code === MAINTENANCE_CODES.maintenance) {
    window.dispatchEvent(new CustomEvent(MAINTENANCE_RESPONSE_EVENT, { detail: 'maintenance' }))
  }
  if (body.code === MAINTENANCE_CODES.checking) {
    window.dispatchEvent(new CustomEvent(MAINTENANCE_RESPONSE_EVENT, { detail: 'checking' }))
  }
}
