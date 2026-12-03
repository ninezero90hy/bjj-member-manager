import type { D1Database } from '@cloudflare/workers-types'
import { AuthError, credentialHash } from '../auth/http.ts'
import { activeDeviceCredential } from './policy.ts'
export type DeviceIdentity = {
  id: string
  branchId: string
  name: string
  version: number
  expiresAt: string
}
/** 매 요청 primary에서 활성 해시·만료·선택 지점을 확인하고 허용된 기기의 사용 시각만 갱신한다. */
export async function requireDeviceIdentity(
  database: D1Database,
  credential: string,
  now: string,
  expectedBranchId?: string,
): Promise<DeviceIdentity> {
  if (!/^[A-Za-z0-9_-]{43}$/.test(credential))
    throw new AuthError(
      'DEVICE_UNAUTHORIZED',
      '기기를 연결하거나 관리자에게 재발급을 요청해주세요.',
      401,
    )
  const hash = await credentialHash(credential)
  const identity = await database
    .withSession('first-primary')
    .prepare(
      `UPDATE kiosk_devices SET last_used_at=CASE WHEN last_used_at IS NULL OR last_used_at<? THEN ? ELSE last_used_at END, credential_confirmed_version=version WHERE credential_hash=? AND ${activeDeviceCredential()} AND (? IS NULL OR dojo_id=?) RETURNING id,dojo_id AS branchId,name,version,credential_expires_at AS expiresAt`,
    )
    .bind(now, now, hash, now, expectedBranchId ?? null, expectedBranchId ?? null)
    .first<DeviceIdentity>()
  if (!identity)
    throw new AuthError('DEVICE_UNAUTHORIZED', '기기 권한·지점·만료 상태를 확인해주세요.', 401)
  return identity
}
