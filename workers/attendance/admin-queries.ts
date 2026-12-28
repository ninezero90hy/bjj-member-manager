import { effectivePeriodId } from '../memberships/prepaid.ts'
import { hasAttendanceRefund } from './refunded-membership.ts'
import { scheduleWeeklyDays } from '../memberships/schedules.ts'
import { ATTENDANCE_PRODUCT_FILTER_ERROR } from '../../src/domain/attendanceMembers.ts'
import { MEMBER_STATES, type MemberState } from '../../src/domain/memberManagement.ts'
import type { D1Database } from '@cloudflare/workers-types'
import {
  type AttendanceEntry,
  type AttendanceList,
  type AttendanceRange,
  type AttendanceSummary,
  type AttendanceSummaryMember,
  type AttendanceMemberRange,
  type AttendanceMembers,
} from '../../src/domain/adminAttendance.ts'
import { AuthError, credentialHash } from '../auth/http.ts'
import { CURRENT_MEMBER_ACTOR, type MemberActor } from '../members/registration.ts'
import { CURRENT_MEMBER_STATUS, literalSearch } from '../members/queries.ts'

type AttendanceDirectoryRow = {
  registeredDate: string
  updatedAt: string
  lastAttendanceDate: string | null
  memberId: string
  name: string
  phoneLast4: string
  count: number
  status: MemberState
  contractType: 'months' | 'sessions' | null
  weeklyAttendanceDays: number | null
  remainingSessions: number | null
  matchesName: number
  matchesProduct: number
}

const ATTENDANCE_ENTRY_COLUMNS = `a.id,a.member_id AS memberId,m.name,a.attendance_date AS attendanceDate,
  a.checked_in_at AS checkedInAt,a.source,a.reason,a.version,a.contract_type AS contractType,
  a.weekly_attendance_days AS weeklyAttendanceDays,a.attended_week_days AS attendedWeekDays,
  a.remaining_sessions_after AS remainingSessions`
type AttendanceEntryRow = Omit<AttendanceEntry, 'contract'> & {
  refunded?: number
  contractType: 'months' | 'sessions' | null
  weeklyAttendanceDays: number | null
  attendedWeekDays: number | null
  remainingSessions: number | null
}

function attendanceEntry(row: AttendanceEntryRow): AttendanceEntry {
  const {
    contractType,
    weeklyAttendanceDays,
    attendedWeekDays,
    remainingSessions,
    refunded,
    ...record
  } = row
  const entry = { ...record, ...(refunded === 1 ? { refundedMembership: true } : {}) }
  if (contractType === null) return entry
  if (contractType === 'months' && weeklyAttendanceDays !== null && attendedWeekDays !== null)
    return { ...entry, contract: { type: contractType, weeklyAttendanceDays, attendedWeekDays } }
  if (contractType === 'sessions' && remainingSessions !== null)
    return { ...entry, contract: { type: contractType, remainingSessions } }
  throw new Error('출석 당시 회원권 약정 조회에 실패했습니다.')
}

