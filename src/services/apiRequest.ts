import { publishMaintenanceResponse } from './maintenanceStatus'
import { requestActivity } from './requestActivity'
import { adminLogoutBarrier } from './adminLogoutBarrier'

export const API_RESPONSE_TIMEOUT_MS = 15_000
const UNAVAILABLE_MESSAGE =
  '서비스 응답을 확인하지 못했습니다. 연결 상태를 확인한 뒤 다시 시도해주세요.'

type ProtectedScope = { active: () => boolean; reject: () => void; deny: () => void }
let captureProtectedScope: ((signal?: AbortSignal | null) => ProtectedScope | undefined) | undefined
let isProtectedNavigationPending: ((signal?: AbortSignal | null) => boolean) | undefined
let isPreviewSession: (() => boolean) | undefined

export function connectPreviewSession(isPreview: () => boolean) {
  isPreviewSession = isPreview
}

/** 관리자 인증 저장소가 보호 요청의 현재 범위를 연결한다. */
export function connectProtectedRequests(
  capture: (signal?: AbortSignal | null) => ProtectedScope | undefined,
) {
  captureProtectedScope = capture
}

/** 인증 확인 중 이전 화면에서 발생한 보호 요청을 전달하지 않는다. */
export function connectProtectedNavigationGate(pending: (signal?: AbortSignal | null) => boolean) {
  isProtectedNavigationPending = pending
}

/** 확인된 세션 거절은 일반 재확인이나 저장 미확정으로 취급하지 않는다. */
export class ProtectedSessionRejected extends Error {
  constructor() {
    super('관리자 로그인이 필요합니다.')
    this.name = 'ProtectedSessionRejected'
  }
}

function isProtectedRequest(path: string, options: RequestInit): boolean {
  if (
    path.startsWith('/api/admin/') &&
    !path.startsWith('/api/admin/auth/') &&
    path !== '/api/admin/me'
  )
    return true
  if (!path.startsWith('/api/preview/branches/')) return false
  if (/^\/api\/preview\/branches\/[^/]+\/kiosk(?:\?|$)/u.test(path)) return false
  return new Headers(options.headers).has('X-Bjj-Admin-Version')
}

function isSessionRejection(status: number, body: unknown): boolean {
  return (
    status === 401 &&
    body !== null &&
    typeof body === 'object' &&
    !Array.isArray(body) &&
    'code' in body &&
    (body.code === 'AUTH_REQUIRED' || body.code === 'SESSION_EXPIRED')
  )
}

/** 확인된 권한 거절은 같은 업무 요청을 자동 재전송하지 않는다. */
export class ProtectedAccessRejected extends Error {
  constructor() {
    super('관리자 권한을 확인하지 못했습니다.')
    this.name = 'ProtectedAccessRejected'
  }
}

function isAccessRejection(status: number, body: unknown): boolean {
  if (status === 403) return true
  return (
    status === 409 &&
    body !== null &&
    typeof body === 'object' &&
    !Array.isArray(body) &&
    'code' in body &&
    body.code === 'ADMIN_ACCESS_CHANGED'
  )
}

/** 플랫폼 원문·비 JSON 오류를 인증 거절이나 저장 확정 결과로 취급하지 않는다. */
export class ApiUnavailableError extends Error {
  readonly status: number
  constructor(status = 0) {
    super(UNAVAILABLE_MESSAGE)
    this.name = 'ApiUnavailableError'
    this.status = status
  }
}

function hasApiErrorCode(body: unknown): boolean {
  return (
    body !== null &&
    typeof body === 'object' &&
    !Array.isArray(body) &&
    'code' in body &&
    typeof body.code === 'string' &&
    /^[A-Z][A-Z0-9_]{1,80}$/u.test(body.code)
  )
}

