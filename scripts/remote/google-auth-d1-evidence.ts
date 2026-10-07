import assert from 'node:assert/strict'
import {
  GOOGLE_AUTH_DEVELOPMENT_ORIGIN,
  GOOGLE_AUTH_DEVELOPMENT_WORKER,
  HARNESS_PATHS,
} from './google-auth-harness.ts'
import { isRecord } from './measurements.ts'

const RAY_PATTERN = /^[a-f0-9]{16}$/
const SPAN_PATTERN = /^[a-f0-9]{16}$/
const TRACE_PATTERN = /^[a-f0-9]{32}$/
const UUID_PATTERN = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i

type D1Counters = { sqlStatements: number; rowsRead: number; rowsWritten: number; sqlMs: number }
type SafeSpan = {
  traceId: string
  spanId: string
  parentSpanId: string | null
  kind: 'root' | 'd1' | 'fetch' | 'other'
  d1: D1Counters | null
}

function record(value: unknown): Record<string, unknown> {
  assert(isRecord(value), 'D1 증거 객체가 필요합니다.')
  return value
}

function identifier(value: unknown, pattern: RegExp): string {
  assert(typeof value === 'string' && pattern.test(value), 'D1 증거 식별자가 잘못됐습니다.')
  return value
}

function measuredNumber(value: unknown, integer = true): number {
  assert(
    typeof value === 'number' && Number.isFinite(value) && value >= 0,
    'D1 계측 숫자가 필요합니다.',
  )
  if (integer) assert(Number.isSafeInteger(value), 'D1 카운터는 안전한 정수여야 합니다.')
  return value
}

function total(values: number[], integer = true): number {
  return measuredNumber(
    values.reduce((sum, value) => sum + value, 0),
    integer,
  )
}

function identity(value: unknown) {
  const input = record(value)
  const path = HARNESS_PATHS.find((candidate) => candidate === input.path)
  assert(path, '고정 인증 경로가 아닙니다.')
  const method = input.method
  assert(method === 'GET' || method === 'POST', '인증 메서드가 잘못됐습니다.')
  const write = path === '/api/admin/auth/google' || path === '/api/admin/auth/logout'
  assert(write === (method === 'POST'), '인증 경로와 메서드가 다릅니다.')
  const status = measuredNumber(input.status)
  assert(status >= 100 && status <= 599, 'HTTP 상태가 잘못됐습니다.')
  return { rayId: identifier(input.rayId, RAY_PATTERN), method, path, status }
}

function httpObservation(value: unknown) {
  const input = record(value)
  const d1 = record(input.d1)
  const queries = measuredNumber(d1.queries)
  assert(queries > 0, '가상 자료 보호 쿼리를 포함한 D1 헤더가 필요합니다.')
  return {
    ...identity(input),
    header: {
      queries,
      rowsRead: measuredNumber(d1.rowsRead),
      rowsWritten: measuredNumber(d1.rowsWritten),
      sqlMs: measuredNumber(d1.sqlMs, false),
    },
  }
}

function httpRoot(value: unknown, expectedVersion: string) {
  const input = record(value)
  assert(
    input.source === 'root-span' &&
      input.workerName === GOOGLE_AUTH_DEVELOPMENT_WORKER &&
      input.handlerType === 'fetch' &&
      input.trigger === 'http' &&
      input.outcome === 'ok',
    '개발 HTTP root span이 아닙니다.',
  )
  assert(input.version === expectedVersion, 'D1 root 배포 버전이 다릅니다.')
  return {
    ...identity(input),
    traceId: identifier(input.traceId, TRACE_PATTERN),
    spanId: identifier(input.spanId, SPAN_PATTERN),
  }
}