/** 현재 권한과 조건에 맞는 회원만 선택하고 해당 기간 출석을 ID별로 집계한다. */
export async function readAdminAttendanceMembers(
  database: D1Database,
  actor: MemberActor,
  dojoId: string,
  range: { startDate: string; endDate: string },
  q: string,
  includeExpired: boolean,
  today: string,
  now: string,
  selectedMemberId: string | null = null,
  productIds: string[] = [],
): Promise<AttendanceMembers & { excludedSelectedMemberId?: string | null }> {
  const session = database.withSession('first-primary')
  const authority = [
    dojoId,
    actor.adminId,
    actor.version,
    await credentialHash(actor.credential),
    now,
  ]
  const productsJson = JSON.stringify(productIds)
  const results = await session.batch<
    AttendanceDirectoryRow | { allowed: number; unknownProducts: number }
  >([
    session
      .prepare(
        `SELECT ${CURRENT_MEMBER_ACTOR} AS allowed,
      (SELECT count(*) FROM json_each(?) requested WHERE NOT EXISTS(
        SELECT 1 FROM membership_products product WHERE product.dojo_id = ? AND product.id = requested.value
      )) AS unknownProducts`,
      )
      .bind(...authority, productsJson, dojoId),
    session
      .prepare(
        `WITH selected AS (
          SELECT m.id,m.dojo_id,m.name,m.phone_last4,m.withdrawn_at,m.registered_date,m.updated_at,
            CASE WHEN m.name LIKE ? ESCAPE '\\' THEN 1 ELSE 0 END AS matchesName,
            ${CURRENT_MEMBER_STATUS} AS status,
            p.membership_type AS contractType, (SELECT ${scheduleWeeklyDays('observed.today')} FROM (SELECT ? AS today) observed) AS weeklyAttendanceDays,
            p.remaining_sessions AS remainingSessions
          FROM members m LEFT JOIN membership_periods p
            ON p.id=${effectivePeriodId('?')} AND p.dojo_id=m.dojo_id AND p.member_id=m.id
          WHERE m.dojo_id=? AND (m.name LIKE ? ESCAPE '\\' OR m.id=?) AND ${CURRENT_MEMBER_ACTOR}
        ), candidates AS (
          SELECT selected.*, CASE WHEN ? = '[]' OR (
            EXISTS (
              SELECT 1 FROM attendances matched
              WHERE matched.dojo_id=selected.dojo_id AND matched.member_id=selected.id
                AND matched.attendance_date BETWEEN ? AND ?
                AND NOT ${hasAttendanceRefund('matched')}
                AND matched.contract_product_id IN (SELECT value FROM json_each(?))
            )
          ) THEN 1 ELSE 0 END AS matchesProduct
          FROM selected
        )
        SELECT m.id AS memberId,m.name,m.phone_last4 AS phoneLast4,
          COUNT(a.id) AS count, MAX(a.attendance_date) AS lastAttendanceDate,
          m.registered_date AS registeredDate, m.updated_at AS updatedAt, m.status,m.contractType,m.weeklyAttendanceDays,m.remainingSessions,
          m.matchesName,m.matchesProduct
        FROM candidates m LEFT JOIN attendances a
          ON a.dojo_id=m.dojo_id AND a.member_id=m.id AND a.attendance_date>=? AND a.attendance_date<=?
          AND NOT ${hasAttendanceRefund('a')}
        WHERE (m.matchesName=1 AND m.matchesProduct=1 AND (?=1 OR m.status<>'expired')) OR m.id=?
        GROUP BY m.id,m.name,m.phone_last4,m.withdrawn_at,m.status
        HAVING COUNT(a.id)>0 OR (m.id=? AND m.withdrawn_at IS NULL)
        ORDER BY count DESC,m.name COLLATE BINARY,m.id COLLATE BINARY`,
      )
      .bind(
        literalSearch(q),
        today,
        today,
        today,
        today,
        today,
        today,
        dojoId,
        literalSearch(q),
        selectedMemberId,
        ...authority,
        productsJson,
        range.startDate,
        range.endDate,
        productsJson,
        range.startDate,
        range.endDate,
        includeExpired ? 1 : 0,
        selectedMemberId,
        selectedMemberId,
      ),
  ])
  if (results.some((result) => !result.success)) throw new Error('출석 회원 조회 실패')
  const access = results[0].results[0]
  if (!access || !('allowed' in access) || access.allowed !== 1)
    throw new AuthError('FORBIDDEN', '현재 출석 조회 권한이 없습니다.', 403)
  if (access.unknownProducts !== 0)
    throw new AuthError('INVALID_ATTENDANCE_PRODUCT', ATTENDANCE_PRODUCT_FILTER_ERROR)
  const candidates = results[1].results.map((row) => {
    if ('allowed' in row || !MEMBER_STATES.includes(row.status))
      throw new Error('출석 회원 조회 형식 오류')
    return row
  })
  const selected = candidates.find((row) => row.memberId === selectedMemberId)
  const excludedExpired =
    !includeExpired && selected?.status === 'expired' ? selected.memberId : null
  const excludedProduct =
    !excludedExpired && selected?.matchesProduct === 0 ? selected.memberId : undefined
  const members = candidates
    .filter(
      (row) =>
        row.count > 0 &&
        row.matchesName === 1 &&
        row.matchesProduct === 1 &&
        (includeExpired || row.status !== 'expired'),
    )
    .map((row): AttendanceMembers['members'][number] => {
      const {
        contractType,
        weeklyAttendanceDays,
        remainingSessions,
        matchesName: _matchesName,
        matchesProduct: _matchesProduct,
        ...member
      } = row
      const listed = { ...member, expired: member.status === 'expired' }
      if (contractType === null) return listed
      if (contractType === 'months' && weeklyAttendanceDays !== null)
        return { ...listed, contract: { type: contractType, weeklyAttendanceDays } }
      if (contractType === 'sessions' && remainingSessions !== null)
        return { ...listed, contract: { type: contractType, remainingSessions } }
      throw new Error('현재 회원권 약정 조회에 실패했습니다.')
    })
  return {
    branchId: dojoId,
    today,
    ...range,
    q,
    includeExpired,
    ...(productIds.length ? { productIds } : {}),
    members,
    ...(selectedMemberId !== null ? { excludedSelectedMemberId: excludedExpired } : {}),
    ...(excludedProduct ? { excludedSelectedProductMemberId: excludedProduct } : {}),
  }
}

