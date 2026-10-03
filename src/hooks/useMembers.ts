import { useBranch } from './useBranch'
import { useEffect, useState } from 'react'
import type { BranchPreviewData } from '../domain/types'
import { memberRepository } from '../services/memberRepository'

export function useMembers() {
  const branch = useBranch()
  const [data, setData] = useState<BranchPreviewData>()
  const [error, setError] = useState('')
  useEffect(() => {
    let cancelled = false
    memberRepository
      .snapshot(branch.id)
      .then((snapshot) => {
        if (!cancelled) setData(snapshot)
      })
      .catch(() => {
        if (!cancelled) setError('회원·상품 정보를 불러오지 못했습니다.')
      })
    return () => {
      cancelled = true
    }
  }, [branch.id])
  const current = data?.branchId === branch.id ? data : undefined
  return {
    members: current?.members ?? [],
    products: current?.products ?? [],
    metadata: current?.metadata,
    loading: !current && !error,
    error,
  }
}
