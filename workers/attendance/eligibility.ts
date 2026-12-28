import { effectivePeriodId } from '../memberships/prepaid.ts'
import type { KioskSelection } from '../../src/domain/kioskLookup.ts'
import {
  ATTENDANCE_INTENT_LIFETIME_MS,
  ATTENDANCE_LOOKUP_SUFFIX,
} from '../kiosk/attendance-intent.ts'
import { nextSchedule, schedulePurchaseField } from '../memberships/schedules.ts'
import { requireAttendanceContract, SAME_DAY_ATTENDANCE } from './contract.ts'
import type { D1DatabaseSession } from '@cloudflare/workers-types'
import { addDays, daysUntil, evaluateAttendanceMembership } from '../../src/domain/membership.ts'
import type { CurrentMembership } from '../../src/domain/types.ts'
import { AuthError, isRecord } from '../auth/http.ts'
import type { DeviceIdentity } from '../devices/access.ts'
import { CURRENT_DEVICE } from '../kiosk/lookups.ts'

const MEMBERSHIP_ONLY_CHANGE = `(m.version=token.member_version+1 AND EXISTS(
 SELECT 1 FROM audit_logs change
 WHERE change.dojo_id=m.dojo_id AND change.member_id=m.id AND change.target_type='membership_period'
 AND change.target_id=p.id AND change.created_at=m.updated_at
 AND (
   (change.operation IN ('membership_refund','membership_pause','membership_adjustment')
    AND json_extract(change.after_json,'$.version')=p.version)
   OR (change.operation='membership_session_adjustment' AND p.membership_type='sessions'
    AND p.remaining_sessions=0 AND p.updated_at=m.updated_at
    AND EXISTS(SELECT 1 FROM membership_session_ends ended
      WHERE ended.adjustment_id=change.id AND ended.source='adjustment'
      AND ended.dojo_id=p.dojo_id AND ended.member_id=p.member_id AND ended.period_id=p.id
      AND ended.ended_on=p.sessions_ended_on))
 )
))`

function selectionQuery(classifyMembershipChange = false) {
  const exactVersion = 'token.member_version=m.version'
  const issuedAtOffset = '-' + ATTENDANCE_INTENT_LIFETIME_MS / 1000 + ' seconds'
  const memberVersion = classifyMembershipChange
    ? '(' + exactVersion + ' OR ' + MEMBERSHIP_ONLY_CHANGE + ')'
    : exactVersion
  const peerVersion = classifyMembershipChange
    ? '(peer.member_version=other.version OR other.id=m.id)'
    : 'peer.member_version=other.version'

  return `FROM kiosk_selection_tokens token
 JOIN members m ON m.id=token.member_id AND m.dojo_id=token.dojo_id
 CROSS JOIN (SELECT ? AS today) observed
 LEFT JOIN membership_periods p ON p.id=${effectivePeriodId('observed.today')} AND p.dojo_id=m.dojo_id AND p.member_id=m.id
 WHERE token.token_hash=? AND token.device_id=? AND token.dojo_id=? AND token.device_version=?
 AND token.expires_at>? AND ${memberVersion} AND m.withdrawn_at IS NULL
 AND (? IS NULL OR date(token.expires_at, '${issuedAtOffset}', '+9 hours')=?)
 AND NOT EXISTS(SELECT 1 FROM members other WHERE other.dojo_id=m.dojo_id AND other.phone_last4=m.phone_last4 AND other.withdrawn_at IS NULL
   AND NOT EXISTS(SELECT 1 FROM kiosk_selection_tokens peer WHERE peer.device_id=token.device_id AND peer.lookup_id=replace(token.lookup_id,'${ATTENDANCE_LOOKUP_SUFFIX}','') AND peer.member_id=other.id AND ${peerVersion}))
 AND ${CURRENT_DEVICE}`
}
export const CURRENT_SELECTION = selectionQuery()
export const NO_CURRENT_PAUSE = `NOT EXISTS(SELECT 1 FROM membership_pauses pause
 WHERE pause.dojo_id=m.dojo_id AND pause.member_id=m.id AND pause.period_id=p.id
 AND pause.status<>'cancelled' AND pause.actual_start_date<=? AND pause.actual_end_date>=?)`

/** 같은 기간에 잔여가 있던 횟수권의 연장 한 건만 조회와 저장 사이의 버전 변경으로 허용한다. */
export const ATTENDANCE_VERSION_ALLOWED = `(
  (m.version=? AND (p.version=? OR ${SAME_DAY_ATTENDANCE}))
  OR (m.version=?+1 AND p.version=?+1 AND p.membership_type='sessions'
    AND p.remaining_sessions>0 AND p.sessions_ended_on IS NULL AND m.updated_at=p.updated_at
    AND EXISTS(SELECT 1 FROM audit_logs renewal
      WHERE renewal.dojo_id=m.dojo_id AND renewal.member_id=m.id AND renewal.created_at=m.updated_at
        AND renewal.operation='membership_purchase' AND renewal.target_type='membership_period'
        AND renewal.target_id=p.id AND json_extract(renewal.after_json,'$.attendanceCompatibleRenewal')=1
        AND json_extract(renewal.before_json,'$.memberVersion')=m.version-1
        AND json_extract(renewal.before_json,'$.periodVersion')=p.version-1))
)`

