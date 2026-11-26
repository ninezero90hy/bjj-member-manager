import type { Page } from '@playwright/test'

/** Test-only React fiber lookup. Emits only allowlisted router activity states. */
export async function installRouterProbe(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    type RouterState = { navigation?: { state?: unknown }; revalidation?: unknown }
    type Router = { state: RouterState; subscribe: (callback: (state: RouterState) => void) => () => void }
    type Fiber = { child?: Fiber | null; sibling?: Fiber | null; stateNode?: { current?: Fiber }; memoizedProps?: { router?: unknown } | null }
    type Sample = { at: number; navigation: string; revalidation: string }
    const root = document.getElementById('root')
    const holder = window as unknown as { __section9RouterRead?: () => Sample }
    if (!root) return false
    const keys = Object.keys(root).filter((key) => key.startsWith('__reactContainer$'))
    if (keys.length !== 1) return false
    const fiber = (root as unknown as Record<string, unknown>)[keys[0]] as Fiber | null
    const current = fiber?.stateNode?.current ?? fiber
    if (!current) return false
    const nodes: Fiber[] = [current]
    const visited = new Set<Fiber>()
    const candidates = new Set<Router>()
    while (nodes.length && visited.size < 10_000) {
      const node = nodes.pop()
      if (!node || visited.has(node)) continue
      visited.add(node)
      if (node.child) nodes.push(node.child)
      if (node.sibling) nodes.push(node.sibling)
      const possible = node.memoizedProps?.router
      if (typeof possible !== 'object' || possible === null) continue
      const router = possible as Partial<Router>
      const navigation = router.state?.navigation?.state
      const revalidation = router.state?.revalidation
      if (typeof router.subscribe === 'function' && typeof navigation === 'string' && ['idle', 'loading', 'submitting'].includes(navigation) && typeof revalidation === 'string' && ['idle', 'loading'].includes(revalidation)) candidates.add(router as Router)
    }
    if (nodes.length || candidates.size !== 1) return false
    const router = [...candidates][0]
    holder.__section9RouterRead = () => {
      try {
        const navigation = router.state.navigation?.state
        const revalidation = router.state.revalidation
        return {
          at: Date.now(),
          navigation: typeof navigation === 'string' && ['idle', 'loading', 'submitting'].includes(navigation) ? navigation : 'not-exposed',
          revalidation: typeof revalidation === 'string' && ['idle', 'loading'].includes(revalidation) ? revalidation : 'not-exposed',
        }
      } catch {
        return { at: Date.now(), navigation: 'not-exposed', revalidation: 'not-exposed' }
      }
    }
    return true
  })
}
