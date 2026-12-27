import { parseSortFields } from '../domain/memberSort'
import { PRODUCT_TERMS_HEADER, UNKNOWN_PURCHASE_DATE_HEADER } from '../domain/productManagement.ts'
import { requestApi } from './apiRequest'
import { parseMembershipContractTerms } from '../domain/membershipProductTerms.ts'
import { addDays } from '../domain/membership.ts'
import { AdminAuthError } from './adminAuth'
import type {
  BranchPreviewData,
  CurrentMembership,
  Member,
  MemberHistory,
  MembershipChangeHistory,
  MembershipChangeKind,
  MembershipPauseHistory,
  MembershipPeriodHistory,
  MembershipProduct,
  MembershipPurchaseHistory,
  MembershipRefundHistory,
  PaymentHistory,
} from '../domain/types.ts'

export type KioskMember = Pick<Member, 'id' | 'membership'> & { displayName: string; today: string }

export interface MemberRepository {
  snapshot(
    branchId: string,
    signal?: AbortSignal,
    adminVersion?: number,
  ): Promise<BranchPreviewData>
  list(branchId: string, signal?: AbortSignal, adminVersion?: number): Promise<Member[]>
  findById(
    branchId: string,
    id: string,
    signal?: AbortSignal,
    adminVersion?: number,
  ): Promise<Member | undefined>
  lookupForKiosk(branchId: string, lastFour: string, signal?: AbortSignal): Promise<KioskMember[]>
  history(
    branchId: string,
    memberId: string,
    signal?: AbortSignal,
    adminVersion?: number,
  ): Promise<MemberHistory>
}

const INVALID_RESPONSE = '조회 응답 형식이 올바르지 않습니다.'
const CHANGE_KINDS: readonly string[] = [
  'registration',
  'extension',
  'pause',
  'pause_cancel',
  'pause_return',
  'compensation',
  'compensation_correction',
  'adjustment',
  'refund',
]

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function record(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) throw new Error(INVALID_RESPONSE)
  return value
}

function text(value: unknown, allowEmpty = false): string {
  if (typeof value !== 'string' || (!allowEmpty && !value.trim())) throw new Error(INVALID_RESPONSE)
  return value
}

function integer(value: unknown, minimum = 0): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum)
    throw new Error(INVALID_RESPONSE)
  return value
}

function localDate(value: unknown): string {
  const date = text(value)
  try {
    return addDays(date, 0)
  } catch {
    throw new Error(INVALID_RESPONSE)
  }
}

function nullableDate(value: unknown): string | null {
  if (value === null) return null
  return localDate(value)
}

function instant(value: unknown): string {
  const timestamp = text(value)
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(timestamp))
    throw new Error(INVALID_RESPONSE)
  localDate(timestamp.slice(0, 10))
  if (!Number.isFinite(Date.parse(timestamp))) throw new Error(INVALID_RESPONSE)
  return timestamp
}

function dateRange(start: unknown, end: unknown): { startDate: string; endDate: string } {
  const startDate = localDate(start)
  const endDate = localDate(end)
  if (startDate > endDate) throw new Error(INVALID_RESPONSE)
  return { startDate, endDate }
}

function membershipState(value: unknown): CurrentMembership['status'] {
  if (value === 'active' || value === 'refunded') return value
  throw new Error(INVALID_RESPONSE)
}

function records<T extends { id: string }>(value: unknown, parse: (entry: unknown) => T): T[] {
  if (!Array.isArray(value)) throw new Error(INVALID_RESPONSE)
  const entries: readonly unknown[] = value
  const parsed = entries.map(parse)
  if (new Set(parsed.map((entry) => entry.id)).size !== parsed.length)
    throw new Error(INVALID_RESPONSE)
  return parsed
}

