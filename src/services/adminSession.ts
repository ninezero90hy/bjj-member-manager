import type { AdminSession } from '../domain/admin'
import { AdminAuthError, adminAuth } from './adminAuth'
import { disableGoogleAutoSelect } from './googleIdentity'
import { connectProtectedRequests } from './apiRequest'

export type AuthState = {
  mode: 'loading' | 'preview' | 'unconfigured' | 'anonymous' | 'authenticated' | 'error'
  epoch: number
  session?: AdminSession
  error?: string
  approvalRequestId?: string
}

type ResolvedAuthState = Omit<AuthState, 'epoch'>
const AUTH_FAILURE = '관리자 로그인 상태를 확인하지 못했습니다. 다시 시도해주세요.'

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
    for (const subscriber of subscribers) subscriber()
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
    if (pending) return pending.completion
    return start('loading', resolveSession)
  }

  async function resolveReady(): Promise<AuthState> {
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
    if (revision !== navigationRevision || snapshot.epoch !== current.epoch)
      throw new DOMException('이전 이동의 인증 결과입니다.', 'AbortError')
    const result = { ...next, epoch: current.epoch + 1 }
    if (result.mode === 'authenticated') {
      let settle: () => void = () => undefined
      const settled = new Promise<void>((resolve) => {
        settle = resolve
      })
      const cancel = () => discardCandidate()
      candidate = { state: result, signal, cancel, settled, settle }
      signal.addEventListener('abort', cancel, { once: true })
      if (signal.aborted) cancel()
      signal.throwIfAborted()
      return result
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
    return (snapshot === state || candidate?.state === state) && !scope.signal.aborted
  }

  function registerRouteSignal(state: AuthState, signal: AbortSignal) {
    if (candidate?.state === state) routeSignals.set(signal, state)
  }

  function loginGoogle(credential: string, nonce: string): Promise<void> {
    return start('anonymous', async (signal) => {
      try {
        const session = await adminAuth.login(credential, nonce, signal)
        return { mode: 'authenticated', session }
      } catch (error) {
        return {
          mode: 'anonymous',
          error: errorMessage(error),
          approvalRequestId:
            error instanceof AdminAuthError && error.code === 'ADMIN_APPROVAL_REQUIRED'
              ? error.requestId
              : undefined,
        }
      }
    })
  }

  function logout(): Promise<void> {
    const csrfToken = snapshot.session?.csrfToken ?? pending?.csrfToken
    return start('loading', async (signal) => {
      try {
        if (csrfToken) await adminAuth.logout(csrfToken, signal)
        if (signal.aborted) return { mode: 'anonymous' }
        disableGoogleAutoSelect()
        return { mode: 'anonymous' }
      } catch (error) {
        return { mode: 'error', error: errorMessage(error) }
      }
    })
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
    endSession,
    invalidateAccess,
  }
}

export const adminSession = createAdminSession()
connectProtectedRequests((signal) => {
  const state = adminSession.stateForSignal(signal)
  if (state.mode !== 'authenticated') return
  const scope = adminSession.getScopeSignal()
  return {
    active: () => !scope.aborted && adminSession.isCurrentApproval(state),
    reject: () => adminSession.endSession(state.epoch),
    deny: () =>
      adminSession.invalidateAccess(
        state.epoch,
        '관리 권한을 확인하지 못했습니다. 다시 확인해주세요.',
      ),
  }
})
