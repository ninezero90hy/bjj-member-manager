import { INVALID_MEMBER_PHONE, parseMobilePhoneParts } from '../../src/domain/phone.ts'
import type { D1Database } from '@cloudflare/workers-types'
import { kioskNameComparisonKey } from '../../src/domain/kioskLookup.ts'
import {
  DUPLICATE_MEMBER_REGISTRATION,
  MEMBER_REGISTRATION_BUSY,
  parseMemberRegistration,
  type MemberRegistration,
  type RegisteredMember,
} from '../../src/domain/memberManagement.ts'
import { AuthError, credentialHash, isRecord } from '../auth/http.ts'

const RESULT_LIFETIME_MS = 24 * 60 * 60 * 1_000
export const MAX_MEMBER_IDENTITY_ATTEMPTS = 3
export const NON_WITHDRAWN_PHONE_MEMBERS =
  'FROM members WHERE dojo_id = ? AND phone = ? AND withdrawn_at IS NULL'
const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9_-]{16,100}$/

export type MemberActor = { adminId: string; credential: string; version: number }

// 쓰기 직전 세션·계정 버전·지점 권한을 batch 안에서 다시 검사한다.
export const CURRENT_MEMBER_ACTOR = `EXISTS (
  SELECT 1 FROM admins a JOIN admin_sessions s ON s.admin_id = a.id
  JOIN dojos d ON d.id = ?
  WHERE a.id = ? AND a.version = ? AND a.disabled_at IS NULL
    AND s.credential_hash = ? AND s.revoked_at IS NULL AND s.expires_at > ?
    AND (a.role = 'super_admin' OR EXISTS (
      SELECT 1 FROM admin_dojo_permissions permission
      WHERE permission.admin_id = a.id AND permission.dojo_id = d.id
    ))
)`

function registeredResult(value: unknown, dojoId: string): RegisteredMember {
  if (!isRecord(value) || !isRecord(value.member)) throw new Error('회원 저장 결과가 잘못됐습니다.')
  const member = value.member
  const input = parseMemberRegistration({
    name: member.name,
    phone: member.phone,
    registeredDate: member.registeredDate,
    note: member.note,
  })
  if (
    typeof member.id !== 'string' ||
    !member.id ||
    member.branchId !== dojoId ||
    member.belt !== 'white' ||
    member.stripes !== 0 ||
    member.version !== 1 ||
    member.withdrawnAt !== null ||
    'membership' in member
  )
    throw new Error('회원 저장 결과가 잘못됐습니다.')
  return {
    ...input,
    id: member.id,
    branchId: dojoId,
    belt: 'white',
    stripes: 0,
    version: 1,
    withdrawnAt: null,
  }
}

export function nonWithdrawnNames(value: string | null): string[] {
  if (value === null) throw new Error('중복 확인 결과가 없습니다.')
  const names: unknown = JSON.parse(value)
  if (
    !Array.isArray(names) ||
    !names.every((name: unknown): name is string => typeof name === 'string')
  )
    throw new Error('중복 확인 결과 형식이 잘못됐습니다.')
  return names
}

