import { describe, expect, it, vi } from 'vitest'
import {
  adminSessionResponse,
  assertSessionCsrf,
  requireAdminSession,
  sessionCsrf,
  type AdminSessionStore,
  type CurrentAdminSession,
} from './access.ts'
import { credentialHash, type AuthConfiguration } from './http.ts'

const ORIGIN = 'https://admin.example.com'
const CREDENTIAL = 's'.repeat(43)
const NOW = '2026-10-05T03:00:00.000Z'
const CONFIGURATION: AuthConfiguration = {
  clientId: 'fictional-client.apps.googleusercontent.com',
  origin: ORIGIN,
  secure: true,
}
const ACTIVE_SESSION: CurrentAdminSession = {
  admin: {
    id: 'fictional-approved-admin',
    googleSub: 'fictional-private-google-subject',
    name: '가상 관리자',
    email: 'fictional-admin@example.com',
    role: 'branch_admin',
    disabledAt: null,
    version: 3,
  },
  dojos: [{ id: 'fictional-suwon', slug: 'suwon', name: '가상 수원점' }],
  expiresAt: '2026-10-05T11:00:00.000Z',
}

function fixtureSessions() {
  return {
    issueForSubject: vi.fn(),
    issueAndRead: vi.fn<AdminSessionStore['issueAndRead']>(),
    issue: vi.fn<AdminSessionStore['issue']>().mockResolvedValue({
      credential: CREDENTIAL,
      expiresAt: ACTIVE_SESSION.expiresAt,
    }),
    read: vi.fn<AdminSessionStore['read']>().mockResolvedValue(ACTIVE_SESSION),
    revoke: vi.fn<AdminSessionStore['revoke']>().mockResolvedValue(undefined),
  }
}

describe('current administrator session access', () => {
  it('uses the cookie to read the current D1 identity and ignores client role or branch claims', async () => {
    const sessions = fixtureSessions()
    const request = new Request(`${ORIGIN}/api/admin/me?role=super_admin&dojoId=other-dojo`, {
      headers: { Cookie: `__Host-bjj_admin=${CREDENTIAL}`, 'X-Admin-Role': 'super_admin' },
    })

    await expect(requireAdminSession(request, CONFIGURATION, sessions, NOW)).resolves.toEqual({
      credential: CREDENTIAL,
      session: ACTIVE_SESSION,
    })
    expect(sessions.read).toHaveBeenCalledExactlyOnceWith(CREDENTIAL, NOW)
    expect(sessions.issue).not.toHaveBeenCalled()
  })

  it.each([
    '',
    `bjj_admin=${CREDENTIAL}`,
    `__Host-bjj_admin=${CREDENTIAL}; __Host-bjj_admin=${CREDENTIAL}`,
    `__Host-bjj_admin=${CREDENTIAL}; __Host-bjj_admin=${'t'.repeat(43)}`,
    '__Host-bjj_admin=invalid',
  ])('rejects a missing or ambiguous cookie before reading D1: %s', async (cookie) => {
    const sessions = fixtureSessions()
    const request = new Request(ORIGIN, { headers: { Cookie: cookie } })

    await expect(requireAdminSession(request, CONFIGURATION, sessions, NOW)).rejects.toMatchObject({
      code: 'AUTH_REQUIRED',
      status: 401,
    })
    expect(sessions.read).not.toHaveBeenCalled()
  })

  it('rejects a cookie whose current D1 session is no longer usable', async () => {
    const sessions = fixtureSessions()
    sessions.read.mockResolvedValue(undefined)
    const request = new Request(ORIGIN, { headers: { Cookie: `__Host-bjj_admin=${CREDENTIAL}` } })

    await expect(requireAdminSession(request, CONFIGURATION, sessions, NOW)).rejects.toMatchObject({
      code: 'SESSION_EXPIRED',
      status: 401,
    })
    expect(sessions.issue).not.toHaveBeenCalled()
  })

  it('does not reuse a previous permission snapshot for another request', async () => {
    const sessions = fixtureSessions()
    sessions.read
      .mockResolvedValueOnce(ACTIVE_SESSION)
      .mockResolvedValueOnce({ ...ACTIVE_SESSION, dojos: [] })
    const request = new Request(ORIGIN, { headers: { Cookie: `__Host-bjj_admin=${CREDENTIAL}` } })

    const first = await requireAdminSession(request, CONFIGURATION, sessions, NOW)
    const second = await requireAdminSession(request, CONFIGURATION, sessions, NOW)

    expect(first.session.dojos).toEqual(ACTIVE_SESSION.dojos)
    expect(second.session.dojos).toEqual([])
    expect(sessions.read).toHaveBeenCalledTimes(2)
  })
})