/** 같은 primary batch의 권한과 출석 행을 기준으로 회원 ID별 횟수를 집계한다. */
export async function readAdminAttendanceSummary(
  database: D1Database,
  actor: MemberActor,
  dojoId: string,
  range: { startDate: string; endDate: string },
  today: string,
  now: string,
): Promise<AttendanceSummary> {
  const session = database.withSession('first-primary')
  const authority = [
    dojoId,
    actor.adminId,
    actor.version,
    await credentialHash(actor.credential),
    now,
  ]
  const results = await session.batch<AttendanceSummaryMember | { allowed: number }>([
    session.prepare(`SELECT ${CURRENT_MEMBER_ACTOR} AS allowed`).bind(...authority),
    session
      .prepare(
        `SELECT a.member_id AS memberId,m.name,COUNT(*) AS count,MAX(a.attendance_date) AS lastAttendanceDate
      FROM attendances a JOIN members m ON m.dojo_id=a.dojo_id AND m.id=a.member_id
      WHERE a.dojo_id=? AND a.attendance_date>=? AND a.attendance_date<=? AND ${CURRENT_MEMBER_ACTOR}
      GROUP BY a.member_id,m.name ORDER BY count DESC,m.name COLLATE BINARY,a.member_id COLLATE BINARY`,
      )
      .bind(dojoId, range.startDate, range.endDate, ...authority),
  ])
  if (results.some((result) => !result.success)) throw new Error('출석 집계 조회 실패')
  const access = results[0].results[0]
  if (!access || !('allowed' in access) || access.allowed !== 1)
    throw new AuthError('FORBIDDEN', '현재 출석 조회 권한이 없습니다.', 403)
  const members = results[1].results.map((row) => {
    if ('allowed' in row) throw new Error('출석 집계 조회 형식 오류')
    return row
  })
  return {
    branchId: dojoId,
    today,
    ...range,
    members,
    totalAttendances: members.reduce((sum, member) => sum + member.count, 0),
  }
}

