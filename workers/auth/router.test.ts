import { describe, expect, it, vi } from 'vitest'
import type { AdminAccount, createAdminAccountStore } from './accounts.ts'
import { GoogleVerificationError, type GoogleIdentity } from './google.ts'
import { AuthError, credentialHash, type AuthEnvironment } from './http.ts'
import { adminAuthResponse, type AuthDependencies } from './router.ts'
import { sessionCsrf } from './access.ts'
import type { AdminSession, createAdminSessionStore } from './sessions.ts'

const ORIGIN = 'https://admin.example.com'
const CLIENT_ID = 'fictional-client.apps.googleusercontent.com'
const NOW = new Date('2026-10-05T03:00:00.000Z')
const COOKIE_CREDENTIAL = 'c'.repeat(43)
const SESSION_CREDENTIAL = 's'.repeat(43)
const LOGIN_NONCE = 'n'.repeat(43)
const GOOGLE_CREDENTIAL = 'fictional-google-credential-never-returned'
const PRIVATE_FAILURE = 'private SQL SELECT email FROM admins, token=fictional-secret'
const ENVIRONMENT: AuthEnvironment = {
  APP_ENV: 'production',
  AUTH_ENABLED: 'true',
  GOOGLE_CLIENT_ID: CLIENT_ID,
  AUTH_ORIGIN: ORIGIN,
}
const GOOGLE_IDENTITY: GoogleIdentity = {
  sub: 'fictional-verified-google-sub',
  email: 'fictional-admin@example.com',
  name: '검증된 Google 이름',
}
const ACTIVE_ADMIN: AdminAccount = {
  id: 'fictional-approved-admin',
  googleSub: GOOGLE_IDENTITY.sub,
  email: 'fictional-approved@example.com',
  name: '승인된 관리자',
  role: 'branch_admin',
  disabledAt: null,
  version: 1,
}
const ACTIVE_SESSION: AdminSession = {
  admin: ACTIVE_ADMIN,
  dojos: [{ id: 'fictional-suwon', slug: 'suwon', name: '가상 수원점' }],
  expiresAt: '2026-10-05T11:00:00.000Z',
}

type AccountStore = ReturnType<typeof createAdminAccountStore>
type SessionStore = ReturnType<typeof createAdminSessionStore>

async function authenticationFixture() {
  const accounts = {
    findBySubject: vi.fn<AccountStore['findBySubject']>().mockResolvedValue(ACTIVE_ADMIN),
    requestApproval: vi
      .fn<AccountStore['requestApproval']>()
      .mockResolvedValue('fictional-request-id'),
    createChallenge: vi.fn<AccountStore['createChallenge']>().mockResolvedValue(undefined),
    consumeChallenge: vi
      .fn<AccountStore['consumeChallenge']>()
      .mockResolvedValue(await credentialHash(LOGIN_NONCE)),
  }
  const verifyGoogle = vi
    .fn<NonNullable<AuthDependencies['verifyGoogle']>>()
    .mockResolvedValue(GOOGLE_IDENTITY)
  const sessions = {
    issue: vi.fn<SessionStore['issue']>().mockResolvedValue({
      credential: SESSION_CREDENTIAL,
      expiresAt: ACTIVE_SESSION.expiresAt,
    }),
    issueAndRead: vi.fn<SessionStore['issueAndRead']>(),
    issueForSubject: vi.fn<SessionStore['issueForSubject']>().mockResolvedValue({
      credential: SESSION_CREDENTIAL,
      expiresAt: ACTIVE_SESSION.expiresAt,
      session: ACTIVE_SESSION,
    }),
    read: vi.fn<SessionStore['read']>().mockResolvedValue(ACTIVE_SESSION),
    revoke: vi.fn<SessionStore['revoke']>().mockResolvedValue(undefined),
  }
  return { accounts, sessions, verifyGoogle, now: () => NOW }
}

function loginRequest(
  body: unknown = { credential: GOOGLE_CREDENTIAL, nonce: LOGIN_NONCE },
  additionalHeaders: HeadersInit = {},
) {
  const headers = new Headers({
    Origin: ORIGIN,
    'Content-Type': 'application/json',
    Cookie: `__Host-bjj_login=${COOKIE_CREDENTIAL}`,
  })
  new Headers(additionalHeaders).forEach((value, name) => headers.set(name, value))
  return new Request(`${ORIGIN}/api/admin/auth/google`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  })
}

