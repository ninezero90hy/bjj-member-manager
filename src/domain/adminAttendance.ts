import { MEMBER_STATES, type MemberState } from './memberManagement.ts'
import { parseSortFields, type SortFields } from './memberSort.ts'
import { UNLIMITED_WEEKLY_ATTENDANCE_DAYS } from './membershipProductTerms.ts'
import { addDays, calendarMonthsBefore, todayInSeoul } from './membership.ts'

export type AttendanceContract =
  { type: 'months'; weeklyAttendanceDays: number } | { type: 'sessions'; remainingSessions: number }
export type AttendanceContractSnapshot =
  | { type: 'months'; weeklyAttendanceDays: number; attendedWeekDays: number }
  | { type: 'sessions'; remainingSessions: number }

const MAX_ATTENDANCE_PAGE = 10000
type AttendanceEntryDetails = {
  registrantName: string | null
  productName: string | null
  corrected: boolean
}

export type AttendanceEntry = {
  id: string
  memberId: string
  name: string
  attendanceDate: string
  checkedInAt: string
  source: 'admin' | 'kiosk'
  reason: string
  version: number
  contract?: AttendanceContractSnapshot
  details?: AttendanceEntryDetails
  refundedMembership?: boolean
}
export type AttendanceList = {
  branchId: string
  memberId: string | null
  date: string | null
  today: string
  entries: AttendanceEntry[]
}
export type AttendanceRangePreset = 'today' | '1m' | '3m' | '6m' | '12m'
export type AttendanceRangeSelection =
  { period: AttendanceRangePreset } | { startDate: string; endDate: string }
export type AttendanceRange = {
  branchId: string
  today: string
  startDate: string
  endDate: string
  entries: AttendanceEntry[]
}
export type AttendanceSummaryMember = {
  memberId: string
  name: string
  count: number
  lastAttendanceDate: string
}
export type AttendanceSummary = {
  branchId: string
  today: string
  startDate: string
  endDate: string
  members: AttendanceSummaryMember[]
  totalAttendances: number
}
export const ATTENDANCE_MEMBER_WITHDRAWN = 'ATTENDANCE_MEMBER_WITHDRAWN'
export const ATTENDANCE_MEMBERSHIP_REFUNDED = 'ATTENDANCE_MEMBERSHIP_REFUNDED'
export const REFUNDED_ATTENDANCE_CORRECTION_MESSAGE =
  '환불된 회원권의 출석 시각은 정정할 수 없습니다.'
export type AttendanceMembers = {
  branchId: string
  today: string
  startDate: string
  endDate: string
  q: string
  includeExpired: boolean
  excludedSelectedMemberId?: string | null
  excludedSelectedProductMemberId?: string
  productIds?: string[]
  members: (SortFields & {
    memberId: string
    name: string
    phoneLast4: string
    count: number
    expired: boolean
    status?: MemberState
    contract?: AttendanceContract
  })[]
}
export type AttendanceMemberRange = AttendanceRange & { memberId: string }
const ATTENDANCE_PRESET_MONTHS = { today: 0, '1m': 1, '3m': 3, '6m': 6, '12m': 12 }

function attendancePreset(value: unknown): AttendanceRangePreset {
  if (value === 'today' || value === '1m' || value === '3m' || value === '6m' || value === '12m')
    return value
  throw new RangeError('출석 조회 기간을 확인해주세요.')
}

/** 지점의 전체 출석 조회는 프리셋 또는 양끝 날짜만 받으며 기존 단일 날짜를 별칭으로 허용한다. */
export function parseAttendanceRangeSearch(
  query: URLSearchParams,
  today = todayInSeoul(),
): AttendanceRangeSelection {
  const keys = [...query.keys()]
  if (
    keys.some(
      (key) =>
        !['period', 'startDate', 'endDate', 'date'].includes(key) || query.getAll(key).length !== 1,
    )
  )
    throw new RangeError('출석 조회 조건을 확인해주세요.')
  if (keys.length === 0) {
    resolveAttendanceRange({ period: 'today' }, today)
    return { period: 'today' }
  }
  if (keys.length === 1 && query.has('period')) {
    const selection = { period: attendancePreset(query.get('period')) }
    resolveAttendanceRange(selection, today)
    return selection
  }
  if (keys.length === 1 && query.has('date')) {
    const date = addDays(text(query.get('date')), 0)
    return { startDate: date, endDate: date }
  }
  if (keys.length === 2 && query.has('startDate') && query.has('endDate')) {
    const selection = {
      startDate: text(query.get('startDate')),
      endDate: text(query.get('endDate')),
    }
    return resolveAttendanceRange(selection, today)
  }
  throw new RangeError('출석 조회 조건을 확인해주세요.')
}

