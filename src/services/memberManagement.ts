import { COMPENSATION_CORRECTIONS_HEADER } from '../domain/membershipCompensationCorrection'
import { PRODUCT_TERMS_HEADER, UNKNOWN_PURCHASE_DATE_HEADER } from '../domain/productManagement'
import { requestApi } from './apiRequest'
import { parseMemberEdit, parseMemberWithdrawal, type MemberEdit } from '../domain/memberChanges'
import { parseMemberVersion } from '../domain/memberChanges'
import { addDays } from '../domain/membership'
import {
  getMemberState,
  parseMemberRegistration,
  parseMemberReservation,
  type ManagedMember,
  type MemberList,
  type MemberRegistration,
  type MemberListSearch,
  type RegisteredMember,
} from '../domain/memberManagement'
import { AdminAuthError } from './adminAuth'
import { parseMember } from './memberRepository'
import { parseManagedHistory } from './memberHistory'
import {
  isPurchaseCancellationBlock,
  parsePurchaseCancellation,
  type PurchaseCancellation,
  type PurchaseCancellationEligibility,
} from '../domain/purchaseCancellation'

type MemberEnvironment = 'development' | 'test' | 'production'
export type MemberDirectory = MemberList & { environment: MemberEnvironment }
export type MemberProfile = {
  branchId: string
  member: ManagedMember
  today: string
  environment: MemberEnvironment
}
const INVALID_RESPONSE = '회원 응답을 확인할 수 없습니다.'

function record(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    throw new Error(INVALID_RESPONSE)
  return Object.fromEntries(Object.entries(value))
}

function date(value: unknown) {
  if (typeof value !== 'string') throw new Error(INVALID_RESPONSE)
  return addDays(value, 0)
}

function environment(value: unknown): MemberEnvironment {
  if (value === 'development' || value === 'test' || value === 'production') return value
  throw new Error(INVALID_RESPONSE)
}

function registeredMember(value: unknown, branchId: string): RegisteredMember {
  const member = record(value)
  if (
    typeof member.version !== 'number' ||
    !Number.isSafeInteger(member.version) ||
    member.version < 1
  )
    throw new Error(INVALID_RESPONSE)
  const withdrawnAt = member.withdrawnAt
  if (
    withdrawnAt !== null &&
    (typeof withdrawnAt !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(withdrawnAt) ||
      !Number.isFinite(Date.parse(withdrawnAt)))
  )
    throw new Error(INVALID_RESPONSE)
  if (withdrawnAt !== null) date(withdrawnAt.slice(0, 10))
  const parsed = parseMember(value, branchId)
  if (
    member.currentPeriodVersion !== undefined &&
    (member.currentPeriodVersion === null) !== (parsed.membership === undefined)
  )
    throw new Error(INVALID_RESPONSE)
  return {
    ...parsed,
    registeredDate: date(member.registeredDate),
    version: member.version,
    ...(member.reservation !== undefined
      ? { reservation: parseMemberReservation(member.reservation) }
      : {}),
    ...(member.currentPeriodVersion !== undefined
      ? {
          currentPeriodVersion:
            member.currentPeriodVersion === null
              ? null
              : parseMemberVersion(member.currentPeriodVersion),
        }
      : {}),
    withdrawnAt,
  }
}

function managedMember(value: unknown, branchId: string, today: string): ManagedMember {
  const member = registeredMember(value, branchId)
  const status = getMemberState(member, today)
  if (record(value).status !== status) throw new Error(INVALID_RESPONSE)
  return { ...member, status }
}

const collectionPath = (branchId: string) =>
  `/api/admin/dojos/${encodeURIComponent(branchId)}/members`

const purchaseCancellationPath = (branchId: string, memberId: string, purchaseId: string) =>
  `${collectionPath(branchId)}/${encodeURIComponent(memberId)}/purchases/${encodeURIComponent(purchaseId)}/cancel`

