import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import type { D1Database } from '@cloudflare/workers-types'
import { getPlatformProxy, unstable_dev } from 'wrangler'
import { createAdminSessionStore } from '../workers/auth/sessions.ts'
import { isRecord, randomCredential } from '../workers/auth/http.ts'
import { seedDatabaseFixtures } from './database/fixtures.ts'

const PROJECT_ROOT = fileURLToPath(new URL('../', import.meta.url))
const WRANGLER_ENTRY = join(PROJECT_ROOT, 'node_modules/wrangler/bin/wrangler.js')
const WORKER_ENTRY = join(PROJECT_ROOT, 'workers/admin-auth-measurement.ts')
const ENV_FILE = join(PROJECT_ROOT, '.env.worker.example')
const ORIGIN = 'http://localhost'
const CLIENT_ID = 'synthetic-admin-session-measurement.apps.googleusercontent.com'
const ADMIN_ID = 'synthetic-local-measurement-admin'
const SUPER_ADMIN_ID = 'synthetic-local-measurement-super'
const REQUEST_TIMEOUT_MS = 15_000
const METRIC_HEADERS = ['Queries', 'Rows-Read', 'Rows-Written', 'Sql-Ms'] as const
const runExecutable = promisify(execFile)

type LocalWorker = Awaited<ReturnType<typeof unstable_dev>>
type LocalSetup = { configPath: string; statePath: string }

/** 원격 binding 없이 별도 임시 SQLite 상태에 마이그레이션과 계측 설정을 준비한다. */
async function prepareConfiguration(directory: string): Promise<LocalSetup> {
  const configPath = join(directory, 'wrangler.json')
  const statePath = join(directory, 'state')
  await writeFile(
    configPath,
    JSON.stringify({
      name: 'bjj-admin-measurement-test',
      main: WORKER_ENTRY,
      compatibility_date: '2026-10-05',
      workers_dev: false,
      preview_urls: false,
      vars: {
        APP_ENV: 'test',
        AUTH_MEASUREMENT_ENABLED: 'true',
        AUTH_ENABLED: 'true',
        PREVIEW_ENABLED: 'true',
        GOOGLE_CLIENT_ID: CLIENT_ID,
        AUTH_ORIGIN: ORIGIN,
      },
      d1_databases: [
        {
          binding: 'DB',
          database_name: 'bjj-admin-measurement-test',
          database_id: randomUUID(),
          migrations_dir: join(PROJECT_ROOT, 'migrations'),
          remote: false,
        },
      ],
    }),
  )
  await runExecutable(
    process.execPath,
    [
      WRANGLER_ENTRY,
      'd1',
      'migrations',
      'apply',
      'DB',
      '--config',
      configPath,
      '--env-file',
      ENV_FILE,
      '--local',
      '--persist-to',
      statePath,
    ],
    { cwd: PROJECT_ROOT, timeout: 60_000 },
  )
  return { configPath, statePath }
}

/** 테스트 운영자만 임시 DB를 직접 준비한다. 발급한 세션 원문은 메모리에서만 반환한다. */
async function withDatabase<Result>(
  setup: LocalSetup,
  action: (database: D1Database) => Promise<Result>,
) {
  const platform = await getPlatformProxy<{ DB: D1Database }>({
    configPath: setup.configPath,
    envFiles: [ENV_FILE],
    persist: { path: join(setup.statePath, 'v3') },
    remoteBindings: false,
  })
  try {
    return await action(platform.env.DB)
  } finally {
    await platform.dispose()
  }
}

async function startWorker(setup: LocalSetup, vars: Record<string, string> = {}) {
  return unstable_dev(WORKER_ENTRY, {
    config: setup.configPath,
    envFiles: [ENV_FILE],
    vars,
    local: true,
    ip: '127.0.0.1',
    port: 0,
    inspectorPort: 0,
    persistTo: setup.statePath,
    logLevel: 'error',
    experimental: { disableExperimentalWarning: true, disableDevRegistry: true, watch: false },
  })
}

function runtimeFetch(worker: LocalWorker, path: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers)
  headers.set('X-Bjj-Request', '1')
  return fetch(`http://127.0.0.1:${worker.port}${path}`, {
    ...init,
    headers,
    redirect: 'error',
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  })
}

