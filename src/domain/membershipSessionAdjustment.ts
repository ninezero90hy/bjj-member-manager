import { parseMemberVersion } from './memberChanges.ts'

export type MembershipSessionAdjustment = {
  memberVersion: number
  periodId: string
  periodVersion: number
  remainingSessions: number
  reason: string
}
export const MAX_SESSION_ADJUSTMENT_REASON = 2_000

/** 잔여 변경은 0부터 확인 가능한 계약 상한까지의 정수만 허용한다. */
export function isValidRemainingSessionCount(
  value: unknown,
  totalSessions = Number.MAX_SAFE_INTEGER,
): value is number {
  return (
    typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= totalSessions
  )
}

/** 관리자에게 현재 기간의 버전·남은 횟수·필수 사유만 받는다. */
export function parseMembershipSessionAdjustment(value: unknown): MembershipSessionAdjustment {
  if (
    value === null ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).some(
      (key) =>
        !['memberVersion', 'periodId', 'periodVersion', 'remainingSessions', 'reason'].includes(
          key,
        ),
    ) ||
    !('memberVersion' in value) ||
    !('periodVersion' in value) ||
    !('periodId' in value) ||
    typeof value.periodId !== 'string' ||
    !/^[A-Za-z0-9_-]{1,100}$/.test(value.periodId) ||
    !('remainingSessions' in value) ||
    !isValidRemainingSessionCount(value.remainingSessions) ||
    !('reason' in value) ||
    typeof value.reason !== 'string' ||
    !value.reason.trim() ||
    value.reason.length > MAX_SESSION_ADJUSTMENT_REASON ||
    value.reason.includes('\0')
  )
    throw new RangeError('남은 횟수·현재 기간·버전과 필수 사유를 확인해주세요.')
  return {
    memberVersion: parseMemberVersion(value.memberVersion),
    periodId: value.periodId,
    periodVersion: parseMemberVersion(value.periodVersion),
    remainingSessions: value.remainingSessions,
    reason: value.reason.trim(),
  }
}
