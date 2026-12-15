import { parseMemberVersion } from './memberChanges.ts'

export const COMPENSATION_CORRECTIONS_HEADER = 'X-Bjj-Compensation-Corrections'

export type MembershipCompensationCorrection = {
  memberVersion: number
  periodId: string
  periodVersion: number
  originalChangeId: string
  days: number
  reason: string
}

/** 최종 적용 일수와 원본·현재 기간 버전을 검증한다. 원본 상한과 변경 여부는 저장 시 확인한다. */
export function parseMembershipCompensationCorrection(
  value: unknown,
): MembershipCompensationCorrection {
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
          'originalChangeId',
          'days',
          'reason',
        ].includes(key),
    ) ||
    !('memberVersion' in value) ||
    !('periodVersion' in value) ||
    !('periodId' in value) ||
    typeof value.periodId !== 'string' ||
    !/^[A-Za-z0-9_-]{1,100}$/.test(value.periodId) ||
    !('originalChangeId' in value) ||
    typeof value.originalChangeId !== 'string' ||
    !/^[A-Za-z0-9_-]{1,100}$/.test(value.originalChangeId) ||
    !('days' in value) ||
    typeof value.days !== 'number' ||
    !Number.isSafeInteger(value.days) ||
    value.days < 0 ||
    !('reason' in value) ||
    typeof value.reason !== 'string' ||
    !value.reason.trim() ||
    value.reason.length > 2_000 ||
    value.reason.includes('\0')
  )
    throw new RangeError('보상 정정 일수·원본·현재 기간·버전·필수 사유를 확인해주세요.')
  return {
    memberVersion: parseMemberVersion(value.memberVersion),
    periodId: value.periodId,
    periodVersion: parseMemberVersion(value.periodVersion),
    originalChangeId: value.originalChangeId,
    days: value.days,
    reason: value.reason.trim(),
  }
}
