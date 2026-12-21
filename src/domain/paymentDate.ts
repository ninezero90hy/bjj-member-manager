import { addDays } from './membership.ts'

export const PAYMENT_REFUND_DATE_MESSAGE = '결제일과 환불일을 다시 확인해주세요.'

export function parsePaymentDateCorrection(input: unknown) {
  if (
    input === null ||
    typeof input !== 'object' ||
    Object.keys(input).some((key) => !['date', 'sequence', 'reason'].includes(key)) ||
    !('date' in input) ||
    typeof input.date !== 'string' ||
    !('sequence' in input) ||
    typeof input.sequence !== 'number' ||
    !Number.isSafeInteger(input.sequence) ||
    input.sequence < 0 ||
    !('reason' in input) ||
    typeof input.reason !== 'string' ||
    input.reason.length > 2_000 ||
    input.reason.includes('\0') ||
    !input.reason.trim()
  )
    throw new RangeError('실제 결제일과 사유를 확인해주세요.')
  return { date: addDays(input.date, 0), sequence: input.sequence, reason: input.reason.trim() }
}
