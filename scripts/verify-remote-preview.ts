import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { CAPACITY_BRANCHES, CAPACITY_PHONE_LAST_FOUR_OFFSET } from './database/remote-capacity.ts'
import { mkdir, writeFile } from 'node:fs/promises'
import { setTimeout } from 'node:timers/promises'
import {
  developmentWorkerUrl,
  distribution,
  isRecord,
  measurementHeader,
  type QueryMeasurement,
} from './remote/measurements.ts'

const BRANCHES = CAPACITY_BRANCHES.map((branch) => branch.id)
const BASELINE_ROUNDS = 5
const PEAK_ROUNDS = 50
const PEAK_INTERVAL_MS = 6000
const REQUEST_TIMEOUT_MS = 15000
const REPORT_DIRECTORY = '.wrangler/remote'
const workerUrl = developmentWorkerUrl(process.env.REMOTE_WORKER_URL)
const expectedVersion = process.env.REMOTE_WORKER_VERSION
assert(
  expectedVersion && /^[0-9a-f-]{36}$/.test(expectedVersion),
  'REMOTE_WORKER_VERSION에 배포 버전을 지정해주세요.',
)
const validationRun = randomUUID()
const startedAt = new Date().toISOString()
const observations: QueryMeasurement[] = []
const failures: { phase: string; kind: string; path: string; status?: number; rayId?: string }[] =
  []
let attemptedRequests = 0
const peakWindow: { startedAt?: string; completedAt?: string; durationMs?: number } = {}

/** 본문 원문을 저장하지 않고 성공 여부·CF-Ray·요청별 D1 소비량만 수집한다. */
async function observe(phase: string, kind: string, branchId: string, index = 1) {
  const branch = CAPACITY_BRANCHES.find((candidate) => candidate.id === branchId)
  assert(branch)
  const memberId = `${branch.memberPrefix}-001`
  const historyPage = kind === 'history-next' ? 2 : 1
  const suffix = kind.startsWith('history')
    ? `/members/${memberId}/history?page=${historyPage}`
    : ''
  const path = `/api/preview/branches/${branchId}${kind === 'kiosk' ? '/kiosk' : suffix}`
  const method = kind === 'kiosk' ? 'POST' : 'GET'
  attemptedRequests += 1
  const start = performance.now()
  let status: number | undefined
  let rayId: string | undefined
  try {
    const response = await fetch(new URL(path, workerUrl), {
      method,
      headers: { 'Content-Type': 'application/json', 'X-Bjj-Validation-Run': validationRun },
      body:
        kind === 'kiosk'
          ? JSON.stringify({ lastFour: String(CAPACITY_PHONE_LAST_FOUR_OFFSET + index) })
          : undefined,
      redirect: 'error',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
    status = response.status
    rayId = response.headers.get('cf-ray')?.split('-')[0]
    assert.equal(status, 200)
    assert(rayId)
    assert.equal(response.headers.get('cache-control'), 'no-store')
    const body: unknown = await response.json()
    if (kind === 'branch') {
      assert(isRecord(body) && Array.isArray(body.members) && body.members.length === 100)
      assert(isRecord(body.metadata) && body.metadata.dataset === 'synthetic-v1')
    }
    if (kind === 'kiosk') {
      assert(Array.isArray(body) && body.length === 1)
      assert(isRecord(body[0]))
      assert.deepEqual(Object.keys(body[0]).sort(), ['displayName', 'id', 'membership', 'today'])
    }
    if (kind.startsWith('history')) {
      assert(isRecord(body) && Array.isArray(body.purchases) && Array.isArray(body.payments))
      assert.equal(body.purchases.length, historyPage === 1 ? 20 : 4)
      assert.equal(body.payments.length, body.purchases.length)
    }
    const queries = measurementHeader(response, 'Queries')
    const expectedQueries = new Map([
      ['kiosk', 4],
      ['branch', 5],
      ['history', 9],
      ['history-next', 9],
    ])
    assert.equal(queries, expectedQueries.get(kind))
    const rowsWritten = measurementHeader(response, 'Rows-Written')
    assert.equal(rowsWritten, 0)
    observations.push({
      phase,
      kind,
      method,
      path,
      status,
      rayId,
      roundTripMs: Number((performance.now() - start).toFixed(2)),
      queries,
      rowsRead: measurementHeader(response, 'Rows-Read'),
      rowsWritten,
      sqlMs: measurementHeader(response, 'Sql-Ms'),
    })
  } catch {
    failures.push({ phase, kind, path, status, rayId })
    throw new Error(`원격 ${kind} 조회 검증 실패: ${status ?? 'network'}`)
  }
}

/** 소량 기준 측정 뒤 4개 지점에서 6초마다 한 번씩 5분 구간 조회를 실행한다. */
async function measurePreview() {
  for (let round = 0; round < BASELINE_ROUNDS; round += 1) {
    for (const branch of BRANCHES) {
      for (const kind of ['branch', 'kiosk', 'history', 'history-next']) {
        await observe('baseline', kind, branch)
      }
    }
  }
  console.log('기준 조회 80회 완료. 지점별 50회/5분 측정을 시작합니다.')
  const peakStarted = performance.now()
  peakWindow.startedAt = new Date().toISOString()
  for (let round = 0; round < PEAK_ROUNDS; round += 1) {
    const remaining = peakStarted + round * PEAK_INTERVAL_MS - performance.now()
    if (remaining > 0) await setTimeout(remaining)
    const results = await Promise.allSettled(
      BRANCHES.map((branch) => observe('peak', 'kiosk', branch, round + 1)),
    )
    assert(
      results.every((result) => result.status === 'fulfilled'),
      '동시 조회 중 실패가 있습니다.',
    )
    if ((round + 1) % 10 === 0) console.log(`지점별 조회 ${round + 1}/${PEAK_ROUNDS} 완료`)
  }
  peakWindow.completedAt = new Date().toISOString()
  peakWindow.durationMs = Number((performance.now() - peakStarted).toFixed(2))
  assert(peakWindow.durationMs <= PEAK_ROUNDS * PEAK_INTERVAL_MS, '5분 구간을 초과했습니다.')
}

await mkdir(REPORT_DIRECTORY, { recursive: true })
try {
  await measurePreview()
} finally {
  const groups = [...new Set(observations.map((sample) => `${sample.phase}:${sample.kind}`))]
  const summary = Object.fromEntries(
    groups.map((group) => {
      const samples = observations.filter((sample) => `${sample.phase}:${sample.kind}` === group)
      return [
        group,
        {
          requests: samples.length,
          rowsRead: distribution(samples.map((sample) => sample.rowsRead)),
          rowsWritten: samples.reduce((sum, sample) => sum + sample.rowsWritten, 0),
          roundTripMs: distribution(samples.map((sample) => sample.roundTripMs)),
        },
      ]
    }),
  )
  await writeFile(
    `${REPORT_DIRECTORY}/preview-http.json`,
    `${JSON.stringify(
      {
        validationRun,
        expectedVersion,
        workerUrl: workerUrl.origin,
        startedAt,
        completedAt: new Date().toISOString(),
        status: failures.length === 0 && observations.length === 280 ? 'passed' : 'failed',
        dataset: { branches: 4, membersPerBranch: 100, synthetic: true },
        attemptedRequests,
        peakWindow,
        observations,
        failures,
        summary,
        cpuMeasurement: 'must-correlate-cloudflare-invocation-logs',
      },
      null,
      2,
    )}\n`,
  )
  console.log(JSON.stringify({ attemptedRequests, failures: failures.length, summary }, null, 2))
}
