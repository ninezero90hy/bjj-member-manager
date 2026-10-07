import { expect, it } from 'vitest'
import { parseDeviceName, parseDeviceVersion, parseKioskDevice } from './kioskDevice'
it('기기 등록은 이름만 받고 지점·자격 증명·제어 문자를 거절한다', () => {
  expect(parseDeviceName({ name: '  태블릿  ' })).toEqual({ name: '태블릿' })
  for (const value of [
    { name: '' },
    { name: 'a', dojoId: 'other' },
    { name: 'a', credential: 'secret' },
    { name: 'a\n' },
    { name: 'a'.repeat(101) },
  ])
    expect(() => parseDeviceName(value)).toThrow()
})
it('기기 버전은 안전한 양의 정수만 허용한다', () => {
  expect(parseDeviceVersion({ version: 1 })).toEqual({ version: 1 })
  for (const version of [0, -1, 1.5, Number.MAX_SAFE_INTEGER, '1'])
    expect(() => parseDeviceVersion({ version })).toThrow()
})
it('기기 응답은 지점·시각과 최소 필드를 검증한다', () => {
  const device = {
    id: 'device',
    branchId: 'dojo',
    name: '태블릿',
    version: 1,
    createdAt: '2026-10-07T00:00:00.000Z',
    lastUsedAt: null,
    revokedAt: null,
    credentialExpiresAt: null,
  }
  expect(parseKioskDevice(device, 'dojo')).toEqual(device)
  for (const value of [
    { ...device, branchId: 'other' },
    { ...device, credential_hash: 'hidden' },
    { ...device, lastUsedAt: 'bad' },
  ])
    expect(() => parseKioskDevice(value, 'dojo')).toThrow()
})
