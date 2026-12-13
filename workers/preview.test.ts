import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import worker from './index.ts'
import { createD1PreviewReader, previewResponse, type PreviewReader } from './preview.ts'
import type { Member, MemberHistory } from '../src/domain/types.ts'

const BRANCH_ID = 'rouge-suwon'
const BRANCH_URL = `https://preview.test/api/preview/branches/${BRANCH_ID}`
const PREVIEW_ENVIRONMENT = { APP_ENV: 'development', PREVIEW_ENABLED: 'true' }
const METRIC_HEADERS = [
  'X-Bjj-D1-Queries',
  'X-Bjj-D1-Rows-Read',
  'X-Bjj-D1-Rows-Written',
  'X-Bjj-D1-Sql-Ms',
]
const MEMBER: Member = {
  id: 'fictional-member',
  branchId: BRANCH_ID,
  name: '가상회원',
  phone: '01000001234',
  belt: 'white',
  stripes: 0,
  note: '관리자에게만 보이는 가상 메모',
  membership: {
    id: 'fictional-period',
    productName: '가상 1개월권',
    startDate: '2026-10-02',
    endDate: '2026-11-01',
    status: 'active',
    pauses: [{ startDate: '2026-10-10', endDate: '2026-10-12' }],
  },
}

function memberHistory(): MemberHistory {
  return {
    branchId: BRANCH_ID,
    memberId: MEMBER.id,
    periods: [],
    purchases: [],
    payments: [],
    refunds: [],
    pauses: [],
    changes: [],
  }
}

function fixtureReader(overrides: Partial<PreviewReader> = {}): PreviewReader {
  return {
    context: vi.fn(async (branchId) => ({
      referenceDate: '2026-10-05',
      branchExists: branchId === BRANCH_ID,
    })),
    members: vi.fn(async () => [MEMBER]),
    products: vi.fn(async () => [
      { id: 'fictional-product', name: '가상 1개월권', durationMonths: 1 },
    ]),
    kioskMembers: vi.fn(async (_branchId, _lastFour, today) => [
      { id: MEMBER.id, displayName: MEMBER.name, membership: MEMBER.membership, today },
    ]),
    history: vi.fn(async (_branchId, memberId) => {
      if (memberId !== MEMBER.id) return undefined
      return memberHistory()
    }),
    ...overrides,
  }
}

function kioskRequest(body: string, headers: Record<string, string> = {}) {
  return new Request(`${BRANCH_URL}/kiosk`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body,
  })
}

type FixtureDatabaseOptions = {
  seeded?: boolean
  markerOperation?: string
  markerAfterJson?: string | null
  failingSql?: string
  failure?: Error
}

/** 쿼리별 가상 행과 메타데이터를 분리해 반환 행 수를 소비 행 수로 사용하지 않는지 검증한다. */
function fixtureQueryResult(
  sql: string,
  parameters: unknown[],
  options: FixtureDatabaseOptions,
): D1Result<Record<string, unknown>> {
  const meta = {
    rows_read: 2,
    rows_written: 0,
    duration: 0.5,
    size_after: 12288,
    last_row_id: 0,
    changed_db: false,
    changes: 0,
  }
  const result = (results: Record<string, unknown>[]) => ({ success: true as const, meta, results })
  if (sql.includes('SELECT 1 AS connected')) return result([{ connected: 1 }])
  if (sql.includes('FROM audit_logs')) {
    if (options.seeded === false) return result([])
    return result([
      {
        operation: options.markerOperation ?? 'development_fixture_seed',
        afterJson:
          options.markerAfterJson === undefined
            ? JSON.stringify({ synthetic: true, referenceDate: '2026-10-05' })
            : options.markerAfterJson,
        branchId: parameters[0] === BRANCH_ID ? BRANCH_ID : null,
      },
    ])
  }
  if (sql.includes('SELECT id FROM members'))
    return result(parameters[1] === MEMBER.id ? [{ id: MEMBER.id }] : [])
  if (sql.includes('FROM membership_pauses pause'))
    return result([
      { periodId: 'fictional-period', startDate: '2026-10-10', endDate: '2026-10-12' },
    ])
  if (sql.includes('FROM membership_products'))
    return result([{ id: 'fictional-product', name: '가상 1개월권', durationMonths: 1 }])
  if (sql.includes('FROM members m')) {
    const { membership, ...member } = MEMBER
    expect(membership).toBeDefined()
    if (!membership) throw new Error('가상 현재 기간이 없습니다.')
    return result([
      {
        ...member,
        periodId: membership.id,
        productName: membership.productName,
        startDate: membership.startDate,
        endDate: membership.endDate,
        status: membership.status,
      },
    ])
  }
  return result([])
}

