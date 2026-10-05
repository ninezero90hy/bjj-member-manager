import type { D1Database, D1PreparedStatement } from '@cloudflare/workers-types'
import type { AdminAccount } from './accounts.ts'
import { AuthError, credentialHash } from './http.ts'
import { observeAuthQueryResults, type AuthQueryObserver } from './query-metrics.ts'

const ADMIN_PAGE_SIZE = 20
const MAX_ADMIN_PAGE = 1_000
const MAX_ASSIGNED_DOJOS = 100
const MAX_IDENTIFIER_LENGTH = 200
const CREDENTIAL_PATTERN = /^[A-Za-z0-9_-]{43}$/
const FIXTURE_ADMIN_SIGNATURE = [
  'fixture-admin',
  'fixture-disabled-google-sub',
  'development_fixture_seed',
] as const

export type AdminManagementActor = { adminId: string; credential: string }
export type AdminApprovalInput = {
  requestId: string
  role: AdminAccount['role']
  dojoIds: string[]
}
export type AdminUpdateInput = {
  version: number
  role: AdminAccount['role']
  enabled: boolean
  dojoIds: string[]
}
export type ManagedAdmin = {
  id: string
  email: string
  name: string
  role: AdminAccount['role']
  enabled: boolean
  version: number
  dojoIds: string[]
}
export type PendingAdminRequest = {
  id: string
  email: string
  name: string
  requestedAt: string
  expiresAt: string
}
export type ManagementDojo = { id: string; slug: string; name: string }
export type AdminManagementPage = {
  admins: ManagedAdmin[]
  requests: PendingAdminRequest[]
  dojos: ManagementDojo[]
  page: number
  pageSize: number
  hasMore: boolean
}

type ManagedAdminRow = Omit<ManagedAdmin, 'enabled' | 'dojoIds'> & {
  kind: 'admin'
  enabled: number
  dojoIds: string
}
type ManagementRow =
  | ManagedAdminRow
  | (PendingAdminRequest & { kind: 'request' })
  | (ManagementDojo & { kind: 'dojo' })
  | { kind: 'audit'; id: string }
  | { kind: 'access'; allowed: number }
type FailureCode =
  | 'FORBIDDEN'
  | 'INVALID_DOJO'
  | 'REQUEST_UNAVAILABLE'
  | 'ADMIN_NOT_FOUND'
  | 'ADMIN_CONFLICT'
  | 'LAST_SUPER_ADMIN'
  | 'FIXTURE_ADMIN'

const CURRENT_SUPER_ADMIN = `EXISTS (
  SELECT 1 FROM admins AS actor
  JOIN admin_sessions AS actor_session ON actor_session.admin_id = actor.id
  WHERE actor.id = ? AND actor.role = 'super_admin' AND actor.disabled_at IS NULL
    AND actor_session.credential_hash = ? AND actor_session.revoked_at IS NULL
    AND actor_session.expires_at > ?
)`
const EXISTING_DOJOS = `(SELECT count(*) FROM dojos
  WHERE id IN (SELECT value FROM json_each(?))) = ?`
const PROTECTED_FIXTURE_ADMIN = `(target.id = ? AND target.google_sub = ? AND EXISTS (
  SELECT 1 FROM audit_logs AS fixture WHERE fixture.actor_admin_id = target.id
    AND fixture.operation = ? AND json_extract(fixture.after_json, '$.synthetic') = 1
))`
const PRESERVED_SUPER_ADMIN = `(
  target.role <> 'super_admin' OR target.disabled_at IS NOT NULL
  OR (? = 'super_admin' AND ? = 1)
  OR EXISTS (SELECT 1 FROM admins AS remaining
             WHERE remaining.id <> target.id AND remaining.role = 'super_admin'
               AND remaining.disabled_at IS NULL)
)`

/** 정렬된 지점 권한을 감사 스냅샷과 응답에서 같은 형태로 읽는다. */
function assignedDojoJson(alias: 'admin' | 'target') {
  return `(SELECT json_group_array(dojo_id) FROM (
    SELECT dojo_id FROM admin_dojo_permissions WHERE admin_id = ${alias}.id ORDER BY dojo_id
  ))`
}

