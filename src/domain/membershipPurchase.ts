import { addDays, calculateMembershipEndDate } from './membership.ts'
import { parseMemberVersion } from './memberChanges.ts'

export const MEMBERSHIP_CONTRACT_NOTICE =
  '회원권 이용기간은 시작일을 포함하여 달력상의 개월 수로 계산합니다. 시작일에서 약정 개월 수가 지난 달에 같은 일자가 있으면 그 전날까지, 해당 일자가 없으면 그 달의 마지막 날까지 이용할 수 있습니다. 매월 1일 시작하는 회원권은 약정 기간의 마지막 이용 월 말일까지 이용할 수 있습니다. 종료일은 마지막 이용 가능일이며, 시설 운영시간 내 이용할 수 있습니다. 종료일이 토요일 또는 공휴일이라는 이유만으로 이용기간이 자동 연장되지는 않습니다. 휴회 및 시설 휴관에 따른 기간 조정은 별도 규정에 따릅니다.'
export const PAYMENT_METHODS = ['cash', 'card', 'bank_transfer', 'other'] as const
export const SESSION_MEMBERSHIP_CONTRACT_NOTICE =
  '횟수권은 시작일과 종료일을 포함한 약정 기간에 사용할 수 있습니다. 출석할 때 남은 횟수가 1회 줄며 약정 기간이 끝나거나 남은 횟수가 없으면 출석할 수 없습니다.'

export type SessionPurchaseInput = {
  startDate: string
  endDate: string
  initialRemainingSessions?: number
  initialRemainingReason?: string
}
export const RESERVED_SESSION_MONTHS_MAX = 12
export type SessionReservationTerm =
  | { mode: 'days'; value: number }
  | { mode: 'months'; value: number }
  | { mode: 'fixed'; endDate: string }

export function parseSessionReservationTerm(value: unknown): SessionReservationTerm {
  if (!value || typeof value !== 'object' || !('mode' in value) || Object.keys(value).length !== 2)
    throw new RangeError('예약 이용기간 설정을 확인해주세요.')
  if (value.mode === 'fixed' && 'endDate' in value && typeof value.endDate === 'string')
    return { mode: 'fixed', endDate: addDays(value.endDate, 0) }
  if (
    (value.mode === 'days' || value.mode === 'months') &&
    'value' in value &&
    typeof value.value === 'number' &&
    Number.isSafeInteger(value.value) &&
    value.value >= 1 &&
    (value.mode === 'days' || value.value <= RESERVED_SESSION_MONTHS_MAX)
  )
    return { mode: value.mode, value: value.value }
  throw new RangeError('예약 이용기간 설정을 확인해주세요.')
}

/** 이전 기간의 포함 종료일 다음 날부터 구매 시 약정한 조건을 적용한다. */
export function planSessionReservation(currentEndDate: string, term: SessionReservationTerm) {
  const startDate = addDays(currentEndDate, 1)
  if (term.mode === 'fixed') {
    if (term.endDate < startDate)
      throw new RangeError('마지막 이용일은 예상 시작일보다 앞설 수 없습니다.')
    return { startDate, endDate: term.endDate }
  }
  const endDate =
    term.mode === 'days'
      ? addDays(startDate, term.value - 1)
      : calculateMembershipEndDate(startDate, term.value)
  return { startDate, endDate }
}

export type PurchaseInput = {
  productId: string
  productVersion: number
  memberVersion: number
  periodId: string | null
  periodVersion: number | null
  method: (typeof PAYMENT_METHODS)[number]
  note: string
  expectedToday: string
  termsConfirmed: true
  reserveNext?: true
  startDate?: string
  endDate?: string
  endDateReason?: string
  actualPaidDate?: string
  sessionPurchase?: SessionPurchaseInput
  sessionReservation?: SessionReservationTerm
}
export const PURCHASE_START_OVERLAP_CODE = 'MEMBERSHIP_PURCHASE_START_OVERLAP'
const MAX_PURCHASE_NOTE = 2_000
const PURCHASE_FIELDS = [
  'productId',
  'productVersion',
  'memberVersion',
  'periodId',
  'periodVersion',
  'method',
  'note',
  'expectedToday',
  'termsConfirmed',
  'reserveNext',
  'startDate',
  'endDate',
  'endDateReason',
  'actualPaidDate',
  'sessionPurchase',
  'sessionReservation',
]

function parseSessionPurchase(value: unknown): SessionPurchaseInput {
  if (
    value === null ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).some(
      (key) =>
        !['startDate', 'endDate', 'initialRemainingSessions', 'initialRemainingReason'].includes(
          key,
        ),
    ) ||
    !('startDate' in value) ||
    typeof value.startDate !== 'string' ||
    !('endDate' in value) ||
    typeof value.endDate !== 'string'
  )
    throw new RangeError('횟수권 이용기간을 확인해주세요.')
  const startDate = addDays(value.startDate, 0)
  const endDate = addDays(value.endDate, 0)
  if (startDate > endDate) throw new RangeError('횟수권 이용기간 순서를 확인해주세요.')
  const result: SessionPurchaseInput = { startDate, endDate }
  if ('initialRemainingSessions' in value) {
    const initial = value.initialRemainingSessions
    if (typeof initial !== 'number' || !Number.isSafeInteger(initial) || initial < 0)
      throw new RangeError('초기 남은 횟수를 확인해주세요.')
    result.initialRemainingSessions = initial
  }
  if ('initialRemainingReason' in value) {
    const reason = value.initialRemainingReason
    if (typeof reason !== 'string' || reason.length > MAX_PURCHASE_NOTE || reason.includes('\0'))
      throw new RangeError('초기 남은 횟수 사유를 확인해주세요.')
    result.initialRemainingReason = reason.trim()
  }
  return result
}

