import { describe, expect, it } from 'vitest'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { summarizeGoogleAuthD1Evidence } from './google-auth-d1-evidence.ts'
import {
  GOOGLE_AUTH_DEVELOPMENT_ORIGIN,
  GOOGLE_AUTH_DEVELOPMENT_WORKER,
} from './google-auth-harness.ts'

const VERSION = '11111111-1111-4111-8111-111111111111'
const RUN_ID = '22222222-2222-4222-8222-222222222222'
const RAY = '0123456789abcdef'
const SECOND_RAY = 'fedcba9876543210'
const TRACE = RAY.repeat(2)
const FIRST_D1 = '3333333333333333'
const BATCH_D1 = '4444444444444444'
const FETCH = '5555555555555555'
const UNKNOWN_PARENT = '6666666666666666'
const PRIVATE_MARKER = 'private-value-must-not-leak'

function observation(rayId = RAY, overrides: Record<string, unknown> = {}) {
  return {
    rayId,
    method: 'POST',
    path: '/api/admin/auth/google',
    status: 200,
    requestedPhase: 'functional',
    startedAt: '2026-10-06T00:00:00.000Z',
    completedAt: '2026-10-06T00:00:01.000Z',
    d1: { queries: 3, rowsRead: 10, rowsWritten: 2, sqlMs: 1.5 },
    ...overrides,
  }
}

function harness(observations = [observation()]) {
  return {
    schemaVersion: 1,
    origin: GOOGLE_AUTH_DEVELOPMENT_ORIGIN,
    workerName: GOOGLE_AUTH_DEVELOPMENT_WORKER,
    runId: RUN_ID,
    observations,
  }
}

function root(rayId = RAY, overrides: Record<string, unknown> = {}) {
  return {
    source: 'root-span',
    workerName: GOOGLE_AUTH_DEVELOPMENT_WORKER,
    handlerType: 'fetch',
    trigger: 'http',
    outcome: 'ok',
    version: VERSION,
    rayId,
    method: 'POST',
    path: '/api/admin/auth/google',
    status: 200,
    traceId: rayId.repeat(2),
    spanId: rayId,
    eventId: `synthetic-${rayId}`,
    cpuMs: 4,
    ...overrides,
  }
}

function span(
  spanId: string,
  kind: string,
  parentSpanId: string | null,
  d1: unknown = null,
  overrides: Record<string, unknown> = {},
) {
  return { traceId: TRACE, spanId, parentSpanId, kind, d1, version: VERSION, ...overrides }
}

function spans() {
  return [
    span(RAY, 'root', null),
    span(FETCH, 'fetch', RAY),
    span(FIRST_D1, 'd1', RAY, { sqlStatements: 1, rowsRead: 4, rowsWritten: 0, sqlMs: 0.3 }),
    span(BATCH_D1, 'd1', FETCH, { sqlStatements: 2, rowsRead: 6, rowsWritten: 2, sqlMs: 0.4 }),
  ]
}

function summary(
  overrides: { harness?: unknown; roots?: unknown; spans?: unknown; version?: string } = {},
) {
  return summarizeGoogleAuthD1Evidence(
    overrides.harness ?? harness(),
    overrides.roots ?? [root()],
    overrides.spans ?? spans(),
    overrides.version ?? VERSION,
  )
}

