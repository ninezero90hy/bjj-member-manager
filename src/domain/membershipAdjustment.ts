import { addDays } from './membership.ts'
import { parseMemberVersion } from './memberChanges.ts'
export type MembershipAdjustment = {
  memberVersion: number
  periodId: string
  periodVersion: number
  scheduleId?: string
  startDate?: string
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
    endDate,
    reason: value.reason.trim(),
  }
}
