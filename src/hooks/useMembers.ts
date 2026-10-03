import { useBranch } from './useBranch'
import { useEffect, useState } from 'react'
import type { Member } from '../domain/types'
import { memberRepository } from '../services/memberRepository'

export function useMembers() {
  const branch = useBranch()
  const [members, setMembers] = useState<Member[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  useEffect(() => {
    let cancelled = false
    memberRepository
      .list(branch.id)
      .then((data) => {
        if (!cancelled) setMembers(data)
      })
      .catch(() => {
        if (!cancelled) setError('회원 정보를 불러오지 못했습니다.')
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [branch.id])
  return { members, loading, error }
}
