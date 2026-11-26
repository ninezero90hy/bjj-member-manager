import { useAdminReturn } from '../services/adminReturnNavigation'
import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { Link, Navigate, Outlet, useLocation, useRouteLoaderData } from 'react-router'
import { useAdminAuth } from '../hooks/useAdminAuth'
import { adminAuth } from '../services/adminAuth'
import { renderGoogleSignIn } from '../services/googleIdentity'
import { SessionLoadingPage } from '../components/SessionLoadingPage'

function LoginPanel({
  children,
  title = '관리자 로그인',
}: {
  children: ReactNode
  title?: string
}) {
  return (
    <main className="login-page">
      <section className="login-panel" aria-labelledby="login-heading">
        <p className="eyebrow">JIUJITSU MEMBER MANAGER</p>
        <h1 id="login-heading">{title}</h1>
        {children}
        <Link className="login-kiosk-link" to="/kiosk">
          키오스크 지점 선택
        </Link>
      </section>
    </main>
  )
}

function GoogleSignInButton() {
  const { loginGoogle } = useAdminAuth()
  const container = useRef<HTMLDivElement | null>(null)
  const [revision, setRevision] = useState(0)
  const [status, setStatus] = useState<'loading' | 'ready' | 'submitting' | 'retry'>('loading')
  const [error, setError] = useState('')

  useEffect(() => {
    const controller = new AbortController()
    const target = container.current
    if (!target) return () => controller.abort()
    let submitted = false
    setStatus('loading')
    setError('')
    target.replaceChildren()
    adminAuth
      .challenge(controller.signal)
      .then(async (challenge) => {
        if (controller.signal.aborted) return
        await renderGoogleSignIn(
          target,
          {
            ...challenge,
            receiveCredential: (credential) => {
              if (submitted || controller.signal.aborted) return
              submitted = true
              setStatus('submitting')
              void loginGoogle(credential, challenge.nonce).then(() => {
                if (controller.signal.aborted) return
                setStatus('retry')
              })
            },
            rejectCredential: () => {
              setError('Google 로그인 응답을 확인하지 못했습니다. 다시 시도해주세요.')
              setStatus('retry')
            },
          },
          controller.signal,
        )
        if (controller.signal.aborted) return
        setStatus('ready')
      })
      .catch(() => {
        if (controller.signal.aborted) return
        setError('Google 로그인 화면을 불러오지 못했습니다. 다시 시도해주세요.')
        setStatus('retry')
      })
    return () => {
      controller.abort()
      target.replaceChildren()
    }
  }, [loginGoogle, revision])

  return (
    <div className="google-login-control">
      {status === 'loading' && <p role="status">Google 로그인 준비 중…</p>}
      {status === 'submitting' && <p role="status">관리자 승인을 확인하는 중…</p>}
      <div ref={container} hidden={status !== 'ready'} className="google-login-button" />
      {error && (
        <p role="alert" className="login-error">
          {error}
        </p>
      )}
      {status === 'retry' && (
        <button className="button button-outline" onClick={() => setRevision((value) => value + 1)}>
          로그인 다시 시도
        </button>
      )}
    </div>
  )
}

export function LoginPage() {
  const { mode, error, approvalRequestId, refreshSession } = useAdminAuth()
  if (mode === 'authenticated') return <Navigate to="/admin" replace />
  if (mode === 'loading') return <SessionLoadingPage />
  if (mode === 'preview')
    return (
      <LoginPanel>
        <p>가상 자료 미리보기입니다. 실제 정보는 저장되지 않습니다.</p>
        <Link className="button button-primary" to="/admin">
          미리보기 열기
        </Link>
      </LoginPanel>
    )
  if (mode === 'unconfigured')
    return (
      <LoginPanel>
        <p>이 환경에는 관리자 로그인이 아직 설정되지 않았습니다. 서비스 운영자에게 문의해주세요.</p>
        <button className="button button-outline" onClick={() => void refreshSession()}>
          설정 다시 확인
        </button>
      </LoginPanel>
    )
  if (mode === 'error')
    return (
      <LoginPanel>
        <p role="alert" className="login-error">
          {error}
        </p>
        <button className="button button-outline" onClick={() => void refreshSession()}>
          다시 확인
        </button>
      </LoginPanel>
    )
  return (
    <LoginPanel>
      <p>Google로 로그인해주세요. 첫 로그인은 승인 신청으로 접수됩니다.</p>
      {error && (
        <p role="alert" className="login-error">
          {error}
        </p>
      )}
      {approvalRequestId && (
        <div className="login-approval">
          <p>승인 후 다시 로그인해주세요. 서비스 운영자에게 아래 신청 번호를 알려주세요.</p>
          <code>{approvalRequestId}</code>
        </div>
      )}
      <GoogleSignInButton />
    </LoginPanel>
  )
}

/** 인증이 켜진 관리자 경로는 서버 세션 확인 후에만 화면을 연다. */
export function AdminAuthGate() {
  const { mode, epoch } = useAdminAuth()
  const returnCycle = useAdminReturn()
  const location = useLocation()
  const branchPath = `/admin/${returnCycle?.branchSlug}`
  const sameBranch = Boolean(
    returnCycle &&
    (location.pathname === branchPath || location.pathname.startsWith(`${branchPath}/`)),
  )
  const confirmed = useRouteLoaderData<{ epoch: number }>('admin-auth')
  if (mode === 'loading' && sameBranch && returnCycle?.epoch === epoch) return <Outlet />
  if (mode === 'loading') return <SessionLoadingPage />
  if (mode === 'preview' || mode === 'authenticated') {
    if (confirmed?.epoch !== epoch && sameBranch && returnCycle?.epoch === epoch) return <Outlet />
    if (confirmed?.epoch !== epoch) return <SessionLoadingPage />
    return <Outlet />
  }
  return <Navigate to="/login" replace />
}
