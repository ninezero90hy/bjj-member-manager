import { useLoaderData } from 'react-router'
import { useAdminAuth } from './useAdminAuth'
import type { MemberRouteData } from '../services/memberRoutes'
import type { MemberListSearch } from '../domain/memberManagement'

/** 현재 지점·회원·적용 검색과 일치하는 loader 결과만 화면에 연결한다. */
export function useManagedMembers(branchId: string, search: MemberListSearch, memberId?: string) {
  const { epoch } = useAdminAuth()
  const loaded = useLoaderData<MemberRouteData>()
  if (
    loaded.epoch !== epoch ||
    loaded.branchId !== branchId ||
    loaded.memberId !== memberId ||
    loaded.search.q !== search.q.trim() ||
    loaded.search.status !== search.status ||
    JSON.stringify(loaded.search.productIds ?? []) !== JSON.stringify(search.productIds ?? [])
  )
    return { loading: true }
  return {
    loading: false,
    result: loaded.result,
    error: loaded.error,
    inputError: loaded.inputError,
  }
}
