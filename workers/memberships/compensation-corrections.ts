import type { D1Database } from '@cloudflare/workers-types'
import { addDays, seoulDateAt } from '../../src/domain/membership.ts'
import { parseMembershipCompensationCorrection } from '../../src/domain/membershipCompensationCorrection.ts'
import { AuthError } from '../auth/http.ts'
import { commitBusinessMutation, OWN_MUTATION } from '../business/mutation.ts'
import type { MemberActor } from '../members/registration.ts'
import { ADJUSTMENT_OUTSIDE_OTHER_PERIODS, ATTENDANCE_WITHIN_DATES } from './boundaries.ts'
import {
  MEMBERSHIP_GENERAL_EDITABLE,
  NO_OPEN_PAUSE,
  readMembershipForMutation,
  reservationDay,
  type TestReservationClock,
} from './current.ts'

const CORRECTION = 'membership_compensation_correction'

type CorrectionCandidate = { originalChangeId: string; originalDays: number; appliedDays: number }

// 원래 보상과 이후 유료 연장은 같은 업무 원장에 저장된다. 날짜 변경은 독립 기록이다.
const COMPENSATION_CANDIDATE = `SELECT original.id AS originalChangeId,
  original.days_delta AS originalDays,
  COALESCE((SELECT correction.after_days FROM membership_compensation_corrections correction
    WHERE correction.original_change_id=original.id ORDER BY correction.period_version_before DESC LIMIT 1),
    original.days_delta) AS appliedDays
  FROM membership_period_changes original JOIN membership_compensation_origins origin ON origin.change_id=original.id
  WHERE original.dojo_id=p.dojo_id AND original.member_id=p.member_id AND original.period_id=p.id
    AND original.kind='compensation' AND original.days_delta>0
    AND origin.sequence=(SELECT max(latest.sequence) FROM membership_period_changes recorded
      JOIN membership_compensation_origins latest ON latest.change_id=recorded.id
      WHERE recorded.dojo_id=p.dojo_id AND recorded.member_id=p.member_id AND recorded.period_id=p.id)
    AND origin.prior_extensions=(SELECT count(*) FROM membership_period_changes extension
      WHERE extension.dojo_id=p.dojo_id AND extension.member_id=p.member_id AND extension.period_id=p.id
        AND extension.kind='extension')`

export const COMPENSATION_CANDIDATE_JSON = `(SELECT json_object(
  'originalChangeId', candidate.originalChangeId, 'originalDays', candidate.originalDays, 'appliedDays', candidate.appliedDays)
  FROM (${COMPENSATION_CANDIDATE}) candidate)`

export function readCompensationCorrectionCandidate(
  json: string | null | undefined,
): CorrectionCandidate | undefined {
  if (!json) return undefined
  const data: unknown = JSON.parse(json)
  if (
    !data ||
    typeof data !== 'object' ||
    !('originalChangeId' in data) ||
    typeof data.originalChangeId !== 'string' ||
    !('originalDays' in data) ||
    typeof data.originalDays !== 'number' ||
    !('appliedDays' in data) ||
    typeof data.appliedDays !== 'number'
  )
    throw new Error('보상 정정 후보를 읽지 못했습니다.')
  return {
    originalChangeId: data.originalChangeId,
    originalDays: data.originalDays,
    appliedDays: data.appliedDays,
  }
}

