import { addDays, daysUntil, dashboardExpiryThrough } from './membership.ts'

export const DASHBOARD_PAGE_SIZE = 20
const MAX_DASHBOARD_PAGE = 10000
export type ExpiringMember = { id: string; name: string; endDate: string }
export type AdminDashboard = {
  branchId: string
  today: string
  expiryThrough: string
  attendanceCount: number
  activeCount: number
  expiringCount: number
  members: ExpiringMember[]
  pagination: { page: number; pageSize: number; hasMore: boolean }
}

/** 서버 날짜만 사용하도록 홈 조회에는 만료 목록 페이지만 허용한다. */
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

/** 지점·서버 날짜·포함 경계·전체 수와 페이지를 검증한 실제 집계만 반환한다. */
export function parseAdminDashboard(
  value: unknown,
  branchId: string,
  page: number,
): AdminDashboard {
  const result = record(value),
    pagination = record(result.pagination)
  const today = addDays(text(result.today), 0)
  const expiryThrough = addDays(text(result.expiryThrough), 0)
  const attendanceCount = count(result.attendanceCount),
    activeCount = count(result.activeCount),
    expiringCount = count(result.expiringCount)
  if (
    result.branchId !== branchId ||
    expiryThrough !== dashboardExpiryThrough(today) ||
    expiringCount > activeCount ||
    !Array.isArray(result.members) ||
    pagination.page !== page ||
    pagination.pageSize !== DASHBOARD_PAGE_SIZE ||
    typeof pagination.hasMore !== 'boolean'
  )
    throw new RangeError('홈 조회 범위를 확인해주세요.')
  const entries: unknown[] = result.members
  const members = entries.map((value): ExpiringMember => {
    const member = record(value),
      endDate = addDays(text(member.endDate), 0)
    if (daysUntil(endDate, today) < 0 || endDate > expiryThrough)
      throw new RangeError('만료 예정 날짜를 확인해주세요.')
    return { id: text(member.id), name: text(member.name), endDate }
  })
  const offset = (page - 1) * DASHBOARD_PAGE_SIZE
  if (
    members.length !== Math.min(DASHBOARD_PAGE_SIZE, Math.max(0, expiringCount - offset)) ||
    pagination.hasMore !== expiringCount > offset + DASHBOARD_PAGE_SIZE ||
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
    pagination: { page, pageSize: DASHBOARD_PAGE_SIZE, hasMore: pagination.hasMore },
  }
}
