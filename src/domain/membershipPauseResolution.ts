import { parseMemberVersion } from './memberChanges.ts'
import { addDays } from './membership.ts'
export type MembershipPauseResolutionInput = {
  memberVersion: number
  periodId: string
  periodVersion: number
  expectedToday: string
  reason: string
}
const MAX_RESOLUTION_REASON = 2_000
/** 버전·확인한 한국 날짜·선택 사유만 받으며 복귀일·회수일수는 서버가 정한다. */
export function parseMembershipPauseResolution(value: unknown): MembershipPauseResolutionInput {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).some(
      (key) =>
        !['memberVersion', 'periodId', 'periodVersion', 'expectedToday', 'reason'].includes(key),
    ) ||
    !('memberVersion' in value) ||
    !('periodVersion' in value) ||
    !('periodId' in value) ||
    typeof value.periodId !== 'string' ||
    !/^[A-Za-z0-9_-]{1,100}$/.test(value.periodId) ||
    !('expectedToday' in value) ||
    typeof value.expectedToday !== 'string' ||
    ('reason' in value &&
      (typeof value.reason !== 'string' ||
        value.reason.length > MAX_RESOLUTION_REASON ||
        value.reason.includes('\0')))
  )
    throw new RangeError('휴회 해결 입력을 확인해주세요.')
  return {
    memberVersion: parseMemberVersion(value.memberVersion),
    periodId: value.periodId,
    periodVersion: parseMemberVersion(value.periodVersion),
    expectedToday: addDays(value.expectedToday, 0),
    reason: 'reason' in value && typeof value.reason === 'string' ? value.reason.trim() : '',
  }
}
