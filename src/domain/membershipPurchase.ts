import { addDays } from './membership.ts'
import { parseMemberVersion } from './memberChanges.ts'

export const MEMBERSHIP_CONTRACT_NOTICE =
  '회원권 이용기간은 시작일을 포함하여 달력상의 개월 수로 계산합니다. 시작일에서 약정 개월 수가 지난 달에 같은 일자가 있으면 그 전날까지, 해당 일자가 없으면 그 달의 마지막 날까지 이용할 수 있습니다. 매월 1일 시작하는 회원권은 약정 기간의 마지막 이용 월 말일까지 이용할 수 있습니다. 종료일은 마지막 이용 가능일이며, 시설 운영시간 내 이용할 수 있습니다. 종료일이 토요일 또는 공휴일이라는 이유만으로 이용기간이 자동 연장되지는 않습니다. 휴회 및 시설 휴관에 따른 기간 조정은 별도 규정에 따릅니다.'
export const PAYMENT_METHODS = ['cash', 'card', 'bank_transfer', 'other'] as const
export type PurchaseInput = {
  productId: string
  productVersion: number
  memberVersion: number
  periodId: string | null
  periodVersion: number | null
  amount: number
  method: (typeof PAYMENT_METHODS)[number]
  note: string
  expectedToday: string
  termsConfirmed: true
}
const MAX_PURCHASE_NOTE = 2_000
const PURCHASE_FIELDS = [
  'productId',
  'productVersion',
  'memberVersion',
  'periodId',
  'periodVersion',
  'amount',
  'method',
  'note',
  'expectedToday',
  'termsConfirmed',
]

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
    !('amount' in value) ||
    typeof value.amount !== 'number' ||
    !Number.isSafeInteger(value.amount) ||
    value.amount < 0 ||
    !('method' in value) ||
    !('note' in value) ||
    typeof value.note !== 'string' ||
    value.note.length > MAX_PURCHASE_NOTE ||
    value.note.includes('\0') ||
    !('expectedToday' in value) ||
    typeof value.expectedToday !== 'string' ||
    !('termsConfirmed' in value) ||
    value.termsConfirmed !== true
  )
    throw new RangeError('구매 상품·버전·결제·계약 확인 입력을 확인해주세요.')
  const method = PAYMENT_METHODS.find((candidate) => candidate === value.method)
  if (!method || (value.periodId === null) !== (value.periodVersion === null))
    throw new RangeError('구매 입력을 확인해주세요.')
  return {
    productId: value.productId,
    productVersion: parseMemberVersion(value.productVersion),
    memberVersion: parseMemberVersion(value.memberVersion),
    periodId: value.periodId,
    periodVersion: value.periodVersion === null ? null : parseMemberVersion(value.periodVersion),
    amount: value.amount,
    method,
    note: value.note.trim(),
    expectedToday: addDays(value.expectedToday, 0),
    termsConfirmed: true,
  }
}

/** 판매 당시 개월·기본 금액·계약 적용 조건·별도 혜택을 기존 이력 조회 형식으로 고정한다. */
export function createPurchaseSalesTerms(product: {
  durationMonths: number
  price: number
  salesTerms: string
}): string {
  return JSON.stringify({
    version: 'calendar-months-v1',
    durationUnit: 'month',
    durationMonths: product.durationMonths,
    priceKrw: product.price,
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