/** 계측은 숫자만 비교하며 쿠키·응답 본문·인증값을 assertion 출력에 포함하지 않는다. */
function responseMetrics(response: Response, expectedStatus: number, expectedQueries: number) {
  assert.equal(response.status, expectedStatus, '계측 API의 상태가 다릅니다.')
  assert.equal(response.headers.get('Cache-Control'), 'no-store')
  const values = METRIC_HEADERS.map((field) => {
    const raw = response.headers.get(`X-Bjj-D1-${field}`)
    assert(raw !== null && raw.trim() !== '', 'D1 계측 헤더가 없습니다.')
    const value = Number(raw)
    assert(Number.isFinite(value) && value >= 0, 'D1 계측값 형식이 잘못되었습니다.')
    if (field !== 'Sql-Ms') assert(Number.isSafeInteger(value))
    return value
  })
  assert.equal(values[0], expectedQueries, '인증 또는 fixture 가드 쿼리 계측이 누락되었습니다.')
  return { rowsRead: values[1], rowsWritten: values[2] }
}

function unavailableResponse(response: Response) {
  assert.equal(response.status, 503)
  assert.equal(response.headers.get('Cache-Control'), 'no-store')
  for (const field of METRIC_HEADERS) assert.equal(response.headers.get(`X-Bjj-D1-${field}`), null)
}

async function responseObject(response: Response) {
  const body: unknown = await response.json()
  assert(isRecord(body), '계측 응답의 형식이 잘못되었습니다.')
  return body
}

async function prepareSessions(setup: LocalSetup) {
  return withDatabase(setup, async (database) => {
    await seedDatabaseFixtures(database, 'test')
    const now = new Date().toISOString()
    for (const [id, role] of [
      [ADMIN_ID, 'branch_admin'],
      [SUPER_ADMIN_ID, 'super_admin'],
    ]) {
      await database
        .prepare(
          `INSERT INTO admins
           (id, google_sub, role, email, display_name, created_at, updated_at)
           VALUES (?, ?, ?, 'measurement@example.invalid', '가상 계측 관리자', ?, ?)`,
        )
        .bind(id, id, role, now, now)
        .run()
    }
    await database
      .prepare(
        'INSERT INTO admin_dojo_permissions (admin_id, dojo_id, created_at) VALUES (?, ?, ?)',
      )
      .bind(ADMIN_ID, 'rouge-suwon', now)
      .run()
    const sessions = createAdminSessionStore(database)
    const branch = await sessions.issue(ADMIN_ID, now)
    const superAdmin = await sessions.issue(SUPER_ADMIN_ID, now)
    return {
      branchCookie: `bjj_admin=${branch.credential}`,
      superCookie: `bjj_admin=${superAdmin.credential}`,
    }
  })
}

/** Google 검증기를 교체하지 않은 채 challenge 저장·소모와 무효 토큰 거절 비용을 확인한다. */
async function verifyInvalidGoogleToken(worker: LocalWorker) {
  const challengeResponse = await runtimeFetch(worker, '/api/admin/auth/challenge')
  const created = responseMetrics(challengeResponse, 200, 3)
  assert(created.rowsWritten > 0)
  const challenge = await responseObject(challengeResponse)
  assert(typeof challenge.nonce === 'string')
  const loginCookie = challengeResponse.headers
    .getSetCookie()
    .find((cookie) => cookie.startsWith('bjj_login='))
    ?.split(';')[0]
  assert(loginCookie, '로그인 challenge 쿠키가 없습니다.')
  const attempt = () =>
    runtimeFetch(worker, '/api/admin/auth/google', {
      method: 'POST',
      headers: { Origin: ORIGIN, Cookie: loginCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ nonce: challenge.nonce, credential: 'invalid-google-token' }),
    })
  const rejected = await attempt()
  assert(responseMetrics(rejected, 401, 2).rowsWritten > 0)
  assert.equal((await responseObject(rejected)).code, 'INVALID_GOOGLE_TOKEN')
  const replayed = await attempt()
  assert.equal(responseMetrics(replayed, 401, 2).rowsWritten, 0)
  assert.equal((await responseObject(replayed)).code, 'INVALID_LOGIN_CHALLENGE')
}

