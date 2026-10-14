import type { D1Database } from '@cloudflare/workers-types'
import {
  ATTENDANCE_PAGE_SIZE,
  type AttendanceEntry,
  type AttendancePage,
  type AttendanceRange,
  type AttendanceSummary,
  type AttendanceSummaryMember,
  type AttendanceMemberRange,
} from '../../src/domain/adminAttendance.ts'
import { AuthError, credentialHash } from '../auth/http.ts'
import { CURRENT_MEMBER_ACTOR, type MemberActor } from '../members/registration.ts'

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

/** 현재 권한과 회원 존재를 같은 primary batch에서 확인하고 해당 기간 기록 전체를 읽는다. */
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
  const results = await session.batch<AttendanceEntry | { allowed: number; memberExists: number }>([
    session
      .prepare(
        `SELECT ${CURRENT_MEMBER_ACTOR} AS allowed,EXISTS(SELECT 1 FROM members WHERE dojo_id=? AND id=?) AS memberExists`,
      )
      .bind(...authority, dojoId, memberId),
    session
      .prepare(
        `SELECT a.id,a.member_id AS memberId,m.name,a.attendance_date AS attendanceDate,a.checked_in_at AS checkedInAt,a.source,a.reason,a.version
      FROM attendances a JOIN members m ON m.dojo_id=a.dojo_id AND m.id=a.member_id
      WHERE a.dojo_id=? AND a.member_id=? AND a.attendance_date>=? AND a.attendance_date<=? AND ${CURRENT_MEMBER_ACTOR}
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
    return row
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
  const results = await session.batch<AttendanceEntry | { allowed: number }>([
    session.prepare(`SELECT ${CURRENT_MEMBER_ACTOR} AS allowed`).bind(...authority),
    session
      .prepare(
        `SELECT a.id,a.member_id AS memberId,m.name,a.attendance_date AS attendanceDate,a.checked_in_at AS checkedInAt,a.source,a.reason,a.version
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
    return row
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
  page: number,
  today: string,
  now: string,
): Promise<AttendancePage> {
  const session = database.withSession('first-primary')
  const authority = [
    dojoId,
    actor.adminId,
    actor.version,
    await credentialHash(actor.credential),
    now,
  ]
  const results = await session.batch<AttendanceEntry | { allowed: number; memberExists: number }>([
    session
      .prepare(
        `SELECT ${CURRENT_MEMBER_ACTOR} AS allowed, (? IS NULL OR EXISTS(SELECT 1 FROM members WHERE dojo_id=? AND id=?)) AS memberExists`,
      )
      .bind(...authority, memberId, dojoId, memberId),
    session
      .prepare(
        `SELECT a.id,a.member_id AS memberId,m.name,a.attendance_date AS attendanceDate,a.checked_in_at AS checkedInAt,a.source,a.reason,a.version
      FROM attendances a JOIN members m ON m.dojo_id=a.dojo_id AND m.id=a.member_id
      WHERE a.dojo_id=? AND (? IS NULL OR a.member_id=?) AND (? IS NULL OR a.attendance_date=?) AND ${CURRENT_MEMBER_ACTOR}
      ORDER BY a.attendance_date DESC,a.checked_in_at DESC,a.id DESC LIMIT ? OFFSET ?`,
      )
      .bind(
        dojoId,
        memberId,
        memberId,
        date,
        date,
        ...authority,
        ATTENDANCE_PAGE_SIZE + 1,
        (page - 1) * ATTENDANCE_PAGE_SIZE,
      ),
  ])
  if (results.some((result) => !result.success)) throw new Error('출석 조회 실패')
  const access = results[0].results[0]
  if (!access || !('allowed' in access) || access.allowed !== 1)
    throw new AuthError('FORBIDDEN', '현재 출석 조회 권한이 없습니다.', 403)
  if (access.memberExists !== 1)
    throw new AuthError('MEMBER_NOT_FOUND', '회원을 찾을 수 없습니다.', 404)
  const entries = results[1].results.slice(0, ATTENDANCE_PAGE_SIZE).map((row) => {
    if ('allowed' in row) throw new Error('출석 조회 형식 오류')
    return row
  })
  return {
    branchId: dojoId,
    memberId,
    date,
    today,
    entries,
    pagination: {
      page,
      pageSize: ATTENDANCE_PAGE_SIZE,
      hasMore: results[1].results.length > ATTENDANCE_PAGE_SIZE,
    },
  }
}

/** 출석 변경 전후·사유·처리자를 보존 감사 테이블에서 회원별 페이지로 읽는다. */
export async function readAttendanceChanges(
  database: D1Database,
  actor: MemberActor,
  dojoId: string,
  memberId: string,
  page: number,
  today: string,
  now: string,
) {
  await readAdminAttendance(database, actor, dojoId, memberId, null, 1, today, now)
  const session = database.withSession('first-primary')
  const authority = [
    dojoId,
    actor.adminId,
    actor.version,
    await credentialHash(actor.credential),
    now,
  ]
  const results = await session.batch<
    import('../../src/domain/adminAttendance.ts').AttendanceChange | { allowed: number }
  >([
    session.prepare(`SELECT ${CURRENT_MEMBER_ACTOR} AS allowed`).bind(...authority),
    session
      .prepare(
        `SELECT log.id,log.target_id AS attendanceId,log.operation,log.before_json AS beforeJson,log.after_json AS afterJson,log.reason,log.actor_admin_id AS recordedById,coalesce(nullif(trim(admin.display_name),''),admin.id,'등록 기기') AS recordedBy,log.created_at AS recordedAt
      FROM audit_logs log LEFT JOIN admins admin ON admin.id=log.actor_admin_id WHERE log.dojo_id=? AND log.member_id=? AND log.target_type='attendance' AND log.operation IN ('attendance.created','attendance.corrected') AND ${CURRENT_MEMBER_ACTOR}
      ORDER BY log.created_at DESC,log.id DESC LIMIT ? OFFSET ?`,
      )
      .bind(
        dojoId,
        memberId,
        ...authority,
        ATTENDANCE_PAGE_SIZE + 1,
        (page - 1) * ATTENDANCE_PAGE_SIZE,
      ),
  ])
  if (results.some((result) => !result.success)) throw new Error('출석 감사 조회 실패')
  const access = results[0].results[0]
  if (!access || !('allowed' in access) || access.allowed !== 1)
    throw new AuthError('FORBIDDEN', '현재 출석 조회 권한이 없습니다.', 403)
  const entries = results[1].results.slice(0, ATTENDANCE_PAGE_SIZE).map((row) => {
    if ('allowed' in row) throw new Error('출석 감사 형식 오류')
    return row
  })
  return {
    branchId: dojoId,
    memberId,
    entries,
    pagination: {
      page,
      pageSize: ATTENDANCE_PAGE_SIZE,
      hasMore: results[1].results.length > ATTENDANCE_PAGE_SIZE,
    },
  }
}
