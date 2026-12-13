import type { KioskDevice } from '../domain/kioskDevice'
import { deviceManagement } from '../services/deviceManagement'
import { useAdminMutation } from './useAdminMutation'

/** 기존 기기의 버전만 비교하며 신규 등록의 같은 키 충돌은 기존 안내를 유지한다. */
export function useDeviceAdminMutation(device: KioskDevice | undefined) {
  return useAdminMutation(
    device &&
      (async (version, signal) => {
        const { devices } = await deviceManagement.list(device.branchId, version, signal)
        const latest = devices.find(({ id }) => id === device.id)
        return latest?.version !== device.version
      }),
  )
}
