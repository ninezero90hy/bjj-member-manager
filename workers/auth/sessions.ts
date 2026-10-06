import type { D1Database } from '@cloudflare/workers-types'
import type { AdminAccount } from './accounts.ts'
import { AuthError, credentialHash, randomCredential } from './http.ts'
import { observeAuthQueryResults, type AuthQueryObserver } from './query-metrics.ts'

export const ADMIN_SESSION_LIFETIME_SECONDS = 8 * 60 * 60
const SESSION_CREDENTIAL_PATTERN = /^[A-Za-z0-9_-]{43}$/

export type AdminSession = {
  admin: AdminAccount
  dojos: { id: string; slug: string; name: string }[]
  expiresAt: string
}

type SessionPermissionRow = AdminAccount & {
  expiresAt: string
  dojoId: string | null
  dojoSlug: string | null
  dojoName: string | null
}

type AccountStatusRow = { disabledAt: string | null }
type SessionBatchRow = { id: string } | SessionPermissionRow | AccountStatusRow

const SESSION_PERMISSION_QUERY = `SELECT admin.id, admin.google_sub AS googleSub, admin.email, admin.display_name AS name,
       admin.role, admin.disabled_at AS disabledAt, admin.version,
       session.expires_at AS expiresAt,
       dojo.id AS dojoId, dojo.slug AS dojoSlug, dojo.name AS dojoName
FROM admin_sessions AS session
JOIN admins AS admin ON admin.id = session.admin_id AND admin.disabled_at IS NULL
LEFT JOIN dojos AS dojo ON admin.role = 'super_admin' OR EXISTS (
  SELECT 1 FROM admin_dojo_permissions AS permission
  WHERE permission.admin_id = admin.id AND permission.dojo_id = dojo.id
)
WHERE session.credential_hash = ? AND session.revoked_at IS NULL AND session.expires_at > ?
ORDER BY dojo.id`

/** 동일한 권한 조회 행을 로그인 batch와 이후 요청의 현재 세션으로 변환한다. */
function readSessionPermissions(records: readonly SessionBatchRow[]): AdminSession | undefined {
  const permissions = records.map((record) => {
    if (!('expiresAt' in record)) throw new Error('관리자 세션 조회 결과를 확인해주세요.')
    return record
  })
  const first = permissions[0]
  if (!first) return undefined
  const admin: AdminAccount = {
    id: first.id,
    googleSub: first.googleSub,
    email: first.email,
    name: first.name,
    role: first.role,
    disabledAt: first.disabledAt,
    version: first.version,
  }
  const dojos = permissions.flatMap((record) => {
    if (record.dojoId === null || record.dojoSlug === null || record.dojoName === null) return []
    return [{ id: record.dojoId, slug: record.dojoSlug, name: record.dojoName }]
  })
  return { admin, dojos, expiresAt: first.expiresAt }
}