/** 전체 D1 단언 없이 읽기 결과와 메타데이터를 제공하며 사용하지 않는 SQL 메서드는 거절한다. */
function fixtureDatabase(options: FixtureDatabaseOptions = {}) {
  const prepare = vi.fn<D1Database['prepare']>((sql) => {
    const setQueryResult = (parameters: unknown[]) => {
      if (options.failingSql && sql.includes(options.failingSql)) {
        all.mockRejectedValue(options.failure ?? new Error('private SQL detail'))
        return
      }
      all.mockResolvedValue(fixtureQueryResult(sql, parameters, options))
    }
    const statement: D1PreparedStatement = {
      async all() {
        throw new Error('가상 조회 결과를 먼저 지정해주세요.')
      },
      bind: vi.fn<D1PreparedStatement['bind']>((...parameters) => {
        setQueryResult(parameters)
        return statement
      }),
      async first() {
        throw new Error('all로 계측해야 합니다.')
      },
      async run() {
        throw new Error('쓰기는 허용하지 않습니다.')
      },
      async raw() {
        throw new Error('all로 계측해야 합니다.')
      },
    }
    const all = vi.spyOn(statement, 'all')
    setQueryResult([])
    return statement
  })
  return {
    prepare,
    async batch() {
      throw new Error('개별 조회만 허용합니다.')
    },
    exec: vi.fn<D1Database['exec']>().mockRejectedValue(new Error('쓰기는 허용하지 않습니다.')),
    dump: vi.fn<D1Database['dump']>().mockRejectedValue(new Error('내보내기는 허용하지 않습니다.')),
    withSession: vi.fn<D1Database['withSession']>(() => {
      throw new Error('기본 binding 조회만 허용합니다.')
    }),
  } satisfies D1Database
}

function expectNoMetrics(response: Response) {
  for (const name of METRIC_HEADERS) expect(response.headers.has(name)).toBe(false)
}

function expectOnlyContextQuery(database: ReturnType<typeof fixtureDatabase>) {
  expect(database.prepare).toHaveBeenCalledTimes(1)
  const sql = database.prepare.mock.calls[0]?.[0]
  expect(sql).toContain('FROM audit_logs audit')
  expect(sql).toContain('LEFT JOIN dojos dojo')
  expect(sql).not.toMatch(/\bmembers\b|membership_|\bpayments\b/)
  expect(database.exec).not.toHaveBeenCalled()
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-10-04T15:30:00.000Z'))
})

afterEach(() => vi.useRealTimers())

