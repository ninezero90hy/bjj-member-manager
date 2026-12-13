import { formatKoreanDateTime } from './dateTime.ts'
import { addDays } from './membership.ts'

export type MemberSort =
  'default' | 'registered' | 'updated' | 'recent' | 'count' | 'name' | 'oldest' | 'expiry'
export type SortFields = {
  registeredDate?: string
  updatedAt?: string
  lastAttendanceDate?: string | null
  attendanceCount?: number
}
export type SortableMember = SortFields & { id: string; name: string; endDate?: string | null }

const collator = new Intl.Collator('ko')
const sorts: MemberSort[] = [
  'default',
  'registered',
  'updated',
  'recent',
  'count',
  'name',
  'oldest',
  'expiry',
]

/** 구 응답의 누락·잘못된 값은 0이나 출석 없음과 구분한다. */
export function parseSortFields(row: Record<string, unknown>): SortFields {
  const result: SortFields = {}
  for (const field of ['registeredDate', 'lastAttendanceDate'] as const) {
    const value = row[field]
    if (field === 'lastAttendanceDate' && value === null) result[field] = null
    if (typeof value !== 'string') continue
    try {
      result[field] = addDays(value, 0)
    } catch {
      /* unavailable */
    }
  }
  if (
    typeof row.updatedAt === 'string' &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(row.updatedAt) &&
    Number.isFinite(Date.parse(row.updatedAt))
  )
    result.updatedAt = row.updatedAt
  if (
    typeof row.attendanceCount === 'number' &&
    Number.isSafeInteger(row.attendanceCount) &&
    row.attendanceCount >= 0
  )
    result.attendanceCount = row.attendanceCount
  return result
}

/** URL의 허용 정렬 값만 사용하고 알 수 없는 값은 기본 순서로 처리한다. */
export function parseMemberSort(value: string | null): MemberSort {
  return sorts.find((sort) => sort === value) ?? 'default'
}

/** 구 응답에 필요한 값이 모두 있는 경우에만 해당 정렬을 허용한다. */
export function sortAvailable(members: SortableMember[], sort: MemberSort): boolean {
  if (sort === 'registered') return members.every((member) => member.registeredDate !== undefined)
  if (sort === 'updated') return members.every((member) => member.updatedAt !== undefined)
  if (sort === 'recent' || sort === 'oldest')
    return members.every((member) => member.lastAttendanceDate !== undefined)
  if (sort === 'count') return members.every((member) => member.attendanceCount !== undefined)
  return true
}

/** 화면별 중복 항목을 제외한 정렬 메뉴를 반환한다. */
export function memberSortOptions(
  options: { attendance?: boolean; expiryDefault?: boolean } = {},
): MemberSort[] {
  if (options.attendance) return ['default', 'registered', 'updated', 'recent', 'name']
  const result: MemberSort[] = [
    'default',
    'registered',
    'updated',
    'recent',
    'count',
    'name',
    'oldest',
  ]
  if (!options.expiryDefault) result.push('expiry')
  return result
}

/** 선택할 수 없거나 자료가 누락된 기준은 기본 순서로 대체한다. */
export function effectiveMemberSort(
  members: SortableMember[],
  requested: MemberSort,
  options: { attendance?: boolean; expiryDefault?: boolean } = {},
): MemberSort {
  if (!memberSortOptions(options).includes(requested)) return 'default'
  if (!sortAvailable(members, requested)) return 'default'
  return requested
}

/** 오늘을 포함하는 이용기간의 종료일만 만료 임박 기준으로 사용한다. */
export function sortEndDate(
  member: {
    membership?: { status: 'active' | 'refunded'; startDate: string; endDate: string }
    withdrawnAt?: string | null
  },
  today: string | undefined,
): string | undefined {
  const { membership, withdrawnAt } = member
  if (!membership || !today || withdrawnAt || membership.status === 'refunded') return undefined
  if (membership.startDate > today || membership.endDate < today) return undefined
  return membership.endDate
}

/** 원본 목록을 보존하고 화면의 지정 기준과 이름·ID 동률 순서로 정렬한다. */
export function sortMembers<T extends SortableMember>(
  members: T[],
  sort: MemberSort,
  today: string,
): T[] {
  if (sort === 'default' || !sortAvailable(members, sort)) return members
  const tie = (a: T, b: T) => {
    const nameOrder = collator.compare(a.name, b.name)
    if (nameOrder) return nameOrder
    if (a.id < b.id) return -1
    if (a.id > b.id) return 1
    return 0
  }
  return [...members].sort((a, b) => {
    if (sort === 'name') return tie(a, b)
    if (sort === 'count') return (b.attendanceCount ?? 0) - (a.attendanceCount ?? 0) || tie(a, b)
    if (sort === 'expiry') {
      const left = a.endDate && a.endDate >= today ? a.endDate : null
      const right = b.endDate && b.endDate >= today ? b.endDate : null
      if (!left && right) return 1
      if (left && !right) return -1
      if (!left || !right) return tie(a, b)
      return left.localeCompare(right) || tie(a, b)
    }
    if (sort === 'updated')
      return Date.parse(b.updatedAt ?? '') - Date.parse(a.updatedAt ?? '') || tie(a, b)
    let left = a.lastAttendanceDate
    let right = b.lastAttendanceDate
    if (sort === 'registered') {
      left = a.registeredDate
      right = b.registeredDate
    }
    if (!left && right) return 1
    if (left && !right) return -1
    if (!left || !right) return tie(a, b)
    return (sort === 'oldest' ? left.localeCompare(right) : right.localeCompare(left)) || tie(a, b)
  })
}

/** 선택한 기준을 목록에서 확인할 수 있도록 보조 표시한다. */
export function sortValueLabel(member: SortableMember, sort: MemberSort): string | undefined {
  if (sort === 'registered') return `등록일 ${member.registeredDate ?? '—'}`
  if (sort === 'updated' && member.updatedAt)
    return `변경 시각 ${formatKoreanDateTime(member.updatedAt)}`
  if (sort === 'recent' || sort === 'oldest')
    return member.lastAttendanceDate ? `최근 출석 ${member.lastAttendanceDate}` : '출석 기록 없음'
  if (sort === 'count') return `출석 ${member.attendanceCount ?? '—'}일`
  if (sort === 'expiry') return `종료일 ${member.endDate ?? '없음'}`
}
