import type { D1Database } from '@cloudflare/workers-types'
import type { GoogleIdentity } from './google.ts'
import { observeAuthQueryResults, type AuthQueryObserver } from './query-metrics.ts'

const APPROVAL_REQUEST_LIFETIME_MS = 7 * 24 * 60 * 60 * 1_000
const FIXTURE_ADMIN_ID = 'fixture-admin'
const FIXTURE_GOOGLE_SUBJECT = 'fixture-disabled-google-sub'
const FIXTURE_SEED_OPERATION = 'development_fixture_seed'

export type AdminAccount = {
  id: string
  googleSub: string
  email: string
  name: string
  role: 'super_admin' | 'branch_admin'
  disabledAt: string | null
  version: number
}

/** 검증된 Google 식별자와 일회용 로그인 challenge를 D1에서 관리한다. */
export function createAdminAccountStore(database: D1Database, observe?: AuthQueryObserver) {
  return {
    async findBySubject(subject: string): Promise<AdminAccount | undefined> {
      const account = await database
        .prepare(
          `SELECT id, google_sub AS googleSub, email, display_name AS name,
                  role, disabled_at AS disabledAt, version
           FROM admins WHERE google_sub = ?`,
        )
        .bind(subject)
        .all<AdminAccount>()
      observeAuthQueryResults([account], observe)
      return account.results[0]
    },

    async requestApproval(identity: GoogleIdentity, now: string): Promise<string> {
      const expiresAt = new Date(Date.parse(now) + APPROVAL_REQUEST_LIFETIME_MS).toISOString()
      const results = await database.batch<{ id: string }>([
        database
          .prepare(
            `INSERT INTO admin_login_requests
               (id, google_sub, email, display_name, status, requested_at, expires_at)
             VALUES (?, ?, ?, ?, 'pending', ?, ?)
             ON CONFLICT(google_sub) DO UPDATE SET
               email = excluded.email, display_name = excluded.display_name,
               requested_at = excluded.requested_at, expires_at = excluded.expires_at
             WHERE admin_login_requests.status = 'pending'`,
          )
          .bind(crypto.randomUUID(), identity.sub, identity.email, identity.name, now, expiresAt),
        database
          .prepare('SELECT id FROM admin_login_requests WHERE google_sub = ?')
          .bind(identity.sub),
      ])
      observeAuthQueryResults(results, observe)
      const requestId = results[1]?.results[0]?.id
      if (!requestId) throw new Error('관리자 승인 요청을 저장하지 못했습니다.')
      return requestId
    },

    async createChallenge(
      credentialHash: string,
      nonceHash: string,
      expiresAt: string,
      now: string,
    ): Promise<void> {
      const results = await database.batch([
        database.prepare('DELETE FROM admin_login_challenges WHERE expires_at <= ?').bind(now),
        database
          .prepare(
            'INSERT INTO admin_login_challenges (credential_hash, nonce_hash, expires_at) VALUES (?, ?, ?)',
          )
          .bind(credentialHash, nonceHash, expiresAt),
      ])
      observeAuthQueryResults(results, observe)
    },

    async consumeChallenge(credentialHash: string, now: string): Promise<string | undefined> {
      const challenge = await database
        .prepare(
          `DELETE FROM admin_login_challenges
           WHERE credential_hash = ? AND expires_at > ? RETURNING nonce_hash AS nonceHash`,
        )
        .bind(credentialHash, now)
        .all<{ nonceHash: string }>()
      observeAuthQueryResults([challenge], observe)
      return challenge.results[0]?.nonceHash
    },
  }
}

/** 신뢰된 로컬 CLI에서 확인한 승인 요청 한 건을 최초 총관리자로 원자적으로 승격한다. */
export async function bootstrapApprovedAdmin(
  database: D1Database,
  requestId: string,
  now: string,
  observe?: AuthQueryObserver,
): Promise<string> {
  const adminId = crypto.randomUUID()
  const results = await database.batch<{ id: string }>([
    database
      .prepare(
        `INSERT INTO admins
           (id, google_sub, email, display_name, role, disabled_at, created_at, updated_at)
         SELECT ?, request.google_sub, request.email, request.display_name, 'super_admin', NULL, ?, ?
         FROM admin_login_requests AS request
         WHERE request.id = ? AND request.status = 'pending' AND request.expires_at > ?
           AND NOT EXISTS (
             SELECT 1 FROM admins AS existing
             WHERE existing.role = 'super_admin' AND NOT (
               existing.id = ? AND existing.google_sub = ? AND existing.disabled_at IS NOT NULL
               AND EXISTS (
                 SELECT 1 FROM audit_logs AS fixture
                 WHERE fixture.actor_admin_id = existing.id AND fixture.operation = ?
                   AND json_extract(fixture.after_json, '$.synthetic') = 1
               )
             )
           )
         RETURNING id`,
      )
      .bind(
        adminId,
        now,
        now,
        requestId,
        now,
        FIXTURE_ADMIN_ID,
        FIXTURE_GOOGLE_SUBJECT,
        FIXTURE_SEED_OPERATION,
      ),
    database
      .prepare(
        `UPDATE admin_login_requests SET status = 'approved', approved_admin_id = ?
         WHERE id = ? AND EXISTS (SELECT 1 FROM admins WHERE id = ?)`,
      )
      .bind(adminId, requestId, adminId),
    database
      .prepare(
        `INSERT INTO audit_logs
           (id, actor_admin_id, operation, target_type, target_id, after_json, reason, created_at)
         SELECT ?, id, 'admin_bootstrap', 'admin', id,
           json_object('role', role, 'version', version), '신뢰된 로컬 CLI의 최초 관리자 승인', ?
         FROM admins WHERE id = ?`,
      )
      .bind(crypto.randomUUID(), now, adminId),
  ])
  observeAuthQueryResults(results, observe)
  if (results[0]?.results[0]?.id !== adminId) {
    throw new Error('승인 요청이 유효하지 않거나 이미 총관리자가 등록되어 있습니다.')
  }
  return adminId
}
