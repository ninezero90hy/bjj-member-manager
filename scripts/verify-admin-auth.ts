import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import type { D1Database } from '@cloudflare/workers-types'
import { getPlatformProxy } from 'wrangler'
import { bootstrapApprovedAdmin, createAdminAccountStore } from '../workers/auth/accounts.ts'
import { credentialHash } from '../workers/auth/http.ts'
import { createAdminSessionStore } from '../workers/auth/sessions.ts'
import { createAuthQueryMetrics } from '../workers/auth/query-metrics.ts'
import { seedDatabaseFixtures } from './database/fixtures.ts'

const PROJECT_ROOT = fileURLToPath(new URL('../', import.meta.url))
const WRANGLER_ENTRY = join(PROJECT_ROOT, 'node_modules/wrangler/bin/wrangler.js')
const WRANGLER_CONFIG = join(PROJECT_ROOT, 'wrangler.jsonc')
const ENV_FILE = join(PROJECT_ROOT, '.env.worker.example')
const NOW = '2026-10-05T00:00:00.000Z'
const AFTER_MINUTE = '2026-10-05T00:01:00.000Z'
const CHALLENGE_EXPIRY = '2026-10-05T00:05:00.000Z'
const AFTER_REQUEST_EXPIRY = '2026-10-13T00:00:00.000Z'
const runExecutable = promisify(execFile)

/** 실제 Wrangler 명령으로 임시 테스트 DB에 전체 마이그레이션을 적용한다. */
async function applyMigrations(stateRoot: string) {
  await runExecutable(
    process.execPath,
    [
      WRANGLER_ENTRY,
      'd1',
      'migrations',
      'apply',
      'DB',
      '--config',
      WRANGLER_CONFIG,
      '--env',
      'test',
      '--env-file',
      ENV_FILE,
      '--local',
      '--persist-to',
      stateRoot,
    ],
    { cwd: PROJECT_ROOT, timeout: 60_000 },
  )
}

/** 같은 challenge는 한 번만 소비하며 만료 시각부터 사용할 수 없음을 확인한다. */
async function verifyChallenges(database: D1Database) {
  const accounts = createAdminAccountStore(database)
  await accounts.createChallenge('challenge-one', 'nonce-one', CHALLENGE_EXPIRY, NOW)
  const concurrent = await Promise.all([
    accounts.consumeChallenge('challenge-one', NOW),
    accounts.consumeChallenge('challenge-one', NOW),
  ])
  assert.deepEqual(
    concurrent.filter((nonce) => nonce !== undefined),
    ['nonce-one'],
  )
  assert.equal(await accounts.consumeChallenge('challenge-one', NOW), undefined)
  await accounts.createChallenge('challenge-expired', 'nonce-expired', CHALLENGE_EXPIRY, NOW)
  assert.equal(await accounts.consumeChallenge('challenge-expired', CHALLENGE_EXPIRY), undefined)
  await accounts.createChallenge(
    'challenge-next',
    'nonce-next',
    AFTER_REQUEST_EXPIRY,
    CHALLENGE_EXPIRY,
  )
  const expired = await database
    .prepare('SELECT count(*) AS count FROM admin_login_challenges WHERE expires_at <= ?')
    .bind(CHALLENGE_EXPIRY)
    .first<{ count: number }>()
  assert.equal(expired?.count, 0)
}

/** 같은 subject의 대기 요청은 갱신하고, 거절한 요청은 재로그인으로 복구하지 않는다. */
async function verifyApprovalRequests(database: D1Database) {
  const accounts = createAdminAccountStore(database)
  const identity = {
    sub: 'fixture-request-pending',
    email: 'pending@example.invalid',
    name: '대기',
  }
  const requestId = await accounts.requestApproval(identity, NOW)
  assert.equal(
    await accounts.requestApproval({ ...identity, name: '이름 갱신' }, AFTER_MINUTE),
    requestId,
  )
  const refreshed = await database
    .prepare(
      'SELECT display_name AS name, requested_at AS requestedAt FROM admin_login_requests WHERE id = ?',
    )
    .bind(requestId)
    .first<{ name: string; requestedAt: string }>()
  assert.deepEqual(refreshed, { name: '이름 갱신', requestedAt: AFTER_MINUTE })
  await database
    .prepare("UPDATE admin_login_requests SET status = 'rejected' WHERE id = ?")
    .bind(requestId)
    .run()
  assert.equal(
    await accounts.requestApproval({ ...identity, name: '복구 시도' }, AFTER_MINUTE),
    requestId,
  )
  const rejected = await database
    .prepare('SELECT status, display_name AS name FROM admin_login_requests WHERE id = ?')
    .bind(requestId)
    .first<{ status: string; name: string }>()
  assert.deepEqual(rejected, { status: 'rejected', name: '이름 갱신' })
  assert.equal(await accounts.findBySubject(identity.sub), undefined)
}

