import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import type { D1Database } from '@cloudflare/workers-types'
import { exportJWK, generateKeyPair, SignJWT } from 'jose'
import { getPlatformProxy, unstable_dev } from 'wrangler'
import {
  ADMIN_RUNTIME_TEST_CLIENT_ID,
  ADMIN_RUNTIME_TEST_KEY_ID,
  ADMIN_RUNTIME_TEST_NOW,
  ADMIN_RUNTIME_TEST_ORIGIN,
} from '../tests/fixtures/admin-runtime-settings.ts'
import { bootstrapApprovedAdmin } from '../workers/auth/accounts.ts'
import type { GoogleIdentity } from '../workers/auth/google.ts'
import { credentialHash, isRecord } from '../workers/auth/http.ts'
import { seedDatabaseFixtures } from './database/fixtures.ts'

const PROJECT_ROOT = fileURLToPath(new URL('../', import.meta.url))
const WRANGLER_ENTRY = join(PROJECT_ROOT, 'node_modules/wrangler/bin/wrangler.js')
const WORKER_ENTRY = join(PROJECT_ROOT, 'tests/fixtures/admin-runtime-worker.ts')
const ENV_FILE = join(PROJECT_ROOT, '.env.worker.example')
const TEST_SUBJECT = 'fictional-local-runtime-administrator'
const TEST_EMAIL = 'runtime-administrator@example.invalid'
const BRANCH_IDENTITY: GoogleIdentity = {
  sub: 'fictional-local-runtime-branch-administrator',
  email: 'runtime-branch-administrator@example.invalid',
  name: '로컬 런타임 지점 관리자',
}
const COOKIE_PATTERN = /^[A-Za-z0-9_-]{43}$/
const LOCAL_REQUEST_TIMEOUT_MS = 15_000
const runExecutable = promisify(execFile)

type LocalWorker = Awaited<ReturnType<typeof unstable_dev>>
type SigningKeys = Awaited<ReturnType<typeof generateKeyPair>>
type ManagementRequest = (method: string, path: string, body?: unknown) => Promise<Response>

/** Wrangler 가상 fetch의 기본 Host 대신 실제 loopback HTTP 소켓으로 요청한다. */
function runtimeFetch(worker: LocalWorker, path: string, init: RequestInit = {}) {
  return fetch(`http://127.0.0.1:${worker.port}${path}`, {
    ...init,
    redirect: 'error',
    signal: AbortSignal.timeout(LOCAL_REQUEST_TIMEOUT_MS),
  })
}

/** 응답을 검사할 때 자격 증명과 응답 원문을 assertion 오류에 포함하지 않는다. */
async function responseObject(response: Response, expectedStatus: number) {
  assert.equal(response.status, expectedStatus, '로컬 관리자 API의 응답 상태가 다릅니다.')
  assert.equal(response.headers.get('Cache-Control'), 'no-store')
  const body: unknown = await response.json()
  assert(isRecord(body), '관리자 API가 JSON 객체를 반환하지 않았습니다.')
  return body
}

/** 실제 HTTP에서 받은 쿠키 중 지정된 한 개만 다음 요청에 전달한다. 원문은 출력하지 않는다. */
function responseCookie(response: Response, name: string) {
  const cookies = response.headers.getSetCookie()
  const matches = cookies.filter((cookie) => cookie.startsWith(`${name}=`))
  assert.equal(matches.length, 1, '필요한 인증 쿠키가 한 개가 아닙니다.')
  const cookie = matches[0].split(';')[0]
  const credential = cookie.slice(name.length + 1)
  assert(COOKIE_PATTERN.test(credential), '인증 쿠키 형식이 올바르지 않습니다.')
  assert(matches[0].includes('HttpOnly') && matches[0].includes('SameSite=Lax'))
  return { cookie, credential }
}