/** 권한·중복·멱등 확인과 회원·감사를 D1 batch 한 번에 확정한다. */
export function createMemberRegistrationStore(database: D1Database) {
  return {
    async register(
      actor: MemberActor,
      dojoId: string,
      registration: MemberRegistration,
      key: string,
      now: string,
    ): Promise<RegisteredMember> {
      const input = parseMemberRegistration(registration)
      const validPhone = Boolean(parseMobilePhoneParts(input.phone))
      if (!IDEMPOTENCY_KEY_PATTERN.test(key))
        throw new AuthError('INVALID_INPUT', '저장 재시도 키를 확인해주세요.')
      const session = database.withSession('first-primary')
      const authority = [
        dojoId,
        actor.adminId,
        actor.version,
        await credentialHash(actor.credential),
        now,
      ]
      const requestHash = await credentialHash(
        JSON.stringify({ operation: 'member_register', dojoId, ...input }),
      )
      const operationId = crypto.randomUUID()
      const member: RegisteredMember = {
        ...input,
        id: crypto.randomUUID(),
        branchId: dojoId,
        belt: 'white',
        stripes: 0,
        version: 1,
        withdrawnAt: null,
      }
      const responseJson = JSON.stringify({ member })
      const requestedName = kioskNameComparisonKey(input.name)
      let knownNames: string[] = []
      // 알려진 이름은 모두 중복이 아니다. 목록에 없는 원문이 나타나면 쓰지 않고 다시 비교한다.
      for (let attempt = 0; attempt < MAX_MEMBER_IDENTITY_ATTEMPTS; attempt += 1) {
        const results = await session.batch<{
          dojoId: string | null
          requestHash: string | null
          responseJson: string | null
          nonWithdrawnNamesJson: string | null
        }>([
          session
            .prepare(
              `INSERT INTO idempotency_requests
            (id, dojo_id, requester_admin_id, idempotency_key, request_hash, response_status, response_json, created_at, expires_at)
            SELECT ?, ?, ?, ?, ?, 201, ?, ?, ? WHERE ${CURRENT_MEMBER_ACTOR}
            AND ? AND NOT EXISTS (SELECT 1 ${NON_WITHDRAWN_PHONE_MEMBERS}
              AND name NOT IN (SELECT value FROM json_each(?)))
            ON CONFLICT(requester_admin_id, idempotency_key) WHERE requester_admin_id IS NOT NULL DO NOTHING`,
            )
            .bind(
              operationId,
              dojoId,
              actor.adminId,
              key,
              requestHash,
              responseJson,
              now,
              new Date(Date.parse(now) + RESULT_LIFETIME_MS).toISOString(),
              ...authority,
              validPhone ? 1 : 0,
              dojoId,
              input.phone,
              JSON.stringify(knownNames),
            ),
          session
            .prepare(
              `INSERT INTO members
            (id, dojo_id, name, phone, phone_last4, registered_date, notes, created_at, updated_at)
            SELECT ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (
              SELECT 1 FROM idempotency_requests WHERE id = ? AND request_hash = ?
            )`,
            )
            .bind(
              member.id,
              dojoId,
              input.name,
              input.phone,
              input.phone.slice(-4),
              input.registeredDate,
              input.note,
              now,
              now,
              operationId,
              requestHash,
            ),
          session
            .prepare(
              `INSERT INTO audit_logs
            (id, dojo_id, member_id, actor_admin_id, operation, target_type, target_id, after_json, created_at)
            SELECT ?, dojo_id, id, ?, 'member_register', 'member', id, ?, ? FROM members WHERE id = ? AND dojo_id = ?`,
            )
            .bind(
              operationId,
              actor.adminId,
              JSON.stringify({ memberId: member.id, version: 1 }),
              now,
              member.id,
              dojoId,
            ),
          session
            .prepare(
              `SELECT saved.dojo_id AS dojoId, saved.request_hash AS requestHash,
                saved.response_json AS responseJson,
                CASE WHEN saved.id IS NULL THEN (SELECT json_group_array(DISTINCT name) ${NON_WITHDRAWN_PHONE_MEMBERS}) END AS nonWithdrawnNamesJson
              FROM (SELECT 1 WHERE ${CURRENT_MEMBER_ACTOR}) authority
              LEFT JOIN idempotency_requests saved ON saved.requester_admin_id = ? AND saved.idempotency_key = ?`,
            )
            .bind(dojoId, input.phone, ...authority, actor.adminId, key),
        ])
        if (results.some((result) => !result.success))
          throw new Error('회원 저장 batch가 실패했습니다.')
        const saved = results[3].results[0]
        if (!saved) throw new AuthError('FORBIDDEN', '현재 회원 등록 권한이 없습니다.', 403)
        if (saved.requestHash !== null) {
          if (saved.dojoId !== dojoId || saved.requestHash !== requestHash)
            throw new AuthError(
              'CONFLICT',
              '같은 저장 키의 입력이 다릅니다. 기존 요청을 먼저 확인해주세요.',
              409,
            )
          if (saved.responseJson === null) throw new Error('회원 저장 결과가 없습니다.')
          const result: unknown = JSON.parse(saved.responseJson)
          return registeredResult(result, dojoId)
        }
        if (!validPhone)
          throw new AuthError(INVALID_MEMBER_PHONE.code, INVALID_MEMBER_PHONE.message)
        knownNames = nonWithdrawnNames(saved.nonWithdrawnNamesJson)
        if (knownNames.some((name) => kioskNameComparisonKey(name) === requestedName))
          throw new AuthError(
            DUPLICATE_MEMBER_REGISTRATION.code,
            DUPLICATE_MEMBER_REGISTRATION.message,
            409,
          )
      }
      throw new AuthError(MEMBER_REGISTRATION_BUSY.code, MEMBER_REGISTRATION_BUSY.message, 409)
    },
  }
}