function expectNoAccountLookup(dependencies: Awaited<ReturnType<typeof authenticationFixture>>) {
  expect(dependencies.verifyGoogle).not.toHaveBeenCalled()
  expect(dependencies.accounts.findBySubject).not.toHaveBeenCalled()
  expect(dependencies.accounts.requestApproval).not.toHaveBeenCalled()
  expect(dependencies.sessions.issueForSubject).not.toHaveBeenCalled()
  expect(dependencies.sessions.issueAndRead).not.toHaveBeenCalled()
  expect(dependencies.sessions.issue).not.toHaveBeenCalled()
  expect(dependencies.sessions.read).not.toHaveBeenCalled()
  expect(dependencies.sessions.revoke).not.toHaveBeenCalled()
}

describe('Google administrator login challenge', () => {
  it('binds a five-minute nonce to a browser cookie and stores only their hashes', async () => {
    const dependencies = await authenticationFixture()
    const request = new Request(`${ORIGIN}/api/admin/auth/challenge`, {
      headers: { 'X-Bjj-Request': '1' },
    })
    const response = await adminAuthResponse(request, ENVIRONMENT, dependencies)
    const body: unknown = await response.json()

    expect(response.status).toBe(200)
    expect(response.headers.get('Cache-Control')).toBe('no-store')
    expect(body).toEqual({
      nonce: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
      clientId: CLIENT_ID,
    })
    const cookie = response.headers.get('Set-Cookie')
    expect(cookie).toMatch(
      /^__Host-bjj_login=[A-Za-z0-9_-]{43}; Path=\/; HttpOnly; SameSite=Lax; Max-Age=300; Secure$/,
    )
    const credential = cookie?.split(';')[0].split('=')[1]
    if (
      typeof body !== 'object' ||
      body === null ||
      !('nonce' in body) ||
      typeof body.nonce !== 'string' ||
      !credential
    ) {
      throw new Error('challenge response is missing required browser values')
    }
    expect(dependencies.accounts.createChallenge).toHaveBeenCalledExactlyOnceWith(
      await credentialHash(credential),
      await credentialHash(body.nonce),
      '2026-10-05T03:05:00.000Z',
      NOW.toISOString(),
    )
    expect(credential).not.toBe(body.nonce)
    expect(JSON.stringify(dependencies.accounts.createChallenge.mock.calls)).not.toContain(
      credential,
    )
    expect(JSON.stringify(dependencies.accounts.createChallenge.mock.calls)).not.toContain(
      body.nonce,
    )
    expectNoAccountLookup(dependencies)
  })

  it.each<HeadersInit>([
    {},
    { Origin: 'https://attacker.example.com', 'X-Bjj-Request': '1' },
    { 'X-Bjj-Request': '1', 'Sec-Fetch-Site': 'cross-site' },
  ])('rejects an untrusted challenge request before creating a DB row: %j', async (headers) => {
    const dependencies = await authenticationFixture()
    const response = await adminAuthResponse(
      new Request(`${ORIGIN}/api/admin/auth/challenge`, { headers }),
      ENVIRONMENT,
      dependencies,
    )

    expect(response.status).toBe(403)
    expect(await response.json()).toMatchObject({ code: 'INVALID_ORIGIN' })
    expect(dependencies.accounts.createChallenge).not.toHaveBeenCalled()
    expectNoAccountLookup(dependencies)
  })

  it('does not leak database details if creating the challenge fails', async () => {
    const dependencies = await authenticationFixture()
    dependencies.accounts.createChallenge.mockRejectedValue(new Error(PRIVATE_FAILURE))
    const response = await adminAuthResponse(
      new Request(`${ORIGIN}/api/admin/auth/challenge`, { headers: { 'X-Bjj-Request': '1' } }),
      ENVIRONMENT,
      dependencies,
    )

    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({
      code: 'DATABASE_UNAVAILABLE',
      message: '관리자 정보를 확인할 수 없습니다. 잠시 후 다시 시도해주세요.',
    })
    expect(response.headers.get('Set-Cookie')).toBeNull()
  })
})

