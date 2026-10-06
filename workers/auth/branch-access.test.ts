import { describe, expect, it, vi } from 'vitest'
import { requireAdminBranchAccess } from './branch-access.ts'
import { AuthError, type AuthEnvironment } from './http.ts'
import type { AdminSessionStore } from './access.ts'
import type { AdminSession } from './sessions.ts'
import { previewResponse, type PreviewReader } from '../preview.ts'
import worker from '../index.ts'

const ORIGIN = 'https://branch.example.test'
const BRANCH_ID = 'rouge-suwon'
const CREDENTIAL = 's'.repeat(43)
const NOW = new Date('2026-10-05T00:00:00.000Z')
const ENVIRONMENT: AuthEnvironment = {
  APP_ENV: 'test',
  AUTH_ENABLED: 'true',
  AUTH_ORIGIN: ORIGIN,
  GOOGLE_CLIENT_ID: 'fixture-client.apps.googleusercontent.com',
}
const PREVIEW_ENVIRONMENT = {
  APP_ENV: 'test',
  PREVIEW_ENABLED: 'true',
  TEST_TODAY: '2026-10-05',
  AUTH_ENABLED: 'true',
}
const SESSION: AdminSession = {
  admin: {
    id: 'fixture-branch-admin',
    googleSub: 'private-google-subject',
    email: 'branch@example.invalid',
    name: '가상 지점 관리자',
    role: 'branch_admin',
    disabledAt: null,
    version: 3,
  },
  dojos: [{ id: BRANCH_ID, slug: 'suwon', name: '수원' }],
  expiresAt: '2026-10-05T08:00:00.000Z',
}

function request(
  path = `/api/preview/branches/${BRANCH_ID}`,
  headers: Record<string, string> = {},
) {
  return new Request(`${ORIGIN}${path}`, {
    headers: {
      'X-Bjj-Request': '1',
      Cookie: `__Host-bjj_admin=${CREDENTIAL}`,
      ...headers,
    },
  })
}

function fixtureSessions() {
  return {
    issueForSubject: vi.fn(),
    issueAndRead: vi.fn<AdminSessionStore['issueAndRead']>(),
    issue: vi.fn<AdminSessionStore['issue']>(),
    read: vi.fn<AdminSessionStore['read']>().mockResolvedValue(SESSION),
    revoke: vi.fn<AdminSessionStore['revoke']>(),
  }
}

function fixtureReader() {
  return {
    context: vi.fn<PreviewReader['context']>().mockResolvedValue({
      referenceDate: '2026-10-05',
      branchExists: true,
    }),
    members: vi.fn<PreviewReader['members']>().mockResolvedValue([]),
    products: vi.fn<PreviewReader['products']>().mockResolvedValue([]),
    kioskMembers: vi.fn<PreviewReader['kioskMembers']>().mockResolvedValue([]),
    history: vi.fn<PreviewReader['history']>().mockResolvedValue({
      branchId: BRANCH_ID,
      memberId: 'fixture-member',
      periods: [],
      purchases: [],
      payments: [],
      refunds: [],
      pauses: [],
      changes: [],
      pagination: { page: 1, pageSize: 20, hasMore: false },
    }),
  }
}

function expectNoMemberQuery(reader: ReturnType<typeof fixtureReader>) {
  expect(reader.context).not.toHaveBeenCalled()
  expect(reader.members).not.toHaveBeenCalled()
  expect(reader.products).not.toHaveBeenCalled()
  expect(reader.history).not.toHaveBeenCalled()
  expect(reader.kioskMembers).not.toHaveBeenCalled()
}

