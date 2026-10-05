import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { developmentWorkerUrl, distribution, isRecord } from './remote/measurements.ts'

const ROUNDS = 20
const REQUEST_TIMEOUT_MS = 15_000
const REPORT_DIRECTORY = '.wrangler/remote'
const SCENARIOS = ['baseline', 'cold', 'warm', 'google-keys-refresh'] as const
const workerUrl = developmentWorkerUrl(process.env.REMOTE_WORKER_URL)
assert(workerUrl.hostname.startsWith('bjj-member-manager-development-auth-probe.'))
const expectedVersion = process.env.REMOTE_WORKER_VERSION
assert(expectedVersion && /^[0-9a-f-]{36}$/.test(expectedVersion), '배포 버전을 지정해주세요.')
const validationRun = randomUUID()
const startedAt = new Date().toISOString()
type Observation = {
  phase: string
  kind: string
  method: string
  path: string
  status: number
  rayId: string
  roundTripMs: number
  imported?: boolean
  keyCount?: number
}
const observations: Observation[] = []
const failures: { scenario: string; status?: number; rayId?: string }[] = []
let completed = false

/** 고정 합성 서명과 공개키 처리만 요청하고 본문·토큰 없이 CPU 대응용 메타데이터를 남긴다. */
async function observe(scenario: (typeof SCENARIOS)[number], phase = 'probe') {
  const path = `/${scenario}`
  const start = performance.now()
  let status: number | undefined
  let rayId: string | undefined
  try {
    const response = await fetch(new URL(path, workerUrl), {
      headers: { 'X-Bjj-Validation-Run': validationRun },
      redirect: 'error',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
    status = response.status
    rayId = response.headers.get('cf-ray')?.split('-')[0]
    assert.equal(status, 200)
    assert(rayId)
    assert.equal(response.headers.get('cache-control'), 'no-store')
    const body: unknown = await response.json()
    assert(isRecord(body) && body.synthetic === true && body.scenario === scenario)
    if (scenario === 'cold' || scenario === 'warm') {
      assert.equal(body.verified, true)
      assert.equal(typeof body.imported, 'boolean')
    }
    if (scenario === 'cold') assert.equal(body.imported, true)
    if (scenario === 'google-keys-refresh') {
      assert(typeof body.keyCount === 'number' && Number.isSafeInteger(body.keyCount))
      assert(body.keyCount > 0)
      assert.equal(body.verified, undefined, '공개키 갱신은 Google 토큰 검증이 아닙니다.')
    }
    const warmKind = body.imported === true ? 'warm-imported' : 'warm-reused'
    observations.push({
      phase,
      kind: scenario === 'warm' ? warmKind : scenario,
      method: 'GET',
      path,
      status,
      rayId,
      roundTripMs: Number((performance.now() - start).toFixed(2)),
      imported: typeof body.imported === 'boolean' ? body.imported : undefined,
      keyCount: typeof body.keyCount === 'number' ? body.keyCount : undefined,
    })
  } catch {
    failures.push({ scenario, status, rayId })
    throw new Error(`원격 인증 사전 측정 실패: ${scenario} / ${status ?? 'network'}`)
  }
}

await mkdir(REPORT_DIRECTORY, { recursive: true })
try {
  await observe('warm', 'prime')
  for (const scenario of SCENARIOS) {
    for (let round = 0; round < ROUNDS; round += 1) await observe(scenario)
    console.log(`${scenario}: ${ROUNDS}회 완료`)
  }
  assert(observations.some((entry) => entry.phase === 'probe' && entry.kind === 'warm-reused'))
  completed = true
} finally {
  const groups = [...new Set(observations.map((entry) => `${entry.phase}:${entry.kind}`))]
  const summary = Object.fromEntries(
    groups.map((group) => [
      group,
      distribution(
        observations
          .filter((entry) => `${entry.phase}:${entry.kind}` === group)
          .map((entry) => entry.roundTripMs),
      ),
    ]),
  )
  await writeFile(
    `${REPORT_DIRECTORY}/auth-probe-http.json`,
    `${JSON.stringify(
      {
        validationRun,
        expectedVersion,
        startedAt,
        completedAt: new Date().toISOString(),
        status:
          completed &&
          failures.length === 0 &&
          observations.length === ROUNDS * SCENARIOS.length + 1
            ? 'passed'
            : 'failed',
        observations,
        failures,
        roundTripMs: summary,
        scope:
          'Synthetic RS256 verification and separate Google public-key fetch/import only; no actual Google login, claim policy, session, permission query, or business writes.',
        cpuMeasurement: 'must-correlate-cloudflare-invocation-logs',
      },
      null,
      2,
    )}\n`,
  )
  console.log(
    JSON.stringify({ requests: observations.length, failures: failures.length, summary }, null, 2),
  )
}
