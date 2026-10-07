import { parseMemberVersion } from './memberChanges.ts'
export const DEVICE_PAGE_SIZE = 20
export type KioskDevice = {
  id: string
  branchId: string
  name: string
  version: number
  createdAt: string
  lastUsedAt: string | null
  revokedAt: string | null
  credentialExpiresAt: string | null
}
function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new RangeError('기기 정보를 확인해주세요.')
  return Object.fromEntries(Object.entries(value))
}
/** 지점·기기 ID는 서버가 결정하며 등록 입력에는 표시 이름만 허용한다. */
export function parseDeviceName(value: unknown) {
  const input = record(value)
  if (
    Object.keys(input).some((key) => key !== 'name') ||
    typeof input.name !== 'string' ||
    !input.name.trim() ||
    input.name.trim().length > 100 ||
    Array.from(input.name).some(
      (character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127,
    )
  )
    throw new RangeError('기기 이름을 확인해주세요.')
  return { name: input.name.trim() }
}
/** 해제는 확인한 기기 버전만 받으며 다른 기기로 재귀속하지 않는다. */
export function parseDeviceVersion(value: unknown) {
  const input = record(value)
  if (Object.keys(input).some((key) => key !== 'version'))
    throw new RangeError('기기 버전을 확인해주세요.')
  return { version: parseMemberVersion(input.version) }
}
/** 관리자 목록에서 자격 증명 원문·해시를 받지 않고 현재 지점의 최소 메타데이터를 검증한다. */
export function parseKioskDevice(value: unknown, branchId: string): KioskDevice {
  const input = record(value)
  if (
    input.branchId !== branchId ||
    typeof input.id !== 'string' ||
    !/^[A-Za-z0-9_-]{1,100}$/.test(input.id) ||
    Object.keys(input).some(
      (key) =>
        ![
          'id',
          'branchId',
          'name',
          'version',
          'createdAt',
          'lastUsedAt',
          'revokedAt',
          'credentialExpiresAt',
        ].includes(key),
    )
  )
    throw new RangeError('기기 응답을 확인해주세요.')
  const name = parseDeviceName({ name: input.name }).name
  const timestamp = (value: unknown): string => {
    if (
      typeof value !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}T.*Z$/.test(value) ||
      !Number.isFinite(Date.parse(value))
    )
      throw new RangeError('기기 시각을 확인해주세요.')
    return value
  }
  const nullable = (value: unknown) => (value === null ? null : timestamp(value))
  return {
    id: input.id,
    branchId,
    name,
    version: parseMemberVersion(input.version),
    createdAt: timestamp(input.createdAt),
    lastUsedAt: nullable(input.lastUsedAt),
    revokedAt: nullable(input.revokedAt),
    credentialExpiresAt: nullable(input.credentialExpiresAt),
  }
}

export type DeviceNameInput = { name: string }
export type DeviceVersionInput = { version: number }
