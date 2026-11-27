import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiUnavailableError } from './apiRequest'
import type { AdminSession } from '../domain/admin'
import { adminAuth } from './adminAuth'

const session: AdminSession = {
  admin: {
    id: 'synthetic-admin',
    email: 'synthetic@example.test',
    name: '가상 관리자',
    role: 'branch_admin',
    version: 1,
  },
  dojos: [{ id: 'rouge-suwon', slug: 'suwon', name: '수원점' }],
  csrfToken: 'synthetic-csrf',
  expiresAt: '2026-10-06T00:00:00.000Z',
}

afterEach(() => vi.unstubAllGlobals())

describe('관리자 인증 API 클라이언트', () => {
  it.each([
    [
      'HTML',
      new Response('<html></html>', { status: 200, headers: { 'Content-Type': 'text/html' } }),
    ],
    ['JSON', Response.json({ ok: true })],
  ])('로그아웃 %s 200은 서버 폐기 완료가 아니다', async (_format, response) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response))
    await expect(adminAuth.logout('synthetic-csrf')).rejects.toMatchObject({ status: 200 })
  })
  it.each([
    '관리자 데이터베이스 설정을 확인해주세요.',
    '관리자 세션 설정을 확인해주세요.',
    '관리자 로그인 출처 설정을 확인해주세요.',
  ])(
    '서비스 설정 오류의 내부 설명을 화면 안내로 바꾸며 오류 식별을 보존한다: %s',
    async (message) => {
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue(
          Response.json(
            {
              code: 'AUTH_NOT_CONFIGURED',
              message,
              requestId: 'synthetic-configuration-request',
            },
            { status: 503 },
          ),
        ),
      )
      await expect(adminAuth.session()).rejects.toMatchObject({
        name: 'AdminAuthError',
        code: 'AUTH_NOT_CONFIGURED',
        status: 503,
        requestId: 'synthetic-configuration-request',
        message: '서비스를 사용할 수 없습니다. 서비스 운영자에게 문의해주세요.',
      })
    },
  )

  it('인증 설정에서 명시적인 미리보기 허용을 확인한다', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        Response.json({
          enabled: false,
          configured: false,
          previewEnabled: true,
        }),
      ),
    )
    expect(await adminAuth.configuration()).toEqual({
      enabled: false,
      configured: false,
      previewEnabled: true,
    })
  })

  it('미리보기 플래그가 없는 예전 응답은 임의로 승인하지 않는다', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        Response.json({
          enabled: false,
          configured: false,
        }),
      ),
    )
    await expect(adminAuth.configuration()).rejects.toThrow('인증 응답')
  })

  it('challenge와 세션은 같은 출처 쿠키·요청 헤더로 캐시 없이 조회한다', async () => {
    const controller = new AbortController()
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ nonce: 'synthetic-nonce', clientId: 'client-id' }))
      .mockResolvedValueOnce(Response.json(session))
    vi.stubGlobal('fetch', fetchMock)
    expect(await adminAuth.challenge(controller.signal)).toEqual({
      nonce: 'synthetic-nonce',
      clientId: 'client-id',
    })
    expect(await adminAuth.session(controller.signal)).toEqual(session)
    for (const [, options] of fetchMock.mock.calls) {
      expect(options?.credentials).toBe('same-origin')
      expect(options?.cache).toBe('no-store')
      expect(options?.signal).toBeInstanceOf(AbortSignal)
      expect(new Headers(options?.headers).get('X-Bjj-Request')).toBe('1')
    }
  })

  it('Google 응답과 nonce를 서버에 보내고 검증된 세션만 사용한다', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(Response.json(session))
    vi.stubGlobal('fetch', fetchMock)
    expect(await adminAuth.login('synthetic-credential', 'synthetic-nonce')).toEqual(session)
    const [path, options] = fetchMock.mock.calls[0]
    expect(path).toBe('/api/admin/auth/google')
    expect(options?.method).toBe('POST')
    expect(options?.body).toBe(
      JSON.stringify({
        credential: 'synthetic-credential',
        nonce: 'synthetic-nonce',
      }),
    )
    expect(new Headers(options?.headers).get('Content-Type')).toBe('application/json')
  })

  it('미승인 응답의 신청 번호를 성공 세션과 구분한다', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        Response.json(
          {
            code: 'ADMIN_APPROVAL_REQUIRED',
            message: '승인이 필요합니다.',
            requestId: 'synthetic-request',
          },
          { status: 403 },
        ),
      ),
    )
    await expect(adminAuth.login('synthetic-credential', 'synthetic-nonce')).rejects.toMatchObject({
      name: 'AdminAuthError',
      code: 'ADMIN_APPROVAL_REQUIRED',
      status: 403,
      requestId: 'synthetic-request',
      message: '승인이 필요합니다.',
    })
  })

  it('로그아웃은 CSRF 헤더를 보내고 204 응답을 처리한다', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 204 }))
    vi.stubGlobal('fetch', fetchMock)
    await expect(adminAuth.logout('synthetic-csrf')).resolves.toBeUndefined()
    const [path, options] = fetchMock.mock.calls[0]
    expect(path).toBe('/api/admin/auth/logout')
    expect(options?.method).toBe('POST')
    expect(new Headers(options?.headers).get('X-CSRF-Token')).toBe('synthetic-csrf')
  })

  const invalidSessions: { label: string; response: unknown }[] = [
    { label: '누락된 CSRF', response: { ...session, csrfToken: undefined } },
    { label: '잘못된 역할', response: { ...session, admin: { ...session.admin, role: 'owner' } } },
    { label: '분수 버전', response: { ...session, admin: { ...session.admin, version: 1.5 } } },
    { label: '누락된 지점', response: { ...session, dojos: undefined } },
    { label: '중복 지점', response: { ...session, dojos: [...session.dojos, ...session.dojos] } },
    {
      label: '잘못된 지점 URL',
      response: { ...session, dojos: [{ ...session.dojos[0], slug: '../login' }] },
    },
    { label: '잘못된 만료', response: { ...session, expiresAt: 'invalid' } },
    { label: '이전 세션 없는 응답', response: { admin: session.admin, sessionIssued: false } },
  ]
  it.each(invalidSessions)('$label 응답은 인증 상태로 사용하지 않는다', async ({ response }) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(response)))
    await expect(adminAuth.session()).rejects.toThrow('인증 응답')
  })

  it.each([401, 403, 429, 503])(
    '비 JSON %s 오류의 내부 내용을 사용자에게 노출하지 않는다',
    async (status) => {
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue(new Response('private debug details', { status })),
      )
      await expect(adminAuth.session()).rejects.toEqual(
        expect.objectContaining({
          status,
          name: 'ApiUnavailableError',
        }),
      )
      try {
        await adminAuth.session()
      } catch (error) {
        expect(error).toBeInstanceOf(ApiUnavailableError)
        expect(String(error)).not.toContain('private debug details')
      }
    },
  )
})
