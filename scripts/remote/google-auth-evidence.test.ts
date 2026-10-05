import { describe, expect, it } from 'vitest'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { summarizeGoogleAuthAttempt, summarizeGoogleAuthEvidence } from './google-auth-evidence.ts'
import {
  GOOGLE_AUTH_DEVELOPMENT_ORIGIN,
  GOOGLE_AUTH_DEVELOPMENT_WORKER,
} from './google-auth-harness.ts'

const VERSION = '11111111-1111-4111-8111-111111111111'
const RUN_ID = '22222222-2222-4222-8222-222222222222'
const FIRST_RAY = '0123456789abcdef'
const SECOND_RAY = 'fedcba9876543210'
const CHILD_SPAN = '3333333333333333'
const SECOND_CHILD = '4444444444444444'
const PRIVATE_MARKER = 'private-content-must-not-leak'

function observation(rayId = FIRST_RAY, overrides: Record<string, unknown> = {}) {
  return {
    requestedPhase: 'cold',
    method: 'POST',
    path: '/api/admin/auth/google',
    status: 200,
    startedAt: '2026-10-06T00:00:00.000Z',
    completedAt: '2026-10-06T00:00:00.500Z',
    rayId,
    d1: { queries: 8, rowsRead: 25, rowsWritten: 5, sqlMs: 1.25 },
    ...overrides,
  }
}

function harness(observations = [observation()], overrides: Record<string, unknown> = {}) {
  return {
    schemaVersion: 1,
    origin: GOOGLE_AUTH_DEVELOPMENT_ORIGIN,
    workerName: GOOGLE_AUTH_DEVELOPMENT_WORKER,
    runId: RUN_ID,
    observations,
    ...overrides,
  }
}

function invocation(rayId = FIRST_RAY, overrides: Record<string, unknown> = {}) {
  return {
    source: 'invocation',
    rayId,
    method: 'POST',
    path: '/api/admin/auth/google',
    status: 200,
    cpuMs: 4,
    outcome: 'ok',
    version: VERSION,
    ...overrides,
  }
}

function root(rayId = FIRST_RAY, overrides: Record<string, unknown> = {}) {
  return {
    ...invocation(rayId),
    source: 'root-span',
    workerName: GOOGLE_AUTH_DEVELOPMENT_WORKER,
    handlerType: 'fetch',
    trigger: 'http',
    eventId: `synthetic-${rayId}`,
    traceId: rayId.repeat(2),
    spanId: rayId,
    ...overrides,
  }
}

function completeTrace(
  rayId = FIRST_RAY,
  fetchesKeys = true,
  overrides: Record<string, unknown> = {},
) {
  return {
    rayId,
    workerName: GOOGLE_AUTH_DEVELOPMENT_WORKER,
    version: VERSION,
    traceId: rayId.repeat(2),
    rootSpanId: rayId,
    complete: true,
    expectedSpans: 2,
    spans: [
      { spanId: rayId, parentSpanId: null, kind: 'root', isGoogleJwksFetch: false },
      { spanId: CHILD_SPAN, parentSpanId: rayId, kind: 'fetch', isGoogleJwksFetch: fetchesKeys },
    ],
    ...overrides,
  }
}

function summary(
  overrides: {
    harness?: unknown
    invocations?: unknown
    roots?: unknown
    traces?: unknown
    version?: string
  } = {},
) {
  return summarizeGoogleAuthEvidence(
    overrides.harness ?? harness(),
    overrides.invocations ?? [invocation()],
    overrides.roots ?? [root()],
    overrides.traces ?? [completeTrace()],
    overrides.version ?? VERSION,
  )
}

/** 누락 두 건을 포함해 모든 HTTP·D1이 보존되는지 실제 분포 수로 확인한다. */
function incompleteAttemptFixture() {
  const rays = Array.from({ length: 53 }, (_, index) => (index + 1).toString(16).padStart(16, '0'))
  const observations = rays.map((rayId, index) => {
    if (index < 10) return observation(rayId)
    return observation(rayId, {
      method: 'GET',
      path: '/api/admin/me',
      d1: { queries: 2, rowsRead: 12, rowsWritten: 0, sqlMs: 0.5 },
    })
  })
  const identities = observations.slice(0, 51).map((entry, index) => ({
    method: entry.method,
    path: entry.path,
    cpuMs: index === 0 ? 16 : 4,
  }))
  return {
    harness: harness(observations),
    invocations: identities.map((identity, index) => invocation(rays[index], identity)),
    roots: identities.map((identity, index) => root(rays[index], identity)),
    traces: rays
      .slice(0, 9)
      .map((rayId, index) => completeTrace(rayId, false, { complete: index !== 0 })),
  }
}

