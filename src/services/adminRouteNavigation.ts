import { matchRoutes, type Location, type RouteObject } from 'react-router'
import { ADMIN_BRANCH_ROUTE_ID } from '../config/adminNavigation'

let routes: RouteObject[] = []

/** 실제 Router의 라우트 설정을 이용해 보호 이동과 공개 경로를 구분한다. */
export function configureAdminRouteNavigation(value: RouteObject[]) {
  routes = value
}

function navigationMatches(navigation: { state: string; location?: Location }) {
  if (navigation.state === 'idle' || !navigation.location) return []
  return matchRoutes(routes, navigation.location) ?? []
}

export function isAdminNavigation(navigation: { state: string; location?: Location }): boolean {
  return navigationMatches(navigation).some((match) => match.route.id === 'admin-auth')
}

/** 진행 중인 실제 지점 라우트의 정규화된 목적지다. 배정 여부는 호출자가 확인한다. */
export function getAdminNavigationBranchSlug(navigation: { state: string; location?: Location }) {
  return navigationMatches(navigation).find((match) => match.route.id === ADMIN_BRANCH_ROUTE_ID)
    ?.params.branchSlug
}

/** 접근 안내에서 이동한 경우에만 도착한 안전한 영역에 초점을 이어간다. */
export function isAccessNoticeDestination(state: unknown): boolean {
  return Boolean(
    state &&
    typeof state === 'object' &&
    'focusFromAccessNotice' in state &&
    state.focusFromAccessNotice === true,
  )
}
