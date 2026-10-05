import { describe, expect, it } from 'vitest'
import { summarizeCpuEvidence } from './cpu-evidence.ts'

const WORKER_NAME = 'bjj-member-manager-development-remote'
const WORKER_URL = `https://${WORKER_NAME}.synthetic.workers.dev`
const VERSION = '11111111-1111-4111-8111-111111111111'
const OTHER_VERSION = '22222222-2222-4222-8222-222222222222'
const RAY_ID = '0123456789abcdef'
const SECOND_RAY_ID = 'fedcba9876543210'
const ROOT_TRACE_ID = '11111111111111111111111111111111'
const SECOND_ROOT_TRACE_ID = '22222222222222222222222222222222'
const ROOT_SPAN_ID = '1111111111111111'
const SECOND_ROOT_SPAN_ID = '2222222222222222'
const HISTORY_PATH = '/api/preview/branches/rouge-suwon/members/synthetic-001/history?page=1'
const SECOND_HISTORY_PAGE = HISTORY_PATH.replace('page=1', 'page=2')

function httpObservation(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    phase: 'baseline',
    kind: 'history',
    rayId: RAY_ID,
    method: 'GET',
    path: HISTORY_PATH,
    status: 200,
    ...overrides,
  }
}

function httpReport(
  observations = [httpObservation()],
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return { status: 'passed', expectedVersion: VERSION, observations, ...overrides }
}

function invocation(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    rayId: RAY_ID,
    method: 'GET',
    path: HISTORY_PATH,
    status: 200,
    cpuMs: 3,
    outcome: 'ok',
    version: VERSION,
    ...overrides,
  }
}

function rootSpan(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    ...invocation(),
    eventId: 'synthetic-root-event-1',
    traceId: ROOT_TRACE_ID,
    spanId: ROOT_SPAN_ID,
    workerName: WORKER_NAME,
    handlerType: 'fetch',
    trigger: 'http',
    source: 'root-span',
    ...overrides,
  }
}

function withoutFields(
  record: Record<string, unknown>,
  omittedFields: string[],
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(record).filter(([field]) => !omittedFields.includes(field)),
  )
}

