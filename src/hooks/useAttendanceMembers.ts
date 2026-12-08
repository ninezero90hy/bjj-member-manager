import { useLoaderData } from 'react-router'
import type { AttendanceRangeSelection } from '../domain/adminAttendance'
import {
  ATTENDANCE_PRODUCT_FILTER_ERROR,
  type AttendanceMemberFilters,
  type AttendanceMembersQueryResult,
} from '../domain/attendanceMembers'
import { attendanceRouteSearch, type AttendanceRouteData } from '../services/attendanceRoutes'
import { useAdminRouteFetcher } from './useAdminRouteFetcher'
import { useBranch } from './useBranch'

/** 초안과 분리한 적용 조건·지점·권한·조회 세대에 일치하는 서버 목록만 표시한다. */
export function useAttendanceMembers(
  branchId: string,
  selection: AttendanceRangeSelection,
  filters: AttendanceMemberFilters,
  revision: number,
  enabled = true,
  selectedMemberId?: string,
) {
  const branch = useBranch()
  const loaded = useLoaderData<AttendanceRouteData>()
  const queryKey = attendanceRouteSearch({
    resource: 'members',
    selection,
    filters,
    revision,
    selectedMemberId,
  })
  const initial = loaded.resource === 'members' && loaded.queryKey === queryKey ? loaded : undefined
  const state = useAdminRouteFetcher<AttendanceMembersQueryResult>({
    branchId,
    href: `/admin/${branch.slug}/attendance?${queryKey}`,
    queryKey,
    enabled,
    initial,
  })
  if (state.error === ATTENDANCE_PRODUCT_FILTER_ERROR)
    return { ...state, invalidProductFilter: true }
  if (state.error)
    return {
      ...state,
      invalidProductFilter: false,
      error: '출석 기록을 불러오지 못했습니다. 조회를 다시 눌러주세요.',
    }
  return { ...state, invalidProductFilter: false }
}
