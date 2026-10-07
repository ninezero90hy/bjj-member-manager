import assert from 'node:assert/strict'
import { developmentWorkerUrl, distribution, isRecord } from './measurements.ts'

type CpuSample = {
  rayId: string
  method: string
  path: string
  status: number
  cpuMs: number
  outcome: string
  version: string
}

type Observation = Omit<CpuSample, 'cpuMs' | 'outcome' | 'version'> & {
  phase: string
  kind: string
}

type RootSpanSample = CpuSample & { eventId: string; traceId: string; spanId: string }

export type CpuEvidenceSummary = {
  source: string
  correlation: string
  expected: number
  matched: number
  versions: string[]
  summary: Record<string, ReturnType<typeof distribution>>
  sourceCounts: { invocations: number; rootSpanFallback: number }
  crossChecked: number
  allWithinFreeCpu: boolean
  limitations: string[]
}

/** 저장된 출처별 행을 unknown에서 검사하며 CPU 누락을 0으로 대체하지 않는다. */
function cpuSample(entry: unknown): CpuSample {
  assert(isRecord(entry), 'CPU 증거는 객체여야 합니다.')
  assert(typeof entry.rayId === 'string' && entry.rayId.length > 0, 'CF-Ray가 없습니다.')
  assert(typeof entry.method === 'string' && entry.method.length > 0, '메서드가 없습니다.')
  assert(typeof entry.path === 'string' && entry.path.startsWith('/'), '요청 경로가 없습니다.')
  assert(
    typeof entry.status === 'number' &&
      Number.isInteger(entry.status) &&
      entry.status >= 100 &&
      entry.status <= 599,
    '응답 상태가 잘못됐습니다.',
  )
  assert(
    typeof entry.cpuMs === 'number' && Number.isFinite(entry.cpuMs) && entry.cpuMs >= 0,
    'CPU 값이 없거나 잘못됐습니다.',
  )
  assert(typeof entry.outcome === 'string' && entry.outcome.length > 0, '호출 결과가 없습니다.')
  assert(typeof entry.version === 'string' && entry.version.length > 0, '배포 버전이 없습니다.')
  return {
    rayId: entry.rayId,
    method: entry.method,
    path: entry.path,
    status: entry.status,
    cpuMs: entry.cpuMs,
    outcome: entry.outcome,
    version: entry.version,
  }
}

/** invocation 입력에 root span을 섞어 출처별 표본 수가 달라지는 것을 막는다. */
function invocationSample(entry: unknown): CpuSample {
  assert(isRecord(entry), '호출 로그는 객체여야 합니다.')
  assert(
    entry.source === undefined || entry.source === 'invocation',
    '호출 로그 파일에 다른 출처의 증거가 있습니다.',
  )
  return cpuSample(entry)
}

/** 동일 출처의 중복은 임의로 제거하거나 첫 행을 채택하지 않고 실패시킨다. */
function uniqueSamples<Sample extends { rayId: string }>(
  samples: Sample[],
  source: string,
): Map<string, Sample> {
  const byRay = new Map<string, Sample>()
  for (const sample of samples) {
    assert(!byRay.has(sample.rayId), `${source} CF-Ray 중복: ${sample.rayId}`)
    byRay.set(sample.rayId, sample)
  }
  return byRay
}

/** root span의 호출 단위 속성만 허용하고 자식 span이나 다른 Worker의 CPU를 거절한다. */
function rootSpanSample(entry: unknown, workerName: string): RootSpanSample {
  assert(isRecord(entry), 'root span 증거는 객체여야 합니다.')
  assert.equal(entry.source, 'root-span', 'root span 출처가 아닙니다.')
  assert.equal(entry.handlerType, 'fetch', 'HTTP fetch root span이 아닙니다.')
  assert.equal(entry.trigger, 'http', 'HTTP 호출 root span이 아닙니다.')
  assert.equal(entry.workerName, workerName, 'root span의 Worker가 일치하지 않습니다.')
  assert(
    typeof entry.eventId === 'string' && entry.eventId.length > 0,
    'root span eventId가 없습니다.',
  )
  assert(
    typeof entry.traceId === 'string' && entry.traceId.trim().length > 0,
    'root span traceId가 없습니다.',
  )
  assert(
    typeof entry.spanId === 'string' && entry.spanId.trim().length > 0,
    'root span spanId가 없습니다.',
  )
  return {
    ...cpuSample(entry),
    eventId: entry.eventId,
    traceId: entry.traceId,
    spanId: entry.spanId,
  }
}

/** CF-Ray에 더해 쿼리 포함 경로·메서드·상태·결과·배포 버전을 모두 일치시킨다. */
function correlate(sample: CpuSample, observation: Observation, expectedVersion: string) {
  assert.equal(sample.rayId, observation.rayId, 'CF-Ray가 일치하지 않습니다.')
  assert.equal(sample.method, observation.method, '메서드가 일치하지 않습니다.')
  assert.equal(sample.path, observation.path, '쿼리 포함 경로가 일치하지 않습니다.')
  assert.equal(sample.status, observation.status, '응답 상태가 일치하지 않습니다.')
  assert.equal(sample.outcome, 'ok', '정상 호출 결과가 아닙니다.')
  assert.equal(sample.version, expectedVersion, '실제 배포 버전과 증거가 일치하지 않습니다.')
}