describe('verified Google account approval boundary', () => {
  it('looks up the verified subject, issues a new session and returns its current permissions', async () => {
    const dependencies = await authenticationFixture()
    const response = await adminAuthResponse(
      loginRequest({
        credential: GOOGLE_CREDENTIAL,
        nonce: LOGIN_NONCE,
        sub: 'attacker-supplied-subject',
        role: 'super_admin',
        email: ACTIVE_ADMIN.email,
        clientId: 'attacker-client',
      }),
      ENVIRONMENT,
      dependencies,
    )

    expect(response.status).toBe(200)
    expect(dependencies.accounts.consumeChallenge).toHaveBeenCalledExactlyOnceWith(
      await credentialHash(COOKIE_CREDENTIAL),
      NOW.toISOString(),
    )
    expect(dependencies.verifyGoogle).toHaveBeenCalledExactlyOnceWith(
      GOOGLE_CREDENTIAL,
      CLIENT_ID,
      LOGIN_NONCE,
    )
    expect(dependencies.accounts.findBySubject).not.toHaveBeenCalled()
    expect(dependencies.accounts.requestApproval).not.toHaveBeenCalled()
    expect(dependencies.sessions.issueForSubject).toHaveBeenCalledExactlyOnceWith(
      GOOGLE_IDENTITY.sub,
      NOW.toISOString(),
      undefined,
    )
    // 발급과 현재 권한은 같은 primary batch에서 확인하며 별도 조회를 반복하지 않는다.
    expect(dependencies.sessions.read).not.toHaveBeenCalled()
    expect(dependencies.accounts.consumeChallenge.mock.invocationCallOrder[0]).toBeLessThan(
      dependencies.verifyGoogle.mock.invocationCallOrder[0],
    )
    expect(dependencies.verifyGoogle.mock.invocationCallOrder[0]).toBeLessThan(
      dependencies.sessions.issueForSubject.mock.invocationCallOrder[0],
    )
    expect(await response.json()).toEqual({
      admin: {
        id: ACTIVE_ADMIN.id,
        name: ACTIVE_ADMIN.name,
        email: ACTIVE_ADMIN.email,
        role: 'branch_admin',
        version: 1,
      },
      dojos: ACTIVE_SESSION.dojos,
      expiresAt: ACTIVE_SESSION.expiresAt,
      csrfToken: await sessionCsrf(SESSION_CREDENTIAL),
    })
    expect(response.headers.getSetCookie()).toEqual([
      '__Host-bjj_login=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0; Secure',
      `__Host-bjj_admin=${SESSION_CREDENTIAL}; Path=/; HttpOnly; SameSite=Lax; Max-Age=28800; Secure`,
    ])
    expect(response.headers.get('Cache-Control')).toBe('no-store')
  })

  it('records an unregistered verified subject as pending and returns 403 without granting a role', async () => {
    const dependencies = await authenticationFixture()
    dependencies.sessions.issueForSubject.mockResolvedValue(undefined)
    const response = await adminAuthResponse(loginRequest(), ENVIRONMENT, dependencies)

    expect(response.status).toBe(403)
    expect(dependencies.accounts.requestApproval).toHaveBeenCalledExactlyOnceWith(
      GOOGLE_IDENTITY,
      NOW.toISOString(),
    )
    expect(await response.json()).toEqual({
      code: 'ADMIN_APPROVAL_REQUIRED',
      message: '관리자 등록 신청을 남겼습니다. 총관리자의 승인이 필요합니다.',
      requestId: 'fictional-request-id',
    })
    expect(response.headers.get('Set-Cookie')).toBeNull()
    expect(dependencies.sessions.issueForSubject).toHaveBeenCalledOnce()
  })

  it('rejects a disabled approved administrator without creating another approval request', async () => {
    const dependencies = await authenticationFixture()
    dependencies.sessions.issueForSubject.mockRejectedValue(
      new AuthError('ADMIN_DISABLED', '사용이 중지된 관리자 계정입니다.', 403),
    )
    const response = await adminAuthResponse(loginRequest(), ENVIRONMENT, dependencies)

    expect(response.status).toBe(403)
    expect(await response.json()).toMatchObject({ code: 'ADMIN_DISABLED' })
    expect(dependencies.accounts.requestApproval).not.toHaveBeenCalled()
    expect(response.headers.get('Set-Cookie')).toBeNull()
    expect(dependencies.sessions.issueForSubject).toHaveBeenCalledOnce()
  })

  it('rejects reuse of an already-consumed challenge before repeating Google verification', async () => {
    const dependencies = await authenticationFixture()
    dependencies.accounts.consumeChallenge
      .mockResolvedValueOnce(await credentialHash(LOGIN_NONCE))
      .mockResolvedValueOnce(undefined)
    const firstResponse = await adminAuthResponse(loginRequest(), ENVIRONMENT, dependencies)
    const replayResponse = await adminAuthResponse(loginRequest(), ENVIRONMENT, dependencies)

    expect(firstResponse.status).toBe(200)
    expect(replayResponse.status).toBe(401)
    expect(await replayResponse.json()).toMatchObject({ code: 'INVALID_LOGIN_CHALLENGE' })
    expect(dependencies.verifyGoogle).toHaveBeenCalledOnce()
    expect(dependencies.accounts.findBySubject).not.toHaveBeenCalled()
    expect(dependencies.sessions.issueForSubject).toHaveBeenCalledOnce()
  })

  it.each([
    { code: 'INVALID_GOOGLE_TOKEN', status: 401 },
    { code: 'GOOGLE_UNAVAILABLE', status: 503 },
  ] as const)(
    'maps $code to HTTP $status without querying an account',
    async ({ code, status }) => {
      const dependencies = await authenticationFixture()
      dependencies.verifyGoogle.mockRejectedValue(new GoogleVerificationError(code))
      const response = await adminAuthResponse(loginRequest(), ENVIRONMENT, dependencies)

      expect(response.status).toBe(status)
      expect(await response.json()).toMatchObject({ code })
      expect(dependencies.accounts.findBySubject).not.toHaveBeenCalled()
      expect(dependencies.accounts.requestApproval).not.toHaveBeenCalled()
    },
  )

  it.each(['consumeChallenge', 'requestApproval'] as const)(
    'does not expose SQL, credentials or account details on %s failure',
    async (operation) => {
      const dependencies = await authenticationFixture()
      if (operation === 'requestApproval')
        dependencies.sessions.issueForSubject.mockResolvedValue(undefined)
      dependencies.accounts[operation].mockRejectedValue(new Error(PRIVATE_FAILURE))
      const response = await adminAuthResponse(loginRequest(), ENVIRONMENT, dependencies)

      expect(response.status).toBe(503)
      expect(await response.json()).toEqual({
        code: 'DATABASE_UNAVAILABLE',
        message: '관리자 정보를 확인할 수 없습니다. 잠시 후 다시 시도해주세요.',
      })
      expect(response.headers.get('Cache-Control')).toBe('no-store')
      expect(response.headers.get('Set-Cookie')).toBeNull()
    },
  )
})

