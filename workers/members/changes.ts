import { seoulDateAt } from '../../src/domain/membership.ts'
import { noOpenPause, type TestReservationClock } from '../memberships/current.ts'
import { effectivePeriodId, hasPendingReservation } from '../memberships/prepaid.ts'
import { INVALID_MEMBER_PHONE, parseMobilePhoneParts } from '../../src/domain/phone.ts'
import type { D1Database } from '@cloudflare/workers-types'
import {
  parseMemberEdit,
  parseMemberWithdrawal,
  type MemberEdit,
  type MemberWithdrawal,
} from '../../src/domain/memberChanges.ts'
import { kioskNameComparisonKey } from '../../src/domain/kioskLookup.ts'
import {
  DUPLICATE_MEMBER_REGISTRATION,
  MEMBER_REGISTRATION_BUSY,
} from '../../src/domain/memberManagement.ts'
import {
  BusinessReservationConflict,
  commitBusinessMutation,
  OWN_MUTATION,
} from '../business/mutation.ts'
import {
  CURRENT_MEMBER_ACTOR,
  MAX_MEMBER_IDENTITY_ATTEMPTS,
  NON_WITHDRAWN_PHONE_MEMBERS,
  nonWithdrawnNames,
  type MemberActor,
} from './registration.ts'
import { AuthError, credentialHash } from '../auth/http.ts'

const MEMBER_SNAPSHOT = `json_object('name', name, 'phone', phone, 'registeredDate', registered_date,
  'note', notes, 'withdrawnAt', withdrawn_at, 'version', version)`

const CURRENT_MEMBER = 'dojo_id = ? AND id = ? AND version = ? AND withdrawn_at IS NULL'
const PEERS_WITH_PHONE = `${NON_WITHDRAWN_PHONE_MEMBERS} AND id <> ?`

/** 탈퇴 저장 시점의 한국 날짜 하나로 예약권 전환과 휴회 종료를 함께 판단한다. */
function canWithdraw(reviewDay: string) {
  return `EXISTS (
    SELECT 1 FROM (SELECT id, dojo_id, current_period_id, reserved_period_id, reserved_start_date FROM members WHERE ${CURRENT_MEMBER}) m
    CROSS JOIN (SELECT ${reviewDay} AS today) observed
    LEFT JOIN membership_periods p ON p.dojo_id=m.dojo_id AND p.member_id=m.id
      AND p.id=${effectivePeriodId('observed.today')}
    WHERE NOT ${hasPendingReservation('observed.today')} AND ${noOpenPause('observed.today')})`
}

type EditIdentity = { sameIdentity: boolean; knownNames: string[] }

