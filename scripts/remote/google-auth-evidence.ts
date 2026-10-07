import assert from 'node:assert/strict'
import type { GoogleJwksObservation } from '../../workers/auth/google.ts'
import { summarizeCpuEvidence, type CpuEvidenceSummary } from './cpu-evidence.ts'
import {
  GOOGLE_AUTH_DEVELOPMENT_ORIGIN,
  GOOGLE_AUTH_DEVELOPMENT_WORKER,
  HARNESS_PATHS,
  parseHarnessPhase,
} from './google-auth-harness.ts'
import { distribution, isRecord } from './measurements.ts'

const FREE_CPU_MS = 10
const GOOGLE_JWKS_TTL_MS = 10 * 60 * 1_000
const UUID_PATTERN = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i
const RAY_PATTERN = /^[a-f0-9]{16}$/
const TRACE_PATTERN = /^[a-f0-9]{32}$/
const SPAN_PATTERN = /^[a-f0-9]{16}$/
const LIVE_TAIL_PROVENANCE = 'Cloudflare TraceItem via live Wrangler JSON'
const REQUEST_KINDS = new Map([
  ['/api/runtime/health', 'health'],
  ['/api/admin/auth/config', 'config'],
  ['/api/admin/auth/challenge', 'challenge'],
  ['/api/admin/auth/google', 'google-login'],
  ['/api/admin/me', 'session'],
  ['/api/admin/auth/logout', 'logout'],
])

type KeyFetchClassification = 'fetch-included' | 'fetch-absent' | 'incomplete'
type CacheCondition = GoogleJwksObservation['cacheStateBefore'] | 'unconfirmed'
type CacheClassification =
  | 'initial-load'
  | 'fresh-reuse'
  | 'expired-refresh'
  | 'fresh-fetch'
  | 'concurrent'
  | 'incomplete'
  | 'unconfirmed'
type CacheEvidence = {
  rayId: string
  requestedPhase: string
  startedAt: string
  completedAt: string
  observedCondition: CacheCondition
  classification: CacheClassification
  traceComplete: boolean
  jwks?: GoogleJwksObservation
}
type KeyFetchEvidence = {
  rayId: string
  requestedPhase: string
  classification: KeyFetchClassification
  jwksFetchObserved: boolean
  traceComplete: boolean
}
type SafeSpan = {
  spanId: string
  parentSpanId: string | null
  kind: 'root' | 'fetch' | 'd1' | 'other'
  isGoogleJwksFetch: boolean
}
type SafeTrace = {
  rayId: string
  traceId: string
  rootSpanId: string
  complete: boolean
  expectedSpans: number | null
  spans: SafeSpan[]
}
type CpuSource = 'invocation' | 'root-span' | 'tail-invocation'
type TailCpuSample = ReturnType<typeof requestIdentity> & {
  source: 'tail-invocation'
  provenance: typeof LIVE_TAIL_PROVENANCE
  workerName: string
  version: string
  outcome: 'ok'
  cpuMs: number
  wallMs: number
  eventTimestamp: number
  capturedAt: string
  truncated: boolean
}
type GoogleCpuEvidenceSummary = CpuEvidenceSummary & {
  observedSourceCounts?: {
    storedInvocations: number
    rootSpans: number
    liveTailInvocations: number
  }
  selectedSourceCounts?: {
    storedInvocations: number
    rootSpanFallback: number
    liveTailFallback: number
  }
  crossCheckCounts?: {
    storedInvocationAndRoot: number
    storedInvocationAndTail: number
    rootAndTail: number
    allThree: number
  }
  evidence?: { rayId: string; selectedSource: CpuSource; sources: CpuSource[]; cpuMs: number }[]
  liveTail?: { provenance: typeof LIVE_TAIL_PROVENANCE; samples: TailCpuSample[] }
}

function record(value: unknown, label: string): Record<string, unknown> {
  assert(isRecord(value), `${label}: 객체가 필요합니다.`)
  return value
}

function identifier(value: unknown, pattern: RegExp, label: string): string {
  assert(typeof value === 'string' && pattern.test(value), `${label}: 식별자가 잘못됐습니다.`)
  return value
}

function measuredNumber(value: unknown, label: string, integer = true): number {
  assert(
    typeof value === 'number' && Number.isFinite(value) && value >= 0,
    `${label}: 측정 숫자가 누락되거나 잘못됐습니다.`,
  )
  if (integer) assert(Number.isSafeInteger(value), `${label}: 안전한 정수가 필요합니다.`)
  return value
}

function integerTotal(values: number[]): number {
  const total = values.reduce((sum, value) => sum + value, 0)
  assert(Number.isSafeInteger(total), 'D1 합계가 안전한 정수 범위를 벗어났습니다.')
  return total
}

function timestamp(value: unknown): string {
  assert(
    typeof value === 'string' &&
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) &&
      Number.isFinite(Date.parse(value)) &&
      new Date(value).toISOString() === value,
    '요청 시각이 잘못됐습니다.',
  )
  return value
}