/** 서버의 한국 날짜로 프리셋을 계산하거나 직접 지정한 포함 범위를 검증한다. */
export function resolveAttendanceRange(
  selection: AttendanceRangeSelection,
  today: string,
): { startDate: string; endDate: string } {
  const endOfToday = addDays(today, 0)
  const input = record(selection)
  if (Object.keys(input).length === 1 && 'period' in input) {
    const period = attendancePreset(input.period)
    return {
      startDate: calendarMonthsBefore(endOfToday, ATTENDANCE_PRESET_MONTHS[period]),
      endDate: endOfToday,
    }
  }
  if (Object.keys(input).length !== 2 || !('startDate' in input) || !('endDate' in input))
    throw new RangeError('출석 조회 조건을 확인해주세요.')
  const startDate = addDays(text(input.startDate), 0)
  const endDate = addDays(text(input.endDate), 0)
  if (startDate > endDate) throw new RangeError('시작일은 종료일보다 늦을 수 없습니다.')
  return { startDate, endDate }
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
  if (
    !/^[1-9]\d*$/.test(page) ||
    !Number.isSafeInteger(Number(page)) ||
    Number(page) > MAX_ATTENDANCE_PAGE
  )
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

function parseAttendanceContract(value: unknown): AttendanceContract {
  const terms = record(value)
  if (
    terms.type === 'months' &&
    typeof terms.weeklyAttendanceDays === 'number' &&
    Number.isSafeInteger(terms.weeklyAttendanceDays) &&
    terms.weeklyAttendanceDays >= 1 &&
    terms.weeklyAttendanceDays <= UNLIMITED_WEEKLY_ATTENDANCE_DAYS
  )
    return { type: 'months', weeklyAttendanceDays: terms.weeklyAttendanceDays }
  if (
    terms.type === 'sessions' &&
    typeof terms.remainingSessions === 'number' &&
    Number.isSafeInteger(terms.remainingSessions) &&
    terms.remainingSessions >= 0
  )
    return { type: 'sessions', remainingSessions: terms.remainingSessions }
  throw new RangeError('출석 계약을 확인해주세요.')
}

function parseAttendanceSnapshot(value: unknown): AttendanceContractSnapshot {
  const terms = parseAttendanceContract(value)
  if (terms.type === 'sessions') return terms
  const { attendedWeekDays } = record(value)
  if (
    typeof attendedWeekDays !== 'number' ||
    !Number.isInteger(attendedWeekDays) ||
    attendedWeekDays < 1 ||
    attendedWeekDays > terms.weeklyAttendanceDays
  )
    throw new RangeError('저장된 주 출석일을 확인해주세요.')
  return { ...terms, attendedWeekDays }
}

function parseAttendanceEntryDetails(value: unknown): AttendanceEntryDetails {
  const details = record(value)
  if (typeof details.corrected !== 'boolean') throw new RangeError('출석 정정 여부를 확인해주세요.')
  return {
    registrantName: details.registrantName === null ? null : text(details.registrantName),
    productName: details.productName === null ? null : text(details.productName),
    corrected: details.corrected,
  }
}

function parseAttendanceEntry(value: unknown): AttendanceEntry {
  const row = record(value)
  if (row.refundedMembership !== undefined && typeof row.refundedMembership !== 'boolean')
    throw new RangeError('출석에 사용한 회원권의 환불 여부를 확인해주세요.')
  if (typeof row.version !== 'number' || !Number.isSafeInteger(row.version) || row.version < 1)
    throw new RangeError('출석 버전을 확인해주세요.')
  if (!text(row.id).trim() || !text(row.memberId).trim() || !text(row.name).trim())
    throw new RangeError('출석 회원을 확인해주세요.')
  const attendanceDate = addDays(text(row.attendanceDate), 0)
  const checkedInAt = text(row.checkedInAt)
  const checkedInInstant = new Date(checkedInAt)
  const canonicalCheckedInAt = checkedInAt.includes('.')
    ? checkedInAt
    : checkedInAt.replace('Z', '.000Z')
  if (
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(checkedInAt) ||
    !Number.isFinite(checkedInInstant.getTime()) ||
    checkedInInstant.toISOString() !== canonicalCheckedInAt ||
    todayInSeoul(checkedInInstant) !== attendanceDate ||
    (row.source !== 'admin' && row.source !== 'kiosk')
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
    version: row.version,
    ...(row.refundedMembership === undefined ? {} : { refundedMembership: row.refundedMembership }),
    ...(row.details === undefined ? {} : { details: parseAttendanceEntryDetails(row.details) }),
    ...(row.contract === undefined ? {} : { contract: parseAttendanceSnapshot(row.contract) }),
  }
}

function rejectDuplicateAttendances(entries: AttendanceEntry[]) {
  if (new Set(entries.map((entry) => entry.id)).size !== entries.length)
    throw new RangeError('출석 기록이 중복됐습니다.')
}

/** 서버가 확정한 기간과 전체 출석 행을 검증하며 페이지 응답을 전체 결과로 받지 않는다. */
export function parseAttendanceRange(
  value: unknown,
  branchId: string,
  selection: AttendanceRangeSelection,
): AttendanceRange {
  const result = record(value)
  const today = addDays(text(result.today), 0)
  const { startDate, endDate } = resolveAttendanceRange(selection, today)
  if (
    result.branchId !== branchId ||
    result.startDate !== startDate ||
    result.endDate !== endDate ||
    result.pagination !== undefined ||
    !Array.isArray(result.entries)
  )
    throw new RangeError('출석 조회 범위를 확인해주세요.')
  const entries: unknown[] = result.entries
  const parsed = entries.map(parseAttendanceEntry)
  if (parsed.some((entry) => entry.attendanceDate < startDate || entry.attendanceDate > endDate))
    throw new RangeError('출석 조회 범위를 확인해주세요.')
  rejectDuplicateAttendances(parsed)
  return { branchId, today, startDate, endDate, entries: parsed }
}

/** 회원 ID별 기간 출석 집계의 날짜·중복·양수 횟수와 전체 합계를 확인한다. */
export function parseAttendanceSummary(
  value: unknown,
  branchId: string,
  selection: AttendanceRangeSelection,
): AttendanceSummary {
  const result = record(value)
  const today = addDays(text(result.today), 0)
  const { startDate, endDate } = resolveAttendanceRange(selection, today)
  if (
    result.branchId !== branchId ||
    result.startDate !== startDate ||
    result.endDate !== endDate ||
    result.pagination !== undefined ||
    !Array.isArray(result.members) ||
    typeof result.totalAttendances !== 'number' ||
    !Number.isSafeInteger(result.totalAttendances) ||
    result.totalAttendances < 0
  )
    throw new RangeError('출석 집계 범위를 확인해주세요.')
  const rows: unknown[] = result.members
  const members = rows.map((value): AttendanceSummaryMember => {
    const row = record(value)
    const memberId = text(row.memberId)
    const name = text(row.name)
    const lastAttendanceDate = addDays(text(row.lastAttendanceDate), 0)
    if (
      !memberId.trim() ||
      !name.trim() ||
      typeof row.count !== 'number' ||
      !Number.isSafeInteger(row.count) ||
      row.count < 1 ||
      lastAttendanceDate < startDate ||
      lastAttendanceDate > endDate
    )
      throw new RangeError('회원별 출석 횟수를 확인해주세요.')
    return { memberId, name, count: row.count, lastAttendanceDate }
  })
  const totalAttendances = members.reduce((sum, member) => sum + member.count, 0)
  if (
    new Set(members.map((member) => member.memberId)).size !== members.length ||
    !Number.isSafeInteger(totalAttendances) ||
    totalAttendances !== result.totalAttendances
  )
    throw new RangeError('출석 집계 합계를 확인해주세요.')
  return { branchId, today, startDate, endDate, members, totalAttendances }
}

/** 조회 조건과 일치하는 회원별 집계 응답을 외부 입력에서 검증한다. */
export function parseAttendanceMembers(
  value: unknown,
  branchId: string,
  selection: AttendanceRangeSelection,
  q: string,
  includeExpired: boolean,
  selectedMemberId?: string,
  productIds: string[] = [],
): AttendanceMembers {
  const result = record(value)
  const today = addDays(text(result.today), 0)
  const { startDate, endDate } = resolveAttendanceRange(selection, today)
  if (
    result.branchId !== branchId ||
    result.startDate !== startDate ||
    result.endDate !== endDate ||
    result.q !== q.trim() ||
    result.includeExpired !== includeExpired ||
    ['pagination', 'page', 'pageSize', 'hasMore'].some((key) => key in result) ||
    !Array.isArray(result.members)
  )
    throw new RangeError('출석 회원 조회 범위를 확인해주세요.')
  if (productIds.length !== 0 || result.productIds !== undefined) {
    if (
      !Array.isArray(result.productIds) ||
      result.productIds.length !== productIds.length ||
      result.productIds.some((id, index) => id !== productIds[index])
    )
      throw new RangeError('회원권 상품 조회 조건이 일치하지 않습니다.')
  }
  const rows: unknown[] = result.members
  const members = rows.map((value) => {
    const row = record(value)
    const memberId = text(row.memberId)
    const name = text(row.name)
    const phoneLast4 = text(row.phoneLast4)
    const status = MEMBER_STATES.find((state) => state === row.status)
    if (
      !memberId.trim() ||
      !name.trim() ||
      !/^\d{4}$/.test(phoneLast4) ||
      typeof row.count !== 'number' ||
      !Number.isSafeInteger(row.count) ||
      row.count < 1 ||
      typeof row.expired !== 'boolean' ||
      (row.status !== undefined && (!status || (status === 'expired') !== row.expired)) ||
      (!includeExpired && row.expired)
    )
      throw new RangeError('출석 회원 집계를 확인해주세요.')
    return {
      ...parseSortFields(row),
      memberId,
      name,
      phoneLast4,
      count: row.count,
      expired: row.expired,
      ...(status ? { status } : {}),
      ...(row.contract === undefined ? {} : { contract: parseAttendanceContract(row.contract) }),
    }
  })
  if (new Set(members.map((member) => member.memberId)).size !== members.length)
    throw new RangeError('출석 회원이 중복됐습니다.')
  const excluded = result.excludedSelectedMemberId
  if (
    (selectedMemberId === undefined && 'excludedSelectedMemberId' in result) ||
    (selectedMemberId !== undefined && excluded !== null && excluded !== selectedMemberId) ||
    (excluded !== null &&
      excluded !== undefined &&
      (includeExpired || members.some((member) => member.memberId === excluded)))
  )
    throw new RangeError('선택 회원의 만료 제외 상태를 확인해주세요.')
  const excludedProduct = result.excludedSelectedProductMemberId
  if (
    excludedProduct !== undefined &&
    (!productIds.length ||
      !selectedMemberId ||
      excludedProduct !== selectedMemberId ||
      excluded !== null ||
      members.some((member) => member.memberId === excludedProduct))
  )
    throw new RangeError('선택 회원의 상품 제외 상태를 확인해주세요.')
  return {
    branchId,
    today,
    startDate,
    endDate,
    q: q.trim(),
    includeExpired,
    ...(productIds.length ? { productIds } : {}),
    members,
    ...(typeof excludedProduct === 'string'
      ? { excludedSelectedProductMemberId: excludedProduct }
      : {}),
    ...(selectedMemberId !== undefined
      ? { excludedSelectedMemberId: excluded === null ? null : selectedMemberId }
      : {}),
  }
}

/** 선택한 회원의 같은 기간 전체 출석을 확인하고 다른 회원·페이지 응답을 거절한다. */
export function parseAttendanceMemberRange(
  value: unknown,
  branchId: string,
  memberId: string,
  selection: AttendanceRangeSelection,
): AttendanceMemberRange {
  const result = record(value)
  const range = parseAttendanceRange(result, branchId, selection)
  if (result.memberId !== memberId || range.entries.some((entry) => entry.memberId !== memberId))
    throw new RangeError('회원 출석 조회 범위를 확인해주세요.')
  return { ...range, memberId }
}

/** 회원 상세의 전체 출석만 허용하며 이전 페이지 응답을 거절한다. */
export function parseAttendanceList(
  value: unknown,
  branchId: string,
  memberId: string | null,
  date: string | null,
): AttendanceList {
  const result = record(value)
  if (
    ['pagination', 'page', 'pageSize', 'hasMore'].some((key) => key in result) ||
    result.branchId !== branchId ||
    result.memberId !== memberId ||
    result.date !== date ||
    !Array.isArray(result.entries)
  )
    throw new RangeError('출석 조회 범위를 확인해주세요.')
  const entries: unknown[] = result.entries
  const parsed = entries.map((value) => {
    const row = parseAttendanceEntry(value)
    if ((memberId && row.memberId !== memberId) || (date && row.attendanceDate !== date))
      throw new RangeError('출석 기록을 확인해주세요.')
    return row
  })
  rejectDuplicateAttendances(parsed)
  return { branchId, memberId, date, today: addDays(text(result.today), 0), entries: parsed }
}

export type ManualAttendance = { reason: string }
export type AttendanceCorrection = { version: number; checkedInAt: string; reason: string }
export type AttendanceReceipt = {
  branchId: string
  attendanceId: string
  attendanceDate: string
  checkedInAt: string
  version: number
  outcome: 'created' | 'already_checked_in' | 'corrected'
  replayed: boolean
}
const REASON_MAX_LENGTH = 2000

/** 관리자 출석에는 공백이 아닌 필수 사유만 허용하며 임의의 날짜·회원권 예외를 받지 않는다. */
export function parseManualAttendance(value: unknown): ManualAttendance {
  const input = record(value)
  if (
    Object.keys(input).length !== 1 ||
    typeof input.reason !== 'string' ||
    !input.reason.trim() ||
    input.reason.length > REASON_MAX_LENGTH
  )
    throw new RangeError('출석 사유를 입력해주세요.')
  return { reason: input.reason.trim() }
}

/** 정정은 출석 버전·확정 UTC 시각·사유만 받으며 회원·날짜·경로 변경은 허용하지 않는다. */
export function parseAttendanceCorrection(value: unknown): AttendanceCorrection {
  const input = record(value)
  if (
    Object.keys(input).length !== 3 ||
    typeof input.version !== 'number' ||
    !Number.isSafeInteger(input.version) ||
    input.version < 1 ||
    input.version >= Number.MAX_SAFE_INTEGER ||
    typeof input.checkedInAt !== 'string' ||
    !Number.isFinite(Date.parse(input.checkedInAt)) ||
    new Date(input.checkedInAt).toISOString() !== input.checkedInAt
  )
    throw new RangeError('출석 정정 입력을 확인해주세요.')
  return {
    version: input.version,
    checkedInAt: input.checkedInAt,
    ...parseManualAttendance({ reason: input.reason }),
  }
}

/** 저장 확인은 최초 결과의 ID·시각·버전과 재확인 여부를 갖춘 응답만 허용한다. */
export function parseAttendanceReceipt(value: unknown, branchId: string): AttendanceReceipt {
  const result = record(value)
  const attendanceDate = addDays(text(result.attendanceDate), 0)
  const checkedInAt = text(result.checkedInAt)
  if (
    result.branchId !== branchId ||
    !text(result.attendanceId) ||
    typeof result.version !== 'number' ||
    !Number.isSafeInteger(result.version) ||
    result.version < 1 ||
    typeof result.replayed !== 'boolean' ||
    !['created', 'already_checked_in', 'corrected'].includes(String(result.outcome)) ||
    !Number.isFinite(Date.parse(checkedInAt)) ||
    new Date(checkedInAt).toISOString() !== checkedInAt ||
    todayInSeoul(new Date(checkedInAt)) !== attendanceDate
  )
    throw new RangeError('출석 저장 결과를 확인해주세요.')
  if (
    result.outcome !== 'created' &&
    result.outcome !== 'already_checked_in' &&
    result.outcome !== 'corrected'
  )
    throw new RangeError('출석 결과를 확인해주세요.')
  return {
    branchId,
    attendanceId: text(result.attendanceId),
    attendanceDate,
    checkedInAt,
    version: result.version,
    outcome: result.outcome,
    replayed: result.replayed,
  }
}

export type AttendanceChange = {
  id: string
  attendanceId: string
  operation: 'attendance.created' | 'attendance.corrected'
  beforeJson: string | null
  afterJson: string
  reason: string
  recordedById: string | null
  recordedBy: string
  recordedAt: string
}
export type AttendanceChanges = {
  branchId: string
  memberId: string
  entries: AttendanceChange[]
}

/** 변경 이력의 대상·사유·처리자와 전후 원문을 검증하여 정정을 확인할 때 사용한다. */
export function parseAttendanceChanges(
  value: unknown,
  branchId: string,
  memberId: string,
): AttendanceChanges {
  const result = record(value)
  if (
    result.branchId !== branchId ||
    result.memberId !== memberId ||
    !Array.isArray(result.entries) ||
    ['pagination', 'page', 'pageSize', 'hasMore'].some((key) => key in result)
  )
    throw new RangeError('출석 변경 이력 범위를 확인해주세요.')
  const entries: unknown[] = result.entries
  const parsed = entries.map((value): AttendanceChange => {
    const row = record(value)
    if (row.operation !== 'attendance.created' && row.operation !== 'attendance.corrected')
      throw new RangeError('출석 변경 종류를 확인해주세요.')
    const beforeJson = row.beforeJson === null ? null : text(row.beforeJson),
      afterJson = text(row.afterJson)
    const after = record(JSON.parse(afterJson))
    if (
      (after.memberId !== undefined && after.memberId !== memberId) ||
      (after.id ?? after.attendanceId) !== row.attendanceId ||
      (row.operation === 'attendance.corrected' &&
        (!beforeJson || record(JSON.parse(beforeJson)).memberId !== memberId))
    )
      throw new RangeError('출석 변경 대상을 확인해주세요.')
    attendanceAuditTime(beforeJson)
    attendanceAuditTime(afterJson)
    const recordedAt = text(row.recordedAt)
    if (!Number.isFinite(Date.parse(recordedAt)))
      throw new RangeError('출석 변경 시각을 확인해주세요.')
    return {
      id: text(row.id),
      attendanceId: text(row.attendanceId),
      operation: row.operation,
      beforeJson,
      afterJson,
      reason: text(row.reason),
      recordedById: row.recordedById === null ? null : text(row.recordedById),
      recordedBy: text(row.recordedBy),
      recordedAt,
    }
  })
  if (
    parsed.some((entry) => !entry.id.trim() || !entry.attendanceId.trim()) ||
    new Set(parsed.map((entry) => entry.id)).size !== parsed.length
  )
    throw new RangeError('출석 변경 이력 ID를 확인해주세요.')
  return { branchId, memberId, entries: parsed }
}

const koreanTimeInput = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Seoul',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
})

/** 저장 UTC 시각을 정정 입력용 한국 시각으로 변환한다. */
export function attendanceTimeInput(instant: string) {
  return koreanTimeInput.format(new Date(instant))
}

/** 같은 한국 날짜의 정정 시각을 검증하여 서버 전송용 UTC로 변환한다. */
export function attendanceCorrectionInstant(date: string, time: string) {
  const validDate = addDays(date, 0)
  if (!/^([01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/.test(time))
    throw new RangeError('출석 시각을 확인해주세요.')
  return new Date(`${validDate}T${time}+09:00`).toISOString()
}

/** 감사 원문에서 출석 시각만 추출하여 관리자가 변경 전후를 확인할 때 사용한다. */
export function attendanceAuditTime(snapshot: string | null) {
  if (!snapshot) return null
  const row = record(JSON.parse(snapshot))
  const checkedInAt = text(row.checkedInAt)
  if (!Number.isFinite(Date.parse(checkedInAt)))
    throw new RangeError('출석 감사 시각을 확인해주세요.')
  return checkedInAt
}
