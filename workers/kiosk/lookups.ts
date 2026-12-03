import type { D1Database } from '@cloudflare/workers-types'
import { maskName } from '../../src/domain/membership.ts'
import { KIOSK_SELECTION_LIFETIME_MS } from '../../src/domain/kioskLookup.ts'
import { AuthError, randomCredential, credentialHash } from '../auth/http.ts'
import type { DeviceIdentity } from '../devices/access.ts'
import { activeDeviceCredential } from '../devices/policy.ts'
export const KIOSK_REQUEST_WINDOW_MS = 60_000
export const KIOSK_REQUEST_LIMIT = 20
export const KIOSK_CANDIDATE_LIMIT = 10
export const CURRENT_DEVICE = `EXISTS(SELECT 1 FROM kiosk_devices d WHERE d.id=? AND d.dojo_id=? AND d.version=? AND ${activeDeviceCredential('d')})`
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
      `SELECT m.id,m.name,m.version FROM members m WHERE m.dojo_id=? AND m.phone_last4=? AND m.withdrawn_at IS NULL AND ${CURRENT_DEVICE} ORDER BY m.id LIMIT ?`,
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
    .all<{ id: string; name: string; version: number }>()
  const names = members.results.map((member) => maskName(member.name))
  if (names.length > KIOSK_CANDIDATE_LIMIT || new Set(names).size !== names.length) {
    const revoked = await session.batch([
      session
        .prepare(`DELETE FROM kiosk_selection_tokens WHERE device_id=? AND ${CURRENT_DEVICE}`)
        .bind(identity.id, identity.id, identity.branchId, identity.version, now),
      session
        .prepare(`SELECT 1 AS active WHERE ${CURRENT_DEVICE}`)
        .bind(identity.id, identity.branchId, identity.version, now),
    ])
    if (!revoked[1]?.results.length)
      throw new AuthError('DEVICE_UNAUTHORIZED', '기기 연결 상태를 확인해주세요.', 401)
    return { outcome: 'manager_required', candidates: [] }
  }
  const lookupId = crypto.randomUUID()
  const expiresAt = new Date(Date.parse(now) + KIOSK_SELECTION_LIFETIME_MS).toISOString()
  const candidates = members.results.map((member) => ({
    id: member.id,
    name: member.name,
    version: member.version,
    displayName: maskName(member.name),
    selectionToken: randomCredential(),
  }))
  const hashes = await Promise.all(
    candidates.map((candidate) => credentialHash(candidate.selectionToken)),
  )
  const results = await session.batch<{ total?: number }>([
    session
      .prepare(`DELETE FROM kiosk_selection_tokens WHERE device_id=? AND ${CURRENT_DEVICE}`)
      .bind(identity.id, identity.id, identity.branchId, identity.version, now),
    ...candidates.map((candidate, index) =>
      session
        .prepare(
          `INSERT INTO kiosk_selection_tokens(token_hash,device_id,dojo_id,device_version,lookup_id,member_id,expires_at,member_version) SELECT ?,?,?,?,?,?,?,? WHERE ${CURRENT_DEVICE} AND EXISTS(SELECT 1 FROM members WHERE id=? AND dojo_id=? AND withdrawn_at IS NULL AND phone_last4=? AND name=? AND version=?)`,
        )
        .bind(
          hashes[index]!,
          identity.id,
          identity.branchId,
          identity.version,
          lookupId,
          candidate.id,
          expiresAt,
          candidate.version,
          identity.id,
          identity.branchId,
          identity.version,
          now,
          candidate.id,
          identity.branchId,
          lastFour,
          candidate.name,
          candidate.version,
        ),
    ),
    session
      .prepare(`SELECT 1 AS active WHERE ${CURRENT_DEVICE}`)
      .bind(identity.id, identity.branchId, identity.version, now),
    session
      .prepare('SELECT member_id FROM kiosk_selection_tokens WHERE device_id=? AND lookup_id=?')
      .bind(identity.id, lookupId),
    session
      .prepare(
        'SELECT count(*) AS total FROM (SELECT 1 FROM members WHERE dojo_id=? AND phone_last4=? AND withdrawn_at IS NULL LIMIT ?)',
      )
      .bind(identity.branchId, lastFour, KIOSK_CANDIDATE_LIMIT + 1),
  ])
  if (!results.at(-3)?.results.length)
    throw new AuthError('DEVICE_UNAUTHORIZED', '기기 연결 상태를 확인해주세요.', 401)
  if (
    results.at(-2)?.results.length !== candidates.length ||
    results.at(-1)?.results[0]?.total !== candidates.length
  )
    throw new AuthError('LOOKUP_CHANGED', '회원 정보가 변경됐습니다. 다시 입력해주세요.', 409)
  return {
    outcome: candidates.length ? 'choose' : 'not_found',
    candidates: candidates.map(({ displayName, selectionToken }) => ({
      displayName,
      selectionToken,
    })),
  }
}
