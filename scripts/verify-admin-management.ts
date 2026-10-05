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
import { AuthError } from '../workers/auth/http.ts'
import {
  createAdminManagementStore,
  type AdminManagementActor,
  type ManagedAdmin,
} from '../workers/auth/management.ts'
import { createAdminSessionStore } from '../workers/auth/sessions.ts'
import { createAuthQueryMetrics } from '../workers/auth/query-metrics.ts'
import { seedDatabaseFixtures } from './database/fixtures.ts'

const PROJECT_ROOT = fileURLToPath(new URL('../', import.meta.url))
const WRANGLER_ENTRY = join(PROJECT_ROOT, 'node_modules/wrangler/bin/wrangler.js')
const WRANGLER_CONFIG = join(PROJECT_ROOT, 'wrangler.jsonc')
const ENV_FILE = join(PROJECT_ROOT, '.env.worker.example')
const NOW = '2026-10-05T00:00:00.000Z'
const EXPIRED_REQUEST_TIME = '2026-09-01T00:00:00.000Z'
const SUWON = 'rouge-suwon'
const GWANGJU = 'rouge-gwangju'
const SEONGNAM = '10thplanet-seongnam'
const runExecutable = promisify(execFile)

/** 실제 Wrangler 명령을 임시 테스트 DB에만 적용한다. */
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

/** Google 검증 이후의 합성 신원으로 승인 요청을 준비하며 실제 계정이나 토큰은 사용하지 않는다. */
async function approvalRequest(database: D1Database, label: string, now = NOW) {
  return createAdminAccountStore(database).requestApproval(
    {
      sub: `management-${label}`,
      email: `${label}@example.invalid`,
      name: `가상 ${label}`,
    },
    now,
  )
}

async function sessionActor(database: D1Database, adminId: string): Promise<AdminManagementActor> {
  const session = await createAdminSessionStore(database).issue(adminId, NOW)
  return { adminId, credential: session.credential }
}

/** 실패 전후에 계정·지점·신청·감사·폐기가 부분 저장되지 않았는지 비교한다. */
async function managementState(database: D1Database) {
  const statements = [
    'SELECT id, role, disabled_at, version FROM admins ORDER BY id',
    'SELECT admin_id, dojo_id FROM admin_dojo_permissions ORDER BY admin_id, dojo_id',
    'SELECT id, status, approved_admin_id FROM admin_login_requests ORDER BY id',
    'SELECT id, operation, before_json, after_json FROM audit_logs ORDER BY id',
    'SELECT id, admin_id, revoked_at FROM admin_sessions ORDER BY id',
  ]
  const results = await database.batch(statements.map((sql) => database.prepare(sql)))
  return results.map((result) => result.results)
}

async function expectFailure(database: D1Database, code: string, action: () => Promise<unknown>) {
  const before = await managementState(database)
  await assert.rejects(
    action,
    (error: unknown) => error instanceof AuthError && error.code === code,
  )
  assert.deepEqual(await managementState(database), before)
}

async function readManagedAdmin(
  database: D1Database,
  actor: AdminManagementActor,
  adminId: string,
) {
  const page = await createAdminManagementStore(database).list(actor, NOW, 1)
  const admin = page.admins.find((candidate) => candidate.id === adminId)
  assert.ok(admin)
  return admin
}

