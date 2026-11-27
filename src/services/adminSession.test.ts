import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AdminAuthConfiguration, AdminSession } from '../domain/admin'
import { AdminAuthError, adminAuth } from './adminAuth'
import { createAdminSession } from './adminSession'
import * as googleIdentity from './googleIdentity'

const CONFIGURATION: AdminAuthConfiguration = {
  enabled: true,
  configured: true,
  previewEnabled: false,
}
const SESSION: AdminSession = {
  admin: {
    id: 'synthetic-shared-admin',
    name: '가상 관리자',
    email: 'shared@example.test',
    role: 'branch_admin',
    version: 1,
  },
  dojos: [{ id: 'synthetic-dojo', slug: 'synthetic', name: '가상 지점' }],
  csrfToken: 'synthetic-shared-csrf',
  expiresAt: '2027-01-01T00:00:00.000Z',
}

function deferred<Value>() {
  let resolve: (value: Value) => void = () => undefined
  const promise = new Promise<Value>((complete) => {
    resolve = complete
  })
  return { promise, resolve }
}

beforeEach(() => {
  vi.spyOn(adminAuth, 'configuration').mockResolvedValue(CONFIGURATION)
  vi.spyOn(adminAuth, 'session').mockResolvedValue(SESSION)
  vi.spyOn(adminAuth, 'login').mockResolvedValue(SESSION)
  vi.spyOn(adminAuth, 'logout').mockResolvedValue(undefined)
  vi.spyOn(googleIdentity, 'disableGoogleAutoSelect').mockImplementation(() => undefined)
})

afterEach(() => vi.restoreAllMocks())

