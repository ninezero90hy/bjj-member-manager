import { expect, it } from 'vitest'
import {
  parseDeviceName,
  parseDeviceVersion,
  parseKioskDevice,
  parseDeviceCredential,
  newDeviceCredential,
} from './kioskDevice'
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

it('자격 증명 발급은 256비트 무작위 코드와 확인한 버전만 사용한다', () => {
  const token = newDeviceCredential()
  expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/)
  expect(newDeviceCredential()).not.toBe(token)
  expect(parseDeviceCredential({ version: 1, credential: token })).toEqual({
    version: 1,
    credential: token,
  })
  for (const value of [
    { version: 1, credential: 'short' },
    { version: 1, credential: token, branchId: 'other' },
    { version: 0, credential: token },
  ])
    expect(() => parseDeviceCredential(value)).toThrow()
})