const ADMIN_COLUMNS = `'admin' AS kind, admin.id, admin.email,
  coalesce(nullif(admin.display_name, ''), nullif(admin.email, ''), admin.id) AS name,
  admin.role, (admin.disabled_at IS NULL) AS enabled, admin.version,
  ${assignedDojoJson('admin')} AS dojoIds`

function assertIdentifier(value: string) {
  if (!value.trim() || value.trim() !== value || value.length > MAX_IDENTIFIER_LENGTH)
    throw new AuthError('INVALID_INPUT', '관리자와 지점 식별자를 확인해주세요.')
}

/** API 검증 이후에도 저장 경계에서 중복 지점과 모순된 총관리자 배정을 차단한다. */
function validateAssignment(role: AdminAccount['role'], dojoIds: string[]) {
  if (role !== 'super_admin' && role !== 'branch_admin')
    throw new AuthError('INVALID_INPUT', '관리자 역할을 확인해주세요.')
  if (dojoIds.length > MAX_ASSIGNED_DOJOS || new Set(dojoIds).size !== dojoIds.length)
    throw new AuthError('INVALID_DOJO', '지점 목록의 중복과 개수를 확인해주세요.')
  for (const dojoId of dojoIds) assertIdentifier(dojoId)
  if (role === 'super_admin' && dojoIds.length !== 0)
    throw new AuthError('INVALID_DOJO', '총관리자는 별도 배정 없이 전체 지점을 관리합니다.')
  return JSON.stringify([...dojoIds].sort())
}

async function actorParameters(actor: AdminManagementActor, now: string) {
  if (!CREDENTIAL_PATTERN.test(actor.credential)) failManagement('FORBIDDEN')
  assertIdentifier(actor.adminId)
  return [actor.adminId, await credentialHash(actor.credential), now]
}

function failManagement(code: FailureCode): never {
  const failures = {
    FORBIDDEN: { status: 403, message: '현재 총관리자 권한이 필요합니다.' },
    INVALID_DOJO: { status: 400, message: '등록된 지점만 배정할 수 있습니다.' },
    REQUEST_UNAVAILABLE: {
      status: 409,
      message: '승인할 수 없는 신청입니다. 목록을 다시 확인해주세요.',
    },
    ADMIN_NOT_FOUND: { status: 404, message: '관리자를 찾을 수 없습니다.' },
    ADMIN_CONFLICT: { status: 409, message: '관리자 정보가 변경되었습니다. 다시 조회해주세요.' },
    LAST_SUPER_ADMIN: {
      status: 409,
      message: '마지막 활성 총관리자는 강등하거나 비활성화할 수 없습니다.',
    },
    FIXTURE_ADMIN: {
      status: 409,
      message:
        '개발 자료의 이력용 가상 관리자는 변경할 수 없습니다. Google 승인 요청으로 관리자를 등록해주세요.',
    },
  }
  const failure = failures[code]
  throw new AuthError(code, failure.message, failure.status)
}

function managedAdmin(row: ManagedAdminRow): ManagedAdmin {
  const dojoIds: unknown = JSON.parse(row.dojoIds)
  if (!Array.isArray(dojoIds) || !dojoIds.every((dojoId) => typeof dojoId === 'string'))
    throw new Error('관리자 지점 응답이 올바르지 않습니다.')
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    role: row.role,
    enabled: row.enabled === 1,
    version: row.version,
    dojoIds: row.role === 'super_admin' ? [] : dojoIds,
  }
}