/** 승인 대상·지점 검증, 재승인 거절, 최소 관리자 DTO와 legacy 표시값을 확인한다. */
async function verifyApprovals(database: D1Database, actor: AdminManagementActor) {
  const management = createAdminManagementStore(database)
  const requestId = await approvalRequest(database, 'branch-admin')
  const branch = await management.approve(
    actor,
    {
      requestId,
      role: 'branch_admin',
      dojoIds: [SUWON, GWANGJU],
    },
    NOW,
  )
  assert.equal(branch.role, 'branch_admin')
  assert.equal(branch.enabled, true)
  assert.equal(branch.version, 1)
  assert.deepEqual(branch.dojoIds, [GWANGJU, SUWON])
  assert.deepEqual(Object.keys(branch).sort(), [
    'dojoIds',
    'email',
    'enabled',
    'id',
    'name',
    'role',
    'version',
  ])
  await expectFailure(database, 'REQUEST_UNAVAILABLE', () =>
    management.approve(
      actor,
      {
        requestId,
        role: 'branch_admin',
        dojoIds: [],
      },
      NOW,
    ),
  )
  const concurrentId = await approvalRequest(database, 'concurrent-approval')
  const concurrent = await Promise.allSettled(
    [SUWON, GWANGJU].map((dojoId) =>
      management.approve(
        actor,
        { requestId: concurrentId, role: 'branch_admin', dojoIds: [dojoId] },
        NOW,
      ),
    ),
  )
  assert.equal(concurrent.filter((result) => result.status === 'fulfilled').length, 1)
  const concurrentFailure = concurrent.find((result) => result.status === 'rejected')
  assert.ok(
    concurrentFailure?.status === 'rejected' && concurrentFailure.reason instanceof AuthError,
  )
  assert.equal(concurrentFailure.reason.code, 'REQUEST_UNAVAILABLE')
  const expiredId = await approvalRequest(database, 'expired', EXPIRED_REQUEST_TIME)
  await expectFailure(database, 'REQUEST_UNAVAILABLE', () =>
    management.approve(
      actor,
      {
        requestId: expiredId,
        role: 'branch_admin',
        dojoIds: [],
      },
      NOW,
    ),
  )
  await expectFailure(database, 'REQUEST_UNAVAILABLE', () =>
    management.approve(
      actor,
      {
        requestId: 'missing',
        role: 'branch_admin',
        dojoIds: [],
      },
      NOW,
    ),
  )
  const invalidId = await approvalRequest(database, 'invalid-assignment')
  for (const dojoIds of [[SUWON, SUWON], ['unknown-dojo']]) {
    await expectFailure(database, 'INVALID_DOJO', () =>
      management.approve(
        actor,
        {
          requestId: invalidId,
          role: 'branch_admin',
          dojoIds,
        },
        NOW,
      ),
    )
  }
  await expectFailure(database, 'INVALID_DOJO', () =>
    management.approve(
      actor,
      {
        requestId: invalidId,
        role: 'super_admin',
        dojoIds: [SUWON],
      },
      NOW,
    ),
  )
  const list = await management.list(actor, NOW, 1)
  const fixture = list.admins.find((admin) => admin.id === 'fixture-admin')
  assert.equal(fixture?.name, 'fixture-admin')
  assert.equal(fixture?.email, '')
  assert.deepEqual(fixture?.dojoIds, [])
  assert.ok(
    list.admins.every((admin) => admin.role !== 'super_admin' || admin.dojoIds.length === 0),
  )
  assert.equal(list.dojos.length, 3)
  assert.equal(list.pageSize, 20)
  assert.ok(fixture)
  for (const input of [
    { version: fixture.version, role: 'super_admin' as const, enabled: true, dojoIds: [] },
    { version: fixture.version, role: 'branch_admin' as const, enabled: false, dojoIds: [SUWON] },
  ]) {
    await expectFailure(database, 'FIXTURE_ADMIN', () =>
      management.update(actor, fixture.id, input, NOW),
    )
  }
  return branch
}

/** 프런트엔드 역할이나 이전 세션 조회 결과와 관계없이 SQL에서 현재 행위자 권한을 검사한다. */
async function verifyActorGuards(
  database: D1Database,
  actor: AdminManagementActor,
  branch: ManagedAdmin,
) {
  const management = createAdminManagementStore(database)
  const branchActor = await sessionActor(database, branch.id)
  const requestId = await approvalRequest(database, 'unauthorized')
  const approval = { requestId, role: 'branch_admin' as const, dojoIds: [] }
  for (const untrusted of [
    branchActor,
    { adminId: actor.adminId, credential: branchActor.credential },
  ]) {
    await expectFailure(database, 'FORBIDDEN', () => management.list(untrusted, NOW))
    await expectFailure(database, 'FORBIDDEN', () => management.approve(untrusted, approval, NOW))
    await expectFailure(database, 'FORBIDDEN', () =>
      management.update(
        untrusted,
        branch.id,
        {
          version: branch.version,
          role: 'super_admin',
          enabled: true,
          dojoIds: [],
        },
        NOW,
      ),
    )
  }
  const revoked = await sessionActor(database, actor.adminId)
  const sessions = createAdminSessionStore(database)
  assert.ok(await sessions.read(revoked.credential, NOW))
  await sessions.revoke(revoked.credential, NOW)
  await expectFailure(database, 'FORBIDDEN', () => management.approve(revoked, approval, NOW))
  await expectFailure(database, 'FORBIDDEN', () => management.list(revoked, NOW))
  const expired = await sessions.issue(actor.adminId, EXPIRED_REQUEST_TIME)
  await expectFailure(database, 'FORBIDDEN', () =>
    management.approve(
      {
        adminId: actor.adminId,
        credential: expired.credential,
      },
      approval,
      NOW,
    ),
  )
  await database
    .prepare('UPDATE admins SET disabled_at = ? WHERE id = ?')
    .bind(NOW, actor.adminId)
    .run()
  await expectFailure(database, 'FORBIDDEN', () => management.approve(actor, approval, NOW))
  await database
    .prepare('UPDATE admins SET disabled_at = NULL WHERE id = ?')
    .bind(actor.adminId)
    .run()
}

