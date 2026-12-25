import { requestApi } from './apiRequest'
import { AdminAuthError } from './adminAuth'
import { readKioskClockSample, type KioskClockSample } from './kioskClock'
export type KioskIdentity = {
  id: string
  branchId: string
  name: string
  version: number
  expiresAt: string
  clock?: KioskClockSample
}
/** 기기 쿠키는 브라우저가 전달하고 응답에는 원문 없이 현재 기기·지점만 검증한다. */
export async function kioskSession(
  branchId: string,
  credential?: string,
  signal?: AbortSignal,
): Promise<KioskIdentity> {
  const requestedAt = performance.now()
  const { response, body } = await requestApi(
    `/api/kiosk/session?branchId=${encodeURIComponent(branchId)}`,
    {
      method: credential === undefined ? 'GET' : 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      signal,
      headers: {
        'X-Bjj-Request': '1',
        ...(credential === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: credential === undefined ? undefined : JSON.stringify({ credential }),
    },
  )

  if (!response.ok)
    throw new AdminAuthError(
      'DEVICE_REQUEST_FAILED',
      '기기 연결 상태를 확인해주세요.',
      response.status,
    )
  if (
    !body ||
    typeof body !== 'object' ||
    Array.isArray(body) ||
    Object.keys(body).some(
      (key) => !['id', 'branchId', 'name', 'version', 'expiresAt'].includes(key),
    ) ||
    !('branchId' in body) ||
    body.branchId !== branchId ||
    !('id' in body) ||
    typeof body.id !== 'string' ||
    !body.id ||
    !('name' in body) ||
    typeof body.name !== 'string' ||
    !('version' in body) ||
    typeof body.version !== 'number' ||
    !Number.isSafeInteger(body.version) ||
    body.version < 1 ||
    !('expiresAt' in body) ||
    typeof body.expiresAt !== 'string' ||
    !Number.isFinite(Date.parse(body.expiresAt))
  )
    throw new Error('기기 응답을 확인할 수 없습니다.')
  const clock = readKioskClockSample(response, requestedAt)
  return {
    ...(clock ? { clock } : {}),
    id: body.id,
    branchId,
    name: body.name,
    version: body.version,
    expiresAt: body.expiresAt,
  }
}
