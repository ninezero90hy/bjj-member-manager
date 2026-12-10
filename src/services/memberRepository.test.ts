import { ApiUnavailableError } from './apiRequest'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { branches, findBranch, validateBranches } from '../config/branches'
import { memberRepository } from './memberRepository'
import { requiresAdminSessionRefresh } from './adminAuth'
import type { BranchPreviewData, MemberHistory, MembershipPurchaseHistory } from '../domain/types'

const snapshot: BranchPreviewData = {
  branchId: 'rouge-suwon',
  members: [
    {
      id: 'fixture-member',
      branchId: 'rouge-suwon',
      name: '가상 회원',
      phone: '01000001001',
      belt: 'white',
      stripes: 0,
      note: '개발 자료',
      membership: {
        id: 'fixture-period',
        productName: '가상 1개월권',
        startDate: '2026-10-02',
        endDate: '2026-11-01',
        status: 'active',
        pauses: [{ startDate: '2026-10-20', endDate: '2026-10-22' }],
      },
    },
  ],
  products: [{ id: 'fixture-product', name: '가상 1개월권', durationMonths: 1 }],
  metadata: {
    source: 'd1',
    environment: 'test',
    dataset: 'synthetic-v1',
    loadedAt: '2026-10-05T00:00:00.000Z',
    referenceDate: '2026-10-05',
    today: '2026-10-05',
  },
}

const history: MemberHistory = {
  branchId: 'rouge-suwon',
  memberId: 'fixture-member',
  periods: [
    { id: 'fixture-period', startDate: '2026-10-02', endDate: '2026-11-01', status: 'active' },
  ],
  purchases: [
    {
      id: 'fixture-purchase',
      periodId: 'fixture-period',
      productName: '가상 1개월권',
      durationMonths: 1,
      calculatedStartDate: '2026-10-02',
      calculatedEndDate: '2026-11-01',
      salesTerms: '시작일 포함·달력 개월',
      purchasedAt: '2026-10-05T00:00:00.000Z',
    },
  ],
  payments: [
    {
      id: 'fixture-payment',
      purchaseId: 'fixture-purchase',
      method: 'cash',
      paidAt: '2026-10-05T00:00:00.000Z',
    },
  ],
  refunds: [],
  pauses: [],
  changes: [],
}

