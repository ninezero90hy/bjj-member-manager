import { parseSortFields, type SortFields } from './memberSort.ts'
import { addDays, daysUntil, dashboardRecentExpiryRange } from './membership.ts'

const MAX_DASHBOARD_PAGE = 10000
export const MIN_DASHBOARD_EXPIRY_DAYS = 1
export const MAX_DASHBOARD_EXPIRY_DAYS = 30

/** 지점 설정과 홈 응답에 같은 만료 예정 기간 경계를 적용한다. */
export function parseDashboardExpiryDays(value: unknown): number {
  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    value < MIN_DASHBOARD_EXPIRY_DAYS ||
    value > MAX_DASHBOARD_EXPIRY_DAYS
  )
    throw new RangeError('만료 예정 기간은 1일부터 30일까지 선택해주세요.')
  return value
}
type DashboardMember = {
  id: string
  name: string
  endDate: string
  phone?: string
  phoneLast4?: string
  registeredDate?: string
  productName?: string | null
}
export type ExpiringMember = DashboardMember & SortFields
export type RecentlyExpiredMember = DashboardMember & { membershipType: 'months' | 'sessions' }
export type AdminDashboard = {
  branchId: string
  today: string
  expiryThrough: string
  attendanceCount: number
  activeCount: number
  expiringCount: number
  members: ExpiringMember[]
  recentlyExpiredMembers?: RecentlyExpiredMember[]
}

/** 서버 날짜만 사용하며 기존 페이지 조건은 검증 후 무시한다. */
export function parseDashboardSearch(query: URLSearchParams) {
  if ([...query.keys()].some((key) => key !== 'page' || query.getAll(key).length !== 1))
    throw new RangeError('홈 조회 조건을 확인해주세요.')
  const page = query.get('page') ?? '1'
  if (!/^[1-9]\d*$/.test(page) || Number(page) > MAX_DASHBOARD_PAGE)
    throw new RangeError('만료 목록 페이지를 확인해주세요.')
  return Number(page)
}
function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new RangeError('홈 응답을 확인해주세요.')
  return Object.fromEntries(Object.entries(value))
}
function text(value: unknown) {
  if (typeof value !== 'string' || !value.trim()) throw new RangeError('홈 응답을 확인해주세요.')
  return value
}
function count(value: unknown) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0)
    throw new RangeError('홈 집계 수를 확인해주세요.')
  return value
}

function displayFields(member: Record<string, unknown>) {
  const { phone, phoneLast4 } = member
  if ('phone' in member && (typeof phone !== 'string' || !/^\d{4,}$/.test(phone)))
    throw new RangeError('전화번호를 확인해주세요.')
  if ('phoneLast4' in member && (typeof phoneLast4 !== 'string' || !/^\d{4}$/.test(phoneLast4)))
    throw new RangeError('전화번호 뒤 네 자리를 확인해주세요.')
  return {
    ...('phone' in member ? { phone: text(phone) } : {}),
    ...('phoneLast4' in member ? { phoneLast4: text(phoneLast4) } : {}),
    ...('registeredDate' in member
      ? { registeredDate: addDays(text(member.registeredDate), 0) }
      : {}),
    ...('productName' in member
      ? { productName: member.productName === null ? null : text(member.productName) }
      : {}),
  }
}

function parseRecentlyExpired(value: unknown, today: string): RecentlyExpiredMember[] {
  if (!Array.isArray(value)) throw new RangeError('최근 만료 목록을 확인해주세요.')
  const { from, through } = dashboardRecentExpiryRange(today)
  const entries: unknown[] = value
  const members = entries.map((entry): RecentlyExpiredMember => {
    const member = record(entry)
    const endDate = addDays(text(member.endDate), 0)
    const { membershipType } = member
    if (
      endDate < from ||
      endDate > through ||
      (membershipType !== 'months' && membershipType !== 'sessions')
    )
      throw new RangeError('최근 만료 회원권을 확인해주세요.')
    return {
      id: text(member.id),
      name: text(member.name),
      endDate,
      membershipType,
      ...displayFields(member),
    }
  })
  if (new Set(members.map((member) => member.id)).size !== members.length)
    throw new RangeError('최근 만료 회원이 중복되었습니다.')
  return members
}

/** 지점·서버 날짜·포함 경계와 전체 집계를 검증한다. */
export function parseAdminDashboard(value: unknown, branchId: string): AdminDashboard {
  const result = record(value)
  const today = addDays(text(result.today), 0)
  const expiryThrough = addDays(text(result.expiryThrough), 0)
  const attendanceCount = count(result.attendanceCount),
    activeCount = count(result.activeCount),
    expiringCount = count(result.expiringCount)
  parseDashboardExpiryDays(daysUntil(expiryThrough, today))
  if (
    result.branchId !== branchId ||
    expiringCount > activeCount ||
    !Array.isArray(result.members) ||
    ['pagination', 'page', 'pageSize', 'hasMore'].some((key) => key in result)
  )
    throw new RangeError('홈 조회 범위를 확인해주세요.')
  const entries: unknown[] = result.members
  const members = entries.map((value): ExpiringMember => {
    const member = record(value),
      endDate = addDays(text(member.endDate), 0)
    if (daysUntil(endDate, today) < 0 || endDate > expiryThrough)
      throw new RangeError('만료 예정 날짜를 확인해주세요.')
    return {
      id: text(member.id),
      name: text(member.name),
      endDate,
      ...displayFields(member),
      ...parseSortFields(member),
    }
  })
  if (
    members.length !== expiringCount ||
    new Set(members.map((member) => member.id)).size !== members.length
  )
    throw new RangeError('만료 목록 집계를 확인해주세요.')
  return {
    branchId,
    today,
    expiryThrough,
    attendanceCount,
    activeCount,
    expiringCount,
    members,
    ...('recentlyExpiredMembers' in result
      ? { recentlyExpiredMembers: parseRecentlyExpired(result.recentlyExpiredMembers, today) }
      : {}),
  }
}