/** 구매 시 확인한 버전·결제 조건만 받아 계산된 종료일이나 임의 역할을 신뢰하지 않는다. */
export function parsePurchaseInput(value: unknown): PurchaseInput {
  if (
    value === null ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).some((key) => !PURCHASE_FIELDS.includes(key)) ||
    !('productId' in value) ||
    typeof value.productId !== 'string' ||
    !/^[A-Za-z0-9_-]{1,100}$/.test(value.productId) ||
    !('periodId' in value) ||
    (value.periodId !== null &&
      (typeof value.periodId !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(value.periodId))) ||
    !('periodVersion' in value) ||
    !('productVersion' in value) ||
    !('memberVersion' in value) ||
    !('method' in value) ||
    !('note' in value) ||
    typeof value.note !== 'string' ||
    value.note.length > MAX_PURCHASE_NOTE ||
    value.note.includes('\0') ||
    !('expectedToday' in value) ||
    typeof value.expectedToday !== 'string' ||
    !('termsConfirmed' in value) ||
    value.termsConfirmed !== true ||
    ('reserveNext' in value &&
      (value.reserveNext !== true ||
        'startDate' in value ||
        'endDate' in value ||
        'sessionPurchase' in value)) ||
    ('sessionReservation' in value && !('reserveNext' in value))
  )
    throw new RangeError('구매 상품·버전·결제·계약 확인 입력을 확인해주세요.')
  const method = PAYMENT_METHODS.find((candidate) => candidate === value.method)
  if (!method || (value.periodId === null) !== (value.periodVersion === null))
    throw new RangeError('구매 입력을 확인해주세요.')
  if ('startDate' in value && (typeof value.startDate !== 'string' || 'sessionPurchase' in value))
    throw new RangeError('구매 시작일을 확인해 주세요.')
  const actualPaidDate = 'actualPaidDate' in value ? value.actualPaidDate : undefined
  const endDate = 'endDate' in value ? value.endDate : undefined
  const endDateReason = 'endDateReason' in value ? value.endDateReason : undefined
  if (actualPaidDate !== undefined && typeof actualPaidDate !== 'string')
    throw new RangeError('실제 결제일을 확인해주세요.')
  if (
    (endDate !== undefined && (typeof endDate !== 'string' || 'sessionPurchase' in value)) ||
    (endDateReason !== undefined &&
      (typeof endDateReason !== 'string' ||
        endDateReason.length > MAX_PURCHASE_NOTE ||
        endDateReason.includes('\0') ||
        endDate === undefined))
  )
    throw new RangeError('마지막 이용일과 변경 사유를 확인해주세요.')
  return {
    productId: value.productId,
    productVersion: parseMemberVersion(value.productVersion),
    memberVersion: parseMemberVersion(value.memberVersion),
    periodId: value.periodId,
    periodVersion: value.periodVersion === null ? null : parseMemberVersion(value.periodVersion),
    method,
    note: value.note.trim(),
    expectedToday: addDays(value.expectedToday, 0),
    termsConfirmed: true,
    ...('reserveNext' in value ? { reserveNext: true } : {}),
    ...(actualPaidDate === undefined ? {} : { actualPaidDate: addDays(actualPaidDate, 0) }),
    ...(endDate === undefined ? {} : { endDate: addDays(endDate, 0) }),
    ...(endDateReason === undefined ? {} : { endDateReason: endDateReason.trim() }),
    ...('startDate' in value && typeof value.startDate === 'string'
      ? { startDate: addDays(value.startDate, 0) }
      : {}),
    ...('sessionReservation' in value
      ? { sessionReservation: parseSessionReservationTerm(value.sessionReservation) }
      : {}),
    ...('sessionPurchase' in value
      ? { sessionPurchase: parseSessionPurchase(value.sessionPurchase) }
      : {}),
  }
}

/** 판매 당시 개월·계약 적용 조건·별도 혜택을 기존 이력 조회 형식으로 고정한다. */
export function createPurchaseSalesTerms(product: {
  durationMonths: number
  salesTerms: string
  reserved?: boolean
}): string {
  return JSON.stringify({
    version: 'calendar-months-v1',
    ...(product.reserved ? { reserved: true } : {}),
    durationUnit: 'month',
    durationMonths: product.durationMonths,
    startDayIncluded: true,
    endDayIncluded: true,
    weekendHolidayAutoExtension: false,
    minimumDaysGuaranteed: false,
    calendarRule: 'whole-month-anniversary-or-month-end-v1',
    salesTerms: product.salesTerms,
    description: `${MEMBERSHIP_CONTRACT_NOTICE} 별도 약정 혜택: ${product.salesTerms || '없음'}`,
    contractNotice: MEMBERSHIP_CONTRACT_NOTICE,
    termsConfirmed: true,
  })
}

/** 횟수권 구매가 확정한 날짜 기준과 약정 혜택을 이력 설명으로 보존한다. */
export function createSessionPurchaseSalesTerms(
  salesTerms: string,
  reservationTerm?: SessionReservationTerm,
): string {
  return JSON.stringify({
    version: 'calendar-sessions-v1',
    ...(reservationTerm ? { reservationTerm } : {}),
    durationUnit: 'session',
    weekendHolidayAutoExtension: false,
    minimumDaysGuaranteed: false,
    startDayIncluded: true,
    endDayIncluded: true,
    salesTerms,
    description: `${SESSION_MEMBERSHIP_CONTRACT_NOTICE} 별도 약정 혜택: ${salesTerms || '없음'}`,
    contractNotice: SESSION_MEMBERSHIP_CONTRACT_NOTICE,
    termsConfirmed: true,
  })
}
