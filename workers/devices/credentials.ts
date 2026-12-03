import type { D1Database } from '@cloudflare/workers-types'
import {
  parseDeviceCredential,
  DEVICE_CREDENTIAL_LIFETIME_SECONDS,
} from '../../src/domain/kioskDevice.ts'
import { credentialHash } from '../auth/http.ts'
import type { MemberActor } from '../members/registration.ts'
import { commitBusinessMutation, OWN_MUTATION } from '../business/mutation.ts'
/** 원문을 응답·감사·멱등 결과에 저장하지 않고 현재 버전의 해시·절대 만료를 교체한다. */
export async function rotateDeviceCredential(
  database: D1Database,
  actor: MemberActor,
  dojoId: string,
  deviceId: string,
  input: unknown,
  key: string,
  now: string,
) {
  const validated = parseDeviceCredential(input)
  const hash = await credentialHash(validated.credential)
  const expiresAt = new Date(
    Date.parse(now) + DEVICE_CREDENTIAL_LIFETIME_SECONDS * 1000,
  ).toISOString()
  return commitBusinessMutation(
    database,
    actor,
    dojoId,
    key,
    now,
    'device_credential_rotate',
    { deviceId, version: validated.version, credentialHash: hash },
    { branchId: dojoId, targetId: deviceId, version: validated.version + 1 },
    {
      sql: 'EXISTS(SELECT 1 FROM kiosk_devices WHERE dojo_id=? AND id=? AND version=? AND revoked_at IS NULL AND credential_hash<>?)',
      bindings: [dojoId, deviceId, validated.version, hash],
    },
    (operationId) => [
      database
        .prepare(
          `INSERT INTO audit_logs(id,dojo_id,actor_admin_id,operation,target_type,target_id,before_json,after_json,created_at) SELECT ?,dojo_id,?,'device_credential_rotate','kiosk_device',id,json_object('version',version,'credentialExpiresAt',credential_expires_at),json_object('version',version+1,'credentialExpiresAt',?),? FROM kiosk_devices WHERE dojo_id=? AND id=? AND ${OWN_MUTATION}`,
        )
        .bind(operationId, actor.adminId, expiresAt, now, dojoId, deviceId, operationId),
      database
        .prepare(
          `UPDATE kiosk_devices SET credential_hash=?,credential_expires_at=?,credential_no_expiry=EXISTS(SELECT 1 FROM kiosk_credential_activation WHERE id=1),credential_confirmed_version=NULL,version=version+1 WHERE dojo_id=? AND id=? AND version=? AND ${OWN_MUTATION}`,
        )
        .bind(hash, expiresAt, dojoId, deviceId, validated.version, operationId),
    ],
  )
}
