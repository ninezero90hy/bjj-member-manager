import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import type { D1Database } from '@cloudflare/workers-types'
import { getPlatformProxy } from 'wrangler'
import { seedDatabaseFixtures } from './database/fixtures.ts'
import { bootstrapApprovedAdmin, createAdminAccountStore } from '../workers/auth/accounts.ts'
import { createAdminSessionStore } from '../workers/auth/sessions.ts'
import { sessionCsrf } from '../workers/auth/access.ts'
import { AuthError, isRecord } from '../workers/auth/http.ts'
import { createMemberRegistrationStore, type MemberActor } from '../workers/members/registration.ts'
import { memberManagementResponse } from '../workers/members/router.ts'
import { createMemberQueryStore } from '../workers/members/queries.ts'
import { MEMBER_STATES, type MemberSearch } from '../src/domain/memberManagement.ts'

const PROJECT_ROOT = fileURLToPath(new URL('../', import.meta.url))
const CONFIG = join(PROJECT_ROOT, 'wrangler.jsonc')
const ENV_FILE = join(PROJECT_ROOT, '.env.worker.example')
const NOW = '2026-10-07T00:00:00.000Z'
const ORIGIN = 'http://localhost:5173'
const SUWON = 'rouge-suwon'
const GWANGJU = 'rouge-gwangju'
const INPUT = {
  name: '등록 검증 가상 회원',
  phone: '010-1111-5678',
  registeredDate: '2026-10-07',
  note: '검증용 자료',
}
const runExecutable = promisify(execFile)

/** 격리 D1의 회원·감사·멱등 상태를 비교하여 부분 저장과 재시도 중복을 검사한다. */
async function registrationCounts(database: D1Database) {
  const results = await database.batch<{ total: number }>([
    database.prepare('SELECT count(*) AS total FROM members'),
    database.prepare(
      "SELECT count(*) AS total FROM audit_logs WHERE operation = 'member_register'",
    ),
    database.prepare('SELECT count(*) AS total FROM idempotency_requests'),
  ])
  return results.map((result) => result.results[0]?.total)
}

/** 실제 SQL 검색이 현재 회원 상태와 일치하고 검색 문자열·페이지·지점 경계를 지키는지 검사한다. */
async function verifyMemberSearch(database: D1Database, actor: MemberActor, memberId: string) {
  const queries = createMemberQueryStore(database)
  const today = '2026-10-05'
  const criteria: MemberSearch = { q: '', status: 'all', page: 1 }
  await database
    .prepare('UPDATE members SET withdrawn_at = ? WHERE id = ?')
    .bind(NOW, memberId)
    .run()
  const all = await queries.list(actor, SUWON, criteria, today, NOW)
  assert.equal(all.pagination.hasMore, false)
  for (const status of MEMBER_STATES) {
    const filtered = await queries.list(actor, SUWON, { ...criteria, status }, today, NOW)
    assert.deepEqual(
      filtered.members.map((member) => member.id),
      all.members.filter((member) => member.status === status).map((member) => member.id),
    )
  }
  const phone = await queries.list(actor, SUWON, { ...criteria, q: '010-1111' }, today, NOW)
  assert(phone.members.length >= 2)
  assert(phone.members.every((member) => member.phone.includes('0101111')))
  assert.equal(
    (await queries.list(actor, SUWON, { ...criteria, q: "' OR 1=1 --" }, today, NOW)).members
      .length,
    0,
  )
  const registration = createMemberRegistrationStore(database)
  const special = await registration.register(
    actor,
    SUWON,
    { ...INPUT, name: '가상 100%_회원' },
    'member-search-literal-key',
    NOW,
  )
  assert.deepEqual(
    (await queries.list(actor, SUWON, { ...criteria, q: '%_' }, today, NOW)).members.map(
      (member) => member.id,
    ),
    [special.id],
  )
  for (let index = 0; index < 25; index += 1) {
    await registration.register(
      actor,
      SUWON,
      { ...INPUT, name: `페이징 가상 회원 ${String(index).padStart(2, '0')}` },
      `member-search-page-key-${index}`,
      NOW,
    )
  }
  const first = await queries.list(actor, SUWON, { ...criteria, q: '페이징 가상' }, today, NOW)
  const second = await queries.list(
    actor,
    SUWON,
    { ...criteria, q: '페이징 가상', page: 2 },
    today,
    NOW,
  )
  assert.equal(first.members.length, 20)
  assert.equal(first.pagination.hasMore, true)
  assert.equal(second.members.length, 5)
  assert.equal(second.pagination.hasMore, false)
  assert.equal(new Set([...first.members, ...second.members].map((member) => member.id)).size, 25)
  const empty = await queries.list(actor, GWANGJU, { ...criteria, q: '페이징 가상' }, today, NOW)
  assert.equal(empty.members.length, 0)
  const headers = {
    'X-Bjj-Request': '1',
    Cookie: `bjj_admin=${actor.credential}`,
    'X-Bjj-Admin-Version': String(actor.version),
  }
  const environment = {
    APP_ENV: 'test',
    TEST_TODAY: today,
    AUTH_ENABLED: 'true',
    AUTH_ORIGIN: ORIGIN,
    GOOGLE_CLIENT_ID: 'synthetic-local-client',
    DB: database,
  }
  const dependencies = { now: () => new Date(NOW) }
  const valid = await memberManagementResponse(
    new Request(`${ORIGIN}/api/admin/dojos/${SUWON}/members?status=withdrawn`, { headers }),
    environment,
    dependencies,
  )
  assert.equal(valid.status, 200)
  assert.equal(valid.headers.get('Cache-Control'), 'no-store')
  for (const query of ['page=1001', 'status=invalid', 'q=a&q=b']) {
    assert.equal(
      (
        await memberManagementResponse(
          new Request(`${ORIGIN}/api/admin/dojos/${SUWON}/members?${query}`, { headers }),
          environment,
          dependencies,
        )
      ).status,
      400,
    )
  }
}

