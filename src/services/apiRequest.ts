import { requestActivity } from './requestActivity'

export const API_RESPONSE_TIMEOUT_MS = 15_000
const UNAVAILABLE_MESSAGE =
  '서비스 응답을 확인하지 못했습니다. 연결 상태를 확인한 뒤 다시 시도해주세요.'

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

/** 헤더와 응답 본문 전체를 제한 시간 내 읽고 외부 취소를 전달한다. 자동 재시도는 하지 않는다. */
export async function requestApi(path: string, options: RequestInit = {}) {
  const signal = options.signal
  if (signal?.aborted) throw new DOMException('요청을 취소했습니다.', 'AbortError')
  const controller = new AbortController()
  const cancel = () => controller.abort()
  signal?.addEventListener('abort', cancel, { once: true })
  const interrupted = new Promise<never>((_, reject) => {
    controller.signal.addEventListener('abort', () => reject(new ApiUnavailableError()), {
      once: true,
    })
  })
  const timeout = setTimeout(cancel, API_RESPONSE_TIMEOUT_MS)
  const readResponse = async () => {
    const response = await fetch(path, { ...options, signal: controller.signal })
    if (!response.ok && !response.headers.get('Content-Type')?.includes('application/json'))
      throw new ApiUnavailableError(response.status)
    const body: unknown =
      response.status === 204 ? undefined : await response.json().catch(() => undefined)
    if (!response.ok && !hasApiErrorCode(body)) throw new ApiUnavailableError(response.status)
    return { response, body }
  }
  const finishActivity = requestActivity.start()
  try {
    return await Promise.race([readResponse(), interrupted])
  } catch (failure) {
    if (signal?.aborted) throw new DOMException('요청을 취소했습니다.', 'AbortError')
    if (failure instanceof ApiUnavailableError) throw failure
    throw new ApiUnavailableError()
  } finally {
    clearTimeout(timeout)
    signal?.removeEventListener('abort', cancel)
    finishActivity()
  }
}
