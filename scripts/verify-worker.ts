import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { getPlatformProxy, unstable_dev } from 'wrangler'
import type { D1Database } from '@cloudflare/workers-types'

const ENV_FILE = '.env.worker.example'
const HEALTH_PATH = '/api/runtime/health'
const LATENCY_SAMPLES = 20

/** 원격 binding을 끄고 환경별 임시 로컬 DB를 연다. */
function localPlatform(environment: string, stateRoot: string) {
  return getPlatformProxy<{ DB: D1Database }>({
    configPath: 'wrangler.jsonc',
    environment,
    envFiles: [ENV_FILE],
    persist: { path: join(stateRoot, environment) },
    remoteBindings: false,
  })
}

/** 개발 DB와 테스트 DB를 분리하고 임시 테이블의 실제 읽기·쓰기 메타데이터를 확인한다. */
async function verifyLocalDatabase(stateRoot: string) {
  const development = await localPlatform('development', stateRoot)
  try {
    await development.env.DB.exec(
      "CREATE TABLE runtime_probe (value TEXT NOT NULL); INSERT INTO runtime_probe VALUES ('development');",
    )
  } finally {
    await development.dispose()
  }
  const test = await localPlatform('test', stateRoot)
  try {
    const existing = await test.env.DB.prepare(
      "SELECT count(*) AS existing FROM sqlite_master WHERE name = 'runtime_probe'",
    ).first<{ existing: number }>()
    assert.deepEqual(existing, { existing: 0 }, '개발 DB가 테스트 DB에 섞였습니다.')
    await test.env.DB.exec('CREATE TABLE runtime_probe (value TEXT NOT NULL)')
    const results = await test.env.DB.batch<{ value: string }>([
      test.env.DB.prepare("INSERT INTO runtime_probe VALUES ('test')"),
      test.env.DB.prepare('SELECT value FROM runtime_probe'),
    ])
    assert(
      results.every((result) => result.success),
      '로컬 SQL 실행 실패',
    )
    assert.deepEqual(results[1].results, [{ value: 'test' }])
    const rowsRead = results.reduce((sum, result) => sum + result.meta.rows_read, 0)
    const rowsWritten = results.reduce((sum, result) => sum + result.meta.rows_written, 0)
    assert(rowsRead > 0 && rowsWritten > 0, '실제 SQL 행 소비를 확인하지 못했습니다.')
    await test.env.DB.exec('DROP TABLE runtime_probe')
    console.log('로컬 D1 임시 SQL·환경 분리 검증:', { rowsRead, rowsWritten })
  } finally {
    await test.dispose()
  }
}

/** 빌드된 SPA와 실제 workerd/D1의 API 응답을 함께 검증한다. */
async function verifyRuntime(environment: string, stateRoot: string) {
  const worker = await unstable_dev('workers/index.ts', {
    config: 'wrangler.jsonc',
    env: environment,
    envFiles: [ENV_FILE],
    local: true,
    ip: '127.0.0.1',
    port: 0,
    inspectorPort: 0,
    persistTo: join(stateRoot, environment),
    logLevel: 'error',
    experimental: { disableExperimentalWarning: true, disableDevRegistry: true, watch: false },
  })
  try {
    const health = await worker.fetch(HEALTH_PATH)
    assert.equal(health.headers.get('cache-control'), 'no-store')
    if (environment === 'production') {
      assert.equal(health.status, 503, '미설정 운영 환경이 DB 연결 성공으로 표시됐습니다.')
      return
    }
    assert.equal(health.status, 200)
    const body: unknown = await health.json()
    assert(body && typeof body === 'object')
    assert('environment' in body && body.environment === environment)
    assert('database' in body && body.database && typeof body.database === 'object')
    assert('connected' in body.database && body.database.connected === true)
    assert('rowsWritten' in body.database && body.database.rowsWritten === 0)
    for (const path of ['/api', '/api/missing', '/api/preview/branches/rouge-suwon']) {
      const response = await worker.fetch(path, {
        headers: { Accept: 'text/html', 'Sec-Fetch-Mode': 'navigate' },
      })
      assert.equal(response.status, 404)
      assert.match(response.headers.get('content-type') ?? '', /application\/json/)
    }
    const unsupportedMethod = await worker.fetch(HEALTH_PATH, { method: 'POST' })
    assert.equal(unsupportedMethod.status, 405)
    assert.equal(unsupportedMethod.headers.get('allow'), 'GET')
    const spa = await worker.fetch('/kiosk/suwon')
    assert.equal(spa.status, 200)
    assert.match(spa.headers.get('content-type') ?? '', /text\/html/)

    const latencies: number[] = []
    for (const sample of Array.from({ length: LATENCY_SAMPLES }, (_, index) => index)) {
      const started = performance.now()
      const response = await worker.fetch(HEALTH_PATH)
      assert.equal(response.status, 200, `로컬 요청 ${sample + 1} 실패`)
      await response.arrayBuffer()
      latencies.push(performance.now() - started)
    }
    latencies.sort((left, right) => left - right)
    console.log('로컬 health 왕복 시간(CPU·Free 한도 합격 판정 아님):', {
      samples: LATENCY_SAMPLES,
      medianMs: Number(latencies[Math.floor(latencies.length / 2)].toFixed(2)),
      p95Ms: Number(latencies[Math.ceil(latencies.length * 0.95) - 1].toFixed(2)),
    })
  } finally {
    await worker.stop()
  }
}

const stateRoot = await mkdtemp(join(tmpdir(), 'bjj-worker-check-'))
try {
  await verifyLocalDatabase(stateRoot)
  await verifyRuntime('test', stateRoot)
  await verifyRuntime('production', stateRoot)
  console.log(
    'Workers·D1 로컬 환경 검증 통과. 이 검증은 계정 플랜·원격 CPU·운영 부하를 측정하지 않습니다.',
  )
} finally {
  await rm(stateRoot, { recursive: true, force: true })
}
