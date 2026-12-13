import type { createBrowserRouter } from 'react-router'
import { isAdminNavigation } from './adminRouteNavigation'
import { isMemberFilterNavigation } from './adminInPageNavigation'

const SCROLL_ROUNDING_RESERVE_PX = 2

/** 이동 중 업무 트리가 짧아져도 현재 스크롤을 유지하고 구독 종료 시 복원한다. */
export function preserveAdminNavigationScroll(router: ReturnType<typeof createBrowserRouter>) {
  let previousBodyMinHeight: string | undefined
  function restore() {
    if (previousBodyMinHeight === undefined) return
    document.body.style.minHeight = previousBodyMinHeight
    previousBodyMinHeight = undefined
  }
  const unsubscribe = router.subscribe((state) => {
    const protectedMove = isAdminNavigation(state.navigation)
    if (!protectedMove) {
      restore()
      return
    }
    if (previousBodyMinHeight !== undefined) return
    const { scrollY, innerHeight } = window
    if (
      scrollY <= 0 &&
      isMemberFilterNavigation(state.location.pathname, state.navigation.location)
    )
      return
    previousBodyMinHeight = document.body.style.minHeight
    document.body.style.minHeight = `${scrollY + innerHeight + SCROLL_ROUNDING_RESERVE_PX}px`
  })
  return () => {
    unsubscribe()
    restore()
  }
}
