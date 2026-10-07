import { createContext, useContext } from 'react'
import type { AdminSession } from '../domain/admin'

export type AuthState = {
  mode: 'loading' | 'preview' | 'unconfigured' | 'anonymous' | 'authenticated' | 'error'
  session?: AdminSession
  error?: string
  approvalRequestId?: string
}

type AdminAuthContext = AuthState & {
  refreshSession: () => Promise<void>
  loginGoogle: (credential: string, nonce: string) => Promise<void>
  logout: () => Promise<void>
}

export const AuthContext = createContext<AdminAuthContext | undefined>(undefined)

/** 관리자 화면이 현재 서버 인증 상태와 세션 동작을 사용할 때 호출한다. */
export function useAdminAuth(): AdminAuthContext {
  const context = useContext(AuthContext)
  if (!context) throw new Error('관리자 인증 컨텍스트가 필요합니다.')
  return context
}