/** 잘못되거나 만료된 승인 요청은 계정·감사 기록을 추가하지 않는다. */
async function verifyInvalidBootstrap(database: D1Database) {
  const accounts = createAdminAccountStore(database)
  await assert.rejects(() => bootstrapApprovedAdmin(database, 'missing-request', NOW))
  const expiredRequest = await accounts.requestApproval(
    { sub: 'fixture-request-expired', email: 'expired@example.invalid', name: '만료' },
    NOW,
  )
  await assert.rejects(() => bootstrapApprovedAdmin(database, expiredRequest, AFTER_REQUEST_EXPIRY))
  const totals = await database
    .prepare(
      `SELECT (SELECT count(*) FROM admins) AS admins,
              (SELECT count(*) FROM audit_logs WHERE operation = 'admin_bootstrap') AS audits`,
    )
    .first<{ admins: number; audits: number }>()
  assert.deepEqual(totals, { admins: 1, audits: 0 })
}

/** 감사 기록 저장이 실패하면 계정 승인까지 함께 롤백하는지 실제 D1 batch로 확인한다. */
async function verifyBootstrapRollback(database: D1Database) {
  const accounts = createAdminAccountStore(database)
  const requestId = await accounts.requestApproval(
    { sub: 'fixture-rollback-admin', email: 'rollback@example.invalid', name: '롤백' },
    NOW,
  )
  await database
    .prepare(
      `CREATE TRIGGER reject_bootstrap_audit BEFORE INSERT ON audit_logs
       WHEN NEW.operation = 'admin_bootstrap'
       BEGIN SELECT RAISE(ABORT, 'fixture audit failure'); END`,
    )
    .run()
  try {
    await assert.rejects(() => bootstrapApprovedAdmin(database, requestId, NOW))
    assert.equal(await accounts.findBySubject('fixture-rollback-admin'), undefined)
    const unchanged = await database
      .prepare('SELECT status, approved_admin_id AS adminId FROM admin_login_requests WHERE id = ?')
      .bind(requestId)
      .first<{ status: string; adminId: string | null }>()
    assert.deepEqual(unchanged, { status: 'pending', adminId: null })
  } finally {
    await database.prepare('DROP TRIGGER reject_bootstrap_audit').run()
  }
}

/** 최초 등록을 경합시켜도 한 계정만 승인하며, 기존 비활성 fixture와 감사 기록을 보존한다. */
async function verifyBootstrap(database: D1Database) {
  const accounts = createAdminAccountStore(database)
  const identities = [
    { sub: 'fixture-first-admin', email: 'first@example.invalid', name: '첫 관리자' },
    { sub: 'fixture-second-admin', email: 'second@example.invalid', name: '둘째 관리자' },
  ]
  const requests = await Promise.all(
    identities.map((identity) => accounts.requestApproval(identity, NOW)),
  )
  const attempts = await Promise.allSettled(
    requests.map((requestId) => bootstrapApprovedAdmin(database, requestId, NOW)),
  )
  assert.equal(attempts.filter((attempt) => attempt.status === 'fulfilled').length, 1)
  assert.equal(attempts.filter((attempt) => attempt.status === 'rejected').length, 1)

  const created = await database
    .prepare('SELECT id, google_sub AS subject FROM admins WHERE disabled_at IS NULL')
    .first<{ id: string; subject: string }>()
  assert.ok(created)
  const account = await accounts.findBySubject(created.subject)
  assert.equal(account?.role, 'super_admin')
  assert.equal(account?.version, 1)
  const request = await database
    .prepare(
      'SELECT id, status, display_name AS name, approved_admin_id AS adminId FROM admin_login_requests WHERE google_sub = ?',
    )
    .bind(created.subject)
    .first<{ id: string; status: string; name: string; adminId: string }>()
  assert.ok(request)
  assert.equal(request.status, 'approved')
  assert.equal(request.adminId, created.id)
  await accounts.requestApproval(
    { sub: created.subject, email: 'changed@example.invalid', name: '승인 후 재요청' },
    AFTER_MINUTE,
  )
  const preserved = await database
    .prepare('SELECT status, display_name AS name FROM admin_login_requests WHERE id = ?')
    .bind(request.id)
    .first<{ status: string; name: string }>()
  assert.deepEqual(preserved, { status: 'approved', name: request.name })
  const audits = await database
    .prepare(
      "SELECT actor_admin_id AS actorId, target_id AS targetId FROM audit_logs WHERE operation = 'admin_bootstrap'",
    )
    .all<{ actorId: string; targetId: string }>()
  assert.deepEqual(audits.results, [{ actorId: created.id, targetId: created.id }])

  await database
    .prepare('UPDATE admins SET disabled_at = ? WHERE id = ?')
    .bind(AFTER_MINUTE, created.id)
    .run()
  for (const requestId of requests) {
    await assert.rejects(() => bootstrapApprovedAdmin(database, requestId, AFTER_MINUTE))
  }
  const fixture = await accounts.findBySubject('fixture-disabled-google-sub')
  assert.equal(fixture?.id, 'fixture-admin')
  assert.equal(fixture?.disabledAt, '2026-10-04T00:00:00.000Z')
  assert.equal(await seedDatabaseFixtures(database, 'test'), 'already-seeded')
}

