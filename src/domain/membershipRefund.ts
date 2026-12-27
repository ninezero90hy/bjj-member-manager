import { parseMemberVersion } from './memberChanges.ts'
import { addDays } from './membership.ts'
export type MembershipRefund = {
  memberVersion: number
  periodId: string
  periodVersion: number
  refundDate: string
  reason: string
}
const MAX_REFUND_REASON = 2_000
/** 환불일·필수 사유만 받아 임의 상태 변경·부분 구매 취소 입력을 거절한다. */
export function parseMembershipRefund(value: unknown): MembershipRefund {
  if (
    value === null ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).some(
      (key) =>
        !['memberVersion', 'periodId', 'periodVersion', 'refundDate', 'reason'].includes(key),
    ) ||
    !('memberVersion' in value) ||
    !('periodVersion' in value) ||
    !('periodId' in value) ||
    typeof value.periodId !== 'string' ||
    !/^[A-Za-z0-9_-]{1,100}$/.test(value.periodId) ||
    !('refundDate' in value) ||
    typeof value.refundDate !== 'string' ||
    !('reason' in value) ||
    typeof value.reason !== 'string' ||
    !value.reason.trim() ||
    value.reason.length > MAX_REFUND_REASON ||
    value.reason.includes('\0')
  )
    throw new RangeError('환불일·필수 사유·현재 기간 버전을 확인해주세요.')
  return {
    memberVersion: parseMemberVersion(value.memberVersion),
    periodId: value.periodId,
    periodVersion: parseMemberVersion(value.periodVersion),
    refundDate: addDays(value.refundDate, 0),
    reason: value.reason.trim(),
  }
}

export type ReservedMembershipRefund = MembershipRefund & { uncollected: boolean }

export function parseReservedMembershipRefund(value: unknown): ReservedMembershipRefund {
  if (
    value === null ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    !('uncollected' in value) ||
    typeof value.uncollected !== 'boolean'
  )
    throw new RangeError('예약 회원권 수납 여부를 확인해주세요.')
  const { uncollected, ...refund } = value
  return { ...parseMembershipRefund(refund), uncollected }
}