/** 실제 session/read/management/logout 경로가 가드와 모든 D1 호출을 한 요청 안에서 합산하는지 확인한다. */
async function verifyMeasurementRuntime(worker: LocalWorker, setup: LocalSetup) {
  const { branchCookie, superCookie } = await prepareSessions(setup)
  const read = (path: string, cookie = branchCookie) =>
    runtimeFetch(worker, path, { headers: { Cookie: cookie } })
  const health = await runtimeFetch(worker, '/api/runtime/health')
  assert.equal(responseMetrics(health, 200, 1).rowsWritten, 0)
  assert.equal((await responseObject(health)).synthetic, true)

  const missingSession = await read('/api/admin/me', '')
  assert.equal(responseMetrics(missingSession, 401, 1).rowsWritten, 0)
  const unknownSession = await read('/api/admin/me', `bjj_admin=${randomCredential()}`)
  assert.equal(responseMetrics(unknownSession, 401, 2).rowsWritten, 0)

  const me = await read('/api/admin/me')
  const meMetrics = responseMetrics(me, 200, 2)
  assert(meMetrics.rowsRead > 0 && meMetrics.rowsWritten === 0)
  const account = await responseObject(me)
  assert(typeof account.csrfToken === 'string')

  const snapshot = await read('/api/preview/branches/rouge-suwon')
  assert.equal(responseMetrics(snapshot, 200, 6).rowsWritten, 0)
  const history = await read(
    '/api/preview/branches/rouge-suwon/members/fixture-suwon-active/history',
  )
  assert.equal(responseMetrics(history, 200, 10).rowsWritten, 0)
  const forbidden = await read('/api/preview/branches/rouge-gwangju')
  assert.equal(responseMetrics(forbidden, 403, 2).rowsWritten, 0)
  const managementDenied = await read('/api/admin/admins')
  assert.equal(responseMetrics(managementDenied, 403, 2).rowsWritten, 0)
  const management = await read('/api/admin/admins', superCookie)
  assert.equal(responseMetrics(management, 200, 6).rowsWritten, 0)
  await verifyInvalidGoogleToken(worker)

  const logout = (csrfToken?: string) =>
    runtimeFetch(worker, '/api/admin/auth/logout', {
      method: 'POST',
      headers: { Origin: ORIGIN, Cookie: branchCookie, 'X-CSRF-Token': csrfToken ?? '' },
    })
  const csrfRejected = await logout()
  assert.equal(responseMetrics(csrfRejected, 403, 1).rowsWritten, 0)

  await withDatabase(setup, (database) =>
    database
      .prepare(
        `CREATE TRIGGER reject_measurement_logout BEFORE UPDATE OF revoked_at ON admin_sessions
         BEGIN SELECT RAISE(ABORT, 'synthetic measurement failure'); END`,
      )
      .run(),
  )
  try {
    const failed = await logout(account.csrfToken)
    unavailableResponse(failed)
    assert.equal(failed.headers.getSetCookie().length, 0)
    responseMetrics(await read('/api/admin/me'), 200, 2)
  } finally {
    await withDatabase(setup, (database) =>
      database.prepare('DROP TRIGGER reject_measurement_logout').run(),
    )
  }
  const loggedOut = await logout(account.csrfToken)
  assert(responseMetrics(loggedOut, 204, 2).rowsWritten > 0)
  responseMetrics(await read('/api/admin/me'), 401, 2)

  await withDatabase(setup, (database) =>
    database
      .prepare("UPDATE audit_logs SET operation = 'invalid-fixture' WHERE id = 'fixture-seed-v1'")
      .run(),
  )
  try {
    unavailableResponse(await read('/api/admin/me', superCookie))
    unavailableResponse(await runtimeFetch(worker, '/api/admin/auth/challenge'))
  } finally {
    await withDatabase(setup, (database) =>
      database
        .prepare(
          "UPDATE audit_logs SET operation = 'development_fixture_seed' WHERE id = 'fixture-seed-v1'",
        )
        .run(),
    )
  }
}

const directory = await mkdtemp(join(tmpdir(), 'bjj-admin-measurement-check-'))
try {
  const setup = await prepareConfiguration(directory)
  const worker = await startWorker(setup)
  try {
    await verifyMeasurementRuntime(worker, setup)
  } finally {
    await worker.stop()
  }
  const disabledConfigurations: Record<string, string>[] = [
    { APP_ENV: 'production' },
    { AUTH_MEASUREMENT_ENABLED: 'false' },
    { AUTH_ENABLED: 'false' },
    { PREVIEW_ENABLED: 'false' },
  ]
  for (const vars of disabledConfigurations) {
    const disabled = await startWorker(setup, vars)
    try {
      unavailableResponse(await runtimeFetch(disabled, '/api/runtime/health'))
    } finally {
      await disabled.stop()
    }
  }
  console.log(
    '격리 local workerd·D1에서 가상 세션·지점·관리 조회, challenge·무효 Google 토큰·CSRF·logout 계측과 실패 시 합계 생략 검증 통과. 실제 Google 로그인·원격 CPU 검증은 아닙니다.',
  )
} finally {
  await rm(directory, { recursive: true, force: true })
}
