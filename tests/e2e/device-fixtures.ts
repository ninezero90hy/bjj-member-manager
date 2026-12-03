import type { DeviceConnectionState, KioskDevice } from '../../src/domain/kioskDevice.ts'

export function deviceStates(devices: KioskDevice[]): DeviceConnectionState[] {
  return devices.map((device) => ({
    id: device.id,
    status: status(device),
    legacyExpired: false,
  }))
}
function status(device: KioskDevice): DeviceConnectionState['status'] {
  if (device.revokedAt) return 'revoked'
  if (device.credentialExpiresAt) return 'pending'
  return 'unissued'
}