/** 현재 권한과 회원 존재를 확인하고 출석 기록 화면에 필요한 환불 제외 내역을 읽는다. */
export async function readAdminAttendanceMemberRange(
  database: D1Database,
  actor: MemberActor,
  dojoId: string,
  memberId: string,
  range: { startDate: string; endDate: string },
  today: string,
  now: string,
): Promise<AttendanceMemberRange> {
  const session = database.withSession('first-primary')
  const authority = [
    dojoId,
    actor.adminId,
    actor.version,
    await credentialHash(actor.credential),
    now,
  ]
  const results = await session.batch<
    | (AttendanceEntryRow & { registrantName: string | null; productName: string | null })
    | { allowed: number; memberExists: number }
  >([
    session
      .prepare(
        `SELECT ${CURRENT_MEMBER_ACTOR} AS allowed,EXISTS(SELECT 1 FROM members WHERE dojo_id=? AND id=?) AS memberExists`,
      )
      .bind(...authority, dojoId, memberId),
    session
      .prepare(
        `SELECT ${ATTENDANCE_ENTRY_COLUMNS},
        COALESCE(NULLIF(trim(creator.display_name), ''), NULLIF(trim(device.name), '')) AS registrantName,
        CASE WHEN json_type(a.contract_receipt_json, '$.productName') = 'text'
          THEN NULLIF(trim(json_extract(a.contract_receipt_json, '$.productName')), '') END AS productName
      FROM attendances a JOIN members m ON m.dojo_id=a.dojo_id AND m.id=a.member_id
      LEFT JOIN admins creator ON creator.id=a.created_by_admin_id
      LEFT JOIN kiosk_devices device ON device.dojo_id=a.dojo_id AND device.id=a.kiosk_device_id
      WHERE a.dojo_id=? AND a.member_id=? AND a.attendance_date>=? AND a.attendance_date<=? AND ${CURRENT_MEMBER_ACTOR}
        AND NOT ${hasAttendanceRefund('a')}
      ORDER BY a.attendance_date DESC,a.checked_in_at DESC,a.id DESC`,
      )
      .bind(dojoId, memberId, range.startDate, range.endDate, ...authority),
  ])
  if (results.some((result) => !result.success)) throw new Error('회원 출석 기간 조회 실패')
  const access = results[0].results[0]
  if (!access || !('allowed' in access) || access.allowed !== 1)
    throw new AuthError('FORBIDDEN', '현재 출석 조회 권한이 없습니다.', 403)
  if (access.memberExists !== 1)
    throw new AuthError('MEMBER_NOT_FOUND', '회원을 찾을 수 없습니다.', 404)
  const entries = results[1].results.map((row) => {
    if ('allowed' in row) throw new Error('회원 출석 기간 조회 형식 오류')
    const { registrantName, productName, ...entry } = row
    return {
      ...attendanceEntry(entry),
      // 시각 정정에서만 출석 버전과 해당 감사 기록을 함께 저장한다.
      details: { registrantName, productName, corrected: entry.version > 1 },
    }
  })
  return { branchId: dojoId, memberId, today, ...range, entries }
}

/** 현재 primary 지점 권한을 재확인한 같은 batch에서 양끝 날짜를 포함한 출석 전체를 읽는다. */
export async function readAdminAttendanceRange(
  database: D1Database,
  actor: MemberActor,
  dojoId: string,
  range: { startDate: string; endDate: string },
  today: string,
  now: string,
): Promise<AttendanceRange> {
  const session = database.withSession('first-primary')
  const authority = [
    dojoId,
    actor.adminId,
    actor.version,
    await credentialHash(actor.credential),
    now,
  ]
  const results = await session.batch<AttendanceEntryRow | { allowed: number }>([
    session.prepare(`SELECT ${CURRENT_MEMBER_ACTOR} AS allowed`).bind(...authority),
    session
      .prepare(
        `SELECT ${ATTENDANCE_ENTRY_COLUMNS}
      FROM attendances a JOIN members m ON m.dojo_id=a.dojo_id AND m.id=a.member_id
      WHERE a.dojo_id=? AND a.attendance_date>=? AND a.attendance_date<=? AND ${CURRENT_MEMBER_ACTOR}
      ORDER BY a.attendance_date DESC,a.checked_in_at DESC,a.id DESC`,
      )
      .bind(dojoId, range.startDate, range.endDate, ...authority),
  ])
  if (results.some((result) => !result.success)) throw new Error('출석 기간 조회 실패')
  const access = results[0].results[0]
  if (!access || !('allowed' in access) || access.allowed !== 1)
    throw new AuthError('FORBIDDEN', '현재 출석 조회 권한이 없습니다.', 403)
  const entries = results[1].results.map((row) => {
    if ('allowed' in row) throw new Error('출석 기간 조회 형식 오류')
    return attendanceEntry(row)
  })
  return { branchId: dojoId, today, ...range, entries }
}

