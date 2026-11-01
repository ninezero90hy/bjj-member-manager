import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AdminDirectory, ManagedAdmin } from '../domain/adminManagement'
import { adminManagement } from './adminManagement'

const account: ManagedAdmin = {
  id: 'synthetic-admin',
  name: '가상 관리자',
  email: 'synthetic@example.test',
  role: 'branch_admin',
  enabled: true,
  version: 2,
  dojoIds: ['rouge-suwon'],
}
const directory: AdminDirectory = {
  admins: [account],
  requests: [
    {
      id: 'synthetic-request',
      name: '가상 신청자',
      email: 'request@example.test',
      requestedAt: '2026-10-05T00:00:00.000Z',
      expiresAt: '2026-10-12T00:00:00.000Z',
    },
  ],
  dojos: [{ id: 'rouge-suwon', slug: 'suwon', name: '수원점' }],
}

afterEach(() => vi.unstubAllGlobals())

describe('관리자 계정 관리 API 클라이언트', () => {
  it('목록은 같은 출처의 세션 쿠키와 캐시 금지 헤더로 조회한다', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(Response.json(directory))
    vi.stubGlobal('fetch', fetchMock)
    const controller = new AbortController()
    expect(await adminManagement.list(controller.signal)).toEqual(directory)
    const [path, options] = fetchMock.mock.calls[0]
    expect(path).toBe('/api/admin/admins')
    expect(options?.credentials).toBe('same-origin')
    expect(options?.cache).toBe('no-store')
    expect(options?.signal).toBeInstanceOf(AbortSignal)
    expect(new Headers(options?.headers).get('X-Bjj-Request')).toBe('1')
  })

  it.each([0, 20, 21])('관리자와 신청을 각각 %i건까지 전체 검증한다', async (count) => {
    const admins: ManagedAdmin[] = Array.from({ length: count }, (_, index) => ({
      ...account,
      id: `admin-${index}`,
    }))
    const requests: AdminDirectory['requests'] = Array.from({ length: count }, (_, index) => ({
      ...directory.requests[0],
      id: `request-${index}`,
    }))
    for (const candidate of [
      { ...directory, admins, requests: [] },
      { ...directory, admins: [], requests },
    ] satisfies AdminDirectory[]) {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(candidate)))
      const result = await adminManagement.list()
      expect(result).toEqual(candidate)
      expect(result.admins.map((item) => item.id)).toEqual(candidate.admins.map((item) => item.id))
      expect(result.requests.map((item) => item.id)).toEqual(
        candidate.requests.map((item) => item.id),
      )
    }
  })

  it('빈 이메일의 개발 계정과 지점 권한이 모두 회수된 계정도 표시할 수 있다', async () => {
    const unassigned: ManagedAdmin = { ...account, email: '', enabled: false, dojoIds: [] }
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(Response.json({ ...directory, admins: [unassigned] })),
    )
    expect((await adminManagement.list()).admins).toEqual([unassigned])
  })

  it('승인 요청은 CSRF와 신청 ID·역할·배정 지점을 전달한다', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json({ admin: account }, { status: 201 }))
    vi.stubGlobal('fetch', fetchMock)
    const approval = {
      requestId: 'synthetic-request',
      role: account.role,
      dojoIds: account.dojoIds,
    }
    expect(await adminManagement.approve(approval, 'synthetic-csrf')).toEqual(account)
    const [path, options] = fetchMock.mock.calls[0]
    expect(path).toBe('/api/admin/admins')
    expect(options?.method).toBe('POST')
    expect(options?.body).toBe(JSON.stringify(approval))
    expect(new Headers(options?.headers).get('X-CSRF-Token')).toBe('synthetic-csrf')
    expect(new Headers(options?.headers).get('Content-Type')).toBe('application/json')
  })

  it('권한 변경은 조회 당시 버전과 빈 배정을 포함한 값을 보낸다', async () => {
    const updated: ManagedAdmin = { ...account, dojoIds: [], enabled: false, version: 3 }
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ admin: updated }))
    vi.stubGlobal('fetch', fetchMock)
    const update = { version: 2, role: account.role, enabled: false, dojoIds: [] }
    expect(await adminManagement.update(account.id, update, 'synthetic-csrf')).toEqual(updated)
    const [path, options] = fetchMock.mock.calls[0]
    expect(path).toBe('/api/admin/admins/synthetic-admin')
    expect(options?.method).toBe('PATCH')
    expect(options?.body).toBe(JSON.stringify(update))
    expect(new Headers(options?.headers).get('X-CSRF-Token')).toBe('synthetic-csrf')
  })

  it('다른 계정의 응답을 변경 성공으로 표시하지 않는다', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(Response.json({ admin: { ...account, id: 'other-admin' } })),
    )
    await expect(adminManagement.update(account.id, account, 'synthetic-csrf')).rejects.toThrow(
      '응답',
    )
  })

  it.each([401, 403, 409, 503])(
    '%s 응답은 성공 목록이나 저장 결과로 사용하지 않는다',
    async (status) => {
      vi.stubGlobal(
        'fetch',
        vi
          .fn()
          .mockImplementation(async () =>
            Response.json({ code: 'SERVER_REJECTED', message: '서버 거부' }, { status }),
          ),
      )
      await expect(adminManagement.list()).rejects.toMatchObject({
        status,
        code: 'SERVER_REJECTED',
      })
      await expect(
        adminManagement.approve(
          { requestId: 'synthetic-request', role: 'branch_admin', dojoIds: [] },
          'synthetic-csrf',
        ),
      ).rejects.toMatchObject({ status })
    },
  )

  const invalid: { label: string; response: unknown }[] = [
    { label: '구 page', response: { ...directory, page: 1 } },
    { label: '구 pageSize', response: { ...directory, pageSize: 20 } },
    { label: '구 hasMore false', response: { ...directory, hasMore: false } },
    {
      label: '구 20건과 hasMore false',
      response: {
        ...directory,
        admins: Array.from({ length: 20 }, (_, index) => ({ ...account, id: `old-${index}` })),
        page: 1,
        pageSize: 20,
        hasMore: false,
      },
    },
    {
      label: '구 nested pagination',
      response: { ...directory, pagination: { page: 1, pageSize: 20, hasMore: false } },
    },
    { label: '중복 계정', response: { ...directory, admins: [account, account] } },
    { label: '잘못된 역할', response: { ...directory, admins: [{ ...account, role: 'owner' }] } },
    { label: '문자 활성값', response: { ...directory, admins: [{ ...account, enabled: 'true' }] } },
    {
      label: '총관리자 개별 배정',
      response: { ...directory, admins: [{ ...account, role: 'super_admin' }] },
    },
    {
      label: '중복 지점 배정',
      response: { ...directory, admins: [{ ...account, dojoIds: ['rouge-suwon', 'rouge-suwon'] }] },
    },
    {
      label: '신청 날짜 누락',
      response: { ...directory, requests: [{ ...directory.requests[0], expiresAt: undefined }] },
    },
  ]
  it.each(invalid)('$label 응답을 거부한다', async ({ response }) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(response)))
    await expect(adminManagement.list()).rejects.toThrow('응답')
  })
})