describe('현재 관리자 지점 권한', () => {
  it.each([undefined, '3'])('권한 있는 지점과 현재 버전 %s를 허용한다', async (version) => {
    const sessions = fixtureSessions()
    const headers: Record<string, string> = {}
    if (version !== undefined) headers['X-Bjj-Admin-Version'] = version
    await expect(
      requireAdminBranchAccess(request(undefined, headers), ENVIRONMENT, BRANCH_ID, {
        sessions,
        now: () => NOW,
      }),
    ).resolves.toBeUndefined()
    expect(sessions.read).toHaveBeenCalledExactlyOnceWith(CREDENTIAL, NOW.toISOString())
    expect(sessions.issue).not.toHaveBeenCalled()
  })

  it('다른 지점과 클라이언트의 역할 주장을 거절한다', async () => {
    const sessions = fixtureSessions()
    await expect(
      requireAdminBranchAccess(
        request(undefined, { 'X-Admin-Role': 'super_admin' }),
        ENVIRONMENT,
        'other-dojo',
        {
          sessions,
          now: () => NOW,
        },
      ),
    ).rejects.toMatchObject({ code: 'FORBIDDEN', status: 403 })
  })

  it('권한 회수 후 같은 쿠키의 새 요청을 거절한다', async () => {
    const sessions = fixtureSessions()
    sessions.read.mockResolvedValueOnce(SESSION).mockResolvedValueOnce({ ...SESSION, dojos: [] })
    const dependencies = { sessions, now: () => NOW }
    await requireAdminBranchAccess(request(), ENVIRONMENT, BRANCH_ID, dependencies)
    await expect(
      requireAdminBranchAccess(request(), ENVIRONMENT, BRANCH_ID, dependencies),
    ).rejects.toMatchObject({ code: 'FORBIDDEN', status: 403 })
    expect(sessions.read).toHaveBeenCalledTimes(2)
  })

  it('허용 지점은 유지돼도 화면의 이전 권한 버전에는 재확인을 요구한다', async () => {
    const sessions = fixtureSessions()
    await expect(
      requireAdminBranchAccess(
        request(undefined, { 'X-Bjj-Admin-Version': '2' }),
        ENVIRONMENT,
        BRANCH_ID,
        {
          sessions,
          now: () => NOW,
        },
      ),
    ).rejects.toMatchObject({ code: 'ADMIN_ACCESS_CHANGED', status: 409 })
  })

  it.each(['', '0', '-1', '01', '1.5', '1e0', '3, 3', '9007199254740992'])(
    '유효하지 않은 권한 버전 %j를 거절한다',
    async (version) => {
      await expect(
        requireAdminBranchAccess(
          request(undefined, { 'X-Bjj-Admin-Version': version }),
          ENVIRONMENT,
          BRANCH_ID,
          {
            sessions: fixtureSessions(),
            now: () => NOW,
          },
        ),
      ).rejects.toMatchObject({ code: 'INVALID_INPUT', status: 400 })
    },
  )

  it('미허용 지점은 권한 버전보다 먼저 거절한다', async () => {
    await expect(
      requireAdminBranchAccess(
        request(undefined, { 'X-Bjj-Admin-Version': 'invalid' }),
        ENVIRONMENT,
        'other-dojo',
        {
          sessions: fixtureSessions(),
          now: () => NOW,
        },
      ),
    ).rejects.toMatchObject({ code: 'FORBIDDEN', status: 403 })
  })

  it('쿠키 누락과 교차 출처는 D1 세션을 읽기 전에 거절한다', async () => {
    const sessions = fixtureSessions()
    await expect(
      requireAdminBranchAccess(request(undefined, { Cookie: '' }), ENVIRONMENT, BRANCH_ID, {
        sessions,
      }),
    ).rejects.toMatchObject({ code: 'AUTH_REQUIRED', status: 401 })
    await expect(
      requireAdminBranchAccess(
        request(undefined, { Origin: 'https://other.example.test' }),
        ENVIRONMENT,
        BRANCH_ID,
        { sessions },
      ),
    ).rejects.toMatchObject({ code: 'INVALID_ORIGIN', status: 403 })
    expect(sessions.read).not.toHaveBeenCalled()
  })

  it('폐기·만료·비활성 세션을 거절하며 DB 장애는 호출 경계로 전달한다', async () => {
    const sessions = fixtureSessions()
    sessions.read.mockResolvedValueOnce(undefined)
    await expect(
      requireAdminBranchAccess(request(), ENVIRONMENT, BRANCH_ID, { sessions }),
    ).rejects.toMatchObject({ code: 'SESSION_EXPIRED', status: 401 })
    sessions.read.mockRejectedValueOnce(new Error('private database detail'))
    await expect(
      requireAdminBranchAccess(request(), ENVIRONMENT, BRANCH_ID, { sessions }),
    ).rejects.toThrow('private database detail')
  })

  it('인증 설정이나 DB 누락을 닫힌 상태로 처리한다', async () => {
    await expect(
      requireAdminBranchAccess(request(), { ...ENVIRONMENT, AUTH_ENABLED: 'false' }, BRANCH_ID, {
        sessions: fixtureSessions(),
      }),
    ).rejects.toMatchObject({ code: 'AUTH_NOT_CONFIGURED', status: 503 })
    await expect(requireAdminBranchAccess(request(), ENVIRONMENT, BRANCH_ID)).rejects.toMatchObject(
      { code: 'AUTH_NOT_CONFIGURED', status: 503 },
    )
  })
})