/** 실제 세션 발급은 해시만 저장하고 재로그인 시 이전 브라우저 세션을 폐기한다. */
async function verifySessionLifecycle(database: D1Database) {
  await database
    .prepare(
      `INSERT INTO admins (id, google_sub, role, email, display_name, created_at, updated_at)
       VALUES ('session-admin', 'fixture-session-admin', 'branch_admin', 'session@example.invalid', '세션 관리자', ?, ?)`,
    )
    .bind(NOW, NOW)
    .run()
  const sessions = createAdminSessionStore(database)
  const first = await sessions.issue('session-admin', NOW)
  assert.match(first.credential, /^[A-Za-z0-9_-]{43}$/)
  assert.equal(first.expiresAt, '2026-10-05T08:00:00.000Z')
  const stored = await database
    .prepare(
      'SELECT credential_hash AS hash, last_used_at AS lastUsedAt FROM admin_sessions WHERE admin_id = ?',
    )
    .bind('session-admin')
    .first<{ hash: string; lastUsedAt: string | null }>()
  assert.ok(stored)
  assert.equal(stored.hash, await credentialHash(first.credential))
  assert.notEqual(stored.hash, first.credential)
  assert.equal(stored.lastUsedAt, null)
  assert.deepEqual((await sessions.read(first.credential, NOW))?.dojos, [])
  assert.ok(await sessions.read(first.credential, '2026-10-05T07:59:59.999Z'))
  assert.equal(await sessions.read(first.credential, first.expiresAt), undefined)
  const second = await sessions.issue('session-admin', AFTER_MINUTE, first.credential)
  assert.notEqual(second.credential, first.credential)
  assert.equal(await sessions.read(first.credential, AFTER_MINUTE), undefined)
  assert.ok(await sessions.read(second.credential, AFTER_MINUTE))
  await sessions.revoke(second.credential, AFTER_MINUTE)
  await sessions.revoke(second.credential, CHALLENGE_EXPIRY)
  assert.equal(await sessions.read(second.credential, AFTER_MINUTE), undefined)
  const revoked = await database
    .prepare('SELECT revoked_at AS revokedAt FROM admin_sessions WHERE credential_hash = ?')
    .bind(await credentialHash(second.credential))
    .first<{ revokedAt: string }>()
  assert.equal(revoked?.revokedAt, AFTER_MINUTE)
  const sessionWrites = await database
    .prepare('SELECT count(*) AS count FROM admin_sessions WHERE last_used_at IS NOT NULL')
    .first<{ count: number }>()
  assert.equal(sessionWrites?.count, 0)
}

