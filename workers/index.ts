import { maintenanceGate } from './maintenance.ts'
import { adminDashboardResponse } from './dashboard/router.ts'
import { adminAttendanceResponse } from './attendance/admin-router.ts'
import { kioskLookupResponse } from './kiosk/router.ts'
import { kioskAttendanceResponse } from './attendance/router.ts'
import { kioskSessionResponse } from './devices/session-router.ts'
import { deviceManagementResponse } from './devices/router.ts'
import { productManagementResponse } from './products/router.ts'
import { adminAuthResponse } from './auth/router.ts'
import { memberManagementResponse } from './members/router.ts'
import { adminManagementResponse } from './auth/management-router.ts'
import { requireAdminBranchAccess } from './auth/branch-access.ts'
import type { AuthEnvironment } from './auth/http.ts'
import {
  createD1PreviewReader,
  previewResponse,
  type PreviewEnvironment,
  type PreviewQueryMetrics,
} from './preview.ts'

const RUNTIME_HEALTH_PATH = '/api/runtime/health'
const DATABASE_CONNECTION_QUERY = 'SELECT 1 AS connected'
const REQUEST_ID_HEADER = 'x-bjj-e2e-request-id'
const REQUEST_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
declare const __BJJ_E2E_REQUEST_DIAGNOSTICS__: boolean

type RuntimeEnvironment = PreviewEnvironment & AuthEnvironment

export type DatabaseConnectionDetails = {
  connected: true
  rowsRead: number
  rowsWritten: number
  sqlDurationMs: number
}

type ReadDatabaseConnection = () => Promise<DatabaseConnectionDetails>

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}) {
  return Response.json(body, {
    status,
    headers: { 'Cache-Control': 'no-store', ...headers },
  })
}

/** 업무 데이터를 읽지 않고 D1 연결과 쿼리 소비량을 확인할 때 사용한다. */
async function readDatabaseConnection(database: D1Database): Promise<DatabaseConnectionDetails> {
  const connection = await database.prepare(DATABASE_CONNECTION_QUERY).all<{ connected: number }>()
  if (!connection.success || connection.results[0]?.connected !== 1)
    throw new Error('D1 연결 확인에 실패했습니다.')

  return {
    connected: true,
    rowsRead: connection.meta.rows_read,
    rowsWritten: connection.meta.rows_written,
    sqlDurationMs: connection.meta.duration,
  }
}

/** 개발·테스트 환경의 연결 확인 요청을 처리하며 업무 API로 사용하지 않는다. */
export async function runtimeHealthResponse(
  request: Request,
  environmentName: string | undefined,
  readConnection?: ReadDatabaseConnection,
): Promise<Response> {
  if (new URL(request.url).pathname !== RUNTIME_HEALTH_PATH)
    return jsonResponse({ code: 'NOT_FOUND', message: '경로를 찾을 수 없습니다.' }, 404)
  if (request.method !== 'GET')
    return jsonResponse({ code: 'METHOD_NOT_ALLOWED', message: '지원하지 않는 요청입니다.' }, 405, {
      Allow: 'GET',
    })
  if (environmentName !== 'development' && environmentName !== 'test')
    return jsonResponse(
      { code: 'RUNTIME_NOT_CONFIGURED', message: 'Workers 개발 환경 설정을 확인해주세요.' },
      503,
    )
  if (!readConnection)
    return jsonResponse(
      { code: 'RUNTIME_NOT_CONFIGURED', message: '로컬 D1 연결 설정을 확인해주세요.' },
      503,
    )

  try {
    const database = await readConnection()
    return jsonResponse({ status: 'ok', environment: environmentName, database })
  } catch {
    return jsonResponse(
      { code: 'DATABASE_UNAVAILABLE', message: 'D1 연결을 확인할 수 없습니다.' },
      503,
    )
  }
}

