import type { D1Database } from '@cloudflare/workers-types'
import {
  parseDeviceName,
  parseDeviceVersion,
  parseKioskDevice,
} from '../../src/domain/kioskDevice.ts'
import { AuthError, credentialHash, randomCredential } from '../auth/http.ts'
import { CURRENT_MEMBER_ACTOR, type MemberActor } from '../members/registration.ts'
import { commitBusinessMutation, OWN_MUTATION } from '../business/mutation.ts'
const DEVICE_COLUMNS =
  'id,dojo_id AS branchId,name,version,created_at AS createdAt,last_used_at AS lastUsedAt,revoked_at AS revokedAt,credential_expires_at AS credentialExpiresAt'
/** 현재 지점 권한을 batch 안에서 재검사하고 기기 메타데이터와 해제 이력을 원자적으로 저장한다. */
export function createDeviceStore(database: D1Database) {
  return {
    async list(actor: MemberActor, dojoId: string, now: string) {
      const session = database.withSession('first-primary')
      const authority = [
        dojoId,
        actor.adminId,
        actor.version,
        await credentialHash(actor.credential),
        now,
      ]
      const results = await session.batch<Record<string, unknown>>([
        session
          .prepare(
            `SELECT ${CURRENT_MEMBER_ACTOR} AS allowed, EXISTS(SELECT 1 FROM kiosk_credential_activation WHERE id=1) AS persistenceEnabled`,
          )
          .bind(...authority),
        session
          .prepare(
            `SELECT ${DEVICE_COLUMNS}, credential_no_expiry AS noExpiry, credential_confirmed_version AS confirmedVersion FROM kiosk_devices WHERE dojo_id=? AND ${CURRENT_MEMBER_ACTOR} ORDER BY created_at DESC,id`,
          )
          .bind(dojoId, ...authority),
      ])
      if (results.some((result) => !result.success)) throw new Error('기기 조회 실패')
      if (results[0].results[0]?.allowed !== 1)
        throw new AuthError('FORBIDDEN', '현재 기기 조회 권한이 없습니다.', 403)
      const persistenceEnabled = results[0].results[0]?.persistenceEnabled
      if (persistenceEnabled !== 0 && persistenceEnabled !== 1)
        throw new Error('기기 정책 조회 실패')
      const entries = results[1].results.map(({ noExpiry, confirmedVersion, ...row }) => {
        const device = parseKioskDevice(row, dojoId)
        if (
          (noExpiry !== 0 && noExpiry !== 1) ||
          (confirmedVersion !== null &&
            (!Number.isInteger(confirmedVersion) ||
              typeof confirmedVersion !== 'number' ||
              confirmedVersion < 1))
        )
          throw new Error('기기 상태 조회 실패')
        const legacyExpired =
          device.credentialExpiresAt !== null && noExpiry === 0 && device.credentialExpiresAt <= now
        const status = (() => {
          if (device.revokedAt) return 'revoked'
          if (device.credentialExpiresAt === null) return 'unissued'
          if (legacyExpired || confirmedVersion !== device.version) return 'pending'
          return 'connected'
        })()
        return { device, state: { id: device.id, status, legacyExpired } }
      })
      return {
        branchId: dojoId,
        persistenceEnabled: persistenceEnabled === 1,
        devices: entries.map(({ device }) => device),
        deviceStates: entries.map(({ state }) => state),
      }
    },
    async register(actor: MemberActor, dojoId: string, input: unknown, key: string, now: string) {
      const validated = parseDeviceName(input)
      const deviceId = await credentialHash(`device:${actor.adminId}:${key}`)
      const inaccessibleHash = await credentialHash(randomCredential())
      return commitBusinessMutation(
        database,
        actor,
        dojoId,
        key,
        now,
        'device_register',
        validated,
        { branchId: dojoId, targetId: deviceId, version: 1 },
        { sql: '1', bindings: [] },
        (operationId) => [
          database
            .prepare(
              `INSERT INTO kiosk_devices(id,dojo_id,name,credential_hash,created_by_admin_id,created_at) SELECT ?,?,?,?,?,? WHERE ${OWN_MUTATION}`,
            )
            .bind(
              deviceId,
              dojoId,
              validated.name,
              inaccessibleHash,
              actor.adminId,
              now,
              operationId,
            ),
          database
            .prepare(
              `INSERT INTO audit_logs(id,dojo_id,actor_admin_id,operation,target_type,target_id,after_json,created_at) SELECT ?,?,?,'device_register','kiosk_device',?,?,? WHERE ${OWN_MUTATION}`,
            )
            .bind(
              operationId,
              dojoId,
              actor.adminId,
              deviceId,
              JSON.stringify({ ...validated, version: 1 }),
              now,
              operationId,
            ),
        ],
      )
    },
    async revoke(
      actor: MemberActor,
      dojoId: string,
      deviceId: string,
      input: unknown,
      key: string,
      now: string,
    ) {
      const validated = parseDeviceVersion(input)
      return commitBusinessMutation(
        database,
        actor,
        dojoId,
        key,
        now,
        'device_revoke',
        { deviceId, ...validated },
        { branchId: dojoId, targetId: deviceId, version: validated.version + 1 },
        {
          sql: 'EXISTS(SELECT 1 FROM kiosk_devices WHERE dojo_id=? AND id=? AND version=? AND revoked_at IS NULL)',
          bindings: [dojoId, deviceId, validated.version],
        },
        (operationId) => [
          database
            .prepare(
              `INSERT INTO audit_logs(id,dojo_id,actor_admin_id,operation,target_type,target_id,before_json,after_json,created_at) SELECT ?,dojo_id,?,'device_revoke','kiosk_device',id,json_object('version',version,'revokedAt',revoked_at),json_object('version',version+1,'revokedAt',?),? FROM kiosk_devices WHERE dojo_id=? AND id=? AND ${OWN_MUTATION}`,
            )
            .bind(operationId, actor.adminId, now, now, dojoId, deviceId, operationId),
          database
            .prepare(
              `UPDATE kiosk_devices SET revoked_at=?,version=version+1 WHERE dojo_id=? AND id=? AND version=? AND ${OWN_MUTATION}`,
            )
            .bind(now, dojoId, deviceId, validated.version, operationId),
        ],
      )
    },
  }
}
