import { ApiUnavailableError } from './apiRequest'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { memberManagement, type MemberDirectory } from './memberManagement'
import { requiresAdminSessionRefresh } from './adminAuth'
import type { ManagedMember } from '../domain/memberManagement'
import type {
  PurchaseCancellation,
  PurchaseCancellationEligibility,
} from '../domain/purchaseCancellation'

const member: ManagedMember = {
  id: 'synthetic-member',
  branchId: 'rouge-suwon',
  name: '가상 회원',
  phone: '01011115678',
  registeredDate: '2026-10-07',
  note: '',
  belt: 'white',
  stripes: 0,
  version: 1,
  withdrawnAt: null,
  status: 'none',
}
const directory: MemberDirectory = {
  branchId: member.branchId,
  members: [member],
  today: '2026-10-07',
  environment: 'test',
}
const search = { q: '', status: 'all' } as const
afterEach(() => vi.unstubAllGlobals())

describe('인증 회원 API 계약', () => {
  it('조회 실패는 저장 미확정과 구분하고 오류 코드·상태를 보존한다', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn<typeof fetch>()
        .mockImplementation(async () =>
          Response.json({ code: 'MEMBER_REQUEST_FAILED' }, { status: 503 }),
        ),
    )
    await expect(memberManagement.list(member.branchId, search, 1)).rejects.toMatchObject({
      code: 'MEMBER_REQUEST_FAILED',
      status: 503,
      message: '회원 정보를 불러오지 못했습니다. 잠시 후 조회를 다시 시도해주세요.',
    })
    await expect(
      memberManagement.register(
        member.branchId,
        {
          name: member.name,
          phone: member.phone,
          registeredDate: member.registeredDate,
          note: '',
        },
        'synthetic-request-key',
        'synthetic-csrf',
        1,
      ),
    ).rejects.toMatchObject({
      code: 'MEMBER_REQUEST_FAILED',
      status: 503,
      message: '회원 요청을 처리하지 못했습니다. 저장 요청은 같은 입력으로 다시 확인해주세요.',
    })
  })
  it('권한 버전·동일 출처 쿠키·취소·캐시 금지로 서버 검색을 요청한다', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(Response.json(directory))
    vi.stubGlobal('fetch', fetchMock)
    const controller = new AbortController()
    expect(await memberManagement.list(member.branchId, search, 2, controller.signal)).toEqual(
      directory,
    )
    const [path, options] = fetchMock.mock.calls[0]
    expect(path).toBe('/api/admin/dojos/rouge-suwon/members?q=&status=all')
    expect(options).toMatchObject({
      signal: controller.signal,
      cache: 'no-store',
      credentials: 'same-origin',
    })
    expect(new Headers(options?.headers).get('X-Bjj-Admin-Version')).toBe('2')
  })
  it('선택 상품을 전송하고 응답의 상품 조건이 일치할 때만 표시한다', async () => {
    const selected = { ...search, productIds: ['product-a', 'product-b'] }
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json({ ...directory, productIds: selected.productIds }))
    vi.stubGlobal('fetch', fetchMock)
    await memberManagement.list(member.branchId, selected, 1)
    expect(fetchMock.mock.calls[0][0]).toContain('productIds=product-a%2Cproduct-b')
    for (const productIds of [undefined, ['product-a'], ['product-b', 'product-a']]) {
      fetchMock.mockResolvedValueOnce(Response.json({ ...directory, productIds }))
      await expect(memberManagement.list(member.branchId, selected, 1)).rejects.toThrow()
    }
  })
  it.each([
    { ...directory, branchId: 'foreign' },
    { ...directory, members: [{ ...member, branchId: 'foreign' }] },
    { ...directory, members: [{ ...member, status: 'active' }] },
    { ...directory, members: [member, member] },
    { ...directory, members: [{ ...member, registeredDate: '2026-02-30' }] },
    { ...directory, pagination: { page: 1, pageSize: 20, hasMore: true } },
    { ...directory, pagination: { page: 1, pageSize: 20, hasMore: false } },
    { ...directory, page: 1 },
    { ...directory, pageSize: 20 },
    { ...directory, hasMore: false },
    { ...directory, environment: 'unknown' },
  ])('범위·날짜·상태·구 페이지 응답이 잘못된 외부 목록을 표시하지 않는다', async (response) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(response)))
    await expect(memberManagement.list(member.branchId, search, 1)).rejects.toThrow()
  })
  it('21명 이상의 고유한 행을 모두 수용한다', async () => {
    const members = Array.from({ length: 25 }, (_, index) => ({ ...member, id: `member-${index}` }))
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ ...directory, members })))
    expect((await memberManagement.list(member.branchId, search, 1)).members).toEqual(members)
  })
  it('회원 정보 변경 이력 전체를 검증하며 페이지 조건 없이 요청한다', async () => {
    const entries = Array.from({ length: 21 }, (_, index) => ({
      id: `change-${index}`,
      operation: 'member_edit',
      beforeJson: '{"name":"이전"}',
      afterJson: '{"name":"이후"}',
      recordedBy: '관리자',
      recordedAt: '2026-10-07T00:00:00.000Z',
    }))
    const body = { branchId: member.branchId, memberId: member.id, entries }
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(Response.json(body))
    vi.stubGlobal('fetch', fetchMock)
    const result = await memberManagement.changes(member.branchId, member.id, 1)
    expect(result.entries.map((entry) => entry.id)).toEqual(entries.map((entry) => entry.id))
    expect(result.entries[20].before.name).toBe('이전')
    expect(fetchMock.mock.calls[0][0]).toBe(
      `/api/admin/dojos/${member.branchId}/members/${member.id}/changes`,
    )
    for (const invalid of [
      { ...body, pagination: { page: 1, pageSize: 20, hasMore: false } },
      { ...body, hasMore: false },
      { ...body, page: 1 },
      { ...body, pageSize: 20 },
      { ...body, entries: [entries[0], entries[0]] },
      { ...body, entries: [{ ...entries[0], id: '' }] },
      { ...body, entries: [{ ...entries[0], operation: ['member_withdraw'] }] },
      { ...body, memberId: 'other' },
    ]) {
      fetchMock.mockResolvedValueOnce(Response.json(invalid))
      await expect(memberManagement.changes(member.branchId, member.id, 1)).rejects.toThrow()
    }
  })
  it('상세는 지정 회원 ID를 직접 조회하고 다른 ID는 거절한다', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(async () =>
      Response.json({
        branchId: member.branchId,
        member,
        today: directory.today,
        environment: 'test',
      }),
    )
    vi.stubGlobal('fetch', fetchMock)
    expect((await memberManagement.find(member.branchId, member.id, 1)).member).toEqual(member)
    expect(fetchMock.mock.calls[0][0]).toBe('/api/admin/dojos/rouge-suwon/members/synthetic-member')
    await expect(memberManagement.find(member.branchId, 'other-member', 1)).rejects.toThrow()
  })
  it('저장 재시도는 같은 정규화 본문·멱등 키·CSRF를 전달한다', async () => {
    const { status: _status, ...registered } = member
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({}, { status: 503 }))
      .mockResolvedValue(Response.json({ member: registered }, { status: 201 }))
    vi.stubGlobal('fetch', fetchMock)
    const input = {
      name: member.name,
      phone: '010-1111-5678',
      registeredDate: member.registeredDate,
      note: '',
    }
    await expect(
      memberManagement.register(
        member.branchId,
        input,
        'synthetic-request-key',
        'synthetic-csrf',
        1,
      ),
    ).rejects.toThrow()
    expect(
      await memberManagement.register(
        member.branchId,
        input,
        'synthetic-request-key',
        'synthetic-csrf',
        1,
      ),
    ).toEqual(registered)
    expect(fetchMock).toHaveBeenCalledTimes(2)
    for (const [, options] of fetchMock.mock.calls) {
      expect(options?.body).toBe(JSON.stringify({ ...input, phone: '01011115678' }))
      const headers = new Headers(options?.headers)
      expect(headers.get('Idempotency-Key')).toBe('synthetic-request-key')
      expect(headers.get('X-CSRF-Token')).toBe('synthetic-csrf')
    }
  })
  it('등록 응답의 저장 입력이 최초 요청과 다르면 성공으로 표시하지 않는다', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          Response.json({ member: { ...member, phone: '01099995678' } }, { status: 201 }),
        ),
    )
    await expect(
      memberManagement.register(
        member.branchId,
        {
          name: member.name,
          phone: member.phone,
          registeredDate: member.registeredDate,
          note: member.note,
        },
        'synthetic-request-key',
        'synthetic-csrf',
        1,
      ),
    ).rejects.toThrow()
  })
  it.each([401, 403])('비 JSON %s 응답은 확정된 권한 거절로 취급하지 않는다', async (status) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('not json', { status })))
    const error: unknown = await memberManagement
      .list(member.branchId, search, 1)
      .catch((error: unknown) => error)
    expect(error).toBeInstanceOf(ApiUnavailableError)
    expect(requiresAdminSessionRefresh(error)).toBe(false)
  })
})

