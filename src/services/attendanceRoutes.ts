import type { LoaderFunctionArgs } from 'react-router'
import {
  parseAttendanceRangeSearch,
  type AttendanceMemberRange,
  type AttendanceRange,
  type AttendanceRangeSelection,
  type AttendanceSummary,
} from '../domain/adminAttendance'
import {
  DEFAULT_ATTENDANCE_PAGE_MEMBER_FILTERS,
  matchesAttendanceMemberRange,
  parseAttendanceProductIds,
  type AttendanceMemberFilters,
  type AttendanceMembersQueryResult,
} from '../domain/attendanceMembers'
import {
  loadAttendanceRange,
  loadAttendanceSummary,
  loadMemberAttendanceRange,
} from './adminAttendance'
import { loadAdminRouteQuery, type AdminRouteData } from './adminRouteData'
import { loadAttendanceMembers } from './attendanceMembers'

export type AttendanceRouteResource = 'full' | 'summary' | 'member' | 'members'
type AttendanceRouteQuery = {
  resource: AttendanceRouteResource
  selection: AttendanceRangeSelection
  revision: number
  memberId?: string
  filters?: AttendanceMemberFilters
  selectedMemberId?: string
}
type AttendanceRouteMetadata = AttendanceRouteQuery & { queryKey: string }
export type AttendanceRouteData = AttendanceRouteMetadata &
  (
    | (AdminRouteData<AttendanceRange> & { resource: 'full' })
    | (AdminRouteData<AttendanceSummary> & { resource: 'summary' })
    | (AdminRouteData<AttendanceMemberRange> & { resource: 'member' })
    | (AdminRouteData<AttendanceMembersQueryResult> & { resource: 'members' })
  )

/** 내부 조회 세대는 SPA loader의 결과 대조에만 사용하고 업무 API에는 전달하지 않는다. */
export function attendanceRouteSearch({
  resource,
  selection,
  revision,
  memberId,
  filters,
  selectedMemberId,
}: AttendanceRouteQuery): string {
  const query = new URLSearchParams({ resource, revision: String(revision), ...selection })
  if (memberId) query.set('memberId', memberId)
  if (resource === 'members') {
    query.set('q', filters?.q.trim() ?? '')
    query.set(
      'includeExpired',
      String(filters?.includeExpired ?? DEFAULT_ATTENDANCE_PAGE_MEMBER_FILTERS.includeExpired),
    )
    if (filters?.productIds?.length) query.set('productIds', filters.productIds.join(','))
    if (selectedMemberId) query.set('selectedMemberId', selectedMemberId)
  }
  return query.toString()
}

function parseRouteQuery(search: URLSearchParams): AttendanceRouteQuery {
  if (
    [
      'resource',
      'revision',
      'memberId',
      'q',
      'includeExpired',
      'selectedMemberId',
      'productIds',
    ].some((key) => search.getAll(key).length > 1)
  )
    throw new RangeError('출석 조회 조건을 확인해주세요.')
  const resource = search.get('resource') ?? 'members'
  if (
    resource !== 'full' &&
    resource !== 'summary' &&
    resource !== 'member' &&
    resource !== 'members'
  )
    throw new RangeError('출석 조회 조건을 확인해주세요.')
  const revision = search.get('revision') ?? '0'
  if (!/^(0|[1-9]\d*)$/.test(revision) || !Number.isSafeInteger(Number(revision)))
    throw new RangeError('출석 조회 조건을 확인해주세요.')
  const memberId = search.get('memberId') ?? undefined
  if (resource === 'member' && !memberId?.trim())
    throw new RangeError('출석 조회 회원을 확인해주세요.')
  if (resource !== 'member' && memberId !== undefined)
    throw new RangeError('출석 조회 조건을 확인해주세요.')
  if (
    resource !== 'members' &&
    (search.has('q') || search.has('includeExpired') || search.has('productIds'))
  )
    throw new RangeError('출석 조회 조건을 확인해주세요.')
  const selectedMemberId = search.get('selectedMemberId') ?? undefined
  if (selectedMemberId !== undefined && (resource !== 'members' || !selectedMemberId.trim()))
    throw new RangeError('출석 조회 회원을 확인해주세요.')
  const includeExpired =
    search.get('includeExpired') ?? String(DEFAULT_ATTENDANCE_PAGE_MEMBER_FILTERS.includeExpired)
  if (includeExpired !== 'true' && includeExpired !== 'false')
    throw new RangeError('만료 회원 포함 조건을 확인해주세요.')
  const selection = new URLSearchParams(search)
  selection.delete('resource')
  selection.delete('revision')
  selection.delete('memberId')
  selection.delete('q')
  selection.delete('includeExpired')
  selection.delete('selectedMemberId')
  selection.delete('productIds')
  selection.delete('sort')
  const productIds = parseAttendanceProductIds(search.get('productIds'))
  return {
    resource,
    revision: Number(revision),
    memberId,
    ...(selectedMemberId ? { selectedMemberId } : {}),
    ...(resource === 'members'
      ? {
          filters: {
            q: (search.get('q') ?? '').trim(),
            includeExpired: includeExpired === 'true',
            ...(productIds.length ? { productIds } : {}),
          },
        }
      : {}),
    selection: parseAttendanceRangeSearch(selection),
  }
}