/** 작업의 감사 기록을 만든 batch에서만 권한 전체 교체와 결과 반환을 이어간다. */
function permissionStatements(
  database: D1Database,
  auditId: string,
  adminId: string,
  dojoIdsJson: string,
  now: string,
): D1PreparedStatement[] {
  return [
    database
      .prepare(
        `DELETE FROM admin_dojo_permissions WHERE admin_id = ? AND EXISTS (SELECT 1 FROM audit_logs WHERE id = ?)`,
      )
      .bind(adminId, auditId),
    database
      .prepare(
        `INSERT INTO admin_dojo_permissions (admin_id, dojo_id, created_at)
         SELECT ?, value, ? FROM json_each(?) WHERE EXISTS (SELECT 1 FROM audit_logs WHERE id = ?)`,
      )
      .bind(adminId, now, dojoIdsJson, auditId),
  ]
}

function savedAdminStatement(database: D1Database, adminId: string, auditId: string) {
  return database
    .prepare(
      `SELECT ${ADMIN_COLUMNS} FROM admins AS admin
      WHERE admin.id = ? AND EXISTS (SELECT 1 FROM audit_logs WHERE id = ?)`,
    )
    .bind(adminId, auditId)
}

/** 현 세션 권한·대상 버전과 감사·지점 변경을 한 D1 transaction에서 확정한다. */
export function createAdminManagementStore(database: D1Database, observe?: AuthQueryObserver) {
  return {
    async list(actor: AdminManagementActor, now: string, page = 1): Promise<AdminManagementPage> {
      if (!Number.isSafeInteger(page) || page < 1 || page > MAX_ADMIN_PAGE)
        throw new AuthError('INVALID_INPUT', '목록 페이지를 확인해주세요.')
      const actorValues = await actorParameters(actor, now)
      const primary = database.withSession('first-primary')
      const offset = (page - 1) * ADMIN_PAGE_SIZE
      const results = await primary.batch<ManagementRow>([
        primary
          .prepare(`SELECT 'access' AS kind, ${CURRENT_SUPER_ADMIN} AS allowed`)
          .bind(...actorValues),
        primary
          .prepare(
            `SELECT ${ADMIN_COLUMNS} FROM admins AS admin WHERE ${CURRENT_SUPER_ADMIN}
            ORDER BY admin.created_at DESC, admin.id LIMIT ? OFFSET ?`,
          )
          .bind(...actorValues, ADMIN_PAGE_SIZE + 1, offset),
        primary
          .prepare(
            `SELECT 'request' AS kind, id, email, display_name AS name,
              requested_at AS requestedAt, expires_at AS expiresAt
            FROM admin_login_requests WHERE ${CURRENT_SUPER_ADMIN}
              AND status = 'pending' AND expires_at > ?
            ORDER BY requested_at DESC, id LIMIT ? OFFSET ?`,
          )
          .bind(...actorValues, now, ADMIN_PAGE_SIZE + 1, offset),
        primary
          .prepare(
            `SELECT 'dojo' AS kind, id, slug, name FROM dojos
            WHERE ${CURRENT_SUPER_ADMIN} ORDER BY name, id`,
          )
          .bind(...actorValues),
      ])
      observeAuthQueryResults(results, observe)
      const access = results[0]?.results[0]
      if (access?.kind !== 'access' || access.allowed !== 1) failManagement('FORBIDDEN')
      const adminRows = results[1].results.filter((row) => row.kind === 'admin')
      const requestRows = results[2].results.filter((row) => row.kind === 'request')
      const dojos = results[3].results.filter((row) => row.kind === 'dojo')
      return {
        admins: adminRows.slice(0, ADMIN_PAGE_SIZE).map(managedAdmin),
        requests: requestRows
          .slice(0, ADMIN_PAGE_SIZE)
          .map(({ id, email, name, requestedAt, expiresAt }) => ({
            id,
            email,
            name,
            requestedAt,
            expiresAt,
          })),
        dojos: dojos.map(({ id, slug, name }) => ({ id, slug, name })),
        page,
        pageSize: ADMIN_PAGE_SIZE,
        hasMore: adminRows.length > ADMIN_PAGE_SIZE || requestRows.length > ADMIN_PAGE_SIZE,
      }
    },

    async approve(
      actor: AdminManagementActor,
      input: AdminApprovalInput,
      now: string,
    ): Promise<ManagedAdmin> {
      assertIdentifier(input.requestId)
      const dojoIdsJson = validateAssignment(input.role, input.dojoIds)
      const actorValues = await actorParameters(actor, now)
      const auditId = crypto.randomUUID()
      const adminId = crypto.randomUUID()
      const results = await database.batch<ManagementRow>([
        database
          .prepare(
            `INSERT INTO audit_logs
               (id, actor_admin_id, operation, target_type, target_id, after_json, reason, created_at)
             SELECT ?, ?, 'admin_approved', 'admin', ?,
               json_object('role', ?, 'enabled', json('true'), 'version', 1, 'dojoIds', json(?)),
               'Google 검증 신청을 관리자 계정으로 승인', ?
             FROM admin_login_requests AS request
             WHERE request.id = ? AND request.status = 'pending' AND request.expires_at > ?
               AND ${CURRENT_SUPER_ADMIN} AND ${EXISTING_DOJOS}
               AND NOT EXISTS (SELECT 1 FROM admins WHERE google_sub = request.google_sub)
             RETURNING 'audit' AS kind, id`,
          )
          .bind(
            auditId,
            actor.adminId,
            adminId,
            input.role,
            dojoIdsJson,
            now,
            input.requestId,
            now,
            ...actorValues,
            dojoIdsJson,
            input.dojoIds.length,
          ),
        database
          .prepare(
            `INSERT INTO admins (id, google_sub, email, display_name, role, created_at, updated_at)
             SELECT ?, google_sub, email, display_name, ?, ?, ? FROM admin_login_requests
             WHERE id = ? AND EXISTS (SELECT 1 FROM audit_logs WHERE id = ?)`,
          )
          .bind(adminId, input.role, now, now, input.requestId, auditId),
        database
          .prepare(
            `UPDATE admin_login_requests SET status = 'approved', approved_admin_id = ?
            WHERE id = ? AND EXISTS (SELECT 1 FROM audit_logs WHERE id = ?)`,
          )
          .bind(adminId, input.requestId, auditId),
        ...permissionStatements(database, auditId, adminId, dojoIdsJson, now),
        savedAdminStatement(database, adminId, auditId),
      ])
      observeAuthQueryResults(results, observe)
      const saved = results.at(-1)?.results[0]
      if (saved?.kind === 'admin') return managedAdmin(saved)
      const failure = await database
        .withSession('first-primary')
        .prepare(
          `SELECT CASE
          WHEN NOT ${CURRENT_SUPER_ADMIN} THEN 'FORBIDDEN'
          WHEN NOT EXISTS (SELECT 1 FROM admin_login_requests AS request
            WHERE id = ? AND status = 'pending' AND expires_at > ?
              AND NOT EXISTS (SELECT 1 FROM admins WHERE google_sub = request.google_sub))
            THEN 'REQUEST_UNAVAILABLE'
          WHEN NOT ${EXISTING_DOJOS} THEN 'INVALID_DOJO'
          ELSE 'REQUEST_UNAVAILABLE' END AS code`,
        )
        .bind(...actorValues, input.requestId, now, dojoIdsJson, input.dojoIds.length)
        .all<{ code: FailureCode }>()
      observeAuthQueryResults([failure], observe)
      return failManagement(failure.results[0]?.code ?? 'REQUEST_UNAVAILABLE')
    },

    async update(
      actor: AdminManagementActor,
      adminId: string,
      input: AdminUpdateInput,
      now: string,
    ): Promise<ManagedAdmin> {
      assertIdentifier(adminId)
      if (
        !Number.isSafeInteger(input.version) ||
        input.version < 1 ||
        typeof input.enabled !== 'boolean'
      )
        throw new AuthError('INVALID_INPUT', '관리자 버전과 활성 상태를 확인해주세요.')
      const dojoIdsJson = validateAssignment(input.role, input.dojoIds)
      const actorValues = await actorParameters(actor, now)
      const auditId = crypto.randomUUID()
      const enabled = Number(input.enabled)
      const disabledAt = input.enabled ? null : now
      const results = await database.batch<ManagementRow>([
        database
          .prepare(
            `INSERT INTO audit_logs
               (id, actor_admin_id, operation, target_type, target_id, before_json, after_json, reason, created_at)
             SELECT ?, ?, 'admin_updated', 'admin', target.id,
               json_object('role', target.role, 'enabled', json(CASE WHEN target.disabled_at IS NULL THEN 'true' ELSE 'false' END),
                 'version', target.version, 'dojoIds', json(${assignedDojoJson('target')})),
               json_object('role', ?, 'enabled', json(?), 'version', target.version + 1, 'dojoIds', json(?)),
               '관리자 역할·활성 상태·지점 배정 변경', ?
             FROM admins AS target WHERE target.id = ? AND target.version = ?
               AND ${CURRENT_SUPER_ADMIN} AND ${EXISTING_DOJOS}
               AND NOT ${PROTECTED_FIXTURE_ADMIN} AND ${PRESERVED_SUPER_ADMIN}
             RETURNING 'audit' AS kind, id`,
          )
          .bind(
            auditId,
            actor.adminId,
            input.role,
            JSON.stringify(input.enabled),
            dojoIdsJson,
            now,
            adminId,
            input.version,
            ...actorValues,
            dojoIdsJson,
            input.dojoIds.length,
            ...FIXTURE_ADMIN_SIGNATURE,
            input.role,
            enabled,
          ),
        database
          .prepare(
            `UPDATE admins SET role = ?, disabled_at = ?, version = version + 1, updated_at = ?
            WHERE id = ? AND EXISTS (SELECT 1 FROM audit_logs WHERE id = ?)`,
          )
          .bind(input.role, disabledAt, now, adminId, auditId),
        ...permissionStatements(database, auditId, adminId, dojoIdsJson, now),
        database
          .prepare(
            `UPDATE admin_sessions SET revoked_at = ? WHERE admin_id = ? AND revoked_at IS NULL
            AND ? = 0 AND EXISTS (SELECT 1 FROM audit_logs WHERE id = ?)`,
          )
          .bind(now, adminId, enabled, auditId),
        savedAdminStatement(database, adminId, auditId),
      ])
      observeAuthQueryResults(results, observe)
      const saved = results.at(-1)?.results[0]
      if (saved?.kind === 'admin') return managedAdmin(saved)
      const failure = await database
        .withSession('first-primary')
        .prepare(
          `SELECT CASE
          WHEN NOT ${CURRENT_SUPER_ADMIN} THEN 'FORBIDDEN'
          WHEN NOT EXISTS (SELECT 1 FROM admins WHERE id = ?) THEN 'ADMIN_NOT_FOUND'
          WHEN EXISTS (SELECT 1 FROM admins AS target WHERE target.id = ? AND ${PROTECTED_FIXTURE_ADMIN}) THEN 'FIXTURE_ADMIN'
          WHEN NOT EXISTS (SELECT 1 FROM admins WHERE id = ? AND version = ?) THEN 'ADMIN_CONFLICT'
          WHEN NOT ${EXISTING_DOJOS} THEN 'INVALID_DOJO'
          WHEN NOT EXISTS (SELECT 1 FROM admins AS target WHERE target.id = ? AND ${PRESERVED_SUPER_ADMIN}) THEN 'LAST_SUPER_ADMIN'
          ELSE 'ADMIN_CONFLICT' END AS code`,
        )
        .bind(
          ...actorValues,
          adminId,
          adminId,
          ...FIXTURE_ADMIN_SIGNATURE,
          adminId,
          input.version,
          dojoIdsJson,
          input.dojoIds.length,
          adminId,
          input.role,
          enabled,
        )
        .all<{ code: FailureCode }>()
      observeAuthQueryResults([failure], observe)
      return failManagement(failure.results[0]?.code ?? 'ADMIN_CONFLICT')
    },
  }
}
