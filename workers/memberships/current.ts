import type { D1Database } from '@cloudflare/workers-types'
import { AuthError, credentialHash } from '../auth/http.ts'
import { CURRENT_MEMBER_ACTOR, type MemberActor } from '../members/registration.ts'

export const MEMBERSHIP_PERIOD_DATES_EDITABLE = `(p.membership_type = 'months'
  OR (p.membership_type = 'sessions' AND p.remaining_sessions > 0 AND p.sessions_ended_on IS NULL))`

export type CurrentMutationPeriod = {
  id: string
  version: number
  startDate: string
  endDate: string
  status: 'active' | 'refunded'
}
type MembershipMutationSnapshot =
  | { replay: true }
  | {
      replay: false
      memberVersion: number
      period: CurrentMutationPeriod
    }
type SnapshotRow = {
  allowed?: number
  replayId?: string
  memberId?: string
  memberVersion?: number
  periodId?: string | null
  periodVersion?: number | null
  startDate?: string | null
  endDate?: string | null
  status?: 'active' | 'refunded' | null
}
/** 현재 권한과 확정 재시도를 먼저 확인하고 새 보상·환불은 현재 포인터의 기간만 읽는다. */
export async function readMembershipForMutation(
  database: D1Database,
  actor: MemberActor,
  dojoId: string,
  memberId: string,
  key: string,
  now: string,
): Promise<MembershipMutationSnapshot> {
  const session = database.withSession('first-primary')
  const authority = [
    dojoId,
    actor.adminId,
    actor.version,
    await credentialHash(actor.credential),
    now,
  ]
  const results = await session.batch<SnapshotRow>([
    session.prepare(`SELECT ${CURRENT_MEMBER_ACTOR} AS allowed`).bind(...authority),
    session
      .prepare(
        `SELECT id AS replayId FROM idempotency_requests WHERE requester_admin_id = ? AND idempotency_key = ? AND ${CURRENT_MEMBER_ACTOR}`,
      )
      .bind(actor.adminId, key, ...authority),
    session
      .prepare(
        `SELECT m.id AS memberId, m.version AS memberVersion, p.id AS periodId, p.version AS periodVersion,
      p.start_date AS startDate, p.end_date AS endDate, p.status FROM members m LEFT JOIN membership_periods p
      ON p.dojo_id = m.dojo_id AND p.member_id = m.id AND p.id = m.current_period_id
      WHERE m.dojo_id = ? AND m.id = ? AND ${CURRENT_MEMBER_ACTOR}`,
      )
      .bind(dojoId, memberId, ...authority),
  ])
  if (results.some((result) => !result.success)) throw new Error('현재 이용기간을 읽지 못했습니다.')
  if (results[0].results[0]?.allowed !== 1)
    throw new AuthError('FORBIDDEN', '현재 기간 변경 권한이 없습니다.', 403)
  if (results[1].results[0]?.replayId) return { replay: true }
  const member = results[2].results[0]
  if (!member || member.memberId !== memberId)
    throw new AuthError('MEMBER_NOT_FOUND', '회원을 찾을 수 없습니다.', 404)
  if (member.periodId === null) throw new AuthError('CONFLICT', '현재 이용기간이 없습니다.', 409)
  if (
    typeof member.memberVersion !== 'number' ||
    typeof member.periodId !== 'string' ||
    typeof member.periodVersion !== 'number' ||
    typeof member.startDate !== 'string' ||
    typeof member.endDate !== 'string' ||
    (member.status !== 'active' && member.status !== 'refunded')
  )
    throw new Error('현재 이용기간을 확인할 수 없습니다.')
  return {
    replay: false,
    memberVersion: member.memberVersion,
    period: {
      id: member.periodId,
      version: member.periodVersion,
      startDate: member.startDate,
      endDate: member.endDate,
      status: member.status,
    },
  }
}
