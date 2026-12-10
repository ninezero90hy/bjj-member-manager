import { parseMemberVersion } from './memberChanges.ts'
import {
  parseMembershipProductTerms,
  UNLIMITED_WEEKLY_ATTENDANCE_DAYS,
  type MembershipProductTerms,
} from './membershipProductTerms.ts'

export const PRODUCT_TERMS_HEADER = 'X-Bjj-Product-Terms'
export const UNKNOWN_PURCHASE_DATE_HEADER = 'X-Bjj-Unknown-Purchase-Date'

const MAX_PRODUCT_NAME = 100
const MAX_SALES_TERMS = 2_000
const FIRST_PRINTABLE_CHARACTER = 32
const DELETE_CHARACTER = 127
function containsControlCharacter(value: string) {
  return Array.from(value).some(
    (character) =>
      character.charCodeAt(0) < FIRST_PRINTABLE_CHARACTER ||
      character.charCodeAt(0) === DELETE_CHARACTER,
  )
}
export type ProductInput = MembershipProductTerms & {
  name: string
  isActive: boolean
  salesTerms: string
}
export type ProductEdit = ProductInput & { version: number }
export type ManagedProduct = ProductEdit & { id: string; branchId: string }

/** 상품 판매 조건을 유형별 이용 조건과 함께 검증한다. */
export function parseProductInput(value: unknown): ProductInput {
  if (
    value === null ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).some(
      (key) =>
        ![
          'name',
          'type',
          'durationMonths',
          'weeklyAttendanceDays',
          'totalSessions',
          'isActive',
          'salesTerms',
        ].includes(key),
    ) ||
    !('name' in value) ||
    typeof value.name !== 'string' ||
    !value.name.trim() ||
    value.name.trim().length > MAX_PRODUCT_NAME ||
    containsControlCharacter(value.name) ||
    !('isActive' in value) ||
    typeof value.isActive !== 'boolean' ||
    !('salesTerms' in value) ||
    typeof value.salesTerms !== 'string' ||
    value.salesTerms.length > MAX_SALES_TERMS ||
    value.salesTerms.includes('\0')
  )
    throw new RangeError('상품명·이용 조건·판매 조건을 확인해주세요.')
  // 구 클라이언트의 개월권 요청은 기존과 같이 주 7일로 처리한다.
  const terms =
    !('type' in value) && !('weeklyAttendanceDays' in value) && !('totalSessions' in value)
      ? parseMembershipProductTerms({
          type: 'months',
          durationMonths: 'durationMonths' in value ? value.durationMonths : undefined,
          weeklyAttendanceDays: UNLIMITED_WEEKLY_ATTENDANCE_DAYS,
        })
      : parseMembershipProductTerms(value)
  return {
    ...terms,
    name: value.name.trim(),
    isActive: value.isActive,
    salesTerms: value.salesTerms.trim(),
  }
}

/** 상품 버전으로 동시 수정 충돌을 확인하며 판매 중지도 같은 편집으로 처리한다. */
export function parseProductEdit(value: unknown): ProductEdit {
  if (value === null || typeof value !== 'object' || Array.isArray(value) || !('version' in value))
    throw new RangeError('상품 버전을 확인해주세요.')
  const { version, ...input } = value
  return { ...parseProductInput(input), version: parseMemberVersion(version) }
}

/** 지점·상품 ID를 검증한 뒤 서버 상품 응답을 업무 입력과 동일한 규칙으로 읽는다. */
export function parseManagedProduct(value: unknown, branchId: string): ManagedProduct {
  if (
    value === null ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    !('id' in value) ||
    typeof value.id !== 'string' ||
    !/^[A-Za-z0-9_-]{1,100}$/.test(value.id) ||
    !('branchId' in value) ||
    value.branchId !== branchId
  )
    throw new RangeError('상품 응답을 확인해주세요.')
  const { id, branchId: ignoredBranchId, ...input } = value
  void ignoredBranchId
  return { ...parseProductEdit(input), id, branchId }
}
