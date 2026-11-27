import type { AdminSession } from '../domain/admin'
import { AdminAuthError, adminAuth } from './adminAuth'
import { disableGoogleAutoSelect } from './googleIdentity'
import {
  API_RESPONSE_TIMEOUT_MS,
  connectProtectedRequests,
  connectPreviewSession,
} from './apiRequest'
import { adminLogoutBarrier } from './adminLogoutBarrier'
import { requestActivity } from './requestActivity'

export type AuthState = {
  mode: 'loading' | 'preview' | 'unconfigured' | 'anonymous' | 'authenticated' | 'error'
  epoch: number
  session?: AdminSession
  navigationApproval?: true
  error?: string
  approvalRequestId?: string
  logoutState?: 'pending' | 'failed' | 'unavailable'
  loginState?: 'pending' | 'unavailable'
}

type ResolvedAuthState = Omit<AuthState, 'epoch'>
const AUTH_FAILURE = '관리자 로그인 상태를 확인하지 못했습니다. 다시 시도해주세요.'
class OfflineBeforeSend extends Error {}

function preservesGoogleCookie(error: unknown): boolean {
  if (!(error instanceof AdminAuthError)) return false
  if (error.status === 403)
    return ['ADMIN_APPROVAL_REQUIRED', 'ADMIN_DISABLED', 'INVALID_ORIGIN'].includes(error.code)
  if (error.status === 401)
    return ['INVALID_LOGIN_CHALLENGE', 'INVALID_GOOGLE_TOKEN'].includes(error.code)
  if (error.status === 503)
    return ['GOOGLE_UNAVAILABLE', 'AUTH_NOT_CONFIGURED'].includes(error.code)
  return [400, 413, 415].includes(error.status) && error.code === 'INVALID_INPUT'
}

function canRetryLogout(error: unknown): boolean {
  if (error instanceof OfflineBeforeSend) return true
  return (
    error instanceof AdminAuthError &&
    error.status === 503 &&
    ['DATABASE_UNAVAILABLE', 'AUTH_NOT_CONFIGURED'].includes(error.code)
  )
}

function errorMessage(error: unknown): string {
  if (error instanceof AdminAuthError) return error.message
  return AUTH_FAILURE
}

function navigationFailure(error: unknown): ResolvedAuthState {
  if (
    error instanceof AdminAuthError &&
    error.status === 401 &&
    (error.code === 'AUTH_REQUIRED' || error.code === 'SESSION_EXPIRED')
  )
    return { mode: 'anonymous' }
  return { mode: 'error', error: errorMessage(error) }
}

function navigationSession(current: AuthState, session: AdminSession): ResolvedAuthState {
  if (
    current.session &&
    (session.admin.id !== current.session.admin.id ||
      session.admin.role !== current.session.admin.role ||
      session.admin.version !== current.session.admin.version)
  )
    return { mode: 'error', error: '관리 권한이 변경되었습니다. 다시 확인해주세요.' }
  return { mode: 'authenticated', session }
}

async function resolveSession(signal: AbortSignal): Promise<ResolvedAuthState> {
  try {
    signal.throwIfAborted()
    const configuration = await adminAuth.configuration(signal)
    signal.throwIfAborted()
    if (!configuration.enabled && configuration.previewEnabled) return { mode: 'preview' }
    if (!configuration.enabled || !configuration.configured) return { mode: 'unconfigured' }
    if (typeof window !== 'undefined' && adminLogoutBarrier.read() !== 'clear')
      return { mode: 'anonymous', logoutState: 'unavailable' }
    if (typeof window !== 'undefined' && !adminLogoutBarrier.generation())
      return {
        mode: 'anonymous',
        loginState: adminLogoutBarrier.isChanging() ? 'pending' : 'unavailable',
      }
    if (typeof window !== 'undefined') {
      const prepared = await adminLogoutBarrier.withCookieLock(async () =>
        adminLogoutBarrier.prepare(),
      )
      signal.throwIfAborted()
      if (!prepared || adminLogoutBarrier.read() !== 'clear')
        return { mode: 'anonymous', logoutState: 'unavailable' }
    }
    const session = await adminAuth.session(signal)
    return { mode: 'authenticated', session }
  } catch (error) {
    return navigationFailure(error)
  }
}

