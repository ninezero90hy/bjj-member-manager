import { effectivePeriodId } from '../memberships/prepaid.ts'
import { hasAttendanceRefund } from './refunded-membership.ts'
import { mutationDayCondition } from '../business/mutation.ts'
import {
  ATTENDANCE_CONTRACT_ALLOWED,
  ATTENDANCE_CONTRACT_COLUMNS,
  ATTENDANCE_CONTRACT_PRODUCT,
  ATTENDANCE_CONTRACT_VALUES,
  SAME_DAY_ATTENDANCE,
  recordAttendanceSessionUse,
  requireAttendanceContract,
} from './contract.ts'
import type { D1Database, D1PreparedStatement } from '@cloudflare/workers-types'
import {
  ATTENDANCE_MEMBER_WITHDRAWN,
  ATTENDANCE_MEMBERSHIP_REFUNDED,
  REFUNDED_ATTENDANCE_CORRECTION_MESSAGE,
  parseManualAttendance,
  parseAttendanceCorrection,
  parseAttendanceReceipt,
  type ManualAttendance,
  type AttendanceCorrection,
  type AttendanceReceipt,
} from '../../src/domain/adminAttendance.ts'
import { membershipAttendanceWeek, todayInSeoul } from '../../src/domain/membership.ts'
import { AuthError, credentialHash } from '../auth/http.ts'
import { CURRENT_MEMBER_ACTOR, type MemberActor } from '../members/registration.ts'
import { createMemberQueryStore } from '../members/queries.ts'
import {
  ATTENDANCE_VERSION_ALLOWED,
  NO_CURRENT_PAUSE,
  attendanceVersionBindings,
  evaluateAttendanceBaseEligibility,
} from './eligibility.ts'

const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9_-]{16,100}$/
const RESULT_LIFETIME_MS = 24 * 60 * 60 * 1000
const OWN_ATTENDANCE = 'EXISTS(SELECT 1 FROM idempotency_requests WHERE id=?)'
/** 수동 출석 예약 직전 현재 회원·기간 버전과 실제 이용 가능한 날짜를 다시 검사한다. */
export const CURRENT_ADMIN_ATTENDANCE_MEMBER = `EXISTS(SELECT 1 FROM members m JOIN membership_periods p ON p.id=${effectivePeriodId('?')} AND p.dojo_id=m.dojo_id AND p.member_id=m.id
 WHERE m.dojo_id=? AND m.id=? AND m.withdrawn_at IS NULL AND p.id=? AND ${ATTENDANCE_VERSION_ALLOWED} AND p.status='active' AND p.start_date<=? AND p.end_date>=?
 AND p.sessions_ended_on IS NULL AND ${NO_CURRENT_PAUSE} AND ${ATTENDANCE_CONTRACT_ALLOWED})`

/** 조회와 경합 검증에 동일한 현재 회원 출석 예약 조건을 구성한다. */
export function adminAttendanceMemberCondition(
  dojoId: string,
  memberId: string,
  memberVersion: number,
  periodId: string,
  periodVersion: number,
  today: string,
  dateCondition = mutationDayCondition({}),
) {
  const week = membershipAttendanceWeek(today)
  return {
    sql: `${CURRENT_ADMIN_ATTENDANCE_MEMBER} AND ${dateCondition.sql}`,
    bindings: [
      today,
      dojoId,
      memberId,
      periodId,
      ...attendanceVersionBindings(memberVersion, periodVersion, today),
      today,
      today,
      today,
      today,
      today,
      today,
      week.startDate,
      week.endDate,
      ...dateCondition.bindings,
    ],
  }
}

async function replayResult(
  database: D1Database,
  actor: MemberActor,
  dojoId: string,
  key: string,
  hash: string,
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
  const results = await session.batch<{
    allowed?: number
    dojoId?: string
    hash?: string
    response?: string
  }>([
    session.prepare(`SELECT ${CURRENT_MEMBER_ACTOR} AS allowed`).bind(...authority),
    session
      .prepare(
        `SELECT dojo_id AS dojoId,request_hash AS hash,response_json AS response FROM idempotency_requests WHERE requester_admin_id=? AND idempotency_key=? AND ${CURRENT_MEMBER_ACTOR}`,
      )
      .bind(actor.adminId, key, ...authority),
  ])
  if (results.some((result) => !result.success)) throw new Error('출석 재확인 실패')
  if (results[0].results[0]?.allowed !== 1)
    throw new AuthError('FORBIDDEN', '현재 출석 변경 권한이 없습니다.', 403)
  const row = results[1].results[0]
  if (!row) return undefined
  if (row.dojoId !== dojoId || row.hash !== hash)
    throw new AuthError('CONFLICT', '같은 키의 출석 요청이 다릅니다.', 409)
  if (typeof row.response !== 'string') throw new Error('출석 저장 결과 없음')
  return { ...parseAttendanceReceipt(JSON.parse(row.response), dojoId), replayed: true }
}