describe('administrator login input and configuration guards', () => {
  it('returns an unimplemented route as 404 before inspecting configuration or a database', async () => {
    const dependencies = await authenticationFixture()
    const response = await adminAuthResponse(
      new Request(`${ORIGIN}/api/admin/future-feature`),
      {},
      dependencies,
    )

    expect(response.status).toBe(404)
    expect(await response.json()).toMatchObject({ code: 'NOT_FOUND' })
    expect(dependencies.accounts.consumeChallenge).not.toHaveBeenCalled()
    expectNoAccountLookup(dependencies)
  })

  it.each([
    { path: '/api/admin/auth/config', method: 'POST', allowed: 'GET' },
    { path: '/api/admin/auth/challenge', method: 'POST', allowed: 'GET' },
    { path: '/api/admin/auth/google', method: 'GET', allowed: 'POST' },
  ])(
    'rejects the unsupported method $method for $path before configuration',
    async ({ path, method, allowed }) => {
      const dependencies = await authenticationFixture()
      const response = await adminAuthResponse(
        new Request(`${ORIGIN}${path}`, { method }),
        {},
        dependencies,
      )

      expect(response.status).toBe(405)
      expect(response.headers.get('Allow')).toBe(allowed)
      expect(await response.json()).toMatchObject({ code: 'METHOD_NOT_ALLOWED' })
      expect(dependencies.accounts.consumeChallenge).not.toHaveBeenCalled()
      expectNoAccountLookup(dependencies)
    },
  )

  it.each(['', 'https://attacker.example.com', 'null'])(
    'rejects an absent or untrusted Origin %s before reading a challenge',
    async (origin) => {
      const dependencies = await authenticationFixture()
      const request = loginRequest(undefined, { Origin: origin })
      if (!origin) request.headers.delete('Origin')
      const response = await adminAuthResponse(request, ENVIRONMENT, dependencies)

      expect(response.status).toBe(403)
      expect(await response.json()).toMatchObject({ code: 'INVALID_ORIGIN' })
      expect(dependencies.accounts.consumeChallenge).not.toHaveBeenCalled()
      expectNoAccountLookup(dependencies)
    },
  )

  it.each([
    '',
    `bjj_login=${COOKIE_CREDENTIAL}`,
    `__Host-bjj_login=${COOKIE_CREDENTIAL}; __Host-bjj_login=${COOKIE_CREDENTIAL}`,
    '__Host-bjj_login=malformed',
  ])('rejects a missing or ambiguous browser cookie %s before a DB query', async (cookie) => {
    const dependencies = await authenticationFixture()
    const response = await adminAuthResponse(
      loginRequest(undefined, { Cookie: cookie }),
      ENVIRONMENT,
      dependencies,
    )

    expect(response.status).toBe(401)
    expect(await response.json()).toMatchObject({ code: 'INVALID_LOGIN_CHALLENGE' })
    expect(dependencies.accounts.consumeChallenge).not.toHaveBeenCalled()
    expectNoAccountLookup(dependencies)
  })

  it.each(['missing, expired or previously consumed', 'nonce belongs to another browser'])(
    'rejects a %s challenge before verifying a token',
    async (caseName) => {
      const dependencies = await authenticationFixture()
      const nonceHash =
        caseName === 'nonce belongs to another browser'
          ? await credentialHash('another-nonce')
          : undefined
      dependencies.accounts.consumeChallenge.mockResolvedValue(nonceHash)
      const response = await adminAuthResponse(loginRequest(), ENVIRONMENT, dependencies)

      expect(response.status).toBe(401)
      expect(await response.json()).toMatchObject({ code: 'INVALID_LOGIN_CHALLENGE' })
      expectNoAccountLookup(dependencies)
    },
  )

  it.each([
    null,
    [],
    {},
    { credential: 123, nonce: LOGIN_NONCE },
    { credential: GOOGLE_CREDENTIAL },
    { credential: GOOGLE_CREDENTIAL, nonce: 'short' },
    { credential: GOOGLE_CREDENTIAL, nonce: 123 },
  ])('rejects malformed login input %j before using the challenge', async (body) => {
    const dependencies = await authenticationFixture()
    const response = await adminAuthResponse(loginRequest(body), ENVIRONMENT, dependencies)

    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ code: 'INVALID_INPUT' })
    expect(dependencies.accounts.consumeChallenge).not.toHaveBeenCalled()
    expectNoAccountLookup(dependencies)
  })

  it('rejects an oversized body before using the challenge', async () => {
    const dependencies = await authenticationFixture()
    const response = await adminAuthResponse(
      loginRequest({ credential: 'c'.repeat(21_000), nonce: LOGIN_NONCE }),
      ENVIRONMENT,
      dependencies,
    )

    expect(response.status).toBe(413)
    expect(dependencies.accounts.consumeChallenge).not.toHaveBeenCalled()
    expectNoAccountLookup(dependencies)
  })

  it.each([
    { AUTH_ENABLED: 'false' },
    { GOOGLE_CLIENT_ID: undefined },
    { AUTH_ORIGIN: undefined },
    { AUTH_ORIGIN: 'http://localhost:5173' },
  ])('rejects unusable production configuration before dependencies: %j', async (overrides) => {
    const dependencies = await authenticationFixture()
    const response = await adminAuthResponse(
      loginRequest(),
      { ...ENVIRONMENT, ...overrides },
      dependencies,
    )

    expect(response.status).toBe(503)
    expect(await response.json()).toMatchObject({ code: 'AUTH_NOT_CONFIGURED' })
    expect(dependencies.accounts.consumeChallenge).not.toHaveBeenCalled()
    expectNoAccountLookup(dependencies)
  })

  it('fails closed when no D1 store is configured', async () => {
    const response = await adminAuthResponse(loginRequest(), ENVIRONMENT)

    expect(response.status).toBe(503)
    expect(await response.json()).toMatchObject({ code: 'AUTH_NOT_CONFIGURED' })
  })

  it.each([
    {
      environment: { AUTH_ENABLED: 'false' },
      expected: { enabled: false, configured: false, previewEnabled: false },
    },
    {
      environment: { AUTH_ENABLED: 'true' },
      expected: { enabled: true, configured: false, previewEnabled: false },
    },
    {
      environment: ENVIRONMENT,
      expected: { enabled: true, configured: false, clientId: CLIENT_ID, previewEnabled: false },
    },
    {
      environment: { APP_ENV: 'development', PREVIEW_ENABLED: 'true', AUTH_ENABLED: 'false' },
      expected: { enabled: false, configured: false, previewEnabled: true },
    },
    {
      environment: { APP_ENV: 'test', PREVIEW_ENABLED: 'true', AUTH_ENABLED: 'false' },
      expected: { enabled: false, configured: false, previewEnabled: true },
    },
    {
      environment: { APP_ENV: 'production', PREVIEW_ENABLED: 'true', AUTH_ENABLED: 'false' },
      expected: { enabled: false, configured: false, previewEnabled: false },
    },
    {
      environment: { ...ENVIRONMENT, APP_ENV: 'development', PREVIEW_ENABLED: 'true' },
      expected: { enabled: true, configured: false, clientId: CLIENT_ID, previewEnabled: false },
    },
  ])(
    'exposes only public setup status without touching a database',
    async ({ environment, expected }) => {
      const dependencies = await authenticationFixture()
      const response = await adminAuthResponse(
        new Request(`${ORIGIN}/api/admin/auth/config`),
        environment,
        dependencies,
      )

      expect(response.status).toBe(200)
      expect(await response.json()).toEqual(expected)
      expect(response.headers.get('Cache-Control')).toBe('no-store')
      expect(dependencies.accounts.createChallenge).not.toHaveBeenCalled()
      expect(dependencies.accounts.consumeChallenge).not.toHaveBeenCalled()
      expectNoAccountLookup(dependencies)
    },
  )
})

