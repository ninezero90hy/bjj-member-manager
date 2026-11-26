import { requiresAdminSessionRefresh } from './adminAuth'
import { adminSession, type AuthState } from './adminSession'
import type { AdminSession } from '../domain/admin'

export type AdminRouteData<Value> = {
  epoch: number
  branchId?: string
  result?: Value
  error?: string
}

type AdminRouteQuery<Value> = {
  request: Request
  resource: string
  errorMessage: string
} & (
  | {
      scope?: 'branch'
      branchSlug: string | undefined
      load: (scope: { branchId: string; version: number; signal: AbortSignal }) => Promise<Value>
    }
  | {
      scope: 'super_admin'
      branchSlug?: never
      load: (scope: { version: number; signal: AbortSignal }) => Promise<Value>
    }
)

const ACCESS_FAILURE = '관리 권한을 확인하지 못했습니다. 다시 확인해주세요.'

/** 지점 조회와 총관리자 전용 조회를 명시적으로 구분하며 가짜 지점 범위를 만들지 않는다. */
function queryAccess<Value>(query: AdminRouteQuery<Value>, session: AdminSession, epoch: number) {
  const version = session.admin.version
  if (query.scope === 'super_admin') {
    if (session.admin.role !== 'super_admin') return
    return {
      metadata: { epoch },
      key: JSON.stringify(['super_admin', query.resource]),
      load: (signal: AbortSignal) => query.load({ version, signal }),
    }
  }
  const branch = session.dojos.find((candidate) => candidate.slug === query.branchSlug)
  if (!branch) return
  return {
    metadata: { epoch, branchId: branch.id },
    key: JSON.stringify(['branch', query.resource, branch.id]),
    load: (signal: AbortSignal) => query.load({ branchId: branch.id, version, signal }),
  }
}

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

  return async function loadAdminRouteQuery<Value>(
    query: AdminRouteQuery<Value>,
  ): Promise<AdminRouteData<Value>> {
    const { request, errorMessage } = query
    const state = await auth.ready(request.signal)
    if (state.mode !== 'authenticated' || !state.session) return { epoch: state.epoch }
    const access = queryAccess(query, state.session, state.epoch)
    if (!access) return { epoch: state.epoch }
    const { metadata, key } = access
    for (const [resourceKey, epoch] of recovering) {
      if (epoch !== state.epoch) recovering.delete(resourceKey)
    }
    const signal = AbortSignal.any([request.signal, auth.getScopeSignal()])
    try {
      signal.throwIfAborted()
      const result = await access.load(signal)
      request.signal.throwIfAborted()
      if (signal.aborted || !sameAccess(state, auth.getSnapshot()))
        return { epoch: (await auth.ready(request.signal)).epoch }
      if (recovering.get(key) === state.epoch) recovering.delete(key)
      return { ...metadata, result }
    } catch (error) {
      request.signal.throwIfAborted()
      if (signal.aborted || !sameAccess(state, auth.getSnapshot()))
        return { epoch: (await auth.ready(request.signal)).epoch }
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
