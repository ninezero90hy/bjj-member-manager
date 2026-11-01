import type { D1Database } from '@cloudflare/workers-types'
import {
  parseMemberEdit,
  parseMemberWithdrawal,
  type MemberEdit,
  type MemberWithdrawal,
} from '../../src/domain/memberChanges.ts'
import { commitBusinessMutation, OWN_MUTATION } from '../business/mutation.ts'
import { CURRENT_MEMBER_ACTOR, type MemberActor } from './registration.ts'
import { AuthError, credentialHash } from '../auth/http.ts'

const MEMBER_SNAPSHOT = `json_object('name', name, 'phone', phone, 'registeredDate', registered_date,
  'note', notes, 'withdrawnAt', withdrawn_at, 'version', version)`

/** 수정·탈퇴의 이전 값과 처리자를 보존하며 회원 ID·현재 기간 포인터·기존 업무 이력은 유지한다. */
export function createMemberChangeStore(database: D1Database) {
  async function change(
    actor: MemberActor,
    dojoId: string,
    memberId: string,
    input: MemberEdit | MemberWithdrawal,
    key: string,
    now: string,
    withdrawal: boolean,
  ) {
    const validated = withdrawal ? parseMemberWithdrawal(input) : parseMemberEdit(input)
    const operation = withdrawal ? 'member_withdraw' : 'member_edit'
    return commitBusinessMutation(
      database,
      actor,
      dojoId,
      key,
      now,
      operation,
      { memberId, ...validated },
      { branchId: dojoId, targetId: memberId, version: validated.version + 1 },
      {
        sql: 'EXISTS (SELECT 1 FROM members WHERE dojo_id = ? AND id = ? AND version = ? AND withdrawn_at IS NULL)',
        bindings: [dojoId, memberId, validated.version],
      },
      (operationId) => {
        const edit = withdrawal ? undefined : parseMemberEdit(input)
        const after = edit
          ? JSON.stringify({ ...edit, version: edit.version + 1, withdrawnAt: null })
          : JSON.stringify({ version: validated.version + 1, withdrawnAt: now })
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
            validated.version,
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
              .bind(now, now, dojoId, memberId, validated.version, operationId),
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
              validated.version,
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
    edit: (
      actor: MemberActor,
      dojoId: string,
      memberId: string,
      input: MemberEdit,
      key: string,
      now: string,
    ) => change(actor, dojoId, memberId, input, key, now, false),
    withdraw: (
      actor: MemberActor,
      dojoId: string,
      memberId: string,
      input: MemberWithdrawal,
      key: string,
      now: string,
    ) => change(actor, dojoId, memberId, input, key, now, true),
  }
}