describe('administrator session issuance and current state', () => {
  it('passes the existing browser session into issuance so it can be replaced atomically', async () => {
    const dependencies = await authenticationFixture()
    const previousCredential = 'p'.repeat(43)
    const response = await adminAuthResponse(
      loginRequest(undefined, {
        Cookie: `__Host-bjj_login=${COOKIE_CREDENTIAL}; __Host-bjj_admin=${previousCredential}`,
      }),
      ENVIRONMENT,
      dependencies,
    )

    expect(response.status).toBe(200)
    expect(dependencies.sessions.issueForSubject).toHaveBeenCalledExactlyOnceWith(
      GOOGLE_IDENTITY.sub,
      NOW.toISOString(),
      previousCredential,
    )
    expect(response.headers.getSetCookie()).toContain(
      `__Host-bjj_admin=${SESSION_CREDENTIAL}; Path=/; HttpOnly; SameSite=Lax; Max-Age=28800; Secure`,
    )
    expect(response.headers.getSetCookie().join(';')).not.toContain(previousCredential)
  })

  it('requires current permissions from the issuance batch before setting a browser credential', async () => {
    const dependencies = await authenticationFixture()
    dependencies.sessions.issueForSubject.mockResolvedValue({
      credential: SESSION_CREDENTIAL,
      expiresAt: ACTIVE_SESSION.expiresAt,
      session: undefined,
    })
    const response = await adminAuthResponse(loginRequest(), ENVIRONMENT, dependencies)

    expect(response.status).toBe(401)
    expect(await response.json()).toMatchObject({ code: 'SESSION_EXPIRED' })
    expect(response.headers.get('Set-Cookie')).toBeNull()
    expect(dependencies.sessions.issueForSubject).toHaveBeenCalledOnce()
    expect(dependencies.sessions.read).not.toHaveBeenCalled()
  })

  it.each(['account lookup statement', 'issuance statement', 'permissions statement'] as const)(
    'does not set a session cookie if %s fails',
    async (operation) => {
      const dependencies = await authenticationFixture()
      // 실제 각 statement 실패와 전체 롤백은 verify-admin-auth.ts의 로컬 D1에서 검증한다.
      dependencies.sessions.issueForSubject.mockRejectedValue(
        new Error(`${PRIVATE_FAILURE}: ${operation}`),
      )
      const response = await adminAuthResponse(loginRequest(), ENVIRONMENT, dependencies)

      expect(response.status).toBe(503)
      expect(await response.json()).toMatchObject({ code: 'DATABASE_UNAVAILABLE' })
      expect(response.headers.get('Set-Cookie')).toBeNull()
    },
  )

  it('reads current account and branch permissions on every me request', async () => {
    const dependencies = await authenticationFixture()
    dependencies.sessions.read.mockResolvedValueOnce(ACTIVE_SESSION).mockResolvedValueOnce({
      ...ACTIVE_SESSION,
      admin: { ...ACTIVE_ADMIN, version: 2 },
      dojos: [],
    })
    const request = () =>
      new Request(`${ORIGIN}/api/admin/me`, {
        headers: { 'X-Bjj-Request': '1', Cookie: `__Host-bjj_admin=${SESSION_CREDENTIAL}` },
      })
    const first = await adminAuthResponse(request(), ENVIRONMENT, dependencies)
    const second = await adminAuthResponse(request(), ENVIRONMENT, dependencies)

    expect(first.status).toBe(200)
    expect(second.status).toBe(200)
    expect(await first.json()).toMatchObject({ admin: { version: 1 }, dojos: ACTIVE_SESSION.dojos })
    expect(await second.json()).toMatchObject({ admin: { version: 2 }, dojos: [] })
    expect(dependencies.sessions.read).toHaveBeenCalledTimes(2)
    expect(dependencies.sessions.read).toHaveBeenNthCalledWith(
      1,
      SESSION_CREDENTIAL,
      NOW.toISOString(),
    )
    expect(dependencies.sessions.read).toHaveBeenNthCalledWith(
      2,
      SESSION_CREDENTIAL,
      NOW.toISOString(),
    )
    expect(second.headers.get('Cache-Control')).toBe('no-store')
    expect(second.headers.get('Set-Cookie')).toBeNull()
    expect(dependencies.sessions.issueForSubject).not.toHaveBeenCalled()
    expect(dependencies.verifyGoogle).not.toHaveBeenCalled()
  })

  it('rejects a session that became disabled, revoked or expired', async () => {
    const dependencies = await authenticationFixture()
    dependencies.sessions.read.mockResolvedValue(undefined)
    const response = await adminAuthResponse(
      new Request(`${ORIGIN}/api/admin/me`, {
        headers: { 'X-Bjj-Request': '1', Cookie: `__Host-bjj_admin=${SESSION_CREDENTIAL}` },
      }),
      ENVIRONMENT,
      dependencies,
    )

    expect(response.status).toBe(401)
    expect(await response.json()).toMatchObject({ code: 'SESSION_EXPIRED' })
    expect(response.headers.get('Set-Cookie')).toBeNull()
  })

  it.each([
    '',
    `bjj_admin=${SESSION_CREDENTIAL}`,
    `__Host-bjj_admin=${SESSION_CREDENTIAL}; __Host-bjj_admin=${SESSION_CREDENTIAL}`,
  ])('rejects an absent or ambiguous session cookie before reading D1: %s', async (cookie) => {
    const dependencies = await authenticationFixture()
    const response = await adminAuthResponse(
      new Request(`${ORIGIN}/api/admin/me`, { headers: { 'X-Bjj-Request': '1', Cookie: cookie } }),
      ENVIRONMENT,
      dependencies,
    )

    expect(response.status).toBe(401)
    expect(await response.json()).toMatchObject({ code: 'AUTH_REQUIRED' })
    expectNoAccountLookup(dependencies)
  })
})