describe('가상 회원 조회의 인증 경계', () => {
  it('인증이 켜졌는데 권한 검사기가 없으면 가상 표식도 조회하지 않는다', async () => {
    const reader = fixtureReader()
    const response = await previewResponse(request(), PREVIEW_ENVIRONMENT, reader)
    expect(response.status).toBe(503)
    expect(await response.json()).toMatchObject({ code: 'AUTH_NOT_CONFIGURED' })
    expectNoMemberQuery(reader)
  })

  it.each([
    { status: 401, code: 'AUTH_REQUIRED' },
    { status: 403, code: 'FORBIDDEN' },
    { status: 409, code: 'ADMIN_ACCESS_CHANGED' },
  ])('$code 응답을 유지하고 회원 자료를 읽지 않는다', async ({ status, code }) => {
    const reader = fixtureReader()
    const authorize = vi.fn(async () => {
      throw new AuthError(code, '현재 권한을 확인해주세요.', status)
    })
    const response = await previewResponse(request(), PREVIEW_ENVIRONMENT, reader, authorize)
    expect(response.status).toBe(status)
    expect(await response.json()).toMatchObject({ code })
    expect(response.headers.get('Cache-Control')).toBe('no-store')
    expectNoMemberQuery(reader)
  })

  it.each(['', '/members/fixture-member/history'])(
    '회원 조회 %s는 권한 검사 후 표식과 자료를 읽는다',
    async (suffix) => {
      const reader = fixtureReader()
      const authorize = vi.fn(async () => undefined)
      const response = await previewResponse(
        request(`/api/preview/branches/${BRANCH_ID}${suffix}`),
        PREVIEW_ENVIRONMENT,
        reader,
        authorize,
      )
      expect(response.status).toBe(200)
      expect(authorize).toHaveBeenCalledExactlyOnceWith(BRANCH_ID)
      expect(authorize.mock.invocationCallOrder[0]).toBeLessThan(
        reader.context.mock.invocationCallOrder[0],
      )
    },
  )

  it('인증 저장소 장애의 내부 내용을 숨기고 성공 응답으로 대체하지 않는다', async () => {
    const reader = fixtureReader()
    const response = await previewResponse(request(), PREVIEW_ENVIRONMENT, reader, async () => {
      throw new Error('private SQL credential fixture-secret')
    })
    expect(response.status).toBe(503)
    expect(await response.text()).not.toContain('fixture-secret')
    expectNoMemberQuery(reader)
  })

  it('정확한 키오스크 POST만 관리자 세션 없이 기존 가상 표식을 검사한다', async () => {
    const reader = fixtureReader()
    const authorize = vi.fn(async () => {
      throw new AuthError('AUTH_REQUIRED', '로그인 필요', 401)
    })
    const kiosk = new Request(`${ORIGIN}/api/preview/branches/${BRANCH_ID}/kiosk`, {
      method: 'POST',
      body: JSON.stringify({ lastFour: '1234' }),
    })
    expect((await previewResponse(kiosk, PREVIEW_ENVIRONMENT, reader, authorize)).status).toBe(200)
    expect(authorize).not.toHaveBeenCalled()
    expect(reader.context).toHaveBeenCalledExactlyOnceWith(BRANCH_ID)
    expect(reader.kioskMembers).toHaveBeenCalledExactlyOnceWith(BRANCH_ID, '1234', '2026-10-05')
    reader.context.mockResolvedValue({ referenceDate: undefined, branchExists: true })
    const unseeded = new Request(kiosk.url, {
      method: 'POST',
      body: JSON.stringify({ lastFour: '1234' }),
    })
    expect((await previewResponse(unseeded, PREVIEW_ENVIRONMENT, reader, authorize)).status).toBe(
      503,
    )
  })

  it('kiosk라는 회원 ID나 지점 ID를 키오스크 예외로 처리하지 않는다', async () => {
    for (const path of [
      `/api/preview/branches/${BRANCH_ID}/members/kiosk/history`,
      '/api/preview/branches/kiosk',
    ]) {
      const reader = fixtureReader()
      const response = await previewResponse(request(path), PREVIEW_ENVIRONMENT, reader)
      expect(response.status).toBe(503)
      expectNoMemberQuery(reader)
    }
  })

  it('지원하지 않는 경로·메서드·조회 조건은 권한 검사와 자료 조회 전에 거절한다', async () => {
    for (const scenario of [
      { path: `/api/preview/branches/${BRANCH_ID}/kiosk`, method: 'GET', status: 405 },
      { path: `/api/preview/branches/${BRANCH_ID}`, method: 'POST', status: 405 },
      { path: `/api/preview/branches/${BRANCH_ID}/kiosk/extra`, method: 'GET', status: 404 },
      { path: `/api/preview/branches/${BRANCH_ID}?kiosk=true`, method: 'GET', status: 400 },
    ]) {
      const reader = fixtureReader()
      const authorize = vi.fn(async () => undefined)
      const response = await previewResponse(
        new Request(`${ORIGIN}${scenario.path}`, { method: scenario.method }),
        PREVIEW_ENVIRONMENT,
        reader,
        authorize,
      )
      expect(response.status).toBe(scenario.status)
      expect(authorize).not.toHaveBeenCalled()
      expectNoMemberQuery(reader)
    }
  })

  it('운영 환경에서는 키오스크도 거절하고 기존 개발 미리보기는 인증 비활성일 때 유지한다', async () => {
    const reader = fixtureReader()
    const authorize = vi.fn(async () => undefined)
    const kiosk = new Request(`${ORIGIN}/api/preview/branches/${BRANCH_ID}/kiosk`, {
      method: 'POST',
    })
    expect(
      (
        await previewResponse(
          kiosk,
          { ...PREVIEW_ENVIRONMENT, APP_ENV: 'production' },
          reader,
          authorize,
        )
      ).status,
    ).toBe(503)
    expectNoMemberQuery(reader)
    expect(
      (
        await previewResponse(
          request(),
          { ...PREVIEW_ENVIRONMENT, AUTH_ENABLED: 'false' },
          reader,
          authorize,
        )
      ).status,
    ).toBe(200)
    expect(authorize).not.toHaveBeenCalled()
  })

  it('실제 Worker 진입점이 관리자 조회에 권한 검사를 연결한다', async () => {
    const DB = {
      prepare: vi.fn<D1Database['prepare']>(() => {
        throw new Error('회원 SQL에 접근하면 안 됩니다.')
      }),
      async batch() {
        throw new Error('회원 SQL에 접근하면 안 됩니다.')
      },
      async exec() {
        throw new Error('회원 SQL에 접근하면 안 됩니다.')
      },
      async dump() {
        throw new Error('회원 SQL에 접근하면 안 됩니다.')
      },
      withSession: vi.fn<D1Database['withSession']>(() => {
        throw new Error('private session detail')
      }),
    } satisfies D1Database
    const environment = { ...ENVIRONMENT, ...PREVIEW_ENVIRONMENT, PREVIEW_METRICS: 'true', DB }
    const missingCookie = await worker.fetch(request(undefined, { Cookie: '' }), environment)
    expect(missingCookie.status).toBe(401)
    expect(DB.prepare).not.toHaveBeenCalled()
    expect(DB.withSession).not.toHaveBeenCalled()
    const inaccessible = await worker.fetch(request(), environment)
    expect(inaccessible.status).toBe(503)
    expect(await inaccessible.text()).not.toContain('private')
    expect(DB.prepare).not.toHaveBeenCalled()
    expect(inaccessible.headers.get('X-Bjj-D1-Queries')).toBeNull()
  })
})
