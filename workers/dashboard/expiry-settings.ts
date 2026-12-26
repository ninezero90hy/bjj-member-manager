import type { D1Database, D1DatabaseSession } from '@cloudflare/workers-types'
import { parseDashboardExpiryDays } from '../../src/domain/adminDashboard.ts'
import { AuthError, credentialHash } from '../auth/http.ts'
import { commitBusinessMutation, OWN_MUTATION } from '../business/mutation.ts'
import { CURRENT_MEMBER_ACTOR, type MemberActor } from '../members/registration.ts'

/** 기존 지점 기본 설정과 같은 현재 세션·지점 권한으로 값을 읽는다. */
export async function readDashboardExpiryDays(
  session: D1DatabaseSession,
  actor: MemberActor,
  dojoId: string,
  now: string,
) {
  const row = await session
    .prepare(
      `SELECT dashboard_expiry_days AS days FROM dojos WHERE id = ? AND ${CURRENT_MEMBER_ACTOR}`,
    )
    .bind(dojoId, dojoId, actor.adminId, actor.version, await credentialHash(actor.credential), now)
    .first<{ days: number }>()
  if (!row) throw new AuthError('FORBIDDEN', '현재 지점 설정을 조회할 수 없습니다.', 403)
  return parseDashboardExpiryDays(row.days)
}

/** 기존 업무 저장의 권한 재검증과 멱등 처리로 지점의 설정만 변경한다. */
export async function saveDashboardExpiryDays(
  database: D1Database,
  actor: MemberActor,
  dojoId: string,
  days: number,
  key: string,
  now: string,
) {
  await commitBusinessMutation(
    database,
    actor,
    dojoId,
    key,
    now,
    'dashboard_expiry_settings',
    { days },
    { branchId: dojoId, targetId: dojoId, version: 1 },
    { sql: '1', bindings: [] },
    (operationId) => [
      database
        .prepare(
          `UPDATE dojos SET dashboard_expiry_days = ?, updated_at = ?
          WHERE id = ? AND ${OWN_MUTATION}`,
        )
        .bind(days, now, dojoId, operationId),
    ],
  )
  return { branchId: dojoId, days }
}