function boolean(value: unknown): boolean {
  assert(typeof value === 'boolean', '공개 키 캐시 상태는 참·거짓이어야 합니다.')
  return value
}

function keyResolutionTimestamp(value: unknown): number | null {
  if (value === null) return null
  const result = measuredNumber(value, '공개 키 선택 시각')
  assert(result > 0, '공개 키 선택 시각이 잘못됐습니다.')
  return result
}

/** 저장된 공개 캐시 메타만 검사한다. 키·계정·자격 증명의 추가 필드는 버린다. */
function publicJwksObservation(value: unknown): GoogleJwksObservation | undefined {
  if (value === undefined) return undefined
  const input = record(value, '공개 키 캐시')
  const cacheStateBefore = input.cacheStateBefore
  assert(
    cacheStateBefore === 'initial' ||
      cacheStateBefore === 'fresh' ||
      cacheStateBefore === 'expired' ||
      cacheStateBefore === 'concurrent',
    '공개 키 캐시 상태가 잘못됐습니다.',
  )
  const result: GoogleJwksObservation = {
    cacheInstanceId: identifier(input.cacheInstanceId, UUID_PATTERN, '공개 키 캐시 객체'),
    cacheStateBefore,
    freshBefore: boolean(input.freshBefore),
    freshAfter: boolean(input.freshAfter),
    reloadingBefore: boolean(input.reloadingBefore),
    reloadingAfter: boolean(input.reloadingAfter),
    hasLoadedBefore: boolean(input.hasLoadedBefore),
    hasLoadedAfter: boolean(input.hasLoadedAfter),
    lastSuccessfulKeyResolutionAtBefore: keyResolutionTimestamp(
      input.lastSuccessfulKeyResolutionAtBefore,
    ),
    lastSuccessfulKeyResolutionAtAfter: keyResolutionTimestamp(
      input.lastSuccessfulKeyResolutionAtAfter,
    ),
    keyResolved: boolean(input.keyResolved),
    concurrent: boolean(input.concurrent),
  }
  assert(
    (result.cacheStateBefore === 'concurrent') === result.concurrent,
    '동시 공개 키 선택 상태가 일치하지 않습니다.',
  )
  assert(
    !(result.cacheStateBefore === 'initial' && (result.hasLoadedBefore || result.freshBefore)) &&
      !(result.cacheStateBefore === 'fresh' && !result.freshBefore) &&
      !(result.cacheStateBefore === 'expired' && (!result.hasLoadedBefore || result.freshBefore)) &&
      !((result.reloadingBefore || result.reloadingAfter) && !result.concurrent) &&
      !(
        result.keyResolved &&
        (!result.hasLoadedAfter || result.lastSuccessfulKeyResolutionAtAfter === null)
      ),
    '공개 키 캐시 전후 상태가 일치하지 않습니다.',
  )
  const before = result.lastSuccessfulKeyResolutionAtBefore
  const after = result.lastSuccessfulKeyResolutionAtAfter
  if (before !== null && after !== null)
    assert(after >= before, '공개 키 선택 시각 순서가 잘못됐습니다.')
  return result
}

function requestIdentity(value: unknown) {
  const input = record(value, 'HTTP')
  const path = HARNESS_PATHS.find((candidate) => candidate === input.path)
  assert(path, '고정 인증 경로가 아닙니다.')
  const method = input.method
  assert(method === 'GET' || method === 'POST', '인증 메서드가 잘못됐습니다.')
  const write = path === '/api/admin/auth/google' || path === '/api/admin/auth/logout'
  assert(write === (method === 'POST'), '인증 경로와 메서드가 다릅니다.')
  const status = measuredNumber(input.status, 'HTTP.status')
  assert(status >= 100 && status <= 599, 'HTTP 상태가 잘못됐습니다.')
  return { rayId: identifier(input.rayId, RAY_PATTERN, 'CF-Ray'), method, path, status }
}

function observation(value: unknown) {
  const input = record(value, 'harness.observation')
  const identity = requestIdentity(input)
  const startedAt = timestamp(input.startedAt)
  const completedAt = timestamp(input.completedAt)
  assert(Date.parse(completedAt) >= Date.parse(startedAt), '요청 시각 순서가 잘못됐습니다.')
  const d1 = record(input.d1, 'D1')
  const queries = measuredNumber(d1.queries, 'D1.queries')
  assert(queries > 0, '가상 자료 보호 쿼리를 포함한 계측이 필요합니다.')
  const jwks = publicJwksObservation(input.jwks)
  assert(!jwks || identity.path === '/api/admin/auth/google', '로그인 외 캐시 계측입니다.')
  return {
    ...identity,
    phase: parseHarnessPhase(input.requestedPhase),
    kind: REQUEST_KINDS.get(identity.path) ?? 'unknown',
    startedAt,
    completedAt,
    ...(jwks ? { jwks } : {}),
    d1: {
      queries,
      rowsRead: measuredNumber(d1.rowsRead, 'D1.rowsRead'),
      rowsWritten: measuredNumber(d1.rowsWritten, 'D1.rowsWritten'),
      sqlMs: measuredNumber(d1.sqlMs, 'D1.sqlMs', false),
    },
  }
}

