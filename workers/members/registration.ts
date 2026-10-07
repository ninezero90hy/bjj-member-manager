import type { D1Database } from '@cloudflare/workers-types'
import {
  parseMemberRegistration,
  type MemberRegistration,
  type RegisteredMember,
} from '../../src/domain/memberManagement.ts'
import { AuthError, credentialHash, isRecord } from '../auth/http.ts'

const RESULT_LIFETIME_MS = 24 * 60 * 60 * 1_000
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

/** 회원·감사·요청자 범위 멱등 결과를 한 batch로 확정하며 같은 키 경합도 한 회원만 생성한다. */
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
      const results = await session.batch<{
        dojoId: string
        requestHash: string
        responseJson: string
      }>([
        session
          .prepare(
            `INSERT INTO idempotency_requests
          (id, dojo_id, requester_admin_id, idempotency_key, request_hash, response_status, response_json, created_at, expires_at)
          SELECT ?, ?, ?, ?, ?, 201, ?, ?, ? WHERE ${CURRENT_MEMBER_ACTOR}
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
            `SELECT dojo_id AS dojoId, request_hash AS requestHash, response_json AS responseJson
          FROM idempotency_requests WHERE requester_admin_id = ? AND idempotency_key = ? AND ${CURRENT_MEMBER_ACTOR}`,
          )
          .bind(actor.adminId, key, ...authority),
      ])
      if (results.some((result) => !result.success))
        throw new Error('회원 저장 batch가 실패했습니다.')
      const saved = results[3].results[0]
      if (!saved) throw new AuthError('FORBIDDEN', '현재 회원 등록 권한이 없습니다.', 403)
      if (saved.dojoId !== dojoId || saved.requestHash !== requestHash)
        throw new AuthError(
          'CONFLICT',
          '같은 저장 키의 입력이 다릅니다. 기존 요청을 먼저 확인해주세요.',
          409,
        )
      if (typeof saved.responseJson !== 'string') throw new Error('회원 저장 결과가 없습니다.')
      const result: unknown = JSON.parse(saved.responseJson)
      return registeredResult(result, dojoId)
    },
  }
}