describe('actual Google authentication evidence summaries', () => {
  it('preserves all 53 HTTP/D1 observations while strictly correlating only 51 known CPU samples', () => {
    const fixture = incompleteAttemptFixture()
    const attempt = summarizeGoogleAuthAttempt(
      fixture.harness,
      fixture.invocations,
      fixture.roots,
      fixture.traces,
      VERSION,
    )
    expect(attempt).toMatchObject({
      requests: 53,
      successfulLogins: 10,
      consumption: { queries: 166, rowsRead: 766, rowsWritten: 50 },
      d1Coverage: { expected: 53, matched: 53, completeCoverage: true },
      cpu: {
        expected: 53,
        matched: 51,
        completeCoverage: false,
        allWithinFreeCpu: false,
        aboveLimitRequests: 1,
      },
      googleKeyFetch: { classifications: { included: 0, absent: 8, incomplete: 2 } },
    })
    expect(attempt.cpu.summary['cold:session']?.count).toBe(41)
    expect(attempt.http['cold:session']?.requests).toBe(43)
    expect(attempt.cpu.missing).toHaveLength(2)
    expect(attempt.cpu.missing[0]).toMatchObject({
      phase: 'cold',
      kind: 'session',
      method: 'GET',
      path: '/api/admin/me',
    })
    for (const missing of attempt.cpu.missing) expect(missing).not.toHaveProperty('cpuMs')
    expect(() =>
      summarizeGoogleAuthEvidence(
        fixture.harness,
        fixture.invocations,
        fixture.roots,
        fixture.traces,
        VERSION,
      ),
    ).toThrow()
  })

  it('retains no fake zero CPU distribution when the entire invocation evidence is missing', () => {
    const attempt = summarizeGoogleAuthAttempt(harness(), [], [], [], VERSION)
    expect(attempt.cpu).toMatchObject({
      expected: 1,
      matched: 0,
      summary: {},
      completeCoverage: false,
      versions: [],
    })
    expect(attempt.consumption).toEqual({ queries: 8, rowsRead: 25, rowsWritten: 5 })
    expect(attempt.googleKeyFetch.classifications.incomplete).toBe(1)
  })

  it('still rejects conflicting known CPU evidence in a partial attempt', () => {
    const fixture = incompleteAttemptFixture()
    fixture.roots[0] = { ...fixture.roots[0]!, cpuMs: 17 }
    expect(() =>
      summarizeGoogleAuthAttempt(
        fixture.harness,
        fixture.invocations,
        fixture.roots,
        fixture.traces,
        VERSION,
      ),
    ).toThrow()
  })

  it('saves an incomplete CLI attempt and exits 1 without claiming complete verification', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'bjj-auth-evidence-test-'))
    try {
      const fixture = incompleteAttemptFixture()
      const inputPaths = ['harness', 'invocations', 'roots', 'traces'].map((name) =>
        join(directory, `${name}.json`),
      )
      const inputs = [fixture.harness, fixture.invocations, fixture.roots, fixture.traces]
      await Promise.all(
        inputPaths.map((path, index) => writeFile(path, JSON.stringify(inputs[index]))),
      )
      const outputPath = join(directory, 'attempt.json')
      const scriptPath = fileURLToPath(
        new URL('../verify-google-auth-evidence.ts', import.meta.url),
      )
      const result = spawnSync(process.execPath, [scriptPath, ...inputPaths, VERSION, outputPath], {
        encoding: 'utf8',
      })
      expect(result.status).toBe(1)
      expect(result.stderr).toContain('미완료 계측 회차')
      const saved: unknown = JSON.parse(await readFile(outputPath, 'utf8'))
      expect(saved).toMatchObject({ requests: 53, cpu: { matched: 51, completeCoverage: false } })
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })
  it('correlates all HTTP CPU and D1 samples without duplicating root cross-checks', () => {
    const report = summary({
      harness: harness([observation(), observation(SECOND_RAY, { requestedPhase: 'warm' })]),
      invocations: [invocation(), invocation(SECOND_RAY)],
      roots: [root(), root(SECOND_RAY)],
      traces: [completeTrace(), completeTrace(SECOND_RAY, false)],
    })
    expect(report).toMatchObject({
      requests: 2,
      successfulLogins: 2,
      failedLogins: 0,
      consumption: { queries: 16, rowsRead: 50, rowsWritten: 10 },
      cpu: { matched: 2, crossChecked: 2, allWithinFreeCpu: true },
      googleKeyFetch: {
        classifications: { included: 1, absent: 1, incomplete: 0 },
        completeCoverage: true,
        isolateColdStartConfirmed: false,
      },
    })
    expect(report.http['cold:google-login']?.sqlMs.total).toBe(1.25)
  })

  it('classifies key fetch evidence independently of requested cold/warm labels', () => {
    expect(
      summary({ traces: [completeTrace(FIRST_RAY, false)] }).googleKeyFetch.evidence[0],
    ).toMatchObject({ requestedPhase: 'cold', classification: 'fetch-absent' })
    expect(
      summary({ harness: harness([observation(FIRST_RAY, { requestedPhase: 'warm' })]) })
        .googleKeyFetch.evidence[0]?.classification,
    ).toBe('fetch-included')
  })

  it('keeps missing and explicitly incomplete trace evidence unconfirmed', () => {
    for (const traces of [[], [completeTrace(FIRST_RAY, true, { complete: false })]]) {
      const report = summary({ traces })
      expect(report.googleKeyFetch.classifications).toEqual({
        included: 0,
        absent: 0,
        incomplete: 1,
      })
      expect(report.googleKeyFetch.completeCoverage).toBe(false)
    }
    const report = summary({ roots: [] })
    expect(report.cpu.sourceCounts.invocations).toBe(1)
    expect(report.googleKeyFetch.evidence[0]?.classification).toBe('incomplete')
  })

  it('does not infer key fetch absence from missing children or mismatched span counts', () => {
    const missingParent = completeTrace(FIRST_RAY, false, {
      spans: [
        { spanId: FIRST_RAY, parentSpanId: null, kind: 'root', isGoogleJwksFetch: false },
        { spanId: CHILD_SPAN, parentSpanId: SECOND_CHILD, kind: 'fetch', isGoogleJwksFetch: false },
      ],
    })
    for (const trace of [completeTrace(FIRST_RAY, false, { expectedSpans: 3 }), missingParent])
      expect(summary({ traces: [trace] }).googleKeyFetch.evidence[0]?.classification).toBe(
        'incomplete',
      )
  })

  it('rejects cycles and disconnected second roots as incomplete trace coverage', () => {
    const malformedSpans = [
      { spanId: CHILD_SPAN, parentSpanId: CHILD_SPAN, kind: 'fetch', isGoogleJwksFetch: true },
      { spanId: CHILD_SPAN, parentSpanId: null, kind: 'root', isGoogleJwksFetch: false },
    ]
    for (const child of malformedSpans) {
      const trace = completeTrace(FIRST_RAY, true, {
        spans: [
          { spanId: FIRST_RAY, parentSpanId: null, kind: 'root', isGoogleJwksFetch: false },
          child,
        ],
      })
      expect(summary({ traces: [trace] }).googleKeyFetch.evidence[0]?.classification).toBe(
        'incomplete',
      )
    }
  })

  it('treats the 10ms boundary conservatively and rejects fractional integer-display CPU', () => {
    for (const cpuMs of [0, 9, 10, 12]) {
      const report = summary({
        invocations: [invocation(FIRST_RAY, { cpuMs })],
        roots: [root(FIRST_RAY, { cpuMs })],
      })
      expect(report.cpu.allWithinFreeCpu).toBe(cpuMs < 10)
      expect(report.cpu.atLimitRequests).toBe(Number(cpuMs === 10))
      expect(report.cpu.aboveLimitRequests).toBe(Number(cpuMs > 10))
    }
    expect(() => summary({ invocations: [invocation(FIRST_RAY, { cpuMs: 0.5 })] })).toThrow()
  })

  it('rejects missing measurements instead of replacing them with zero', () => {
    for (const field of ['queries', 'rowsRead', 'rowsWritten', 'sqlMs']) {
      expect(() =>
        summary({
          harness: harness([
            observation(FIRST_RAY, {
              d1: {
                queries: 8,
                rowsRead: 25,
                rowsWritten: 5,
                sqlMs: 1.25,
                [field]: null,
              },
            }),
          ]),
        }),
      ).toThrow()
    }
    expect(() => summary({ invocations: [], roots: [] })).toThrow()
    expect(() => summary({ harness: harness([observation(FIRST_RAY, { rayId: null })]) })).toThrow()
  })

  it('preserves expected HTTP rejection consumption without claiming a rejected Google login succeeded', () => {
    const revoked = observation(SECOND_RAY, { method: 'GET', path: '/api/admin/me', status: 401 })
    const report = summary({
      harness: harness([observation(), revoked]),
      invocations: [
        invocation(),
        invocation(SECOND_RAY, { method: 'GET', path: '/api/admin/me', status: 401 }),
      ],
      roots: [root(), root(SECOND_RAY, { method: 'GET', path: '/api/admin/me', status: 401 })],
    })
    expect(report.requests).toBe(2)
    expect(report.successfulLogins).toBe(1)
    expect(report.http['cold:session']?.statuses['401']).toBe(1)
  })

  it('requires the exact development origin, Worker, version, source and request identity', () => {
    const invalidInputs = [
      { harness: harness(undefined, { origin: 'https://other.example' }) },
      { harness: harness(undefined, { workerName: 'other-worker' }) },
      { harness: harness(undefined, { runId: PRIVATE_MARKER }) },
      { invocations: [invocation(FIRST_RAY, { source: 'root-span' })] },
      { invocations: [invocation(FIRST_RAY, { version: RUN_ID })] },
      { invocations: [invocation(FIRST_RAY, { path: `/api/admin/me?secret=${PRIVATE_MARKER}` })] },
      { traces: [completeTrace(FIRST_RAY, true, { workerName: 'other-worker' })] },
      { traces: [completeTrace(FIRST_RAY, true, { version: RUN_ID })] },
      { traces: [completeTrace(FIRST_RAY, true, { traceId: SECOND_RAY.repeat(2) })] },
      { traces: [completeTrace(FIRST_RAY, true, { rootSpanId: SECOND_RAY })] },
    ]
    for (const input of invalidInputs) expect(() => summary(input)).toThrow()
  })

  it('rejects duplicate HTTP rays, CPU evidence and trace/span identities', () => {
    for (const input of [
      { harness: harness([observation(), observation()]) },
      { invocations: [invocation(), invocation()] },
      { roots: [root(), root()] },
      { traces: [completeTrace(), completeTrace()] },
      {
        traces: [
          completeTrace(FIRST_RAY, true, {
            spans: [
              { spanId: FIRST_RAY, parentSpanId: null, kind: 'root', isGoogleJwksFetch: false },
              {
                spanId: FIRST_RAY,
                parentSpanId: FIRST_RAY,
                kind: 'fetch',
                isGoogleJwksFetch: true,
              },
            ],
          }),
        ],
      },
    ])
      expect(() => summary(input)).toThrow()
  })

  it('projects no private extra fields into reports or malformed-field errors', () => {
    const privateFields = {
      credential: PRIVATE_MARKER,
      cookie: PRIVATE_MARKER,
      sql: PRIVATE_MARKER,
      email: PRIVATE_MARKER,
    }
    const report = summary({
      harness: harness([observation(FIRST_RAY, privateFields)], privateFields),
      invocations: [invocation(FIRST_RAY, privateFields)],
      roots: [root(FIRST_RAY, privateFields)],
      traces: [completeTrace(FIRST_RAY, true, privateFields)],
    })
    expect(JSON.stringify(report)).not.toContain(PRIVATE_MARKER)
    try {
      summary({ invocations: [invocation(FIRST_RAY, { rayId: PRIVATE_MARKER })] })
      throw new Error('식별자 오류를 거절하지 않았습니다.')
    } catch (error) {
      expect(String(error)).not.toContain(PRIVATE_MARKER)
    }
  })

  it('does not approve zero-success or wrong-method Google samples', () => {
    expect(() =>
      summary({
        harness: harness([observation(FIRST_RAY, { status: 403 })]),
        invocations: [invocation(FIRST_RAY, { status: 403 })],
        roots: [root(FIRST_RAY, { status: 403 })],
        traces: [],
      }),
    ).toThrow()
    expect(() =>
      summary({ harness: harness([observation(FIRST_RAY, { method: 'GET' })]) }),
    ).toThrow()
  })
})