it.each([
  { branchId: 'elsewhere', targetId: 'member-1', version: 2 },
  { branchId: 'rouge-suwon', targetId: 'foreign-member', version: 2 },
  { branchId: 'rouge-suwon', targetId: 'member-1', version: 1 },
])('회원 변경 응답의 지점·회원·확정 버전 중 하나만 달라도 거절한다', async (receipt) => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(receipt)))
  await expect(
    memberManagement.change(
      'rouge-suwon',
      'member-1',
      { version: 1 },
      true,
      'synthetic-change-key',
      'synthetic-csrf',
      1,
    ),
  ).rejects.toThrow()
})

describe('구매 기록 취소 API 계약', () => {
  const purchaseId = 'purchase / 1'
  const path =
    '/api/admin/dojos/rouge-suwon/members/synthetic-member/purchases/purchase%20%2F%201/cancel'
  const input: PurchaseCancellation = {
    memberVersion: 5,
    periodVersion: 4,
    reason: '  가상 오등록  ',
    paymentNotReceived: true,
  }

  it('대상 구매의 취소 가능 여부와 서버의 차단 근거를 읽는다', async () => {
    const eligible: PurchaseCancellationEligibility = { status: 'eligible', hasPayment: true }
    const blocked: PurchaseCancellationEligibility = {
      status: 'blocked',
      code: 'ATTENDANCE_EXISTS',
      detail: { label: '구매 후 출석', value: '1회' },
    }
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(eligible))
      .mockResolvedValueOnce(Response.json(blocked))
    vi.stubGlobal('fetch', fetchMock)

    await expect(
      memberManagement.purchaseCancellationEligibility(member.branchId, member.id, purchaseId, 3),
    ).resolves.toEqual(eligible)
    await expect(
      memberManagement.purchaseCancellationEligibility(member.branchId, member.id, purchaseId, 3),
    ).resolves.toEqual(blocked)
    const [url, options] = fetchMock.mock.calls[0]
    expect(url).toBe(path)
    expect(options).toMatchObject({ cache: 'no-store', credentials: 'same-origin' })
    expect(new Headers(options?.headers).get('X-Bjj-Admin-Version')).toBe('3')
    expect(options?.method ?? 'GET').toBe('GET')
  })

  it.each([
    { status: 'eligible', hasPayment: 'false' },
    { status: 'blocked', code: 'UNKNOWN_REASON' },
    { status: 'blocked', code: 'ATTENDANCE_EXISTS', detail: { label: '구매 후 출석', value: 1 } },
  ])('잘못된 응답은 취소 가능으로 표시하지 않는다', async (response: unknown) => {
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(Response.json(response)))
    await expect(
      memberManagement.purchaseCancellationEligibility(member.branchId, member.id, purchaseId, 3),
    ).rejects.toThrow()
  })

  it('취소 입력과 권한·멱등 헤더를 보내고 서버 차단 코드를 보존한다', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json({ code: 'ATTENDANCE_EXISTS' }, { status: 409 }))
    vi.stubGlobal('fetch', fetchMock)

    await expect(
      memberManagement.cancelPurchase(
        member.branchId,
        member.id,
        purchaseId,
        input,
        'purchase-cancellation-key',
        'csrf',
        3,
      ),
    ).rejects.toMatchObject({
      status: 409,
      code: 'ATTENDANCE_EXISTS',
    })
    const [url, options] = fetchMock.mock.calls[0]
    expect(url).toBe(path)
    expect(options).toMatchObject({
      method: 'POST',
      body: JSON.stringify({ ...input, reason: '가상 오등록' }),
    })
    const headers = new Headers(options?.headers)
    expect(headers.get('X-Bjj-Request')).toBe('1')
    expect(headers.get('X-Bjj-Admin-Version')).toBe('3')
    expect(headers.get('X-CSRF-Token')).toBe('csrf')
    expect(headers.get('Idempotency-Key')).toBe('purchase-cancellation-key')
  })

  it('다른 회원의 취소 영수증을 저장 확정으로 인정하지 않는다', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockResolvedValue(
        Response.json({
          branchId: member.branchId,
          targetId: 'foreign',
          version: input.memberVersion + 1,
        }),
      ),
    )
    await expect(
      memberManagement.cancelPurchase(
        member.branchId,
        member.id,
        purchaseId,
        input,
        'purchase-cancellation-key',
        'csrf',
        3,
      ),
    ).rejects.toThrow()
  })
})
