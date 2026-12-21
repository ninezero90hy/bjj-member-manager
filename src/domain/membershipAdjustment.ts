import {
  addDays,
  calculateMembershipEndDate,
  daysUntil,
  nextMembershipPurchaseStart,
} from './membership.ts'
import { parseMemberVersion } from './memberChanges.ts'
export type MembershipAdjustment = {
  memberVersion: number
  periodId: string
  periodVersion: number
  scheduleId?: string
  startDate?: string
  expectedPending?: true
  endDate: string
  reason: string
}
const MAX_ADJUSTMENT_REASON = 2_000

/** 현재 관리 기간을 직접 조정할 날짜와 필수 사유를 검증하며 환불 상태 해제 입력은 받지 않는다. */
export function parseMembershipAdjustment(value: unknown): MembershipAdjustment {
  if (
    value === null ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).some(
      (key) =>
        ![
          'memberVersion',
          'periodId',
          'periodVersion',
          'scheduleId',
          'startDate',
          'expectedPending',
          'endDate',
          'reason',
        ].includes(key),
    ) ||
    !('memberVersion' in value) ||
    !('periodVersion' in value) ||
    !('periodId' in value) ||
    typeof value.periodId !== 'string' ||
    !/^[A-Za-z0-9_-]{1,100}$/.test(value.periodId) ||
    ('scheduleId' in value &&
      (typeof value.scheduleId !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(value.scheduleId))) ||
    ('startDate' in value && typeof value.startDate !== 'string') ||
    ('expectedPending' in value && value.expectedPending !== true) ||
    !('endDate' in value) ||
    typeof value.endDate !== 'string' ||
    !('reason' in value) ||
    typeof value.reason !== 'string' ||
    !value.reason.trim() ||
    value.reason.length > MAX_ADJUSTMENT_REASON ||
    value.reason.includes('\0')
  )
    throw new RangeError('기간 조정 날짜·버전·필수 사유를 확인해주세요.')
  const startDate =
    'startDate' in value && typeof value.startDate === 'string'
      ? addDays(value.startDate, 0)
      : undefined
  const endDate = addDays(value.endDate, 0)
  if (startDate && startDate > endDate)
    throw new RangeError('시작일은 마지막 이용일 이후일 수 없습니다.')
  return {
    memberVersion: parseMemberVersion(value.memberVersion),
    periodVersion: parseMemberVersion(value.periodVersion),
    periodId: value.periodId,
    ...('scheduleId' in value && typeof value.scheduleId === 'string'
      ? { scheduleId: value.scheduleId }
      : {}),
    ...(startDate ? { startDate } : {}),
    ...('expectedPending' in value ? { expectedPending: true } : {}),
    endDate,
    reason: value.reason.trim(),
  }
}

export type AdjustmentDateField = 'startDate' | 'endDate'

type ScheduleDates = { id: string; startDate: string; endDate: string }

export const RESERVATION_STARTED = '회원권 이용이 시작되어 시작일을 변경할 수 없습니다.'

/** 양쪽의 기준을 현재 저장된 시작일에서 찾는다. 이미 끝난 앞 일정도 포함한다. */
export function adjustmentNeighbors(schedules: readonly ScheduleDates[], target: ScheduleDates) {
  const ordered = [...schedules].sort(
    (a, b) => a.startDate.localeCompare(b.startDate) || a.id.localeCompare(b.id),
  )
  const position = ordered.findIndex(({ id }) => id === target.id)
  return {
    previous: position > 0 ? ordered[position - 1] : undefined,
    next: position >= 0 ? ordered[position + 1] : undefined,
  }
}

function calculatedEnd(startDate: string, durationMonths: number) {
  try {
    return calculateMembershipEndDate(startDate, durationMonths)
  } catch (error: unknown) {
    if (error instanceof RangeError) return undefined
    throw error
  }
}

/** 달력 개월 계산은 시작일에 따라 늦어지거나 유지되므로 마지막 후보를 이분 탐색한다. */
export function adjustmentStartRange(
  today: string,
  durationMonths: number,
  previousEnd?: string,
  nextStart?: string,
) {
  const afterPrevious = previousEnd ? nextMembershipPurchaseStart(previousEnd) : today
  if (!afterPrevious || nextStart === '0001-01-01') return undefined
  const min = afterPrevious > today ? afterPrevious : today
  const endLimit = nextStart ? addDays(nextStart, -1) : '9999-12-31'
  const firstEnd = calculatedEnd(min, durationMonths)
  if (!firstEnd || firstEnd > endLimit) return undefined
  let low = 0
  let high = daysUntil(endLimit, min)
  while (low < high) {
    const offset = Math.ceil((low + high) / 2)
    const end = calculatedEnd(addDays(min, offset), durationMonths)
    if (end && end <= endLimit) {
      low = offset
      continue
    }
    high = offset - 1
  }
  return { min, max: addDays(min, low) }
}

/** 새 시작일에는 보존한 기존 일정과 별도로 구매 기간 전체가 들어가야 한다. */
export function adjustmentStartIssue(
  startDate: string,
  range: ReturnType<typeof adjustmentStartRange>,
) {
  try {
    addDays(startDate, 0)
  } catch {
    return '새 시작일을 선택해 주세요.'
  }
  if (!range) return '구매한 기간 전체가 들어갈 수 있는 새 시작일이 없습니다.'
  if (startDate < range.min)
    return `앞 회원권 순서와 오늘 날짜를 기준으로 ${range.min}부터 선택해 주세요.`
  if (startDate > range.max)
    return `다음 회원권 순서를 유지하고 구매한 기간을 보장하려면 ${range.max}까지 선택해 주세요.`
}
