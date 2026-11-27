import { matchRoutes, type Location, type RouteObject } from 'react-router'

let routes: RouteObject[] = []

/** 실제 Router의 라우트 설정을 이용해 보호 이동과 공개 경로를 구분한다. */
export function configureAdminRouteNavigation(value: RouteObject[]) {
  routes = value
}

export function isAdminNavigation(navigation: { state: string; location?: Location }): boolean {
  if (navigation.state === 'idle' || !navigation.location) return false
  return Boolean(
    matchRoutes(routes, navigation.location)?.some((match) => match.route.id === 'admin-auth'),
  )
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

/** 현재 업무 제목은 Router가 실제로 매칭한 경로를 기준으로 보존한다. */
export function adminPageTitle(location: Location): string {
  const path = matchRoutes(routes, location)?.at(-1)?.route.path
  if (path === 'members' || path === 'members/:memberId') return '회원 관리'
  if (path === 'attendance') return '출석 기록'
  if (path === 'settings') return '기본 설정'
  if (path === 'development') return '개발 기능'
  return '도장 현황'
}