/** 확정된 현재 기간과 실제 휴회 구간을 검증한다. 구매 날짜를 현재 일정으로 계산하지 않는다. */
function parseMembership(value: unknown): CurrentMembership | undefined {
  if (value === undefined || value === null) return undefined
  const membership = record(value)
  if (!Array.isArray(membership.pauses)) throw new Error(INVALID_RESPONSE)
  const pauses: readonly unknown[] = membership.pauses
  const period = dateRange(membership.startDate, membership.endDate)
  const terms =
    membership.terms === undefined ? undefined : parseMembershipContractTerms(membership.terms)
  const sessionsEndedOn =
    membership.sessionsEndedOn === undefined ? undefined : localDate(membership.sessionsEndedOn)
  if (
    sessionsEndedOn &&
    (sessionsEndedOn !== period.endDate ||
      terms?.type !== 'sessions' ||
      terms.remainingSessions !== 0)
  )
    throw new Error(INVALID_RESPONSE)
  return {
    id: text(membership.id),
    productName: membership.productName === null ? null : text(membership.productName),
    ...period,
    status: membershipState(membership.status),
    ...(membership.attendedWeekDays === undefined
      ? {}
      : { attendedWeekDays: integer(membership.attendedWeekDays) }),
    ...(terms ? { terms } : {}),
    ...(sessionsEndedOn ? { sessionsEndedOn } : {}),
    ...(membership.refundEndedOn === undefined
      ? {}
      : { refundEndedOn: localDate(membership.refundEndedOn) }),
    ...(membership.schedules === undefined
      ? {}
      : {
          schedules: records(membership.schedules, (value) => {
            const schedule = record(value)
            if (typeof schedule.isAdvance !== 'boolean') throw new Error(INVALID_RESPONSE)
            const dates = dateRange(schedule.startDate, schedule.endDate)
            const protectedEndDate = localDate(schedule.protectedEndDate)
            if (protectedEndDate < dates.startDate) throw new Error(INVALID_RESPONSE)
            return {
              id: text(schedule.id),
              productName: schedule.productName === null ? null : text(schedule.productName),
              durationMonths:
                schedule.durationMonths === null ? null : integer(schedule.durationMonths),
              ...dates,
              protectedEndDate,
              isAdvance: schedule.isAdvance,
              ...(schedule.canCorrectStart === true ? { canCorrectStart: true } : {}),
              ...(schedule.weeklyAttendanceDays === undefined
                ? {}
                : { weeklyAttendanceDays: integer(schedule.weeklyAttendanceDays) }),
            }
          }),
        }),
    pauses: pauses.map((pause) => {
      const interval = record(pause)
      return dateRange(interval.startDate, interval.endDate)
    }),
  }
}

/** 관리자·가상 조회 공통 회원 필드와 현재 기간의 외부 응답을 검증한다. */
export function parseMember(value: unknown, branchId: string): Member {
  const member = record(value)
  if (member.branchId !== branchId) throw new Error(INVALID_RESPONSE)
  const phone = text(member.phone)
  if (!/^\d{4,}$/.test(phone)) throw new Error(INVALID_RESPONSE)
  const stripes = integer(member.stripes)
  if (stripes > 4) throw new Error(INVALID_RESPONSE)
  return {
    ...parseSortFields(member),
    id: text(member.id),
    branchId,
    name: text(member.name),
    phone,
    belt: text(member.belt),
    stripes,
    note: text(member.note, true),
    membership: parseMembership(member.membership),
  }
}

function parseProduct(value: unknown): MembershipProduct {
  const product = record(value)
  if ('price' in product) throw new Error(INVALID_RESPONSE)
  return {
    id: text(product.id),
    name: text(product.name),
    durationMonths: integer(product.durationMonths, 1),
  }
}

/** D1 가상 조회의 환경·조회 시각·서버 한국 날짜와 선택 지점의 응답을 검증한다. */
function parseSnapshot(value: unknown, branchId: string): BranchPreviewData {
  const snapshot = record(value)
  if (snapshot.branchId !== branchId) throw new Error(INVALID_RESPONSE)
  const metadata = record(snapshot.metadata)
  if (metadata.source !== 'd1' || metadata.dataset !== 'synthetic-v1')
    throw new Error(INVALID_RESPONSE)
  const environment = metadata.environment
  if (environment !== 'development' && environment !== 'test') throw new Error(INVALID_RESPONSE)
  return {
    branchId,
    members: records(snapshot.members, (member) => parseMember(member, branchId)),
    products: records(snapshot.products, parseProduct),
    metadata: {
      source: 'd1',
      environment,
      dataset: 'synthetic-v1',
      loadedAt: instant(metadata.loadedAt),
      referenceDate: localDate(metadata.referenceDate),
      today: localDate(metadata.today),
    },
  }
}

function parseKioskMember(value: unknown): KioskMember {
  const member = record(value)
  return {
    id: text(member.id),
    displayName: text(member.displayName),
    membership: parseMembership(member.membership),
    today: localDate(member.today),
  }
}

function parsePeriod(value: unknown): MembershipPeriodHistory {
  const period = record(value)
  return {
    id: text(period.id),
    ...dateRange(period.startDate, period.endDate),
    status: membershipState(period.status),
    ...(period.type === 'sessions' ? { type: period.type } : {}),
  }
}

