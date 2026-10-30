import type { D1Database } from '@cloudflare/workers-types'
import { describe, expect, it, vi } from 'vitest'
import { sessionCsrf, type AdminSessionStore } from '../auth/access.ts'
import type { AdminSession } from '../auth/sessions.ts'
import { memberManagementResponse } from '../members/router.ts'
import { productManagementResponse } from '../products/router.ts'
import { readCurrentBusinessInput } from './input.ts'

const ORIGIN = 'https://business.example.test'
const CREDENTIAL = 's'.repeat(43)
const BRANCH_ID = 'rouge-suwon'
const SESSION: AdminSession = {
  admin: {
    id: 'fixture-admin',
    googleSub: 'fixture-subject',
    email: 'admin@example.invalid',
    name: '가상 관리자',
    role: 'branch_admin',
    disabledAt: null,
    version: 1,
  },
  dojos: [{ id: BRANCH_ID, slug: 'suwon', name: '가상 수원점' }],
  expiresAt: '2026-10-05T08:00:00.000Z',
}
const ROUTES = [
  { path: 'products', method: 'POST', respond: productManagementResponse },
  { path: 'products/fixture-product', method: 'PATCH', respond: productManagementResponse },
  { path: 'members/fixture-member/purchases', method: 'POST', respond: memberManagementResponse },
  { path: 'members/fixture-member/refunds', method: 'POST', respond: memberManagementResponse },
]

function boundaryFixture() {
  const database = {
    prepare: vi.fn<D1Database['prepare']>(() => {
      throw new Error('입력 거절 전에 D1에 접근하면 안 됩니다.')
    }),
    batch: vi.fn(async () => {
      throw new Error('입력 거절 전에 D1에 접근하면 안 됩니다.')
    }),
    exec: vi.fn<D1Database['exec']>(),
    dump: vi.fn<D1Database['dump']>(),
    withSession: vi.fn<D1Database['withSession']>(),
  } satisfies D1Database
  const sessions = {
    issueForSubject: vi.fn<AdminSessionStore['issueForSubject']>(),
    issueAndRead: vi.fn<AdminSessionStore['issueAndRead']>(),
    issue: vi.fn<AdminSessionStore['issue']>(),
    read: vi.fn<AdminSessionStore['read']>().mockResolvedValue(SESSION),
    revoke: vi.fn<AdminSessionStore['revoke']>(),
  } satisfies AdminSessionStore
  return {
    database,
    sessions,
    environment: {
      DB: database,
      APP_ENV: 'test',
      AUTH_ENABLED: 'true',
      AUTH_ORIGIN: ORIGIN,
      GOOGLE_CLIENT_ID: 'fixture-client.apps.googleusercontent.com',
    },
    dependencies: { sessions, now: () => new Date('2026-10-05T00:00:00.000Z') },
  }
}

async function businessRequest(
  path: string,
  method: string,
  input: unknown,
  headers: Record<string, string> = {},
) {
  return new Request(`${ORIGIN}/api/admin/dojos/${BRANCH_ID}/${path}`, {
    method,
    headers: {
      Origin: ORIGIN,
      'Content-Type': 'application/json',
      'X-Bjj-Request': '1',
      'X-CSRF-Token': await sessionCsrf(CREDENTIAL),
      Cookie: `__Host-bjj_admin=${CREDENTIAL}`,
      'Idempotency-Key': 'fixture-original-request-key',
      ...headers,
    },
    body: JSON.stringify(input),
  })
}

describe('금전 입력 계약 전환', () => {
  it('금액 없는 결제 수단과 메모는 원래 구매 입력으로 유지한다', async () => {
    const input = { method: 'bank_transfer', note: '가상 결제 메모' }
    const request = await businessRequest('members/fixture-member/purchases', 'POST', input)
    await expect(readCurrentBusinessInput(request)).resolves.toEqual(input)
  })

  it.each(ROUTES)('$method $path는 구 금전 입력을 재저장 없이 422로 거절한다', async (route) => {
    for (const field of ['price', 'amount']) {
      const fixture = boundaryFixture()
      const request = await businessRequest(route.path, route.method, {
        [field]: 'private-obsolete-value',
      })
      const response = await route.respond(request, fixture.environment, fixture.dependencies)
      expect(response.status).toBe(422)
      expect(response.headers.get('Cache-Control')).toBe('no-store')
      const body: unknown = await response.json()
      expect(body).toMatchObject({ code: 'REQUEST_CONTRACT_CHANGED' })
      expect(JSON.stringify(body)).not.toContain('private-obsolete-value')
      expect(fixture.database.prepare).not.toHaveBeenCalled()
      expect(fixture.database.batch).not.toHaveBeenCalled()
      expect(fixture.database.withSession).not.toHaveBeenCalled()
    }
  })

  it.each(ROUTES)('$method $path는 일반 잘못된 입력을 400으로 구분한다', async (route) => {
    const fixture = boundaryFixture()
    const response = await route.respond(
      await businessRequest(route.path, route.method, { unsupported: true }),
      fixture.environment,
      fixture.dependencies,
    )
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ code: 'INVALID_INPUT' })
    expect(fixture.database.prepare).not.toHaveBeenCalled()
  })

  it.each(ROUTES)('$method $path는 CSRF 확인 전에 구 요청 본문을 읽지 않는다', async (route) => {
    const fixture = boundaryFixture()
    const request = await businessRequest(
      route.path,
      route.method,
      { amount: 10 },
      {
        'X-CSRF-Token': '',
      },
    )
    const response = await route.respond(request, fixture.environment, fixture.dependencies)
    expect(response.status).toBe(403)
    expect(await response.json()).toMatchObject({ code: 'INVALID_CSRF' })
    expect(request.bodyUsed).toBe(false)
    expect(fixture.database.prepare).not.toHaveBeenCalled()
  })

  it.each(ROUTES)(
    '$method $path는 현재 지점 권한 확인 전에 구 요청 본문을 읽지 않는다',
    async (route) => {
      const fixture = boundaryFixture()
      fixture.sessions.read.mockResolvedValue({ ...SESSION, dojos: [] })
      const request = await businessRequest(route.path, route.method, { amount: 10 })
      const response = await route.respond(request, fixture.environment, fixture.dependencies)
      expect(response.status).toBe(403)
      expect(await response.json()).toMatchObject({ code: 'FORBIDDEN' })
      expect(request.bodyUsed).toBe(false)
      expect(fixture.database.prepare).not.toHaveBeenCalled()
    },
  )
})