describe('fictional D1 preview HTTP boundary', () => {
  it.each(['production', 'staging', '', undefined])(
    'rejects %s before reading a fixture marker or members',
    async (APP_ENV) => {
      const reader = fixtureReader()
      const response = await previewResponse(
        new Request(BRANCH_URL),
        { APP_ENV, PREVIEW_ENABLED: 'true' },
        reader,
      )
      expect(response.status).toBe(503)
      expect(response.headers.get('Cache-Control')).toBe('no-store')
      expect(await response.json()).toMatchObject({ code: 'PREVIEW_NOT_CONFIGURED' })
      expect(reader.context).not.toHaveBeenCalled()
      expect(reader.members).not.toHaveBeenCalled()
    },
  )

  it.each([undefined, '', 'false', 'TRUE'])('requires explicit preview flag %s', async (flag) => {
    const reader = fixtureReader()
    const response = await previewResponse(
      new Request(BRANCH_URL),
      { APP_ENV: 'development', PREVIEW_ENABLED: flag },
      reader,
    )
    expect(response.status).toBe(503)
    expect(reader.context).not.toHaveBeenCalled()
  })

  it('rejects a missing DB reader and does not return sample success', async () => {
    const response = await previewResponse(new Request(BRANCH_URL), PREVIEW_ENVIRONMENT)
    expect(response.status).toBe(503)
    expect(await response.json()).toMatchObject({ code: 'PREVIEW_NOT_CONFIGURED' })
  })

  it('requires a confirmed fictional seed marker before reading business tables', async () => {
    const reader = fixtureReader({
      context: vi.fn(async () => ({ referenceDate: undefined, branchExists: true })),
    })
    const response = await previewResponse(new Request(BRANCH_URL), PREVIEW_ENVIRONMENT, reader)
    expect(response.status).toBe(503)
    expect(reader.context).toHaveBeenCalledTimes(1)
    expect(reader.context).toHaveBeenCalledWith(BRANCH_ID)
    expect(reader.members).not.toHaveBeenCalled()
    expect(reader.products).not.toHaveBeenCalled()
  })

  it('reads current member and product responses with Seoul server date and separate reference date', async () => {
    const reader = fixtureReader()
    const response = await previewResponse(new Request(BRANCH_URL), PREVIEW_ENVIRONMENT, reader)
    expect(response.status).toBe(200)
    expect(response.headers.get('Cache-Control')).toBe('no-store')
    expect(response.headers.get('Content-Type')).toContain('application/json')
    expect(await response.json()).toEqual({
      branchId: BRANCH_ID,
      members: [MEMBER],
      products: [{ id: 'fictional-product', name: '가상 1개월권', durationMonths: 1 }],
      metadata: {
        source: 'd1',
        environment: 'development',
        dataset: 'synthetic-v1',
        loadedAt: '2026-10-04T15:30:00.000Z',
        referenceDate: '2026-10-05',
        today: '2026-10-05',
      },
    })
    expect(reader.members).toHaveBeenCalledWith(BRANCH_ID, '2026-10-05')
    expect(reader.history).not.toHaveBeenCalled()
  })

  it('reads every request again instead of retaining a member snapshot', async () => {
    const readMembers = vi
      .fn<PreviewReader['members']>()
      .mockResolvedValueOnce([MEMBER])
      .mockResolvedValueOnce([{ ...MEMBER, note: '갱신된 가상 메모' }])
    const reader = fixtureReader({ members: readMembers })
    const first = await previewResponse(new Request(BRANCH_URL), PREVIEW_ENVIRONMENT, reader)
    const next = await previewResponse(new Request(BRANCH_URL), PREVIEW_ENVIRONMENT, reader)
    expect(await first.json()).toMatchObject({ members: [{ note: MEMBER.note }] })
    expect(await next.json()).toMatchObject({ members: [{ note: '갱신된 가상 메모' }] })
    expect(reader.context).toHaveBeenCalledTimes(2)
    expect(readMembers).toHaveBeenCalledTimes(2)
  })

  it('uses a valid test-only date without changing fixture reference metadata', async () => {
    const response = await previewResponse(
      new Request(BRANCH_URL),
      { APP_ENV: 'test', PREVIEW_ENABLED: 'true', TEST_TODAY: '2028-02-29' },
      fixtureReader(),
    )
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({
      metadata: { environment: 'test', referenceDate: '2026-10-05', today: '2028-02-29' },
    })
  })

  it.each(['2028-02-29', 'not-a-date'])(
    'ignores test date %s in development',
    async (TEST_TODAY) => {
      const response = await previewResponse(
        new Request(BRANCH_URL),
        { ...PREVIEW_ENVIRONMENT, TEST_TODAY },
        fixtureReader(),
      )
      expect(response.status).toBe(200)
      expect(await response.json()).toMatchObject({ metadata: { today: '2026-10-05' } })
    },
  )

  it.each(['0000-01-01', '2027-02-29', '2027-13-01', '2026-10-05T00:00:00Z', ''])(
    'rejects invalid test date %s before any DB reads',
    async (TEST_TODAY) => {
      const reader = fixtureReader()
      const response = await previewResponse(
        new Request(BRANCH_URL),
        { APP_ENV: 'test', PREVIEW_ENABLED: 'true', TEST_TODAY },
        reader,
      )
      expect(response.status).toBe(503)
      expect(await response.json()).toMatchObject({ code: 'PREVIEW_NOT_CONFIGURED' })
      expect(reader.context).not.toHaveBeenCalled()
    },
  )

  it('returns 404 for an unknown branch without loading another branch', async () => {
    const reader = fixtureReader()
    const response = await previewResponse(
      new Request('https://preview.test/api/preview/branches/missing'),
      PREVIEW_ENVIRONMENT,
      reader,
    )
    expect(response.status).toBe(404)
    expect(reader.members).not.toHaveBeenCalled()
    expect(reader.products).not.toHaveBeenCalled()
  })

  it.each([
    `${BRANCH_URL}/members/${MEMBER.id}/history?page=0`,
    `${BRANCH_URL}/members/${MEMBER.id}/history?page=1001`,
    `${BRANCH_URL}/members/${MEMBER.id}/history?page=1.5`,
    `${BRANCH_URL}/members/${MEMBER.id}/history?page=1&page=2`,
    `${BRANCH_URL}/members/${MEMBER.id}/history?limit=999`,
    `${BRANCH_URL}?anything=true`,
    `${BRANCH_URL}/kiosk?lastFour=1234`,
    'https://preview.test/api/preview/branches/%FF',
    'https://preview.test/api/preview/branches/%2F',
  ])('rejects malformed query or path %s without reading D1', async (path) => {
    const reader = fixtureReader()
    const response = await previewResponse(new Request(path), PREVIEW_ENVIRONMENT, reader)
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ code: 'INVALID_INPUT' })
    expect(reader.context).not.toHaveBeenCalled()
  })

  it.each([
    { path: BRANCH_URL, method: 'POST', allow: 'GET' },
    { path: `${BRANCH_URL}/kiosk`, method: 'GET', allow: 'POST' },
    { path: `${BRANCH_URL}/members/${MEMBER.id}/history`, method: 'PATCH', allow: 'GET' },
  ])('rejects $method on $path with an Allow header', async ({ path, method, allow }) => {
    const reader = fixtureReader()
    const response = await previewResponse(
      new Request(path, { method }),
      PREVIEW_ENVIRONMENT,
      reader,
    )
    expect(response.status).toBe(405)
    expect(response.headers.get('Allow')).toBe(allow)
    expect(response.headers.get('Cache-Control')).toBe('no-store')
    expect(reader.context).not.toHaveBeenCalled()
  })

  it.each([
    'not-json',
    'null',
    '[]',
    '"1234"',
    '{"lastFour":1234}',
    '{"lastFour":"123"}',
    '{"lastFour":"1234","extra":1}',
  ])('validates unknown JSON input %s before querying', async (body) => {
    const reader = fixtureReader()
    const response = await previewResponse(kioskRequest(body), PREVIEW_ENVIRONMENT, reader)
    expect(response.status).toBe(400)
    expect(reader.context).not.toHaveBeenCalled()
    expect(reader.kioskMembers).not.toHaveBeenCalled()
  })

  it('limits declared body size', async () => {
    const reader = fixtureReader()
    const response = await previewResponse(
      kioskRequest('{"lastFour":"1234"}', { 'Content-Length': '4097' }),
      PREVIEW_ENVIRONMENT,
      reader,
    )
    expect(response.status).toBe(413)
    expect(await response.json()).toMatchObject({ code: 'PAYLOAD_TOO_LARGE' })
    expect(reader.context).not.toHaveBeenCalled()
  })

  it('limits streamed bytes when length is absent and cancels the body', async () => {
    const cancelled = vi.fn()
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(2048))
        controller.enqueue(new Uint8Array(2049))
      },
      cancel: cancelled,
    })
    const requestInit = { method: 'POST', body, duplex: 'half' }
    const reader = fixtureReader()
    const response = await previewResponse(
      new Request(`${BRANCH_URL}/kiosk`, requestInit),
      PREVIEW_ENVIRONMENT,
      reader,
    )
    expect(response.status).toBe(413)
    expect(cancelled).toHaveBeenCalled()
    expect(reader.context).not.toHaveBeenCalled()
  })

  it('returns only the kiosk DTO and uses the server date', async () => {
    const reader = fixtureReader()
    const response = await previewResponse(
      kioskRequest('{"lastFour":"1234"}'),
      PREVIEW_ENVIRONMENT,
      reader,
    )
    expect(await response.json()).toEqual([
      {
        id: MEMBER.id,
        displayName: MEMBER.name,
        membership: MEMBER.membership,
        today: '2026-10-05',
      },
    ])
    expect(reader.kioskMembers).toHaveBeenCalledWith(BRANCH_ID, '1234', '2026-10-05')
    expect(reader.members).not.toHaveBeenCalled()
    expect(reader.products).not.toHaveBeenCalled()
    expect(reader.history).not.toHaveBeenCalled()
  })

  it('queries complete history separately from member and product lists', async () => {
    const reader = fixtureReader()
    const response = await previewResponse(
      new Request(`${BRANCH_URL}/members/${MEMBER.id}/history?page=2`),
      PREVIEW_ENVIRONMENT,
      reader,
    )
    expect(await response.json()).toEqual(memberHistory())
    expect(reader.history).toHaveBeenCalledWith(BRANCH_ID, MEMBER.id, 2)
    expect(reader.members).not.toHaveBeenCalled()
    expect(reader.products).not.toHaveBeenCalled()
  })

  it('구형 화면에는 구매일 미확인 이력을 거절하고 지원 화면에는 null을 반환한다', async () => {
    const history = memberHistory()
    history.purchases = [
      {
        id: 'synthetic-purchase',
        periodId: 'synthetic-period',
        productName: '가상 상품',
        durationMonths: 1,
        calculatedStartDate: '2026-01-01',
        calculatedEndDate: '2026-12-31',
        salesTerms: '',
        purchasedAt: null,
      },
    ]
    const reader = fixtureReader({ history: vi.fn(async () => history) })
    const url = `${BRANCH_URL}/members/${MEMBER.id}/history`
    const oldResponse = await previewResponse(new Request(url), PREVIEW_ENVIRONMENT, reader)
    expect(oldResponse.status).toBe(409)
    expect(await oldResponse.json()).toMatchObject({ code: 'HISTORY_CLIENT_OUTDATED' })
    const response = await previewResponse(
      new Request(url, {
        headers: {
          'X-Bjj-Product-Terms': '1',
          'X-Bjj-Unknown-Purchase-Date': '1',
        },
      }),
      PREVIEW_ENVIRONMENT,
      reader,
    )
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual(history)
  })

  it('rejects an out-of-branch member instead of substituting its history', async () => {
    const response = await previewResponse(
      new Request(`${BRANCH_URL}/members/other-branch-member/history`),
      PREVIEW_ENVIRONMENT,
      fixtureReader(),
    )
    expect(response.status).toBe(404)
  })

  it('does not expose D1 errors or return empty success on a DB failure', async () => {
    const reader = fixtureReader({
      members: vi.fn(async () => {
        throw new Error('SQL private credential and raw member data')
      }),
    })
    const response = await previewResponse(new Request(BRANCH_URL), PREVIEW_ENVIRONMENT, reader)
    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({
      code: 'DATABASE_UNAVAILABLE',
      message: 'D1 미리보기 데이터를 조회하지 못했습니다.',
    })
  })

  it('returns JSON 404 for an unimplemented preview write route', async () => {
    const reader = fixtureReader()
    const response = await previewResponse(
      new Request(`${BRANCH_URL}/members`, { method: 'POST' }),
      PREVIEW_ENVIRONMENT,
      reader,
    )
    expect(response.status).toBe(404)
    expect(response.headers.get('Content-Type')).toContain('application/json')
    expect(reader.context).not.toHaveBeenCalled()
  })

  it('dispatches preview through the Worker while preserving health and unknown API boundaries', async () => {
    const preview = await worker.fetch(new Request(BRANCH_URL), {
      APP_ENV: 'production',
      PREVIEW_ENABLED: 'true',
    })
    expect(preview.status).toBe(503)
    expect(await preview.json()).toMatchObject({ code: 'PREVIEW_NOT_CONFIGURED' })
    const health = await worker.fetch(new Request('https://preview.test/api/runtime/health'), {
      APP_ENV: 'production',
    })
    expect(health.status).toBe(503)
    expect(await health.json()).toMatchObject({ code: 'RUNTIME_NOT_CONFIGURED' })
    const unknown = await worker.fetch(new Request('https://preview.test/api/admin/members'), {
      APP_ENV: 'production',
    })
    expect(unknown.status).toBe(404)
  })
})