/** 실제 D1을 사용해 원자성·권한·동시 키 경합과 HTTP 경계의 실패를 확인한다. */
async function verifyRegistration(database: D1Database) {
  await seedDatabaseFixtures(database, 'test')
  const requestId = await createAdminAccountStore(database).requestApproval(
    {
      sub: 'synthetic-member-admin',
      email: 'member-admin@example.invalid',
      name: '가상 회원 관리자',
    },
    NOW,
  )
  const adminId = await bootstrapApprovedAdmin(database, requestId, NOW)
  const issued = await createAdminSessionStore(database).issue(adminId, NOW)
  const actor: MemberActor = { adminId, credential: issued.credential, version: 1 }
  const store = createMemberRegistrationStore(database)
  const original = await store.register(actor, SUWON, INPUT, 'registration-original-key', NOW)
  assert.equal(original.phone, '01011115678')
  const stored = await database
    .prepare('SELECT phone_last4 AS last4 FROM members WHERE id = ?')
    .bind(original.id)
    .first<{ last4: string }>()
  assert.equal(stored?.last4, '5678')
  const beforeRetry = await registrationCounts(database)
  const repeated = await store.register(actor, SUWON, INPUT, 'registration-original-key', NOW)
  assert.deepEqual(repeated, original)
  assert.deepEqual(await registrationCounts(database), beforeRetry)
  const concurrent = await Promise.all(
    Array.from({ length: 5 }, () =>
      store.register(actor, SUWON, INPUT, 'registration-concurrent-key', NOW),
    ),
  )
  assert.equal(new Set(concurrent.map((member) => member.id)).size, 1)
  const family = await store.register(
    actor,
    SUWON,
    { ...INPUT, name: '공유 번호 가상 가족' },
    'registration-family-key',
    NOW,
  )
  assert.notEqual(family.id, original.id)
  assert.equal(family.phone, original.phone)
  const sameLastFour = await store.register(
    actor,
    SUWON,
    { ...INPUT, phone: '010-9999-5678' },
    'registration-last-four-key',
    NOW,
  )
  assert.notEqual(sameLastFour.id, original.id)
  for (const [dojoId, input] of [
    [SUWON, { ...INPUT, note: '다른 입력' }],
    [GWANGJU, INPUT],
  ] as const) {
    const before = await registrationCounts(database)
    await assert.rejects(
      () => store.register(actor, dojoId, input, 'registration-original-key', NOW),
      (error: unknown) => error instanceof AuthError && error.status === 409,
    )
    assert.deepEqual(await registrationCounts(database), before)
  }
  await database
    .prepare(
      `CREATE TRIGGER reject_member_audit BEFORE INSERT ON audit_logs WHEN NEW.operation = 'member_register' BEGIN SELECT RAISE(ABORT, 'synthetic audit failure'); END`,
    )
    .run()
  const beforeFailure = await registrationCounts(database)
  await assert.rejects(() => store.register(actor, SUWON, INPUT, 'registration-rollback-key', NOW))
  assert.deepEqual(await registrationCounts(database), beforeFailure)
  await database.prepare('DROP TRIGGER reject_member_audit').run()
  const configuration = {
    APP_ENV: 'test',
    AUTH_ENABLED: 'true',
    AUTH_ORIGIN: ORIGIN,
    GOOGLE_CLIENT_ID: 'synthetic-local-client',
    DB: database,
  }
  const csrf = await sessionCsrf(actor.credential)
  const apiRequest = (headers: Record<string, string> = {}, body: unknown = INPUT) =>
    new Request(`${ORIGIN}/api/admin/dojos/${SUWON}/members`, {
      method: 'POST',
      headers: {
        Origin: ORIGIN,
        Cookie: `bjj_admin=${actor.credential}`,
        'Content-Type': 'application/json',
        'X-CSRF-Token': csrf,
        'Idempotency-Key': 'registration-http-key',
        ...headers,
      },
      body: JSON.stringify(body),
    })
  const dependencies = { now: () => new Date(NOW) }
  const savedResponse = await memberManagementResponse(apiRequest(), configuration, dependencies)
  assert.equal(savedResponse.status, 201)
  assert.equal(savedResponse.headers.get('Cache-Control'), 'no-store')
  const savedBody: unknown = await savedResponse.json()
  assert(isRecord(savedBody) && isRecord(savedBody.member))
  assert.equal(typeof savedBody.member.id, 'string')
  for (const [headers, status] of [
    [{ Origin: 'https://foreign.example.invalid' }, 403],
    [{ 'X-CSRF-Token': '' }, 403],
    [{ Cookie: '' }, 401],
    [{ 'X-Bjj-Admin-Version': '2' }, 409],
  ] as const) {
    const before = await registrationCounts(database)
    assert.equal(
      (await memberManagementResponse(apiRequest(headers), configuration, dependencies)).status,
      status,
    )
    assert.deepEqual(await registrationCounts(database), before)
  }
  assert.equal(
    (
      await memberManagementResponse(
        apiRequest({}, { ...INPUT, dojoId: GWANGJU }),
        configuration,
        dependencies,
      )
    ).status,
    400,
  )
  const queries = createMemberQueryStore(database)
  assert.equal(
    (await queries.find(actor, SUWON, original.id, INPUT.registeredDate, NOW))?.phone,
    original.phone,
  )
  assert.equal(
    await queries.find(actor, GWANGJU, original.id, INPUT.registeredDate, NOW),
    undefined,
  )
  const detailHeaders = {
    Cookie: `bjj_admin=${actor.credential}`,
    'X-Bjj-Request': '1',
    'X-Bjj-Admin-Version': '1',
  }
  const detail = await memberManagementResponse(
    new Request(`${ORIGIN}/api/admin/dojos/${SUWON}/members/${original.id}`, {
      headers: detailHeaders,
    }),
    configuration,
    dependencies,
  )
  assert.equal(detail.status, 200)
  const detailBody: unknown = await detail.json()
  assert(isRecord(detailBody) && isRecord(detailBody.member))
  assert.equal(detailBody.member.id, original.id)
  assert.equal(
    (
      await memberManagementResponse(
        new Request(`${ORIGIN}/api/admin/dojos/${GWANGJU}/members/${original.id}`, {
          headers: detailHeaders,
        }),
        configuration,
        dependencies,
      )
    ).status,
    404,
  )
  await verifyMemberSearch(database, actor, original.id)
  await database
    .prepare('UPDATE admins SET version = version + 1 WHERE id = ?')
    .bind(actor.adminId)
    .run()
  const beforeRevocation = await registrationCounts(database)
  await assert.rejects(
    () => store.register(actor, SUWON, INPUT, 'registration-revoked-key', NOW),
    (error: unknown) => error instanceof AuthError && error.status === 403,
  )
  assert.deepEqual(await registrationCounts(database), beforeRevocation)
  await database
    .prepare("UPDATE admins SET role = 'branch_admin' WHERE id = ?")
    .bind(actor.adminId)
    .run()
  await database
    .prepare('INSERT INTO admin_dojo_permissions (admin_id, dojo_id, created_at) VALUES (?, ?, ?)')
    .bind(actor.adminId, SUWON, NOW)
    .run()
  const branchActor = { ...actor, version: 2 }
  await store.register(branchActor, SUWON, INPUT, 'registration-branch-key', NOW)
  const beforeForeignBranch = await registrationCounts(database)
  await assert.rejects(
    () => store.register(branchActor, GWANGJU, INPUT, 'registration-foreign-key', NOW),
    (error: unknown) => error instanceof AuthError && error.status === 403,
  )
  const foreignRequest = new Request(`${ORIGIN}/api/admin/dojos/${GWANGJU}/members`, apiRequest())
  assert.equal(
    (await memberManagementResponse(foreignRequest, configuration, dependencies)).status,
    403,
  )
  await assert.rejects(
    () =>
      store.register(
        branchActor,
        SUWON,
        INPUT,
        'registration-expired-key',
        '2026-10-08T00:00:00.000Z',
      ),
    (error: unknown) => error instanceof AuthError && error.status === 403,
  )
  await createAdminSessionStore(database).revoke(actor.credential, NOW)
  await assert.rejects(
    () => store.register(branchActor, SUWON, INPUT, 'registration-session-revoked-key', NOW),
    (error: unknown) => error instanceof AuthError && error.status === 403,
  )
  assert.deepEqual(await registrationCounts(database), beforeForeignBranch)
  return { memberId: original.id, adminId }
}