describe('remote CPU evidence correlation', () => {
  it('preserves legacy invocation-only authentication reports without a worker URL', () => {
    const report = httpReport([
      httpObservation({ phase: 'auth-probe', kind: 'warm', path: '/warm' }),
    ])
    const summary = summarizeCpuEvidence(report, [
      invocation({ path: '/warm', source: 'invocation' }),
    ])

    expect(summary).toMatchObject({
      expected: 1,
      matched: 1,
      versions: [VERSION],
      sourceCounts: { invocations: 1, rootSpanFallback: 0 },
      crossChecked: 0,
      allWithinFreeCpu: true,
    })
    expect(summary.summary['auth-probe:warm']).toEqual({
      count: 1,
      min: 3,
      median: 3,
      p95: 3,
      max: 3,
      total: 3,
    })
  })

  it('uses a matching root span only when the invocation is absent', () => {
    const summary = summarizeCpuEvidence(
      httpReport(undefined, { workerUrl: WORKER_URL }),
      [],
      [rootSpan()],
    )

    expect(summary).toMatchObject({
      expected: 1,
      matched: 1,
      versions: [VERSION],
      sourceCounts: { invocations: 0, rootSpanFallback: 1 },
      crossChecked: 0,
    })
    expect(summary.summary['baseline:history'].total).toBe(3)
  })

  it('cross-checks equal evidence and counts the invocation once', () => {
    const summary = summarizeCpuEvidence(
      httpReport(undefined, { workerUrl: WORKER_URL }),
      [invocation()],
      [rootSpan()],
    )

    expect(summary.sourceCounts).toEqual({ invocations: 1, rootSpanFallback: 0 })
    expect(summary.crossChecked).toBe(1)
    expect(summary.matched).toBe(1)
    expect(summary.summary['baseline:history'].count).toBe(1)
    expect(summary.summary['baseline:history'].total).toBe(3)
  })

  it('combines primary and fallback evidence without replaying cross-checked samples', () => {
    const summary = summarizeCpuEvidence(
      httpReport([httpObservation(), httpObservation({ rayId: SECOND_RAY_ID })], {
        workerUrl: WORKER_URL,
      }),
      [invocation({ cpuMs: 2 })],
      [
        rootSpan({ cpuMs: 2 }),
        rootSpan({
          eventId: 'synthetic-root-event-2',
          rayId: SECOND_RAY_ID,
          traceId: SECOND_ROOT_TRACE_ID,
          spanId: SECOND_ROOT_SPAN_ID,
        }),
      ],
    )

    expect(summary).toMatchObject({
      expected: 2,
      matched: 2,
      sourceCounts: { invocations: 1, rootSpanFallback: 1 },
      crossChecked: 1,
    })
    expect(summary.summary['baseline:history']).toMatchObject({
      count: 2,
      min: 2,
      max: 3,
      total: 5,
    })
  })

  it('requires displayed CPU strictly below 10ms rather than allowing the boundary', () => {
    for (const cpuMs of [0, 9, 10, 12]) {
      const summary = summarizeCpuEvidence(httpReport(), [invocation({ cpuMs })])

      expect(summary.allWithinFreeCpu).toBe(cpuMs < 10)
    }
  })

  it('rejects an HTTP observation without either source', () => {
    expect(() => summarizeCpuEvidence(httpReport(), [])).toThrow()
  })

  it('keeps ray matching exact instead of silently changing case or removing suffixes', () => {
    for (const rayId of [RAY_ID.toUpperCase(), `${RAY_ID}-ICN`]) {
      expect(() => summarizeCpuEvidence(httpReport(), [invocation({ rayId })])).toThrow()
    }
  })

  it('rejects repeated HTTP ray observations before counting evidence', () => {
    expect(() =>
      summarizeCpuEvidence(httpReport([httpObservation(), httpObservation()]), [invocation()]),
    ).toThrow()
  })

  it('rejects repeated invocation rays rather than selecting the first entry', () => {
    expect(() => summarizeCpuEvidence(httpReport(), [invocation(), invocation()])).toThrow()
  })

  it('rejects root evidence disguised as an invocation source', () => {
    expect(() => summarizeCpuEvidence(httpReport(), [rootSpan()])).toThrow()
    expect(() =>
      summarizeCpuEvidence(httpReport(), [invocation({ source: 'root-span' })]),
    ).toThrow()
  })

  it('rejects duplicate root rays and trace/span identities independently', () => {
    const report = httpReport([httpObservation(), httpObservation({ rayId: SECOND_RAY_ID })], {
      workerUrl: WORKER_URL,
    })
    const duplicateRoots = [
      [
        rootSpan(),
        rootSpan({
          eventId: 'synthetic-root-event-2',
          traceId: SECOND_ROOT_TRACE_ID,
          spanId: SECOND_ROOT_SPAN_ID,
        }),
      ],
      [rootSpan(), rootSpan({ rayId: SECOND_RAY_ID, eventId: 'synthetic-root-event-2' })],
    ]

    for (const roots of duplicateRoots) {
      expect(() => summarizeCpuEvidence(report, [], roots)).toThrow()
    }
  })

  it('allows the same event ID for different root traces, spans and rays', () => {
    const summary = summarizeCpuEvidence(
      httpReport([httpObservation(), httpObservation({ rayId: SECOND_RAY_ID })], {
        workerUrl: WORKER_URL,
      }),
      [],
      [
        rootSpan(),
        rootSpan({
          rayId: SECOND_RAY_ID,
          traceId: SECOND_ROOT_TRACE_ID,
          spanId: SECOND_ROOT_SPAN_ID,
        }),
      ],
    )

    expect(summary.matched).toBe(2)
    expect(summary.sourceCounts).toEqual({ invocations: 0, rootSpanFallback: 2 })
    expect(summary.summary['baseline:history']).toMatchObject({ count: 2, total: 6 })
  })

  it('rejects conflicting CPU values even when both sources match the HTTP request', () => {
    expect(() =>
      summarizeCpuEvidence(
        httpReport(undefined, { workerUrl: WORKER_URL }),
        [invocation()],
        [rootSpan({ cpuMs: 4 })],
      ),
    ).toThrow()
  })

  it('rejects mismatched methods, status codes and history pages from either source', () => {
    const mismatches = [{ method: 'POST' }, { status: 503 }, { path: SECOND_HISTORY_PAGE }]
    for (const mismatch of mismatches) {
      expect(() => summarizeCpuEvidence(httpReport(), [invocation(mismatch)])).toThrow()
      expect(() =>
        summarizeCpuEvidence(
          httpReport(undefined, { workerUrl: WORKER_URL }),
          [invocation()],
          [rootSpan(mismatch)],
        ),
      ).toThrow()
    }
  })

  it('rejects versions different from the report or another source', () => {
    expect(() =>
      summarizeCpuEvidence(httpReport(), [invocation({ version: OTHER_VERSION })]),
    ).toThrow()
    expect(() =>
      summarizeCpuEvidence(
        httpReport(undefined, { workerUrl: WORKER_URL }),
        [invocation()],
        [rootSpan({ version: OTHER_VERSION })],
      ),
    ).toThrow()
  })

  it('rejects child, foreign Worker and non-HTTP root evidence even with a valid invocation', () => {
    const invalidRootMetadata = [
      { workerName: 'another-worker' },
      { source: 'child-span' },
      { handlerType: 'scheduled' },
      { trigger: 'cron' },
    ]
    for (const metadata of invalidRootMetadata) {
      expect(() =>
        summarizeCpuEvidence(
          httpReport(undefined, { workerUrl: WORKER_URL }),
          [invocation()],
          [rootSpan(metadata)],
        ),
      ).toThrow()
    }
  })

  it('rejects incomplete root fields even when the invocation could provide a result', () => {
    for (const field of [
      'eventId',
      'traceId',
      'spanId',
      'rayId',
      'method',
      'path',
      'status',
      'cpuMs',
      'outcome',
      'version',
      'workerName',
      'handlerType',
      'trigger',
      'source',
    ]) {
      expect(() =>
        summarizeCpuEvidence(
          httpReport(undefined, { workerUrl: WORKER_URL }),
          [invocation()],
          [withoutFields(rootSpan(), [field])],
        ),
      ).toThrow()
    }
    for (const field of ['traceId', 'spanId']) {
      for (const value of [123, '', '   ']) {
        expect(() =>
          summarizeCpuEvidence(
            httpReport(undefined, { workerUrl: WORKER_URL }),
            [invocation()],
            [rootSpan({ [field]: value })],
          ),
        ).toThrow()
      }
    }
  })

  it('rejects unsuccessful outcomes and invalid CPU values in either source', () => {
    const invalidCpuEvidence = [
      { outcome: 'exceededCpu' },
      { cpuMs: NaN },
      { cpuMs: Infinity },
      { cpuMs: -1 },
      { cpuMs: '3' },
    ]
    for (const invalidEvidence of invalidCpuEvidence) {
      expect(() => summarizeCpuEvidence(httpReport(), [invocation(invalidEvidence)])).toThrow()
      expect(() =>
        summarizeCpuEvidence(
          httpReport(undefined, { workerUrl: WORKER_URL }),
          [invocation()],
          [rootSpan(invalidEvidence)],
        ),
      ).toThrow()
    }
  })

  it('validates report and source inputs from unknown without ignoring malformed entries', () => {
    for (const report of [null, {}, httpReport(undefined, { status: 'failed' }), httpReport([])]) {
      expect(() => summarizeCpuEvidence(report, [invocation()])).toThrow()
    }
    for (const invocations of [null, {}, [null], [{}]]) {
      expect(() => summarizeCpuEvidence(httpReport(), invocations)).toThrow()
    }
    for (const roots of [null, {}, [null], [{}]]) {
      expect(() =>
        summarizeCpuEvidence(
          httpReport(undefined, { workerUrl: WORKER_URL }),
          [invocation()],
          roots,
        ),
      ).toThrow()
    }
  })

  it('requires a development Worker URL whenever root evidence is supplied', () => {
    for (const workerUrl of [
      undefined,
      '',
      'https://another-worker.synthetic.workers.dev',
      `${WORKER_URL}/another-path`,
    ]) {
      expect(() =>
        summarizeCpuEvidence(httpReport(undefined, { workerUrl }), [invocation()], [rootSpan()]),
      ).toThrow()
    }
  })
})
