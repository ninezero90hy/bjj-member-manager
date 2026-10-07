import { useCallback, useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { AuthContext } from '../hooks/useAdminAuth'
import type { AuthState } from '../hooks/useAdminAuth'
import { AdminAuthError, adminAuth } from '../services/adminAuth'
import { disableGoogleAutoSelect } from '../services/googleIdentity'

const AUTH_FAILURE = '관리자 로그인 상태를 확인하지 못했습니다. 다시 시도해주세요.'
const MIN_SESSION_RECHECK_MS = 60_000

function errorMessage(error: unknown): string {
  if (error instanceof AdminAuthError) return error.message
  return AUTH_FAILURE
}

async function resolveSession(signal: AbortSignal): Promise<AuthState> {
  try {
    const configuration = await adminAuth.configuration(signal)
    if (!configuration.enabled && configuration.previewEnabled) return { mode: 'preview' }
    if (!configuration.enabled || !configuration.configured) return { mode: 'unconfigured' }
    const session = await adminAuth.session(signal)
    return { mode: 'authenticated', session }
  } catch (error) {
    if (error instanceof AdminAuthError && error.status === 401) return { mode: 'anonymous' }
    return { mode: 'error', error: errorMessage(error) }
  }
}

/** 인증 응답만 메모리에 보관하고 요청 교체·화면 해제 시 이전 결과를 폐기한다. */
export function AdminAuthProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AuthState>({ mode: 'loading' })
  const request = useRef<AbortController | undefined>(undefined)

  const startRequest = useCallback(() => {
    request.current?.abort()
    const controller = new AbortController()
    request.current = controller
    return controller
  }, [])

  const refreshSession = useCallback(async () => {
    const controller = startRequest()
    setState({ mode: 'loading' })
    const next = await resolveSession(controller.signal)
    if (controller.signal.aborted) return
    setState(next)
  }, [startRequest])

  useEffect(() => {
    const controller = startRequest()
    void resolveSession(controller.signal).then((next) => {
      if (controller.signal.aborted) return
      setState(next)
    })
    return () => request.current?.abort()
  }, [startRequest])

  useEffect(() => {
    if (!state.session) return
    const remaining = Math.max(
      MIN_SESSION_RECHECK_MS,
      Date.parse(state.session.expiresAt) - Date.now(),
    )
    const timeout = setTimeout(() => void refreshSession(), remaining)
    return () => clearTimeout(timeout)
  }, [refreshSession, state.session])

  useEffect(() => {
    if (state.mode !== 'authenticated') return
    let refreshing = false
    const recheckAccess = () => {
      if (refreshing || document.visibilityState !== 'visible') return
      refreshing = true
      void refreshSession()
    }
    window.addEventListener('focus', recheckAccess)
    document.addEventListener('visibilitychange', recheckAccess)
    return () => {
      window.removeEventListener('focus', recheckAccess)
      document.removeEventListener('visibilitychange', recheckAccess)
    }
  }, [refreshSession, state.mode])

  const loginGoogle = useCallback(
    async (credential: string, nonce: string) => {
      const controller = startRequest()
      setState({ mode: 'anonymous' })
      try {
        const session = await adminAuth.login(credential, nonce, controller.signal)
        if (controller.signal.aborted) return
        setState({ mode: 'authenticated', session })
      } catch (error) {
        if (controller.signal.aborted) return
        setState({
          mode: 'anonymous',
          error: errorMessage(error),
          approvalRequestId:
            error instanceof AdminAuthError && error.code === 'ADMIN_APPROVAL_REQUIRED'
              ? error.requestId
              : undefined,
        })
      }
    },
    [startRequest],
  )

  const logout = useCallback(async () => {
    const csrfToken = state.session?.csrfToken
    const controller = startRequest()
    setState({ mode: 'loading' })
    try {
      if (csrfToken) await adminAuth.logout(csrfToken, controller.signal)
      if (controller.signal.aborted) return
      disableGoogleAutoSelect()
      setState({ mode: 'anonymous' })
    } catch (error) {
      if (controller.signal.aborted) return
      setState({ mode: 'error', error: errorMessage(error) })
    }
  }, [startRequest, state.session?.csrfToken])

  return (
    <AuthContext.Provider value={{ ...state, refreshSession, loginGoogle, logout }}>
      {children}
    </AuthContext.Provider>
  )
}
