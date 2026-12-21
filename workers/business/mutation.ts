import type { D1Database, D1PreparedStatement } from '@cloudflare/workers-types'
import { AuthError, credentialHash, isRecord } from '../auth/http.ts'
import { CURRENT_MEMBER_ACTOR, type MemberActor } from '../members/registration.ts'

const RESULT_LIFETIME_MS = 24 * 60 * 60 * 1_000
export const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9_-]{16,100}$/
export type MutationReceipt = { branchId: string; targetId: string; version: number }
export const OWN_MUTATION = 'EXISTS (SELECT 1 FROM idempotency_requests WHERE id = ?)'

export class BusinessReservationConflict extends AuthError {
  constructor() {
    super('CONFLICT', '다른 변경이 반영됐습니다. 최신 정보를 다시 불러와주세요.', 409)
  }
}

export function mutationDayCondition(condition: { expectedToday?: string; testToday?: string }) {
  if (condition.expectedToday === undefined) return { sql: '1', bindings: [] }
  if (condition.testToday === undefined)
    return { sql: "date('now', '+9 hours') = ?", bindings: [condition.expectedToday] }
  return { sql: '? = ?', bindings: [condition.testToday, condition.expectedToday] }
}

/** 버전 조건이 충족된 요청만 예약하고 모든 후속 쓰기를 그 예약에 묶어 0행 충돌의 부분 저장을 막는다. */
export async function commitBusinessMutation(
  database: D1Database,
  actor: MemberActor,
  dojoId: string,
  key: string,
  now: string,
  operation: string,
  payload: unknown,
  receipt: MutationReceipt,
  condition: {
    sql: string
    bindings: (string | number | null)[]
    expectedToday?: string
    testToday?: string
  },
  statements: (operationId: string) => D1PreparedStatement[],
): Promise<MutationReceipt> {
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
  const dateCondition = mutationDayCondition(condition)
  const operationId = crypto.randomUUID()
  const requestHash = await credentialHash(JSON.stringify({ operation, dojoId, payload }))
  const results = await session.batch<{
    allowed?: number
    dojoId?: string
    requestHash?: string
    responseJson?: string
  }>([
    session.prepare(`SELECT ${CURRENT_MEMBER_ACTOR} AS allowed`).bind(...authority),
    session
      .prepare(
        `INSERT INTO idempotency_requests
      (id, dojo_id, requester_admin_id, idempotency_key, request_hash, response_status, response_json, created_at, expires_at)
      SELECT ?, ?, ?, ?, ?, 200, ?, ?, ? WHERE ${CURRENT_MEMBER_ACTOR} AND (${condition.sql}) AND (${dateCondition.sql})
      ON CONFLICT(requester_admin_id, idempotency_key) WHERE requester_admin_id IS NOT NULL DO NOTHING`,
      )
      .bind(
        operationId,
        dojoId,
        actor.adminId,
        key,
        requestHash,
        JSON.stringify(receipt),
        now,
        new Date(Date.parse(now) + RESULT_LIFETIME_MS).toISOString(),
        ...authority,
        ...condition.bindings,
        ...dateCondition.bindings,
      ),
    ...statements(operationId),
    session
      .prepare(
        `SELECT dojo_id AS dojoId, request_hash AS requestHash, response_json AS responseJson
      FROM idempotency_requests WHERE requester_admin_id = ? AND idempotency_key = ? AND ${CURRENT_MEMBER_ACTOR}`,
      )
      .bind(actor.adminId, key, ...authority),
  ])
  if (results.some((result) => !result.success)) throw new Error('업무 저장 batch가 실패했습니다.')
  if (results[0].results[0]?.allowed !== 1)
    throw new AuthError('FORBIDDEN', '현재 지점 변경 권한이 없습니다.', 403)
  const saved = results.at(-1)?.results[0]
  if (!saved) throw new BusinessReservationConflict()
  if (saved.dojoId !== dojoId || saved.requestHash !== requestHash)
    throw new AuthError('CONFLICT', '다른 변경이 반영됐습니다. 최신 정보를 다시 불러와주세요.', 409)
  if (typeof saved.responseJson !== 'string') throw new Error('저장 결과가 없습니다.')
  const decoded: unknown = JSON.parse(saved.responseJson)
  if (
    !isRecord(decoded) ||
    decoded.branchId !== dojoId ||
    decoded.targetId !== receipt.targetId ||
    typeof decoded.version !== 'number' ||
    !Number.isSafeInteger(decoded.version) ||
    decoded.version < 1
  )
    throw new Error('저장 결과를 확인할 수 없습니다.')
  return { branchId: dojoId, targetId: receipt.targetId, version: decoded.version }
}
