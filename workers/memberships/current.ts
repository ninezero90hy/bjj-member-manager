import type { D1Database } from '@cloudflare/workers-types'
import { seoulDateAt } from '../../src/domain/membership.ts'
import { AuthError, credentialHash } from '../auth/http.ts'
import { effectivePeriodId, hasPendingReservation } from './prepaid.ts'
import { CURRENT_MEMBER_ACTOR, type MemberActor } from '../members/registration.ts'

export const MEMBERSHIP_PERIOD_DATES_EDITABLE = `(p.membership_type = 'months'
  OR (p.membership_type = 'sessions' AND p.remaining_sessions > 0 AND p.sessions_ended_on IS NULL))`

export type TestReservationClock = 'request' | { today: string }
/** 저장 예약은 D1 시계를 사용하고 격리 테스트만 날짜를 주입한다. */
export function reservationDay(today: string, clock?: TestReservationClock) {
  return {
    expectedToday: today,
    ...(clock ? { testToday: clock === 'request' ? today : clock.today } : {}),
  }
}
export const MEMBERSHIP_RETURN_ELIGIBLE = `p.status='active' AND p.end_date>=? AND ${MEMBERSHIP_PERIOD_DATES_EDITABLE}`
export const MEMBERSHIP_GENERAL_EDITABLE = `p.status = 'active' AND p.end_date >= ?
  AND ${MEMBERSHIP_PERIOD_DATES_EDITABLE}
  AND NOT EXISTS (SELECT 1 FROM membership_pauses active_pause
    WHERE active_pause.dojo_id=p.dojo_id AND active_pause.member_id=p.member_id AND active_pause.period_id=p.id
      AND active_pause.actual_start_date <= ? AND active_pause.actual_end_date >= ?)`

/**
 * 현재 이용기간(p)에 예약·진행 중인 휴회가 없는지 검사한다. 휴회 마지막 날까지 포함한다.
 * @param today 한국 날짜를 나타내는 내부 SQL 식 또는 바인딩 자리표시자
 */
export function noOpenPause(today: string) {
  return `NOT EXISTS (SELECT 1 FROM membership_pauses h
  WHERE h.dojo_id=p.dojo_id AND h.member_id=p.member_id AND h.period_id=p.id
    AND h.status='registered' AND h.actual_end_date >= ${today})`
}

export const NO_OPEN_PAUSE = noOpenPause('?')

export type CurrentMutationPeriod = {
  id: string
  version: number
  startDate: string
  endDate: string
  status: 'active' | 'refunded'
  type: 'months' | 'sessions'
}
type MembershipMutationSnapshot =
  | { replay: true }
  | {
      replay: false
      memberVersion: number
      generalEditable: boolean
      hasOpenPause: boolean
      pendingReservation: boolean
      returnEligible: boolean
      period: CurrentMutationPeriod
    }
type SnapshotRow = {
  allowed?: number
  replayId?: string
  memberId?: string
  memberVersion?: number
  withdrawnAt?: string | null
  periodId?: string | null
  periodVersion?: number | null
  startDate?: string | null
  endDate?: string | null
  status?: 'active' | 'refunded' | null
  generalEditable?: number
  hasOpenPause?: number
  pendingReservation?: number
  periodType?: 'months' | 'sessions' | null
  returnEligible?: number
}
/** 현재 권한과 확정 재시도를 먼저 확인하고 새 보상·환불은 현재 포인터의 기간만 읽는다. */
export async function readMembershipForMutation(
  database: D1Database,
  actor: MemberActor,
  dojoId: string,
  memberId: string,
  key: string,
  now: string,
  reservedTarget = false,
): Promise<MembershipMutationSnapshot> {
  const session = database.withSession('first-primary')
  const today = seoulDateAt(new Date(now))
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
        `SELECT m.id AS memberId, m.version AS memberVersion, m.withdrawn_at AS withdrawnAt, p.id AS periodId, p.version AS periodVersion,
      p.start_date AS startDate, p.end_date AS endDate, p.status, p.membership_type AS periodType,
      CASE WHEN ${MEMBERSHIP_GENERAL_EDITABLE} THEN 1 ELSE 0 END AS generalEditable,
      NOT (${NO_OPEN_PAUSE}) AS hasOpenPause,
      ${hasPendingReservation('?')} AS pendingReservation,
      CASE WHEN ${MEMBERSHIP_RETURN_ELIGIBLE} THEN 1 ELSE 0 END AS returnEligible
      FROM members m LEFT JOIN membership_periods p
      ON p.dojo_id = m.dojo_id AND p.member_id = m.id AND p.id = ${reservedTarget ? 'CASE WHEN ' + hasPendingReservation('?') + ' THEN m.reserved_period_id END' : effectivePeriodId('?')}
      WHERE m.dojo_id = ? AND m.id = ? AND ${CURRENT_MEMBER_ACTOR}`,
      )
      .bind(today, today, today, today, today, today, today, dojoId, memberId, ...authority),
  ])
  if (results.some((result) => !result.success)) throw new Error('현재 이용기간을 읽지 못했습니다.')
  if (results[0].results[0]?.allowed !== 1)
    throw new AuthError('FORBIDDEN', '현재 기간 변경 권한이 없습니다.', 403)
  if (results[1].results[0]?.replayId) return { replay: true }
  const member = results[2].results[0]
  if (!member || member.memberId !== memberId)
    throw new AuthError('MEMBER_NOT_FOUND', '회원을 찾을 수 없습니다.', 404)
  if (member.withdrawnAt !== null)
    throw new AuthError('CONFLICT', '탈퇴한 회원의 회원권은 변경할 수 없습니다.', 409)
  if (member.periodId === null) throw new AuthError('CONFLICT', '현재 이용기간이 없습니다.', 409)
  if (
    typeof member.memberVersion !== 'number' ||
    typeof member.periodId !== 'string' ||
    typeof member.periodVersion !== 'number' ||
    typeof member.startDate !== 'string' ||
    typeof member.endDate !== 'string' ||
    (member.status !== 'active' && member.status !== 'refunded') ||
    (member.periodType !== 'months' && member.periodType !== 'sessions')
  )
    throw new Error('현재 이용기간을 확인할 수 없습니다.')
  return {
    replay: false,
    memberVersion: member.memberVersion,
    generalEditable: member.generalEditable === 1,
    hasOpenPause: member.hasOpenPause === 1,
    pendingReservation: member.pendingReservation === 1,
    returnEligible: member.returnEligible === 1,
    period: {
      id: member.periodId,
      version: member.periodVersion,
      startDate: member.startDate,
      endDate: member.endDate,
      status: member.status,
      type: member.periodType,
    },
  }
}