/** 외부 로그의 민감한 추가 필드는 버리고 기존 CPU 대조기에 안전한 메타데이터만 전달한다. */
function cpuEvidence(value: unknown, source: 'invocation' | 'root-span') {
  const input = record(value, source)
  assert(input.source === source, 'CPU 증거 출처가 다릅니다.')
  assert(input.outcome === 'ok', '정상 invocation CPU가 아닙니다.')
  const projected = {
    ...requestIdentity(input),
    source,
    cpuMs: measuredNumber(input.cpuMs, 'CPU.cpuMs'),
    outcome: 'ok',
    version: identifier(input.version, UUID_PATTERN, '배포 버전'),
  }
  if (source === 'invocation') return projected
  assert(input.workerName === GOOGLE_AUTH_DEVELOPMENT_WORKER, 'root Worker가 다릅니다.')
  assert(input.handlerType === 'fetch' && input.trigger === 'http', 'HTTP root span이 아닙니다.')
  return {
    ...projected,
    workerName: GOOGLE_AUTH_DEVELOPMENT_WORKER,
    handlerType: 'fetch',
    trigger: 'http',
    eventId: identifier(input.eventId, /^[a-zA-Z0-9_-]{1,100}$/, 'root event'),
    traceId: identifier(input.traceId, TRACE_PATTERN, 'root trace'),
    spanId: identifier(input.spanId, SPAN_PATTERN, 'root span'),
  }
}

/** live Wrangler CPU는 별도 출처로 검사한다. wall 시간과 로그 본문은 CPU를 대신하지 않는다. */
function tailCpuEvidence(value: unknown): TailCpuSample {
  const input = record(value, 'live tail')
  assert(input.source === 'tail-invocation', 'live tail CPU 출처가 다릅니다.')
  assert(input.provenance === LIVE_TAIL_PROVENANCE, 'live tail CPU의 수집 근거가 다릅니다.')
  assert(input.workerName === GOOGLE_AUTH_DEVELOPMENT_WORKER, 'live tail Worker가 다릅니다.')
  assert(input.outcome === 'ok', '정상 live tail 호출이 아닙니다.')
  const eventTimestamp = measuredNumber(input.eventTimestamp, 'live tail 요청 시각')
  assert(eventTimestamp > 0, 'live tail 요청 시각이 잘못됐습니다.')
  return {
    ...requestIdentity(input),
    source: 'tail-invocation',
    provenance: LIVE_TAIL_PROVENANCE,
    workerName: GOOGLE_AUTH_DEVELOPMENT_WORKER,
    version: identifier(input.version, UUID_PATTERN, 'live tail 배포 버전'),
    outcome: 'ok',
    cpuMs: measuredNumber(input.cpuMs, 'live tail CPU'),
    wallMs: measuredNumber(input.wallMs, 'live tail wall 시간'),
    eventTimestamp,
    capturedAt: timestamp(input.capturedAt),
    truncated: boolean(input.truncated),
  }
}

function emptyCpuEvidence(): CpuEvidenceSummary {
  return {
    source: 'No matching Cloudflare CPU evidence',
    correlation: 'No CPU values were substituted for missing observations',
    expected: 0,
    matched: 0,
    versions: [],
    summary: {},
    sourceCounts: { invocations: 0, rootSpanFallback: 0 },
    crossChecked: 0,
    allWithinFreeCpu: false,
    limitations: ['CPU 증거가 없습니다. HTTP·SQL 시간이나 다른 요청의 CPU로 대체하지 않습니다.'],
  }
}