function parsePurchase(value: unknown): MembershipPurchaseHistory {
  const purchase = record(value)
  if ('amount' in purchase) throw new Error(INVALID_RESPONSE)
  const calculated = dateRange(purchase.calculatedStartDate, purchase.calculatedEndDate)
  const base = {
    id: text(purchase.id),
    periodId: text(purchase.periodId),
    productName: text(purchase.productName),
    calculatedStartDate: calculated.startDate,
    calculatedEndDate: calculated.endDate,
    salesTerms: text(purchase.salesTerms, true),
    purchasedAt: purchase.purchasedAt === null ? null : instant(purchase.purchasedAt),
  }
  if (purchase.durationMonths !== null)
    return { ...base, durationMonths: integer(purchase.durationMonths, 1) }
  const totalSessions = integer(purchase.totalSessions, 1)
  const initialRemainingSessions = integer(purchase.initialRemainingSessions, 0)
  const initialRemainingReason = text(purchase.initialRemainingReason, true)
  if (
    initialRemainingSessions > totalSessions ||
    (initialRemainingSessions !== totalSessions && !initialRemainingReason.trim())
  )
    throw new Error(INVALID_RESPONSE)
  return {
    ...base,
    durationMonths: null,
    totalSessions,
    initialRemainingSessions,
    initialRemainingReason,
  }
}

function paymentMethod(value: unknown): PaymentHistory['method'] {
  if (value === 'cash' || value === 'card' || value === 'bank_transfer' || value === 'other')
    return value
  throw new Error(INVALID_RESPONSE)
}

function parsePayment(value: unknown): PaymentHistory {
  const payment = record(value)
  if ('amount' in payment) throw new Error(INVALID_RESPONSE)
  return {
    id: text(payment.id),
    purchaseId: text(payment.purchaseId),
    method: paymentMethod(payment.method),
    paidAt: instant(payment.paidAt),
  }
}

function parseRefund(value: unknown): MembershipRefundHistory {
  const refund = record(value)
  const reservationPayment = refund.reservationPayment
  if (
    'amount' in refund ||
    (reservationPayment !== undefined &&
      reservationPayment !== 'collected' &&
      reservationPayment !== 'uncollected')
  )
    throw new Error(INVALID_RESPONSE)
  return {
    id: text(refund.id),
    periodId: text(refund.periodId),
    refundDate: localDate(refund.refundDate),
    ...(reservationPayment ? { reservationPayment } : {}),
    ...(refund.endedOn === null || refund.endedOn === undefined
      ? {}
      : { endedOn: localDate(refund.endedOn) }),
    reason: text(refund.reason),
  }
}

function pauseState(value: unknown): MembershipPauseHistory['status'] {
  if (value === 'registered' || value === 'cancelled' || value === 'returned') return value
  throw new Error(INVALID_RESPONSE)
}

function readScheduleChanges(value: unknown) {
  return records(value, (entry) => {
    const row = record(entry)
    const before = dateRange(row.beforeStartDate, row.beforeEndDate)
    const after = dateRange(row.afterStartDate, row.afterEndDate)
    return {
      id: text(row.id),
      productName: row.productName === null ? null : text(row.productName),
      beforeStartDate: before.startDate,
      beforeEndDate: before.endDate,
      afterStartDate: after.startDate,
      afterEndDate: after.endDate,
    }
  })
}

function parsePause(value: unknown): MembershipPauseHistory {
  const pause = record(value)
  const requested = dateRange(pause.requestedStartDate, pause.requestedEndDate)
  const actualStartDate = nullableDate(pause.actualStartDate)
  const actualEndDate = nullableDate(pause.actualEndDate)
  if ((actualStartDate === null) !== (actualEndDate === null)) throw new Error(INVALID_RESPONSE)
  if (actualStartDate && actualEndDate) dateRange(actualStartDate, actualEndDate)
  const grantedDays = integer(pause.grantedDays, 1)
  const recoveredDays = integer(pause.recoveredDays)
  if (recoveredDays > grantedDays) throw new Error(INVALID_RESPONSE)
  return {
    id: text(pause.id),
    periodId: text(pause.periodId),
    requestedStartDate: requested.startDate,
    requestedEndDate: requested.endDate,
    actualStartDate,
    actualEndDate,
    grantedDays,
    recoveredDays,
    reason: text(pause.reason, true),
    status: pauseState(pause.status),
    ...(pause.scheduledChanges === undefined
      ? {}
      : { scheduledChanges: readScheduleChanges(pause.scheduledChanges) }),
  }
}

function isChangeKind(value: unknown): value is MembershipChangeKind {
  return typeof value === 'string' && CHANGE_KINDS.includes(value)
}

