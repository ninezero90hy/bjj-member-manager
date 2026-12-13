import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AdminAuthConfiguration, AdminSession } from '../domain/admin'
import { AdminAuthError, adminAuth } from './adminAuth'
import { createAdminSession } from './adminSession'
import * as googleIdentity from './googleIdentity'
import { requestActivity } from './requestActivity'
import { adminLogoutBarrier } from './adminLogoutBarrier'

const CONFIGURATION: AdminAuthConfiguration = {
  enabled: true,
  configured: true,
  previewEnabled: false,
}
const TEST_NOW = new Date('2026-12-13T00:00:00.000Z')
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
  expiresAt: '2026-12-13T08:00:00.000Z',
}

function deferred<Value>() {
  let resolve: (value: Value) => void = () => undefined
  const promise = new Promise<Value>((complete) => {
    resolve = complete
  })
  return { promise, resolve }
}

beforeEach(() => {
  vi.setSystemTime(TEST_NOW)
  const values = new Map<string, string>([['bjj.admin.logout.guard', 'clear'.padEnd(128, ' ')]])
  vi.stubGlobal('window', {
    localStorage: {
      get length() {
        return values.size
      },
      key: (index: number) => [...values.keys()][index] ?? null,
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
      removeItem: (key: string) => values.delete(key),
    },
  })
  vi.stubGlobal('navigator', {
    locks: { request: (_name: string, action: () => unknown) => action() },
  })
  vi.spyOn(adminAuth, 'configuration').mockResolvedValue(CONFIGURATION)
  vi.spyOn(adminAuth, 'session').mockResolvedValue(SESSION)
  vi.spyOn(adminAuth, 'login').mockResolvedValue(SESSION)
  vi.spyOn(adminAuth, 'logout').mockResolvedValue(undefined)
  vi.spyOn(googleIdentity, 'disableGoogleAutoSelect').mockImplementation(() => undefined)
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('브라우저 공유 인증 경계', () => {
  it('다른 창의 Google 처리 중 제출은 로그인 대기 안내로 닫는다', async () => {
    expect(adminLogoutBarrier.prepare()).toBe(true)
    expect(adminLogoutBarrier.advanceGeneration()).toBeTruthy()
    const auth = createAdminSession()
    await auth.loginGoogle('synthetic-credential', 'synthetic-nonce')
    expect(auth.getSnapshot()).toMatchObject({ mode: 'anonymous', loginState: 'pending' })
    expect(adminAuth.login).not.toHaveBeenCalled()
  })
  it('다른 탭의 승인 대기 403 뒤 기존 회차의 로그아웃을 한 번 전송한다', async () => {
    let tail: Promise<unknown> = Promise.resolve()
    vi.stubGlobal('navigator', {
      locks: {
        request: (_name: string, action: () => Promise<unknown>) => {
          const result = tail.then(action)
          tail = result.catch(() => undefined)
          return result
        },
      },
    })
    const existing = createAdminSession()
    await existing.ready()
    let rejectLogin: (error: Error) => void = () => undefined
    vi.mocked(adminAuth.login).mockReturnValueOnce(
      new Promise((_resolve, reject) => {
        rejectLogin = reject
      }),
    )
    const peer = createAdminSession()
    const signingIn = peer.loginGoogle('synthetic-credential', 'synthetic-nonce')
    await vi.waitFor(() => expect(adminAuth.login).toHaveBeenCalledOnce())
    const signingOut = existing.logout()
    expect(adminAuth.logout).not.toHaveBeenCalled()
    rejectLogin(new AdminAuthError('ADMIN_APPROVAL_REQUIRED', '승인 대기', 403))
    await Promise.all([signingIn, signingOut])
    expect(adminAuth.logout).toHaveBeenCalledOnce()
    expect(adminAuth.logout).toHaveBeenCalledWith(SESSION.csrfToken)
  })

  it.each([
    [401, 'INVALID_LOGIN_CHALLENGE'],
    [401, 'INVALID_GOOGLE_TOKEN'],
    [503, 'GOOGLE_UNAVAILABLE'],
  ])('쿠키를 바꾸지 않는 Google %s %s는 기존 회차를 복구한다', async (status, code) => {
    const auth = createAdminSession()
    await auth.ready()
    vi.mocked(adminAuth.login).mockRejectedValueOnce(new AdminAuthError(code, '확인 실패', status))
    await auth.loginGoogle('synthetic-credential', 'synthetic-nonce')
    expect(auth.getSnapshot()).toMatchObject({ mode: 'anonymous', error: '확인 실패' })
    expect(adminLogoutBarrier.generation()).toBe('initial')
  })

  it('예상 밖 Google 오류는 기존 회차로 복구하지 않는다', async () => {
    const auth = createAdminSession()
    await auth.ready()
    vi.mocked(adminAuth.login).mockRejectedValueOnce(
      new AdminAuthError('UNKNOWN_FAILURE', '실패', 503),
    )
    await auth.loginGoogle('synthetic-credential', 'synthetic-nonce')
    expect(auth.getSnapshot()).toMatchObject({ mode: 'anonymous', loginState: 'unavailable' })
    expect(adminLogoutBarrier.generation()).toBeUndefined()
  })

  it('라우터 게시 직전 표식이 바뀌면 기존 승인 후보를 폐기한다', async () => {
    const auth = createAdminSession()
    await auth.ready()
    const pending = await auth.verifyNavigation(new AbortController().signal)
    expect(pending.mode).toBe('authenticated')
    const scope = auth.getScopeSignal()
    window.localStorage.setItem(
      'bjj.admin.logout.guard',
      `pending:${crypto.randomUUID()}`.padEnd(128, ' '),
    )
    auth.commitNavigation(pending.epoch)
    expect(auth.getSnapshot()).toMatchObject({ mode: 'anonymous', logoutState: 'unavailable' })
    expect(scope.aborted).toBe(true)
  })

  it('초기 세션 응답 검증 뒤 게시 전에 표식이 바뀌면 승인을 게시하지 않는다', async () => {
    const original = adminLogoutBarrier.generation.bind(adminLogoutBarrier)
    let reads = 0
    const spy = vi.spyOn(adminLogoutBarrier, 'generation').mockImplementation(() => {
      const value = original()
      reads += 1
      if (reads === 3)
        window.localStorage.setItem(
          'bjj.admin.logout.guard',
          `pending:${crypto.randomUUID()}`.padEnd(128, ' '),
        )
      return value
    })
    const auth = createAdminSession()
    expect(await auth.ready()).toMatchObject({ mode: 'anonymous', logoutState: 'unavailable' })
    expect(auth.getSnapshot().session).toBeUndefined()
    spy.mockRestore()
  })

  it('Google 승인 결과를 게시하기 직전 표식이 바뀌면 보호 세션을 열지 않는다', async () => {
    const auth = createAdminSession()
    await auth.ready()
    const original = adminLogoutBarrier.settleGeneration.bind(adminLogoutBarrier)
    vi.spyOn(adminLogoutBarrier, 'settleGeneration').mockImplementation((generation) => {
      const settled = original(generation)
      queueMicrotask(() => {
        window.localStorage.setItem(
          'bjj.admin.logout.guard',
          `pending:${crypto.randomUUID()}`.padEnd(128, ' '),
        )
      })
      return settled
    })
    await auth.loginGoogle('synthetic-credential', 'synthetic-nonce')
    expect(auth.getSnapshot()).toMatchObject({ mode: 'anonymous', logoutState: 'unavailable' })
    expect(auth.getSnapshot().session).toBeUndefined()
  })

  it('Google 응답 시간이 초과되면 잠금 안의 늦은 성공으로 로그인하지 않는다', async () => {
    vi.useFakeTimers()
    const auth = createAdminSession()
    await auth.ready()
    const response = deferred<AdminSession>()
    vi.mocked(adminAuth.login).mockReturnValueOnce(response.promise)
    const signingIn = auth.loginGoogle('synthetic-credential', 'synthetic-nonce')
    await vi.advanceTimersByTimeAsync(0)
    expect(requestActivity.getSnapshot()).toBe(true)
    await vi.advanceTimersByTimeAsync(15_000)
    await signingIn
    expect(requestActivity.getSnapshot()).toBe(false)
    expect(auth.getSnapshot()).toMatchObject({ mode: 'anonymous', loginState: 'unavailable' })
    response.resolve(SESSION)
    await vi.advanceTimersByTimeAsync(0)
    expect(auth.getSnapshot()).toMatchObject({ mode: 'anonymous', loginState: 'unavailable' })
    const next = createAdminSession()
    expect(await next.ready()).toMatchObject({ mode: 'anonymous', loginState: 'unavailable' })
  })

  it('다른 창의 Google 처리가 끝나지 않으면 안내를 15초 뒤 확인 불가로 바꾼다', async () => {
    vi.useFakeTimers()
    expect(adminLogoutBarrier.prepare()).toBe(true)
    expect(adminLogoutBarrier.advanceGeneration()).toBeTruthy()
    const peer = createAdminSession()
    expect(await peer.ready()).toMatchObject({ mode: 'anonymous', loginState: 'pending' })
    await vi.advanceTimersByTimeAsync(15_000)
    expect(peer.getSnapshot()).toMatchObject({ mode: 'anonymous', loginState: 'unavailable' })
    expect(adminAuth.session).not.toHaveBeenCalled()
  })

  it('다른 창의 안전한 실패가 확정되면 시간 초과 안내를 해제한다', async () => {
    vi.useFakeTimers()
    expect(adminLogoutBarrier.prepare()).toBe(true)
    const generation = adminLogoutBarrier.advanceGeneration()
    const peer = createAdminSession()
    expect(await peer.ready()).toMatchObject({ mode: 'anonymous', loginState: 'pending' })
    await vi.advanceTimersByTimeAsync(15_000)
    expect(peer.getSnapshot().loginState).toBe('unavailable')
    expect(adminLogoutBarrier.restoreGeneration(generation ?? '', 'initial')).toBe(true)
    peer.synchronizeLogoutBarrier()
    expect(peer.getSnapshot()).toMatchObject({ mode: 'anonymous' })
    expect(peer.getSnapshot().loginState).toBeUndefined()
    expect(adminAuth.session).not.toHaveBeenCalled()
    expect(adminAuth.login).not.toHaveBeenCalled()
  })

  it('대체 표식만 남은 새 문서는 제한 시간 뒤 복구 문맥 상실을 알린다', async () => {
    vi.useFakeTimers()
    const cookies = new Map<string, string>()
    vi.stubGlobal('document', {
      get cookie() {
        return [...cookies].map(([key, value]) => `${key}=${value}`).join('; ')
      },
      set cookie(value: string) {
        const [pair, ...attributes] = value.split('; ')
        const separator = pair.indexOf('=')
        const key = pair.slice(0, separator)
        if (attributes.includes('Max-Age=0')) {
          cookies.delete(key)
          return
        }
        cookies.set(key, pair.slice(separator + 1))
      },
    })
    Object.defineProperty(window, 'location', { value: { protocol: 'http:' }, configurable: true })
    vi.stubGlobal('navigator', {
      locks: {
        request: (
          _name: string,
          options: object | (() => unknown),
          action?: (lock: object) => unknown,
        ) => (typeof options === 'function' ? options() : Promise.resolve(action?.({}))),
      },
    })
    expect(adminLogoutBarrier.prepare()).toBe(true)
    const id = adminLogoutBarrier.markFallback()
    const reloaded = createAdminSession()
    expect(await reloaded.ready()).toMatchObject({ mode: 'anonymous', logoutState: 'pending' })
    await vi.advanceTimersByTimeAsync(15_000)
    expect(reloaded.getSnapshot()).toMatchObject({ mode: 'anonymous', logoutState: 'unavailable' })
    expect(adminLogoutBarrier.read()).toBe('pending')
    expect(adminLogoutBarrier.recoveryGeneration(id ?? '')).toBe('initial')
    await reloaded.retryLogout()
    expect(adminAuth.session).not.toHaveBeenCalled()
    expect(adminAuth.login).not.toHaveBeenCalled()
    expect(adminAuth.logout).not.toHaveBeenCalled()
  })

  it('이미 시작된 다른 탭의 폐기에 합류하고 POST를 중복하지 않는다', async () => {
    const peer = createAdminSession()
    await peer.ready()
    const id = adminLogoutBarrier.mark()
    expect(id).toBeTruthy()
    await peer.logout()
    expect(peer.getSnapshot()).toMatchObject({ mode: 'anonymous', logoutState: 'pending' })
    expect(adminAuth.logout).not.toHaveBeenCalled()
    expect(adminLogoutBarrier.clear(id ?? '')).toBe(true)
    peer.synchronizeLogoutBarrier()
    expect(peer.getSnapshot()).toMatchObject({ mode: 'anonymous' })
    expect(peer.getSnapshot().logoutState).toBeUndefined()
  })

  it('쿠키 표식 접근이 거부되어도 현재 화면과 보호 범위를 즉시 닫는다', async () => {
    const auth = createAdminSession()
    await auth.ready()
    vi.spyOn(adminLogoutBarrier, 'reportUnavailable').mockReturnValue(false)
    vi.stubGlobal('document', {
      get cookie() {
        throw new Error('cookie denied')
      },
    })
    const scope = auth.getScopeSignal()
    await auth.logout()
    expect(scope.aborted).toBe(true)
    expect(auth.getSnapshot()).toMatchObject({ mode: 'anonymous', logoutState: 'unavailable' })
    expect(auth.getSnapshot().session).toBeUndefined()
    expect(adminAuth.logout).not.toHaveBeenCalled()
  })

  it('시간 초과 뒤 쿠키 미변경이 확정된 Google 오류는 시작 탭에 재시도 안내를 복구한다', async () => {
    vi.useFakeTimers()
    const auth = createAdminSession()
    await auth.ready()
    let rejectLogin: (error: Error) => void = () => undefined
    vi.mocked(adminAuth.login).mockReturnValueOnce(
      new Promise((_resolve, reject) => {
        rejectLogin = reject
      }),
    )
    const signingIn = auth.loginGoogle('synthetic-credential', 'synthetic-nonce')
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(15_000)
    await signingIn
    expect(auth.getSnapshot()).toMatchObject({ mode: 'anonymous', loginState: 'unavailable' })
    rejectLogin(new AdminAuthError('INVALID_GOOGLE_TOKEN', 'Google 로그인 실패', 401))
    await vi.advanceTimersByTimeAsync(0)
    expect(auth.getSnapshot()).toMatchObject({ mode: 'anonymous', error: 'Google 로그인 실패' })
    expect(adminLogoutBarrier.generation()).toBe('initial')
  })

  it('이전 폐기 표식이 남은 새 문서에서도 공개 미리보기 설정을 읽는다', async () => {
    window.localStorage.setItem('bjj.admin.logout.pending.synthetic', 'pending')
    vi.mocked(adminAuth.configuration).mockResolvedValueOnce({
      enabled: false,
      configured: false,
      previewEnabled: true,
    })
    const auth = createAdminSession()
    expect(await auth.ready()).toMatchObject({ mode: 'preview' })
    auth.synchronizeLogoutBarrier()
    expect(auth.getSnapshot().mode).toBe('preview')
    expect(adminAuth.session).not.toHaveBeenCalled()
  })
  it('Google 쿠키 변경이 진행되는 동안 새 탭의 기존 쿠키를 승인하지 않는다', async () => {
    const auth = createAdminSession()
    await auth.ready()
    const response = deferred<AdminSession>()
    vi.mocked(adminAuth.login).mockReturnValueOnce(response.promise)
    const login = auth.loginGoogle('credential', 'nonce')
    await vi.waitFor(() => expect(adminAuth.login).toHaveBeenCalledOnce())

    const joining = createAdminSession()
    expect(await joining.ready()).toMatchObject({ mode: 'anonymous', loginState: 'pending' })
    expect(adminAuth.session).toHaveBeenCalledTimes(1)

    response.resolve(SESSION)
    await login
    expect(auth.getSnapshot()).toMatchObject({ mode: 'authenticated', session: SESSION })
  })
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
    const approved = await checking
    expect(approved).toEqual({
      mode: 'authenticated',
      epoch: 2,
      session: SESSION,
      navigationApproval: true,
    })
    expect(auth.getSnapshot()).toEqual({ mode: 'authenticated', epoch: 1, session: SESSION })
    auth.commitNavigation(approved.epoch)
    expect(auth.getSnapshot()).toBe(approved)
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
    expect(result).toEqual({
      mode: 'authenticated',
      epoch: 2,
      session: updated,
      navigationApproval: true,
    })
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
    expect(auth.getSnapshot()).toEqual({ mode: 'anonymous', epoch: 3, logoutState: 'pending' })
    expect(previousScope.aborted).toBe(true)
    expect(refreshSignal?.aborted).toBe(true)
    await signingOut
    oldSession.resolve(SESSION)
    await refreshing
    expect(auth.getSnapshot()).toEqual({ mode: 'anonymous', epoch: 3 })
    expect(adminAuth.logout).toHaveBeenCalledWith(SESSION.csrfToken)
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
    vi.mocked(adminAuth.logout).mockRejectedValue(
      new AdminAuthError('DATABASE_UNAVAILABLE', '가상 저장소 오류', 503),
    )
    const signingOut = auth.logout()
    expect(auth.getSnapshot().session).toBeUndefined()
    await signingOut
    expect(auth.getSnapshot()).toMatchObject({ mode: 'anonymous', epoch: 2, logoutState: 'failed' })
    expect(auth.getSnapshot().session).toBeUndefined()
    expect(googleIdentity.disableGoogleAutoSelect).toHaveBeenCalledOnce()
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
    expect(signal).toBeUndefined()
    expect(adminAuth.configuration).toHaveBeenCalledOnce()
    loggedOut.resolve(undefined)
    await Promise.all([signingOut, rechecking])
    expect(await waiting).toEqual({ mode: 'anonymous', epoch: 2, logoutState: 'pending' })
  })

  it('폐기 미확인 상태에서 새 인스턴스는 세션 조회와 Google 제출을 막는다', async () => {
    const auth = createAdminSession()
    await auth.ready()
    const logoutResponse = deferred<void>()
    vi.mocked(adminAuth.logout).mockReturnValue(logoutResponse.promise)
    const signingOut = auth.logout()
    const nextTab = createAdminSession()
    expect(await nextTab.ready()).toMatchObject({ mode: 'anonymous', logoutState: 'pending' })
    await nextTab.loginGoogle('synthetic-credential', 'synthetic-nonce')
    expect(adminAuth.login).not.toHaveBeenCalled()
    expect(adminAuth.session).toHaveBeenCalledOnce()
    logoutResponse.resolve(undefined)
    await signingOut
    nextTab.synchronizeLogoutBarrier()
    expect(nextTab.getSnapshot()).toMatchObject({ mode: 'anonymous' })
    expect(nextTab.getSnapshot().logoutState).toBeUndefined()
  })

  it.each(['DATABASE_UNAVAILABLE', 'AUTH_NOT_CONFIGURED'])(
    '%s 폐기 실패는 명시 재시도에서만 다시 요청한다',
    async (code) => {
      const auth = createAdminSession()
      await auth.ready()
      vi.mocked(adminAuth.logout).mockRejectedValueOnce(
        new AdminAuthError(code, '가상 저장소 오류', 503),
      )
      await auth.logout()
      expect(auth.getSnapshot()).toMatchObject({ mode: 'anonymous', logoutState: 'failed' })
      expect(adminAuth.logout).toHaveBeenCalledTimes(1)
      await auth.retryLogout()
      expect(adminAuth.logout).toHaveBeenCalledTimes(2)
      expect(auth.getSnapshot()).toEqual({ mode: 'anonymous', epoch: 2 })
    },
  )

  it('전송 전에 오프라인임이 확인되면 안전한 명시 재시도만 허용한다', async () => {
    const auth = createAdminSession()
    await auth.ready()
    vi.stubGlobal('navigator', {
      onLine: false,
      locks: { request: (_name: string, action: () => unknown) => action() },
    })
    await auth.logout()
    expect(auth.getSnapshot()).toMatchObject({ mode: 'anonymous', logoutState: 'failed' })
    expect(adminAuth.logout).not.toHaveBeenCalled()
    vi.stubGlobal('navigator', {
      onLine: true,
      locks: { request: (_name: string, action: () => unknown) => action() },
    })
    await auth.retryLogout()
    expect(adminAuth.logout).toHaveBeenCalledOnce()
  })

  it('폐기 확인이 아닌 200 응답이면 표식과 보호 제한을 유지한다', async () => {
    const auth = createAdminSession()
    await auth.ready()
    vi.mocked(adminAuth.logout).mockRejectedValueOnce(
      new AdminAuthError('REQUEST_FAILED', '확인 불가', 200),
    )
    await auth.logout()
    expect(auth.getSnapshot()).toMatchObject({ mode: 'anonymous', logoutState: 'unavailable' })
    const next = createAdminSession()
    expect(await next.ready()).toMatchObject({ mode: 'anonymous', logoutState: 'unavailable' })
    expect(adminAuth.session).toHaveBeenCalledOnce()
  })

  it('새 쿠키 회차가 시작되면 이전 CSRF를 보내지 않고 복구 미확인으로 닫는다', async () => {
    const auth = createAdminSession()
    await auth.ready()
    window.localStorage.setItem('bjj.admin.cookie-generation', 'synthetic-new-generation')
    await auth.logout()
    expect(adminAuth.logout).not.toHaveBeenCalled()
    expect(auth.getSnapshot()).toMatchObject({ mode: 'anonymous', logoutState: 'unavailable' })
    await auth.retryLogout()
    expect(adminAuth.logout).not.toHaveBeenCalled()
  })

  it('잠금 미지원은 가상 미리보기를 막지 않지만 실제 인증은 차단한다', async () => {
    vi.stubGlobal('navigator', {})
    const configuration = deferred<AdminAuthConfiguration>()
    vi.mocked(adminAuth.configuration).mockReturnValueOnce(configuration.promise)
    const preview = createAdminSession()
    const waiting = preview.ready()
    preview.synchronizeLogoutBarrier()
    configuration.resolve({
      enabled: false,
      configured: false,
      previewEnabled: true,
    })
    expect(await waiting).toMatchObject({ mode: 'preview' })
    preview.synchronizeLogoutBarrier()
    expect(preview.getSnapshot().mode).toBe('preview')
    const real = createAdminSession()
    expect(await real.ready()).toMatchObject({ mode: 'anonymous', logoutState: 'unavailable' })
    expect(adminAuth.session).not.toHaveBeenCalled()
  })

  it('저장소를 사용할 수 없어도 미리보기는 열고 실제 인증은 차단한다', async () => {
    vi.stubGlobal('window', {
      get localStorage() {
        throw new Error('storage unavailable')
      },
    })
    vi.mocked(adminAuth.configuration).mockResolvedValueOnce({
      enabled: false,
      configured: false,
      previewEnabled: true,
    })
    expect(await createAdminSession().ready()).toMatchObject({ mode: 'preview' })
    expect(await createAdminSession().ready()).toMatchObject({
      mode: 'anonymous',
      logoutState: 'unavailable',
    })
    expect(adminAuth.session).not.toHaveBeenCalled()
  })

  it('폐기 결과가 불명확하면 새 인스턴스도 명시 재시도 없이 보호를 유지한다', async () => {
    const auth = createAdminSession()
    await auth.ready()
    vi.mocked(adminAuth.logout).mockRejectedValueOnce(new Error('ambiguous network failure'))
    await auth.logout()
    expect(auth.getSnapshot()).toMatchObject({ mode: 'anonymous', logoutState: 'unavailable' })
    await auth.retryLogout()
    expect(adminAuth.logout).toHaveBeenCalledTimes(1)
    const reloaded = createAdminSession()
    expect(await reloaded.ready()).toMatchObject({ mode: 'anonymous', logoutState: 'unavailable' })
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