/** 세 출처는 같은 요청의 값만 대조하고 통계에 한 번 선택한다. 저장 로그의 출처는 바꾸지 않는다. */
function collectGoogleCpu(
  observations: ReturnType<typeof observation>[],
  invocationSamples: ReturnType<typeof cpuEvidence>[],
  rootSamples: ReturnType<typeof cpuEvidence>[],
  tailSamples: TailCpuSample[],
  expectedVersion: string,
  origin: string,
  includeLiveTail: boolean,
): { cpuByRay: Map<string, number>; cpu: GoogleCpuEvidenceSummary } {
  const persistedByRay = new Map(
    [...rootSamples, ...invocationSamples].map((entry) => [entry.rayId, entry.cpuMs]),
  )
  const persistedObservations = observations.filter((entry) => persistedByRay.has(entry.rayId))
  const persisted =
    persistedObservations.length > 0
      ? summarizeCpuEvidence(
          {
            status: 'passed',
            expectedVersion,
            workerUrl: origin,
            observations: persistedObservations,
          },
          invocationSamples,
          rootSamples,
        )
      : emptyCpuEvidence()
  const cpuByRay = new Map(persistedByRay)
  const tailByRay = new Map<string, TailCpuSample>()
  for (const entry of tailSamples) {
    assert(!tailByRay.has(entry.rayId), 'live tail CF-Ray가 중복됐습니다.')
    const http = observations.find((candidate) => candidate.rayId === entry.rayId)
    assert(http, 'HTTP와 연결되지 않은 live tail CPU입니다.')
    assert(
      entry.method === http.method && entry.path === http.path && entry.status === http.status,
      'live tail HTTP 요청이 일치하지 않습니다.',
    )
    assert(entry.version === expectedVersion, 'live tail 배포 버전이 일치하지 않습니다.')
    const existingCpu = cpuByRay.get(entry.rayId)
    if (existingCpu !== undefined)
      assert(existingCpu === entry.cpuMs, 'live tail과 다른 출처의 CPU 값이 충돌합니다.')
    tailByRay.set(entry.rayId, entry)
    cpuByRay.set(entry.rayId, entry.cpuMs)
  }
  if (!includeLiveTail) return { cpuByRay, cpu: persisted }
  const invocationRays = new Set(invocationSamples.map((entry) => entry.rayId))
  const rootRays = new Set(rootSamples.map((entry) => entry.rayId))
  const knownObservations = observations.filter((entry) => cpuByRay.has(entry.rayId))
  const evidence = knownObservations.map((entry) => {
    const sources: CpuSource[] = []
    if (invocationRays.has(entry.rayId)) sources.push('invocation')
    if (rootRays.has(entry.rayId)) sources.push('root-span')
    if (tailByRay.has(entry.rayId)) sources.push('tail-invocation')
    const selectedSource = sources[0]
    const cpuMs = cpuByRay.get(entry.rayId)
    assert(selectedSource && cpuMs !== undefined, '선택한 CPU 출처가 누락됐습니다.')
    return { rayId: entry.rayId, selectedSource, sources, cpuMs }
  })
  const groups = [...new Set(knownObservations.map((entry) => `${entry.phase}:${entry.kind}`))]
  const summary = Object.fromEntries(
    groups.map((group) => [
      group,
      distribution(
        knownObservations
          .filter((entry) => `${entry.phase}:${entry.kind}` === group)
          .map((entry) => {
            const cpuMs = cpuByRay.get(entry.rayId)
            assert(cpuMs !== undefined, 'CPU 분포 표본이 누락됐습니다.')
            return cpuMs
          }),
      ),
    ]),
  )
  return {
    cpuByRay,
    cpu: {
      ...persisted,
      source:
        'Cloudflare stored invocation/root-span and live Wrangler TraceItem CPU; milliseconds',
      expected: knownObservations.length,
      matched: knownObservations.length,
      versions: knownObservations.length > 0 ? [expectedVersion] : [],
      summary,
      allWithinFreeCpu: evidence.length > 0 && evidence.every((entry) => entry.cpuMs < FREE_CPU_MS),
      observedSourceCounts: {
        storedInvocations: invocationSamples.length,
        rootSpans: rootSamples.length,
        liveTailInvocations: tailSamples.length,
      },
      selectedSourceCounts: {
        storedInvocations: evidence.filter((entry) => entry.selectedSource === 'invocation').length,
        rootSpanFallback: evidence.filter((entry) => entry.selectedSource === 'root-span').length,
        liveTailFallback: evidence.filter((entry) => entry.selectedSource === 'tail-invocation')
          .length,
      },
      crossCheckCounts: {
        storedInvocationAndRoot: persisted.crossChecked,
        storedInvocationAndTail: evidence.filter(
          (entry) =>
            entry.sources.includes('invocation') && entry.sources.includes('tail-invocation'),
        ).length,
        rootAndTail: evidence.filter(
          (entry) =>
            entry.sources.includes('root-span') && entry.sources.includes('tail-invocation'),
        ).length,
        allThree: evidence.filter((entry) => entry.sources.length === 3).length,
      },
      evidence,
      liveTail: { provenance: LIVE_TAIL_PROVENANCE, samples: tailSamples },
      limitations: [
        ...(persisted.matched > 0 || evidence.length === 0 ? persisted.limitations : []),
        'live tail은 저장 invocation 로그와 별도 출처입니다. 수집 시작 전에 누락된 요청이나 다른 요청의 CPU를 복원하지 않습니다.',
        '출처가 겹치는 CPU는 모두 일치해야 합니다. 저장 invocation·root·live tail 순서로 한 번만 선택하며 wall 시간을 CPU로 쓰지 않습니다.',
      ],
    },
  }
}