/** 수정·탈퇴의 이전 값과 처리자를 보존하며 회원 ID·현재 기간 포인터·기존 업무 이력은 유지한다. */
export function createMemberChangeStore(database: D1Database, clock?: TestReservationClock) {
  async function change(
    actor: MemberActor,
    dojoId: string,
    memberId: string,
    input: MemberEdit | MemberWithdrawal,
    key: string,
    now: string,
    identity?: EditIdentity,
  ) {
    const edit = 'name' in input ? input : undefined
    const operation = edit ? 'member_edit' : 'member_withdraw'
    const reviewDay = clock ? '?' : "date('now', '+9 hours')"
    const dayBindings = clock
      ? [clock === 'request' ? seoulDateAt(new Date(now)) : clock.today]
      : []
    const memberBindings = [dojoId, memberId, input.version]
    const memberCondition =
      edit && !parseMobilePhoneParts(edit.phone)
        ? { sql: `${CURRENT_MEMBER} AND phone = ?`, bindings: [...memberBindings, edit.phone] }
        : { sql: CURRENT_MEMBER, bindings: memberBindings }
    const duplicateCondition =
      edit && identity && !identity.sameIdentity
        ? {
            sql: `EXISTS (SELECT 1 FROM members WHERE ${memberCondition.sql}
          AND ((name = ? AND phone = ?) OR NOT EXISTS (SELECT 1 ${PEERS_WITH_PHONE}
            AND name NOT IN (SELECT value FROM json_each(?)))))`,
            bindings: [
              ...memberCondition.bindings,
              edit.name,
              edit.phone,
              dojoId,
              edit.phone,
              memberId,
              JSON.stringify(identity.knownNames),
            ],
          }
        : {
            sql: edit
              ? `EXISTS (SELECT 1 FROM members WHERE ${memberCondition.sql})`
              : canWithdraw(reviewDay),
            bindings: [...memberCondition.bindings, ...(edit ? [] : dayBindings)],
          }
    return commitBusinessMutation(
      database,
      actor,
      dojoId,
      key,
      now,
      operation,
      { memberId, ...input },
      { branchId: dojoId, targetId: memberId, version: input.version + 1 },
      duplicateCondition,
      (operationId) => {
        const after = edit
          ? JSON.stringify({ ...edit, version: edit.version + 1, withdrawnAt: null })
          : JSON.stringify({ version: input.version + 1, withdrawnAt: now })
        const audit = database
          .prepare(
            `INSERT INTO audit_logs
          (id, dojo_id, member_id, actor_admin_id, operation, target_type, target_id, before_json, after_json, created_at)
          SELECT ?, dojo_id, id, ?, ?, 'member', id, ${MEMBER_SNAPSHOT}, ?, ? FROM members
          WHERE dojo_id = ? AND id = ? AND version = ? AND ${OWN_MUTATION}`,
          )
          .bind(
            operationId,
            actor.adminId,
            operation,
            after,
            now,
            dojoId,
            memberId,
            input.version,
            operationId,
          )
        if (!edit)
          return [
            audit,
            database
              .prepare(
                `UPDATE members SET withdrawn_at = ?, version = version + 1, updated_at = ?
          WHERE dojo_id = ? AND id = ? AND version = ? AND ${OWN_MUTATION}`,
              )
              .bind(now, now, dojoId, memberId, input.version, operationId),
          ]
        return [
          audit,
          database
            .prepare(
              `UPDATE members SET name = ?, phone = ?, phone_last4 = ?, registered_date = ?, notes = ?,
          version = version + 1, updated_at = ? WHERE dojo_id = ? AND id = ? AND version = ? AND ${OWN_MUTATION}`,
            )
            .bind(
              edit.name,
              edit.phone,
              edit.phone.slice(-4),
              edit.registeredDate,
              edit.note,
              now,
              dojoId,
              memberId,
              input.version,
              operationId,
            ),
        ]
      },
    )
  }
  return {
    async history(
      actor: MemberActor,
      dojoId: string,
      memberId: string,
      _page: number,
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
        id?: string
        operation?: string
        beforeJson?: string
        afterJson?: string
        recordedBy?: string
        recordedAt?: string
      }>([
        session.prepare(`SELECT ${CURRENT_MEMBER_ACTOR} AS allowed`).bind(...authority),
        session
          .prepare(
            `SELECT log.id, log.operation, log.before_json AS beforeJson, log.after_json AS afterJson,
          a.display_name AS recordedBy, log.created_at AS recordedAt FROM audit_logs log JOIN admins a ON a.id = log.actor_admin_id
          WHERE log.dojo_id = ? AND log.member_id = ? AND log.operation IN ('member_edit', 'member_withdraw') AND ${CURRENT_MEMBER_ACTOR}
          ORDER BY log.created_at DESC, log.id DESC`,
          )
          .bind(dojoId, memberId, ...authority),
      ])
      if (results.some((result) => !result.success))
        throw new Error('회원 변경 이력 조회에 실패했습니다.')
      if (results[0].results[0]?.allowed !== 1)
        throw new AuthError('FORBIDDEN', '현재 회원 조회 권한이 없습니다.', 403)
      return {
        branchId: dojoId,
        memberId,
        entries: results[1].results,
      }
    },
    async edit(
      actor: MemberActor,
      dojoId: string,
      memberId: string,
      input: MemberEdit,
      key: string,
      now: string,
    ) {
      const edit = parseMemberEdit(input)
      const requestedName = kioskNameComparisonKey(edit.name)
      let identity: EditIdentity = { sameIdentity: false, knownNames: [] }
      for (let attempt = 0; attempt < MAX_MEMBER_IDENTITY_ATTEMPTS; attempt += 1) {
        try {
          return await change(actor, dojoId, memberId, edit, key, now, identity)
        } catch (error: unknown) {
          if (!(error instanceof BusinessReservationConflict)) throw error
          const current = await database
            .withSession('first-primary')
            .prepare(
              `SELECT name, phone, (SELECT json_group_array(DISTINCT name) ${PEERS_WITH_PHONE}) AS peerNames
              FROM members WHERE ${CURRENT_MEMBER} AND ${CURRENT_MEMBER_ACTOR}`,
            )
            .bind(
              dojoId,
              edit.phone,
              memberId,
              dojoId,
              memberId,
              edit.version,
              dojoId,
              actor.adminId,
              actor.version,
              await credentialHash(actor.credential),
              now,
            )
            .first<{ name: string; phone: string; peerNames: string }>()
          // 첫 예약과 재조회 사이에 같은 키가 확정되면 저장된 영수증을 반환한다.
          if (!current) return change(actor, dojoId, memberId, edit, key, now, identity)
          if (edit.phone !== current.phone && !parseMobilePhoneParts(edit.phone))
            throw new AuthError(INVALID_MEMBER_PHONE.code, INVALID_MEMBER_PHONE.message)
          const sameIdentity =
            current.phone === edit.phone && kioskNameComparisonKey(current.name) === requestedName
          const knownNames = nonWithdrawnNames(current.peerNames)
          if (
            !sameIdentity &&
            knownNames.some((name) => kioskNameComparisonKey(name) === requestedName)
          )
            throw new AuthError(
              DUPLICATE_MEMBER_REGISTRATION.code,
              DUPLICATE_MEMBER_REGISTRATION.message,
              409,
            )
          identity = { sameIdentity, knownNames }
        }
      }
      throw new AuthError(
        MEMBER_REGISTRATION_BUSY.code,
        '같은 번호의 회원 정보가 변경 중입니다. 다시 저장해주세요.',
        409,
      )
    },
    withdraw: (
      actor: MemberActor,
      dojoId: string,
      memberId: string,
      input: MemberWithdrawal,
      key: string,
      now: string,
    ) => change(actor, dojoId, memberId, parseMemberWithdrawal(input), key, now),
  }
}