/** 기본 요청은 헤더와 본문에 제한 시간을 적용한다. null은 호출자가 수명을 관리한다. */
export async function requestApi(
  path: string,
  options: RequestInit = {},
  activity = true,
  deadline: number | null = API_RESPONSE_TIMEOUT_MS,
) {
  const signal = options.signal
  const protectedRequest = isProtectedRequest(path, options)
  const protectedScope = protectedRequest ? captureProtectedScope?.(signal) : undefined
  const logoutPending = () => {
    if (typeof window === 'undefined') return false
    if (path.startsWith('/api/preview/') && isPreviewSession?.()) return false
    const barrier = adminLogoutBarrier.read()
    return (
      barrier === 'pending' ||
      (barrier === 'unavailable' && !path.startsWith('/api/preview/')) ||
      (barrier === 'clear' && !adminLogoutBarrier.generation())
    )
  }
  const stale = () =>
    protectedRequest &&
    (logoutPending() ||
      (protectedScope && (!protectedScope.active() || isProtectedNavigationPending?.(signal))))
  if (protectedScope && !protectedScope.active())
    throw new DOMException('이전 인증 범위의 요청입니다.', 'AbortError')
  if (
    protectedRequest &&
    (logoutPending() || (protectedScope && isProtectedNavigationPending?.(signal)))
  )
    throw new DOMException('이동 중 보호 요청을 취소했습니다.', 'AbortError')
  if (signal?.aborted) throw new DOMException('요청을 취소했습니다.', 'AbortError')
  const controller = new AbortController()
  const cancel = () => controller.abort()
  signal?.addEventListener('abort', cancel, { once: true })
  const interrupted = new Promise<never>((_, reject) => {
    controller.signal.addEventListener('abort', () => reject(new ApiUnavailableError()), {
      once: true,
    })
  })
  const timeout = deadline === null ? undefined : setTimeout(cancel, deadline)
  const readResponse = async () => {
    const response = await fetch(path, {
      ...options,
      ...(protectedScope ? { redirect: 'error' } : {}),
      signal: controller.signal,
    })
    if (!response.ok && !response.headers.get('Content-Type')?.includes('application/json'))
      throw new ApiUnavailableError(response.status)
    const body: unknown =
      response.status === 204 ? undefined : await response.json().catch(() => undefined)
    publishMaintenanceResponse(response.status, body)
    if (!response.ok && !hasApiErrorCode(body)) throw new ApiUnavailableError(response.status)
    return { response, body }
  }
  const finishActivity = activity ? requestActivity.start() : () => undefined
  try {
    const result = await Promise.race([readResponse(), interrupted])
    if (stale()) throw new DOMException('이전 인증 범위의 응답입니다.', 'AbortError')
    if (
      protectedScope &&
      !controller.signal.aborted &&
      !result.response.redirected &&
      isSessionRejection(result.response.status, result.body)
    ) {
      if (protectedScope.active()) protectedScope.reject()
      throw new ProtectedSessionRejected()
    }
    if (
      protectedScope &&
      !controller.signal.aborted &&
      !result.response.redirected &&
      isAccessRejection(result.response.status, result.body)
    ) {
      if (protectedScope.active()) protectedScope.deny()
      throw new ProtectedAccessRejected()
    }
    return result
  } catch (failure) {
    if (signal?.aborted) throw new DOMException('요청을 취소했습니다.', 'AbortError')
    if (
      failure instanceof ApiUnavailableError ||
      failure instanceof ProtectedSessionRejected ||
      failure instanceof ProtectedAccessRejected
    ) {
      if (stale() && failure instanceof ApiUnavailableError)
        throw new DOMException('이전 인증 범위의 응답입니다.', 'AbortError')
      throw failure
    }
    if (stale()) throw new DOMException('이전 인증 범위의 응답입니다.', 'AbortError')
    throw new ApiUnavailableError()
  } finally {
    clearTimeout(timeout)
    signal?.removeEventListener('abort', cancel)
    finishActivity()
  }
}