/** 세션 원문은 브라우저에만 반환하고 D1 해시·현재 권한으로 발급·조회·폐기를 처리한다. */
export function createAdminSessionStore(database: D1Database, observe?: AuthQueryObserver) {
  async function issueSession(
    accountIdentifier: string,
    now: string,
    previousCredential: string | undefined,
    includeCurrentPermissions: boolean,
    accountSelector: 'id' | 'google_sub' = 'id',
  ) {
    const credential = randomCredential()
    const hash = await credentialHash(credential)
    const sessionId = crypto.randomUUID()
    const expiresAt = new Date(
      Date.parse(now) + ADMIN_SESSION_LIFETIME_SECONDS * 1_000,
    ).toISOString()
    const execution = includeCurrentPermissions ? database.withSession('first-primary') : database
    const statements = [
      execution
        .prepare(
          `INSERT INTO admin_sessions (id, admin_id, credential_hash, expires_at, created_at)
           SELECT ?, id, ?, ?, ? FROM admins WHERE ${accountSelector} = ? AND disabled_at IS NULL
           RETURNING id`,
        )
        .bind(sessionId, hash, expiresAt, now, accountIdentifier),
    ]
    if (previousCredential && SESSION_CREDENTIAL_PATTERN.test(previousCredential)) {
      const previousHash = await credentialHash(previousCredential)
      statements.push(
        execution
          .prepare(
            `UPDATE admin_sessions SET revoked_at = ?
             WHERE credential_hash = ? AND revoked_at IS NULL
               AND EXISTS (SELECT 1 FROM admin_sessions WHERE id = ?)`,
          )
          .bind(now, previousHash, sessionId),
      )
    }
    if (includeCurrentPermissions) {
      statements.push(execution.prepare(SESSION_PERMISSION_QUERY).bind(hash, now))
    }
    const lookupBySubject = accountSelector === 'google_sub'
    if (lookupBySubject) {
      statements.unshift(
        execution
          .prepare('SELECT disabled_at AS disabledAt FROM admins WHERE google_sub = ?')
          .bind(accountIdentifier),
      )
    }
    const results = await execution.batch<SessionBatchRow>(statements)
    observeAuthQueryResults(results, observe)
    const accountStatus = results[0]?.results[0]
    if (lookupBySubject && !accountStatus) return undefined
    if (
      lookupBySubject &&
      accountStatus &&
      'disabledAt' in accountStatus &&
      accountStatus.disabledAt !== null
    ) {
      throw new AuthError('ADMIN_DISABLED', '사용할 수 없는 관리자 계정입니다.', 403)
    }
    const inserted = results[lookupBySubject ? 1 : 0]?.results[0]
    if (!inserted || !('id' in inserted) || inserted.id !== sessionId) {
      throw new AuthError('ADMIN_DISABLED', '사용할 수 없는 관리자 계정입니다.', 403)
    }
    const permissionRows = includeCurrentPermissions ? (results.at(-1)?.results ?? []) : []
    return { credential, expiresAt, session: readSessionPermissions(permissionRows) }
  }

  return {
    async issue(adminId: string, now: string, previousCredential?: string) {
      const issued = await issueSession(adminId, now, previousCredential, false)
      if (!issued) throw new Error('관리자 세션 발급 결과를 확인해주세요.')
      const { credential, expiresAt } = issued
      return { credential, expiresAt }
    },

    /** 로그인은 발급·기존 세션 폐기·현재 권한을 한 primary batch에서 처리한다. */
    async issueAndRead(adminId: string, now: string, previousCredential?: string) {
      const issued = await issueSession(adminId, now, previousCredential, true)
      if (!issued) throw new Error('관리자 세션 발급 결과를 확인해주세요.')
      return issued
    },

    /** 검증된 Google subject의 계정 확인·발급·회전·권한을 같은 primary batch에서 처리한다. */
    async issueForSubject(subject: string, now: string, previousCredential?: string) {
      return issueSession(subject, now, previousCredential, true, 'google_sub')
    },

    async read(credential: string, now: string): Promise<AdminSession | undefined> {
      if (!SESSION_CREDENTIAL_PATTERN.test(credential)) return undefined
      const hash = await credentialHash(credential)
      const records = await database
        .withSession('first-primary')
        .prepare(SESSION_PERMISSION_QUERY)
        .bind(hash, now)
        .all<SessionPermissionRow>()
      observeAuthQueryResults([records], observe)
      return readSessionPermissions(records.results)
    },

    async revoke(credential: string, now: string): Promise<void> {
      if (!SESSION_CREDENTIAL_PATTERN.test(credential)) return
      const hash = await credentialHash(credential)
      const result = await database
        .prepare(
          'UPDATE admin_sessions SET revoked_at = ? WHERE credential_hash = ? AND revoked_at IS NULL',
        )
        .bind(now, hash)
        .run()
      observeAuthQueryResults([result], observe)
    },
  }
}
