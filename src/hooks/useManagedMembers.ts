import { useEffect, useState } from 'react'
import { useAdminAuth } from './useAdminAuth'
import { requiresAdminSessionRefresh } from '../services/adminAuth'
import {
  memberManagement,
  type MemberDirectory,
  type MemberProfile,
} from '../services/memberManagement'
import type { MemberSearch } from '../domain/memberManagement'

type QueryState<T> = { key: string; result: T } | { key: string; error: string }

/** 회원 조회 범위·권한 버전이 바뀌면 이전 응답과 개인정보를 폐기하고 요청을 취소한다. */
export function useManagedMembers(
  branchId: string,
  search: MemberSearch,
  revision: number,
  memberId?: string,
) {
  const { session, refreshSession } = useAdminAuth()
  const version = session?.admin.version
  const key = JSON.stringify([
    branchId,
    version,
    memberId,
    search.q,
    search.status,
    search.page,
    revision,
  ])
  const [state, setState] = useState<QueryState<MemberDirectory | MemberProfile>>()
  useEffect(() => {
    if (version === undefined) return
    const controller = new AbortController()
    const operation = memberId
      ? memberManagement.find(branchId, memberId, version, controller.signal)
      : memberManagement.list(
          branchId,
          { q: search.q, status: search.status, page: search.page },
          version,
          controller.signal,
        )
    void operation
      .then((result) => {
        if (!controller.signal.aborted) setState({ key, result })
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return
        if (requiresAdminSessionRefresh(error)) {
          setState(undefined)
          void refreshSession()
          return
        }
        setState({
          key,
          error: error instanceof Error ? error.message : '회원 조회에 실패했습니다.',
        })
      })
    return () => controller.abort()
  }, [branchId, version, memberId, search.q, search.status, search.page, key, refreshSession])
  if (state?.key !== key) return { loading: true }
  if ('error' in state) return { loading: false, error: state.error }
  return { loading: false, result: state.result }
}
