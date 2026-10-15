import { useEffect } from 'react'
import { useFetcher } from 'react-router'
import type { AdminRouteData } from '../services/adminRouteData'
import { useAdminAuth } from './useAdminAuth'

export type AdminRouteFetcherData<Result> = AdminRouteData<Result> & { queryKey: string }

/** 이전 fetcher 자료를 숨기고 초기 결과·오류와 동일 범위의 후속 조회만 연결한다. */
export function useAdminRouteFetcher<Result>({
  branchId,
  href,
  queryKey,
  enabled = true,
  initial,
}: {
  branchId: string
  href: string
  queryKey: string
  enabled?: boolean
  initial?: AdminRouteFetcherData<Result>
}) {
  const { mode, epoch } = useAdminAuth()
  const fetcher = useFetcher<AdminRouteFetcherData<Result>>()
  const { load, reset } = fetcher
  const active = enabled && mode === 'authenticated'
  const hasInitial =
    initial?.epoch === epoch && initial.branchId === branchId && initial.queryKey === queryKey
  useEffect(() => {
    if (!active || hasInitial) return
    void load(href)
    return () => reset()
  }, [active, hasInitial, epoch, href, load, reset])
  if (!active) return { loading: false }
  if (hasInitial) return { loading: false, result: initial.result, error: initial.error }
  const current = fetcher.data
  if (
    fetcher.state !== 'idle' ||
    current?.epoch !== epoch ||
    current.branchId !== branchId ||
    current.queryKey !== queryKey
  )
    return { loading: true }
  return { loading: false, result: current.result, error: current.error }
}