/** 개별 조회의 대기만 취소하며 여러 조회가 공유하는 인증 요청은 중단하지 않는다. */
function waitForCaller<Value>(ready: Promise<Value>, signal?: AbortSignal): Promise<Value> {
  if (!signal) return ready
  return new Promise((resolve, reject) => {
    const cancel = () => {
      signal.removeEventListener('abort', cancel)
      reject(new DOMException('요청을 취소했습니다.', 'AbortError'))
    }
    signal.addEventListener('abort', cancel, { once: true })
    if (signal.aborted) cancel()
    void ready.then(
      (state) => {
        signal.removeEventListener('abort', cancel)
        resolve(state)
      },
      (error: unknown) => {
        signal.removeEventListener('abort', cancel)
        reject(error)
      },
    )
  })
}

/** 브라우저 화면과 loader가 같은 인증 상태·확인 요청·무효화 신호를 공유한다. */
export function createAdminSession() {
  let snapshot: AuthState = { mode: 'loading', epoch: 0 }
  let initialized = false
  let navigationRevision = 0
  let publishingNavigation = false
  let approvedGeneration: string | undefined
  let blockedByMarker = false
  let logoutAttempt: { id: string; csrfToken: string; generation: string } | undefined
  let unsafeLogoutAttempt: { id: string; csrfToken: string; generation: string } | undefined
  let logoutPending: Promise<void> | undefined
  let peerLoginTimer: ReturnType<typeof setTimeout> | undefined
  let peerLogoutTimer: ReturnType<typeof setTimeout> | undefined
  let scope = new AbortController()
  let candidate:
    | {
        state: AuthState
        signal: AbortSignal
        cancel: () => void
        settled: Promise<void>
        settle: () => void
      }
    | undefined
  const routeSignals = new WeakMap<AbortSignal, AuthState>()
  let pending:
    | {
        controller: AbortController
        completion: Promise<void>
        csrfToken?: string
      }
    | undefined
  const subscribers = new Set<() => void>()

  function publish() {
    if (snapshot.logoutState !== 'pending' || logoutAttempt || unsafeLogoutAttempt) {
      clearTimeout(peerLogoutTimer)
      peerLogoutTimer = undefined
    }
    if (
      snapshot.logoutState === 'pending' &&
      !logoutAttempt &&
      !unsafeLogoutAttempt &&
      !peerLogoutTimer
    ) {
      const epoch = snapshot.epoch
      peerLogoutTimer = setTimeout(() => {
        peerLogoutTimer = undefined
        if (
          snapshot.epoch !== epoch ||
          snapshot.logoutState !== 'pending' ||
          logoutAttempt ||
          unsafeLogoutAttempt
        )
          return
        void adminLogoutBarrier
          .markOrphaned()
          .catch(() => undefined)
          .then(() => {
            if (
              snapshot.epoch !== epoch ||
              snapshot.logoutState !== 'pending' ||
              logoutAttempt ||
              unsafeLogoutAttempt
            )
              return
            if (adminLogoutBarrier.read() === 'clear') {
              synchronizeLogoutBarrier()
              return
            }
            blockedByMarker = true
            snapshot = { mode: 'anonymous', epoch, logoutState: 'unavailable' }
            publish()
          })
      }, API_RESPONSE_TIMEOUT_MS)
    }
    if (snapshot.loginState !== 'pending') {
      clearTimeout(peerLoginTimer)
      peerLoginTimer = undefined
    }
    if (snapshot.loginState === 'pending' && !peerLoginTimer) {
      const epoch = snapshot.epoch
      peerLoginTimer = setTimeout(() => {
        peerLoginTimer = undefined
        if (snapshot.epoch !== epoch || snapshot.loginState !== 'pending') return
        snapshot = { mode: 'anonymous', epoch, loginState: 'unavailable' }
        publish()
      }, API_RESPONSE_TIMEOUT_MS)
    }
    for (const subscriber of subscribers) subscriber()
  }

  function approvalIsSafe(): boolean {
    if (typeof window === 'undefined') return true
    if (
      adminLogoutBarrier.read() !== 'clear' ||
      !approvedGeneration ||
      approvedGeneration !== adminLogoutBarrier.generation()
    )
      return false
    if (!adminLogoutBarrier.prepare()) {
      adminLogoutBarrier.reportUnavailable()
      return false
    }
    return (
      adminLogoutBarrier.read() === 'clear' &&
      approvedGeneration === adminLogoutBarrier.generation()
    )
  }

  function discardCandidate() {
    const previous = candidate
    if (!previous) return
    candidate = undefined
    previous.signal.removeEventListener('abort', previous.cancel)
    previous.settle()
    scope.abort()
    scope = new AbortController()
  }

  function invalidateGeneration(kind: 'logout' | 'login' = 'logout') {
    discardCandidate()
    navigationRevision += 1
    pending?.controller.abort()
    pending = undefined
    initialized = true
    scope.abort()
    scope = new AbortController()
    const epoch = snapshot.epoch + 1
    snapshot =
      kind === 'login'
        ? {
            mode: 'anonymous',
            epoch,
            loginState: adminLogoutBarrier.isChanging() ? 'pending' : 'unavailable',
          }
        : { mode: 'anonymous', epoch, logoutState: 'unavailable' }
    publish()
    return snapshot
  }

  function start(
    mode: AuthState['mode'],
    execute: (signal: AbortSignal) => Promise<ResolvedAuthState>,
  ): Promise<void> {
    discardCandidate()
    const csrfToken = snapshot.session?.csrfToken ?? pending?.csrfToken
    pending?.controller.abort()
    initialized = true
    const controller = new AbortController()
    const epoch = snapshot.epoch + 1
    const previousScope = scope
    scope = new AbortController()
    const completion = Promise.resolve()
      .then(() => execute(controller.signal))
      .then((next) => {
        if (controller.signal.aborted || pending?.controller !== controller) return
        if (next.mode === 'authenticated' && !approvalIsSafe()) {
          scope.abort()
          snapshot = { mode: 'anonymous', epoch, logoutState: 'unavailable' }
          publish()
          return
        }
        if (
          typeof window !== 'undefined' &&
          adminLogoutBarrier.read() === 'pending' &&
          next.mode !== 'preview' &&
          next.mode !== 'unconfigured'
        ) {
          snapshot = {
            mode: 'anonymous',
            epoch,
            logoutState: adminLogoutBarrier.hasUncertain() ? 'unavailable' : 'pending',
          }
          publish()
          return
        }
        snapshot = { ...next, epoch }
        publish()
      })
      .finally(() => {
        if (pending?.controller === controller) pending = undefined
      })
    pending = { controller, completion, csrfToken }
    snapshot = { mode, epoch }
    previousScope.abort()
    publish()
    return completion
  }

  function refreshSession(): Promise<void> {
    if (
      initialized &&
      !(snapshot.mode === 'loading' && !approvedGeneration) &&
      typeof window !== 'undefined' &&
      adminLogoutBarrier.read() === 'pending'
    ) {
      synchronizeLogoutBarrier()
      return Promise.resolve()
    }
    if (pending) return pending.completion
    const generation = typeof window === 'undefined' ? 'node' : adminLogoutBarrier.generation()
    return start('loading', async (signal) => {
      const next = await resolveSession(signal)
      if (next.mode !== 'authenticated') return next
      if (
        typeof window !== 'undefined' &&
        (!generation || generation !== adminLogoutBarrier.generation())
      )
        return { mode: 'anonymous', logoutState: 'unavailable' }
      approvedGeneration = generation
      return next
    })
  }

  async function resolveReady(): Promise<AuthState> {
    if (
      initialized &&
      !(snapshot.mode === 'loading' && !approvedGeneration) &&
      typeof window !== 'undefined' &&
      adminLogoutBarrier.read() === 'pending'
    ) {
      synchronizeLogoutBarrier()
      return snapshot
    }
    if (!initialized) void refreshSession()
    while (pending) {
      const current = pending
      try {
        await waitForCaller(current.completion, current.controller.signal)
      } catch (error) {
        if (!current.controller.signal.aborted) throw error
      }
    }
    return snapshot
  }

  function ready(signal?: AbortSignal): Promise<AuthState> {
    if (signal?.aborted)
      return Promise.reject(new DOMException('요청을 취소했습니다.', 'AbortError'))
    return waitForCaller(resolveReady(), signal)
  }

  /** 보호 이동의 확인 결과를 해당 요청이 유효한 동안에만 반영한다. */
  async function verifyNavigation(signal: AbortSignal): Promise<AuthState> {
    signal.throwIfAborted()
    const initializedBeforeMove = initialized && !pending
    const current = await ready(signal)
    if (current.mode !== 'authenticated') return current
    if (typeof window !== 'undefined' && approvedGeneration !== adminLogoutBarrier.generation()) {
      return invalidateGeneration()
    }
    if (current.session && Date.parse(current.session.expiresAt) <= Date.now()) {
      endSession(current.epoch)
      return snapshot
    }
    if (!initializedBeforeMove) return current
    discardCandidate()
    const revision = ++navigationRevision
    const previousScope = scope
    scope = new AbortController()
    previousScope.abort()
    let next: ResolvedAuthState
    try {
      const session = await adminAuth.session(signal, true)
      next = navigationSession(current, session)
    } catch (error) {
      signal.throwIfAborted()
      next = navigationFailure(error)
    }
    signal.throwIfAborted()
    if (typeof window !== 'undefined' && adminLogoutBarrier.read() !== 'clear') {
      synchronizeLogoutBarrier()
      return snapshot
    }
    if (typeof window !== 'undefined' && approvedGeneration !== adminLogoutBarrier.generation()) {
      return invalidateGeneration()
    }
    if (revision !== navigationRevision || snapshot.epoch !== current.epoch)
      throw new DOMException('이전 이동의 인증 결과입니다.', 'AbortError')
    const result = { ...next, epoch: current.epoch + 1 }
    if (result.mode === 'authenticated') {
      const approval: AuthState = { ...result, navigationApproval: true }
      let settle: () => void = () => undefined
      const settled = new Promise<void>((resolve) => {
        settle = resolve
      })
      const cancel = () => discardCandidate()
      candidate = { state: approval, signal, cancel, settled, settle }
      signal.addEventListener('abort', cancel, { once: true })
      if (signal.aborted) cancel()
      signal.throwIfAborted()
      return approval
    }
    snapshot = result
    publishingNavigation = true
    try {
      publish()
    } finally {
      publishingNavigation = false
    }
    return snapshot
  }

  function commitNavigation(epoch: number) {
    if (!candidate || candidate.state.epoch !== epoch || candidate.signal.aborted) return
    if (!approvalIsSafe()) {
      invalidateGeneration()
      return
    }
    const accepted = candidate
    candidate = undefined
    accepted.signal.removeEventListener('abort', accepted.cancel)
    snapshot = accepted.state
    accepted.settle()
    publishingNavigation = true
    try {
      publish()
    } finally {
      publishingNavigation = false
    }
  }

  async function waitForCommitted(state: AuthState, signal: AbortSignal) {
    const approval = candidate
    if (!approval || approval.state !== state) return ready(signal)
    await waitForCaller(approval.settled, signal)
    signal.throwIfAborted()
    if (snapshot !== state) return ready(signal)
    return snapshot
  }

  function isCurrentApproval(state: AuthState) {
    return (
      (snapshot === state || candidate?.state === state) &&
      !scope.signal.aborted &&
      (typeof window === 'undefined' || approvedGeneration === adminLogoutBarrier.generation())
    )
  }

  function registerRouteSignal(state: AuthState, signal: AbortSignal) {
    if (candidate?.state === state) routeSignals.set(signal, state)
  }

  function loginGoogle(credential: string, nonce: string): Promise<void> {
    if (typeof window !== 'undefined' && adminLogoutBarrier.read() !== 'clear') {
      synchronizeLogoutBarrier()
      return Promise.resolve()
    }
    if (typeof window !== 'undefined' && !adminLogoutBarrier.generation()) {
      invalidateGeneration('login')
      return Promise.resolve()
    }
    return start('anonymous', async (signal) => {
      let timedOut = false
      let storageUnavailable = false
      let timer: ReturnType<typeof setTimeout> | undefined
      const attemptEpoch = snapshot.epoch
      const finishActivity = requestActivity.start()
      signal.addEventListener('abort', finishActivity, { once: true })
      try {
        const operation = adminLogoutBarrier.withCookieLock(async () => {
          if (adminLogoutBarrier.read() !== 'clear') throw new Error('로그아웃 확인이 필요합니다.')
          if (timedOut) throw new Error('로그인 확인 시간이 초과되었습니다.')
          signal.throwIfAborted()
          if (!adminLogoutBarrier.prepare()) {
            storageUnavailable = true
            throw new Error('로그인 환경을 확인하지 못했습니다.')
          }
          if (navigator.onLine === false) throw new OfflineBeforeSend()
          const previousGeneration = adminLogoutBarrier.generation()
          const generation = adminLogoutBarrier.advanceGeneration()
          if (!generation || !previousGeneration)
            throw new Error('로그인 환경을 확인하지 못했습니다.')
          let result: AdminSession
          try {
            result = await adminAuth.login(credential, nonce, signal)
          } catch (error) {
            if (preservesGoogleCookie(error)) {
              const restored = adminLogoutBarrier.restoreGeneration(generation, previousGeneration)
              if (
                restored &&
                timedOut &&
                !signal.aborted &&
                snapshot.epoch === attemptEpoch &&
                adminLogoutBarrier.read() === 'clear'
              ) {
                snapshot = {
                  mode: 'anonymous',
                  epoch: attemptEpoch,
                  error: errorMessage(error),
                  approvalRequestId: error instanceof AdminAuthError ? error.requestId : undefined,
                }
                publish()
              }
            }
            if (!preservesGoogleCookie(error))
              adminLogoutBarrier.markGenerationUncertain(generation)
            throw error
          }
          if (timedOut) {
            adminLogoutBarrier.markGenerationUncertain(generation)
            throw new Error('로그인 결과가 늦게 도착했습니다.')
          }
          if (!adminLogoutBarrier.settleGeneration(generation))
            throw new Error('로그인 결과를 확인하지 못했습니다.')
          if (adminLogoutBarrier.read() !== 'clear') throw new Error('로그아웃 확인이 필요합니다.')
          approvedGeneration = generation
          return result
        })
        const timeout = new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            timedOut = true
            reject(new Error('로그인 확인 시간이 초과되었습니다.'))
          }, API_RESPONSE_TIMEOUT_MS)
        })
        const session = await Promise.race([operation, timeout])
        return { mode: 'authenticated', session }
      } catch (error) {
        if (
          storageUnavailable ||
          (typeof window !== 'undefined' && !adminLogoutBarrier.generation())
        )
          return { mode: 'anonymous', loginState: 'unavailable' }
        return {
          mode: 'anonymous',
          error: errorMessage(error),
          approvalRequestId:
            error instanceof AdminAuthError && error.code === 'ADMIN_APPROVAL_REQUIRED'
              ? error.requestId
              : undefined,
        }
      } finally {
        clearTimeout(timer)
        signal.removeEventListener('abort', finishActivity)
        finishActivity()
      }
    })
  }

  function logout(): Promise<void> {
    const csrfToken = snapshot.session?.csrfToken ?? pending?.csrfToken
    const generation = approvedGeneration
    if (logoutPending) return logoutPending
    const existingBarrier = adminLogoutBarrier.read()
    if (existingBarrier === 'pending') {
      disableGoogleAutoSelect()
      synchronizeLogoutBarrier()
      return Promise.resolve()
    }
    const id = adminLogoutBarrier.mark(generation)
    if (
      !id &&
      generation &&
      adminLogoutBarrier.read() === 'clear' &&
      adminLogoutBarrier.wasRevoked(generation)
    ) {
      disableGoogleAutoSelect()
      synchronizeLogoutBarrier()
      return Promise.resolve()
    }
    if (
      !id &&
      generation &&
      adminLogoutBarrier.read() === 'clear' &&
      adminLogoutBarrier.generation() !== generation &&
      !adminLogoutBarrier.isChanging()
    ) {
      disableGoogleAutoSelect()
      invalidateGeneration()
      return Promise.resolve()
    }
    if (!id && adminLogoutBarrier.read() === 'pending') {
      disableGoogleAutoSelect()
      synchronizeLogoutBarrier()
      return Promise.resolve()
    }
    const fallback = !id && csrfToken && generation ? adminLogoutBarrier.markFallback() : undefined
    const canNotify =
      !id && csrfToken && generation ? adminLogoutBarrier.reportUnavailable() : false
    disableGoogleAutoSelect()
    discardCandidate()
    navigationRevision += 1
    pending?.controller.abort()
    pending = undefined
    initialized = true
    scope.abort()
    scope = new AbortController()
    const epoch = snapshot.epoch + 1
    snapshot = {
      mode: 'anonymous',
      epoch,
      logoutState:
        csrfToken && generation && (id || (fallback && canNotify)) ? 'pending' : 'unavailable',
    }
    logoutAttempt = id && csrfToken && generation ? { id, csrfToken, generation } : undefined
    unsafeLogoutAttempt =
      !id && fallback && canNotify && csrfToken && generation
        ? { id: fallback, csrfToken, generation }
        : undefined
    adminLogoutBarrier.notify()
    publish()
    return retryLogout()
  }

  function retryLogout(): Promise<void> {
    if (logoutPending) return logoutPending
    if (snapshot.logoutState === 'unavailable') return Promise.resolve()
    if (unsafeLogoutAttempt) return retryUnsafeLogout(unsafeLogoutAttempt)
    const attempt = logoutAttempt
    if (!attempt) return Promise.resolve()
    if (!adminLogoutBarrier.setStatus(attempt.id, 'pending')) {
      if (adminLogoutBarrier.read() === 'pending') {
        logoutAttempt = undefined
        synchronizeLogoutBarrier()
        return Promise.resolve()
      }
      snapshot = { mode: 'anonymous', epoch: snapshot.epoch, logoutState: 'unavailable' }
      publish()
      return Promise.resolve()
    }
    const epoch = snapshot.epoch
    snapshot = { mode: 'anonymous', epoch, logoutState: 'pending' }
    publish()
    const timer = setTimeout(() => {
      if (snapshot.epoch !== epoch) return
      adminLogoutBarrier.setStatus(attempt.id, 'uncertain')
      adminLogoutBarrier.notify()
      snapshot = { mode: 'anonymous', epoch, logoutState: 'unavailable' }
      publish()
    }, API_RESPONSE_TIMEOUT_MS)
    logoutPending = adminLogoutBarrier
      .withCookieLock(async () => {
        if (adminLogoutBarrier.generation() !== attempt.generation) {
          logoutAttempt = undefined
          if (
            adminLogoutBarrier.read() === 'clear' &&
            adminLogoutBarrier.wasRevoked(attempt.generation)
          ) {
            if (snapshot.epoch === epoch) {
              snapshot = { mode: 'anonymous', epoch }
              publish()
            }
            return
          }
          throw new Error('세션이 변경되었습니다.')
        }
        if (navigator.onLine === false) throw new OfflineBeforeSend()
        await adminAuth.logout(attempt.csrfToken)
        if (!adminLogoutBarrier.complete(attempt.id, attempt.generation))
          throw new Error('로그아웃 확인이 필요합니다.')
        logoutAttempt = undefined
        adminLogoutBarrier.notify()
        if (snapshot.epoch === epoch) {
          const barrier = adminLogoutBarrier.read()
          snapshot =
            barrier === 'clear'
              ? { mode: 'anonymous', epoch }
              : { mode: 'anonymous', epoch, logoutState: barrier }
          publish()
        }
      })
      .catch((error: unknown) => {
        if (snapshot.epoch !== epoch) return
        adminLogoutBarrier.setStatus(attempt.id, 'uncertain')
        adminLogoutBarrier.notify()
        const retryable = logoutAttempt && canRetryLogout(error)
        snapshot = { mode: 'anonymous', epoch, logoutState: retryable ? 'failed' : 'unavailable' }
        publish()
      })
      .finally(() => {
        clearTimeout(timer)
        logoutPending = undefined
      })
    return logoutPending
  }

  function retryUnsafeLogout(attempt: {
    id: string
    csrfToken: string
    generation: string
  }): Promise<void> {
    const epoch = snapshot.epoch
    snapshot = { mode: 'anonymous', epoch, logoutState: 'pending' }
    publish()
    const timer = setTimeout(() => {
      if (snapshot.epoch !== epoch) return
      snapshot = { mode: 'anonymous', epoch, logoutState: 'unavailable' }
      publish()
    }, API_RESPONSE_TIMEOUT_MS)
    logoutPending = adminLogoutBarrier
      .withRecoveryLock(async () => {
        if (adminLogoutBarrier.recoveryGeneration(attempt.id) !== attempt.generation) {
          unsafeLogoutAttempt = undefined
          throw new Error('세션이 변경되었습니다.')
        }
        if (navigator.onLine === false) throw new OfflineBeforeSend()
        await adminAuth.logout(attempt.csrfToken)
        unsafeLogoutAttempt = undefined
        const completed = adminLogoutBarrier.completeFallback(attempt.id, attempt.generation)
        if (snapshot.epoch === epoch) {
          snapshot = completed
            ? { mode: 'anonymous', epoch }
            : { mode: 'anonymous', epoch, logoutState: 'unavailable' }
          publish()
        }
      })
      .catch((error: unknown) => {
        if (snapshot.epoch !== epoch) return
        const retryable = unsafeLogoutAttempt && canRetryLogout(error)
        snapshot = { mode: 'anonymous', epoch, logoutState: retryable ? 'failed' : 'unavailable' }
        publish()
      })
      .finally(() => {
        clearTimeout(timer)
        logoutPending = undefined
      })
    return logoutPending
  }

  function synchronizeLogoutBarrier() {
    let barrier = adminLogoutBarrier.read()
    if (snapshot.mode === 'loading' && !approvedGeneration) return
    if (snapshot.mode === 'preview' || snapshot.mode === 'unconfigured') return
    if (barrier === 'clear' && approvedGeneration && !adminLogoutBarrier.prepare()) {
      adminLogoutBarrier.reportUnavailable()
      barrier = 'unavailable'
    }
    const generation = adminLogoutBarrier.generation()
    if (
      barrier === 'clear' &&
      approvedGeneration &&
      generation &&
      approvedGeneration !== generation
    ) {
      approvedGeneration = undefined
      endSession(snapshot.epoch)
      return
    }
    if (barrier === 'unavailable' && snapshot.mode === 'loading') return
    if (
      barrier === 'pending' &&
      !logoutAttempt &&
      !unsafeLogoutAttempt &&
      !adminLogoutBarrier.hasUncertain() &&
      !adminLogoutBarrier.hasFallback()
    )
      void adminLogoutBarrier.markOrphaned().catch(() => undefined)
    if (barrier === 'clear') {
      if (snapshot.loginState && generation) {
        snapshot = { mode: 'anonymous', epoch: snapshot.epoch }
        publish()
        return
      }
      if (snapshot.loginState === 'pending' && !adminLogoutBarrier.isChanging()) {
        snapshot = { mode: 'anonymous', epoch: snapshot.epoch, loginState: 'unavailable' }
        publish()
        return
      }
      if (!logoutAttempt && (snapshot.logoutState === 'pending' || blockedByMarker)) {
        blockedByMarker = false
        snapshot = { mode: 'anonymous', epoch: snapshot.epoch }
        publish()
      }
      return
    }
    if (snapshot.mode === 'anonymous' && snapshot.logoutState) {
      if (
        !logoutAttempt &&
        snapshot.logoutState === 'pending' &&
        adminLogoutBarrier.hasUncertain()
      ) {
        blockedByMarker = true
        snapshot = { mode: 'anonymous', epoch: snapshot.epoch, logoutState: 'unavailable' }
        publish()
      }
      return
    }
    discardCandidate()
    navigationRevision += 1
    pending?.controller.abort()
    pending = undefined
    initialized = true
    scope.abort()
    scope = new AbortController()
    blockedByMarker = barrier === 'pending'
    snapshot = {
      mode: 'anonymous',
      epoch: snapshot.epoch + 1,
      logoutState:
        barrier === 'pending' && !adminLogoutBarrier.hasUncertain() ? 'pending' : 'unavailable',
    }
    publish()
  }

  /** 이미 만료되었거나 거절된 현재 세션만 네트워크 없이 폐기한다. */
  function endSession(expectedEpoch: number): void {
    if (snapshot.epoch !== expectedEpoch && candidate?.state.epoch !== expectedEpoch) return
    discardCandidate()
    const previous = pending
    const previousScope = scope
    navigationRevision += 1
    pending = undefined
    initialized = true
    scope = new AbortController()
    snapshot = { mode: 'anonymous', epoch: expectedEpoch + 1 }
    previous?.controller.abort()
    previousScope.abort()
    publish()
  }

  function invalidateAccess(expectedEpoch: number, message: string): void {
    if (snapshot.epoch !== expectedEpoch && candidate?.state.epoch !== expectedEpoch) return
    discardCandidate()
    const previous = pending
    const previousScope = scope
    pending = undefined
    initialized = true
    scope = new AbortController()
    snapshot = { mode: 'error', epoch: expectedEpoch + 1, error: message }
    previous?.controller.abort()
    previousScope.abort()
    publish()
  }

  return {
    getSnapshot: () => snapshot,
    isPublishingNavigation: () => publishingNavigation,
    subscribe(listener: () => void) {
      subscribers.add(listener)
      return () => {
        subscribers.delete(listener)
      }
    },
    getScopeSignal: () => scope.signal,
    isCurrentApproval,
    registerRouteSignal,
    isApprovedRouteSignal: (signal?: AbortSignal | null) =>
      Boolean(signal && candidate && routeSignals.get(signal) === candidate.state),
    hasUncommittedNavigation: () => Boolean(candidate),
    stateForSignal: (signal?: AbortSignal | null) =>
      (signal && routeSignals.get(signal)) || snapshot,
    commitNavigation,
    waitForCommitted,
    ready,
    verifyNavigation,
    refreshSession,
    loginGoogle,
    logout,
    retryLogout,
    synchronizeLogoutBarrier,
    endSession,
    invalidateAccess,
  }
}

export const adminSession = createAdminSession()
connectPreviewSession(() => adminSession.getSnapshot().mode === 'preview')
connectProtectedRequests((signal) => {
  const state = adminSession.stateForSignal(signal)
  if (state.mode !== 'authenticated') return
  const scope = adminSession.getScopeSignal()
  return {
    active: () =>
      !scope.aborted &&
      adminSession.isCurrentApproval(state) &&
      (typeof window === 'undefined' || adminLogoutBarrier.read() === 'clear'),
    reject: () => adminSession.endSession(state.epoch),
    deny: () =>
      adminSession.invalidateAccess(
        state.epoch,
        '관리 권한을 확인하지 못했습니다. 다시 확인해주세요.',
      ),
  }
})