function parseChange(value: unknown): MembershipChangeHistory {
  const change = record(value)
  if (!isChangeKind(change.kind)) throw new Error(INVALID_RESPONSE)
  const beforeStartDate = nullableDate(change.beforeStartDate)
  const beforeEndDate = nullableDate(change.beforeEndDate)
  if ((beforeStartDate === null) !== (beforeEndDate === null)) throw new Error(INVALID_RESPONSE)
  if (beforeStartDate && beforeEndDate) dateRange(beforeStartDate, beforeEndDate)
  const after = dateRange(change.afterStartDate, change.afterEndDate)
  return {
    id: text(change.id),
    periodId: text(change.periodId),
    kind: change.kind,
    beforeStartDate,
    beforeEndDate,
    afterStartDate: after.startDate,
    afterEndDate: after.endDate,
    reason: text(change.reason, true),
    createdAt: instant(change.createdAt),
    ...(change.scheduledChanges === undefined
      ? {}
      : { scheduledChanges: readScheduleChanges(change.scheduledChanges) }),
  }
}

/** 회원 소유와 응답 범위를 확인하고 현재 기간과 각 업무 이력을 분리하여 검증한다. */
export function parseHistory(value: unknown, branchId: string, memberId: string): MemberHistory {
  const history = record(value)
  if (history.branchId !== branchId || history.memberId !== memberId)
    throw new Error(INVALID_RESPONSE)
  if (['pagination', 'page', 'pageSize', 'hasMore'].some((key) => key in history))
    throw new Error(INVALID_RESPONSE)
  return {
    branchId,
    memberId,
    periods: records(history.periods, parsePeriod),
    purchases: records(history.purchases, parsePurchase),
    payments: records(history.payments, parsePayment),
    refunds: records(history.refunds, parseRefund),
    pauses: records(history.pauses, parsePause),
    changes: records(history.changes, parseChange),
  }
}

async function request(path: string, options?: RequestInit): Promise<unknown> {
  const headers = new Headers(options?.headers)
  headers.set('X-Bjj-Request', '1')
  const { response, body } = await requestApi(path, {
    ...options,
    headers,
    cache: 'no-store',
    credentials: 'same-origin',
  })
  if (!response.ok) {
    const mediaType = response.headers.get('Content-Type')?.split(';')[0].trim()
    if (response.status === 409 && mediaType === 'application/json') {
      const failure = body
      if (isRecord(failure) && failure.code === 'ADMIN_ACCESS_CHANGED')
        throw new AdminAuthError('ADMIN_ACCESS_CHANGED', '관리자 권한을 다시 확인합니다.', 409)
    }
    throw new AdminAuthError('MEMBER_QUERY_FAILED', '데이터 조회에 실패했습니다.', response.status)
  }
  return body
}
const branchPath = (branchId: string) => `/api/preview/branches/${encodeURIComponent(branchId)}`

function queryHeaders(adminVersion?: number): Record<string, string> {
  if (adminVersion === undefined) return {}
  integer(adminVersion, 1)
  return { 'X-Bjj-Admin-Version': String(adminVersion) }
}

/** 로컬 개발·테스트 D1의 읽기 전용 가상 조회다. 운영 인증이나 업무 저장을 대신하지 않는다. */
export const memberRepository: MemberRepository = {
  async snapshot(branchId, signal, adminVersion) {
    return parseSnapshot(
      await request(branchPath(branchId), { signal, headers: queryHeaders(adminVersion) }),
      branchId,
    )
  },
  async list(branchId, signal, adminVersion) {
    return (await this.snapshot(branchId, signal, adminVersion)).members
  },
  async findById(branchId, id, signal, adminVersion) {
    return (await this.list(branchId, signal, adminVersion)).find((member) => member.id === id)
  },
  async lookupForKiosk(branchId, lastFour, signal) {
    if (!/^\d{4}$/.test(lastFour)) throw new Error('번호 뒤 4자리를 입력해주세요.')
    return records(
      await request(`${branchPath(branchId)}/kiosk`, {
        signal,
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ lastFour }),
      }),
      parseKioskMember,
    )
  },
  async history(branchId, memberId, signal, adminVersion) {
    return parseHistory(
      await request(`${branchPath(branchId)}/members/${encodeURIComponent(memberId)}/history`, {
        signal,
        headers: {
          ...queryHeaders(adminVersion),
          [PRODUCT_TERMS_HEADER]: '1',
          [UNKNOWN_PURCHASE_DATE_HEADER]: '1',
        },
      }),
      branchId,
      memberId,
    )
  },
}
