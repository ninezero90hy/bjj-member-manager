import { createContext, useContext } from 'react'
import type { Branch } from '../config/branches'

export const BranchContext = createContext<Branch | null>(null)

export function useBranch() {
  const branch = useContext(BranchContext)
  if (!branch) throw new Error('지점이 선택되지 않았습니다.')
  return branch
}
