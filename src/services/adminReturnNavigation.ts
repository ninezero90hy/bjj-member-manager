import { useSyncExternalStore } from 'react'
import { createPath, parsePath, type createBrowserRouter } from 'react-router'
import { adminSession, type AuthState } from './adminSession'
import { GENERAL_ADMIN_PATHS } from '../config/adminNavigation'

type Router = ReturnType<typeof createBrowserRouter>
type ReturnLayout = {
  headerHeight?: number
  accountWidth?: number
  accountHeight?: number
  shellMinHeight?: number
  windowScrollY?: number
  menuScrollTop?: number
  utilityHeight?: number
}
type ReturnCycle = {
  epoch: number
  branchId: string
  branchSlug: string
  locationKey: string
  navigationKey?: string
  destination?: string
  approved: boolean
  restoreFocus: boolean
  accountMenuSpace: boolean
  layout?: ReturnLayout
}

type ReturnAccess = { adminId: string; version: number; role: string }

let router: Router | undefined
let cycle: ReturnCycle | undefined
let access: ReturnAccess | undefined
const listeners = new Set<() => void>()

function publish() {
  for (const listener of listeners) listener()
}

function setCycle(next: ReturnCycle | undefined) {
  cycle = next
  if (!next) access = undefined
  publish()
}

/** 복귀 확인의 권한 비교 정보와 일반 메뉴 의도를 메모리에 보관한다. */
export function beginAdminReturn(restoreFocus = false, layout?: ReturnLayout) {
  const state = adminSession.getSnapshot()
  if (!router || state.mode !== 'authenticated' || !state.session) return
  const match = /^\/admin\/([^/]+)(?:\/|$)/u.exec(router.state.location.pathname)
  const branch = state.session.dojos.find((dojo) => dojo.slug === match?.[1])
  if (!branch) return
  access = {
    adminId: state.session.admin.id,
    version: state.session.admin.version,
    role: state.session.admin.role,
  }
  setCycle({
    epoch: state.epoch + 1,
    branchId: branch.id,
    branchSlug: branch.slug,
    locationKey: router.state.location.key,
    navigationKey: router.state.navigation.location?.key,
    approved: false,
    restoreFocus,
    accountMenuSpace: state.session.admin.role === 'super_admin',
    layout,
  })
}

/** 관리자 화면이 복귀 확인과 보류 메뉴 상태를 구독할 때 사용한다. */
export function useAdminReturn() {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => cycle,
  )
}

/** 클릭 시점에 인증 상태를 확인해 같은 지점의 일반 메뉴만 보류한다. */
export function deferAdminMenu(destination: string): boolean {
  if (!cycle || cycle.approved || adminSession.getSnapshot().epoch !== cycle.epoch) return false
  const allowed = Object.values(GENERAL_ADMIN_PATHS).map(
    (suffix) => `/admin/${cycle?.branchSlug}${suffix}`,
  )
  if (!allowed.includes(destination)) return false
  setCycle({ ...cycle, destination })
  return true
}

function sameAccess(state: AuthState, current: ReturnCycle, expected: ReturnAccess) {
  return (
    state.mode === 'authenticated' &&
    state.epoch === current.epoch &&
    state.session?.admin.id === expected.adminId &&
    state.session.admin.version === expected.version &&
    state.session.admin.role === expected.role &&
    state.session.dojos.some(
      (dojo) => dojo.id === current.branchId && dojo.slug === current.branchSlug,
    )
  )
}

/** Router 재검증 전에 최신 의도를 승인하거나 이전 이동을 취소한다. */
export function confirmAdminReturn(state: AuthState) {
  if (!router || !cycle || state.mode === 'loading') return
  const current = cycle
  if (!access || !sameAccess(state, current, access)) {
    setCycle(undefined)
    if (router.state.navigation.location) {
      if (state.mode === 'authenticated' && router.state.navigation.historyAction === 'POP') return
      const location =
        router.state.navigation.historyAction === 'POP'
          ? router.state.navigation.location
          : router.state.location
      const target = state.mode === 'authenticated' ? location : '/login'
      void router.navigate(target, { replace: true, state: location.state })
    }
    return
  }
  setCycle({ ...current, approved: true, destination: undefined })
  if (current.destination) {
    const replace = createPath(router.state.location) === createPath(parsePath(current.destination))
    void router.navigate(current.destination, { replace })
  }
}

/** Router 생성 직후 복귀 탐색을 구독하고 앱 정리 시 구독 해제 함수를 호출한다. */
export function connectAdminReturn(nextRouter: Router) {
  router = nextRouter
  const unsubscribe = nextRouter.subscribe((state) => {
    if (!cycle) return
    const branchPath = `/admin/${cycle.branchSlug}`
    const inBranch =
      state.location.pathname === branchPath || state.location.pathname.startsWith(`${branchPath}/`)
    if (state.navigation.state === 'idle' && !inBranch) {
      setCycle(undefined)
      return
    }
    if (!cycle.approved) {
      const navigationKey = state.navigation.location?.key
      if (state.location.key !== cycle.locationKey || navigationKey !== cycle.navigationKey) {
        setCycle({
          ...cycle,
          locationKey: state.location.key,
          navigationKey,
          destination: undefined,
        })
      }
      return
    }
    const authData = state.loaderData['admin-auth']
    if (
      state.navigation.state === 'idle' &&
      state.revalidation === 'idle' &&
      typeof authData === 'object' &&
      authData !== null &&
      'epoch' in authData &&
      authData.epoch === cycle.epoch
    )
      setCycle(undefined)
  })
  return () => {
    unsubscribe()
  }
}