/** Google 발급 토큰을 모방한 로컬 RSA 서명만 만들며 개인 키와 JWT를 저장하지 않는다. */
async function loginAttempt(
  worker: LocalWorker,
  signingKeys: SigningKeys,
  options: { previousCookie?: string; identity?: GoogleIdentity } = {},
) {
  const identity = options.identity ?? {
    sub: TEST_SUBJECT,
    email: TEST_EMAIL,
    name: '로컬 런타임 검증 관리자',
  }
  const challengeResponse = await runtimeFetch(worker, '/api/admin/auth/challenge', {
    headers: { 'X-Bjj-Request': '1' },
  })
  const challenge = await responseObject(challengeResponse, 200)
  assert(typeof challenge.nonce === 'string' && COOKIE_PATTERN.test(challenge.nonce))
  assert.equal(challenge.clientId, ADMIN_RUNTIME_TEST_CLIENT_ID)
  const login = responseCookie(challengeResponse, 'bjj_login')
  const issuedAt = Math.floor(Date.parse(ADMIN_RUNTIME_TEST_NOW) / 1000)
  const credential = await new SignJWT({
    nonce: challenge.nonce,
    email: identity.email,
    email_verified: true,
    name: identity.name,
  })
    .setProtectedHeader({ alg: 'RS256', kid: ADMIN_RUNTIME_TEST_KEY_ID })
    .setIssuer('https://accounts.google.com')
    .setAudience(ADMIN_RUNTIME_TEST_CLIENT_ID)
    .setSubject(identity.sub)
    .setIssuedAt(issuedAt)
    .setExpirationTime(issuedAt + 3600)
    .sign(signingKeys.privateKey)
  const body = JSON.stringify({ credential, nonce: challenge.nonce })
  const cookie = options.previousCookie
    ? `${login.cookie}; ${options.previousCookie}`
    : login.cookie
  const request = () =>
    runtimeFetch(worker, '/api/admin/auth/google', {
      method: 'POST',
      headers: {
        Origin: ADMIN_RUNTIME_TEST_ORIGIN,
        'Content-Type': 'application/json',
        Cookie: cookie,
      },
      body,
    })
  return { response: await request(), replay: request }
}

