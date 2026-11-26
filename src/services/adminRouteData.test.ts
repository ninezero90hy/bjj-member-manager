import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AdminAuthConfiguration, AdminSession } from '../domain/admin'
import { AdminAuthError, adminAuth } from './adminAuth'
import { createAdminRouteQuery } from './adminRouteData'
import { createAdminSession } from './adminSession'

const CONFIGURATION: AdminAuthConfiguration = {
  enabled: true,
  configured: true,
  previewEnabled: false,
}
const SESSION: AdminSession = {
  admin: {
    id: 'synthetic-route-admin',
    name: '가상 관리자',
    email: 'route@example.test',
    role: 'branch_admin',
    version: 1,
  },
  dojos: [{ id: 'synthetic-dojo', slug: 'synthetic', name: '가상 지점' }],
  csrfToken: 'synthetic-route-csrf',
  expiresAt: '2027-01-01T00:00:00.000Z',
}
const OPTIONS = { branchSlug: 'synthetic', resource: 'members', errorMessage: '조회 실패' }

function deferred<Value>() {
  let resolve: (value: Value) => void = () => undefined
  const promise = new Promise<Value>((complete) => {
    resolve = complete
  })
  return { promise, resolve }
}

function request(signal?: AbortSignal) {
  return new Request('https://mat.example.test/admin/synthetic/members', { signal })
}

beforeEach(() => {
  vi.spyOn(adminAuth, 'configuration').mockResolvedValue(CONFIGURATION)
  vi.spyOn(adminAuth, 'session').mockResolvedValue(SESSION)
})
afterEach(() => vi.restoreAllMocks())

