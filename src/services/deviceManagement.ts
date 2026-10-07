import {
  DEVICE_PAGE_SIZE,
  parseKioskDevice,
  parseDeviceName,
  parseDeviceVersion,
  parseDeviceCredential,
  type DeviceCredentialInput,
  type DeviceNameInput,
  type DeviceVersionInput,
} from '../domain/kioskDevice'
import { AdminAuthError } from './adminAuth'

const path = (branchId: string) => `/api/admin/dojos/${encodeURIComponent(branchId)}/kiosk-devices`
function record(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    throw new Error('기기 응답을 확인할 수 없습니다.')
  return Object.fromEntries(Object.entries(value))
}
async function request(url: string, version: number, options: RequestInit): Promise<unknown> {
  const headers = new Headers(options.headers)
  headers.set('X-Bjj-Request', '1')
  headers.set('X-Bjj-Admin-Version', String(version))
  const response = await fetch(url, {
    ...options,
    headers,
    credentials: 'same-origin',
    cache: 'no-store',
  })
  const body: unknown = await response.json().catch(() => undefined)
  if (!response.ok) {
    const failure = body && typeof body === 'object' && !Array.isArray(body) ? record(body) : {}
    throw new AdminAuthError(
      typeof failure.code === 'string' ? failure.code : 'DEVICE_REQUEST_FAILED',
      '기기 요청을 처리하지 못했습니다.',
      response.status,
    )
  }
  return body
}

/** 인증 기기 응답의 지점·페이지·기기 조건을 확인하고 저장 영수증은 확정 버전과 대조한다. */
export const deviceManagement = {
  async list(branchId: string, page: number, version: number, signal?: AbortSignal) {
    const result = record(await request(`${path(branchId)}?page=${page}`, version, { signal }))
    const pagination = record(result.pagination)
    if (
      result.branchId !== branchId ||
      !Array.isArray(result.devices) ||
      result.devices.length > DEVICE_PAGE_SIZE ||
      pagination.page !== page ||
      pagination.pageSize !== DEVICE_PAGE_SIZE ||
      typeof pagination.hasMore !== 'boolean'
    )
      throw new Error('기기 목록을 확인할 수 없습니다.')
    const entries: unknown[] = result.devices
    const devices = entries.map((device) => parseKioskDevice(device, branchId))
    if (new Set(devices.map((device) => device.id)).size !== devices.length)
      throw new Error('기기 목록을 확인할 수 없습니다.')
    return { devices, hasMore: pagination.hasMore }
  },
  async rotate(
    branchId: string,
    deviceId: string,
    input: DeviceCredentialInput,
    key: string,
    csrfToken: string,
    version: number,
    signal?: AbortSignal,
  ) {
    const validated = parseDeviceCredential(input)
    const result = record(
      await request(`${path(branchId)}/${encodeURIComponent(deviceId)}/credentials`, version, {
        method: 'PUT',
        signal,
        headers: {
          'Content-Type': 'application/json',
          'X-CSRF-Token': csrfToken,
          'Idempotency-Key': key,
        },
        body: JSON.stringify(validated),
      }),
    )
    if (
      result.branchId !== branchId ||
      result.targetId !== deviceId ||
      result.version !== validated.version + 1
    )
      throw new Error('기기 발급 결과를 확인할 수 없습니다.')
  },
  async save(
    branchId: string,
    deviceId: string | undefined,
    input: DeviceNameInput | DeviceVersionInput,
    key: string,
    csrfToken: string,
    version: number,
    signal?: AbortSignal,
  ) {
    const validated = deviceId ? parseDeviceVersion(input) : parseDeviceName(input)
    const result = record(
      await request(
        `${path(branchId)}${deviceId ? `/${encodeURIComponent(deviceId)}` : ''}`,
        version,
        {
          method: deviceId ? 'DELETE' : 'POST',
          signal,
          headers: {
            'Content-Type': 'application/json',
            'X-CSRF-Token': csrfToken,
            'Idempotency-Key': key,
          },
          body: JSON.stringify(validated),
        },
      ),
    )
    const expectedVersion = deviceId ? parseDeviceVersion(input).version + 1 : 1
    if (
      result.branchId !== branchId ||
      typeof result.targetId !== 'string' ||
      !result.targetId ||
      (deviceId && result.targetId !== deviceId) ||
      result.version !== expectedVersion
    )
      throw new Error('기기 저장 결과를 확인할 수 없습니다.')
  },
}
