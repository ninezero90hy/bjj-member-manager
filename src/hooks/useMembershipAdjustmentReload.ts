import { useEffect, useRef, useState } from 'react'
import { useAdminAuth } from './useAdminAuth'
import { ProtectedAccessRejected, ProtectedSessionRejected } from '../services/apiRequest'
import { memberManagement, type MemberProfile } from '../services/memberManagement'

/** 일정 거절 뒤 최신 보호 조회를 수행하고, 재시도 중에도 저장 초안에는 관여하지 않는다. */
export function useMembershipAdjustmentReload(branchId: string, memberId: string) {
  const { session } = useAdminAuth()
  const controller = useRef<AbortController | undefined>(undefined)
  const [failed, setFailed] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  useEffect(() => () => controller.current?.abort(), [])

  function cancel() {
    controller.current?.abort()
    controller.current = undefined
    setRefreshing(false)
    setFailed(false)
  }

  async function refresh(onLatest: (profile: MemberProfile) => void, onAccessLost: () => void) {
    if (!session || controller.current) return
    const request = new AbortController()
    controller.current = request
    setRefreshing(true)
    setFailed(false)
    try {
      const latest = await memberManagement.find(
        branchId,
        memberId,
        session.admin.version,
        request.signal,
      )
      if (!request.signal.aborted) onLatest(latest)
    } catch (error: unknown) {
      if (request.signal.aborted) return
      if (error instanceof ProtectedAccessRejected || error instanceof ProtectedSessionRejected) {
        onAccessLost()
        return
      }
      setFailed(true)
    } finally {
      if (controller.current === request) {
        controller.current = undefined
        setRefreshing(false)
      }
    }
  }

  return { refresh, cancel, failed, refreshing }
}