function span(value: unknown, expectedVersion: string): SafeSpan {
  const input = record(value)
  assert(input.version === expectedVersion, 'D1 span 배포 버전이 다릅니다.')
  const kind = input.kind
  assert(
    kind === 'root' || kind === 'd1' || kind === 'fetch' || kind === 'other',
    'D1 span 종류가 잘못됐습니다.',
  )
  const d1 = counters()
  return {
    traceId: identifier(input.traceId, TRACE_PATTERN),
    spanId: identifier(input.spanId, SPAN_PATTERN),
    parentSpanId: input.parentSpanId === null ? null : identifier(input.parentSpanId, SPAN_PATTERN),
    kind,
    d1,
  }

  function counters(): D1Counters | null {
    if (kind !== 'd1') {
      assert(input.d1 === null, 'D1 이외 span에 카운터가 있습니다.')
      return null
    }
    const value = record(input.d1)
    const sqlStatements = measuredNumber(value.sqlStatements)
    assert(sqlStatements > 0, 'D1 span SQL 문장 수가 필요합니다.')
    return {
      sqlStatements,
      rowsRead: measuredNumber(value.rowsRead),
      rowsWritten: measuredNumber(value.rowsWritten),
      sqlMs: measuredNumber(value.sqlMs, false),
    }
  }
}

/** 실제 부모 연결로만 HTTP root에 배정한다. 다른 root·누락 부모·순환은 통과하지 않는다. */
function connectedToRoot(
  entry: SafeSpan,
  rootSpanId: string,
  byId: Map<string, SafeSpan>,
): boolean {
  const root = byId.get(rootSpanId)
  if (!root || root.kind !== 'root' || root.parentSpanId !== null) return false
  const visited = new Set<string>()
  let current: SafeSpan | undefined = entry
  while (current && current.spanId !== rootSpanId) {
    if (current.kind === 'root' || current.parentSpanId === null || visited.has(current.spanId))
      return false
    visited.add(current.spanId)
    current = byId.get(current.parentSpanId)
  }
  return current !== undefined
}

/** batch의 이미 가중된 SQL 문장 수와 행 카운터만 합산하며 SQL 시간을 CPU로 변환하지 않는다. */
function aggregate(spans: SafeSpan[]) {
  const measurements = spans.map((entry) => {
    assert(entry.d1, '배정된 D1 span에 카운터가 없습니다.')
    return entry.d1
  })
  if (measurements.length === 0) return null
  return {
    d1Spans: measurements.length,
    sqlStatements: total(measurements.map((entry) => entry.sqlStatements)),
    rowsRead: total(measurements.map((entry) => entry.rowsRead)),
    rowsWritten: total(measurements.map((entry) => entry.rowsWritten)),
    sqlMs: total(
      measurements.map((entry) => entry.sqlMs),
      false,
    ),
  }
}