const stateRoot = await mkdtemp(join(tmpdir(), 'bjj-member-management-check-'))
try {
  await runExecutable(
    process.execPath,
    [
      join(PROJECT_ROOT, 'node_modules/wrangler/bin/wrangler.js'),
      'd1',
      'migrations',
      'apply',
      'DB',
      '--config',
      CONFIG,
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
  const options = {
    configPath: CONFIG,
    environment: 'test',
    envFiles: [ENV_FILE],
    persist: { path: join(stateRoot, 'v3') },
    remoteBindings: false,
  }
  const platform = await getPlatformProxy<{ DB: D1Database }>(options)
  let saved: { memberId: string; adminId: string }
  try {
    saved = await verifyRegistration(platform.env.DB)
  } finally {
    await platform.dispose()
  }
  const reconnected = await getPlatformProxy<{ DB: D1Database }>(options)
  try {
    const member = await reconnected.env.DB.prepare(
      'SELECT id FROM members WHERE id = ? AND dojo_id = ?',
    )
      .bind(saved.memberId, SUWON)
      .first<{ id: string }>()
    assert.equal(member?.id, saved.memberId)
    const renewed = await createAdminSessionStore(reconnected.env.DB).issue(saved.adminId, NOW)
    const profile = await createMemberQueryStore(reconnected.env.DB).find(
      { adminId: saved.adminId, credential: renewed.credential, version: 2 },
      SUWON,
      saved.memberId,
      INPUT.registeredDate,
      NOW,
    )
    assert.equal(profile?.id, saved.memberId)
    assert.equal(profile?.phone, '01011115678')
  } finally {
    await reconnected.dispose()
  }
  console.log(
    '격리 D1 회원 등록·전화번호 중복·멱등 경합·CSRF·권한 버전·감사 롤백·재연결 영구 저장 검증 통과.',
  )
} finally {
  await rm(stateRoot, { recursive: true, force: true })
}
