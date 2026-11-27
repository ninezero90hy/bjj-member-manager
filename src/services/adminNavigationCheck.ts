import { adminSession, type AuthState } from './adminSession'

/** 같은 라우터 요청의 보호 loader가 하나의 확인 결과를 공유한다. */
export function createAdminNavigationCheck(verify: (signal: AbortSignal) => Promise<AuthState>) {
  const checks = new WeakMap<Request, Promise<AuthState>>()

  function check(request: Request): Promise<AuthState> {
    const existing = checks.get(request)
    if (existing) return existing
    const result = Promise.resolve().then(async () => {
      request.signal.throwIfAborted()
      const state = await verify(request.signal)
      request.signal.throwIfAborted()
      return state
    })
    checks.set(request, result)
    return result
  }
  return Object.assign(check, {
    lookup: (request: Request) => checks.get(request),
  })
}

const listeners = new Set<() => void>()
let pendingChecks = 0
function publish() {
  for (const listener of listeners) listener()
}

export const navigationAuthActivity = {
  subscribe(listener: () => void) {
    listeners.add(listener)
    return () => listeners.delete(listener)
  },
  getSnapshot: () => pendingChecks > 0,
}

const checkNavigation = createAdminNavigationCheck(async (signal) => {
  pendingChecks += 1
  publish()
  let active = true
  function finish() {
    if (!active) return
    active = false
    pendingChecks -= 1
    publish()
  }
  signal.addEventListener('abort', finish, { once: true })
  try {
    return await adminSession.verifyNavigation(signal)
  } finally {
    signal.removeEventListener('abort', finish)
    finish()
  }
})

const navigationContexts = new WeakMap<
  object,
  { request: Request; confirmation: Promise<AuthState> }
>()
let activeNavigation: { request: Request; confirmation: Promise<AuthState> } | undefined

/** 상위 loader가 현재 이동의 확인을 먼저 등록한다. */
export function beginAdminNavigation(request: Request, context?: object): Promise<AuthState> {
  const current = checkNavigation(request)
  if (context) navigationContexts.set(context, { request, confirmation: current })
  activeNavigation = { request, confirmation: current }
  function clear() {
    if (activeNavigation?.confirmation === current) activeNavigation = undefined
    request.signal.removeEventListener('abort', clear)
  }
  request.signal.addEventListener('abort', clear, { once: true })
  void current.then(async (state) => {
    try {
      await adminSession.waitForCommitted(state, request.signal)
    } catch {
      // 취소된 이동은 독립 fetcher에 전달하지 않는다.
    } finally {
      clear()
    }
  }, clear)
  return current
}

/** 보호 loader와 fetcher는 진행 중인 확인이 끝나기 전에 업무 요청을 시작하지 않는다. */
export async function readyForAdminRoute(request: Request, context?: object): Promise<AuthState> {
  request.signal.throwIfAborted()
  const own = checkNavigation.lookup(request)
  if (own) return own
  const shared = context && navigationContexts.get(context)
  if (shared)
    return waitForIndependentCaller(shared.confirmation, request.signal, shared.request.signal)
  while (activeNavigation) {
    const pending = activeNavigation
    try {
      const state = await waitForIndependentCaller(
        pending.confirmation,
        request.signal,
        pending.request.signal,
      )
      const committed = await adminSession.waitForCommitted(state, request.signal)
      request.signal.throwIfAborted()
      if (activeNavigation && activeNavigation !== pending) continue
      return committed
    } catch (error) {
      request.signal.throwIfAborted()
      if (!pending.request.signal.aborted) throw error
    }
  }
  return adminSession.ready(request.signal)
}

function waitForIndependentCaller<Value>(
  promise: Promise<Value>,
  signal: AbortSignal,
  navigationSignal: AbortSignal,
) {
  return new Promise<Value>((resolve, reject) => {
    const cleanup = () => {
      signal.removeEventListener('abort', cancel)
      navigationSignal.removeEventListener('abort', cancel)
    }
    const cancel = () => {
      cleanup()
      reject(new DOMException('요청을 취소했습니다.', 'AbortError'))
    }
    signal.addEventListener('abort', cancel, { once: true })
    navigationSignal.addEventListener('abort', cancel, { once: true })
    if (signal.aborted || navigationSignal.aborted) cancel()
    void promise.then(resolve, reject).finally(cleanup)
  })
}
