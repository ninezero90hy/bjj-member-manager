import { createAdminAccountStore } from './auth/accounts.ts'
import { requireAdminBranchAccess } from './auth/branch-access.ts'
import { authJson, type AuthEnvironment } from './auth/http.ts'
import { createAdminManagementStore } from './auth/management.ts'
import { adminManagementResponse } from './auth/management-router.ts'
import { createAuthQueryMetrics } from './auth/query-metrics.ts'
import { adminAuthResponse } from './auth/router.ts'
import { createGoogleVerifier, type GoogleJwksObservation } from './auth/google.ts'
import { createAdminSessionStore } from './auth/sessions.ts'
import { createD1PreviewReader, previewResponse, type PreviewEnvironment } from './preview.ts'

type MeasurementEnvironment = AuthEnvironment &
  PreviewEnvironment & { AUTH_MEASUREMENT_ENABLED?: string }

function unavailable() {
  return authJson(
    { code: 'MEASUREMENT_NOT_CONFIGURED', message: '가상 관리자 계측 환경을 확인해주세요.' },
    503,
  )
}

/** 자격 증명·키 본문 없이 고정 순서의 공개 캐시 상태만 짧은 개발 헤더에 담는다. */
function jwksObservationHeader(observation: GoogleJwksObservation): string {
  return JSON.stringify([
    1,
    observation.cacheInstanceId,
    observation.cacheStateBefore,
    Number(observation.freshBefore),
    Number(observation.freshAfter),
    Number(observation.reloadingBefore),
    Number(observation.reloadingAfter),
    Number(observation.hasLoadedBefore),
    Number(observation.hasLoadedAfter),
    observation.lastSuccessfulKeyResolutionAtBefore,
    observation.lastSuccessfulKeyResolutionAtAfter,
    Number(observation.keyResolved),
    Number(observation.concurrent),
  ])
}

/** 별도 개발 Worker에서만 현재 인증·지점 조회 코드의 D1 소비량을 집계한다. Google 검증은 교체하지 않는다. */
export default {
  async fetch(request: Request, environment: MeasurementEnvironment): Promise<Response> {
    const database = environment.DB
    if (
      !database ||
      !['development', 'test'].includes(environment.APP_ENV ?? '') ||
      environment.AUTH_MEASUREMENT_ENABLED !== 'true' ||
      environment.AUTH_ENABLED !== 'true' ||
      environment.PREVIEW_ENABLED !== 'true'
    )
      return unavailable()

    const metrics = createAuthQueryMetrics()
    try {
      const reader = createD1PreviewReader(database, metrics.observe)
      // 인증 경로도 가상 DB에만 열며 이 보호 조회의 비용을 요청 합계에 포함한다.
      const fixture = await reader.context('')
      if (!fixture.referenceDate) return unavailable()

      const path = new URL(request.url).pathname
      const sessions = createAdminSessionStore(database, metrics.observe)
      const accounts = createAdminAccountStore(database, metrics.observe)
      const management = createAdminManagementStore(database, metrics.observe)
      let jwksObservation: GoogleJwksObservation | undefined
      const verifyGoogle = createGoogleVerifier({
        observeJwks: (observation) => {
          jwksObservation = observation
        },
      })
      const response = await routeMeasurementRequest()
      // 실패한 D1 호출에는 완전한 meta가 없을 수 있으므로 일부 합계를 전체처럼 반환하지 않는다.
      if (response.status >= 500) return response
      response.headers.set('X-Bjj-D1-Queries', String(metrics.totals.queries))
      response.headers.set('X-Bjj-D1-Rows-Read', String(metrics.totals.rowsRead))
      response.headers.set('X-Bjj-D1-Rows-Written', String(metrics.totals.rowsWritten))
      response.headers.set('X-Bjj-D1-Sql-Ms', String(metrics.totals.sqlDurationMs))
      if (jwksObservation)
        response.headers.set('X-Bjj-Google-Jwks', jwksObservationHeader(jwksObservation))
      return response

      async function routeMeasurementRequest(): Promise<Response> {
        if (path === '/api/admin/admins' || path.startsWith('/api/admin/admins/'))
          return adminManagementResponse(request, environment, {
            sessions,
            management,
          })
        if (path.startsWith('/api/admin/'))
          return adminAuthResponse(request, environment, {
            sessions,
            accounts,
            verifyGoogle,
          })
        if (path === '/api/preview' || path.startsWith('/api/preview/'))
          return previewResponse(request, environment, reader, (branchId) =>
            requireAdminBranchAccess(request, environment, branchId, { sessions }),
          )
        if (path === '/api/runtime/health' && request.method === 'GET')
          return authJson({
            status: 'ok',
            environment: environment.APP_ENV,
            synthetic: true,
            database: { connected: true },
          })
        return authJson({ code: 'NOT_FOUND', message: '경로를 찾을 수 없습니다.' }, 404)
      }
    } catch {
      return authJson(
        { code: 'MEASUREMENT_UNAVAILABLE', message: '가상 관리자 계측을 완료하지 못했습니다.' },
        503,
      )
    }
  },
}
