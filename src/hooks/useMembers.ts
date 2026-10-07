import { useBranch } from './useBranch'
import { useEffect, useState } from 'react'
import type { BranchPreviewData } from '../domain/types'
import { memberRepository } from '../services/memberRepository'
import { requiresAdminSessionRefresh } from '../services/adminAuth'
import { useAdminAuth } from './useAdminAuth'

export function useMembers() {
  const branch = useBranch()
  const { session, refreshSession } = useAdminAuth()
  const adminVersion = session?.admin.version
  const [revision, setRevision] = useState(0)
  const [result, setResult] = useState<{
    branchId: string
    revision: number
    adminVersion?: number
    snapshot?: BranchPreviewData
    error?: string
  }>()
  useEffect(() => {
    const controller = new AbortController()
    memberRepository
      .snapshot(branch.id, controller.signal, adminVersion)
      .then((snapshot) => {
        if (controller.signal.aborted) return
        setResult({ branchId: branch.id, revision, adminVersion, snapshot })
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return
        if (requiresAdminSessionRefresh(error)) {
          controller.abort()
          setResult(undefined)
          void refreshSession()
          return
        }
        setResult({
          branchId: branch.id,
          revision,
          adminVersion,
          error: '회원·상품 정보를 불러오지 못했습니다.',
        })
      })
    return () => controller.abort()
  }, [branch.id, revision, adminVersion, refreshSession])
  const current =
    result?.branchId === branch.id &&
    result.revision === revision &&
    result.adminVersion === adminVersion
      ? result
      : undefined
  return {
    members: current?.snapshot?.members ?? [],
    products: current?.snapshot?.products ?? [],
    metadata: current?.snapshot?.metadata,
    today: current?.snapshot?.metadata.today,
    loading: !current,
    error: current?.error ?? '',
    reload: () => setRevision((value) => value + 1),
  }
}
