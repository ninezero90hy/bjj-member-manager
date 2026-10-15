import { requiresAdminSessionRefresh } from './adminAuth'
import { adminSession, type AuthState } from './adminSession'

export type AdminRouteData<Value> = {
  epoch: number
  branchId?: string
  result?: Value
  error?: string
}

type AdminRouteQuery<Value> = {
  request: Request
  branchSlug: string | undefined
  resource: string
  load: (scope: { branchId: string; version: number; signal: AbortSignal }) => Promise<Value>
  errorMessage: string
}

const ACCESS_FAILURE = '관리 권한을 확인하지 못했습니다. 다시 확인해주세요.'

function sameAccess(state: AuthState, current: AuthState) {
  return (
    current.mode === 'authenticated' &&
    current.epoch === state.epoch &&
    current.session?.admin.id === state.session?.admin.id &&
    current.session?.admin.version === state.session?.admin.version
  )
}

/** 자원·지점별 재확인 한 번을 공유하고 오래된 범위의 조회 결과는 표시하지 않는다. */
export function createAdminRouteQuery(auth: typeof adminSession) {
  const recovering = new Map<string, number>()

  return async function loadAdminRouteQuery<Value>({
    request,
    branchSlug,
    resource,
    load,
    errorMessage,
  }: AdminRouteQuery<Value>): Promise<AdminRouteData<Value>> {
    const state = await auth.ready(request.signal)
    if (state.mode !== 'authenticated' || !state.session) return { epoch: state.epoch }
    const branch = state.session.dojos.find((candidate) => candidate.slug === branchSlug)
    if (!branch) return { epoch: state.epoch }
    const metadata = { epoch: state.epoch, branchId: branch.id }
    const key = JSON.stringify([resource, branch.id])
    for (const [resourceKey, epoch] of recovering) {
      if (epoch !== state.epoch) recovering.delete(resourceKey)
    }
    const signal = AbortSignal.any([request.signal, auth.getScopeSignal()])
    try {
      signal.throwIfAborted()
      const result = await load({
        branchId: branch.id,
        version: state.session.admin.version,
        signal,
      })
      request.signal.throwIfAborted()
      if (signal.aborted || !sameAccess(state, auth.getSnapshot()))
        return { epoch: auth.getSnapshot().epoch }
      if (recovering.get(key) === state.epoch) recovering.delete(key)
      return { ...metadata, result }
    } catch (error) {
      request.signal.throwIfAborted()
      if (signal.aborted || !sameAccess(state, auth.getSnapshot()))
        return { epoch: auth.getSnapshot().epoch }
      if (requiresAdminSessionRefresh(error)) {
        if (recovering.get(key) === state.epoch) {
          auth.invalidateAccess(state.epoch, ACCESS_FAILURE)
          return { epoch: auth.getSnapshot().epoch, error: ACCESS_FAILURE }
        }
        void auth.refreshSession()
        const nextEpoch = auth.getSnapshot().epoch
        for (const [resourceKey, epoch] of recovering) {
          if (epoch === state.epoch) recovering.set(resourceKey, nextEpoch)
        }
        recovering.set(key, nextEpoch)
        const refreshed = await auth.ready(request.signal)
        return { epoch: refreshed.epoch }
      }
      return { ...metadata, error: error instanceof Error ? error.message : errorMessage }
    }
  }
}

export const loadAdminRouteQuery = createAdminRouteQuery(adminSession)