describe('인증된 브라우저 route 조회', () => {
  it('지점 없는 총관리자는 지점 ID 없는 명시적 전역 범위로 조회한다', async () => {
    vi.mocked(adminAuth.session).mockResolvedValueOnce({
      ...SESSION,
      admin: { ...SESSION.admin, role: 'super_admin' },
      dojos: [],
    })
    const query = createAdminRouteQuery(createAdminSession())
    const load = vi.fn().mockResolvedValue('global result')
    expect(
      await query({
        request: request(),
        scope: 'super_admin',
        resource: 'accounts',
        load,
        errorMessage: '전역 조회 실패',
      }),
    ).toEqual({ epoch: 1, result: 'global result' })
    expect(load).toHaveBeenCalledExactlyOnceWith({ version: 1, signal: expect.any(AbortSignal) })
  })

  it('지점이 배정돼 있어도 일반 관리자는 총관리자 전용 조회를 시작하지 않는다', async () => {
    const query = createAdminRouteQuery(createAdminSession())
    const load = vi.fn().mockResolvedValue('must not load')
    expect(
      await query({
        request: request(),
        scope: 'super_admin',
        resource: 'accounts',
        load,
        errorMessage: '전역 조회 실패',
      }),
    ).toEqual({ epoch: 1 })
    expect(load).not.toHaveBeenCalled()
  })

  it('같은 자원의 지점 조회 성공이 전역 조회의 반복 거절 제한을 해제하지 않는다', async () => {
    vi.mocked(adminAuth.session).mockResolvedValue({
      ...SESSION,
      admin: { ...SESSION.admin, role: 'super_admin' },
    })
    const auth = createAdminSession()
    const query = createAdminRouteQuery(auth)
    const denied = vi.fn().mockRejectedValue(new AdminAuthError('FORBIDDEN', '권한 없음', 403))
    const global = {
      request: request(),
      scope: 'super_admin' as const,
      resource: OPTIONS.resource,
      load: denied,
      errorMessage: '전역 조회 실패',
    }
    await query(global)
    await query({
      ...OPTIONS,
      request: request(),
      load: vi.fn().mockResolvedValue('branch result'),
    })
    await query(global)
    expect(auth.getSnapshot()).toMatchObject({ mode: 'error', epoch: 3 })
    expect(auth.getSnapshot().session).toBeUndefined()
    expect(adminAuth.configuration).toHaveBeenCalledTimes(2)
  })

  it('인증을 먼저 확정하고 서버 배정 지점·현재 버전으로만 조회한다', async () => {
    const configuration = deferred<AdminAuthConfiguration>()
    vi.mocked(adminAuth.configuration).mockReturnValue(configuration.promise)
    const query = createAdminRouteQuery(createAdminSession())
    const load = vi.fn().mockResolvedValue('authorized result')
    const result = query({ ...OPTIONS, request: request(), load })
    await vi.waitFor(() => expect(adminAuth.configuration).toHaveBeenCalledOnce())
    expect(load).not.toHaveBeenCalled()
    configuration.resolve(CONFIGURATION)
    expect(await result).toEqual({
      epoch: 1,
      branchId: 'synthetic-dojo',
      result: 'authorized result',
    })
    expect(load).toHaveBeenCalledWith({
      branchId: 'synthetic-dojo',
      version: 1,
      signal: expect.any(AbortSignal),
    })
  })

  it('미배정 지점과 익명·미리보기는 업무 API를 호출하지 않는다', async () => {
    const load = vi.fn().mockResolvedValue('must not load')
    const query = createAdminRouteQuery(createAdminSession())
    expect(await query({ ...OPTIONS, branchSlug: 'unassigned', request: request(), load })).toEqual(
      { epoch: 1 },
    )
    vi.mocked(adminAuth.session).mockRejectedValueOnce(
      new AdminAuthError('AUTH_REQUIRED', '로그인 필요', 401),
    )
    const anonymous = createAdminRouteQuery(createAdminSession())
    expect(await anonymous({ ...OPTIONS, request: request(), load })).toEqual({ epoch: 1 })
    vi.mocked(adminAuth.configuration).mockResolvedValueOnce({
      enabled: false,
      configured: false,
      previewEnabled: true,
    })
    const preview = createAdminRouteQuery(createAdminSession())
    expect(await preview({ ...OPTIONS, request: request(), load })).toEqual({ epoch: 1 })
    expect(load).not.toHaveBeenCalled()
  })

  it('화면 요청 취소를 API signal에 전달하며 늦은 성공도 반환하지 않는다', async () => {
    const waiting = deferred<string>()
    const query = createAdminRouteQuery(createAdminSession())
    const signals: AbortSignal[] = []
    const load = vi.fn(({ signal }: { signal: AbortSignal }) => {
      signals.push(signal)
      return waiting.promise
    })
    const caller = new AbortController()
    const result = query({ ...OPTIONS, request: request(caller.signal), load })
    const rejected = expect(result).rejects.toMatchObject({ name: 'AbortError' })
    await vi.waitFor(() => expect(load).toHaveBeenCalledOnce())
    caller.abort()
    expect(signals[0]?.aborted).toBe(true)
    waiting.resolve('late private result')
    await rejected
  })

  it('재확인으로 권한 범위가 바뀌면 오래된 성공·거절을 새 상태에 적용하지 않는다', async () => {
    const auth = createAdminSession()
    const query = createAdminRouteQuery(auth)
    const waiting = deferred<string>()
    const load = vi.fn().mockReturnValue(waiting.promise)
    const result = query({ ...OPTIONS, request: request(), load })
    await vi.waitFor(() => expect(load).toHaveBeenCalledOnce())
    await auth.refreshSession()
    waiting.resolve('old private result')
    expect(await result).toEqual({ epoch: 2 })
    expect(adminAuth.configuration).toHaveBeenCalledTimes(2)
  })

  it('재확인 전 조회의 늦은 권한 오류는 새 범위에 적용하지 않는다', async () => {
    const auth = createAdminSession()
    const query = createAdminRouteQuery(auth)
    const waiting = deferred<Error>()
    const load = vi.fn(async () => {
      throw await waiting.promise
    })
    const result = query({ ...OPTIONS, request: request(), load })
    await vi.waitFor(() => expect(load).toHaveBeenCalledOnce())
    await auth.refreshSession()
    waiting.resolve(new AdminAuthError('FORBIDDEN', '오래된 권한 오류', 403))
    expect(await result).toEqual({ epoch: 2 })
    expect(auth.getSnapshot().mode).toBe('authenticated')
    expect(adminAuth.configuration).toHaveBeenCalledTimes(2)
  })

  it('복귀 확인으로 취소된 이동 조회는 인증 확정 전 완료하지 않는다', async () => {
    const auth = createAdminSession()
    const query = createAdminRouteQuery(auth)
    const session = deferred<AdminSession>()
    const load = vi.fn(
      ({ signal }: { signal: AbortSignal }) =>
        new Promise<string>((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(new DOMException('취소', 'AbortError')), {
            once: true,
          })
        }),
    )
    const result = query({ ...OPTIONS, request: request(), load })
    await vi.waitFor(() => expect(load).toHaveBeenCalledOnce())
    vi.mocked(adminAuth.session).mockReturnValue(session.promise)
    const refresh = auth.refreshSession()
    let finished = false
    void result.then(() => {
      finished = true
    })
    await vi.waitFor(() => expect(adminAuth.session).toHaveBeenCalledTimes(2))
    expect(finished).toBe(false)
    session.resolve(SESSION)
    await refresh
    expect(await result).toEqual({ epoch: 2 })
  })

  it('복구 epoch에서 반복된 권한 거절은 자동 재확인을 멈추고 개인정보 없는 오류로 끝난다', async () => {
    const auth = createAdminSession()
    const query = createAdminRouteQuery(auth)
    const load = vi.fn().mockRejectedValue(new AdminAuthError('FORBIDDEN', '권한 없음', 403))
    expect(await query({ ...OPTIONS, request: request(), load })).toEqual({ epoch: 2 })
    expect(await query({ ...OPTIONS, request: request(), load })).toMatchObject({
      epoch: 3,
      error: expect.any(String),
    })
    expect(auth.getSnapshot()).toMatchObject({ mode: 'error', epoch: 3 })
    expect(auth.getSnapshot().session).toBeUndefined()
    expect(await query({ ...OPTIONS, request: request(), load })).toEqual({ epoch: 3 })
    expect(load).toHaveBeenCalledTimes(2)
    expect(adminAuth.configuration).toHaveBeenCalledTimes(2)
    await auth.refreshSession()
    load.mockResolvedValueOnce('manual recovery')
    expect(await query({ ...OPTIONS, request: request(), load })).toMatchObject({
      epoch: 4,
      result: 'manual recovery',
    })
  })

  it('다른 자원의 성공은 거절된 자원의 복구 제한을 해제하지 않는다', async () => {
    const auth = createAdminSession()
    const query = createAdminRouteQuery(auth)
    const denied = vi
      .fn()
      .mockRejectedValue(new AdminAuthError('ADMIN_ACCESS_CHANGED', '권한 버전 변경', 409))
    await query({ ...OPTIONS, request: request(), load: denied })
    await query({
      ...OPTIONS,
      resource: 'products',
      request: request(),
      load: vi.fn().mockResolvedValue('product result'),
    })
    await query({ ...OPTIONS, request: request(), load: denied })
    expect(auth.getSnapshot().mode).toBe('error')
    expect(adminAuth.configuration).toHaveBeenCalledTimes(2)
  })

  it('여러 자원의 거절이 번갈아 발생해도 기존 거절의 복구 제한을 지운 채 반복하지 않는다', async () => {
    const auth = createAdminSession()
    const query = createAdminRouteQuery(auth)
    const load = vi.fn().mockRejectedValue(new AdminAuthError('FORBIDDEN', '권한 없음', 403))
    await query({ ...OPTIONS, request: request(), load })
    await query({ ...OPTIONS, resource: 'products', request: request(), load })
    await query({ ...OPTIONS, request: request(), load })
    expect(auth.getSnapshot()).toMatchObject({ mode: 'error', epoch: 4 })
    expect(auth.getSnapshot().session).toBeUndefined()
    expect(adminAuth.configuration).toHaveBeenCalledTimes(3)
  })

  it('해당 자원이 정상 복구된 뒤 새 권한 변경은 다시 한 번 확인할 수 있다', async () => {
    const auth = createAdminSession()
    const query = createAdminRouteQuery(auth)
    const denied = new AdminAuthError('ADMIN_ACCESS_CHANGED', '권한 버전 변경', 409)
    const load = vi
      .fn()
      .mockRejectedValueOnce(denied)
      .mockResolvedValueOnce('recovered')
      .mockRejectedValueOnce(denied)
    await query({ ...OPTIONS, request: request(), load })
    expect(await query({ ...OPTIONS, request: request(), load })).toMatchObject({
      result: 'recovered',
    })
    expect(await query({ ...OPTIONS, request: request(), load })).toEqual({ epoch: 3 })
    expect(auth.getSnapshot().mode).toBe('authenticated')
    expect(adminAuth.configuration).toHaveBeenCalledTimes(3)
  })

  it('일반 업무 충돌 409와 통신 실패는 인증 재확인을 반복하지 않는다', async () => {
    const auth = createAdminSession()
    const query = createAdminRouteQuery(auth)
    const load = vi
      .fn()
      .mockRejectedValue(new AdminAuthError('MEMBER_CONFLICT', '최신 회원 확인 필요', 409))
    expect(await query({ ...OPTIONS, request: request(), load })).toEqual({
      epoch: 1,
      branchId: 'synthetic-dojo',
      error: '최신 회원 확인 필요',
    })
    load.mockRejectedValueOnce(new Error('조회 응답 실패'))
    expect(await query({ ...OPTIONS, request: request(), load })).toMatchObject({
      error: '조회 응답 실패',
    })
    expect(adminAuth.configuration).toHaveBeenCalledOnce()
  })
})