type AttendanceSnapshot = {
  id: string
  memberId: string
  attendanceDate: string
  checkedInAt: string
  source: string
  reason: string
  version: number
}

/** 조건을 충족한 요청만 예약하여 출석·감사·동적 최초 결과를 한 트랜잭션으로 확정한다. */
export async function persistAdminAttendance(
  database: D1Database,
  actor: MemberActor,
  dojoId: string,
  memberId: string,
  key: string,
  hash: string,
  reason: string,
  today: string,
  now: string,
  condition: { sql: string; bindings: (string | number | null)[] },
  correction?: { before: AttendanceSnapshot; input: AttendanceCorrection },
): Promise<AttendanceReceipt> {
  const session = database.withSession('first-primary')
  const authority = [
    dojoId,
    actor.adminId,
    actor.version,
    await credentialHash(actor.credential),
    now,
  ]
  const operationId = crypto.randomUUID(),
    attendanceId = correction?.before.id ?? crypto.randomUUID()
  const writes: D1PreparedStatement[] = []
  if (correction) {
    const after = {
      ...correction.before,
      checkedInAt: correction.input.checkedInAt,
      reason,
      version: correction.before.version + 1,
    }
    writes.push(
      session
        .prepare(
          `INSERT INTO audit_logs(id,dojo_id,actor_admin_id,member_id,operation,target_type,target_id,before_json,after_json,reason,created_at)
      SELECT ?,?,?,?,'attendance.corrected','attendance',?,?,?,?,? WHERE ${OWN_ATTENDANCE}`,
        )
        .bind(
          crypto.randomUUID(),
          dojoId,
          actor.adminId,
          memberId,
          attendanceId,
          JSON.stringify(correction.before),
          JSON.stringify(after),
          reason,
          now,
          operationId,
        ),
    )
    writes.push(
      session
        .prepare(
          `UPDATE attendances SET checked_in_at=?,reason=?,version=version+1 WHERE dojo_id=? AND member_id=? AND id=? AND ${OWN_ATTENDANCE}`,
        )
        .bind(correction.input.checkedInAt, reason, dojoId, memberId, attendanceId, operationId),
    )
  }
  if (!correction) {
    const week = membershipAttendanceWeek(today)
    writes.push(
      session
        .prepare(
          `INSERT INTO attendances(id,dojo_id,member_id,attendance_date,checked_in_at,source,created_by_admin_id,reason,created_at,${ATTENDANCE_CONTRACT_COLUMNS})
      SELECT ?,?,?,?,?,'admin',?,?,?,${ATTENDANCE_CONTRACT_VALUES}
      FROM members m CROSS JOIN (SELECT ? AS attendanceDay) observed
      JOIN membership_periods p ON p.id=${effectivePeriodId('observed.attendanceDay')} AND p.dojo_id=m.dojo_id AND p.member_id=m.id
      ${ATTENDANCE_CONTRACT_PRODUCT}
      WHERE m.dojo_id = ? AND m.id = ? AND NOT ${SAME_DAY_ATTENDANCE} AND ${OWN_ATTENDANCE}
      ON CONFLICT(dojo_id,member_id,attendance_date) DO NOTHING`,
        )
        .bind(
          attendanceId,
          dojoId,
          memberId,
          today,
          now,
          actor.adminId,
          reason,
          now,
          week.startDate,
          week.endDate,
          today,
          dojoId,
          memberId,
          today,
          operationId,
        ),
      ...recordAttendanceSessionUse(session, dojoId, memberId, attendanceId, operationId, now),
    )
    writes.push(
      session
        .prepare(
          `INSERT INTO audit_logs(id,dojo_id,actor_admin_id,member_id,operation,target_type,target_id,before_json,after_json,reason,created_at)
      SELECT ?,?,?,?,'attendance.created','attendance',id,NULL,json_object('id',id,'memberId',member_id,'attendanceDate',attendance_date,'checkedInAt',checked_in_at,'source',source,'reason',reason,'version',version),?,?
      FROM attendances WHERE dojo_id=? AND member_id=? AND id=? AND ${OWN_ATTENDANCE}`,
        )
        .bind(
          crypto.randomUUID(),
          dojoId,
          actor.adminId,
          memberId,
          reason,
          now,
          dojoId,
          memberId,
          attendanceId,
          operationId,
        ),
    )
  }
  const results = await session.batch<{
    allowed?: number
    hash?: string
    response?: string
    operationId?: string
    dojoId?: string
  }>([
    session.prepare(`SELECT ${CURRENT_MEMBER_ACTOR} AS allowed`).bind(...authority),
    session
      .prepare(
        `INSERT INTO idempotency_requests(id,dojo_id,requester_admin_id,idempotency_key,request_hash,response_status,response_json,created_at,expires_at)
      SELECT ?,?,?,?,?,200,'{}',?,? WHERE ${CURRENT_MEMBER_ACTOR} AND (${condition.sql}) ON CONFLICT(requester_admin_id,idempotency_key) WHERE requester_admin_id IS NOT NULL DO NOTHING`,
      )
      .bind(
        operationId,
        dojoId,
        actor.adminId,
        key,
        hash,
        now,
        new Date(Date.parse(now) + RESULT_LIFETIME_MS).toISOString(),
        ...authority,
        ...condition.bindings,
      ),
    ...writes,
    session
      .prepare(
        `UPDATE idempotency_requests SET response_json=(SELECT json_object('branchId',dojo_id,'attendanceId',id,'attendanceDate',attendance_date,'checkedInAt',checked_in_at,'version',version,'outcome',?,'replayed',json('false')) FROM attendances WHERE dojo_id=? AND member_id=? AND ${correction ? 'id=?' : 'attendance_date=?'}) WHERE id=?`,
      )
      .bind(
        correction ? 'corrected' : 'created',
        dojoId,
        memberId,
        correction ? attendanceId : today,
        operationId,
      ),
    // 충돌 후 원래 ID를 반환하는 결과도 최초 시각을 사용하고 생성 감사는 추가하지 않는다.
    ...(!correction
      ? [
          session
            .prepare(
              `UPDATE idempotency_requests SET response_json=json_set(response_json,'$.outcome','already_checked_in') WHERE id=? AND json_extract(response_json,'$.attendanceId')<>?`,
            )
            .bind(operationId, attendanceId),
        ]
      : []),
    session
      .prepare(
        `SELECT id AS operationId,dojo_id AS dojoId,request_hash AS hash,response_json AS response FROM idempotency_requests WHERE requester_admin_id=? AND idempotency_key=? AND ${CURRENT_MEMBER_ACTOR}`,
      )
      .bind(actor.adminId, key, ...authority),
  ])
  if (results.some((result) => !result.success)) throw new Error('출석 저장 batch 실패')
  if (results[0].results[0]?.allowed !== 1)
    throw new AuthError('FORBIDDEN', '현재 출석 변경 권한이 없습니다.', 403)
  const saved = results.at(-1)?.results[0]
  if (!saved && correction) {
    const current = await createMemberQueryStore(database).find(actor, dojoId, memberId, today, now)
    if (current?.withdrawnAt) {
      const replay = await replayResult(database, actor, dojoId, key, hash, now)
      if (replay) return replay
      throw new AuthError(
        ATTENDANCE_MEMBER_WITHDRAWN,
        '탈퇴한 회원은 출석 시각을 정정할 수 없습니다.',
        409,
      )
    }
  }
  if (!saved && !correction) {
    const current = await createMemberQueryStore(database).find(actor, dojoId, memberId, today, now)
    if (current?.membership && !current.withdrawnAt) {
      const eligibility = evaluateAttendanceBaseEligibility(current.membership, today)
      if (!eligibility.allowed)
        throw new AuthError(eligibility.code, '현재 회원권으로 출석할 수 없습니다.', 409)
      await requireAttendanceContract(session, dojoId, memberId, current.membership.id, today)
    }
  }
  if (!saved || saved.dojoId !== dojoId || saved.hash !== hash)
    throw new AuthError(
      'CONFLICT',
      '출석 또는 회원 상태가 바뀌었습니다. 최신 정보를 확인해주세요.',
      409,
    )
  if (typeof saved.response !== 'string') throw new Error('출석 저장 결과 없음')
  return {
    ...parseAttendanceReceipt(JSON.parse(saved.response), dojoId),
    replayed: saved.operationId !== operationId,
  }
}

