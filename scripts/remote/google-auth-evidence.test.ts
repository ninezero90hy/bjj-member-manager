import { describe, expect, it } from 'vitest'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  summarizeGoogleAuthAttempt,
  summarizeGoogleAuthCollection,
  summarizeGoogleAuthEvidence,
} from './google-auth-evidence.ts'
import {
  GOOGLE_AUTH_DEVELOPMENT_ORIGIN,
  GOOGLE_AUTH_DEVELOPMENT_WORKER,
} from './google-auth-harness.ts'

const VERSION = '11111111-1111-4111-8111-111111111111'
const RUN_ID = '22222222-2222-4222-8222-222222222222'
const FIRST_RAY = '0123456789abcdef'
const SECOND_RAY = 'fedcba9876543210'
const THIRD_RAY = '1111222233334444'
const CACHE_ID = '33333333-3333-4333-8333-333333333333'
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

function liveTail(rayId = FIRST_RAY, overrides: Record<string, unknown> = {}) {
  return {
    ...invocation(rayId),
    source: 'tail-invocation',
    provenance: 'Cloudflare TraceItem via live Wrangler JSON',
    workerName: GOOGLE_AUTH_DEVELOPMENT_WORKER,
    wallMs: 500,
    eventTimestamp: Date.parse('2026-10-06T00:00:00.000Z'),
    capturedAt: '2026-10-06T00:00:01.000Z',
    truncated: false,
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

function cacheObservation(overrides: Record<string, unknown> = {}) {
  return {
    cacheInstanceId: CACHE_ID,
    cacheStateBefore: 'initial',
    freshBefore: false,
    freshAfter: true,
    reloadingBefore: false,
    reloadingAfter: false,
    hasLoadedBefore: false,
    hasLoadedAfter: true,
    lastSuccessfulKeyResolutionAtBefore: null,
    lastSuccessfulKeyResolutionAtAfter: Date.parse('2026-10-06T00:00:00.400Z'),
    keyResolved: true,
    concurrent: false,
    ...overrides,
  }
}

/** warm 선택 시각이 갱신돼도 TTL 시작으로 오인하지 않는 실제 순서의 가상 메타다. */
function cacheLifecycleFixture() {
  const firstResolution = Date.parse('2026-10-06T00:00:00.400Z')
  const freshResolution = Date.parse('2026-10-06T00:09:30.400Z')
  const observations = [
    observation(FIRST_RAY, { requestedPhase: 'warm', jwks: cacheObservation() }),
    observation(SECOND_RAY, {
      requestedPhase: 'cold',
      startedAt: '2026-10-06T00:09:30.000Z',
      completedAt: '2026-10-06T00:09:30.500Z',
      jwks: cacheObservation({
        cacheStateBefore: 'fresh',
        freshBefore: true,
        hasLoadedBefore: true,
        lastSuccessfulKeyResolutionAtBefore: firstResolution,
        lastSuccessfulKeyResolutionAtAfter: freshResolution,
      }),
    }),
    observation(THIRD_RAY, {
      requestedPhase: 'functional',
      startedAt: '2026-10-06T00:10:11.000Z',
      completedAt: '2026-10-06T00:10:11.500Z',
      jwks: cacheObservation({
        cacheStateBefore: 'expired',
        hasLoadedBefore: true,
        lastSuccessfulKeyResolutionAtBefore: freshResolution,
        lastSuccessfulKeyResolutionAtAfter: Date.parse('2026-10-06T00:10:11.400Z'),
      }),
    }),
  ]
  const costs = [8, 3, 9]
  return {
    harness: harness(observations),
    invocations: observations.map((entry, index) =>
      invocation(entry.rayId, { cpuMs: costs[index] }),
    ),
    roots: observations.map((entry, index) => root(entry.rayId, { cpuMs: costs[index] })),
    traces: [completeTrace(), completeTrace(SECOND_RAY, false), completeTrace(THIRD_RAY)],
  }
}

describe('actual Google authentication evidence summaries', () => {
  it('selects each real request once from three independent CPU sources and reuses cache statistics', () => {
    const fixture = cacheLifecycleFixture()
    const report = summarizeGoogleAuthCollection(
      fixture.harness,
      fixture.invocations.slice(0, 1),
      fixture.roots.slice(0, 2),
      fixture.traces,
      VERSION,
      [
        liveTail(FIRST_RAY, { cpuMs: 8 }),
        liveTail(SECOND_RAY, { cpuMs: 3 }),
        liveTail(THIRD_RAY, { cpuMs: 9 }),
      ],
    )
    expect(report.cpu).toMatchObject({
      expected: 3,
      matched: 3,
      completeCoverage: true,
      observedSourceCounts: { storedInvocations: 1, rootSpans: 2, liveTailInvocations: 3 },
      selectedSourceCounts: { storedInvocations: 1, rootSpanFallback: 1, liveTailFallback: 1 },
      crossCheckCounts: {
        storedInvocationAndRoot: 1,
        storedInvocationAndTail: 1,
        rootAndTail: 2,
        allThree: 1,
      },
    })
    expect(report.cpu.evidence?.map((entry) => entry.selectedSource)).toEqual([
      'invocation',
      'root-span',
      'tail-invocation',
    ])
    expect(report.cpu.evidence?.[0]?.sources).toEqual([
      'invocation',
      'root-span',
      'tail-invocation',
    ])
    expect(report.googleKeyCache.summary.expired).toMatchObject({
      requests: 1,
      cpuKnownSamples: 1,
      cpuMissingSamples: 0,
      cpuMs: { count: 1, max: 9 },
    })
    // live CPU가 있어도 별도의 공식 root trace를 대신하지 않는다.
    expect(report.googleKeyCache.lifecycleConfirmed).toBe(false)
    expect(report.googleKeyFetch.evidence[2]?.classification).toBe('incomplete')
    expect(report.cpu.liveTail?.samples[2]).toMatchObject({
      source: 'tail-invocation',
      capturedAt: '2026-10-06T00:00:01.000Z',
      wallMs: 500,
    })
  })

  it('keeps 13ms CPU decisive after all three sources agree without tripling consumption', () => {
    const report = summarizeGoogleAuthCollection(
      harness([observation(FIRST_RAY, { jwks: cacheObservation() })]),
      [invocation(FIRST_RAY, { cpuMs: 13 })],
      [root(FIRST_RAY, { cpuMs: 13 })],
      [completeTrace()],
      VERSION,
      [liveTail(FIRST_RAY, { cpuMs: 13 })],
    )
    expect(report.cpu).toMatchObject({
      matched: 1,
      aboveLimitRequests: 1,
      allWithinFreeCpu: false,
      crossCheckCounts: { allThree: 1 },
    })
    expect(report.cpu.summary['cold:google-login']).toMatchObject({ count: 1, max: 13, total: 13 })
    expect(report.googleKeyCache.summary.initial?.cpuMs).toMatchObject({ count: 1, max: 13 })
    expect(report.consumption).toEqual({ queries: 8, rowsRead: 25, rowsWritten: 5 })
  })

  it('accepts tail-only CPU without pretending it is a stored invocation or full trace', () => {
    const report = summarizeGoogleAuthCollection(harness(), [], [], [], VERSION, [liveTail()])
    expect(report.cpu).toMatchObject({
      matched: 1,
      completeCoverage: true,
      sourceCounts: { invocations: 0, rootSpanFallback: 0 },
      observedSourceCounts: { storedInvocations: 0, rootSpans: 0, liveTailInvocations: 1 },
      selectedSourceCounts: { storedInvocations: 0, rootSpanFallback: 0, liveTailFallback: 1 },
    })
    expect(report.googleKeyFetch.completeCoverage).toBe(false)
    expect(() => summary({ invocations: [liveTail()] })).toThrow()
    expect(() => summary({ invocations: [], roots: [liveTail()] })).toThrow()
  })

  it('leaves two earlier unknown CPUs missing when later live tail samples only overlap known requests', () => {
    const fixture = incompleteAttemptFixture()
    const existing = fixture.invocations[50]!
    const report = summarizeGoogleAuthCollection(
      fixture.harness,
      fixture.invocations,
      fixture.roots,
      fixture.traces,
      VERSION,
      [
        liveTail(existing.rayId, {
          method: existing.method,
          path: existing.path,
          cpuMs: existing.cpuMs,
        }),
      ],
    )
    expect(report.cpu.matched).toBe(51)
    expect(report.cpu.missing).toHaveLength(2)
    expect(report.cpu.completeCoverage).toBe(false)
    expect(report.cpu.selectedSourceCounts?.liveTailFallback).toBe(0)
    expect(report.d1Coverage).toMatchObject({ expected: 53, matched: 53, completeCoverage: true })
    for (const missing of report.cpu.missing) expect(missing).not.toHaveProperty('cpuMs')
  })

  it('rejects conflicts for every pair of CPU sources rather than choosing a convenient value', () => {
    const pairs = [
      { invocations: [invocation()], roots: [], tails: [liveTail(FIRST_RAY, { cpuMs: 5 })] },
      { invocations: [], roots: [root()], tails: [liveTail(FIRST_RAY, { cpuMs: 5 })] },
      { invocations: [invocation()], roots: [root(FIRST_RAY, { cpuMs: 5 })], tails: [liveTail()] },
    ]
    for (const inputs of pairs)
      expect(() =>
        summarizeGoogleAuthCollection(
          harness(),
          inputs.invocations,
          inputs.roots,
          [],
          VERSION,
          inputs.tails,
        ),
      ).toThrow()
  })

  it('validates tail provenance, exact HTTP identity, integer CPU and capture metadata without leaking extras', () => {
    const invalid = [
      { source: 'invocation' },
      { provenance: PRIVATE_MARKER },
      { workerName: 'other-worker' },
      { rayId: SECOND_RAY },
      { version: RUN_ID },
      { method: 'GET' },
      { path: '/api/admin/me' },
      { status: 401 },
      { outcome: 'exceededCpu' },
      { cpuMs: null },
      { cpuMs: 0.5 },
      { eventTimestamp: null },
      { capturedAt: PRIVATE_MARKER },
      { truncated: undefined },
    ]
    for (const fields of invalid) {
      try {
        summarizeGoogleAuthCollection(harness(), [], [], [], VERSION, [liveTail(FIRST_RAY, fields)])
        throw new Error('잘못된 live tail을 거절하지 않았습니다.')
      } catch (error) {
        expect(String(error)).not.toContain(PRIVATE_MARKER)
        expect(String(error)).not.toContain('잘못된 live tail을 거절하지 않았습니다.')
      }
    }
    expect(() =>
      summarizeGoogleAuthCollection(harness(), [], [], [], VERSION, [liveTail(), liveTail()]),
    ).toThrow()
    expect(() => summarizeGoogleAuthCollection(harness(), [], [], [], VERSION, undefined)).toThrow()
    const report = summarizeGoogleAuthCollection(harness(), [], [], [], VERSION, [
      liveTail(FIRST_RAY, {
        credential: PRIVATE_MARKER,
        cookie: PRIVATE_MARKER,
        headers: PRIVATE_MARKER,
        email: PRIVATE_MARKER,
      }),
    ])
    expect(JSON.stringify(report)).not.toContain(PRIVATE_MARKER)
  })

  describe('explicit tail files in the CLI', () => {
    async function withTailFiles(
      check: (paths: {
        inputPaths: string[]
        tailPath: string
        outputPath: string
      }) => Promise<void>,
    ) {
      const directory = await mkdtemp(join(tmpdir(), 'bjj-auth-tail-evidence-test-'))
      try {
        const fixture = cacheLifecycleFixture()
        const inputPaths = ['harness', 'invocations', 'roots', 'traces', 'tail'].map((name) =>
          join(directory, `${name}.json`),
        )
        const tails = fixture.invocations.map((entry) =>
          liveTail(entry.rayId, { cpuMs: entry.cpuMs }),
        )
        const inputs = [fixture.harness, fixture.invocations, fixture.roots, fixture.traces, tails]
        await Promise.all(
          inputPaths.map((path, index) => writeFile(path, JSON.stringify(inputs[index]))),
        )
        await check({
          inputPaths,
          tailPath: inputPaths[4]!,
          outputPath: join(directory, 'attempt.json'),
        })
      } finally {
        await rm(directory, { recursive: true, force: true })
      }
    }

    function runTailCli(inputPaths: string[], outputPath: string, flags: string[]) {
      const scriptPath = fileURLToPath(
        new URL('../verify-google-auth-evidence.ts', import.meta.url),
      )
      return spawnSync(
        process.execPath,
        [scriptPath, ...inputPaths.slice(0, 4), VERSION, outputPath, ...flags],
        { encoding: 'utf8' },
      )
    }

    it.each([true, false])('supports both flag orders (tail first: %s)', async (tailFirst) => {
      await withTailFiles(async ({ inputPaths, tailPath, outputPath }) => {
        const flags = tailFirst
          ? ['--tail-invocations', tailPath, '--require-cache-lifecycle']
          : ['--require-cache-lifecycle', '--tail-invocations', tailPath]
        expect(runTailCli(inputPaths, outputPath, flags).status).toBe(0)
        const saved: unknown = JSON.parse(await readFile(outputPath, 'utf8'))
        expect(saved).toMatchObject({
          cpu: {
            observedSourceCounts: { liveTailInvocations: 3 },
            crossCheckCounts: { allThree: 3 },
          },
          googleKeyCache: { lifecycleConfirmed: true },
        })
      })
    })

    it('saves an incomplete trace report before exit 1', async () => {
      await withTailFiles(async ({ inputPaths, tailPath, outputPath }) => {
        await Promise.all([writeFile(inputPaths[1]!, '[]'), writeFile(inputPaths[2]!, '[]')])
        const incomplete = runTailCli(inputPaths, outputPath, ['--tail-invocations', tailPath])
        expect(incomplete.status).toBe(1)
        expect(incomplete.stderr).toContain('미완료 계측 회차')
        const saved: unknown = JSON.parse(await readFile(outputPath, 'utf8'))
        expect(saved).toMatchObject({
          cpu: { matched: 3, selectedSourceCounts: { liveTailFallback: 3 } },
          googleKeyFetch: { completeCoverage: false },
        })
      })
    })

    it.each(
      [
        ['--tail-invocations'],
        ['--tail-invocations', 'tail-file', '--tail-invocations', 'tail-file'],
        ['--require-cache-lifecycle', '--require-cache-lifecycle'],
      ].map((flags) => ({ name: flags.join(' '), flags })),
    )('rejects invalid flags $name', async ({ flags }) => {
      await withTailFiles(async ({ inputPaths, tailPath, outputPath }) => {
        const args = flags.map((flag) => (flag === 'tail-file' ? tailPath : flag))
        expect(runTailCli(inputPaths, outputPath, args).status).toBe(1)
      })
    })

    it('rejects malformed tail files without printing their contents', async () => {
      await withTailFiles(async ({ inputPaths, tailPath, outputPath }) => {
        await writeFile(tailPath, `{"credential":"${PRIVATE_MARKER}",`)
        const malformed = runTailCli(inputPaths, outputPath, ['--tail-invocations', tailPath])
        expect(malformed.status).toBe(1)
        expect(`${malformed.stdout}${malformed.stderr}`).not.toContain(PRIVATE_MARKER)
      })
    })
  })

  it('proves initial, fresh reuse and TTL refresh on one cache using complete child traces', () => {
    const report = summary(cacheLifecycleFixture())
    expect(report.googleKeyCache).toMatchObject({
      metadataCoverage: { expected: 3, matched: 3, completeCoverage: true, missing: [] },
      conditions: {
        initialLoad: true,
        freshRepeatSameInstance: true,
        expiredSameInstanceWithFetch: true,
      },
      lifecycleConfirmed: true,
      proof: {
        cacheInstanceId: CACHE_ID,
        initialRayId: FIRST_RAY,
        freshRayId: SECOND_RAY,
        expiredRayId: THIRD_RAY,
        observedWaitMs: 610_500,
      },
      ttlStartTimestampObserved: false,
      cloudflareIsolateIdentityConfirmed: false,
    })
    expect(report.googleKeyCache.summary.initial?.cpuMs?.max).toBe(8)
    expect(report.googleKeyCache.summary.fresh?.cpuMs?.max).toBe(3)
    expect(report.googleKeyCache.summary.expired?.cpuMs?.max).toBe(9)
    expect(report.googleKeyCache.evidence.map((entry) => entry.requestedPhase)).toEqual([
      'warm',
      'cold',
      'functional',
    ])
    // 마지막 warm 선택으로부터 41초여도 공식 fresh=false와 전체 fetch로 만료를 확인한다.
    const expired = report.googleKeyCache.evidence[2]?.jwks
    expect(expired?.lastSuccessfulKeyResolutionAtBefore).toBe(
      Date.parse('2026-10-06T00:09:30.400Z'),
    )
  })

  it('keeps legacy headerless cache conditions unconfirmed without weakening CPU strictness', () => {
    const report = summary()
    expect(report.googleKeyCache).toMatchObject({
      metadataCoverage: { expected: 1, matched: 0, completeCoverage: false, missing: [FIRST_RAY] },
      conditions: {
        initialLoad: false,
        freshRepeatSameInstance: false,
        expiredSameInstanceWithFetch: false,
      },
      lifecycleConfirmed: false,
      proof: null,
    })
    expect(report.googleKeyCache.summary.unconfirmed?.requests).toBe(1)
    expect(report.googleKeyCache.evidence[0]).not.toHaveProperty('jwks')
    expect(() => summary({ invocations: [], roots: [] })).toThrow()
  })

  it('does not call a different cache instance or reversed request order a TTL lifecycle', () => {
    const changedCache = cacheLifecycleFixture()
    changedCache.harness.observations[2] = observation(THIRD_RAY, {
      ...changedCache.harness.observations[2],
      jwks: cacheObservation({
        cacheStateBefore: 'expired',
        hasLoadedBefore: true,
        cacheInstanceId: RUN_ID,
      }),
    })
    expect(summary(changedCache).googleKeyCache.lifecycleConfirmed).toBe(false)
    const reversed = cacheLifecycleFixture()
    reversed.harness.observations[1] = observation(SECOND_RAY, {
      ...reversed.harness.observations[1],
      startedAt: '2026-10-05T23:59:00.000Z',
      completedAt: '2026-10-05T23:59:00.500Z',
    })
    expect(summary(reversed).googleKeyCache.conditions.freshRepeatSameInstance).toBe(false)
  })

  it('separates concurrent metadata and rejects incomplete lifecycle traces at every step', () => {
    for (const missingIndex of [0, 1, 2]) {
      const fixture = cacheLifecycleFixture()
      fixture.traces[missingIndex] = {
        ...fixture.traces[missingIndex]!,
        complete: false,
      }
      const cache = summary(fixture).googleKeyCache
      expect(cache.lifecycleConfirmed).toBe(false)
      expect(cache.evidence[missingIndex]?.classification).toBe('incomplete')
    }
    const concurrent = cacheLifecycleFixture()
    concurrent.harness.observations[1] = observation(SECOND_RAY, {
      ...concurrent.harness.observations[1],
      jwks: cacheObservation({
        cacheStateBefore: 'concurrent',
        freshBefore: true,
        hasLoadedBefore: true,
        concurrent: true,
      }),
    })
    const report = summary(concurrent)
    expect(report.googleKeyCache.evidence[1]?.classification).toBe('concurrent')
    expect(report.googleKeyCache.summary.concurrent?.requests).toBe(1)
    expect(report.googleKeyCache.lifecycleConfirmed).toBe(false)
  })

  it('requires the supporting ten-minute wait and never infers fetches from metadata alone', () => {
    const early = cacheLifecycleFixture()
    early.harness.observations[2] = observation(THIRD_RAY, {
      ...early.harness.observations[2],
      startedAt: '2026-10-06T00:09:59.000Z',
      completedAt: '2026-10-06T00:09:59.500Z',
    })
    expect(summary(early).googleKeyCache.conditions.expiredSameInstanceWithFetch).toBe(false)
    for (const index of [0, 2]) {
      const noFetch = cacheLifecycleFixture()
      noFetch.traces[index] = completeTrace(noFetch.harness.observations[index]!.rayId, false)
      expect(summary(noFetch).googleKeyCache.lifecycleConfirmed).toBe(false)
    }
    const freshFetch = cacheLifecycleFixture()
    freshFetch.traces[1] = completeTrace(SECOND_RAY)
    const cache = summary(freshFetch).googleKeyCache
    expect(cache.evidence[1]?.classification).toBe('fresh-fetch')
    expect(cache.conditions.freshRepeatSameInstance).toBe(false)
  })

  it('preserves actual cache groups with missing CPU instead of substituting zero', () => {
    const fixture = cacheLifecycleFixture()
    const report = summarizeGoogleAuthAttempt(
      fixture.harness,
      fixture.invocations.slice(0, 2),
      fixture.roots.slice(0, 2),
      fixture.traces,
      VERSION,
    )
    expect(report.googleKeyCache.summary.expired).toMatchObject({
      requests: 1,
      cpuKnownSamples: 0,
      cpuMissingSamples: 1,
      rowsRead: { count: 1, total: 25 },
    })
    expect(report.googleKeyCache.summary.expired).not.toHaveProperty('cpuMs')
    expect(report.cpu.matched).toBe(2)
    expect(report.cpu.allWithinFreeCpu).toBe(false)
    expect(report.googleKeyCache.lifecycleConfirmed).toBe(false)
  })

  it('strictly validates public metadata types, state consistency and safe extra-field projection', () => {
    const invalid = [
      { cacheInstanceId: PRIVATE_MARKER },
      { cacheStateBefore: 'unknown' },
      { freshBefore: 0 },
      { hasLoadedAfter: undefined },
      { concurrent: true },
      { reloadingBefore: true },
      { lastSuccessfulKeyResolutionAtAfter: null },
      { lastSuccessfulKeyResolutionAtBefore: 100, lastSuccessfulKeyResolutionAtAfter: 99 },
      { cacheStateBefore: 'expired', hasLoadedBefore: false },
    ]
    for (const overrides of invalid) {
      expect(() =>
        summary({
          harness: harness([observation(FIRST_RAY, { jwks: cacheObservation(overrides) })]),
        }),
      ).toThrow()
    }
    const report = summary({
      harness: harness([
        observation(FIRST_RAY, {
          jwks: cacheObservation({ credential: PRIVATE_MARKER, kid: PRIVATE_MARKER }),
        }),
      ]),
    })
    expect(JSON.stringify(report)).not.toContain(PRIVATE_MARKER)
    expect(() =>
      summary({
        harness: harness([
          observation(FIRST_RAY, {
            path: '/api/admin/me',
            method: 'GET',
            jwks: cacheObservation(),
          }),
        ]),
      }),
    ).toThrow()
  })

  it('saves cache reports before an opt-in failure while preserving legacy CLI arguments', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'bjj-auth-cache-evidence-test-'))
    try {
      const inputPaths = ['harness', 'invocations', 'roots', 'traces'].map((name) =>
        join(directory, `${name}.json`),
      )
      const outputPath = join(directory, 'attempt.json')
      const scriptPath = fileURLToPath(
        new URL('../verify-google-auth-evidence.ts', import.meta.url),
      )
      const legacy = {
        harness: harness(),
        invocations: [invocation()],
        roots: [root()],
        traces: [completeTrace()],
      }
      const cases = [
        { fixture: cacheLifecycleFixture(), flag: ['--require-cache-lifecycle'], status: 0 },
        { fixture: legacy, flag: ['--require-cache-lifecycle'], status: 1 },
        { fixture: legacy, flag: [], status: 0 },
      ]
      for (const { fixture, flag, status } of cases) {
        const inputs = [fixture.harness, fixture.invocations, fixture.roots, fixture.traces]
        await Promise.all(
          inputPaths.map((path, index) => writeFile(path, JSON.stringify(inputs[index]))),
        )
        const result = spawnSync(
          process.execPath,
          [scriptPath, ...inputPaths, VERSION, outputPath, ...flag],
          { encoding: 'utf8' },
        )
        expect(result.status).toBe(status)
        const saved: unknown = JSON.parse(await readFile(outputPath, 'utf8'))
        expect(saved).toMatchObject({
          googleKeyCache: { lifecycleConfirmed: fixture !== legacy },
        })
        if (status === 1) expect(result.stderr).toContain('미완료 캐시 계측 회차')
      }
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })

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