function span(value: unknown): SafeSpan {
  const input = record(value, 'trace.span')
  const kind = input.kind
  assert(
    kind === 'root' || kind === 'fetch' || kind === 'd1' || kind === 'other',
    'span 종류가 잘못됐습니다.',
  )
  assert(typeof input.isGoogleJwksFetch === 'boolean', '키 조회 여부가 누락됐습니다.')
  assert(!input.isGoogleJwksFetch || kind === 'fetch', 'fetch가 아닌 키 조회 span입니다.')
  return {
    spanId: identifier(input.spanId, SPAN_PATTERN, 'span'),
    parentSpanId:
      input.parentSpanId === null
        ? null
        : identifier(input.parentSpanId, SPAN_PATTERN, 'parent span'),
    kind,
    isGoogleJwksFetch: input.isGoogleJwksFetch,
  }
}

function trace(value: unknown, expectedVersion: string): SafeTrace {
  const input = record(value, 'trace')
  assert(input.workerName === GOOGLE_AUTH_DEVELOPMENT_WORKER, 'trace Worker가 다릅니다.')
  assert(input.version === expectedVersion, 'trace 배포 버전이 다릅니다.')
  assert(
    typeof input.complete === 'boolean' && Array.isArray(input.spans),
    'trace 수집 상태가 필요합니다.',
  )
  const spans = input.spans.map(span)
  assert(
    new Set(spans.map((entry) => entry.spanId)).size === spans.length,
    'trace span이 중복됐습니다.',
  )
  return {
    rayId: identifier(input.rayId, RAY_PATTERN, 'trace CF-Ray'),
    traceId: identifier(input.traceId, TRACE_PATTERN, 'trace'),
    rootSpanId: identifier(input.rootSpanId, SPAN_PATTERN, 'trace root span'),
    complete: input.complete,
    expectedSpans:
      input.expectedSpans === null
        ? null
        : measuredNumber(input.expectedSpans, 'trace.expectedSpans'),
    spans,
  }
}

/** span 개수와 부모 연결까지 확인한 전체 trace만 키 조회의 부재를 증명한다. */
function connectedTrace(input: SafeTrace): boolean {
  if (!input.complete || input.expectedSpans !== input.spans.length || !input.expectedSpans)
    return false
  const byId = new Map(input.spans.map((entry) => [entry.spanId, entry]))
  const root = byId.get(input.rootSpanId)
  if (!root || root.kind !== 'root' || root.parentSpanId !== null) return false
  for (const entry of input.spans) {
    const visited = new Set<string>()
    let current: SafeSpan | undefined = entry
    while (current && current.spanId !== input.rootSpanId) {
      if (current.kind === 'root' || current.parentSpanId === null || visited.has(current.spanId))
        return false
      visited.add(current.spanId)
      current = byId.get(current.parentSpanId)
    }
    if (!current) return false
  }
  return true
}

/** 캐시 객체의 공개 상태와 해당 요청의 전체 trace를 함께 확인한다. */
function classifyCache(
  jwks: GoogleJwksObservation | undefined,
  fetch: KeyFetchEvidence,
): CacheClassification {
  if (!jwks) return 'unconfirmed'
  if (jwks.concurrent) return 'concurrent'
  if (!fetch.traceComplete) return 'incomplete'
  if (!jwks.keyResolved || !jwks.freshAfter || !jwks.hasLoadedAfter) return 'unconfirmed'
  if (jwks.cacheStateBefore === 'fresh') {
    if (fetch.classification === 'fetch-included') return 'fresh-fetch'
    if (jwks.hasLoadedBefore) return 'fresh-reuse'
    return 'unconfirmed'
  }
  if (fetch.classification !== 'fetch-included') return 'unconfirmed'
  if (jwks.cacheStateBefore === 'expired') return 'expired-refresh'
  if (jwks.lastSuccessfulKeyResolutionAtBefore === null) return 'initial-load'
  return 'unconfirmed'
}

function followsSameCache(candidate: CacheEvidence, earlier: CacheEvidence): boolean {
  return (
    Boolean(candidate.jwks && earlier.jwks) &&
    candidate.jwks?.cacheInstanceId === earlier.jwks?.cacheInstanceId &&
    Date.parse(candidate.startedAt) >= Date.parse(earlier.completedAt)
  )
}