export function createMembershipCompensationCorrectionStore(
  database: D1Database,
  clock?: TestReservationClock,
) {
  return {
    async correct(
      actor: MemberActor,
      dojoId: string,
      memberId: string,
      input: unknown,
      key: string,
      now: string,
    ) {
      const validated = parseMembershipCompensationCorrection(input)
      const { originalChangeId, memberVersion, periodId, periodVersion, days, reason } = validated
      const payload = { memberId, ...validated }
      const receipt = { branchId: dojoId, targetId: memberId, version: memberVersion + 1 }
      const replay = () =>
        commitBusinessMutation(
          database,
          actor,
          dojoId,
          key,
          now,
          CORRECTION,
          payload,
          receipt,
          { sql: '0', bindings: [] },
          () => [],
        )
      const today = seoulDateAt(new Date(now))
      try {
        const snapshot = await readMembershipForMutation(
          database,
          actor,
          dojoId,
          memberId,
          key,
          now,
        )
        if (snapshot.replay) return replay()
        if (
          snapshot.memberVersion !== memberVersion ||
          snapshot.period.id !== periodId ||
          snapshot.period.version !== periodVersion ||
          !snapshot.generalEditable ||
          snapshot.hasOpenPause
        )
          throw new AuthError('CONFLICT', '최신 이용기간에서 보상 정정 자격을 확인해주세요.', 409)
        const row = await database
          .withSession('first-primary')
          .prepare(
            `SELECT ${COMPENSATION_CANDIDATE_JSON} AS candidate
          FROM membership_periods p WHERE p.dojo_id=? AND p.member_id=? AND p.id=? AND p.version=?`,
          )
          .bind(dojoId, memberId, periodId, periodVersion)
          .first<{ candidate: string | null }>()
        const candidate = readCompensationCorrectionCandidate(row?.candidate)
        if (
          !candidate ||
          candidate.originalChangeId !== originalChangeId ||
          days === candidate.appliedDays ||
          days > candidate.originalDays
        )
          throw new AuthError(
            'CONFLICT',
            '현재 이용기간의 가장 최근 보상과 적용 일수를 확인해주세요.',
            409,
          )
        const { startDate, endDate: beforeEndDate } = snapshot.period
        const endDate = addDays(beforeEndDate, days - candidate.appliedDays)
        if (endDate < today || endDate < startDate)
          throw new AuthError(
            'INVALID_INPUT',
            '정정한 마지막 이용일은 오늘 또는 시작일보다 빠를 수 없습니다.',
          )
        const overlap = [endDate, startDate, startDate]
        const allowed = await database
          .withSession('first-primary')
          .prepare(
            `SELECT ${ADJUSTMENT_OUTSIDE_OTHER_PERIODS} AS allowed
          FROM membership_periods p WHERE p.dojo_id=? AND p.member_id=? AND p.id=? AND p.version=?`,
          )
          .bind(...overlap, dojoId, memberId, periodId, periodVersion)
          .first<{ allowed: number }>()
        if (allowed?.allowed === 0)
          throw new AuthError('CONFLICT', '정정한 이용기간이 다른 회원권과 겹칩니다.', 409)
        return await commitBusinessMutation(
          database,
          actor,
          dojoId,
          key,
          now,
          CORRECTION,
          payload,
          receipt,
          {
            ...reservationDay(today, clock),
            sql: `EXISTS (SELECT 1 FROM members m JOIN membership_periods p
            ON p.dojo_id=m.dojo_id AND p.member_id=m.id AND p.id=m.current_period_id
            WHERE m.dojo_id=? AND m.id=? AND m.version=? AND m.withdrawn_at IS NULL AND p.id=? AND p.version=?
            AND p.end_date=? AND p.start_date=? AND ${MEMBERSHIP_GENERAL_EDITABLE} AND ${NO_OPEN_PAUSE}
            AND EXISTS (SELECT 1 FROM (${COMPENSATION_CANDIDATE}) candidate
              WHERE candidate.originalChangeId=? AND candidate.appliedDays=? AND ? BETWEEN 0 AND candidate.originalDays)
            AND ${ATTENDANCE_WITHIN_DATES} AND ${ADJUSTMENT_OUTSIDE_OTHER_PERIODS})`,
            bindings: [
              dojoId,
              memberId,
              memberVersion,
              periodId,
              periodVersion,
              beforeEndDate,
              startDate,
              today,
              today,
              today,
              today,
              originalChangeId,
              candidate.appliedDays,
              days,
              startDate,
              endDate,
              ...overlap,
            ],
          },
          (operationId) => [
            database
              .prepare(
                `INSERT INTO membership_compensation_corrections
            (id,dojo_id,member_id,period_id,original_change_id,period_version_before,before_days,after_days,start_date,
             before_end_date,after_end_date,reason,created_by_admin_id,created_at)
            SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,? WHERE ${OWN_MUTATION}`,
              )
              .bind(
                operationId,
                dojoId,
                memberId,
                periodId,
                originalChangeId,
                periodVersion,
                candidate.appliedDays,
                days,
                startDate,
                beforeEndDate,
                endDate,
                reason,
                actor.adminId,
                now,
                operationId,
              ),
            database
              .prepare(
                `INSERT INTO audit_logs
            (id,dojo_id,member_id,actor_admin_id,operation,target_type,target_id,before_json,after_json,reason,created_at)
            SELECT ?,?,?,?,?,'membership_period',?,json_object('endDate',?,'appliedDays',?,'version',?),
              json_object('endDate',?,'appliedDays',?,'version',?,'originalChangeId',?),?,?
            WHERE ${OWN_MUTATION}`,
              )
              .bind(
                operationId,
                dojoId,
                memberId,
                actor.adminId,
                CORRECTION,
                periodId,
                beforeEndDate,
                candidate.appliedDays,
                periodVersion,
                endDate,
                days,
                periodVersion + 1,
                originalChangeId,
                reason,
                now,
                operationId,
              ),
            database
              .prepare(
                `UPDATE membership_periods SET end_date=?,version=version+1,updated_at=?
            WHERE dojo_id=? AND member_id=? AND id=? AND version=? AND ${OWN_MUTATION}`,
              )
              .bind(endDate, now, dojoId, memberId, periodId, periodVersion, operationId),
            database
              .prepare(
                `UPDATE members SET version=version+1,updated_at=?
            WHERE dojo_id=? AND id=? AND version=? AND ${OWN_MUTATION}`,
              )
              .bind(now, dojoId, memberId, memberVersion, operationId),
            // 누락된 쓰기는 재확인 행의 NOT NULL 제약으로 전체 저장을 되돌린다.
            database
              .prepare(
                `UPDATE idempotency_requests SET response_status=CASE WHEN
              EXISTS (SELECT 1 FROM membership_compensation_corrections WHERE id=?)
              AND EXISTS (SELECT 1 FROM audit_logs WHERE id=? AND operation=?)
              AND EXISTS (SELECT 1 FROM membership_periods WHERE dojo_id=? AND member_id=? AND id=? AND version=? AND end_date=?)
              AND EXISTS (SELECT 1 FROM members WHERE dojo_id=? AND id=? AND version=? AND current_period_id=?)
              THEN response_status END WHERE id=?`,
              )
              .bind(
                operationId,
                operationId,
                CORRECTION,
                dojoId,
                memberId,
                periodId,
                periodVersion + 1,
                endDate,
                dojoId,
                memberId,
                memberVersion + 1,
                periodId,
                operationId,
              ),
          ],
        )
      } catch (error) {
        if (error instanceof AuthError && error.code === 'CONFLICT') {
          const latest = await readMembershipForMutation(
            database,
            actor,
            dojoId,
            memberId,
            key,
            now,
          )
          if (latest.replay) return replay()
        }
        throw error
      }
    },
  }
}
