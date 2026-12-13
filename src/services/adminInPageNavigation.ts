/** 현재 지점의 목록 검색 조건만 상세 화면의 복귀 링크에 사용한다. */
export function memberListReturnSearch(pathname: string, state: unknown): string {
  if (!state || typeof state !== 'object' || !('memberList' in state)) return ''
  const list = state.memberList
  if (!list || typeof list !== 'object' || !('pathname' in list) || list.pathname !== pathname)
    return ''
  if (!('search' in list) || typeof list.search !== 'string' || !list.search.startsWith('?'))
    return ''
  return list.search
}

type Intent = { token: string; pathname: string; search: string }
let current: Intent | undefined

/** 같은 회원 목록의 화면 입력에서 시작한 URL 갱신만 식별한다. */
export function beginMemberFilterNavigation(pathname: string, search: string) {
  current = { token: crypto.randomUUID(), pathname, search }
  return { memberFilterIntent: current.token }
}

export function isMemberFilterNavigation(
  fromPathname: string,
  location: { pathname: string; search: string; state: unknown } | undefined,
) {
  if (!current || !location || !location.state || typeof location.state !== 'object') return false
  if (!('memberFilterIntent' in location.state)) return false
  return (
    location.state.memberFilterIntent === current.token &&
    fromPathname === current.pathname &&
    location.pathname === current.pathname &&
    location.search === current.search
  )
}

/** 완료·취소 후 기록된 history state로 인증을 생략할 수 없게 한다. */
export function clearMemberFilterNavigation() {
  current = undefined
}