/** 전체 HTTP 표본을 호출 로그와 공식 root span CPU에 대조한 뒤에만 통계를 만든다. */
export function summarizeCpuEvidence(
  report: unknown,
  invocations: unknown,
  rootSpans: unknown = [],
): CpuEvidenceSummary {
  assert(isRecord(report) && report.status === 'passed', 'HTTP 검증이 통과하지 않았습니다.')
  assert(
    Array.isArray(report.observations) && report.observations.length > 0,
    'HTTP 표본이 없습니다.',
  )
  assert(typeof report.expectedVersion === 'string' && report.expectedVersion.length > 0)
  const expectedVersion = report.expectedVersion
  assert(Array.isArray(invocations), '호출 로그는 배열이어야 합니다.')
  assert(Array.isArray(rootSpans), 'root span 증거는 배열이어야 합니다.')

  const observations = report.observations.map((entry: unknown): Observation => {
    assert(isRecord(entry), 'HTTP 표본은 객체여야 합니다.')
    assert(typeof entry.phase === 'string' && typeof entry.kind === 'string')
    assert(typeof entry.rayId === 'string' && entry.rayId.length > 0)
    assert(typeof entry.method === 'string' && entry.method.length > 0)
    assert(typeof entry.path === 'string' && entry.path.startsWith('/'))
    assert(typeof entry.status === 'number' && Number.isInteger(entry.status))
    return {
      phase: entry.phase,
      kind: entry.kind,
      rayId: entry.rayId,
      method: entry.method,
      path: entry.path,
      status: entry.status,
    }
  })
  uniqueSamples(observations, 'HTTP 표본')
  const invocationByRay = uniqueSamples(invocations.map(invocationSample), 'invocation')

  const rootSamples: RootSpanSample[] = []
  if (rootSpans.length > 0) {
    assert(
      typeof report.workerUrl === 'string',
      'root span 대조에는 HTTP 보고서 workerUrl이 필요합니다.',
    )
    const workerUrl = developmentWorkerUrl(report.workerUrl)
    const workerName = workerUrl.hostname.split('.')[0]
    assert(workerName && workerName.startsWith('bjj-member-manager-development-'))
    rootSamples.push(...rootSpans.map((entry: unknown) => rootSpanSample(entry, workerName)))
  }
  const rootByRay = uniqueSamples(rootSamples, 'root span')
  // eventId는 서로 다른 span에서도 반복되므로 trace와 span의 조합으로 재사용을 막는다.
  const spanIdentities = new Set<string>()
  for (const sample of rootSamples) {
    const spanIdentity = JSON.stringify([sample.traceId, sample.spanId])
    assert(!spanIdentities.has(spanIdentity), `root span traceId/spanId 중복: ${spanIdentity}`)
    spanIdentities.add(spanIdentity)
  }

  const sourceCounts = { invocations: 0, rootSpanFallback: 0 }
  let crossChecked = 0
  const correlated = observations.map((observation) => {
    const invocation = invocationByRay.get(observation.rayId)
    const rootSpan = rootByRay.get(observation.rayId)
    assert(invocation || rootSpan, `CPU 증거가 없습니다: ${observation.rayId}`)
    if (rootSpan) correlate(rootSpan, observation, expectedVersion)
    if (invocation) {
      correlate(invocation, observation, expectedVersion)
      sourceCounts.invocations += 1
      if (rootSpan) {
        assert.equal(invocation.cpuMs, rootSpan.cpuMs, `출처별 CPU 충돌: ${observation.rayId}`)
        crossChecked += 1
      }
      return { ...observation, cpuMs: invocation.cpuMs, version: invocation.version }
    }
    assert(rootSpan)
    sourceCounts.rootSpanFallback += 1
    return { ...observation, cpuMs: rootSpan.cpuMs, version: rootSpan.version }
  })
  const versions = [...new Set(correlated.map((entry) => entry.version))]
  assert.equal(versions.length, 1, '측정 중 배포 버전이 바뀌었습니다.')
  const groups = [...new Set(correlated.map((entry) => `${entry.phase}:${entry.kind}`))]
  const summary = Object.fromEntries(
    groups.map((group) => [
      group,
      distribution(
        correlated
          .filter((entry) => `${entry.phase}:${entry.kind}` === group)
          .map((entry) => entry.cpuMs),
      ),
    ]),
  )
  return {
    source:
      rootSpans.length > 0
        ? 'Cloudflare invocation logs and root-span invocation CPU; milliseconds'
        : 'Cloudflare invocation logs; integer milliseconds',
    correlation: 'exact CF-Ray + method + path + status + single deployment version',
    expected: observations.length,
    matched: correlated.length,
    versions,
    summary,
    sourceCounts,
    crossChecked,
    allWithinFreeCpu: correlated.every((entry) => entry.cpuMs < 10),
    limitations: [
      '0ms is rounded display, not zero CPU',
      'Only the HTTP report scope is measured; unmeasured login and business write paths remain unverified',
      'Root-span input must be projected from platform root attributes, not inherited child span attributes',
    ],
  }
}