async function dispatchRequest(request: Request, environment: RuntimeEnvironment) {
  const database = environment.DB
  const path = new URL(request.url).pathname
  if (path === '/api/kiosk/check-ins') return kioskAttendanceResponse(request, environment)
  if (path === '/api/kiosk/member-lookups' || path === '/api/kiosk/member-selections')
    return kioskLookupResponse(request, environment)
  if (path === '/api/kiosk/session') return kioskSessionResponse(request, environment)
  if (/^\/api\/admin\/dojos\/[^/]+\/kiosk-devices(?:\/|$)/.test(path))
    return deviceManagementResponse(request, environment)
  if (/^\/api\/admin\/dojos\/[^/]+\/products(?:\/|$)/.test(path))
    return productManagementResponse(request, environment)
  if (/^\/api\/admin\/dojos\/[^/]+\/(?:members\/[^/]+\/)?attendances(?:\/|$)/.test(path))
    return adminAttendanceResponse(request, environment)
  if (/^\/api\/admin\/dojos\/[^/]+\/dashboard(?:\/|$)/.test(path))
    return adminDashboardResponse(request, environment)
  if (path.startsWith('/api/admin/dojos/')) return memberManagementResponse(request, environment)
  if (path === '/api/admin/admins' || path.startsWith('/api/admin/admins/'))
    return adminManagementResponse(request, environment)
  if (path.startsWith('/api/admin/')) return adminAuthResponse(request, environment)
  if (path === '/api/preview' || path.startsWith('/api/preview/')) {
    const measureQueries =
      (environment.APP_ENV === 'development' || environment.APP_ENV === 'test') &&
      environment.PREVIEW_ENABLED === 'true' &&
      environment.PREVIEW_METRICS === 'true' &&
      environment.AUTH_ENABLED !== 'true'
    const totals = { queries: 0, rowsRead: 0, rowsWritten: 0, sqlDurationMs: 0 }
    const observeQuery = (metrics: PreviewQueryMetrics) => {
      totals.queries += 1
      totals.rowsRead += metrics.rows_read
      totals.rowsWritten += metrics.rows_written
      totals.sqlDurationMs += metrics.duration
    }
    const selectedObserver = measureQueries ? observeQuery : undefined
    const response = await previewResponse(
      request,
      environment,
      database ? createD1PreviewReader(database, selectedObserver) : undefined,
      (branchId) => requireAdminBranchAccess(request, environment, branchId),
    )
    if (!measureQueries || response.status !== 200) return response
    response.headers.set('X-Bjj-D1-Queries', String(totals.queries))
    response.headers.set('X-Bjj-D1-Rows-Read', String(totals.rowsRead))
    response.headers.set('X-Bjj-D1-Rows-Written', String(totals.rowsWritten))
    response.headers.set('X-Bjj-D1-Sql-Ms', String(totals.sqlDurationMs))
    return response
  }
  const readConnection = database ? () => readDatabaseConnection(database) : undefined
  return runtimeHealthResponse(request, environment.APP_ENV, readConnection)
}

const runtime = {
  fetch(request: Request, environment: RuntimeEnvironment, context?: ExecutionContext) {
    return maintenanceGate(
      request,
      environment,
      () => dispatchRequest(request, environment),
      (work) => context?.waitUntil(work),
    )
  },
} satisfies ExportedHandler<RuntimeEnvironment>

/** 로컬 E2E에서만 Worker 진입과 반환 시각을 같은 요청 ID로 기록한다. */
async function diagnoseRequest(
  request: Request,
  environment: RuntimeEnvironment,
  context?: ExecutionContext,
) {
  if (environment.APP_ENV !== 'test') return runtime.fetch(request, environment, context)
  const requestId = request.headers.get(REQUEST_ID_HEADER)
  if (!requestId || !REQUEST_ID_PATTERN.test(requestId))
    return runtime.fetch(request, environment, context)

  const log = (event: string, status?: number) => {
    console.log(
      `bjj-e2e-request ${JSON.stringify({ requestId, event, wallMs: Date.now(), monotonicMs: performance.now(), status })}`,
    )
  }
  log('workerd.enter')
  try {
    const response = await runtime.fetch(request, environment, context)
    log('workerd.return', response.status)
    return response
  } catch (error) {
    log('workerd.error')
    throw error
  }
}

export default typeof __BJJ_E2E_REQUEST_DIAGNOSTICS__ !== 'undefined' &&
__BJJ_E2E_REQUEST_DIAGNOSTICS__
  ? { fetch: diagnoseRequest }
  : runtime