/** 같은 세션에서도 현재 지점 배정·역할·활성 상태를 primary에서 즉시 다시 읽는다. */
async function verifyCurrentSessionPermissions(database: D1Database) {
  const sessions = createAdminSessionStore(database)
  const session = await sessions.issue('session-admin', NOW)
  await database
    .prepare('INSERT INTO admin_dojo_permissions (admin_id, dojo_id, created_at) VALUES (?, ?, ?)')
    .bind('session-admin', 'rouge-suwon', NOW)
    .run()
  assert.deepEqual(
    (await sessions.read(session.credential, NOW))?.dojos.map((dojo) => dojo.id),
    ['rouge-suwon'],
  )
  await database
    .prepare('DELETE FROM admin_dojo_permissions WHERE admin_id = ? AND dojo_id = ?')
    .bind('session-admin', 'rouge-suwon')
    .run()
  assert.deepEqual((await sessions.read(session.credential, NOW))?.dojos, [])
  await database
    .prepare('INSERT INTO admin_dojo_permissions (admin_id, dojo_id, created_at) VALUES (?, ?, ?)')
    .bind('session-admin', 'rouge-gwangju', NOW)
    .run()
  assert.deepEqual(
    (await sessions.read(session.credential, NOW))?.dojos.map((dojo) => dojo.id),
    ['rouge-gwangju'],
  )
  await database
    .prepare(
      "UPDATE admins SET role = 'super_admin', version = version + 1 WHERE id = 'session-admin'",
    )
    .run()
  const promoted = await sessions.read(session.credential, NOW)
  assert.equal(promoted?.admin.role, 'super_admin')
  assert.equal(promoted?.admin.version, 2)
  assert.equal(promoted?.dojos.length, 3)
  await database
    .prepare(
      "UPDATE admins SET role = 'branch_admin', version = version + 1 WHERE id = 'session-admin'",
    )
    .run()
  assert.equal((await sessions.read(session.credential, NOW))?.dojos.length, 1)
  await database
    .prepare("UPDATE admins SET disabled_at = ? WHERE id = 'session-admin'")
    .bind(AFTER_MINUTE)
    .run()
  assert.equal(await sessions.read(session.credential, AFTER_MINUTE), undefined)
  await assert.rejects(() => sessions.issue('session-admin', AFTER_MINUTE, session.credential))
  const previous = await database
    .prepare('SELECT revoked_at AS revokedAt FROM admin_sessions WHERE credential_hash = ?')
    .bind(await credentialHash(session.credential))
    .first<{ revokedAt: string | null }>()
  assert.equal(previous?.revokedAt, null)
  await assert.rejects(() => sessions.issue('missing-admin', NOW))
  await database.prepare("UPDATE admins SET disabled_at = NULL WHERE id = 'session-admin'").run()
}

/** 이전 세션 폐기에 실패하면 새 세션 발급도 같은 batch에서 롤백한다. */
async function verifySessionRotationRollback(database: D1Database) {
  const sessions = createAdminSessionStore(database)
  const previous = await sessions.issue('session-admin', NOW)
  const before = await database
    .prepare('SELECT count(*) AS count FROM admin_sessions')
    .first<{ count: number }>()
  await database
    .prepare(
      `CREATE TRIGGER reject_session_revocation BEFORE UPDATE ON admin_sessions
       BEGIN SELECT RAISE(ABORT, 'fixture session failure'); END`,
    )
    .run()
  try {
    await assert.rejects(() => sessions.issue('session-admin', AFTER_MINUTE, previous.credential))
    await assert.rejects(() =>
      sessions.issueAndRead('session-admin', AFTER_MINUTE, previous.credential),
    )
    assert.ok(await sessions.read(previous.credential, AFTER_MINUTE))
    const after = await database
      .prepare('SELECT count(*) AS count FROM admin_sessions')
      .first<{ count: number }>()
    assert.deepEqual(after, before)
  } finally {
    await database.prepare('DROP TRIGGER reject_session_revocation').run()
  }
}

