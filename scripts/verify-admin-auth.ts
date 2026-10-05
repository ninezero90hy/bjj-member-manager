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
  } finally {
    await platform.dispose()
  }
  console.log(
    '격리 로컬 D1의 로그인 challenge 재사용·만료, 승인 요청 상태, 최초 총관리자 경합·감사 기록·fixture 보존 검증 통과.',
  )
} finally {
  await rm(stateRoot, { recursive: true, force: true })
}