async function request(path: string, version: number, options: RequestInit = {}): Promise<unknown> {
  const headers = new Headers(options.headers)
  headers.set('X-Bjj-Request', '1')
  headers.set('X-Bjj-Admin-Version', String(version))
  const { response, body } = await requestApi(path, {
    ...options,
    headers,
    cache: 'no-store',
    credentials: 'same-origin',
  })

  if (!response.ok) {
    const failure =
      body !== null && typeof body === 'object' && !Array.isArray(body) ? record(body) : {}
    const code = typeof failure.code === 'string' ? failure.code : 'MEMBER_REQUEST_FAILED'
    const isReadRequest = (options.method ?? 'GET').toUpperCase() === 'GET'
    throw new AdminAuthError(
      code,
      isReadRequest
        ? '회원 정보를 불러오지 못했습니다. 잠시 후 조회를 다시 시도해주세요.'
        : '회원 요청을 처리하지 못했습니다. 저장 요청은 같은 입력으로 다시 확인해주세요.',
      response.status,
    )
  }
  return body
}

/** 인증 회원 API의 범위와 현재 상태를 확인하며 가상 응답으로 대체하지 않는다. */
export const memberManagement = {
  async changes(branchId: string, memberId: string, version: number, signal?: AbortSignal) {
    const result = record(
      await request(
        `${collectionPath(branchId)}/${encodeURIComponent(memberId)}/changes`,
        version,
        { signal },
      ),
    )
    if (
      result.branchId !== branchId ||
      result.memberId !== memberId ||
      !Array.isArray(result.entries) ||
      ['pagination', 'page', 'pageSize', 'hasMore'].some((key) => key in result)
    )
      throw new Error(INVALID_RESPONSE)
    const entries: unknown[] = result.entries
    const parsed = entries.map((entry) => {
      const row = record(entry)
      if (
        typeof row.id !== 'string' ||
        !row.id.trim() ||
        (row.operation !== 'member_edit' && row.operation !== 'member_withdraw') ||
        typeof row.beforeJson !== 'string' ||
        typeof row.afterJson !== 'string' ||
        typeof row.recordedBy !== 'string' ||
        typeof row.recordedAt !== 'string' ||
        !Number.isFinite(Date.parse(row.recordedAt))
      )
        throw new Error(INVALID_RESPONSE)
      const before = record(JSON.parse(row.beforeJson))
      const after = record(JSON.parse(row.afterJson))
      return {
        id: row.id,
        withdrawn: row.operation === 'member_withdraw',
        recordedBy: row.recordedBy,
        recordedAt: row.recordedAt,
        before,
        after,
      }
    })
    if (new Set(parsed.map((entry) => entry.id)).size !== parsed.length)
      throw new Error(INVALID_RESPONSE)
    return { entries: parsed }
  },
  async change(
    branchId: string,
    memberId: string,
    input: MemberEdit | { version: number },
    withdrawal: boolean,
    key: string,
    csrfToken: string,
    version: number,
    signal?: AbortSignal,
  ) {
    const validated = withdrawal ? parseMemberWithdrawal(input) : parseMemberEdit(input)
    const result = record(
      await request(
        `${collectionPath(branchId)}/${encodeURIComponent(memberId)}${withdrawal ? '/withdraw' : ''}`,
        version,
        {
          method: withdrawal ? 'POST' : 'PATCH',
          signal,
          headers: {
            'Content-Type': 'application/json',
            'X-CSRF-Token': csrfToken,
            'Idempotency-Key': key,
          },
          body: JSON.stringify(validated),
        },
      ),
    )
    if (
      result.branchId !== branchId ||
      result.targetId !== memberId ||
      result.version !== validated.version + 1
    )
      throw new Error(INVALID_RESPONSE)
  },
  async purchaseCancellationEligibility(
    branchId: string,
    memberId: string,
    purchaseId: string,
    version: number,
    signal?: AbortSignal,
  ): Promise<PurchaseCancellationEligibility> {
    const result = record(
      await request(purchaseCancellationPath(branchId, memberId, purchaseId), version, { signal }),
    )
    if (result.status === 'eligible' && typeof result.hasPayment === 'boolean')
      return { status: 'eligible', hasPayment: result.hasPayment }
    if (result.status !== 'blocked' || !isPurchaseCancellationBlock(result.code))
      throw new Error(INVALID_RESPONSE)
    if (result.detail === undefined) return { status: 'blocked', code: result.code }
    const { label, value } = record(result.detail)
    if (typeof label !== 'string' || !label.trim() || typeof value !== 'string' || !value.trim())
      throw new Error(INVALID_RESPONSE)
    return { status: 'blocked', code: result.code, detail: { label, value } }
  },
  async cancelPurchase(
    branchId: string,
    memberId: string,
    purchaseId: string,
    input: PurchaseCancellation,
    key: string,
    csrfToken: string,
    version: number,
    signal?: AbortSignal,
  ) {
    const validated = parsePurchaseCancellation(input)
    const result = record(
      await request(purchaseCancellationPath(branchId, memberId, purchaseId), version, {
        method: 'POST',
        signal,
        headers: {
          'Content-Type': 'application/json',
          'X-CSRF-Token': csrfToken,
          'Idempotency-Key': key,
        },
        body: JSON.stringify(validated),
      }),
    )
    if (
      result.branchId !== branchId ||
      result.targetId !== memberId ||
      result.version !== validated.memberVersion + 1
    )
      throw new Error(INVALID_RESPONSE)
  },
  async history(branchId: string, memberId: string, version: number, signal?: AbortSignal) {
    const result = await request(
      `${collectionPath(branchId)}/${encodeURIComponent(memberId)}/history`,
      version,
      {
        signal,
        headers: {
          [PRODUCT_TERMS_HEADER]: '1',
          [UNKNOWN_PURCHASE_DATE_HEADER]: '1',
          [COMPENSATION_CORRECTIONS_HEADER]: '1',
        },
      },
    )
    return parseManagedHistory(result, branchId, memberId)
  },
  async list(
    branchId: string,
    search: MemberListSearch,
    version: number,
    signal?: AbortSignal,
  ): Promise<MemberDirectory> {
    const query = new URLSearchParams({
      q: search.q,
      status: search.status,
    })
    if (search.productIds?.length) query.set('productIds', search.productIds.join(','))
    const result = record(
      await request(`${collectionPath(branchId)}?${query}`, version, { signal }),
    )
    const expectedProducts = search.productIds ?? []
    const returnedProducts = result.productIds ?? []
    if (
      !Array.isArray(returnedProducts) ||
      returnedProducts.length !== expectedProducts.length ||
      returnedProducts.some((id, index) => id !== expectedProducts[index])
    )
      throw new Error(INVALID_RESPONSE)
    const today = date(result.today)
    if (
      result.branchId !== branchId ||
      !Array.isArray(result.members) ||
      ['pagination', 'page', 'pageSize', 'hasMore'].some((key) => key in result)
    )
      throw new Error(INVALID_RESPONSE)
    const entries: unknown[] = result.members
    const members = entries.map((member) => managedMember(member, branchId, today))
    if (
      new Set(members.map((member) => member.id)).size !== members.length ||
      members.some((member) => search.status !== 'all' && member.status !== search.status)
    )
      throw new Error(INVALID_RESPONSE)
    return {
      branchId,
      members,
      today,
      environment: environment(result.environment),
    }
  },
  async find(
    branchId: string,
    memberId: string,
    version: number,
    signal?: AbortSignal,
  ): Promise<MemberProfile> {
    const result = record(
      await request(`${collectionPath(branchId)}/${encodeURIComponent(memberId)}`, version, {
        signal,
      }),
    )
    const today = date(result.today)
    const member = managedMember(result.member, branchId, today)
    if (result.branchId !== branchId || member.id !== memberId) throw new Error(INVALID_RESPONSE)
    return { branchId, member, today, environment: environment(result.environment) }
  },
  async register(
    branchId: string,
    input: MemberRegistration,
    key: string,
    csrfToken: string,
    version: number,
    signal?: AbortSignal,
  ): Promise<RegisteredMember> {
    const registration = parseMemberRegistration(input)
    const result = record(
      await request(collectionPath(branchId), version, {
        method: 'POST',
        signal,
        headers: {
          'Content-Type': 'application/json',
          'X-CSRF-Token': csrfToken,
          'Idempotency-Key': key,
        },
        body: JSON.stringify(registration),
      }),
    )
    const member = registeredMember(result.member, branchId)
    if (
      member.name !== registration.name ||
      member.phone !== registration.phone ||
      member.registeredDate !== registration.registeredDate ||
      member.note !== registration.note ||
      member.version !== 1 ||
      member.withdrawnAt !== null ||
      member.membership !== undefined ||
      member.belt !== 'white' ||
      member.stripes !== 0
    )
      throw new Error(INVALID_RESPONSE)
    return member
  },
}
