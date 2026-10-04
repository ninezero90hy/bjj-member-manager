import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const HEALTH_PATH = '/api/runtime/health'
const HEALTH_REQUEST_COUNT = 20
const REQUEST_TIMEOUT_MS = 15000
const VALIDATION_RUN_HEADER = 'X-Bjj-Validation-Run'
const REPORT_DIRECTORY = '.wrangler/remote'
const REPORT_FILE = 'health-verification.json'

type DatabaseProbeMetadata = {
  rowsRead: number
  rowsWritten: number
  sqlDurationMs: number
}

type ObservedHttpStatuses = {
  health: number[]
  notFound?: number
  unsupportedMethod?: number
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** 자격 증명을 받지 않고 공개 workers.dev 루트 주소만 원격 확인 대상으로 허용한다. */
function remoteWorkerUrl(value: string | undefined): URL {
  assert(value, 'REMOTE_WORKER_URL에 개발 Worker의 HTTPS 주소를 설정해주세요.')
  const workerUrl = URL.parse(value)
  assert(workerUrl, '유효한 Worker HTTPS 주소를 설정해주세요.')
  assert(workerUrl.protocol === 'https:', '원격 Worker 주소는 HTTPS여야 합니다.')
  assert(workerUrl.hostname.endsWith('.workers.dev'), 'workers.dev 주소만 확인할 수 있습니다.')
  assert(!workerUrl.username && !workerUrl.password, '주소에 자격 증명을 넣을 수 없습니다.')
  assert(!workerUrl.port, '기본 HTTPS 포트만 사용할 수 있습니다.')
  assert(
    workerUrl.pathname === '/' && workerUrl.href === `${workerUrl.origin}/`,
    '쿼리·해시·하위 경로 없는 Worker 루트 주소를 설정해주세요.',
  )
  return workerUrl
}

/** 신뢰하지 않은 health JSON에서 개발 환경과 읽기 전용 D1 확인 값을 검증한다. */
function databaseProbeMetadata(responseBody: unknown): DatabaseProbeMetadata {
  assert(isRecord(responseBody), 'health 응답은 JSON 객체여야 합니다.')
  assert(responseBody.status === 'ok', 'health 성공 상태를 확인하지 못했습니다.')
  assert(responseBody.environment === 'development', '개발 Worker만 검증할 수 있습니다.')
  assert(isRecord(responseBody.database), 'D1 확인 결과가 없습니다.')
  const database = responseBody.database
  assert(database.connected === true, 'D1 연결을 확인하지 못했습니다.')
  assert(
    typeof database.rowsRead === 'number' &&
      Number.isSafeInteger(database.rowsRead) &&
      database.rowsRead >= 0,
    'D1 읽기 메타데이터가 유효하지 않습니다.',
  )
  assert(
    typeof database.rowsWritten === 'number' && database.rowsWritten === 0,
    'health는 D1 쓰기를 실행할 수 없습니다.',
  )
  assert(
    typeof database.sqlDurationMs === 'number' &&
      Number.isFinite(database.sqlDurationMs) &&
      database.sqlDurationMs >= 0,
    'D1 쿼리 시간 메타데이터가 유효하지 않습니다.',
  )
  return {
    rowsRead: database.rowsRead,
    rowsWritten: database.rowsWritten,
    sqlDurationMs: database.sqlDurationMs,
  }
}

/** 응답 본문을 다 읽은 HTTP 왕복 시간만 요약하며 Worker CPU로 해석하지 않는다. */
function roundTripLatency(latencies: number[]) {
  if (!latencies.length) return undefined
  const sortedLatencies = [...latencies].sort((left, right) => left - right)
  return {
    samples: sortedLatencies.length,
    medianMs: Number(sortedLatencies[Math.floor(sortedLatencies.length / 2)].toFixed(2)),
    p95Ms: Number(sortedLatencies[Math.ceil(sortedLatencies.length * 0.95) - 1].toFixed(2)),
    measurement: 'http-roundtrip-not-worker-cpu',
  }
}

/** 고정된 소량 요청으로 개발 health·API 경계를 확인하고 비밀 없는 결과만 보관한다. */
async function verifyRemoteWorker(workerUrl: URL) {
  const validationRun = randomUUID()
  const startedAt = new Date().toISOString()
  const databaseSamples: DatabaseProbeMetadata[] = []
  const healthRequestRayIds: string[] = []
  const latencies: number[] = []
  const observedStatuses: ObservedHttpStatuses = { health: [] }
  const requests = { health: 0, notFound: 0, unsupportedMethod: 0 }
  const headers = { Accept: 'application/json', [VALIDATION_RUN_HEADER]: validationRun }

  const request = (path: string, method = 'GET') =>
    fetch(new URL(path, workerUrl), {
      method,
      headers,
      redirect: 'error',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })

  const writeReport = async (status: 'passed' | 'failed') => {
    await mkdir(REPORT_DIRECTORY, { recursive: true })
    await writeFile(
      join(REPORT_DIRECTORY, REPORT_FILE),
      `${JSON.stringify(
        {
          workerUrl: workerUrl.origin,
          validationRun,
          startedAt,
          completedAt: new Date().toISOString(),
          status,
          requests: {
            ...requests,
            total: requests.health + requests.notFound + requests.unsupportedMethod,
          },
          observedStatuses,
          databaseSamples,
          healthRequestRayIds,
          latency: roundTripLatency(latencies),
          cpuMeasurement: 'not-measured-by-this-script',
        },
        null,
        2,
      )}\n`,
    )
  }

  try {
    for (const sample of Array.from({ length: HEALTH_REQUEST_COUNT }, (_, index) => index)) {
      requests.health += 1
      const started = performance.now()
      const response = await request(HEALTH_PATH)
      observedStatuses.health.push(response.status)
      assert.equal(response.status, 200, `health 요청 ${sample + 1} 실패`)
      assert.equal(response.headers.get('cache-control'), 'no-store')
      assert.match(response.headers.get('content-type') ?? '', /application\/json/)
      const responseBody: unknown = await response.json()
      databaseSamples.push(databaseProbeMetadata(responseBody))
      const rayId = response.headers.get('cf-ray')
      if (rayId) healthRequestRayIds.push(rayId)
      latencies.push(performance.now() - started)
    }

    requests.notFound += 1
    const notFound = await request('/api/runtime/not-implemented')
    observedStatuses.notFound = notFound.status
    assert.equal(notFound.status, 404, '미구현 API가 JSON 404를 반환하지 않았습니다.')
    assert.equal(notFound.headers.get('cache-control'), 'no-store')
    assert.match(notFound.headers.get('content-type') ?? '', /application\/json/)
    const notFoundBody: unknown = await notFound.json()
    assert(isRecord(notFoundBody) && notFoundBody.code === 'NOT_FOUND', 'API 오류 계약 불일치')

    requests.unsupportedMethod += 1
    const unsupportedMethod = await request(HEALTH_PATH, 'POST')
    observedStatuses.unsupportedMethod = unsupportedMethod.status
    assert.equal(unsupportedMethod.status, 405, 'health POST가 거절되지 않았습니다.')
    assert.equal(unsupportedMethod.headers.get('allow'), 'GET')
    assert.equal(unsupportedMethod.headers.get('cache-control'), 'no-store')
    assert.match(unsupportedMethod.headers.get('content-type') ?? '', /application\/json/)
    const unsupportedMethodBody: unknown = await unsupportedMethod.json()
    assert(
      isRecord(unsupportedMethodBody) && unsupportedMethodBody.code === 'METHOD_NOT_ALLOWED',
      '요청 메서드 오류 계약 불일치',
    )

    await writeReport('passed')
    console.log('원격 개발 Worker health·API 경계 검증 통과:', {
      validationRun,
      requests: requests.health + requests.notFound + requests.unsupportedMethod,
      latency: roundTripLatency(latencies),
    })
    console.log('HTTP 왕복 시간은 Worker CPU가 아닙니다. CPU·업무 부하는 별도 측정합니다.')
  } catch {
    await writeReport('failed')
    throw new Error(
      '원격 개발 Worker 검증에 실패했습니다. health-verification.json을 확인해주세요.',
    )
  }
}

await verifyRemoteWorker(remoteWorkerUrl(process.env.REMOTE_WORKER_URL))
