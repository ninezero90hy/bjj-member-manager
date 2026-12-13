import { requireAttendanceContract } from './contract.ts'
import type { D1DatabaseSession } from '@cloudflare/workers-types'
import { addDays, daysUntil, evaluateAttendanceMembership } from '../../src/domain/membership.ts'
import type { CurrentMembership } from '../../src/domain/types.ts'
import { AuthError, isRecord } from '../auth/http.ts'
import type { DeviceIdentity } from '../devices/access.ts'
import { CURRENT_DEVICE } from '../kiosk/lookups.ts'

export const CURRENT_SELECTION = `FROM kiosk_selection_tokens token
 JOIN members m ON m.id=token.member_id AND m.dojo_id=token.dojo_id
 LEFT JOIN membership_periods p ON p.id=m.current_period_id AND p.dojo_id=m.dojo_id AND p.member_id=m.id
 WHERE token.token_hash=? AND token.device_id=? AND token.dojo_id=? AND token.device_version=?
 AND token.expires_at>? AND token.member_version=m.version AND m.withdrawn_at IS NULL
 AND NOT EXISTS(SELECT 1 FROM members other WHERE other.dojo_id=m.dojo_id AND other.phone_last4=m.phone_last4 AND other.withdrawn_at IS NULL
   AND NOT EXISTS(SELECT 1 FROM kiosk_selection_tokens peer WHERE peer.device_id=token.device_id AND peer.lookup_id=token.lookup_id AND peer.member_id=other.id AND peer.member_version=other.version))
 AND ${CURRENT_DEVICE}`
export const NO_CURRENT_PAUSE = `NOT EXISTS(SELECT 1 FROM membership_pauses pause
 WHERE pause.dojo_id=m.dojo_id AND pause.member_id=m.id AND pause.period_id=p.id
 AND pause.status<>'cancelled' AND pause.actual_start_date<=? AND pause.actual_end_date>=?)`
type EligibilityRow = {
  memberId: string
  memberVersion: number
  name: string
  periodId: string | null
  periodVersion: number | null
  startDate: string | null
  endDate: string | null
  periodStatus: 'active' | 'refunded' | null
  productName: string | null
  pausesJson: string
}
/** 기간·휴회·환불을 먼저 확인하고 횟수와 당일 중복은 출석 약정 검사에서 판단한다. */
export function evaluateAttendanceBaseEligibility(
  membership: CurrentMembership | undefined,
  today: string,
) {
  if (!membership) return evaluateAttendanceMembership(undefined, today)
  const { terms: _terms, ...period } = membership
  return evaluateAttendanceMembership(period, today)
}

export type AttendanceEligibility = {
  memberId: string
  memberVersion: number
  periodId: string
  periodVersion: number
  displayName: string
  productName: string | null
  startDate: string
  endDate: string
  remainingDays: number
}
/** 조회와 원자적 저장에서 동일한 선택·기기 조건에 사용할 바인딩 값이다. */
export function selectionBindings(identity: DeviceIdentity, tokenHash: string, now: string) {
  return [
    tokenHash,
    identity.id,
    identity.branchId,
    identity.version,
    now,
    identity.id,
    identity.branchId,
    identity.version,
    now,
  ]
}
/** primary의 선택·회원 버전·기기 권한과 확정 기간·실제 휴회로 새 출석 자격을 판정한다. */
export async function requireAttendanceEligibility(
  session: D1DatabaseSession,
  identity: DeviceIdentity,
  tokenHash: string,
  today: string,
  now: string,
): Promise<AttendanceEligibility> {
  const row = await session
    .prepare(
      `SELECT m.id AS memberId,m.version AS memberVersion,m.name,
    p.id AS periodId,p.version AS periodVersion,p.start_date AS startDate,p.end_date AS endDate,p.status AS periodStatus,
    (SELECT product_name_snapshot FROM membership_purchases purchase WHERE purchase.dojo_id=m.dojo_id AND purchase.member_id=m.id AND purchase.period_id=p.id ORDER BY purchased_at DESC,id DESC LIMIT 1) AS productName,
    (SELECT json_group_array(json_object('startDate',actual_start_date,'endDate',actual_end_date)) FROM membership_pauses pause
      WHERE pause.dojo_id=m.dojo_id AND pause.member_id=m.id AND pause.period_id=p.id AND pause.status<>'cancelled' AND actual_start_date IS NOT NULL AND actual_end_date IS NOT NULL) AS pausesJson
    ${CURRENT_SELECTION}`,
    )
    .bind(...selectionBindings(identity, tokenHash, now))
    .first<EligibilityRow>()
  if (!row) {
    const active = await session
      .prepare(`SELECT 1 WHERE ${CURRENT_DEVICE}`)
      .bind(identity.id, identity.branchId, identity.version, now)
      .first()
    if (!active) throw new AuthError('DEVICE_UNAUTHORIZED', '기기 연결 상태를 확인해주세요.', 401)
    throw new AuthError(
      'SELECTION_EXPIRED',
      '선택이 만료됐거나 회원 정보가 변경됐습니다. 다시 입력해주세요.',
      409,
    )
  }
  const membership = (() => {
    if (row.periodId === null) return undefined
    if (!row.startDate || !row.endDate || !row.periodStatus || row.periodVersion === null)
      throw new Error('기간 조회 실패')
    const decoded: unknown = JSON.parse(row.pausesJson)
    if (!Array.isArray(decoded)) throw new Error('휴회 조회 실패')
    const pauses = decoded.map((entry: unknown) => {
      if (
        !isRecord(entry) ||
        typeof entry.startDate !== 'string' ||
        typeof entry.endDate !== 'string'
      )
        throw new Error('휴회 조회 실패')
      return { startDate: addDays(entry.startDate, 0), endDate: addDays(entry.endDate, 0) }
    })
    const current: CurrentMembership = {
      id: row.periodId,
      startDate: addDays(row.startDate, 0),
      endDate: addDays(row.endDate, 0),
      status: row.periodStatus,
      productName: row.productName,
      pauses,
    }
    return current
  })()
  const decision = evaluateAttendanceBaseEligibility(membership, today)
  if (!decision.allowed)
    throw new AuthError(decision.code, '현재 회원권으로 출석할 수 없습니다.', 409)
  if (!membership || row.periodVersion === null) throw new Error('기간 조회 실패')
  await requireAttendanceContract(session, identity.branchId, row.memberId, membership.id, today)
  return {
    memberId: row.memberId,
    memberVersion: row.memberVersion,
    periodId: membership.id,
    periodVersion: row.periodVersion,
    displayName: row.name,
    productName: membership.productName,
    startDate: membership.startDate,
    endDate: membership.endDate,
    remainingDays: daysUntil(membership.endDate, today) + 1,
  }
}