describe('session-bound CSRF protection', () => {
  it('derives a stable value distinct from both the credential and its database hash', async () => {
    const csrf = await sessionCsrf(CREDENTIAL)

    expect(csrf).toMatch(/^[a-f0-9]{64}$/)
    expect(csrf).not.toBe(CREDENTIAL)
    expect(csrf).not.toBe(await credentialHash(CREDENTIAL))
    expect(await sessionCsrf(CREDENTIAL)).toBe(csrf)
    expect(await sessionCsrf('t'.repeat(43))).not.toBe(csrf)
  })

  it('accepts only the current session-derived value', async () => {
    const request = new Request(ORIGIN, {
      headers: { 'X-CSRF-Token': await sessionCsrf(CREDENTIAL) },
    })

    await expect(assertSessionCsrf(request, CREDENTIAL)).resolves.toBeUndefined()
  })

  it.each(['', 'malformed', 'a'.repeat(63), 'a'.repeat(65), 'F'.repeat(64)])(
    'rejects a missing or malformed CSRF header %s',
    async (csrf) => {
      const request = new Request(ORIGIN, { headers: { 'X-CSRF-Token': csrf } })

      await expect(assertSessionCsrf(request, CREDENTIAL)).rejects.toMatchObject({
        code: 'INVALID_CSRF',
        status: 403,
      })
    },
  )

  it('rejects another valid session CSRF value', async () => {
    const request = new Request(ORIGIN, {
      headers: { 'X-CSRF-Token': await sessionCsrf('t'.repeat(43)) },
    })

    await expect(assertSessionCsrf(request, CREDENTIAL)).rejects.toMatchObject({
      code: 'INVALID_CSRF',
      status: 403,
    })
  })
})

describe('public administrator session response', () => {
  it('returns the current profile, branches and CSRF token without Google subject or session secrets', async () => {
    const response = await adminSessionResponse(ACTIVE_SESSION, CREDENTIAL)
    const body: unknown = await response.json()

    expect(response.status).toBe(200)
    expect(response.headers.get('Cache-Control')).toBe('no-store')
    expect(body).toEqual({
      admin: {
        id: ACTIVE_SESSION.admin.id,
        name: ACTIVE_SESSION.admin.name,
        email: ACTIVE_SESSION.admin.email,
        role: 'branch_admin',
        version: 3,
      },
      dojos: ACTIVE_SESSION.dojos,
      expiresAt: ACTIVE_SESSION.expiresAt,
      csrfToken: await sessionCsrf(CREDENTIAL),
    })
    expect(JSON.stringify(body)).not.toContain(ACTIVE_SESSION.admin.googleSub)
    expect(JSON.stringify(body)).not.toContain(CREDENTIAL)
    expect(JSON.stringify(body)).not.toContain(await credentialHash(CREDENTIAL))
    expect(response.headers.get('Set-Cookie')).toBeNull()
  })

  it('preserves both separately issued cookies', async () => {
    const headers = new Headers()
    headers.append('Set-Cookie', '__Host-bjj_login=; Path=/; Max-Age=0; Secure; HttpOnly')
    headers.append('Set-Cookie', `__Host-bjj_admin=${CREDENTIAL}; Path=/; Secure; HttpOnly`)
    const response = await adminSessionResponse(ACTIVE_SESSION, CREDENTIAL, headers)

    expect(response.headers.getSetCookie()).toEqual(headers.getSetCookie())
    expect(response.headers.getSetCookie()).toHaveLength(2)
  })
})