describe('combined fictional preview context', () => {
  it('reads the marker and requested branch with one bound query', async () => {
    const scenarios: {
      options: FixtureDatabaseOptions
      expected: Awaited<ReturnType<PreviewReader['context']>>
    }[] = [
      { options: {}, expected: { referenceDate: '2026-10-05', branchExists: true } },
      { options: { seeded: false }, expected: { referenceDate: undefined, branchExists: false } },
      {
        options: { markerOperation: 'another-operation' },
        expected: { referenceDate: undefined, branchExists: true },
      },
    ]
    for (const scenario of scenarios) {
      const database = fixtureDatabase(scenario.options)
      const reader = createD1PreviewReader(database)

      expect(await reader.context(BRANCH_ID)).toEqual(scenario.expected)
      expectOnlyContextQuery(database)
      const prepared = database.prepare.mock.results[0]
      if (prepared?.type !== 'return') {
        throw new Error('가상 context 쿼리가 준비되지 않았습니다.')
      }
      expect(prepared.value.bind).toHaveBeenCalledTimes(1)
      expect(prepared.value.bind).toHaveBeenCalledWith(BRANCH_ID, 'fixture-seed-v1')
    }
  })

  it('rejects missing or invalid stored markers before any business SELECT', async () => {
    const invalidMarkers: FixtureDatabaseOptions[] = [
      { seeded: false },
      { markerOperation: 'another-operation' },
      { markerAfterJson: null },
      { markerAfterJson: '{invalid-json' },
      { markerAfterJson: JSON.stringify({ synthetic: false, referenceDate: '2026-10-05' }) },
      { markerAfterJson: JSON.stringify({ synthetic: true, referenceDate: '2027-02-29' }) },
    ]
    for (const options of invalidMarkers) {
      const database = fixtureDatabase(options)
      const response = await worker.fetch(new Request(BRANCH_URL), {
        ...PREVIEW_ENVIRONMENT,
        PREVIEW_METRICS: 'true',
        DB: database,
      })

      expect(response.status).toBe(503)
      expect(await response.json()).toMatchObject({ code: 'PREVIEW_NOT_CONFIGURED' })
      expectNoMetrics(response)
      expectOnlyContextQuery(database)
    }
  })

  it('returns 404 for a missing branch only after confirming a valid marker', async () => {
    const database = fixtureDatabase()
    const response = await worker.fetch(
      new Request('https://preview.test/api/preview/branches/missing'),
      { ...PREVIEW_ENVIRONMENT, PREVIEW_METRICS: 'true', DB: database },
    )

    expect(response.status).toBe(404)
    expect(await response.json()).toMatchObject({ code: 'NOT_FOUND' })
    expectNoMetrics(response)
    expectOnlyContextQuery(database)
  })

  it('prioritizes an invalid marker when the requested branch is also missing', async () => {
    for (const options of [{ seeded: false }, { markerOperation: 'another-operation' }]) {
      const database = fixtureDatabase(options)
      const response = await worker.fetch(
        new Request('https://preview.test/api/preview/branches/missing'),
        { ...PREVIEW_ENVIRONMENT, PREVIEW_METRICS: 'true', DB: database },
      )

      expect(response.status).toBe(503)
      expect(await response.json()).toMatchObject({ code: 'PREVIEW_NOT_CONFIGURED' })
      expectNoMetrics(response)
      expectOnlyContextQuery(database)
    }
  })

  it('checks a changed marker again instead of retaining a successful context', async () => {
    const options: FixtureDatabaseOptions = {}
    const database = fixtureDatabase(options)
    const reader = createD1PreviewReader(database)
    const first = await previewResponse(new Request(BRANCH_URL), PREVIEW_ENVIRONMENT, reader)
    expect(first.status).toBe(200)
    expect(database.prepare).toHaveBeenCalledTimes(4)

    options.markerAfterJson = JSON.stringify({ synthetic: false, referenceDate: '2026-10-05' })
    database.prepare.mockClear()
    const next = await previewResponse(new Request(BRANCH_URL), PREVIEW_ENVIRONMENT, reader)

    expect(next.status).toBe(503)
    expect(await next.json()).toMatchObject({ code: 'PREVIEW_NOT_CONFIGURED' })
    expectOnlyContextQuery(database)
  })

  it('does not reuse another requested branch after a successful context', async () => {
    const database = fixtureDatabase()
    const reader = createD1PreviewReader(database)
    const first = await previewResponse(new Request(BRANCH_URL), PREVIEW_ENVIRONMENT, reader)
    expect(first.status).toBe(200)
    expect(database.prepare).toHaveBeenCalledTimes(4)

    database.prepare.mockClear()
    const next = await previewResponse(
      new Request('https://preview.test/api/preview/branches/missing'),
      PREVIEW_ENVIRONMENT,
      reader,
    )

    expect(next.status).toBe(404)
    expectOnlyContextQuery(database)
  })
})

