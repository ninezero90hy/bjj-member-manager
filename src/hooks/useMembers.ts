import { useBranch } from './useBranch'
import { useEffect, useState } from 'react'
import type { BranchPreviewData } from '../domain/types'
import { memberRepository } from '../services/memberRepository'

export function useMembers() {
  const branch = useBranch()
  const [revision, setRevision] = useState(0)
  const [result, setResult] = useState<{
    branchId: string
    revision: number
    snapshot?: BranchPreviewData
    error?: string
  }>()
  useEffect(() => {
    const controller = new AbortController()
    memberRepository
      .snapshot(branch.id, controller.signal)
      .then((snapshot) => {
        if (controller.signal.aborted) return
        setResult({ branchId: branch.id, revision, snapshot })
      })
      .catch(() => {
        if (controller.signal.aborted) return
        setResult({ branchId: branch.id, revision, error: '회원·상품 정보를 불러오지 못했습니다.' })
      })
    return () => controller.abort()
  }, [branch.id, revision])
  const current =
    result?.branchId === branch.id && result.revision === revision ? result : undefined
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