/** 마지막 키 선택 시각은 TTL 시계로 쓰지 않는다. fresh 상태와 전체 fetch 증거가 기준이다. */
function summarizeKeyCache(
  successfulLogins: ReturnType<typeof observation>[],
  keyFetchEvidence: KeyFetchEvidence[],
  cpuByRay: Map<string, number>,
) {
  const evidence = successfulLogins.map((entry): CacheEvidence => {
    const fetch = keyFetchEvidence.find((candidate) => candidate.rayId === entry.rayId)
    assert(fetch, '로그인 공개 키 trace 판정이 누락됐습니다.')
    return {
      rayId: entry.rayId,
      requestedPhase: entry.phase,
      startedAt: entry.startedAt,
      completedAt: entry.completedAt,
      observedCondition: entry.jwks?.cacheStateBefore ?? 'unconfirmed',
      classification: classifyCache(entry.jwks, fetch),
      traceComplete: fetch.traceComplete,
      ...(entry.jwks ? { jwks: entry.jwks } : {}),
    }
  })
  const initialLoads = evidence.filter((entry) => entry.classification === 'initial-load')
  const freshPairs = initialLoads.flatMap((initial) =>
    evidence
      .filter(
        (candidate) =>
          candidate.classification === 'fresh-reuse' && followsSameCache(candidate, initial),
      )
      .map((fresh) => ({ initial, fresh })),
  )
  const expiredPairs = initialLoads.flatMap((initial) =>
    evidence
      .filter(
        (candidate) =>
          candidate.classification === 'expired-refresh' &&
          followsSameCache(candidate, initial) &&
          Date.parse(candidate.startedAt) - Date.parse(initial.completedAt) >= GOOGLE_JWKS_TTL_MS,
      )
      .map((expired) => ({ initial, expired })),
  )
  const lifecycle = freshPairs
    .flatMap(({ initial, fresh }) =>
      expiredPairs
        .filter(
          (pair) => pair.initial.rayId === initial.rayId && followsSameCache(pair.expired, fresh),
        )
        .map(({ expired }) => ({ initial, fresh, expired })),
    )
    .at(0)
  const conditions = [...new Set(evidence.map((entry) => entry.observedCondition))]
  const summary = Object.fromEntries(
    conditions.map((condition) => {
      const requests = successfulLogins.filter(
        (entry) => (entry.jwks?.cacheStateBefore ?? 'unconfirmed') === condition,
      )
      const knownCpu = requests.flatMap((entry) => {
        const cpuMs = cpuByRay.get(entry.rayId)
        return cpuMs === undefined ? [] : [cpuMs]
      })
      return [
        condition,
        {
          requests: requests.length,
          cpuKnownSamples: knownCpu.length,
          cpuMissingSamples: requests.length - knownCpu.length,
          ...(knownCpu.length > 0 ? { cpuMs: distribution(knownCpu) } : {}),
          queries: distribution(requests.map((entry) => entry.d1.queries)),
          rowsRead: distribution(requests.map((entry) => entry.d1.rowsRead)),
          rowsWritten: distribution(requests.map((entry) => entry.d1.rowsWritten)),
        },
      ]
    }),
  )
  const missingMetadata = evidence.filter((entry) => !entry.jwks).map((entry) => entry.rayId)
  return {
    metadataCoverage: {
      expected: successfulLogins.length,
      matched: successfulLogins.length - missingMetadata.length,
      completeCoverage: missingMetadata.length === 0,
      missing: missingMetadata,
    },
    conditions: {
      initialLoad: initialLoads.length > 0,
      freshRepeatSameInstance: freshPairs.length > 0,
      expiredSameInstanceWithFetch: expiredPairs.length > 0,
    },
    lifecycleConfirmed: lifecycle !== undefined,
    proof: lifecycle
      ? {
          cacheInstanceId: lifecycle.initial.jwks?.cacheInstanceId,
          initialRayId: lifecycle.initial.rayId,
          freshRayId: lifecycle.fresh.rayId,
          expiredRayId: lifecycle.expired.rayId,
          initialCompletedAt: lifecycle.initial.completedAt,
          expiredStartedAt: lifecycle.expired.startedAt,
          observedWaitMs:
            Date.parse(lifecycle.expired.startedAt) - Date.parse(lifecycle.initial.completedAt),
        }
      : null,
    ttlConfigurationMs: GOOGLE_JWKS_TTL_MS,
    ttlStartTimestampObserved: false,
    cloudflareIsolateIdentityConfirmed: false,
    summary,
    evidence,
  }
}

