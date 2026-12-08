import type { MembershipContractTerms } from './types.ts'

export const WEEKLY_ATTENDANCE_DAYS = [1, 2, 3, 4, 5, 6, 7] as const
export const UNLIMITED_WEEKLY_ATTENDANCE_DAYS = WEEKLY_ATTENDANCE_DAYS[6]

/** 계약에 복사할 유형별 상품 조건이다. */
export type MembershipProductTerms =
  | { type: 'months'; durationMonths: number; weeklyAttendanceDays: number }
  | { type: 'sessions'; totalSessions: number }

function isPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1
}

/** 입력된 상품 조건이 해당 유형의 필드와 범위를 따르는지 확인한다. */
export function parseMembershipProductTerms(value: unknown): MembershipProductTerms {
  if (value === null || typeof value !== 'object' || Array.isArray(value) || !('type' in value))
    throw new RangeError('상품 유형과 이용 조건을 확인해주세요.')
  if (value.type === 'months') {
    if (
      !('durationMonths' in value) ||
      !isPositiveInteger(value.durationMonths) ||
      !('weeklyAttendanceDays' in value) ||
      !isPositiveInteger(value.weeklyAttendanceDays) ||
      value.weeklyAttendanceDays > UNLIMITED_WEEKLY_ATTENDANCE_DAYS ||
      'totalSessions' in value
    )
      throw new RangeError('개월 수와 주 출석 가능일을 확인해주세요.')
    return {
      type: 'months',
      durationMonths: value.durationMonths,
      weeklyAttendanceDays: value.weeklyAttendanceDays,
    }
  }
  if (value.type === 'sessions') {
    if (
      !('totalSessions' in value) ||
      !isPositiveInteger(value.totalSessions) ||
      'durationMonths' in value ||
      'weeklyAttendanceDays' in value
    )
      throw new RangeError('횟수권의 총 횟수를 확인해주세요.')
    return { type: 'sessions', totalSessions: value.totalSessions }
  }
  throw new RangeError('상품 유형을 확인해주세요.')
}

/** 현재 기간의 약정과 잔여를 검증하여 0회와 누락을 구분한다. */
export function parseMembershipContractTerms(value: unknown): MembershipContractTerms {
  if (value === null || typeof value !== 'object' || !('type' in value))
    throw new RangeError('이용 약정을 확인해주세요.')
  if (
    value.type === 'months' &&
    'weeklyAttendanceDays' in value &&
    isPositiveInteger(value.weeklyAttendanceDays) &&
    value.weeklyAttendanceDays <= UNLIMITED_WEEKLY_ATTENDANCE_DAYS
  )
    return { type: 'months', weeklyAttendanceDays: value.weeklyAttendanceDays }
  if (
    value.type === 'sessions' &&
    'totalSessions' in value &&
    isPositiveInteger(value.totalSessions) &&
    'remainingSessions' in value &&
    typeof value.remainingSessions === 'number' &&
    Number.isSafeInteger(value.remainingSessions) &&
    value.remainingSessions >= 0 &&
    value.remainingSessions <= value.totalSessions
  )
    return {
      type: 'sessions',
      totalSessions: value.totalSessions,
      remainingSessions: value.remainingSessions,
    }
  throw new RangeError('이용 약정을 확인해주세요.')
}