/** 같은 버전의 경합 수정은 한 건만 저장하고 서로 다른 지점 배정을 섞지 않는다. */
async function verifyVersionConflict(
  database: D1Database,
  actor: AdminManagementActor,
  branch: ManagedAdmin,
) {
  const management = createAdminManagementStore(database)
  const beforeAudits = await database
    .prepare("SELECT count(*) AS count FROM audit_logs WHERE operation = 'admin_updated'")
    .first<{ count: number }>()
  const outcomes = await Promise.allSettled(
    [SUWON, SEONGNAM].map((dojoId) =>
      management.update(
        actor,
        branch.id,
        {
          version: branch.version,
          role: 'branch_admin',
          enabled: true,
          dojoIds: [dojoId],
        },
        NOW,
      ),
    ),
  )
  assert.equal(outcomes.filter((result) => result.status === 'fulfilled').length, 1)
  const rejected = outcomes.find((result) => result.status === 'rejected')
  assert.ok(rejected?.status === 'rejected' && rejected.reason instanceof AuthError)
  assert.equal(rejected.reason.code, 'ADMIN_CONFLICT')
  const saved = await readManagedAdmin(database, actor, branch.id)
  assert.equal(saved.version, branch.version + 1)
  assert.equal(saved.dojoIds.length, 1)
  const afterAudits = await database
    .prepare("SELECT count(*) AS count FROM audit_logs WHERE operation = 'admin_updated'")
    .first<{ count: number }>()
  assert.equal(afterAudits?.count, (beforeAudits?.count ?? 0) + 1)
  await expectFailure(database, 'ADMIN_NOT_FOUND', () =>
    management.update(
      actor,
      'missing-admin',
      {
        version: 1,
        role: 'branch_admin',
        enabled: true,
        dojoIds: [],
      },
      NOW,
    ),
  )
  await expectFailure(database, 'INVALID_DOJO', () =>
    management.update(
      actor,
      saved.id,
      {
        version: saved.version,
        role: 'branch_admin',
        enabled: true,
        dojoIds: ['unknown-dojo'],
      },
      NOW,
    ),
  )
}

/** 자기 강등을 포함한 동시 작업에서도 마지막 활성 총관리자 한 명을 보존한다. */
async function verifyLastSuperAdmin(database: D1Database, actor: AdminManagementActor) {
  const management = createAdminManagementStore(database)
  const original = await readManagedAdmin(database, actor, actor.adminId)
  for (const input of [
    { version: original.version, role: 'branch_admin' as const, enabled: true, dojoIds: [] },
    { version: original.version, role: 'super_admin' as const, enabled: false, dojoIds: [] },
  ]) {
    await expectFailure(database, 'LAST_SUPER_ADMIN', () =>
      management.update(actor, actor.adminId, input, NOW),
    )
  }
  const requestId = await approvalRequest(database, 'other-super-admin')
  const other = await management.approve(
    actor,
    { requestId, role: 'super_admin', dojoIds: [] },
    NOW,
  )
  const otherActor = await sessionActor(database, other.id)
  const attempts = await Promise.allSettled([
    management.update(
      actor,
      actor.adminId,
      { version: original.version, role: 'branch_admin', enabled: true, dojoIds: [SUWON] },
      NOW,
    ),
    management.update(
      otherActor,
      other.id,
      { version: other.version, role: 'branch_admin', enabled: true, dojoIds: [GWANGJU] },
      NOW,
    ),
  ])
  assert.equal(attempts.filter((result) => result.status === 'fulfilled').length, 1)
  const remaining = await database
    .prepare("SELECT id FROM admins WHERE role = 'super_admin' AND disabled_at IS NULL")
    .all<{ id: string }>()
  assert.equal(remaining.results.length, 1)
  const active = remaining.results[0].id === actor.adminId ? actor : otherActor
  const demoted = active.adminId === actor.adminId ? otherActor : actor
  await expectFailure(database, 'FORBIDDEN', () => management.list(demoted, NOW))
  const activeAccount = await readManagedAdmin(database, active, active.adminId)
  await expectFailure(database, 'LAST_SUPER_ADMIN', () =>
    management.update(
      active,
      active.adminId,
      {
        version: activeAccount.version,
        role: 'super_admin',
        enabled: false,
        dojoIds: [],
      },
      NOW,
    ),
  )
  return active
}

