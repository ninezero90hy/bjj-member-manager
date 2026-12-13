import { parseMemberVersion } from './memberChanges.ts'

export type PurchaseCancellation = {
  memberVersion: number
  periodVersion: number
  reason: string
  paymentNotReceived: boolean
}

const cancellationBlocks = [
  'PREVIOUS_MEMBERSHIP',
  'MONTH_EXTENSION',
  'SESSION_EXTENSION',
  'ATTENDANCE_EXISTS',
  'LATER_PURCHASE',
  'PAUSE_EXISTS',
  'COMPENSATION_EXISTS',
  'PERIOD_ADJUSTMENT_EXISTS',
  'SESSION_ADJUSTMENT_EXISTS',
  'REFUND_EXISTS',
  'HISTORICAL_PURCHASE',
  'UNVERIFIABLE_PURCHASE',
  'ALREADY_CANCELLED',
] as const

export type PurchaseCancellationBlock = (typeof cancellationBlocks)[number]

export function isPurchaseCancellationBlock(value: unknown): value is PurchaseCancellationBlock {
  return cancellationBlocks.some((code) => code === value)
}

export type PurchaseCancellationEligibility =
  | { status: 'eligible'; hasPayment: boolean }
  | {
      status: 'blocked'
      code: PurchaseCancellationBlock
      detail?: { label: string; value: string }
    }

export const MAX_PURCHASE_CANCELLATION_REASON_LENGTH = 2_000

/** 사유와 조회 시점의 버전, 관리자가 확인한 수납 여부만 저장 요청에 받는다. */
export function parsePurchaseCancellation(value: unknown): PurchaseCancellation {
  if (
    typeof value !== 'object' ||
    value === null ||
    Array.isArray(value) ||
    Object.keys(value).some(
      (key) => !['memberVersion', 'periodVersion', 'reason', 'paymentNotReceived'].includes(key),
    ) ||
    !('memberVersion' in value) ||
    !('periodVersion' in value) ||
    !('reason' in value) ||
    typeof value.reason !== 'string' ||
    !value.reason.trim() ||
    value.reason.length > MAX_PURCHASE_CANCELLATION_REASON_LENGTH ||
    value.reason.includes('\0') ||
    !('paymentNotReceived' in value) ||
    typeof value.paymentNotReceived !== 'boolean'
  )
    throw new RangeError('구매 기록 취소 사유와 확인 내용을 확인해주세요.')
  return {
    memberVersion: parseMemberVersion(value.memberVersion),
    periodVersion: parseMemberVersion(value.periodVersion),
    reason: value.reason.trim(),
    paymentNotReceived: value.paymentNotReceived,
  }
}
