import type { AttendanceRangeSelection } from '../domain/adminAttendance'
import { attendanceRouteSearch, type AttendanceRouteResource } from '../services/attendanceRoutes'
import { useAdminRouteFetcher, type AdminRouteFetcherData } from './useAdminRouteFetcher'
import { useBranch } from './useBranch'

/** 적용 기간·회원·조회 세대에 맞는 자료만 독립 fetcher에서 표시한다. */
export function useAttendancePeriodQuery<Result extends { today: string }>(
  branchId: string,
  selection: AttendanceRangeSelection,
  revision: number,
  enabled: boolean,
  resource: AttendanceRouteResource,
  memberId?: string,
  initial?: AdminRouteFetcherData<Result>,
) {
  const branch = useBranch()
  const queryKey = attendanceRouteSearch({ resource, selection, revision, memberId })
  const state = useAdminRouteFetcher<Result>({
    branchId,
    href: `/admin/${branch.slug}/attendance?${queryKey}`,
    queryKey,
    enabled,
    initial,
  })
  if (state.error)
    return {
      ...state,
      error: '출석 기록을 불러오지 못했습니다. 조회를 다시 눌러주세요.',
    }
  return state
}
