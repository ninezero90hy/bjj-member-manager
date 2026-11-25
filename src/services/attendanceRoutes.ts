import type { LoaderFunctionArgs } from 'react-router'
import {
  parseAttendanceRangeSearch,
  type AttendanceMemberRange,
  type AttendanceRange,
  type AttendanceRangeSelection,
  type AttendanceSummary,
} from '../domain/adminAttendance'
import {
  loadAttendanceRange,
  loadAttendanceSummary,
  loadMemberAttendanceRange,
} from './adminAttendance'
import { loadAdminRouteQuery, type AdminRouteData } from './adminRouteData'

export type AttendanceRouteResource = 'full' | 'summary' | 'member'
type AttendanceRouteQuery = {
  resource: AttendanceRouteResource
  selection: AttendanceRangeSelection
  revision: number
  memberId?: string
}
type AttendanceRouteMetadata = AttendanceRouteQuery & { queryKey: string }
export type AttendanceRouteData = AttendanceRouteMetadata &
  (
    | (AdminRouteData<AttendanceRange> & { resource: 'full' })
    | (AdminRouteData<AttendanceSummary> & { resource: 'summary' })
    | (AdminRouteData<AttendanceMemberRange> & { resource: 'member' })
  )

/** 내부 조회 세대는 SPA loader의 결과 대조에만 사용하고 업무 API에는 전달하지 않는다. */
export function attendanceRouteSearch({
  resource,
  selection,
  revision,
  memberId,
}: AttendanceRouteQuery): string {
  const query = new URLSearchParams({ resource, revision: String(revision), ...selection })
  if (memberId) query.set('memberId', memberId)
  return query.toString()
}

function parseRouteQuery(search: URLSearchParams): AttendanceRouteQuery {
  if (['resource', 'revision', 'memberId'].some((key) => search.getAll(key).length > 1))
    throw new RangeError('출석 조회 조건을 확인해주세요.')
  const resource = search.get('resource') ?? 'summary'
  if (resource !== 'full' && resource !== 'summary' && resource !== 'member')
    throw new RangeError('출석 조회 조건을 확인해주세요.')
  const revision = search.get('revision') ?? '0'
  if (!/^(0|[1-9]\d*)$/.test(revision) || !Number.isSafeInteger(Number(revision)))
    throw new RangeError('출석 조회 조건을 확인해주세요.')
  const memberId = search.get('memberId') ?? undefined
  if (resource === 'member' && !memberId?.trim())
    throw new RangeError('출석 조회 회원을 확인해주세요.')
  if (resource !== 'member' && memberId !== undefined)
    throw new RangeError('출석 조회 조건을 확인해주세요.')
  const selection = new URLSearchParams(search)
  selection.delete('resource')
  selection.delete('revision')
  selection.delete('memberId')
  return {
    resource,
    revision: Number(revision),
    memberId,
    selection: parseAttendanceRangeSearch(selection),
  }
}

/** 초기 회원별 출석은 준비 후 전환하고 후속 조회는 자원별 fetcher로 독립 실행한다. */
export async function loadAttendanceRoute({
  request,
  params,
}: LoaderFunctionArgs): Promise<AttendanceRouteData> {
  let query: AttendanceRouteQuery = {
    resource: 'summary',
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
    branchSlug: params.branchSlug,
    resource: `attendance-${query.resource}`,
    errorMessage: '출석 기록을 불러오지 못했습니다. 조회를 다시 눌러주세요.',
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
