import type { createBrowserRouter } from 'react-router'
import { adminSession } from './adminSession'
import { clearMemberFilterNavigation } from './adminInPageNavigation'
import { preserveAdminNavigationScroll } from './adminNavigationScroll'

/** Router의 이동 완료와 구독 정리를 한 수명으로 관리한다. */
export function observeAdminNavigation(router: ReturnType<typeof createBrowserRouter>) {
  const unsubscribeScroll = preserveAdminNavigationScroll(router)
  const unsubscribe = router.subscribe((state) => {
    if (state.navigation.state !== 'idle') return
    const loaded = state.loaderData['admin-auth']
    if (
      loaded &&
      typeof loaded === 'object' &&
      'epoch' in loaded &&
      typeof loaded.epoch === 'number'
    )
      adminSession.commitNavigation(loaded.epoch)
    clearMemberFilterNavigation()
  })
  return () => {
    unsubscribe()
    unsubscribeScroll()
  }
}
