import { parseMemberVersion } from './memberChanges.ts'
export type MembershipCompensation = {
  memberVersion: number
  periodId: string
  periodVersion: number
  days: number
  reason: string
}
const MAX_COMPENSATION_REASON = 2_000
/** 보상 일수·필수 사유와 최신 버전만 받아 임의의 시작일·종료일을 거절한다. */
export function parseMembershipCompensation(value: unknown): MembershipCompensation {
  if (
    value === null ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).some(
      (key) => !['memberVersion', 'periodId', 'periodVersion', 'days', 'reason'].includes(key),
    ) ||
    !('days' in value) ||
    typeof value.days !== 'number' ||
    !Number.isSafeInteger(value.days) ||
    value.days < 1 ||
    !('memberVersion' in value) ||
    !('periodVersion' in value) ||
    !('periodId' in value) ||
    typeof value.periodId !== 'string' ||
    !/^[A-Za-z0-9_-]{1,100}$/.test(value.periodId) ||
    !('reason' in value) ||
    typeof value.reason !== 'string' ||
    !value.reason.trim() ||
    value.reason.length > MAX_COMPENSATION_REASON ||
    value.reason.includes('\0')
  )
    throw new RangeError('보상 일수·현재 기간·버전·필수 사유를 확인해주세요.')
  return {
    memberVersion: parseMemberVersion(value.memberVersion),
    periodId: value.periodId,
    periodVersion: parseMemberVersion(value.periodVersion),
    days: value.days,
    reason: value.reason.trim(),
  }
}
