import type { D1Database } from '@cloudflare/workers-types'
import { maskName } from '../../src/domain/membership.ts'
import { AuthError } from '../auth/http.ts'
import type { DeviceIdentity } from '../devices/access.ts'
export const KIOSK_REQUEST_WINDOW_MS = 60_000
export const KIOSK_REQUEST_LIMIT = 20
export const KIOSK_CANDIDATE_LIMIT = 10
export const CURRENT_DEVICE = `EXISTS(SELECT 1 FROM kiosk_devices d WHERE d.id=? AND d.dojo_id=? AND d.version=? AND d.revoked_at IS NULL AND d.credential_expires_at>?)`
/** 기기별 모든 후보 조회·선택 요청을 원자적으로 제한하며 모듈 캐시를 사용하지 않는다. */
export async function reserveKioskRequest(
  database: D1Database,
  identity: DeviceIdentity,
  now: string,
) {
  const operationId = crypto.randomUUID()
  const cutoff = new Date(Date.parse(now) - KIOSK_REQUEST_WINDOW_MS).toISOString()
  const session = database.withSession('first-primary')
  const accepted = await session
    .prepare(
      `INSERT INTO kiosk_request_limits(device_id,window_started_at,request_count,operation_id)
    SELECT ?,?,1,? WHERE ${CURRENT_DEVICE}
    ON CONFLICT(device_id) DO UPDATE SET
      window_started_at=CASE WHEN window_started_at<=? THEN excluded.window_started_at ELSE window_started_at END,
      request_count=CASE WHEN window_started_at<=? THEN 1 ELSE request_count+1 END,
      operation_id=excluded.operation_id
    WHERE window_started_at<=? OR request_count<? RETURNING device_id`,
    )
    .bind(
      identity.id,
      now,
      operationId,
      identity.id,
      identity.branchId,
      identity.version,
      now,
      cutoff,
      cutoff,
      cutoff,
      KIOSK_REQUEST_LIMIT,
    )
    .first()
  if (!accepted) {
    const active = await session
      .prepare(`SELECT 1 AS active WHERE ${CURRENT_DEVICE}`)
      .bind(identity.id, identity.branchId, identity.version, now)
      .first()
    if (!active) throw new AuthError('DEVICE_UNAUTHORIZED', '기기 연결 상태를 확인해주세요.', 401)
    throw new AuthError(
      'KIOSK_RATE_LIMITED',
      '조회가 너무 잦습니다. 잠시 후 다시 입력해주세요.',
      429,
    )
  }
  return { session, operationId }
}
/** 지점·탈퇴·뒤 네 자리를 SQL로 제한하고 가린 이름만 반환한다. 회원 상세는 선택 후 별도로 조회한다. */
export async function lookupKioskCandidates(
  database: D1Database,
  identity: DeviceIdentity,
  lastFour: string,
  now: string,
) {
  const { session } = await reserveKioskRequest(database, identity, now)
  const members = await session
    .prepare(
      `SELECT m.id,m.name FROM members m WHERE m.dojo_id=? AND m.phone_last4=? AND m.withdrawn_at IS NULL AND ${CURRENT_DEVICE} ORDER BY m.id LIMIT ?`,
    )
    .bind(
      identity.branchId,
      lastFour,
      identity.id,
      identity.branchId,
      identity.version,
      now,
      KIOSK_CANDIDATE_LIMIT + 1,
    )
    .all<{ id: string; name: string }>()
  const names = members.results.map((member) => maskName(member.name))
  if (names.length > KIOSK_CANDIDATE_LIMIT || new Set(names).size !== names.length)
    return { outcome: 'manager_required', candidates: [] }
  return {
    outcome: names.length ? 'choose' : 'not_found',
    candidates: names.map((displayName) => ({ displayName })),
  }
}