/** 조회한 회원·기간 버전과 당일 중복의 바인딩 순서를 두 저장 경로에서 유지한다. */
export function attendanceVersionBindings(
  memberVersion: number,
  periodVersion: number,
  today: string,
) {
  return [memberVersion, periodVersion, today, memberVersion, periodVersion]
}

type EligibilityRow = {
  memberId: string
  memberVersion: number
  selectionVersion: number
  name: string
  periodId: string | null
  periodVersion: number | null
  startDate: string | null
  endDate: string | null
  periodStatus: 'active' | 'refunded' | null
  sessionsEndedOn: string | null
  productName: string | null
  pausesJson: string
}
/** 종료 확정은 당일에도 적용하고 일반 잔여와 중복은 출석 약정에서 판단한다. */
export function evaluateAttendanceBaseEligibility(
  membership: CurrentMembership | undefined,
  today: string,
) {
  if (!membership) return evaluateAttendanceMembership(undefined, today)
  if (membership.status === 'active' && membership.sessionsEndedOn === today)
    return { allowed: false, status: 'expired', code: 'MEMBERSHIP_SESSIONS_EXHAUSTED' } as const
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
export function selectionBindings(
  identity: DeviceIdentity,
  tokenHash: string,
  now: string,
  selectionTime = now,
  issuedDay: string | null = null,
) {
  return [
    tokenHash,
    identity.id,
    identity.branchId,
    identity.version,
    selectionTime,
    issuedDay,
    issuedDay,
    identity.id,
    identity.branchId,
    identity.version,
    now,
  ]
}
export class KioskMembershipRejection extends AuthError {
  readonly member: KioskSelection

  constructor(code: string, message: string, member: KioskSelection) {
    super(code, message, 409)
    this.member = member
  }
}

/** primary의 선택·회원 버전·기기 권한과 확정 기간·실제 휴회로 새 출석 자격을 판정한다. */
export async function requireAttendanceEligibility(
  session: D1DatabaseSession,
  identity: DeviceIdentity,
  tokenHash: string,
  today: string,
  now: string,
  selectionTime = now,
  issuedDay: string | null = null,
): Promise<AttendanceEligibility> {
  const row = await session
    .prepare(
      `SELECT m.id AS memberId,m.version AS memberVersion,token.member_version AS selectionVersion,m.name,
    p.id AS periodId,p.version AS periodVersion,coalesce(${nextSchedule('observed.today', 'start_date')},p.start_date) AS startDate,coalesce(${nextSchedule('observed.today', 'end_date')},p.end_date) AS endDate,p.status AS periodStatus,
    p.sessions_ended_on AS sessionsEndedOn,
    ${schedulePurchaseField(
      'observed.today',
      'product_name_snapshot',
      `SELECT product_name_snapshot FROM membership_purchases purchase
      WHERE purchase.dojo_id=m.dojo_id AND purchase.member_id=m.id AND purchase.period_id=p.id
      ORDER BY purchased_at DESC,id DESC LIMIT 1`,
    )} AS productName,
    (SELECT json_group_array(json_object('startDate',actual_start_date,'endDate',actual_end_date)) FROM membership_pauses pause
      WHERE pause.dojo_id=m.dojo_id AND pause.member_id=m.id AND pause.period_id=p.id AND pause.status<>'cancelled' AND actual_start_date IS NOT NULL AND actual_end_date IS NOT NULL) AS pausesJson
    ${selectionQuery(true)}`,
    )
    .bind(today, ...selectionBindings(identity, tokenHash, now, selectionTime, issuedDay))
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
      ...(row.sessionsEndedOn ? { sessionsEndedOn: addDays(row.sessionsEndedOn, 0) } : {}),
    }
    return current
  })()
  const decision = evaluateAttendanceBaseEligibility(membership, today)
  if (!decision.allowed && decision.status === 'none')
    throw new AuthError(decision.code, '현재 회원권으로 출석할 수 없습니다.', 409)
  if (!membership || row.periodVersion === null) throw new Error('기간 조회 실패')
  const member: KioskSelection = {
    displayName: row.name,
    today,
    status: decision.status,
    productName: membership.productName,
    endDate: membership.endDate,
    remainingDays: Math.max(0, daysUntil(membership.endDate, today) + 1),
  }
  if (!decision.allowed)
    throw new KioskMembershipRejection(decision.code, '현재 회원권으로 출석할 수 없습니다.', member)
  if (row.memberVersion !== row.selectionVersion)
    throw new AuthError('SELECTION_EXPIRED', '회원 정보가 변경됐습니다. 다시 입력해주세요.', 409)
  try {
    await requireAttendanceContract(session, identity.branchId, row.memberId, membership.id, today)
  } catch (error) {
    if (error instanceof AuthError)
      throw new KioskMembershipRejection(error.code, error.message, member)
    throw error
  }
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
