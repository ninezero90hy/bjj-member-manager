import { parseMemberRegistration, type MemberRegistration } from './memberManagement.ts'

export type MemberEdit = MemberRegistration & { version: number }
export type MemberWithdrawal = { version: number }

/** 최신 회원 버전을 필수로 받아 오래된 기본 정보의 덮어쓰기를 거절한다. */
export function parseMemberEdit(value: unknown): MemberEdit {
  if (value === null || typeof value !== 'object' || Array.isArray(value) || !('version' in value))
    throw new RangeError('회원 수정 입력을 확인해주세요.')
  const { version, ...registration } = value
  return { ...parseMemberRegistration(registration), version: parseMemberVersion(version) }
}

/** 탈퇴는 복구·삭제 입력 없이 최신 버전만 받아 상태를 변경한다. */
export function parseMemberWithdrawal(value: unknown): MemberWithdrawal {
  if (
    value === null ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).length !== 1 ||
    !('version' in value)
  )
    throw new RangeError('탈퇴 입력을 확인해주세요.')
  return { version: parseMemberVersion(value.version) }
}

/** 외부 업무 버전은 양의 안전한 정수로 제한한다. */
export function parseMemberVersion(value: unknown): number {
  if (
    typeof value !== 'number' ||
    !Number.isSafeInteger(value) ||
    value < 1 ||
    value === Number.MAX_SAFE_INTEGER
  )
    throw new RangeError('최신 버전을 확인해주세요.')
  return value
}