/** 현재 primary 지점 권한과 회원 존재를 확인한 같은 batch에서 저장된 출석을 읽는다. */
export async function readAdminAttendance(
  database: D1Database,
  actor: MemberActor,
  dojoId: string,
  memberId: string | null,
  date: string | null,
  today: string,
  now: string,
): Promise<AttendanceList> {
  const session = database.withSession('first-primary')
  const authority = [
    dojoId,
    actor.adminId,
    actor.version,
    await credentialHash(actor.credential),
    now,
  ]
  const results = await session.batch<
    AttendanceEntryRow | { allowed: number; memberExists: number }
  >([
    session
      .prepare(
        `SELECT ${CURRENT_MEMBER_ACTOR} AS allowed, (? IS NULL OR EXISTS(SELECT 1 FROM members WHERE dojo_id=? AND id=?)) AS memberExists`,
      )
      .bind(...authority, memberId, dojoId, memberId),
    session
      .prepare(
        `SELECT ${ATTENDANCE_ENTRY_COLUMNS}${memberId === null ? '' : ', ' + hasAttendanceRefund('a') + ' AS refunded'}
      FROM attendances a JOIN members m ON m.dojo_id=a.dojo_id AND m.id=a.member_id
      WHERE a.dojo_id=? AND (? IS NULL OR a.member_id=?) AND (? IS NULL OR a.attendance_date=?) AND ${CURRENT_MEMBER_ACTOR}
      ORDER BY a.attendance_date DESC,a.checked_in_at DESC,a.id DESC`,
      )
      .bind(dojoId, memberId, memberId, date, date, ...authority),
  ])
  if (results.some((result) => !result.success)) throw new Error('출석 조회 실패')
  const access = results[0].results[0]
  if (!access || !('allowed' in access) || access.allowed !== 1)
    throw new AuthError('FORBIDDEN', '현재 출석 조회 권한이 없습니다.', 403)
  if (access.memberExists !== 1)
    throw new AuthError('MEMBER_NOT_FOUND', '회원을 찾을 수 없습니다.', 404)
  const entries = results[1].results.map((row) => {
    if ('allowed' in row) throw new Error('출석 조회 형식 오류')
    return attendanceEntry(row)
  })
  return {
    branchId: dojoId,
    memberId,
    date,
    today,
    entries,
  }
}

/** 출석 변경 전후·사유·처리자를 보존 감사 테이블에서 회원별 전체를 읽는다. */
export async function readAttendanceChanges(
  database: D1Database,
  actor: MemberActor,
  dojoId: string,
  memberId: string,
  now: string,
) {
  const session = database.withSession('first-primary')
  const authority = [
    dojoId,
    actor.adminId,
    actor.version,
    await credentialHash(actor.credential),
    now,
  ]
  const results = await session.batch<
    | import('../../src/domain/adminAttendance.ts').AttendanceChange
    | { allowed: number; memberExists: number }
  >([
    session
      .prepare(
        `SELECT ${CURRENT_MEMBER_ACTOR} AS allowed,EXISTS(SELECT 1 FROM members WHERE dojo_id=? AND id=?) AS memberExists`,
      )
      .bind(...authority, dojoId, memberId),
    session
      .prepare(
        `SELECT log.id,log.target_id AS attendanceId,log.operation,log.before_json AS beforeJson,log.after_json AS afterJson,log.reason,log.actor_admin_id AS recordedById,coalesce(nullif(trim(admin.display_name),''),admin.id,'등록 기기') AS recordedBy,log.created_at AS recordedAt
      FROM audit_logs log LEFT JOIN admins admin ON admin.id=log.actor_admin_id WHERE log.dojo_id=? AND log.member_id=? AND log.target_type='attendance' AND log.operation IN ('attendance.created','attendance.corrected') AND ${CURRENT_MEMBER_ACTOR}
      ORDER BY log.created_at DESC,log.id DESC`,
      )
      .bind(dojoId, memberId, ...authority),
  ])
  if (results.some((result) => !result.success)) throw new Error('출석 감사 조회 실패')
  const access = results[0].results[0]
  if (!access || !('allowed' in access) || access.allowed !== 1)
    throw new AuthError('FORBIDDEN', '현재 출석 조회 권한이 없습니다.', 403)
  if (access.memberExists !== 1)
    throw new AuthError('MEMBER_NOT_FOUND', '회원을 찾을 수 없습니다.', 404)
  const entries = results[1].results.map((row) => {
    if ('allowed' in row) throw new Error('출석 감사 형식 오류')
    return row
  })
  return {
    branchId: dojoId,
    memberId,
    entries,
  }
}