describe('request-scoped preview D1 measurements', () => {
  const injectedFailures: { label: string; failure: Error }[] = [
    {
      label: 'injected daily quota exhaustion, not actual account exhaustion',
      failure: new Error(
        'D1_ERROR: daily read quota exhausted (injected); SELECT phone FROM members; token=fixture-secret; member=fixture-private',
      ),
    },
    {
      label: 'generic database failure',
      failure: new Error(
        'D1_ERROR: unavailable; SELECT phone FROM members; token=fixture-secret; member=fixture-private',
      ),
    },
  ]

  it.each(injectedFailures)(
    'returns only safe 503 without partial DTO or metrics on $label',
    async ({ failure }) => {
      const scenarios: { request: () => Request; failingSql: string }[] = [
        { request: () => new Request(BRANCH_URL), failingSql: 'FROM audit_logs' },
        { request: () => new Request(BRANCH_URL), failingSql: 'FROM membership_products' },
        {
          request: () => kioskRequest('{"lastFour":"1234"}'),
          failingSql: 'FROM membership_pauses pause',
        },
        {
          request: () => new Request(`${BRANCH_URL}/members/${MEMBER.id}/history`),
          failingSql: 'FROM membership_refunds',
        },
      ]
      for (const { request, failingSql } of scenarios) {
        const database = fixtureDatabase({ failingSql, failure })
        const response = await worker.fetch(request(), {
          ...PREVIEW_ENVIRONMENT,
          PREVIEW_METRICS: 'true',
          DB: database,
        })
        expect(response.status).toBe(503)
        expect(response.headers.get('Cache-Control')).toBe('no-store')
        expect(response.headers.get('Content-Type')).toContain('application/json')
        expectNoMetrics(response)
        const body: unknown = await response.json()
        expect(body).toEqual({
          code: 'DATABASE_UNAVAILABLE',
          message: 'D1 미리보기 데이터를 조회하지 못했습니다.',
        })
        const serialized = JSON.stringify(body)
        for (const privateDetail of [
          'SELECT',
          'phone',
          'token',
          'fixture-secret',
          'fixture-private',
          MEMBER.name,
          MEMBER.phone,
        ]) {
          expect(serialized).not.toContain(privateDetail)
        }
        expect(database.prepare).toHaveBeenCalled()
        expect(database.exec).not.toHaveBeenCalled()
      }
      const health = await worker.fetch(new Request('https://preview.test/api/runtime/health'), {
        ...PREVIEW_ENVIRONMENT,
        PREVIEW_METRICS: 'true',
        DB: fixtureDatabase({ failingSql: 'SELECT 1 AS connected', failure }),
      })
      expect(health.status).toBe(503)
      expect(health.headers.get('Cache-Control')).toBe('no-store')
      expectNoMetrics(health)
      expect(await health.json()).toEqual({
        code: 'DATABASE_UNAVAILABLE',
        message: 'D1 연결을 확인할 수 없습니다.',
      })
    },
  )

  it.each(['development', 'test'])('reports every successful SQL result in %s', async (APP_ENV) => {
    for (const scenario of [
      { request: new Request(BRANCH_URL), queries: 4 },
      { request: kioskRequest('{"lastFour":"1234"}'), queries: 3 },
      { request: new Request(`${BRANCH_URL}/members/${MEMBER.id}/history`), queries: 8 },
    ]) {
      const DB = fixtureDatabase()
      const response = await worker.fetch(scenario.request, {
        APP_ENV,
        PREVIEW_ENABLED: 'true',
        PREVIEW_METRICS: 'true',
        DB,
      })
      expect(response.status).toBe(200)
      expect(response.headers.get('Cache-Control')).toBe('no-store')
      expect(response.headers.get('X-Bjj-D1-Queries')).toBe(String(scenario.queries))
      expect(response.headers.get('X-Bjj-D1-Rows-Read')).toBe(String(scenario.queries * 2))
      expect(response.headers.get('X-Bjj-D1-Rows-Written')).toBe('0')
      expect(response.headers.get('X-Bjj-D1-Sql-Ms')).toBe(String(scenario.queries * 0.5))
      expect(DB.prepare).toHaveBeenCalledTimes(scenario.queries)
    }
  })

  it('keeps the observer optional and includes marker, branch, and history ownership reads', async () => {
    const database = fixtureDatabase()
    const observeQuery = vi.fn()
    const reader = createD1PreviewReader(database, observeQuery)
    expect(await reader.context(BRANCH_ID)).toEqual({
      referenceDate: '2026-10-05',
      branchExists: true,
    })
    expect(await reader.history(BRANCH_ID, MEMBER.id, 1)).toEqual(memberHistory())
    expect(observeQuery).toHaveBeenCalledTimes(8)
    expect(observeQuery).toHaveBeenCalledWith({ rows_read: 2, rows_written: 0, duration: 0.5 })
    const unobservedReader = createD1PreviewReader(database)
    expect(await unobservedReader.context(BRANCH_ID)).toEqual({
      referenceDate: '2026-10-05',
      branchExists: true,
    })
    expect(observeQuery).toHaveBeenCalledTimes(8)
  })

  it.each([undefined, '', 'false', 'TRUE'])(
    'omits metrics unless the flag is exactly true: %s',
    async (PREVIEW_METRICS) => {
      const response = await worker.fetch(new Request(BRANCH_URL), {
        ...PREVIEW_ENVIRONMENT,
        PREVIEW_METRICS,
        DB: fixtureDatabase(),
      })
      expect(response.status).toBe(200)
      expectNoMetrics(response)
    },
  )

  it('preserves the response DTO when measurements are enabled', async () => {
    const unmeasured = await worker.fetch(new Request(BRANCH_URL), {
      ...PREVIEW_ENVIRONMENT,
      DB: fixtureDatabase(),
    })
    const measured = await worker.fetch(new Request(BRANCH_URL), {
      ...PREVIEW_ENVIRONMENT,
      PREVIEW_METRICS: 'true',
      DB: fixtureDatabase(),
    })
    expect(await measured.json()).toEqual(await unmeasured.json())
  })

  it('keeps concurrent request measurements separate', async () => {
    const environment = {
      ...PREVIEW_ENVIRONMENT,
      PREVIEW_METRICS: 'true',
      DB: fixtureDatabase(),
    }
    const [branch, kiosk] = await Promise.all([
      worker.fetch(new Request(BRANCH_URL), environment),
      worker.fetch(kioskRequest('{"lastFour":"1234"}'), environment),
    ])
    expect(branch.headers.get('X-Bjj-D1-Queries')).toBe('4')
    expect(branch.headers.get('X-Bjj-D1-Rows-Read')).toBe('8')
    expect(kiosk.headers.get('X-Bjj-D1-Queries')).toBe('3')
    expect(kiosk.headers.get('X-Bjj-D1-Rows-Read')).toBe('6')
  })

  it.each(['production', 'staging', '', undefined])(
    'does not query or expose metrics in %s',
    async (APP_ENV) => {
      const DB = fixtureDatabase()
      const response = await worker.fetch(new Request(BRANCH_URL), {
        APP_ENV,
        PREVIEW_ENABLED: 'true',
        PREVIEW_METRICS: 'true',
        DB,
      })
      expect(response.status).toBe(503)
      expectNoMetrics(response)
      expect(DB.prepare).not.toHaveBeenCalled()
    },
  )

  it('omits incomplete measurements from all preview failures', async () => {
    for (const scenario of [
      { request: new Request(`${BRANCH_URL}/missing`), options: {}, status: 404 },
      { request: new Request(BRANCH_URL, { method: 'POST' }), options: {}, status: 405 },
      { request: kioskRequest('{invalid'), options: {}, status: 400 },
      { request: kioskRequest(' '.repeat(4097)), options: {}, status: 413 },
      { request: new Request(BRANCH_URL), options: { seeded: false }, status: 503 },
      {
        request: new Request('https://preview.test/api/preview/branches/other'),
        options: {},
        status: 404,
      },
      { request: new Request(`${BRANCH_URL}/members/other/history`), options: {}, status: 404 },
      {
        request: new Request(BRANCH_URL),
        options: { failingSql: 'FROM membership_products' },
        status: 503,
      },
    ]) {
      const response = await worker.fetch(scenario.request, {
        ...PREVIEW_ENVIRONMENT,
        PREVIEW_METRICS: 'true',
        DB: fixtureDatabase(scenario.options),
      })
      expect(response.status).toBe(scenario.status)
      expectNoMetrics(response)
    }
    const missingDatabase = await worker.fetch(new Request(BRANCH_URL), {
      ...PREVIEW_ENVIRONMENT,
      PREVIEW_METRICS: 'true',
    })
    expect(missingDatabase.status).toBe(503)
    expectNoMetrics(missingDatabase)
  })

  it('does not add preview metrics to health responses', async () => {
    const response = await worker.fetch(new Request('https://preview.test/api/runtime/health'), {
      ...PREVIEW_ENVIRONMENT,
      PREVIEW_METRICS: 'true',
      DB: fixtureDatabase(),
    })
    expect(response.status).toBe(200)
    expectNoMetrics(response)
  })
})
