import { parseMemberVersion } from './memberChanges.ts'
import { addDays } from './membership.ts'
export type MembershipPauseInput = {
  memberVersion: number
  periodId: string
  periodVersion: number
  startDate: string
  endDate: string
  expectedToday: string
  reason: string
}
const MAX_PAUSE_REASON = 2_000
/** 날짜·현재 버전·선택 사유만 받아 서버가 휴회 자격과 전체 보상 일수를 계산하도록 한다. */
export function parseMembershipPause(value: unknown): MembershipPauseInput {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).some(
      (key) =>
        ![
          'memberVersion',
          'periodId',
          'periodVersion',
          'startDate',
          'endDate',
          'expectedToday',
          'reason',
        ].includes(key),
    ) ||
    !('memberVersion' in value) ||
    !('periodVersion' in value) ||
    !('periodId' in value) ||
    typeof value.periodId !== 'string' ||
    !/^[A-Za-z0-9_-]{1,100}$/.test(value.periodId) ||
    !('startDate' in value) ||
    typeof value.startDate !== 'string' ||
    !('endDate' in value) ||
    typeof value.endDate !== 'string' ||
    !('expectedToday' in value) ||
    typeof value.expectedToday !== 'string' ||
    ('reason' in value &&
      (typeof value.reason !== 'string' ||
        value.reason.length > MAX_PAUSE_REASON ||
        value.reason.includes('\0')))
  )
    throw new RangeError('휴회 날짜·사유·현재 기간 버전을 확인해주세요.')
  const startDate = addDays(value.startDate, 0)
  const endDate = addDays(value.endDate, 0)
  if (startDate > endDate) throw new RangeError('휴회 날짜 순서를 확인해주세요.')
  return {
    memberVersion: parseMemberVersion(value.memberVersion),
    periodId: value.periodId,
    periodVersion: parseMemberVersion(value.periodVersion),
    startDate,
    endDate,
    expectedToday: addDays(value.expectedToday, 0),
    reason: 'reason' in value && typeof value.reason === 'string' ? value.reason.trim() : '',
  }
}
