import { effectivePeriodId } from '../memberships/prepaid.ts'
import { nextSchedule, schedulePurchaseField } from '../memberships/schedules.ts'
import type { D1Database } from '@cloudflare/workers-types'
import { addDays, daysUntil, getMembershipStatus } from '../../src/domain/membership.ts'
import type { CurrentMembership } from '../../src/domain/types.ts'
import type { KioskSelection } from '../../src/domain/kioskLookup.ts'
import { AuthError, credentialHash, isRecord } from '../auth/http.ts'
import type { DeviceIdentity } from '../devices/access.ts'
import {
  ATTENDANCE_INTENT_LIFETIME_MS,
  ATTENDANCE_LOOKUP_SUFFIX,
  kioskAttendanceIntentHash,
} from './attendance-intent.ts'
import { CURRENT_DEVICE, reserveKioskRequest } from './lookups.ts'
type SelectionRow = {
  lookupId: string
  periodId: string | null
  memberId: string
  memberVersion: number
  name: string
  startDate: string | null
  endDate: string | null
  periodStatus: CurrentMembership['status'] | null
  productName: string | null
  periodType: 'months' | 'sessions' | null
  remainingSessions: number | null
  pausesJson: string
}
/** 동일 기기·지점·기기 버전·유효 조회 토큰만 선택하며 현재 이용기간을 다시 읽는다. */
export async function selectKioskMember(
  database: D1Database,
  identity: DeviceIdentity,
  token: string,
  today: string,
  now: string,
  attendanceKey?: string,
): Promise<KioskSelection> {
  const { session } = await reserveKioskRequest(database, identity, now)
  const tokenHash = await credentialHash(token)
  const row = await session
    .prepare(
      `SELECT m.name,m.id AS memberId,m.version AS memberVersion,token.lookup_id AS lookupId,p.id AS periodId,coalesce(${nextSchedule('observed.today', 'start_date')},p.start_date) AS startDate,coalesce(${nextSchedule('observed.today', 'end_date')},p.end_date) AS endDate,p.status AS periodStatus,
    p.membership_type AS periodType,p.remaining_sessions AS remainingSessions,
    ${schedulePurchaseField(
      'observed.today',
      'product_name_snapshot',
      `SELECT product_name_snapshot FROM membership_purchases purchase
      WHERE purchase.dojo_id=m.dojo_id AND purchase.member_id=m.id AND purchase.period_id=p.id
      ORDER BY purchased_at DESC,id DESC LIMIT 1`,
    )} AS productName,
    (SELECT json_group_array(json_object('startDate',actual_start_date,'endDate',actual_end_date)) FROM membership_pauses pause WHERE pause.dojo_id=m.dojo_id AND pause.member_id=m.id AND pause.period_id=p.id AND actual_start_date IS NOT NULL AND actual_end_date IS NOT NULL) AS pausesJson
    FROM kiosk_selection_tokens token JOIN members m ON m.id=token.member_id AND m.dojo_id=token.dojo_id
    CROSS JOIN (SELECT ? AS today) observed
    LEFT JOIN membership_periods p ON p.id=${effectivePeriodId('observed.today')} AND p.dojo_id=m.dojo_id AND p.member_id=m.id
    WHERE token.token_hash=? AND token.device_id=? AND token.dojo_id=? AND token.device_version=? AND token.expires_at>? AND token.member_version=m.version AND m.withdrawn_at IS NULL
      AND NOT EXISTS(SELECT 1 FROM members other WHERE other.dojo_id=m.dojo_id AND other.phone_last4=m.phone_last4 AND other.withdrawn_at IS NULL
        AND NOT EXISTS(SELECT 1 FROM kiosk_selection_tokens peer WHERE peer.device_id=token.device_id AND peer.lookup_id=token.lookup_id AND peer.member_id=other.id AND peer.member_version=other.version))
      AND ${CURRENT_DEVICE}`,
    )
    .bind(
      today,
      tokenHash,
      identity.id,
      identity.branchId,
      identity.version,
      now,
      identity.id,
      identity.branchId,
      identity.version,
      now,
    )
    .first<SelectionRow>()
  if (!row) {
    const active = await session
      .prepare(`SELECT 1 AS active WHERE ${CURRENT_DEVICE}`)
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
    if (row.startDate === null || row.endDate === null || row.periodStatus === null)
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
    const period = {
      startDate: addDays(row.startDate, 0),
      endDate: addDays(row.endDate, 0),
      status: row.periodStatus,
      productName: row.productName,
      pauses,
    }
    if (row.periodType !== 'sessions') return period
    if (row.remainingSessions === null) throw new Error('횟수권 잔여 조회 실패')
    return {
      ...period,
      terms: { type: row.periodType, remainingSessions: row.remainingSessions },
    }
  })()
  const status = getMembershipStatus({ membership }, today)
  if (status === 'active' && attendanceKey) {
    const grant = await kioskAttendanceIntentHash(token, attendanceKey, today)
    const lookupId = row.lookupId + ATTENDANCE_LOOKUP_SUFFIX
    const expires = new Date(Date.parse(now) + ATTENDANCE_INTENT_LIFETIME_MS).toISOString()
    const results = await session.batch([
      session
        .prepare(
          `DELETE FROM kiosk_selection_tokens WHERE device_id=? AND dojo_id=? AND lookup_id=? AND ${CURRENT_DEVICE}`,
        )
        .bind(
          identity.id,
          identity.branchId,
          lookupId,
          identity.id,
          identity.branchId,
          identity.version,
          now,
        ),
      session
        .prepare(
          `INSERT INTO kiosk_selection_tokens(token_hash,device_id,dojo_id,device_version,lookup_id,member_id,expires_at,member_version)
          SELECT ?,token.device_id,token.dojo_id,token.device_version,?,token.member_id,?,token.member_version
          FROM kiosk_selection_tokens token JOIN members m ON m.dojo_id=token.dojo_id AND m.id=token.member_id
          WHERE token.token_hash=? AND token.device_id=? AND token.dojo_id=? AND token.device_version=?
          AND token.member_id=? AND token.member_version=? AND token.member_version=m.version AND token.expires_at>?
          AND m.withdrawn_at IS NULL AND ${CURRENT_DEVICE}`,
        )
        .bind(
          grant,
          lookupId,
          expires,
          tokenHash,
          identity.id,
          identity.branchId,
          identity.version,
          row.memberId,
          row.memberVersion,
          now,
          identity.id,
          identity.branchId,
          identity.version,
          now,
        ),
    ])
    if (results[1]?.meta.changes !== 1)
      throw new AuthError('SELECTION_EXPIRED', '회원 정보가 변경됐습니다. 다시 입력해주세요.', 409)
  }
  return {
    displayName: row.name,
    today,
    status,
    productName: membership?.productName ?? null,
    ...(attendanceKey &&
    status === 'expired' &&
    row.periodType === 'sessions' &&
    row.remainingSessions === 0 &&
    row.endDate &&
    today <= row.endDate
      ? { remainingSessions: 0 }
      : {}),
    endDate: membership?.endDate ?? null,
    remainingDays:
      membership && status !== 'expired'
        ? Math.max(0, daysUntil(membership.endDate, today) + 1)
        : 0,
  }
}