/** 로그인 batch의 현재 권한·회전·조회 실패 롤백을 실제 격리 D1에서 검증한다. */
async function verifySessionIssuancePermissions(database: D1Database) {
  const metrics = createAuthQueryMetrics()
  const sessions = createAdminSessionStore(database, metrics.observe)
  const original = await sessions.issueAndRead('session-admin', NOW)
  assert.equal(metrics.totals.queries, 2)
  assert.equal(original.session?.admin.role, 'branch_admin')
  assert.equal(original.session?.admin.version, 3)
  assert.deepEqual(
    original.session?.dojos.map((dojo) => dojo.id),
    ['rouge-gwangju'],
  )
  assert.equal(original.session?.expiresAt, original.expiresAt)

  const rotated = await sessions.issueAndRead('session-admin', AFTER_MINUTE, original.credential)
  assert.equal(metrics.totals.queries, 5)
  assert.notEqual(rotated.credential, original.credential)
  assert.equal(await sessions.read(original.credential, AFTER_MINUTE), undefined)
  assert.deepEqual(
    rotated.session?.dojos.map((dojo) => dojo.id),
    ['rouge-gwangju'],
  )

  const before = await database
    .prepare('SELECT count(*) AS count FROM admin_sessions')
    .first<{ count: number }>()
  // 마지막 SELECT가 실패해야 앞선 INSERT와 이전 세션 폐기도 모두 롤백된다.
  await database.prepare('ALTER TABLE dojos RENAME TO unavailable_session_permissions').run()
  try {
    await assert.rejects(() =>
      sessions.issueAndRead('session-admin', AFTER_MINUTE, rotated.credential),
    )
  } finally {
    await database.prepare('ALTER TABLE unavailable_session_permissions RENAME TO dojos').run()
  }
  const after = await database
    .prepare('SELECT count(*) AS count FROM admin_sessions')
    .first<{ count: number }>()
  assert.deepEqual(after, before)
  assert.ok(await sessions.read(rotated.credential, AFTER_MINUTE))

  await database
    .prepare("UPDATE admins SET disabled_at = ? WHERE id = 'session-admin'")
    .bind(AFTER_MINUTE)
    .run()
  try {
    await assert.rejects(
      () => sessions.issueAndRead('session-admin', AFTER_MINUTE, rotated.credential),
      { code: 'ADMIN_DISABLED' },
    )
    const previous = await database
      .prepare('SELECT revoked_at AS revokedAt FROM admin_sessions WHERE credential_hash = ?')
      .bind(await credentialHash(rotated.credential))
      .first<{ revokedAt: string | null }>()
    assert.equal(previous?.revokedAt, null)
  } finally {
    await database.prepare("UPDATE admins SET disabled_at = NULL WHERE id = 'session-admin'").run()
  }
  await assert.rejects(() => sessions.issueAndRead('missing-admin', NOW), {
    code: 'ADMIN_DISABLED',
  })

  const subjectMetrics = createAuthQueryMetrics()
  const subjectSessions = createAdminSessionStore(database, subjectMetrics.observe)
  const bySubject = await subjectSessions.issueForSubject('fixture-session-admin', NOW)
  assert.ok(bySubject?.session)
  assert.equal(bySubject.session.admin.id, 'session-admin')
  assert.equal(subjectMetrics.totals.queries, 2)
  const replaced = await subjectSessions.issueForSubject(
    'fixture-session-admin',
    AFTER_MINUTE,
    bySubject.credential,
  )
  assert.ok(replaced?.session)
  assert.equal(subjectMetrics.totals.queries, 5)
  assert.equal(await sessions.read(bySubject.credential, AFTER_MINUTE), undefined)
  const countSessions = () =>
    database.prepare('SELECT count(*) AS count FROM admin_sessions').first<{ count: number }>()
  const beforeSubjectFailures = await countSessions()
  assert.equal(
    await subjectSessions.issueForSubject('missing-subject', NOW, replaced.credential),
    undefined,
  )
  assert.ok(await sessions.read(replaced.credential, AFTER_MINUTE))
  await database
    .prepare("UPDATE admins SET disabled_at = ? WHERE id = 'session-admin'")
    .bind(AFTER_MINUTE)
    .run()
  try {
    await assert.rejects(
      () =>
        subjectSessions.issueForSubject('fixture-session-admin', AFTER_MINUTE, replaced.credential),
      { code: 'ADMIN_DISABLED' },
    )
    assert.deepEqual(await countSessions(), beforeSubjectFailures)
  } finally {
    await database.prepare("UPDATE admins SET disabled_at = NULL WHERE id = 'session-admin'").run()
  }
  await database.prepare('ALTER TABLE dojos RENAME TO unavailable_subject_permissions').run()
  try {
    await assert.rejects(() =>
      subjectSessions.issueForSubject('fixture-session-admin', AFTER_MINUTE, replaced.credential),
    )
  } finally {
    await database.prepare('ALTER TABLE unavailable_subject_permissions RENAME TO dojos').run()
  }
  assert.deepEqual(await countSessions(), beforeSubjectFailures)
  assert.ok(await sessions.read(replaced.credential, AFTER_MINUTE))
}