function summarizeAuthCollection(
  harness: unknown,
  invocations: unknown,
  rootSpans: unknown,
  traces: unknown,
  expectedVersion: string,
  tailInvocations?: unknown,
) {
  identifier(expectedVersion, UUID_PATTERN, '예상 배포 버전')
  const report = record(harness, 'harness')
  assert(report.schemaVersion === 1, 'harness schemaVersion이 다릅니다.')
  assert(report.origin === GOOGLE_AUTH_DEVELOPMENT_ORIGIN, '개발 출처가 다릅니다.')
  assert(report.workerName === GOOGLE_AUTH_DEVELOPMENT_WORKER, '개발 Worker가 다릅니다.')
  const runId = identifier(report.runId, UUID_PATTERN, '검증 실행')
  assert(
    Array.isArray(report.observations) && report.observations.length > 0,
    'HTTP 표본이 없습니다.',
  )
  assert(
    Array.isArray(invocations) && Array.isArray(rootSpans) && Array.isArray(traces),
    'CPU와 trace 배열이 필요합니다.',
  )
  const observations = report.observations.map(observation)
  const observationRays = new Set(observations.map((entry) => entry.rayId))
  assert(observationRays.size === observations.length, 'HTTP CF-Ray가 중복됐습니다.')
  const invocationSamples = invocations.map((entry: unknown) => cpuEvidence(entry, 'invocation'))
  const rootSamples = rootSpans.map((entry: unknown) => cpuEvidence(entry, 'root-span'))
  if (tailInvocations !== undefined)
    assert(Array.isArray(tailInvocations), 'live tail CPU 배열이 필요합니다.')
  const tailSamples = Array.isArray(tailInvocations) ? tailInvocations.map(tailCpuEvidence) : []
  const traceSamples = traces.map((entry: unknown) => trace(entry, expectedVersion))
  assert(
    new Set(traceSamples.map((entry) => entry.rayId)).size === traceSamples.length,
    'trace CF-Ray가 중복됐습니다.',
  )
  for (const entry of [...invocationSamples, ...rootSamples])
    assert(observationRays.has(entry.rayId), 'HTTP와 연결되지 않은 CPU 증거입니다.')
  const { cpuByRay, cpu } = collectGoogleCpu(
    observations,
    invocationSamples,
    rootSamples,
    tailSamples,
    expectedVersion,
    GOOGLE_AUTH_DEVELOPMENT_ORIGIN,
    tailInvocations !== undefined,
  )
  const knownObservations = observations.filter((entry) => cpuByRay.has(entry.rayId))
  const missing = observations
    .filter((entry) => !cpuByRay.has(entry.rayId))
    .map(({ rayId, method, path, status, phase, kind }) => ({
      rayId,
      method,
      path,
      status,
      phase,
      kind,
    }))
  const completeCpuCoverage = knownObservations.length === observations.length
  const loginObservations = observations.filter((entry) => entry.kind === 'google-login')
  assert(
    loginObservations.some((entry) => entry.status === 200),
    '성공한 Google 로그인 표본이 없습니다.',
  )
  const successfulLogins = loginObservations.filter((entry) => entry.status === 200)
  const loginRays = new Set(successfulLogins.map((entry) => entry.rayId))
  for (const entry of traceSamples)
    assert(loginRays.has(entry.rayId), '성공한 로그인과 연결되지 않은 trace입니다.')
  const keyFetchEvidence = successfulLogins.map((entry) => {
    const fullTrace = traceSamples.find((candidate) => candidate.rayId === entry.rayId)
    const root = rootSamples.find((candidate) => candidate.rayId === entry.rayId)
    const rootMatches =
      root &&
      'traceId' in root &&
      'spanId' in root &&
      fullTrace?.traceId === root.traceId &&
      fullTrace.rootSpanId === root.spanId
    if (fullTrace && root && !rootMatches) assert(false, '로그인 root와 전체 trace가 다릅니다.')
    const complete = Boolean(fullTrace && rootMatches && connectedTrace(fullTrace))
    const jwksFetchObserved = fullTrace?.spans.some((child) => child.isGoogleJwksFetch) ?? false
    const classification: KeyFetchClassification = classifyKeyFetch()
    return {
      rayId: entry.rayId,
      requestedPhase: entry.phase,
      classification,
      jwksFetchObserved,
      traceComplete: complete,
    }

    function classifyKeyFetch(): KeyFetchClassification {
      if (!complete) return 'incomplete'
      if (jwksFetchObserved) return 'fetch-included'
      return 'fetch-absent'
    }
  })
  const groups = [...new Set(observations.map((entry) => `${entry.phase}:${entry.kind}`))]
  const http = Object.fromEntries(
    groups.map((group) => {
      const samples = observations.filter((entry) => `${entry.phase}:${entry.kind}` === group)
      return [
        group,
        {
          requests: samples.length,
          statuses: Object.fromEntries(
            [...new Set(samples.map((entry) => entry.status))].map((status) => [
              status,
              samples.filter((entry) => entry.status === status).length,
            ]),
          ),
          queries: distribution(samples.map((entry) => entry.d1.queries)),
          rowsRead: distribution(samples.map((entry) => entry.d1.rowsRead)),
          rowsWritten: distribution(samples.map((entry) => entry.d1.rowsWritten)),
          sqlMs: distribution(samples.map((entry) => entry.d1.sqlMs)),
        },
      ]
    }),
  )
  const measuredCpu = knownObservations.map((entry) => {
    const cpuMs = cpuByRay.get(entry.rayId)
    assert(cpuMs !== undefined, 'CPU 대조 표본이 누락됐습니다.')
    return cpuMs
  })
  return {
    schemaVersion: 1,
    runId,
    version: expectedVersion,
    requests: observations.length,
    successfulLogins: successfulLogins.length,
    failedLogins: loginObservations.length - successfulLogins.length,
    consumption: {
      queries: integerTotal(observations.map((entry) => entry.d1.queries)),
      rowsRead: integerTotal(observations.map((entry) => entry.d1.rowsRead)),
      rowsWritten: integerTotal(observations.map((entry) => entry.d1.rowsWritten)),
    },
    d1Coverage: {
      expected: observations.length,
      matched: observations.length,
      completeCoverage: true,
    },
    http,
    cpu: {
      ...cpu,
      expected: observations.length,
      completeCoverage: completeCpuCoverage,
      allKnownBelowFreeCpu: cpu.allWithinFreeCpu,
      allWithinFreeCpu: completeCpuCoverage && cpu.allWithinFreeCpu,
      missing,
      freeLimitMs: FREE_CPU_MS,
      atLimitRequests: measuredCpu.filter((value) => value === FREE_CPU_MS).length,
      aboveLimitRequests: measuredCpu.filter((value) => value > FREE_CPU_MS).length,
    },
    googleKeyFetch: {
      classifications: {
        included: keyFetchEvidence.filter((entry) => entry.classification === 'fetch-included')
          .length,
        absent: keyFetchEvidence.filter((entry) => entry.classification === 'fetch-absent').length,
        incomplete: keyFetchEvidence.filter((entry) => entry.classification === 'incomplete')
          .length,
      },
      evidence: keyFetchEvidence,
      completeCoverage: keyFetchEvidence.every((entry) => entry.traceComplete),
      isolateColdStartConfirmed: false,
    },
    googleKeyCache: summarizeKeyCache(successfulLogins, keyFetchEvidence, cpuByRay),
    accountUsageIncluded: false,
    readyForProduction: false,
    limitations: [
      'requestedPhase는 사람이 선택한 구분이며 cold/warm/refresh가 캐시 상태나 isolate 시작을 증명하지 않습니다.',
      '공개 캐시 객체 ID는 Cloudflare 내부 isolate ID가 아닙니다. TTL 만료는 공식 fresh 상태와 전체 JWKS fetch로 확인하며 마지막 성공 키 선택 시각은 TTL 시작으로 계산하지 않습니다.',
      '초기 완료 후 10분 대기는 보조 재현 조건입니다. 동시 키 선택·캐시 메타 누락·불완전 trace는 같은 캐시의 초기·반복·만료 갱신 증명으로 채택하지 않습니다.',
      '완전한 로그인 trace의 Google JWKS fetch 포함 여부만 구분합니다. 외부 조회를 하지 않았다는 증거는 전체 부모 연결과 span 개수 확인이 필요합니다.',
      '0ms는 정수 표시 정밀도입니다. 개별 CPU가 10ms에 도달하면 보수적으로 무료 CPU 기준 아래로 판정하지 않습니다.',
      '전체 HTTP·D1 소비와 확보한 CPU 표본은 별도로 집계합니다. 누락된 요청에는 CPU 숫자를 넣지 않으며 표본이 모두 없으면 CPU 분포도 만들지 않습니다.',
      'D1 소비와 CPU에는 가상 fixture 보호 조회가 포함됩니다. 계정 전체 소비·업무 저장·장기 자료 증가와 일일 로그인 횟수는 별도입니다.',
      '자격 증명과 HTTP 본문 없이 실제 GIS 검증 흐름에서 수집된 메타데이터를 대조합니다. 메타데이터 파일만으로 Google 발급 원문을 재검증하지 않습니다.',
    ],
  }
}