describe('브라우저 공유 인증 경계', () => {
  it('Provider 없이 동시에 시작한 ready가 설정·세션 확인을 하나씩 공유한다', async () => {
    const configuration = deferred<AdminAuthConfiguration>()
    const session = deferred<AdminSession>()
    vi.mocked(adminAuth.configuration).mockReturnValue(configuration.promise)
    vi.mocked(adminAuth.session).mockReturnValue(session.promise)
    const auth = createAdminSession()
    const initial = auth.getSnapshot()
    expect(auth.getSnapshot()).toBe(initial)
    const first = auth.ready()
    const second = auth.ready()
    await vi.waitFor(() => expect(adminAuth.configuration).toHaveBeenCalledTimes(1))
    expect(adminAuth.session).not.toHaveBeenCalled()
    configuration.resolve(CONFIGURATION)
    await vi.waitFor(() => expect(adminAuth.session).toHaveBeenCalledTimes(1))
    session.resolve(SESSION)
    const [firstState, secondState] = await Promise.all([first, second])
    expect(firstState).toBe(secondState)
    expect(firstState).toEqual({ mode: 'authenticated', epoch: 1, session: SESSION })
    expect(await auth.ready()).toBe(firstState)
    expect(adminAuth.configuration).toHaveBeenCalledTimes(1)
    expect(adminAuth.session).toHaveBeenCalledTimes(1)
  })

  it('현재 세션을 로컬에서 폐기하고 오래된 확인 결과를 차단한다', async () => {
    const auth = createAdminSession()
    await auth.ready()
    const previousScope = auth.getScopeSignal()
    const response = deferred<AdminSession>()
    vi.mocked(adminAuth.session).mockReturnValueOnce(response.promise)
    const pending = auth.verifyNavigation(new AbortController().signal)
    await vi.waitFor(() => expect(adminAuth.session).toHaveBeenCalledTimes(2))
    auth.endSession(1)
    expect(previousScope.aborted).toBe(true)
    expect(auth.getSnapshot()).toEqual({ mode: 'anonymous', epoch: 2 })
    response.resolve(SESSION)
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
    auth.endSession(1)
    expect(auth.getSnapshot()).toEqual({ mode: 'anonymous', epoch: 2 })
    expect(adminAuth.configuration).toHaveBeenCalledOnce()
  })

  it('최초 보호 이동은 초기 설정과 세션 확인을 중복하지 않는다', async () => {
    const auth = createAdminSession()
    const result = await auth.verifyNavigation(new AbortController().signal)
    expect(result).toEqual({ mode: 'authenticated', epoch: 1, session: SESSION })
    expect(adminAuth.configuration).toHaveBeenCalledOnce()
    expect(adminAuth.session).toHaveBeenCalledOnce()
  })

  it('최초 확인 응답이 이미 만료된 경우에도 보호 이동에 인증을 반환하지 않는다', async () => {
    vi.mocked(adminAuth.session).mockResolvedValueOnce({
      ...SESSION,
      expiresAt: '2000-01-01T00:00:00.000Z',
    })
    const auth = createAdminSession()
    expect(await auth.verifyNavigation(new AbortController().signal)).toMatchObject({
      mode: 'anonymous',
    })
    expect(adminAuth.session).toHaveBeenCalledOnce()
  })

  it('이미 알려진 만료는 이동에서 추가 네트워크 확인 없이 세션을 닫는다', async () => {
    const auth = createAdminSession()
    vi.mocked(adminAuth.session).mockResolvedValueOnce({
      ...SESSION,
      expiresAt: '2000-01-01T00:00:00.000Z',
    })
    await auth.ready()
    expect(await auth.verifyNavigation(new AbortController().signal)).toEqual({
      mode: 'anonymous',
      epoch: 2,
    })
    expect(adminAuth.session).toHaveBeenCalledOnce()
    expect(adminAuth.configuration).toHaveBeenCalledOnce()
  })

  it('보호 이동은 설정을 다시 읽지 않고 세션 응답 후 새 epoch를 확정한다', async () => {
    const auth = createAdminSession()
    await auth.ready()
    const previousScope = auth.getScopeSignal()
    const response = deferred<AdminSession>()
    vi.mocked(adminAuth.session).mockReturnValueOnce(response.promise)
    const controller = new AbortController()
    const checking = auth.verifyNavigation(controller.signal)
    await vi.waitFor(() => expect(adminAuth.session).toHaveBeenCalledTimes(2))
    expect(previousScope.aborted).toBe(true)
    expect(auth.getSnapshot().epoch).toBe(1)
    expect(adminAuth.configuration).toHaveBeenCalledOnce()
    response.resolve(SESSION)
    expect(await checking).toEqual({ mode: 'authenticated', epoch: 2, session: SESSION })
  })

  it('취소된 이전 이동의 늦은 응답은 새 이동을 덮지 않는다', async () => {
    const auth = createAdminSession()
    await auth.ready()
    const previous = deferred<AdminSession>()
    vi.mocked(adminAuth.session).mockReturnValueOnce(previous.promise)
    const first = new AbortController()
    const oldCheck = auth.verifyNavigation(first.signal)
    await vi.waitFor(() => expect(adminAuth.session).toHaveBeenCalledTimes(2))
    first.abort()
    const updated = { ...SESSION, admin: { ...SESSION.admin, name: '가상 새 이름' } }
    vi.mocked(adminAuth.session).mockResolvedValueOnce(updated)
    const result = await auth.verifyNavigation(new AbortController().signal)
    expect(result).toEqual({ mode: 'authenticated', epoch: 2, session: updated })
    auth.commitNavigation(result.epoch)
    previous.resolve(SESSION)
    await expect(oldCheck).rejects.toMatchObject({ name: 'AbortError' })
    expect(auth.getSnapshot()).toBe(result)
  })

  it('더 최신 이동의 성공 뒤 이전 이동의 지연된 401은 세션을 폐기하지 않는다', async () => {
    const auth = createAdminSession()
    await auth.ready()
    let reject: (reason: unknown) => void = () => undefined
    const previous = new Promise<AdminSession>((_, fail) => {
      reject = fail
    })
    vi.mocked(adminAuth.session).mockReturnValueOnce(previous)
    const oldCheck = auth.verifyNavigation(new AbortController().signal)
    await vi.waitFor(() => expect(adminAuth.session).toHaveBeenCalledTimes(2))
    const current = await auth.verifyNavigation(new AbortController().signal)
    auth.commitNavigation(current.epoch)
    reject(new AdminAuthError('AUTH_REQUIRED', '로그인 필요', 401))
    await expect(oldCheck).rejects.toMatchObject({ name: 'AbortError' })
    expect(auth.getSnapshot()).toBe(current)
    expect(current.mode).toBe('authenticated')
  })

  it('확인 후 취소된 이동은 결과를 게시하지 않고 범위를 폐기한다', async () => {
    const auth = createAdminSession()
    const original = await auth.ready()
    const controller = new AbortController()
    const approved = await auth.verifyNavigation(controller.signal)
    const candidateScope = auth.getScopeSignal()
    const targetSignal = AbortSignal.any([candidateScope, controller.signal])
    auth.registerRouteSignal(approved, targetSignal)
    expect(auth.isApprovedRouteSignal(targetSignal)).toBe(true)
    expect(auth.stateForSignal(targetSignal)).toBe(approved)
    expect(auth.getSnapshot()).toBe(original)
    expect(auth.isCurrentApproval(approved)).toBe(true)
    const waiting = auth.waitForCommitted(approved, new AbortController().signal)
    controller.abort()
    await expect(waiting).resolves.toBe(original)
    expect(candidateScope.aborted).toBe(true)
    expect(auth.isApprovedRouteSignal(targetSignal)).toBe(false)
    expect(auth.getSnapshot()).toBe(original)
    auth.commitNavigation(approved.epoch)
    expect(auth.getSnapshot()).toBe(original)
  })

  it('독립 대기는 이동 승인이 폐기되고 세션이 종료되면 최신 종료 상태를 확인한다', async () => {
    const auth = createAdminSession()
    const original = await auth.ready()
    const approved = await auth.verifyNavigation(new AbortController().signal)
    const waiting = auth.waitForCommitted(approved, new AbortController().signal)
    auth.endSession(original.epoch)
    await expect(waiting).resolves.toMatchObject({ mode: 'anonymous' })
  })

  it('라우터 커밋 뒤에는 해당 승인만 게시하고 이전 신호 취소로 되돌리지 않는다', async () => {
    const auth = createAdminSession()
    await auth.ready()
    const controller = new AbortController()
    const approved = await auth.verifyNavigation(controller.signal)
    const waiting = auth.waitForCommitted(approved, new AbortController().signal)
    auth.commitNavigation(approved.epoch)
    await expect(waiting).resolves.toBe(approved)
    controller.abort()
    expect(auth.getSnapshot()).toBe(approved)
  })

  it('보호 이동 중 관리자 또는 권한 버전 변경은 이전 선택을 열지 않는다', async () => {
    const auth = createAdminSession()
    await auth.ready()
    vi.mocked(adminAuth.session).mockResolvedValueOnce({
      ...SESSION,
      admin: { ...SESSION.admin, version: 2 },
    })
    expect(await auth.verifyNavigation(new AbortController().signal)).toMatchObject({
      mode: 'error',
      epoch: 2,
    })
    expect(auth.getSnapshot().session).toBeUndefined()
  })

  it('보호 이동의 신뢰된 세션 401은 재확인 없이 익명 상태가 된다', async () => {
    const auth = createAdminSession()
    await auth.ready()
    vi.mocked(adminAuth.session).mockRejectedValueOnce(
      new AdminAuthError('SESSION_EXPIRED', '로그인 필요', 401),
    )
    expect(await auth.verifyNavigation(new AbortController().signal)).toEqual({
      mode: 'anonymous',
      epoch: 2,
    })
    expect(adminAuth.session).toHaveBeenCalledTimes(2)
    expect(adminAuth.configuration).toHaveBeenCalledOnce()
  })

  it('보호 이동의 다른 401은 세션 만료로 단정하지 않는다', async () => {
    const auth = createAdminSession()
    await auth.ready()
    vi.mocked(adminAuth.session).mockRejectedValueOnce(
      new AdminAuthError('UNEXPECTED_FAILURE', '응답 오류', 401),
    )
    expect(await auth.verifyNavigation(new AbortController().signal)).toEqual({
      mode: 'error',
      epoch: 2,
      error: '응답 오류',
    })
  })

  it('한 loader의 취소는 다른 대기자와 공유 인증 요청을 취소하지 않는다', async () => {
    const configuration = deferred<AdminAuthConfiguration>()
    vi.mocked(adminAuth.configuration).mockReturnValue(configuration.promise)
    const auth = createAdminSession()
    const caller = new AbortController()
    const canceled = auth.ready(caller.signal)
    const continuing = auth.ready()
    const rejected = expect(canceled).rejects.toMatchObject({ name: 'AbortError' })
    await vi.waitFor(() => expect(adminAuth.configuration).toHaveBeenCalledTimes(1))
    const sharedSignal = vi.mocked(adminAuth.configuration).mock.calls[0]?.[0]
    caller.abort()
    await rejected
    expect(sharedSignal?.aborted).toBe(false)
    configuration.resolve(CONFIGURATION)
    expect(await continuing).toMatchObject({ mode: 'authenticated', session: SESSION })
    expect(adminAuth.session).toHaveBeenCalledTimes(1)
  })

  it('이미 취소된 ready는 초기 인증 요청도 시작하지 않는다', async () => {
    const auth = createAdminSession()
    const caller = new AbortController()
    caller.abort()
    await expect(auth.ready(caller.signal)).rejects.toMatchObject({ name: 'AbortError' })
    expect(adminAuth.configuration).not.toHaveBeenCalled()
    expect(auth.getSnapshot()).toEqual({ mode: 'loading', epoch: 0 })
  })

  it('중첩 재확인을 공유하며 시작 즉시 개인정보와 이전 조회 범위를 무효화한다', async () => {
    const auth = createAdminSession()
    await auth.ready()
    const original = auth.getSnapshot()
    const previousScope = auth.getScopeSignal()
    const next = deferred<AdminSession>()
    vi.mocked(adminAuth.session).mockReturnValue(next.promise)
    const first = auth.refreshSession()
    const second = auth.refreshSession()
    expect(previousScope.aborted).toBe(true)
    expect(auth.getScopeSignal().aborted).toBe(false)
    expect(auth.getSnapshot()).toEqual({ mode: 'loading', epoch: original.epoch + 1 })
    await vi.waitFor(() => expect(adminAuth.session).toHaveBeenCalledTimes(2))
    const updated = { ...SESSION, admin: { ...SESSION.admin, version: 2 } }
    next.resolve(updated)
    await Promise.all([first, second])
    expect(auth.getSnapshot()).toEqual({ mode: 'authenticated', epoch: 2, session: updated })
    expect(adminAuth.configuration).toHaveBeenCalledTimes(2)
    expect(adminAuth.session).toHaveBeenCalledTimes(2)
  })

  it('로그아웃 뒤 늦게 끝난 재확인이 관리자 정보를 되살리지 않는다', async () => {
    const auth = createAdminSession()
    await auth.ready()
    const oldSession = deferred<AdminSession>()
    vi.mocked(adminAuth.session).mockReturnValue(oldSession.promise)
    const refreshing = auth.refreshSession()
    await vi.waitFor(() => expect(adminAuth.session).toHaveBeenCalledTimes(2))
    const refreshSignal = vi.mocked(adminAuth.session).mock.calls[1]?.[0]
    const previousScope = auth.getScopeSignal()
    const signingOut = auth.logout()
    expect(auth.getSnapshot()).toEqual({ mode: 'loading', epoch: 3 })
    expect(previousScope.aborted).toBe(true)
    expect(refreshSignal?.aborted).toBe(true)
    await signingOut
    oldSession.resolve(SESSION)
    await refreshing
    expect(auth.getSnapshot()).toEqual({ mode: 'anonymous', epoch: 3 })
    expect(adminAuth.logout).toHaveBeenCalledWith(SESSION.csrfToken, expect.any(AbortSignal))
    expect(googleIdentity.disableGoogleAutoSelect).toHaveBeenCalledOnce()
  })

  it('ready는 취소된 옛 인증 응답을 기다리지 않고 새 로그인의 확정 상태를 따른다', async () => {
    const configuration = deferred<AdminAuthConfiguration>()
    vi.mocked(adminAuth.configuration).mockReturnValue(configuration.promise)
    const auth = createAdminSession()
    const waiting = auth.ready()
    await vi.waitFor(() => expect(adminAuth.configuration).toHaveBeenCalledTimes(1))
    await auth.loginGoogle('synthetic-credential', 'synthetic-nonce')
    await expect(waiting).resolves.toEqual({ mode: 'authenticated', epoch: 2, session: SESSION })
    configuration.resolve(CONFIGURATION)
  })

  it('로그아웃 실패에도 이전 정보는 숨기며 오류를 익명 성공으로 바꾸지 않는다', async () => {
    const auth = createAdminSession()
    await auth.ready()
    vi.mocked(adminAuth.logout).mockRejectedValue(new Error('synthetic offline'))
    const signingOut = auth.logout()
    expect(auth.getSnapshot().session).toBeUndefined()
    await signingOut
    expect(auth.getSnapshot()).toMatchObject({ mode: 'error', epoch: 2 })
    expect(auth.getSnapshot().session).toBeUndefined()
    expect(googleIdentity.disableGoogleAutoSelect).not.toHaveBeenCalled()
  })

  it('로그아웃 중 재확인이 서버 로그아웃을 취소하거나 새 세션 조회를 시작하지 않는다', async () => {
    const auth = createAdminSession()
    await auth.ready()
    const loggedOut = deferred<void>()
    vi.mocked(adminAuth.logout).mockReturnValue(loggedOut.promise)
    const signingOut = auth.logout()
    const rechecking = auth.refreshSession()
    const waiting = auth.ready()
    await vi.waitFor(() => expect(adminAuth.logout).toHaveBeenCalledOnce())
    const signal = vi.mocked(adminAuth.logout).mock.calls[0]?.[1]
    expect(signal?.aborted).toBe(false)
    expect(adminAuth.configuration).toHaveBeenCalledOnce()
    loggedOut.resolve(undefined)
    await Promise.all([signingOut, rechecking])
    expect(await waiting).toEqual({ mode: 'anonymous', epoch: 2 })
  })

  it('승인 대기의 신청 번호와 오류를 보존하고 구독 해제 뒤 알리지 않는다', async () => {
    const auth = createAdminSession()
    await auth.ready()
    const listener = vi.fn()
    const unsubscribe = auth.subscribe(listener)
    vi.mocked(adminAuth.login).mockRejectedValue(
      new AdminAuthError('ADMIN_APPROVAL_REQUIRED', '관리자 승인 대기', 403, 'synthetic-request'),
    )
    await auth.loginGoogle('synthetic-credential', 'synthetic-nonce')
    expect(auth.getSnapshot()).toEqual({
      mode: 'anonymous',
      epoch: 2,
      error: '관리자 승인 대기',
      approvalRequestId: 'synthetic-request',
    })
    expect(listener).toHaveBeenCalled()
    unsubscribe()
    listener.mockClear()
    await auth.refreshSession()
    expect(listener).not.toHaveBeenCalled()
  })

  it('설정 실패는 미리보기로 바꾸지 않고 세션 401은 익명으로 처리한다', async () => {
    vi.mocked(adminAuth.configuration).mockRejectedValueOnce(new Error('synthetic config failure'))
    const failed = createAdminSession()
    expect(await failed.ready()).toMatchObject({ mode: 'error' })
    expect(adminAuth.session).not.toHaveBeenCalled()
    vi.mocked(adminAuth.session).mockRejectedValueOnce(
      new AdminAuthError('AUTH_REQUIRED', '로그인 필요', 401),
    )
    const anonymous = createAdminSession()
    expect(await anonymous.ready()).toEqual({ mode: 'anonymous', epoch: 1 })
  })

  it('인증 비활성·미리보기 명시 환경만 미리보기를 열고 미설정은 닫는다', async () => {
    vi.mocked(adminAuth.configuration).mockResolvedValueOnce({
      enabled: false,
      configured: false,
      previewEnabled: true,
    })
    expect(await createAdminSession().ready()).toEqual({ mode: 'preview', epoch: 1 })
    vi.mocked(adminAuth.configuration).mockResolvedValueOnce({
      enabled: true,
      configured: false,
      previewEnabled: true,
    })
    expect(await createAdminSession().ready()).toEqual({ mode: 'unconfigured', epoch: 1 })
    expect(adminAuth.session).not.toHaveBeenCalled()
  })

  it('현재 epoch의 접근 무효화만 개인정보와 대기 요청을 지우고 수동 재확인으로 복구한다', async () => {
    const auth = createAdminSession()
    await auth.ready()
    const next = deferred<AdminSession>()
    vi.mocked(adminAuth.session).mockReturnValueOnce(next.promise)
    const refreshing = auth.refreshSession()
    await vi.waitFor(() => expect(adminAuth.session).toHaveBeenCalledTimes(2))
    const scope = auth.getScopeSignal()
    const waiting = auth.ready()
    const current = auth.getSnapshot()
    auth.invalidateAccess(current.epoch - 1, '오래된 거절')
    expect(auth.getSnapshot()).toBe(current)
    auth.invalidateAccess(current.epoch, '권한 수동 재확인 필요')
    expect(scope.aborted).toBe(true)
    expect(await waiting).toEqual({ mode: 'error', epoch: 3, error: '권한 수동 재확인 필요' })
    next.resolve(SESSION)
    await refreshing
    expect(auth.getSnapshot().session).toBeUndefined()
    await auth.refreshSession()
    expect(auth.getSnapshot()).toEqual({ mode: 'authenticated', epoch: 4, session: SESSION })
  })
})