/** 계정·challenge·세션의 실제 D1 결과로 query 수와 읽기 전용·쓰기 경계를 계측한다. */
async function verifyAuthenticationMetrics(database: D1Database) {
  const accountMetrics = createAuthQueryMetrics()
  const accounts = createAdminAccountStore(database, accountMetrics.observe)
  await accounts.createChallenge(
    'metrics-challenge-hash',
    'metrics-nonce-hash',
    CHALLENGE_EXPIRY,
    NOW,
  )
  assert.equal(accountMetrics.totals.queries, 2)
  await accounts.consumeChallenge('metrics-challenge-hash', NOW)
  await accounts.consumeChallenge('metrics-challenge-hash', NOW)
  await accounts.findBySubject('fixture-session-admin')
  await accounts.requestApproval(
    { sub: 'metrics-subject', email: 'metrics@example.invalid', name: '가상 계측' },
    NOW,
  )
  assert.equal(accountMetrics.totals.queries, 7)
  assert.ok(accountMetrics.totals.rowsRead > 0)
  assert.ok(accountMetrics.totals.rowsWritten > 0)
  const accountSnapshot = { ...accountMetrics.totals }
  await createAdminAccountStore(database).findBySubject('fixture-session-admin')
  assert.deepEqual(accountMetrics.totals, accountSnapshot)

  const sessionMetrics = createAuthQueryMetrics()
  const sessions = createAdminSessionStore(database, sessionMetrics.observe)
  const original = await sessions.issue('session-admin', NOW)
  assert.equal(sessionMetrics.totals.queries, 1)
  const writtenBeforeRead = sessionMetrics.totals.rowsWritten
  await sessions.read(original.credential, NOW)
  assert.equal(sessionMetrics.totals.queries, 2)
  assert.equal(sessionMetrics.totals.rowsWritten, writtenBeforeRead)
  const rotated = await sessions.issue('session-admin', AFTER_MINUTE, original.credential)
  assert.equal(sessionMetrics.totals.queries, 4)
  await sessions.read(original.credential, AFTER_MINUTE)
  await sessions.revoke(rotated.credential, AFTER_MINUTE)
  assert.equal(sessionMetrics.totals.queries, 6)
  const writtenBeforeDenied = sessionMetrics.totals.rowsWritten
  await assert.rejects(() => sessions.issue('fixture-admin', NOW))
  assert.equal(sessionMetrics.totals.queries, 7)
  assert.equal(sessionMetrics.totals.rowsWritten, writtenBeforeDenied)
  await sessions.read('malformed', NOW)
  assert.equal(sessionMetrics.totals.queries, 7)

  const bootstrapMetrics = createAuthQueryMetrics()
  await assert.rejects(() =>
    bootstrapApprovedAdmin(database, 'missing-request', NOW, bootstrapMetrics.observe),
  )
  assert.equal(bootstrapMetrics.totals.queries, 3)
  assert.equal(bootstrapMetrics.totals.rowsWritten, 0)
}

const stateRoot = await mkdtemp(join(tmpdir(), 'bjj-admin-auth-check-'))
try {
  await applyMigrations(stateRoot)
  await applyMigrations(stateRoot)
  const platform = await getPlatformProxy<{ DB: D1Database }>({
    configPath: WRANGLER_CONFIG,
    environment: 'test',
    envFiles: [ENV_FILE],
    persist: { path: join(stateRoot, 'v3') },
    remoteBindings: false,
  })
  try {
    assert.equal(await seedDatabaseFixtures(platform.env.DB, 'test'), 'seeded')
    await verifyChallenges(platform.env.DB)
    await verifyApprovalRequests(platform.env.DB)
    await verifyInvalidBootstrap(platform.env.DB)
    await verifyBootstrapRollback(platform.env.DB)
    await verifyBootstrap(platform.env.DB)
    await verifySessionLifecycle(platform.env.DB)
    await verifyCurrentSessionPermissions(platform.env.DB)
    await verifySessionRotationRollback(platform.env.DB)
    await verifySessionIssuancePermissions(platform.env.DB)
    await verifyAuthenticationMetrics(platform.env.DB)
  } finally {
    await platform.dispose()
  }
  console.log(
    '격리 로컬 D1의 challenge·승인·최초 관리자 경합·감사 롤백, 세션 발급/교체/만료/폐기·해시 저장·현재 권한·비활성화 검증 통과.',
  )
} finally {
  await rm(stateRoot, { recursive: true, force: true })
}