/** 공개키·고정 가상 설정만 임시 구성에 쓰며 원격 DB·운영 entry를 사용하지 않는다. */
async function prepareRuntimeConfiguration(directory: string, signingKeys: SigningKeys) {
  const publicKey = await exportJWK(signingKeys.publicKey)
  assert(typeof publicKey.n === 'string' && typeof publicKey.e === 'string')
  const configPath = join(directory, 'wrangler.json')
  await writeFile(
    configPath,
    JSON.stringify({
      name: 'bjj-admin-runtime-test',
      main: WORKER_ENTRY,
      compatibility_date: '2026-10-04',
      workers_dev: false,
      preview_urls: false,
      vars: {
        APP_ENV: 'test',
        LOCAL_AUTH_RUNTIME_TEST: 'true',
        LOCAL_AUTH_PUBLIC_MODULUS: publicKey.n,
        LOCAL_AUTH_PUBLIC_EXPONENT: publicKey.e,
      },
      d1_databases: [
        {
          binding: 'DB',
          database_name: 'bjj-admin-runtime-test',
          database_id: randomUUID(),
          migrations_dir: join(PROJECT_ROOT, 'migrations'),
          remote: false,
        },
      ],
    }),
  )
  const statePath = join(directory, 'state')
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

/** 같은 임시 DB를 신뢰된 운영자 역할로 열고 bootstrap과 저장 결과만 확인한다. */
async function withLocalDatabase<Result>(
  configPath: string,
  statePath: string,
  action: (database: D1Database) => Promise<Result>,
) {
  const platform = await getPlatformProxy<{ DB: D1Database }>({
    configPath,
    envFiles: [ENV_FILE],
    persist: { path: join(statePath, 'v3') },
    remoteBindings: false,
  })
  try {
    return await action(platform.env.DB)
  } finally {
    await platform.dispose()
  }
}

/** 같은 세션에서 지점 조회·권한 삭제·재배정·버전 충돌을 실제 HTTP와 현재 D1 권한으로 확인한다. */
async function verifyBranchAccessRuntime(
  worker: LocalWorker,
  managementRequest: ManagementRequest,
  adminId: string,
  branchCookie: string,
  superCookie: string,
) {
  const suwonPath = '/api/preview/branches/rouge-suwon'
  const historyPath = `${suwonPath}/members/fixture-suwon-active/history`
  const read = (path: string, cookie = branchCookie, version?: number) => {
    const headers = new Headers({ Cookie: cookie, 'X-Bjj-Request': '1' })
    if (version !== undefined) headers.set('X-Bjj-Admin-Version', String(version))
    return runtimeFetch(worker, path, { headers })
  }
  assert.equal((await responseObject(await read(suwonPath, ''), 401)).code, 'AUTH_REQUIRED')
  const snapshot = await responseObject(await read(suwonPath, branchCookie, 1), 200)
  assert.equal(snapshot.branchId, 'rouge-suwon')
  assert(Array.isArray(snapshot.members) && snapshot.members.length > 0)
  assert(
    snapshot.members.every(
      (member: unknown) => isRecord(member) && member.branchId === 'rouge-suwon',
    ),
  )
  const history = await responseObject(await read(historyPath), 200)
  assert.equal(history.memberId, 'fixture-suwon-active')
  await responseObject(await read('/api/preview/branches/%72ouge-suwon', branchCookie, 1), 200)
  for (const path of [
    '/api/preview/branches/rouge-gwangju',
    '/api/preview/branches/rouge-gwangju/members/fixture-gwangju-active/history',
    '/api/preview/branches/nonexistent-dojo',
  ]) {
    assert.equal((await responseObject(await read(path), 403)).code, 'FORBIDDEN')
  }
  assert.equal(
    (await responseObject(await read(`${suwonPath}/members/fixture-gwangju-active/history`), 404))
      .code,
    'NOT_FOUND',
  )
  for (const branchId of ['rouge-suwon', 'rouge-gwangju', '10thplanet-seongnam']) {
    const allBranches = await responseObject(
      await read(`/api/preview/branches/${branchId}`, superCookie, 1),
      200,
    )
    assert.equal(allBranches.branchId, branchId)
  }

  const removed = await responseObject(
    await managementRequest('PATCH', `/api/admin/admins/${adminId}`, {
      version: 1,
      role: 'branch_admin',
      enabled: true,
      dojoIds: [],
    }),
    200,
  )
  assert(isRecord(removed.admin) && removed.admin.version === 2)
  for (const path of [suwonPath, historyPath]) {
    assert.equal((await responseObject(await read(path, branchCookie, 1), 403)).code, 'FORBIDDEN')
  }

  const reassigned = await responseObject(
    await managementRequest('PATCH', `/api/admin/admins/${adminId}`, {
      version: 2,
      role: 'branch_admin',
      enabled: true,
      dojoIds: ['rouge-suwon', 'rouge-gwangju'],
    }),
    200,
  )
  assert(isRecord(reassigned.admin) && reassigned.admin.version === 3)
  for (const path of [suwonPath, historyPath]) {
    assert.equal(
      (await responseObject(await read(path, branchCookie, 1), 409)).code,
      'ADMIN_ACCESS_CHANGED',
    )
    await responseObject(await read(path, branchCookie, 3), 200)
  }
  await responseObject(await read('/api/preview/branches/rouge-gwangju', branchCookie, 3), 200)
  assert.equal(
    (
      await responseObject(
        await read('/api/preview/branches/10thplanet-seongnam', branchCookie, 3),
        403,
      )
    ).code,
    'FORBIDDEN',
  )

  const kiosk = await runtimeFetch(worker, `${suwonPath}/kiosk`, {
    method: 'POST',
    body: JSON.stringify({ lastFour: '1001' }),
  })
  assert.equal(kiosk.status, 404)
  assert.equal((await responseObject(kiosk, 404)).code, 'NOT_FOUND')
  return 3
}

/** 총관리자의 실제 쿠키·CSRF로 새 관리자를 승인하고 비활성화 결과가 기존 세션에 반영되는지 확인한다. */
async function verifyManagementRuntime(
  worker: LocalWorker,
  signingKeys: SigningKeys,
  superCookie: string,
  superCsrf: string,
) {
  const pending = await loginAttempt(worker, signingKeys, { identity: BRANCH_IDENTITY })
  const pendingBody = await responseObject(pending.response, 403)
  assert.equal(pendingBody.code, 'ADMIN_APPROVAL_REQUIRED')
  assert(typeof pendingBody.requestId === 'string', '지점 관리자 승인 요청 ID가 없습니다.')
  const managementRequest = (method: string, path: string, body?: unknown, csrf = superCsrf) =>
    runtimeFetch(worker, path, {
      method,
      headers: {
        Origin: ADMIN_RUNTIME_TEST_ORIGIN,
        Cookie: superCookie,
        'X-Bjj-Request': '1',
        'X-CSRF-Token': csrf,
        'Content-Type': 'application/json',
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  const list = await responseObject(await managementRequest('GET', '/api/admin/admins'), 200)
  assert(Array.isArray(list.requests), '관리자 승인 대기 목록이 없습니다.')
  assert(
    list.requests.some(
      (request: unknown) => isRecord(request) && request.id === pendingBody.requestId,
    ),
  )
  assert(
    !JSON.stringify(list).includes(TEST_SUBJECT) &&
      !JSON.stringify(list).includes(BRANCH_IDENTITY.sub),
    '관리자 목록에 Google subject가 노출되었습니다.',
  )
  const approval = {
    requestId: pendingBody.requestId,
    role: 'branch_admin',
    dojoIds: ['rouge-suwon'],
  }
  const rejectedApproval = await responseObject(
    await managementRequest('POST', '/api/admin/admins', approval, ''),
    403,
  )
  assert.equal(rejectedApproval.code, 'INVALID_CSRF')
  const approved = await responseObject(
    await managementRequest('POST', '/api/admin/admins', approval),
    201,
  )
  assert(
    isRecord(approved.admin) && typeof approved.admin.id === 'string',
    '승인한 관리자 정보가 없습니다.',
  )
  assert.equal(approved.admin.role, 'branch_admin')
  assert.equal(approved.admin.enabled, true)
  assert.equal(approved.admin.version, 1)
  assert.deepEqual(approved.admin.dojoIds, ['rouge-suwon'])

  const branchLogin = await loginAttempt(worker, signingKeys, { identity: BRANCH_IDENTITY })
  const branchBody = await responseObject(branchLogin.response, 200)
  const branchSession = responseCookie(branchLogin.response, 'bjj_admin')
  assert(isRecord(branchBody.admin) && branchBody.admin.role === 'branch_admin')
  assert(Array.isArray(branchBody.dojos) && branchBody.dojos.length === 1)
  const branchList = await responseObject(
    await runtimeFetch(worker, '/api/admin/admins', {
      headers: { Cookie: branchSession.cookie, 'X-Bjj-Request': '1' },
    }),
    403,
  )
  assert.equal(branchList.code, 'FORBIDDEN')

  const version = await verifyBranchAccessRuntime(
    worker,
    managementRequest,
    approved.admin.id,
    branchSession.cookie,
    superCookie,
  )

  const disabled = await responseObject(
    await managementRequest('PATCH', `/api/admin/admins/${approved.admin.id}`, {
      version,
      role: 'branch_admin',
      enabled: false,
      dojoIds: ['rouge-suwon'],
    }),
    200,
  )
  assert(
    isRecord(disabled.admin) && disabled.admin.enabled === false && disabled.admin.version === 4,
  )
  const afterDisable = await responseObject(
    await runtimeFetch(worker, '/api/admin/me', {
      headers: { Cookie: branchSession.cookie, 'X-Bjj-Request': '1' },
    }),
    401,
  )
  assert.equal(afterDisable.code, 'SESSION_EXPIRED')
  for (const path of [
    '/api/preview/branches/rouge-suwon',
    '/api/preview/branches/rouge-suwon/members/fixture-suwon-active/history',
  ]) {
    const denied = await responseObject(
      await runtimeFetch(worker, path, {
        headers: { Cookie: branchSession.cookie, 'X-Bjj-Request': '1' },
      }),
      401,
    )
    assert.equal(denied.code, 'SESSION_EXPIRED')
  }
  const disabledLogin = await loginAttempt(worker, signingKeys, { identity: BRANCH_IDENTITY })
  assert.equal((await responseObject(disabledLogin.response, 403)).code, 'ADMIN_DISABLED')
}

/** 실제 workerd와 D1에서 승인·세션·재사용 거절·CSRF 로그아웃 전체 경로를 검증한다. */
async function verifyAuthenticationRuntime(
  worker: LocalWorker,
  signingKeys: SigningKeys,
  configPath: string,
  statePath: string,
) {
  const pending = await loginAttempt(worker, signingKeys)
  const pendingBody = await responseObject(pending.response, 403)
  assert.equal(pendingBody.code, 'ADMIN_APPROVAL_REQUIRED')
  assert(typeof pendingBody.requestId === 'string', '승인 대기 요청 ID가 없습니다.')
  assert.equal(pending.response.headers.getSetCookie().length, 0)
  const replayBody = await responseObject(await pending.replay(), 401)
  assert.equal(replayBody.code, 'INVALID_LOGIN_CHALLENGE')
  const requestId = pendingBody.requestId
  const adminId = await withLocalDatabase(configPath, statePath, async (database) => {
    const before = await database
      .prepare('SELECT count(*) AS count FROM admin_sessions')
      .first<{ count: number }>()
    assert.equal(before?.count, 0, '승인 전에 세션이 발급되었습니다.')
    return bootstrapApprovedAdmin(database, requestId, ADMIN_RUNTIME_TEST_NOW)
  })

  const approved = await loginAttempt(worker, signingKeys)
  const approvedBody = await responseObject(approved.response, 200)
  assert(isRecord(approvedBody.admin), '승인 관리자 정보가 없습니다.')
  assert.equal(approvedBody.admin.id, adminId)
  assert.equal(approvedBody.admin.role, 'super_admin')
  assert(Array.isArray(approvedBody.dojos) && approvedBody.dojos.length === 3)
  assert.equal(approvedBody.expiresAt, '2026-10-05T08:00:00.000Z')
  assert(
    typeof approvedBody.csrfToken === 'string' && /^[a-f0-9]{64}$/.test(approvedBody.csrfToken),
  )
  assert.equal(approved.response.headers.getSetCookie().length, 2)
  const firstSession = responseCookie(approved.response, 'bjj_admin')
  const me = (cookie: string) =>
    runtimeFetch(worker, '/api/admin/me', {
      headers: { Cookie: cookie, 'X-Bjj-Request': '1' },
    })
  const firstMe = await responseObject(await me(firstSession.cookie), 200)
  assert(isRecord(firstMe.admin) && firstMe.admin.id === adminId)
  assert(firstMe.csrfToken === approvedBody.csrfToken, '세션 CSRF 값이 조회마다 바뀝니다.')
  assert(
    !JSON.stringify(firstMe).includes(firstSession.credential),
    '세션 원문이 JSON에 노출되었습니다.',
  )
  assert(!JSON.stringify(firstMe).includes(TEST_SUBJECT), 'Google subject가 JSON에 노출되었습니다.')

  const rotated = await loginAttempt(worker, signingKeys, { previousCookie: firstSession.cookie })
  const rotatedBody = await responseObject(rotated.response, 200)
  assert(typeof rotatedBody.csrfToken === 'string')
  const currentSession = responseCookie(rotated.response, 'bjj_admin')
  assert(
    currentSession.credential !== firstSession.credential,
    '재로그인 시 세션이 교체되지 않았습니다.',
  )
  assert.equal((await responseObject(await me(firstSession.cookie), 401)).code, 'SESSION_EXPIRED')
  const csrf = rotatedBody.csrfToken
  await verifyManagementRuntime(worker, signingKeys, currentSession.cookie, csrf)
  const pendingWithCookie = await loginAttempt(worker, signingKeys, {
    previousCookie: currentSession.cookie,
    identity: {
      sub: 'fictional-pending-during-logout',
      email: 'pending-during-logout@example.invalid',
      name: '로컬 승인 대기 관리자',
    },
  })
  assert.equal(
    (await responseObject(pendingWithCookie.response, 403)).code,
    'ADMIN_APPROVAL_REQUIRED',
  )
  assert.equal(pendingWithCookie.response.headers.getSetCookie().length, 0)
  await responseObject(await me(currentSession.cookie), 200)
  const logout = (csrfToken?: string) =>
    runtimeFetch(worker, '/api/admin/auth/logout', {
      method: 'POST',
      headers: {
        Origin: ADMIN_RUNTIME_TEST_ORIGIN,
        Cookie: currentSession.cookie,
        'X-CSRF-Token': csrfToken ?? '',
      },
    })
  const rejectedLogout = await logout()
  assert.equal((await responseObject(rejectedLogout, 403)).code, 'INVALID_CSRF')
  assert.equal(rejectedLogout.headers.getSetCookie().length, 0)
  await responseObject(await me(currentSession.cookie), 200)

  const loggedOut = await logout(csrf)
  assert.equal(loggedOut.status, 204)
  assert.equal(await loggedOut.text(), '')
  assert.equal(loggedOut.headers.get('Cache-Control'), 'no-store')
  assert(
    loggedOut.headers
      .getSetCookie()
      .some((cookie) => cookie.startsWith('bjj_admin=;') && cookie.includes('Max-Age=0')),
  )
  assert.equal((await responseObject(await me(currentSession.cookie), 401)).code, 'SESSION_EXPIRED')

  await withLocalDatabase(configPath, statePath, async (database) => {
    const records = await database
      .prepare(
        'SELECT credential_hash AS hash, revoked_at AS revokedAt FROM admin_sessions WHERE admin_id = ?',
      )
      .bind(adminId)
      .all<{ hash: string; revokedAt: string | null }>()
    assert.equal(records.results.length, 2)
    const expectedHashes = [
      await credentialHash(firstSession.credential),
      await credentialHash(currentSession.credential),
    ]
    assert(
      records.results.every((record) => expectedHashes.includes(record.hash)),
      'D1 저장 값이 세션 해시와 다릅니다.',
    )
    assert(
      records.results.every((record) => record.revokedAt === ADMIN_RUNTIME_TEST_NOW),
      '이전 세션 또는 로그아웃 세션이 폐기되지 않았습니다.',
    )
  })
}

/** 운영 entry를 로컬 production 설정으로 열어 가상 조회가 인증·seed와 무관하게 닫혀 있음을 확인한다. */
async function verifyProductionPreviewBoundary(configPath: string, statePath: string) {
  const worker = await unstable_dev(join(PROJECT_ROOT, 'workers/index.ts'), {
    config: configPath,
    envFiles: [ENV_FILE],
    vars: { APP_ENV: 'production', PREVIEW_ENABLED: 'true', AUTH_ENABLED: 'true' },
    local: true,
    ip: '127.0.0.1',
    port: 0,
    inspectorPort: 0,
    persistTo: statePath,
    logLevel: 'error',
    experimental: { disableExperimentalWarning: true, disableDevRegistry: true, watch: false },
  })
  try {
    const branch = await responseObject(
      await runtimeFetch(worker, '/api/preview/branches/rouge-suwon', {
        headers: { 'X-Bjj-Request': '1' },
      }),
      503,
    )
    assert.equal(branch.code, 'PREVIEW_NOT_CONFIGURED')
    const kiosk = await responseObject(
      await runtimeFetch(worker, '/api/preview/branches/rouge-suwon/kiosk', {
        method: 'POST',
        body: JSON.stringify({ lastFour: '1001' }),
      }),
      503,
    )
    assert.equal(kiosk.code, 'PREVIEW_NOT_CONFIGURED')
  } finally {
    await worker.stop()
  }
}

const temporaryRoot = await mkdtemp(join(tmpdir(), 'bjj-admin-runtime-check-'))
try {
  const signingKeys = await generateKeyPair('RS256')
  const { configPath, statePath } = await prepareRuntimeConfiguration(temporaryRoot, signingKeys)
  await withLocalDatabase(configPath, statePath, async (database) => {
    assert.equal(await seedDatabaseFixtures(database, 'test'), 'seeded')
  })
  const worker = await unstable_dev(WORKER_ENTRY, {
    config: configPath,
    envFiles: [ENV_FILE],
    local: true,
    ip: '127.0.0.1',
    port: 0,
    inspectorPort: 0,
    persistTo: statePath,
    logLevel: 'error',
    experimental: { disableExperimentalWarning: true, disableDevRegistry: true, watch: false },
  })
  try {
    await verifyAuthenticationRuntime(worker, signingKeys, configPath, statePath)
  } finally {
    await worker.stop()
  }
  await verifyProductionPreviewBoundary(configPath, statePath)
  console.log(
    '격리 local workerd HTTP·D1에서 RSA 서명·세션, 관리자 승인·지점 조회·권한 삭제/재배정·버전 충돌·비활성화 즉시 반영, production 가상 조회 차단 검증 통과. 실제 Google 로그인·원격 CPU 검증은 아닙니다.',
  )
} finally {
  await rm(temporaryRoot, { recursive: true, force: true })
}
