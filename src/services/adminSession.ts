import type { AdminSession } from '../domain/admin'
import { AdminAuthError, adminAuth } from './adminAuth'
import { disableGoogleAutoSelect } from './googleIdentity'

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
    if (error instanceof AdminAuthError && error.status === 401) return { mode: 'anonymous' }
    return { mode: 'error', error: errorMessage(error) }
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
  let scope = new AbortController()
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

  function start(
    mode: AuthState['mode'],
    execute: (signal: AbortSignal) => Promise<ResolvedAuthState>,
  ): Promise<void> {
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

  function invalidateAccess(expectedEpoch: number, message: string): void {
    if (snapshot.epoch !== expectedEpoch) return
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
    subscribe(listener: () => void) {
      subscribers.add(listener)
      return () => {
        subscribers.delete(listener)
      }
    },
    getScopeSignal: () => scope.signal,
    ready,
    refreshSession,
    loginGoogle,
    logout,
    invalidateAccess,
  }
}

export const adminSession = createAdminSession()