/** 모든 HTTP·D1은 보존하고 확보한 저장 로그 CPU만 엄격히 대조한다. 누락은 별도로 남긴다. */
export function summarizeGoogleAuthAttempt(
  harness: unknown,
  invocations: unknown,
  rootSpans: unknown,
  traces: unknown,
  expectedVersion: string,
) {
  return summarizeAuthCollection(harness, invocations, rootSpans, traces, expectedVersion)
}

/** 명시한 live tail만 별도 출처로 함께 대조하며 기존 저장 로그의 strict 경계를 유지한다. */
export function summarizeGoogleAuthCollection(
  harness: unknown,
  invocations: unknown,
  rootSpans: unknown,
  traces: unknown,
  expectedVersion: string,
  tailInvocations: unknown,
) {
  assert(tailInvocations !== undefined, '명시한 live tail CPU 입력이 필요합니다.')
  return summarizeAuthCollection(
    harness,
    invocations,
    rootSpans,
    traces,
    expectedVersion,
    tailInvocations,
  )
}

/** CPU 증거가 하나라도 누락된 회차는 기존의 전체 대조 성공으로 반환하지 않는다. */
export function summarizeGoogleAuthEvidence(
  harness: unknown,
  invocations: unknown,
  rootSpans: unknown,
  traces: unknown,
  expectedVersion: string,
) {
  const attempt = summarizeGoogleAuthAttempt(
    harness,
    invocations,
    rootSpans,
    traces,
    expectedVersion,
  )
  assert(attempt.cpu.completeCoverage, '전체 CPU 증거 대조가 완료되지 않았습니다.')
  return attempt
}