describe('independent Google authentication D1 span reconciliation', () => {
  it('counts batch SQL statements once through connected parents and keeps SQL time separate from CPU', () => {
    const report = summary()
    expect(report).toMatchObject({
      expected: 1,
      matched: 1,
      completeCoverage: true,
      missing: [],
      mismatches: [],
      unattributedD1Spans: [],
      wholeTraceCompletenessClaimed: false,
      httpMetadataCoverage: { expected: 1, matched: 1, completeCoverage: true },
    })
    expect(report.evidence[0]).toMatchObject({
      header: { queries: 3, rowsRead: 10, rowsWritten: 2, sqlMs: 1.5 },
      observed: { d1Spans: 2, sqlStatements: 3, rowsRead: 10, rowsWritten: 2, sqlMs: 0.7 },
      matches: true,
    })
    expect(report.evidence[0]).not.toHaveProperty('cpuMs')
  })

  it('reconciles every fixed HTTP path including rejected session checks without mixing traces', () => {
    const session = observation(SECOND_RAY, {
      method: 'GET',
      path: '/api/admin/me',
      status: 401,
      d1: { queries: 1, rowsRead: 1, rowsWritten: 0, sqlMs: 0.1 },
    })
    const report = summary({
      harness: harness([observation(), session]),
      roots: [root(), root(SECOND_RAY, { method: 'GET', path: '/api/admin/me', status: 401 })],
      spans: [
        ...spans(),
        span(SECOND_RAY, 'root', null, null, { traceId: SECOND_RAY.repeat(2) }),
        span(
          FIRST_D1,
          'd1',
          SECOND_RAY,
          { sqlStatements: 1, rowsRead: 1, rowsWritten: 0, sqlMs: 0.1 },
          { traceId: SECOND_RAY.repeat(2) },
        ),
      ],
    })
    expect(report).toMatchObject({ expected: 2, matched: 2, completeCoverage: true })
    expect(report.evidence[1]?.observed?.rowsRead).toBe(1)
  })

  it('keeps complete header metadata when the HTTP root or collected root is missing without zero fill', () => {
    for (const [roots, collected, reason] of [
      [[], spans(), 'missing-http-root'],
      [[root()], spans().filter((entry) => entry.kind !== 'root'), 'missing-collected-root'],
    ] as const) {
      const report = summary({ roots, spans: collected })
      expect(report).toMatchObject({
        expected: 1,
        matched: 0,
        completeCoverage: false,
        httpMetadataCoverage: { completeCoverage: true },
      })
      expect(report.missing[0]?.missingReason).toBe(reason)
      expect(report.evidence[0]?.observed).toBeNull()
      expect(report.unattributedD1Spans).toHaveLength(2)
    }
  })

  it('does not assign orphan or cyclic D1 spans by request time or another trace', () => {
    for (const overrides of [
      { parentSpanId: UNKNOWN_PARENT },
      { parentSpanId: FIRST_D1 },
      { traceId: SECOND_RAY.repeat(2) },
    ]) {
      const collected = spans()
      collected[2] = span(
        FIRST_D1,
        'd1',
        RAY,
        { sqlStatements: 1, rowsRead: 4, rowsWritten: 0, sqlMs: 0.3 },
        { ...overrides, timestamp: '2026-10-06T00:00:00.000Z' },
      )
      const report = summary({ spans: collected })
      expect(report.completeCoverage).toBe(false)
      expect(report.mismatches).toHaveLength(1)
      expect(report.unattributedD1Spans).toHaveLength(1)
    }
    const extra = summary({
      spans: [
        ...spans(),
        span(UNKNOWN_PARENT, 'd1', UNKNOWN_PARENT, {
          sqlStatements: 1,
          rowsRead: 0,
          rowsWritten: 0,
          sqlMs: 0,
        }),
      ],
    })
    expect(extra.matched).toBe(1)
    expect(extra.completeCoverage).toBe(false)
    expect(extra.unattributedD1Spans).toHaveLength(1)
  })

  it('reports SQL statement, read and write mismatches rather than altering HTTP counters', () => {
    for (const field of ['queries', 'rowsRead', 'rowsWritten']) {
      const report = summary({
        harness: harness([
          observation(RAY, {
            d1: { queries: 3, rowsRead: 10, rowsWritten: 2, sqlMs: 1.5, [field]: 20 },
          }),
        ]),
      })
      expect(report).toMatchObject({ matched: 0, completeCoverage: false })
      expect(report.mismatches).toHaveLength(1)
      expect(report.evidence[0]?.observed).toMatchObject({
        sqlStatements: 3,
        rowsRead: 10,
        rowsWritten: 2,
      })
    }
    expect(
      summary({ spans: spans().filter((entry) => entry.kind !== 'd1') }).missing[0]?.missingReason,
    ).toBe('missing-connected-d1-spans')
  })

  it('rejects duplicate identifiers, changed versions and roots that do not match the actual HTTP', () => {
    for (const input of [
      { harness: harness([observation(), observation()]) },
      { roots: [root(), root()] },
      { spans: [...spans(), spans()[2]] },
      { spans: [span(RAY, 'root', null, null, { version: RUN_ID })] },
      { roots: [root(RAY, { version: RUN_ID })] },
      { roots: [root(RAY, { status: 401 })] },
      { roots: [root(RAY, { path: '/api/admin/me', method: 'GET' })] },
      { roots: [root(RAY, { workerName: 'other-worker' })] },
    ])
      expect(() => summary(input)).toThrow()
  })

  it('requires positive SQL statements and safe counters including overflow without private errors', () => {
    for (const fields of [
      { sqlStatements: 0 },
      { sqlStatements: null },
      { rowsRead: 0.5 },
      { rowsWritten: -1 },
      { sqlMs: PRIVATE_MARKER },
      { sqlMs: Infinity },
    ]) {
      const collected = spans()
      collected[2] = span(FIRST_D1, 'd1', RAY, {
        sqlStatements: 1,
        rowsRead: 4,
        rowsWritten: 0,
        sqlMs: 0.3,
        ...fields,
      })
      expect(() => summary({ spans: collected })).toThrow()
    }
    const overflow = spans()
    overflow[2] = span(FIRST_D1, 'd1', RAY, {
      sqlStatements: 1,
      rowsRead: Number.MAX_SAFE_INTEGER,
      rowsWritten: 0,
      sqlMs: 0.3,
    })
    expect(() => summary({ spans: overflow })).toThrow()
    const report = summary({
      spans: spans().map((entry) => ({
        ...entry,
        sql: PRIVATE_MARKER,
        headers: PRIVATE_MARKER,
        credential: PRIVATE_MARKER,
      })),
    })
    expect(JSON.stringify(report)).not.toContain(PRIVATE_MARKER)
    try {
      summary({ roots: [root(RAY, { traceId: PRIVATE_MARKER })] })
      throw new Error('잘못된 D1 식별자를 거절하지 않았습니다.')
    } catch (error) {
      expect(String(error)).not.toContain(PRIVATE_MARKER)
      expect(String(error)).not.toContain('잘못된 D1 식별자를 거절하지 않았습니다.')
    }
  })

  it('saves optional CLI D1 comparisons before returning exit 1 for incomplete span evidence', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'bjj-auth-d1-evidence-test-'))
    try {
      const paths = ['harness', 'invocations', 'roots', 'traces', 'spans', 'tail'].map((name) =>
        join(directory, `${name}.json`),
      )
      const collected = spans()
      const trace = {
        rayId: RAY,
        workerName: GOOGLE_AUTH_DEVELOPMENT_WORKER,
        version: VERSION,
        traceId: TRACE,
        rootSpanId: RAY,
        complete: true,
        expectedSpans: collected.length,
        spans: collected.map((entry) => ({
          spanId: entry.spanId,
          parentSpanId: entry.parentSpanId,
          kind: entry.kind,
          isGoogleJwksFetch: entry.kind === 'fetch',
        })),
      }
      const tail = {
        ...root(),
        source: 'tail-invocation',
        provenance: 'Cloudflare TraceItem via live Wrangler JSON',
        wallMs: 500,
        eventTimestamp: Date.parse('2026-10-06T00:00:00.000Z'),
        capturedAt: '2026-10-06T00:00:01.000Z',
        truncated: false,
      }
      const inputs = [
        harness(),
        [{ ...root(), source: 'invocation' }],
        [root()],
        [trace],
        collected,
        [tail],
      ]
      await Promise.all(paths.map((path, index) => writeFile(path, JSON.stringify(inputs[index]))))
      const outputPath = join(directory, 'attempt.json')
      const scriptPath = fileURLToPath(
        new URL('../verify-google-auth-evidence.ts', import.meta.url),
      )
      const args = [scriptPath, ...paths.slice(0, 4), VERSION, outputPath]
      for (const flags of [
        ['--d1-spans', paths[4]!],
        ['--tail-invocations', paths[5]!, '--d1-spans', paths[4]!],
      ]) {
        const result = spawnSync(process.execPath, [...args, ...flags], { encoding: 'utf8' })
        expect(result.status).toBe(0)
        const saved: unknown = JSON.parse(await readFile(outputPath, 'utf8'))
        expect(saved).toMatchObject({ d1SpanCorroboration: { matched: 1, completeCoverage: true } })
      }
      await writeFile(paths[4]!, JSON.stringify(collected.filter((entry) => entry.kind !== 'd1')))
      const incomplete = spawnSync(process.execPath, [...args, '--d1-spans', paths[4]!], {
        encoding: 'utf8',
      })
      expect(incomplete.status).toBe(1)
      expect(incomplete.stderr).toContain('미완료 D1 대조 회차')
      const saved: unknown = JSON.parse(await readFile(outputPath, 'utf8'))
      expect(saved).toMatchObject({
        d1Coverage: { completeCoverage: true },
        d1SpanCorroboration: { matched: 0, completeCoverage: false },
      })
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })
})
