import { describe, expect, it, vi } from 'vitest'
import { sessionCsrf } from './access.ts'
import { AuthError, type AuthEnvironment } from './http.ts'
import { adminManagementResponse, type ManagementDependencies } from './management-router.ts'
import type { AdminManagementDirectory, ManagedAdmin } from './management.ts'
import type { AdminSession } from './sessions.ts'

const ORIGIN = 'https://admin.example.com'
const COLLECTION = '/api/admin/admins'
const SESSION_CREDENTIAL = 's'.repeat(43)
const NOW = new Date('2026-10-05T03:00:00.000Z')
const ENVIRONMENT: AuthEnvironment = {
  APP_ENV: 'production',
  AUTH_ENABLED: 'true',
  GOOGLE_CLIENT_ID: 'fictional-client.apps.googleusercontent.com',
  AUTH_ORIGIN: ORIGIN,
}
const SUPER_SESSION: AdminSession = {
  admin: {
    id: 'fictional-super-admin',
    googleSub: 'private-google-subject-not-for-response',
    email: 'super-admin@example.invalid',
    name: '가상 총관리자',
    role: 'super_admin',
    disabledAt: null,
    version: 1,
  },
  dojos: [{ id: 'rouge-suwon', slug: 'suwon', name: '가상 수원점' }],
  expiresAt: '2026-10-05T11:00:00.000Z',
}
const MANAGED_ADMIN: ManagedAdmin = {
  id: 'fictional-branch-admin',
  email: 'branch-admin@example.invalid',
  name: '가상 지점 관리자',
  role: 'branch_admin',
  enabled: true,
  version: 2,
  dojoIds: ['rouge-suwon'],
}
const APPROVAL_INPUT = {
  requestId: 'fictional-pending-request',
  role: 'branch_admin',
  dojoIds: ['rouge-suwon'],
}
const UPDATE_INPUT = { version: 1, role: 'branch_admin', enabled: true, dojoIds: ['rouge-suwon'] }
const LIST_PAGE: AdminManagementDirectory = {
  admins: [MANAGED_ADMIN],
  requests: [
    {
      id: 'fictional-pending-request',
      email: 'pending@example.invalid',
      name: '가상 승인 대기 관리자',
      requestedAt: '2026-10-05T00:00:00.000Z',
      expiresAt: '2026-10-12T00:00:00.000Z',
    },
  ],
  dojos: SUPER_SESSION.dojos,
}

type SessionStore = NonNullable<ManagementDependencies['sessions']>
type ManagementStore = NonNullable<ManagementDependencies['management']>

function dependenciesFixture() {
  const sessions = {
    issueForSubject: vi.fn(),
    issueAndRead: vi.fn<SessionStore['issueAndRead']>(),
    issue: vi.fn<SessionStore['issue']>(),
    read: vi.fn<SessionStore['read']>().mockResolvedValue(SUPER_SESSION),
    revoke: vi.fn<SessionStore['revoke']>(),
  }
  const management = {
    list: vi.fn<ManagementStore['list']>().mockResolvedValue(LIST_PAGE),
    approve: vi.fn<ManagementStore['approve']>().mockResolvedValue(MANAGED_ADMIN),
    update: vi.fn<ManagementStore['update']>().mockResolvedValue(MANAGED_ADMIN),
  }
  return { sessions, management, now: () => NOW }
}

