import { createD1PreviewReader, previewResponse, type PreviewEnvironment } from './preview.ts'

const RUNTIME_HEALTH_PATH = '/api/runtime/health'
const DATABASE_CONNECTION_QUERY = 'SELECT 1 AS connected'

type RuntimeEnvironment = PreviewEnvironment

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

export default {
  fetch(request, environment) {
    const database = environment.DB
    const path = new URL(request.url).pathname
    if (path === '/api/preview' || path.startsWith('/api/preview/'))
      return previewResponse(
        request,
        environment,
        database ? createD1PreviewReader(database) : undefined,
      )
    const readConnection = database ? () => readDatabaseConnection(database) : undefined
    return runtimeHealthResponse(request, environment.APP_ENV, readConnection)
  },
} satisfies ExportedHandler<RuntimeEnvironment>