describe('administrator logout', () => {
  it('revokes the current browser credential before clearing its cookie', async () => {
    const dependencies = await authenticationFixture()
    const response = await adminAuthResponse(
      new Request(`${ORIGIN}/api/admin/auth/logout`, {
        method: 'POST',
        headers: {
          Origin: ORIGIN,
          Cookie: `__Host-bjj_admin=${SESSION_CREDENTIAL}`,
          'X-CSRF-Token': await sessionCsrf(SESSION_CREDENTIAL),
        },
      }),
      ENVIRONMENT,
      dependencies,
    )

    expect(response.status).toBe(204)
    expect(await response.text()).toBe('')
    expect(dependencies.sessions.revoke).toHaveBeenCalledExactlyOnceWith(
      SESSION_CREDENTIAL,
      NOW.toISOString(),
    )
    expect(response.headers.get('Set-Cookie')).toBe(
      '__Host-bjj_admin=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0; Secure',
    )
    expect(response.headers.get('Cache-Control')).toBe('no-store')
    expect(dependencies.sessions.read).not.toHaveBeenCalled()
    expect(dependencies.verifyGoogle).not.toHaveBeenCalled()
  })

  it.each(['', 'malformed', 'f'.repeat(64)])(
    'rejects a missing or invalid CSRF token before revoke: %s',
    async (csrf) => {
      const dependencies = await authenticationFixture()
      const response = await adminAuthResponse(
        new Request(`${ORIGIN}/api/admin/auth/logout`, {
          method: 'POST',
          headers: {
            Origin: ORIGIN,
            Cookie: `__Host-bjj_admin=${SESSION_CREDENTIAL}`,
            'X-CSRF-Token': csrf,
          },
        }),
        ENVIRONMENT,
        dependencies,
      )

      expect(response.status).toBe(403)
      expect(await response.json()).toMatchObject({ code: 'INVALID_CSRF' })
      expect(response.headers.get('Set-Cookie')).toBeNull()
      expectNoAccountLookup(dependencies)
    },
  )

  it('rejects a cross-origin logout even when it includes a valid CSRF value', async () => {
    const dependencies = await authenticationFixture()
    const response = await adminAuthResponse(
      new Request(`${ORIGIN}/api/admin/auth/logout`, {
        method: 'POST',
        headers: {
          Origin: 'https://attacker.example.com',
          Cookie: `__Host-bjj_admin=${SESSION_CREDENTIAL}`,
          'X-CSRF-Token': await sessionCsrf(SESSION_CREDENTIAL),
        },
      }),
      ENVIRONMENT,
      dependencies,
    )

    expect(response.status).toBe(403)
    expect(await response.json()).toMatchObject({ code: 'INVALID_ORIGIN' })
    expect(response.headers.get('Set-Cookie')).toBeNull()
    expectNoAccountLookup(dependencies)
  })

  it('keeps the browser cookie and reports failure if revocation cannot be persisted', async () => {
    const dependencies = await authenticationFixture()
    dependencies.sessions.revoke.mockRejectedValue(new Error(PRIVATE_FAILURE))
    const response = await adminAuthResponse(
      new Request(`${ORIGIN}/api/admin/auth/logout`, {
        method: 'POST',
        headers: {
          Origin: ORIGIN,
          Cookie: `__Host-bjj_admin=${SESSION_CREDENTIAL}`,
          'X-CSRF-Token': await sessionCsrf(SESSION_CREDENTIAL),
        },
      }),
      ENVIRONMENT,
      dependencies,
    )

    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({
      code: 'DATABASE_UNAVAILABLE',
      message: '관리자 정보를 확인할 수 없습니다. 잠시 후 다시 시도해주세요.',
    })
    expect(response.headers.get('Set-Cookie')).toBeNull()
  })

  it.each([
    '',
    '__Host-bjj_admin=malformed',
    `__Host-bjj_admin=${SESSION_CREDENTIAL}; __Host-bjj_admin=${SESSION_CREDENTIAL}`,
  ])('treats a missing or invalid session cookie as a logout noop: %s', async (cookie) => {
    const dependencies = await authenticationFixture()
    const response = await adminAuthResponse(
      new Request(`${ORIGIN}/api/admin/auth/logout`, {
        method: 'POST',
        headers: { Origin: ORIGIN, Cookie: cookie },
      }),
      ENVIRONMENT,
      dependencies,
    )

    expect(response.status).toBe(204)
    expectNoAccountLookup(dependencies)
    expect(response.headers.get('Set-Cookie')).toContain('__Host-bjj_admin=;')
  })
})
