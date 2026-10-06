import measurement from './admin-auth-measurement.ts'
import { googleKeyLifecycleResponse } from './google-key-lifecycle-probe.ts'
import { googleSigningKeyCacheForMeasurement } from './auth/google.ts'

/** 기존 개발 측정 출처에서만 임시 공개키 스트림을 제공하며 인증 경로는 그대로 위임한다. */
export default {
  fetch(
    request: Request,
    environment: Parameters<typeof measurement.fetch>[1],
  ): Promise<Response> | Response {
    if (new URL(request.url).pathname !== '/api/runtime/public-key-lifecycle')
      return measurement.fetch(request, environment)
    if (
      environment.APP_ENV !== 'development' ||
      environment.AUTH_MEASUREMENT_ENABLED !== 'true' ||
      environment.AUTH_ENABLED !== 'true' ||
      environment.PREVIEW_ENABLED !== 'true'
    )
      return new Response(null, { status: 503 })
    if (request.method !== 'GET') return new Response(null, { status: 405 })
    const cache = googleSigningKeyCacheForMeasurement()
    return googleKeyLifecycleResponse({
      createKeySet: () => cache.keySet,
      cacheInstanceId: cache.cacheInstanceId,
      onKeyResolved: cache.recordKeyResolution,
    })
  },
}