describe('branch configuration', () => {
  it('supports additional branches and resolves English URL names', () => {
    expect(() =>
      validateBranches([...branches, { id: 'branch-yongin', slug: 'yongin', name: '용인점' }]),
    ).not.toThrow()
    expect(findBranch('gwangju')?.id).toBe('rouge-gwangju')
    expect(findBranch('unknown')).toBeUndefined()
  })

  it('rejects empty, duplicate or invalid configuration', () => {
    expect(() => validateBranches([])).toThrow()
    expect(() => validateBranches([...branches, branches[0]])).toThrow()
    expect(() =>
      validateBranches([...branches, { id: 'new', slug: branches[0].slug, name: '신규점' }]),
    ).toThrow()
    for (const slug of ['광주', 'Suwon', 'a/b', '-a', '']) {
      expect(() => validateBranches([{ id: 'new', slug, name: '신규점' }])).toThrow()
    }
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('read-only preview API client', () => {
  const failedLookups: { label: string; lookup: () => Promise<unknown> }[] = [
    { label: 'snapshot', lookup: () => memberRepository.snapshot('rouge-suwon') },
    { label: 'member list', lookup: () => memberRepository.list('rouge-suwon') },
    {
      label: 'single member',
      lookup: () => memberRepository.findById('rouge-suwon', 'fixture-member'),
    },
    {
      label: 'kiosk candidates',
      lookup: () => memberRepository.lookupForKiosk('rouge-suwon', '1001'),
    },
    {
      label: 'member history',
      lookup: () => memberRepository.history('rouge-suwon', 'fixture-member'),
    },
  ]

  it.each([429, 503, 500])(
    'rejects non-JSON platform %s responses once without parsing private details or returning fallback',
    async (status) => {
      for (const { lookup } of failedLookups) {
        const response = new Response(
          '<html>Injected platform failure: private SQL token=fixture-secret</html>',
          { status, headers: { 'Content-Type': 'text/html', 'Retry-After': '60' } },
        )
        const parseJson = vi.spyOn(response, 'json')
        const fetchMock = vi.fn().mockResolvedValue(response)
        vi.stubGlobal('fetch', fetchMock)

        await expect(lookup()).rejects.toBeInstanceOf(ApiUnavailableError)
        expect(parseJson).not.toHaveBeenCalled()
        expect(fetchMock).toHaveBeenCalledTimes(1)
      }
    },
  )

  it.each(failedLookups)(
    'rejects network failure for $label once rather than returning cached success or an empty result',
    async ({ lookup }) => {
      const failure = new TypeError('Failed to fetch (injected network failure)')
      const fetchMock = vi.fn().mockRejectedValue(failure)
      vi.stubGlobal('fetch', fetchMock)

      await expect(lookup()).rejects.toBeInstanceOf(ApiUnavailableError)
      expect(fetchMock).toHaveBeenCalledTimes(1)
    },
  )

  it('requests the selected branch from the server', async () => {
    const fetchMock = vi.fn().mockResolvedValue(Response.json(snapshot))
    vi.stubGlobal('fetch', fetchMock)
    expect(await memberRepository.list('rouge-suwon')).toEqual(snapshot.members)
    expect(fetchMock).toHaveBeenCalledWith('/api/preview/branches/rouge-suwon', {
      cache: 'no-store',
      credentials: 'same-origin',
      headers: new Headers({ 'X-Bjj-Request': '1' }),
      signal: expect.any(AbortSignal),
    })
  })

  it('sends only last four digits to the scoped kiosk endpoint', async () => {
    const fetchMock = vi.fn().mockResolvedValue(Response.json([]))
    vi.stubGlobal('fetch', fetchMock)
    expect(await memberRepository.lookupForKiosk('rouge-gwangju', '0007')).toEqual([])
    expect(fetchMock).toHaveBeenCalledWith('/api/preview/branches/rouge-gwangju/kiosk', {
      cache: 'no-store',
      credentials: 'same-origin',
      signal: expect.any(AbortSignal),
      method: 'POST',
      headers: new Headers({ 'Content-Type': 'application/json', 'X-Bjj-Request': '1' }),
      body: '{"lastFour":"0007"}',
    })
    await expect(memberRepository.lookupForKiosk('rouge-gwangju', '7')).rejects.toThrow()
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('reports failures without silently falling back to bundled fixtures', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(Response.json({ error: 'failed' }, { status: 503 })),
    )
    await expect(memberRepository.list('rouge-suwon')).rejects.toThrow()
  })

  const malformedSnapshots: { description: string; body: unknown }[] = [
    { description: '다른 지점', body: { ...snapshot, branchId: 'rouge-gwangju' } },
    {
      description: '다른 지점 회원',
      body: { ...snapshot, members: [{ ...snapshot.members[0], branchId: 'rouge-gwangju' }] },
    },
    {
      description: '분수 개월 수',
      body: { ...snapshot, products: [{ ...snapshot.products[0], durationMonths: 1.5 }] },
    },
    {
      description: '과거 일수 상품',
      body: {
        ...snapshot,
        products: [{ id: 'old', name: '30일권', durationDays: 30 }],
      },
    },
    {
      description: '분수 금액',
      body: { ...snapshot, products: [{ ...snapshot.products[0], price: 1.5 }] },
    },
    {
      description: '중복 회원 ID',
      body: { ...snapshot, members: [snapshot.members[0], snapshot.members[0]] },
    },
    {
      description: '유효하지 않은 날짜',
      body: { ...snapshot, metadata: { ...snapshot.metadata, today: '2026-02-29' } },
    },
    {
      description: '운영 환경',
      body: { ...snapshot, metadata: { ...snapshot.metadata, environment: 'production' } },
    },
    {
      description: '실제 자료',
      body: { ...snapshot, metadata: { ...snapshot.metadata, dataset: 'production' } },
    },
  ]

  it.each(malformedSnapshots)('rejects malformed snapshot: $description', async ({ body }) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(body)))
    await expect(memberRepository.snapshot('rouge-suwon')).rejects.toThrow(/응답 형식/)
  })

  it('validates membership state and actual pause intervals instead of accepting a flag', async () => {
    const malformed: unknown = {
      ...snapshot,
      members: [
        {
          ...snapshot.members[0],
          membership: {
            ...snapshot.members[0].membership,
            pauses: [{ startDate: '2026-10-22', endDate: '2026-10-20' }],
          },
        },
      ],
    }
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(malformed)))
    await expect(memberRepository.snapshot('rouge-suwon')).rejects.toThrow(/응답 형식/)
  })

  it('returns only the minimal validated kiosk object and the server operating date', async () => {
    const incoming: unknown = [
      {
        id: 'fixture-member',
        displayName: '가상회원',
        membership: snapshot.members[0].membership,
        today: '2026-10-05',
        phone: '01000001001',
        note: '비공개',
      },
    ]
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(incoming)))
    const members = await memberRepository.lookupForKiosk('rouge-suwon', '1001')
    expect(members).toEqual([
      {
        id: 'fixture-member',
        displayName: '가상회원',
        membership: snapshot.members[0].membership,
        today: '2026-10-05',
      },
    ])
    expect(members[0]).not.toHaveProperty('phone')
    expect(members[0]).not.toHaveProperty('note')
  })

  it('rejects kiosk candidates without a valid server date', async () => {
    const incoming: unknown = [{ id: 'fixture-member', displayName: '가상회원' }]
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(incoming)))
    await expect(memberRepository.lookupForKiosk('rouge-suwon', '1001')).rejects.toThrow(
      /응답 형식/,
    )
  })

  it('fetches a fresh snapshot and forwards request cancellation', async () => {
    const updated: BranchPreviewData = {
      ...snapshot,
      members: [{ ...snapshot.members[0], note: '바뀐 메모' }],
    }
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(Response.json(snapshot))
      .mockResolvedValueOnce(Response.json(updated))
    vi.stubGlobal('fetch', fetchMock)
    const controller = new AbortController()
    expect(
      (await memberRepository.snapshot('rouge-suwon', controller.signal)).members[0].note,
    ).toBe('개발 자료')
    expect(
      (await memberRepository.snapshot('rouge-suwon', controller.signal)).members[0].note,
    ).toBe('바뀐 메모')
    expect(fetchMock).toHaveBeenLastCalledWith('/api/preview/branches/rouge-suwon', {
      cache: 'no-store',
      credentials: 'same-origin',
      headers: new Headers({ 'X-Bjj-Request': '1' }),
      signal: expect.any(AbortSignal),
    })
    controller.abort()
    vi.stubGlobal('fetch', vi.fn())
    await expect(memberRepository.snapshot('rouge-suwon', controller.signal)).rejects.toMatchObject(
      { name: 'AbortError' },
    )
  })

  it('validates the member history and requests the complete scoped history', async () => {
    const fetchMock = vi.fn().mockResolvedValue(Response.json(history))
    vi.stubGlobal('fetch', fetchMock)
    expect(await memberRepository.history('rouge-suwon', 'fixture-member')).toEqual(history)
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/preview/branches/rouge-suwon/members/fixture-member/history',
      {
        cache: 'no-store',
        credentials: 'same-origin',
        headers: new Headers({
          'X-Bjj-Request': '1',
          'X-Bjj-Product-Terms': '1',
          'X-Bjj-Unknown-Purchase-Date': '1',
        }),
        signal: expect.any(AbortSignal),
      },
    )
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('구매일 미확인과 일반 구매일을 구분하고 잘못된 구매일을 거절한다', async () => {
    const imported = { ...history.purchases[0], id: 'imported-purchase', purchasedAt: null }
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(
          Response.json({ ...history, purchases: [imported, history.purchases[0]] }),
        )
        .mockResolvedValueOnce(
          Response.json({ ...history, purchases: [{ ...imported, purchasedAt: false }] }),
        ),
    )
    const saved = await memberRepository.history('rouge-suwon', 'fixture-member')
    expect(saved.purchases.map((purchase) => purchase.purchasedAt)).toEqual([
      null,
      '2026-10-05T00:00:00.000Z',
    ])
    await expect(memberRepository.history('rouge-suwon', 'fixture-member')).rejects.toThrow(
      /응답 형식/,
    )
  })

  it('횟수권 구매 이력의 0과 사유를 재조회하고 사유 없는 0을 거절한다', async () => {
    const purchase = {
      ...history.purchases[0],
      durationMonths: null,
      totalSessions: 5,
      initialRemainingSessions: 0,
      initialRemainingReason: '가상 기존 사용',
    } satisfies MembershipPurchaseHistory
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(Response.json({ ...history, purchases: [purchase] }))
        .mockResolvedValueOnce(
          Response.json({ ...history, purchases: [{ ...purchase, initialRemainingReason: '' }] }),
        ),
    )
    const saved = await memberRepository.history('rouge-suwon', 'fixture-member')
    expect(saved.purchases[0]).toMatchObject(purchase)
    await expect(memberRepository.history('rouge-suwon', 'fixture-member')).rejects.toThrow(
      /응답 형식/,
    )
  })

  it('sends the current administrator version for both member and history reads', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(Response.json(snapshot))
      .mockResolvedValueOnce(Response.json(history))
    vi.stubGlobal('fetch', fetchMock)
    await memberRepository.snapshot('rouge-suwon', undefined, 7)
    await memberRepository.history('rouge-suwon', 'fixture-member', undefined, 7)
    for (const [, options] of fetchMock.mock.calls) {
      expect(options.headers.get('X-Bjj-Admin-Version')).toBe('7')
      expect(options.headers.get('X-Bjj-Request')).toBe('1')
      expect(options.credentials).toBe('same-origin')
    }
  })

  it.each([
    { status: 401, code: 'SESSION_EXPIRED', refresh: false },
    { status: 403, code: 'FORBIDDEN', refresh: true },
    { status: 409, code: 'ADMIN_ACCESS_CHANGED', refresh: true },
    { status: 409, code: 'UNRELATED_CONFLICT', refresh: false },
    { status: 503, code: 'DATABASE_UNAVAILABLE', refresh: false },
  ])(
    'distinguishes access changes from read failures: $code',
    async ({ status, code, refresh }) => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ code }, { status })))
      const rejected = await memberRepository
        .snapshot('rouge-suwon')
        .catch((error: unknown) => error)
      expect(rejected).toBeInstanceOf(Error)
      expect(requiresAdminSessionRefresh(rejected)).toBe(refresh)
    },
  )

  const malformedHistories: { description: string; body: unknown }[] = [
    { description: '다른 회원', body: { ...history, memberId: 'someone-else' } },
    {
      description: '구 페이지 응답',
      body: { ...history, pagination: { page: 1, pageSize: 20, hasMore: false } },
    },
    {
      description: '분수 결제',
      body: { ...history, payments: [{ ...history.payments[0], amount: 1.5 }] },
    },
    { description: '알 수 없는 변경 종류', body: { ...history, changes: [{ kind: 'unknown' }] } },
    {
      description: '뒤바뀐 구매 날짜',
      body: {
        ...history,
        purchases: [{ ...history.purchases[0], calculatedEndDate: '2026-10-01' }],
      },
    },
  ]
  it.each(malformedHistories)('rejects malformed history: $description', async ({ body }) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(body)))
    await expect(memberRepository.history('rouge-suwon', 'fixture-member')).rejects.toThrow(
      /응답 형식/,
    )
  })
})