/** 성공한 같은 키는 현재 권한·본문 확인 후 재현하고 새 출석은 현재 회원권 조건부터 확인한다. */
export function createAdminAttendanceStore(
  database: D1Database,
  dateCondition = mutationDayCondition({}),
) {
  return {
    async checkIn(
      actor: MemberActor,
      dojoId: string,
      memberId: string,
      input: ManualAttendance,
      key: string,
      today: string,
      now: string,
    ) {
      const validated = parseManualAttendance(input)
      if (!IDEMPOTENCY_KEY_PATTERN.test(key))
        throw new AuthError('INVALID_INPUT', '재시도 키를 확인해주세요.')
      const hash = await credentialHash(
        JSON.stringify({ operation: 'attendance.manual', dojoId, memberId, input: validated }),
      )
      const replay = await replayResult(database, actor, dojoId, key, hash, now)
      if (replay) return replay
      try {
        const member = await createMemberQueryStore(database).find(
          actor,
          dojoId,
          memberId,
          today,
          now,
        )
        if (!member || member.withdrawnAt)
          throw new AuthError('MEMBER_NOT_FOUND', '출석 가능한 회원을 찾을 수 없습니다.', 404)
        const eligibility = evaluateAttendanceBaseEligibility(member.membership, today)
        if (!eligibility.allowed)
          throw new AuthError(eligibility.code, '현재 회원권으로 출석할 수 없습니다.', 409)
        if (!member.membership || !member.currentPeriodVersion) throw new Error('현재 기간 없음')
        const session = database.withSession('first-primary')
        await requireAttendanceContract(session, dojoId, memberId, member.membership.id, today)
        return await persistAdminAttendance(
          database,
          actor,
          dojoId,
          memberId,
          key,
          hash,
          validated.reason,
          today,
          now,
          adminAttendanceMemberCondition(
            dojoId,
            memberId,
            member.version,
            member.membership.id,
            member.currentPeriodVersion,
            today,
            dateCondition,
          ),
        )
      } catch (error) {
        if (!(error instanceof AuthError)) throw error
        const latest = await replayResult(database, actor, dojoId, key, hash, now)
        if (latest) return latest
        throw error
      }
    },
    async correct(
      actor: MemberActor,
      dojoId: string,
      memberId: string,
      attendanceId: string,
      input: AttendanceCorrection,
      key: string,
      now: string,
    ) {
      const validated = parseAttendanceCorrection(input)
      if (!IDEMPOTENCY_KEY_PATTERN.test(key))
        throw new AuthError('INVALID_INPUT', '재시도 키를 확인해주세요.')
      const hash = await credentialHash(
        JSON.stringify({
          operation: 'attendance.correct',
          dojoId,
          memberId,
          attendanceId,
          input: validated,
        }),
      )
      const replay = await replayResult(database, actor, dojoId, key, hash, now)
      if (replay) return replay
      const current = await database
        .withSession('first-primary')
        .prepare(
          `SELECT a.id,a.member_id AS memberId,a.attendance_date AS attendanceDate,a.checked_in_at AS checkedInAt,a.source,a.reason,a.version,m.withdrawn_at AS withdrawnAt,${hasAttendanceRefund('a')} AS refunded FROM attendances a JOIN members m ON m.dojo_id=a.dojo_id AND m.id=a.member_id WHERE a.dojo_id=? AND a.member_id=? AND a.id=? AND ${CURRENT_MEMBER_ACTOR}`,
        )
        .bind(
          dojoId,
          memberId,
          attendanceId,
          dojoId,
          actor.adminId,
          actor.version,
          await credentialHash(actor.credential),
          now,
        )
        .first<AttendanceSnapshot & { withdrawnAt: string | null; refunded: number }>()
      if (!current) throw new AuthError('NOT_FOUND', '출석 기록을 찾을 수 없습니다.', 404)
      const { withdrawnAt, refunded, ...before } = current
      if (withdrawnAt) {
        const latest = await replayResult(database, actor, dojoId, key, hash, now)
        if (latest) return latest
        throw new AuthError(
          ATTENDANCE_MEMBER_WITHDRAWN,
          '탈퇴한 회원은 출석 시각을 정정할 수 없습니다.',
          404,
        )
      }
      if (refunded === 1) {
        const latest = await replayResult(database, actor, dojoId, key, hash, now)
        if (latest) return latest
        throw new AuthError(
          ATTENDANCE_MEMBERSHIP_REFUNDED,
          REFUNDED_ATTENDANCE_CORRECTION_MESSAGE,
          409,
        )
      }
      if (
        before.version !== validated.version ||
        todayInSeoul(new Date(validated.checkedInAt)) !== before.attendanceDate ||
        validated.checkedInAt > now
      )
        throw new AuthError('CONFLICT', '출석 날짜·시각·최신 버전을 확인해주세요.', 409)
      return persistAdminAttendance(
        database,
        actor,
        dojoId,
        memberId,
        key,
        hash,
        validated.reason,
        before.attendanceDate,
        now,
        {
          sql: `EXISTS(SELECT 1 FROM attendances a JOIN members m ON m.dojo_id=a.dojo_id AND m.id=a.member_id WHERE a.dojo_id=? AND a.member_id=? AND a.id=? AND a.version=? AND m.withdrawn_at IS NULL AND NOT ${hasAttendanceRefund('a')})`,
          bindings: [dojoId, memberId, attendanceId, validated.version],
        },
        { before, input: validated },
      )
    },
  }
}
