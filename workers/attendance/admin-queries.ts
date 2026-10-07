import type { D1Database } from '@cloudflare/workers-types'
import {
  ATTENDANCE_PAGE_SIZE,
  type AttendanceEntry,
  type AttendancePage,
} from '../../src/domain/adminAttendance.ts'
import { AuthError, credentialHash } from '../auth/http.ts'
import { CURRENT_MEMBER_ACTOR, type MemberActor } from '../members/registration.ts'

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
        `SELECT a.id,a.member_id AS memberId,m.name,a.attendance_date AS attendanceDate,a.checked_in_at AS checkedInAt,a.source,a.reason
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
