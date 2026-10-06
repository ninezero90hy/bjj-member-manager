import { createGoogleSigningKeySet, GOOGLE_JWKS_CACHE_MILLISECONDS } from './auth/google.ts'

const TTL_BOUNDARY_MARGIN_MILLISECONDS = 1000
const HEARTBEAT_MILLISECONDS = 30_000
type SigningKeySet = ReturnType<typeof createGoogleSigningKeySet>
type ProbeDependencies = {
  createKeySet?: () => SigningKeySet
  cacheInstanceId?: string
  onKeyResolved?: () => void
  sleep?: (milliseconds: number) => Promise<void>
}

function sleep(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds))
}

/** 한 응답 연결 안에서 공개키 resolver의 실제 TTL 만료·자동 갱신만 관측한다. 인증·D1은 다루지 않는다. */
export function googleKeyLifecycleResponse(dependencies: ProbeDependencies = {}): Response {
  const keySet = (dependencies.createKeySet ?? createGoogleSigningKeySet)()
  const wait = dependencies.sleep ?? sleep
  const encoder = new TextEncoder()
  const cacheInstanceId = dependencies.cacheInstanceId ?? crypto.randomUUID()
  let cancelled = false
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      function emit(phase: string, freshBefore: boolean, freshAfter: boolean) {
        controller.enqueue(
          encoder.encode(
            JSON.stringify({ phase, cacheInstanceId, at: Date.now(), freshBefore, freshAfter }) +
              '\n',
          ),
        )
      }
      try {
        const freshBefore = keySet.fresh
        await keySet.reload()
        if (cancelled) return
        const loadedAt = Date.now()
        emit('initial-fetch', freshBefore, keySet.fresh)
        const key = keySet.jwks()?.keys.find((candidate) => candidate.kty === 'RSA')
        if (!key || typeof key.kid !== 'string') throw new Error('Public RSA key unavailable')
        await keySet({ alg: 'RS256', kid: key.kid })
        dependencies.onKeyResolved?.()
        if (cancelled) return
        emit('warm-resolution', true, keySet.fresh)
        const expiresAfter = loadedAt + GOOGLE_JWKS_CACHE_MILLISECONDS
        while (Date.now() <= expiresAfter + TTL_BOUNDARY_MARGIN_MILLISECONDS) {
          await wait(HEARTBEAT_MILLISECONDS)
          if (cancelled) return
          emit('waiting', keySet.fresh, keySet.fresh)
        }
        const expiredBefore = keySet.fresh
        await keySet({ alg: 'RS256', kid: key.kid })
        dependencies.onKeyResolved?.()
        if (cancelled) return
        emit('ttl-resolution', expiredBefore, keySet.fresh)
        controller.close()
      } catch {
        if (cancelled) return
        emit('probe-failed', keySet.fresh, keySet.fresh)
        controller.close()
      }
    },
    cancel() {
      cancelled = true
    },
  })
  return new Response(body, {
    headers: { 'Content-Type': 'application/x-ndjson', 'Cache-Control': 'no-store' },
  })
}

/** 별도 임시 개발 Worker의 고정 공개키 probe만 허용한다. 운영 entry와 연결하지 않는다. */
export default {
  fetch(request: Request, environment: { APP_ENV?: string; GOOGLE_KEY_PROBE_ENABLED?: string }) {
    if (environment.APP_ENV !== 'development' || environment.GOOGLE_KEY_PROBE_ENABLED !== 'true')
      return new Response(null, { status: 503 })
    if (new URL(request.url).pathname !== '/public-key-lifecycle')
      return new Response(null, { status: 404 })
    if (request.method !== 'GET') return new Response(null, { status: 405 })
    return googleKeyLifecycleResponse()
  },
}