/** 지점 회수는 기존 세션에서 보이고 계정 재활성화로 폐기된 세션이 복구되지 않는다. */
async function verifyPermissionRevocation(
  database: D1Database,
  actor: AdminManagementActor,
  branchId: string,
) {
  const management = createAdminManagementStore(database)
  const sessions = createAdminSessionStore(database)
  const first = await sessions.issue(branchId, NOW)
  const second = await sessions.issue(branchId, NOW)
  const current = await readManagedAdmin(database, actor, branchId)
  const revokedPermissions = await management.update(
    actor,
    branchId,
    {
      version: current.version,
      role: 'branch_admin',
      enabled: true,
      dojoIds: [],
    },
    NOW,
  )
  assert.deepEqual((await sessions.read(first.credential, NOW))?.dojos, [])
  const assigned = await management.update(
    actor,
    branchId,
    {
      version: revokedPermissions.version,
      role: 'branch_admin',
      enabled: true,
      dojoIds: [GWANGJU],
    },
    NOW,
  )
  assert.deepEqual(
    (await sessions.read(first.credential, NOW))?.dojos.map((dojo) => dojo.id),
    [GWANGJU],
  )
  const disabled = await management.update(
    actor,
    branchId,
    {
      version: assigned.version,
      role: 'branch_admin',
      enabled: false,
      dojoIds: [GWANGJU],
    },
    NOW,
  )
  assert.equal(await sessions.read(first.credential, NOW), undefined)
  assert.equal(await sessions.read(second.credential, NOW), undefined)
  await management.update(
    actor,
    branchId,
    {
      version: disabled.version,
      role: 'branch_admin',
      enabled: true,
      dojoIds: [GWANGJU],
    },
    NOW,
  )
  assert.equal(await sessions.read(first.credential, NOW), undefined)
  assert.equal(await sessions.read(second.credential, NOW), undefined)
  const fresh = await sessions.issue(branchId, NOW)
  assert.ok(await sessions.read(fresh.credential, NOW))
}

/** 감사·권한·세션 단계별 강제 실패가 전체 transaction을 원복하는지 검증한다. */
async function verifyRollback(database: D1Database, actor: AdminManagementActor, branchId: string) {
  const management = createAdminManagementStore(database)
  const requestId = await approvalRequest(database, 'rollback')
  const beforeApproval = await managementState(database)
  await database
    .prepare(
      `CREATE TRIGGER reject_management_audit BEFORE INSERT ON audit_logs
    WHEN NEW.operation = 'admin_approved' BEGIN SELECT RAISE(ABORT, 'fixture audit failure'); END`,
    )
    .run()
  try {
    await assert.rejects(() =>
      management.approve(actor, { requestId, role: 'branch_admin', dojoIds: [] }, NOW),
    )
    assert.deepEqual(await managementState(database), beforeApproval)
  } finally {
    await database.prepare('DROP TRIGGER reject_management_audit').run()
  }
  const current = await readManagedAdmin(database, actor, branchId)
  for (const trigger of [
    {
      table: 'admin_dojo_permissions',
      event: 'INSERT',
      name: 'reject_management_permission',
      enabled: true,
      dojoIds: [SUWON],
    },
    {
      table: 'admin_sessions',
      event: 'UPDATE',
      name: 'reject_management_revoke',
      enabled: false,
      dojoIds: [GWANGJU],
    },
  ]) {
    const before = await managementState(database)
    await database
      .prepare(
        `CREATE TRIGGER ${trigger.name} BEFORE ${trigger.event} ON ${trigger.table}
      BEGIN SELECT RAISE(ABORT, 'fixture dependent write failure'); END`,
      )
      .run()
    try {
      await assert.rejects(() =>
        management.update(
          actor,
          branchId,
          {
            version: current.version,
            role: 'branch_admin',
            enabled: trigger.enabled,
            dojoIds: trigger.dojoIds,
          },
          NOW,
        ),
      )
      assert.deepEqual(await managementState(database), before)
    } finally {
      await database.prepare(`DROP TRIGGER ${trigger.name}`).run()
    }
  }
}

