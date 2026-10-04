import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import worker from './index.ts'
import { previewResponse, type PreviewReader } from './preview.ts'
import type { Member, MemberHistory } from '../src/domain/types.ts'

const BRANCH_ID = 'rouge-suwon'
const BRANCH_URL = `https://preview.test/api/preview/branches/${BRANCH_ID}`
const PREVIEW_ENVIRONMENT = { APP_ENV: 'development', PREVIEW_ENABLED: 'true' }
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

function memberHistory(page: number): MemberHistory {
  return {
    branchId: BRANCH_ID,
    memberId: MEMBER.id,
    periods: [],
    purchases: [],
    payments: [],
    refunds: [],
    pauses: [],
    changes: [],
    pagination: { page, pageSize: 20, hasMore: false },
  }
}

function fixtureReader(overrides: Partial<PreviewReader> = {}): PreviewReader {
  return {
    referenceDate: vi.fn(async () => '2026-10-05'),
    hasBranch: vi.fn(async (branchId) => branchId === BRANCH_ID),
    members: vi.fn(async () => [MEMBER]),
    products: vi.fn(async () => [
      { id: 'fictional-product', name: '가상 1개월권', durationMonths: 1, price: 100000 },
    ]),
    kioskMembers: vi.fn(async (_branchId, _lastFour, today) => [
      { id: MEMBER.id, displayName: '가**원', membership: MEMBER.membership, today },
    ]),
    history: vi.fn(async (_branchId, memberId, page) => {
      if (memberId !== MEMBER.id) return undefined
      return memberHistory(page)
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
      expect(reader.referenceDate).not.toHaveBeenCalled()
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
    expect(reader.referenceDate).not.toHaveBeenCalled()
  })

  it('rejects a missing DB reader and does not return sample success', async () => {
    const response = await previewResponse(new Request(BRANCH_URL), PREVIEW_ENVIRONMENT)
    expect(response.status).toBe(503)
    expect(await response.json()).toMatchObject({ code: 'PREVIEW_NOT_CONFIGURED' })
  })

  it('requires a confirmed fictional seed marker before reading business tables', async () => {
    const reader = fixtureReader({ referenceDate: vi.fn(async () => undefined) })
    const response = await previewResponse(new Request(BRANCH_URL), PREVIEW_ENVIRONMENT, reader)
    expect(response.status).toBe(503)
    expect(reader.hasBranch).not.toHaveBeenCalled()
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
      products: [
        { id: 'fictional-product', name: '가상 1개월권', durationMonths: 1, price: 100000 },
      ],
      metadata: {
        source: 'd1',
        environment: 'development',
        dataset: 'synthetic-v1',
        loadedAt: '2026-10-04T15:30:00.000Z',
        referenceDate: '2026-10-05',
        today: '2026-10-05',
      },
    })
    expect(reader.members).toHaveBeenCalledWith(BRANCH_ID)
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
    expect(reader.referenceDate).toHaveBeenCalledTimes(2)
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

  it('ignores the test date in development', async () => {
    const response = await previewResponse(
      new Request(BRANCH_URL),
      { ...PREVIEW_ENVIRONMENT, TEST_TODAY: 'not-a-date' },
      fixtureReader(),
    )
    expect(await response.json()).toMatchObject({ metadata: { today: '2026-10-05' } })
  })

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
      expect(reader.referenceDate).not.toHaveBeenCalled()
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
    expect(reader.referenceDate).not.toHaveBeenCalled()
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
    expect(reader.referenceDate).not.toHaveBeenCalled()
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
    expect(reader.referenceDate).not.toHaveBeenCalled()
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
    expect(reader.referenceDate).not.toHaveBeenCalled()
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
    expect(reader.referenceDate).not.toHaveBeenCalled()
  })

  it('returns only the kiosk DTO and uses the server date', async () => {
    const reader = fixtureReader()
    const response = await previewResponse(
      kioskRequest('{"lastFour":"1234"}'),
      PREVIEW_ENVIRONMENT,
      reader,
    )
    expect(await response.json()).toEqual([
      { id: MEMBER.id, displayName: '가**원', membership: MEMBER.membership, today: '2026-10-05' },
    ])
    expect(reader.kioskMembers).toHaveBeenCalledWith(BRANCH_ID, '1234', '2026-10-05')
    expect(reader.members).not.toHaveBeenCalled()
    expect(reader.products).not.toHaveBeenCalled()
    expect(reader.history).not.toHaveBeenCalled()
  })

  it('queries paginated history separately from member and product lists', async () => {
    const reader = fixtureReader()
    const response = await previewResponse(
      new Request(`${BRANCH_URL}/members/${MEMBER.id}/history?page=2`),
      PREVIEW_ENVIRONMENT,
      reader,
    )
    expect(await response.json()).toEqual(memberHistory(2))
    expect(reader.history).toHaveBeenCalledWith(BRANCH_ID, MEMBER.id, 2)
    expect(reader.members).not.toHaveBeenCalled()
    expect(reader.products).not.toHaveBeenCalled()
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
    expect(reader.referenceDate).not.toHaveBeenCalled()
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