async function managementRequest(
  method: string,
  path = COLLECTION,
  body?: unknown,
  headerOverrides: HeadersInit = {},
) {
  const headers = new Headers({
    Origin: ORIGIN,
    'X-Bjj-Request': '1',
    'X-CSRF-Token': await sessionCsrf(SESSION_CREDENTIAL),
    Cookie: `__Host-bjj_admin=${SESSION_CREDENTIAL}`,
    'Content-Type': 'application/json',
  })
  new Headers(headerOverrides).forEach((value, name) => headers.set(name, value))
  return new Request(`${ORIGIN}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  })
}

function expectNoManagementCall(dependencies: ReturnType<typeof dependenciesFixture>) {
  expect(dependencies.management.list).not.toHaveBeenCalled()
  expect(dependencies.management.approve).not.toHaveBeenCalled()
  expect(dependencies.management.update).not.toHaveBeenCalled()
}

describe('administrator management route boundaries', () => {
  it.each(['/api/admin/unknown', `${COLLECTION}/`, `${COLLECTION}/id/extra`])(
    'rejects unknown path %s before configuration or database access',
    async (path) => {
      const dependencies = dependenciesFixture()
      const response = await adminManagementResponse(
        new Request(`${ORIGIN}${path}`),
        {},
        dependencies,
      )

      expect(response.status).toBe(404)
      expect(await response.json()).toMatchObject({ code: 'NOT_FOUND' })
      expect(dependencies.sessions.read).not.toHaveBeenCalled()
      expectNoManagementCall(dependencies)
    },
  )

  it.each([
    { method: 'PATCH', path: COLLECTION, allow: 'GET, POST' },
    { method: 'DELETE', path: COLLECTION, allow: 'GET, POST' },
    { method: 'GET', path: `${COLLECTION}/id`, allow: 'PATCH' },
    { method: 'POST', path: `${COLLECTION}/id`, allow: 'PATCH' },
  ])('rejects unsupported $method $path before configuration', async ({ method, path, allow }) => {
    const dependencies = dependenciesFixture()
    const response = await adminManagementResponse(
      new Request(`${ORIGIN}${path}`, { method }),
      {},
      dependencies,
    )

    expect(response.status).toBe(405)
    expect(response.headers.get('Allow')).toBe(allow)
    expect(await response.json()).toMatchObject({ code: 'METHOD_NOT_ALLOWED' })
    expect(dependencies.sessions.read).not.toHaveBeenCalled()
    expectNoManagementCall(dependencies)
  })

  it.each([
    { AUTH_ENABLED: 'false' },
    { GOOGLE_CLIENT_ID: undefined },
    { AUTH_ORIGIN: 'http://localhost' },
  ])('rejects incomplete configuration before reading a session', async (overrides) => {
    const dependencies = dependenciesFixture()
    const response = await adminManagementResponse(
      await managementRequest('GET'),
      { ...ENVIRONMENT, ...overrides },
      dependencies,
    )

    expect(response.status).toBe(503)
    expect(await response.json()).toMatchObject({ code: 'AUTH_NOT_CONFIGURED' })
    expect(dependencies.sessions.read).not.toHaveBeenCalled()
    expectNoManagementCall(dependencies)
  })

  it('requires the configured database or both injected stores', async () => {
    const response = await adminManagementResponse(await managementRequest('GET'), ENVIRONMENT)

    expect(response.status).toBe(503)
    expect(await response.json()).toMatchObject({ code: 'AUTH_NOT_CONFIGURED' })
  })

  it.each(['GET', 'POST', 'PATCH'])(
    'rejects untrusted Origin before reading a session for %s',
    async (method) => {
      const dependencies = dependenciesFixture()
      const path = method === 'PATCH' ? `${COLLECTION}/id` : COLLECTION
      const response = await adminManagementResponse(
        await managementRequest(method, path, undefined, {
          Origin: 'https://attacker.example.com',
        }),
        ENVIRONMENT,
        dependencies,
      )

      expect(response.status).toBe(403)
      expect(await response.json()).toMatchObject({ code: 'INVALID_ORIGIN' })
      expect(dependencies.sessions.read).not.toHaveBeenCalled()
      expectNoManagementCall(dependencies)
    },
  )

  it.each(['POST', 'PATCH'])(
    'requires an Origin for %s even with the correct session and CSRF',
    async (method) => {
      const dependencies = dependenciesFixture()
      const path = method === 'PATCH' ? `${COLLECTION}/id` : COLLECTION
      const request = await managementRequest(method, path, UPDATE_INPUT)
      request.headers.delete('Origin')
      const response = await adminManagementResponse(request, ENVIRONMENT, dependencies)

      expect(response.status).toBe(403)
      expect(dependencies.sessions.read).not.toHaveBeenCalled()
      expectNoManagementCall(dependencies)
    },
  )

  it.each([
    '',
    `__Host-bjj_admin=${SESSION_CREDENTIAL}; __Host-bjj_admin=${SESSION_CREDENTIAL}`,
    '__Host-bjj_admin=malformed',
  ])('rejects missing or ambiguous cookie %s before database access', async (cookie) => {
    const dependencies = dependenciesFixture()
    const response = await adminManagementResponse(
      await managementRequest('GET', COLLECTION, undefined, { Cookie: cookie }),
      ENVIRONMENT,
      dependencies,
    )

    expect(response.status).toBe(401)
    expect(await response.json()).toMatchObject({ code: 'AUTH_REQUIRED' })
    expect(dependencies.sessions.read).not.toHaveBeenCalled()
    expectNoManagementCall(dependencies)
  })

  it('rejects an expired, disabled or revoked session before management access', async () => {
    const dependencies = dependenciesFixture()
    dependencies.sessions.read.mockResolvedValue(undefined)
    const response = await adminManagementResponse(
      await managementRequest('GET'),
      ENVIRONMENT,
      dependencies,
    )

    expect(response.status).toBe(401)
    expect(await response.json()).toMatchObject({ code: 'SESSION_EXPIRED' })
    expectNoManagementCall(dependencies)
  })

  it.each(['GET', 'POST', 'PATCH'])(
    'rejects branch administrators for %s without trusting a role header',
    async (method) => {
      const dependencies = dependenciesFixture()
      dependencies.sessions.read.mockResolvedValue({
        ...SUPER_SESSION,
        admin: { ...SUPER_SESSION.admin, role: 'branch_admin' },
      })
      const path = method === 'PATCH' ? `${COLLECTION}/id` : COLLECTION
      const response = await adminManagementResponse(
        await managementRequest(method, path, undefined, { 'X-Admin-Role': 'super_admin' }),
        ENVIRONMENT,
        dependencies,
      )

      expect(response.status).toBe(403)
      expect(await response.json()).toMatchObject({ code: 'FORBIDDEN' })
      expectNoManagementCall(dependencies)
    },
  )
})

describe('administrator management listing', () => {
  it.each([
    { search: '', page: 1 },
    { search: '?page=2', page: 2 },
    { search: '?page=1000', page: 1000 },
  ])('validates legacy page $page and returns the entire directory', async ({ search }) => {
    const dependencies = dependenciesFixture()
    const response = await adminManagementResponse(
      await managementRequest('GET', `${COLLECTION}${search}`),
      ENVIRONMENT,
      dependencies,
    )

    expect(response.status).toBe(200)
    expect(dependencies.management.list).toHaveBeenCalledExactlyOnceWith(
      { adminId: SUPER_SESSION.admin.id, credential: SESSION_CREDENTIAL },
      NOW.toISOString(),
    )
    expect(await response.json()).toEqual(LIST_PAGE)
    expect(response.headers.get('Cache-Control')).toBe('no-store')
  })

  it.each([
    '?page=0',
    '?page=-1',
    '?page=1.5',
    '?page=01',
    '?page=',
    '?page=1001',
    '?page=1&page=2',
    '?page=1&role=super_admin',
    '?unknown=1',
  ])('rejects invalid paging %s without querying the management store', async (search) => {
    const dependencies = dependenciesFixture()
    const response = await adminManagementResponse(
      await managementRequest('GET', `${COLLECTION}${search}`),
      ENVIRONMENT,
      dependencies,
    )

    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ code: 'INVALID_INPUT' })
    expectNoManagementCall(dependencies)
  })

  it('does not reuse a previous successful super-admin check', async () => {
    const dependencies = dependenciesFixture()
    dependencies.sessions.read.mockResolvedValueOnce(SUPER_SESSION).mockResolvedValueOnce({
      ...SUPER_SESSION,
      admin: { ...SUPER_SESSION.admin, role: 'branch_admin' },
    })
    const first = await adminManagementResponse(
      await managementRequest('GET'),
      ENVIRONMENT,
      dependencies,
    )
    const second = await adminManagementResponse(
      await managementRequest('GET'),
      ENVIRONMENT,
      dependencies,
    )

    expect(first.status).toBe(200)
    expect(second.status).toBe(403)
    expect(dependencies.sessions.read).toHaveBeenCalledTimes(2)
    expect(dependencies.management.list).toHaveBeenCalledOnce()
  })
})

describe('administrator approval and permission mutation', () => {
  it('approves a pending request with the current actor and returns 201', async () => {
    const dependencies = dependenciesFixture()
    const response = await adminManagementResponse(
      await managementRequest('POST', COLLECTION, APPROVAL_INPUT),
      ENVIRONMENT,
      dependencies,
    )

    expect(response.status).toBe(201)
    expect(dependencies.management.approve).toHaveBeenCalledExactlyOnceWith(
      { adminId: SUPER_SESSION.admin.id, credential: SESSION_CREDENTIAL },
      APPROVAL_INPUT,
      NOW.toISOString(),
    )
    expect(await response.json()).toEqual({ admin: MANAGED_ADMIN })
    expect(response.headers.get('Cache-Control')).toBe('no-store')
  })

  it('passes the expected version and explicit account state into an update', async () => {
    const dependencies = dependenciesFixture()
    const input = { ...UPDATE_INPUT, enabled: false }
    const updated = { ...MANAGED_ADMIN, enabled: false, version: input.version + 1 }
    vi.mocked(dependencies.management.update).mockResolvedValueOnce(updated)
    const response = await adminManagementResponse(
      await managementRequest('PATCH', `${COLLECTION}/${MANAGED_ADMIN.id}`, input),
      ENVIRONMENT,
      dependencies,
    )

    expect(response.status).toBe(200)
    expect(dependencies.management.update).toHaveBeenCalledExactlyOnceWith(
      { adminId: SUPER_SESSION.admin.id, credential: SESSION_CREDENTIAL },
      MANAGED_ADMIN.id,
      input,
      NOW.toISOString(),
    )
    expect(await response.json()).toEqual({ admin: updated })
  })

  it.each([
    { role: 'branch_admin', dojoIds: [] },
    { role: 'super_admin', dojoIds: [] },
    { role: 'branch_admin', dojoIds: Array.from({ length: 100 }, (_, index) => `dojo-${index}`) },
  ])('accepts explicit role and assignment boundary $role', async (assignment) => {
    const dependencies = dependenciesFixture()
    const response = await adminManagementResponse(
      await managementRequest('POST', COLLECTION, { ...APPROVAL_INPUT, ...assignment }),
      ENVIRONMENT,
      dependencies,
    )

    expect(response.status).toBe(201)
    expect(dependencies.management.approve).toHaveBeenCalledOnce()
  })

  it.each(['POST', 'PATCH'])(
    'rejects missing CSRF on %s before parsing the body or mutating D1',
    async (method) => {
      const dependencies = dependenciesFixture()
      const path = method === 'PATCH' ? `${COLLECTION}/id` : COLLECTION
      const request = await managementRequest(method, path, undefined)
      request.headers.delete('X-CSRF-Token')
      const response = await adminManagementResponse(request, ENVIRONMENT, dependencies)

      expect(response.status).toBe(403)
      expect(await response.json()).toMatchObject({ code: 'INVALID_CSRF' })
      expectNoManagementCall(dependencies)
    },
  )

  it('rejects a CSRF token derived from another session', async () => {
    const dependencies = dependenciesFixture()
    const response = await adminManagementResponse(
      await managementRequest('POST', COLLECTION, APPROVAL_INPUT, {
        'X-CSRF-Token': await sessionCsrf('t'.repeat(43)),
      }),
      ENVIRONMENT,
      dependencies,
    )

    expect(response.status).toBe(403)
    expect(await response.json()).toMatchObject({ code: 'INVALID_CSRF' })
    expectNoManagementCall(dependencies)
  })

  it.each([
    { label: 'unknown role', changes: { role: 'owner' } },
    { label: 'missing role', changes: { role: undefined } },
    { label: 'non-array assignments', changes: { dojoIds: 'rouge-suwon' } },
    { label: 'missing assignments', changes: { dojoIds: undefined } },
    { label: 'duplicate assignments', changes: { dojoIds: ['rouge-suwon', 'rouge-suwon'] } },
    {
      label: 'excess assignments',
      changes: { dojoIds: Array.from({ length: 101 }, (_, index) => `dojo-${index}`) },
    },
    { label: 'empty assignment', changes: { dojoIds: [''] } },
    { label: 'numeric assignment', changes: { dojoIds: [123] } },
    { label: 'oversized assignment', changes: { dojoIds: ['x'.repeat(101)] } },
    { label: 'whitespace assignment', changes: { dojoIds: [' rouge-suwon '] } },
    { label: 'encoded assignment', changes: { dojoIds: ['dojo%2Fsuwon'] } },
    {
      label: 'super-admin explicit assignments',
      changes: { role: 'super_admin', dojoIds: ['rouge-suwon'] },
    },
  ])('rejects $label for both approval and modification', async ({ changes }) => {
    const dependencies = dependenciesFixture()
    const approval = await adminManagementResponse(
      await managementRequest('POST', COLLECTION, { ...APPROVAL_INPUT, ...changes }),
      ENVIRONMENT,
      dependencies,
    )
    const update = await adminManagementResponse(
      await managementRequest('PATCH', `${COLLECTION}/id`, { ...UPDATE_INPUT, ...changes }),
      ENVIRONMENT,
      dependencies,
    )

    expect(approval.status).toBe(400)
    expect(update.status).toBe(400)
    expect(await approval.json()).toMatchObject({ code: 'INVALID_INPUT' })
    expectNoManagementCall(dependencies)
  })

  it.each([
    { label: 'missing request ID', changes: { requestId: undefined } },
    { label: 'invalid request ID', changes: { requestId: 'request/other' } },
    { label: 'client-supplied Google subject', changes: { googleSub: 'forged-google-account' } },
    { label: 'client-supplied email', changes: { email: 'forged@example.invalid' } },
    { label: 'unsupported enabled field', changes: { enabled: true } },
  ])('rejects $label during approval', async ({ changes }) => {
    const dependencies = dependenciesFixture()
    const response = await adminManagementResponse(
      await managementRequest('POST', COLLECTION, { ...APPROVAL_INPUT, ...changes }),
      ENVIRONMENT,
      dependencies,
    )

    expect(response.status).toBe(400)
    expectNoManagementCall(dependencies)
  })

  it.each([
    { version: undefined },
    { version: 0 },
    { version: -1 },
    { version: 1.5 },
    { version: Number.MAX_SAFE_INTEGER + 1 },
    { version: '1' },
    { enabled: undefined },
    { enabled: 'true' },
    { enabled: 1 },
    { googleSub: 'forged-subject' },
    { requestId: 'unexpected-request' },
  ])('rejects invalid version, enabled state or unexpected update fields %j', async (changes) => {
    const dependencies = dependenciesFixture()
    const response = await adminManagementResponse(
      await managementRequest('PATCH', `${COLLECTION}/id`, { ...UPDATE_INPUT, ...changes }),
      ENVIRONMENT,
      dependencies,
    )

    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ code: 'INVALID_INPUT' })
    expectNoManagementCall(dependencies)
  })

  it.each(['%ZZ', 'id%2Fother', 'id%20other', 'x'.repeat(101)])(
    'rejects malformed target ID %s without decoding it into another route',
    async (target) => {
      const dependencies = dependenciesFixture()
      const response = await adminManagementResponse(
        await managementRequest('PATCH', `${COLLECTION}/${target}`, UPDATE_INPUT),
        ENVIRONMENT,
        dependencies,
      )

      expect(response.status).toBe(400)
      expect(await response.json()).toMatchObject({ code: 'INVALID_INPUT' })
      expectNoManagementCall(dependencies)
    },
  )

  it.each([null, [], 'not-an-object'])('rejects a non-object approval body %j', async (body) => {
    const dependencies = dependenciesFixture()
    const response = await adminManagementResponse(
      await managementRequest('POST', COLLECTION, body),
      ENVIRONMENT,
      dependencies,
    )

    expect(response.status).toBe(400)
    expectNoManagementCall(dependencies)
  })

  it('rejects an oversized body before any mutation', async () => {
    const dependencies = dependenciesFixture()
    const response = await adminManagementResponse(
      await managementRequest('POST', COLLECTION, {
        ...APPROVAL_INPUT,
        requestId: 'x'.repeat(21_000),
      }),
      ENVIRONMENT,
      dependencies,
    )

    expect(response.status).toBe(413)
    expectNoManagementCall(dependencies)
  })
})

describe('administrator management failure handling', () => {
  it.each([
    { code: 'FORBIDDEN', status: 403 },
    { code: 'INVALID_DOJO', status: 400 },
    { code: 'ADMIN_NOT_FOUND', status: 404 },
    { code: 'ADMIN_CONFLICT', status: 409 },
    { code: 'LAST_SUPER_ADMIN', status: 409 },
  ])(
    'preserves a storage-boundary $code decision without reporting success',
    async ({ code, status }) => {
      const dependencies = dependenciesFixture()
      dependencies.management.update.mockRejectedValue(
        new AuthError(code, '저장 시점 조건을 다시 확인해주세요.', status),
      )
      const response = await adminManagementResponse(
        await managementRequest('PATCH', `${COLLECTION}/id`, UPDATE_INPUT),
        ENVIRONMENT,
        dependencies,
      )

      expect(response.status).toBe(status)
      expect(await response.json()).toMatchObject({ code })
      expect(response.headers.get('Cache-Control')).toBe('no-store')
    },
  )

  it.each(['session', 'list', 'approve', 'update'] as const)(
    'hides SQL, credentials and private details on %s failure',
    async (operation) => {
      const dependencies = dependenciesFixture()
      const failure = new Error('SELECT google_sub FROM admins; private-cookie=secret')
      if (operation === 'session') dependencies.sessions.read.mockRejectedValue(failure)
      if (operation !== 'session') dependencies.management[operation].mockRejectedValue(failure)
      const method = operation === 'approve' ? 'POST' : 'GET'
      const request =
        operation === 'update'
          ? await managementRequest('PATCH', `${COLLECTION}/id`, UPDATE_INPUT)
          : await managementRequest(
              method,
              COLLECTION,
              method === 'POST' ? APPROVAL_INPUT : undefined,
            )
      const response = await adminManagementResponse(request, ENVIRONMENT, dependencies)

      expect(response.status).toBe(503)
      expect(await response.json()).toEqual({
        code: 'DATABASE_UNAVAILABLE',
        message: '관리자 계정을 처리하지 못했습니다. 다시 조회한 뒤 확인해주세요.',
      })
      expect(response.headers.get('Set-Cookie')).toBeNull()
    },
  )
})
