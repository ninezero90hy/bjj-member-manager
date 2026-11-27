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