/** HTTP 전체의 D1 헤더와 독립 연결 span을 대조한다. 카운터 일치는 전체 trace 완전성을 뜻하지 않는다. */
export function summarizeGoogleAuthD1Evidence(
  harness: unknown,
  rootSpans: unknown,
  collectedSpans: unknown,
  expectedVersion: string,
) {
  identifier(expectedVersion, UUID_PATTERN)
  const report = record(harness)
  assert(
    report.schemaVersion === 1 &&
      report.origin === GOOGLE_AUTH_DEVELOPMENT_ORIGIN &&
      report.workerName === GOOGLE_AUTH_DEVELOPMENT_WORKER,
    '개발 인증 HTTP 보고서가 아닙니다.',
  )
  assert(
    Array.isArray(report.observations) && report.observations.length > 0,
    'HTTP 표본이 필요합니다.',
  )
  assert(
    Array.isArray(rootSpans) && Array.isArray(collectedSpans),
    'D1 root·span 배열이 필요합니다.',
  )
  const observations = report.observations.map(httpObservation)
  assert(
    new Set(observations.map((entry) => entry.rayId)).size === observations.length,
    'HTTP CF-Ray가 중복됐습니다.',
  )
  const roots = rootSpans.map((entry: unknown) => httpRoot(entry, expectedVersion))
  assert(
    new Set(roots.map((entry) => entry.rayId)).size === roots.length,
    'D1 root CF-Ray가 중복됐습니다.',
  )
  assert(
    new Set(roots.map((entry) => `${entry.traceId}:${entry.spanId}`)).size === roots.length,
    'D1 root 식별자가 중복됐습니다.',
  )
  for (const root of roots) {
    const http = observations.find((entry) => entry.rayId === root.rayId)
    assert(
      http && http.method === root.method && http.path === root.path && http.status === root.status,
      'D1 root와 HTTP 요청이 다릅니다.',
    )
  }
  const spans = collectedSpans.map((entry: unknown) => span(entry, expectedVersion))
  assert(
    new Set(spans.map((entry) => `${entry.traceId}:${entry.spanId}`)).size === spans.length,
    'D1 trace·span 식별자가 중복됐습니다.',
  )
  const byTrace = new Map<string, Map<string, SafeSpan>>()
  for (const entry of spans) {
    const trace = byTrace.get(entry.traceId) ?? new Map<string, SafeSpan>()
    trace.set(entry.spanId, entry)
    byTrace.set(entry.traceId, trace)
  }
  const attributed = new Map<string, SafeSpan[]>()
  const unattributedD1Spans: SafeSpan[] = []
  for (const entry of spans.filter((candidate) => candidate.kind === 'd1')) {
    const graph = byTrace.get(entry.traceId)
    assert(graph, 'D1 span 그래프가 누락됐습니다.')
    const root = roots.find(
      (candidate) =>
        candidate.traceId === entry.traceId && connectedToRoot(entry, candidate.spanId, graph),
    )
    if (!root) {
      unattributedD1Spans.push(entry)
      continue
    }
    const siblings = attributed.get(root.rayId) ?? []
    siblings.push(entry)
    attributed.set(root.rayId, siblings)
  }
  const evidence = observations.map((http) => {
    const root = roots.find((candidate) => candidate.rayId === http.rayId)
    const counters = aggregate(attributed.get(http.rayId) ?? [])
    const matches =
      counters !== null &&
      counters.sqlStatements === http.header.queries &&
      counters.rowsRead === http.header.rowsRead &&
      counters.rowsWritten === http.header.rowsWritten
    const missingReason = reason()
    return {
      ...http,
      ...(root ? { traceId: root.traceId, rootSpanId: root.spanId } : {}),
      observed: counters,
      matches,
      missingReason,
    }

    function reason() {
      if (!root) return 'missing-http-root'
      const collectedRoot = byTrace.get(root.traceId)?.get(root.spanId)
      if (!collectedRoot || collectedRoot.kind !== 'root' || collectedRoot.parentSpanId !== null)
        return 'missing-collected-root'
      if (!counters) return 'missing-connected-d1-spans'
      return null
    }
  })
  const missing = evidence.filter((entry) => entry.missingReason !== null)
  const mismatches = evidence.filter((entry) => entry.missingReason === null && !entry.matches)
  const matched = evidence.filter((entry) => entry.matches).length
  return {
    source: 'Cloudflare connected D1 span counters compared with HTTP D1 response headers',
    version: expectedVersion,
    expected: observations.length,
    matched,
    missing,
    mismatches,
    completeCoverage: matched === observations.length && unattributedD1Spans.length === 0,
    httpMetadataCoverage: {
      expected: observations.length,
      matched: observations.length,
      completeCoverage: true,
    },
    evidence,
    unattributedD1Spans,
    wholeTraceCompletenessClaimed: false,
    limitations: [
      'HTTP D1 헤더 완전성과 독립 span 대조는 별도입니다. 누락 root·끊어진 부모·순환 span을 시간으로 추정 배정하지 않습니다.',
      'batch span의 sqlStatements는 이미 가중된 SQL 문장 수입니다. wrapper와 SQL을 중복 합산하지 않으며 SQL 시간은 CPU로 쓰지 않습니다.',
      '카운터가 일치해도 전체 trace의 span 개수를 확인한 결과는 아닙니다. 공개키 fetch 부재와 캐시 조건은 별도의 전체 trace 검증이 필요합니다.',
    ],
  }
}