const ATTENDANCE_SYNC_ATTEMPTS = 2

/** 선택이 결과에 남으면 같은 기간 상세까지 확인한 뒤 목록과 함께 성공으로 반환한다. */
async function loadMembersWithSelection(
  query: AttendanceRouteQuery,
  branchId: string,
  version: number,
  signal: AbortSignal,
): Promise<AttendanceMembersQueryResult> {
  let selection = query.selection
  for (let attempt = 0; attempt < ATTENDANCE_SYNC_ATTEMPTS; attempt += 1) {
    const result = await loadAttendanceMembers(
      branchId,
      selection,
      query.filters ?? DEFAULT_ATTENDANCE_PAGE_MEMBER_FILTERS,
      version,
      signal,
      query.selectedMemberId,
    )
    signal.throwIfAborted()
    const selected = result.members.find((member) => member.memberId === query.selectedMemberId)
    if (!selected) return result
    const range = { startDate: result.startDate, endDate: result.endDate }
    const selectedAttendance = await loadMemberAttendanceRange(
      branchId,
      selected.memberId,
      range,
      version,
      signal,
    )
    signal.throwIfAborted()
    if (matchesAttendanceMemberRange(selected, result, selectedAttendance))
      return { ...result, selectedAttendance }
    selection = range
  }
  throw new RangeError('출석 기준일 또는 횟수가 변경되었습니다. 다시 불러와 확인해주세요.')
}

/** 초기 회원별 출석은 준비 후 전환하고 후속 조회는 자원별 fetcher로 독립 실행한다. */
export async function loadAttendanceRoute({
  request,
  context,
  params,
}: LoaderFunctionArgs): Promise<AttendanceRouteData> {
  let query: AttendanceRouteQuery = {
    resource: 'members',
    selection: { period: 'today' },
    revision: 0,
  }
  let inputError: string | undefined
  try {
    query = parseRouteQuery(new URL(request.url).searchParams)
  } catch (error) {
    inputError = error instanceof Error ? error.message : '출석 조회 조건을 확인해주세요.'
  }
  const metadata = { ...query, queryKey: attendanceRouteSearch(query) }
  const options = {
    request,
    context,
    branchSlug: params.branchSlug,
    resource: `attendance-${query.resource}`,
    errorMessage: '출석 기록을 불러오지 못했습니다. 조회를 다시 눌러주세요.',
  }
  if (query.resource === 'members') {
    const filters = query.filters ?? DEFAULT_ATTENDANCE_PAGE_MEMBER_FILTERS
    const data = await loadAdminRouteQuery({
      ...options,
      load: ({ branchId, version, signal }) => {
        if (inputError) throw new RangeError(inputError)
        return loadMembersWithSelection(query, branchId, version, signal)
      },
    })
    return { ...data, ...metadata, filters, resource: 'members' }
  }
  if (query.resource === 'summary') {
    const data = await loadAdminRouteQuery({
      ...options,
      load: ({ branchId, version, signal }) => {
        if (inputError) throw new RangeError(inputError)
        return loadAttendanceSummary(branchId, query.selection, version, signal)
      },
    })
    return { ...data, ...metadata, resource: 'summary' }
  }
  if (query.resource === 'member') {
    const memberId = query.memberId
    const data = await loadAdminRouteQuery({
      ...options,
      load: ({ branchId, version, signal }) => {
        if (inputError) throw new RangeError(inputError)
        if (!memberId) throw new RangeError('출석 조회 회원을 확인해주세요.')
        return loadMemberAttendanceRange(branchId, memberId, query.selection, version, signal)
      },
    })
    return { ...data, ...metadata, resource: 'member' }
  }
  const data = await loadAdminRouteQuery({
    ...options,
    load: ({ branchId, version, signal }) => {
      if (inputError) throw new RangeError(inputError)
      return loadAttendanceRange(branchId, query.selection, version, signal)
    },
  })
  return { ...data, ...metadata, resource: 'full' }
}