/** 승인 신청의 페이지 경계와 마지막 페이지를 검증하며 만료·승인 항목은 대기 목록에 넣지 않는다. */
async function verifyPagination(database: D1Database, actor: AdminManagementActor) {
  for (let index = 0; index < 25; index += 1) {
    await approvalRequest(database, `page-${index}`)
  }
  const management = createAdminManagementStore(database)
  const first = await management.list(actor, NOW, 1)
  const second = await management.list(actor, NOW, 2)
  assert.equal(first.requests.length, 20)
  assert.equal(first.hasMore, true)
  assert.ok(second.requests.length > 0 && second.requests.length <= 20)
  assert.equal(second.hasMore, false)
  const requestIds = [...first.requests, ...second.requests].map((request) => request.id)
  assert.equal(new Set(requestIds).size, requestIds.length)
  assert.ok([...first.requests, ...second.requests].every((request) => request.expiresAt > NOW))
  assert.ok(
    [...first.requests, ...second.requests].every(
      (request) => !Object.hasOwn(request, 'googleSub'),
    ),
  )
  assert.equal((await management.list(actor, NOW, 3)).requests.length, 0)
  await expectFailure(database, 'INVALID_INPUT', () => management.list(actor, NOW, 0))
}

/** 승인·수정 batch와 거절 원인 조회까지 실제 statement별 메타데이터에 포함한다. */
async function verifyManagementMetrics(database: D1Database, actor: AdminManagementActor) {
  const requestId = await approvalRequest(database, 'metrics-admin')
  const metrics = createAuthQueryMetrics()
  const management = createAdminManagementStore(database, metrics.observe)
  const approved = await management.approve(
    actor,
    { requestId, role: 'branch_admin', dojoIds: [SUWON] },
    NOW,
  )
  assert.equal(metrics.totals.queries, 6)
  assert.ok(metrics.totals.rowsWritten > 0)
  const writtenBeforeList = metrics.totals.rowsWritten
  await management.list(actor, NOW, 1)
  assert.equal(metrics.totals.queries, 10)
  assert.equal(metrics.totals.rowsWritten, writtenBeforeList)
  await management.update(
    actor,
    approved.id,
    { version: approved.version, role: 'branch_admin', enabled: true, dojoIds: [] },
    NOW,
  )
  assert.equal(metrics.totals.queries, 16)
  const writtenBeforeConflict = metrics.totals.rowsWritten
  await assert.rejects(
    () =>
      management.update(
        actor,
        approved.id,
        { version: approved.version, role: 'branch_admin', enabled: true, dojoIds: [SUWON] },
        NOW,
      ),
    (error: unknown) => error instanceof AuthError && error.code === 'ADMIN_CONFLICT',
  )
  assert.equal(metrics.totals.queries, 23)
  assert.equal(metrics.totals.rowsWritten, writtenBeforeConflict)
  await assert.rejects(
    () => management.approve(actor, { requestId, role: 'branch_admin', dojoIds: [] }, NOW),
    (error: unknown) => error instanceof AuthError && error.code === 'REQUEST_UNAVAILABLE',
  )
  assert.equal(metrics.totals.queries, 30)
  assert.equal(metrics.totals.rowsWritten, writtenBeforeConflict)
  const snapshot = { ...metrics.totals }
  await createAdminManagementStore(database).list(actor, NOW, 1)
  assert.deepEqual(metrics.totals, snapshot)
}

const stateRoot = await mkdtemp(join(tmpdir(), 'bjj-admin-management-check-'))
try {
  await applyMigrations(stateRoot)
  const platform = await getPlatformProxy<{ DB: D1Database }>({
    configPath: WRANGLER_CONFIG,
    environment: 'test',
    envFiles: [ENV_FILE],
    persist: { path: join(stateRoot, 'v3') },
    remoteBindings: false,
  })
  try {
    const database = platform.env.DB
    assert.equal(await seedDatabaseFixtures(database, 'test'), 'seeded')
    const requestId = await approvalRequest(database, 'initial-super-admin')
    const adminId = await bootstrapApprovedAdmin(database, requestId, NOW)
    const actor = await sessionActor(database, adminId)
    const branch = await verifyApprovals(database, actor)
    await verifyActorGuards(database, actor, branch)
    await verifyVersionConflict(database, actor, branch)
    const remainingSuper = await verifyLastSuperAdmin(database, actor)
    await verifyPermissionRevocation(database, remainingSuper, branch.id)
    await verifyRollback(database, remainingSuper, branch.id)
    await verifyPagination(database, remainingSuper)
    await verifyManagementMetrics(database, remainingSuper)
  } finally {
    await platform.dispose()
  }
  console.log(
    '격리 D1 관리자 승인·현재 세션 권한·버전 경합·마지막 총관리자·감사/권한/세션 롤백·즉시 권한 회수·재활성화·목록 페이지 검증 통과.',
  )
} finally {
  await rm(stateRoot, { recursive: true, force: true })
}
