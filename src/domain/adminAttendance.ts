import { addDays, todayInSeoul } from './membership.ts'

export const ATTENDANCE_PAGE_SIZE = 20
export type AttendanceEntry = {
  id: string
  memberId: string
  name: string
  attendanceDate: string
  checkedInAt: string
  source: 'admin' | 'kiosk'
  reason: string
}
export type AttendancePage = {
  branchId: string
  memberId: string | null
  date: string | null
  today: string
  entries: AttendanceEntry[]
  pagination: { page: number; pageSize: number; hasMore: boolean }
}

/** 출석 조회 조건을 단일 날짜 또는 회원 이력과 페이지로 제한한다. */
export function parseAttendanceSearch(
  query: URLSearchParams,
  memberId?: string,
  today = todayInSeoul(),
) {
  const keys = memberId ? ['page'] : ['date', 'page']
  if ([...query.keys()].some((key) => !keys.includes(key) || query.getAll(key).length !== 1))
    throw new RangeError('출석 조회 조건을 확인해주세요.')
  const page = query.get('page') ?? '1'
  if (!/^[1-9]\d*$/.test(page) || !Number.isSafeInteger(Number(page)) || Number(page) > 10000)
    throw new RangeError('출석 페이지를 확인해주세요.')
  const date = memberId ? null : addDays(query.get('date') ?? today, 0)
  return { date, page: Number(page) }
}

function record(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    throw new RangeError('출석 응답을 확인해주세요.')
  return Object.fromEntries(Object.entries(value))
}
function text(value: unknown) {
  if (typeof value !== 'string') throw new RangeError('출석 응답을 확인해주세요.')
  return value
}

/** 서버가 반환한 출석 범위·페이지·한국 날짜와 시각을 검증한다. */
export function parseAttendancePage(
  value: unknown,
  branchId: string,
  memberId: string | null,
  date: string | null,
  page: number,
): AttendancePage {
  const result = record(value),
    pagination = record(result.pagination)
  if (
    result.branchId !== branchId ||
    result.memberId !== memberId ||
    result.date !== date ||
    !Array.isArray(result.entries) ||
    result.entries.length > ATTENDANCE_PAGE_SIZE ||
    pagination.page !== page ||
    pagination.pageSize !== ATTENDANCE_PAGE_SIZE ||
    typeof pagination.hasMore !== 'boolean'
  )
    throw new RangeError('출석 조회 범위를 확인해주세요.')
  const entries: unknown[] = result.entries
  const parsed = entries.map((value): AttendanceEntry => {
    const row = record(value)
    const attendanceDate = addDays(text(row.attendanceDate), 0)
    const checkedInAt = text(row.checkedInAt)
    if (
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(checkedInAt) ||
      !Number.isFinite(Date.parse(checkedInAt)) ||
      todayInSeoul(new Date(checkedInAt)) !== attendanceDate ||
      (row.source !== 'admin' && row.source !== 'kiosk') ||
      (memberId && row.memberId !== memberId) ||
      (date && attendanceDate !== date)
    )
      throw new RangeError('출석 기록을 확인해주세요.')
    return {
      id: text(row.id),
      memberId: text(row.memberId),
      name: text(row.name),
      attendanceDate,
      checkedInAt,
      source: row.source,
      reason: text(row.reason),
    }
  })
  if (new Set(parsed.map((entry) => entry.id)).size !== parsed.length)
    throw new RangeError('출석 기록이 중복됐습니다.')
  return {
    branchId,
    memberId,
    date,
    today: addDays(text(result.today), 0),
    entries: parsed,
    pagination: { page, pageSize: ATTENDANCE_PAGE_SIZE, hasMore: pagination.hasMore },
  }
}
