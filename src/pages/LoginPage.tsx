import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import {
  Link,
  Navigate,
  Outlet,
  useLocation,
  useMatches,
  useNavigate,
  useNavigation,
  useRouteLoaderData,
} from 'react-router'
import { branches, defaultBranch } from '../config/branches'
import { InfoNotice } from '../components/InfoNotice'
import { SelectControl } from '../components/SelectControl'
import { ADMIN_BRANCH_ROUTE_ID } from '../config/adminNavigation'
import { useAdminAuth } from '../hooks/useAdminAuth'
import { adminAuth } from '../services/adminAuth'
import { adminSession } from '../services/adminSession'
import { createAdminLandingRedirect } from '../services/adminLandingRedirect'
import { renderGoogleSignIn } from '../services/googleIdentity'
import { BrandMark } from '../components/BrandMark'
import { SessionLoadingPage } from '../components/SessionLoadingPage'
import { Alert } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'

function LoginPanel({
  children,
  title = '관리자 로그인',
  focusOnChange,
  preserveActiveFocus = false,
}: {
  children: ReactNode
  title?: string
  focusOnChange?: string
  preserveActiveFocus?: boolean
}) {
  const heading = useRef<HTMLHeadingElement>(null)
  const wasPreservingFocus = useRef(false)
  useEffect(() => {
    const shouldPreserveFocus = preserveActiveFocus || wasPreservingFocus.current
    wasPreservingFocus.current = preserveActiveFocus
    const active = document.activeElement
    if (
      shouldPreserveFocus &&
      active &&
      active !== document.body &&
      active !== document.documentElement &&
      active.isConnected
    ) {
      return
    }
    heading.current?.focus({ preventScroll: true })
  }, [focusOnChange, preserveActiveFocus])
  return (
    <main className="login-page">
      <section className="login-panel" aria-labelledby="login-heading">
        <Card className="login-card">
          <p className="login-brand">
            <BrandMark size={32} /> MAT
          </p>
          <h1 id="login-heading" ref={heading} tabIndex={-1}>
            {title}
          </h1>
          {children}
          <div className="login-kiosk-navigation">
            <Link className="login-kiosk-link" to="/kiosk">
              키오스크 지점 선택 <span aria-hidden="true">→</span>
            </Link>
          </div>
        </Card>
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
        <Button
          variant="outline"
          className="login-action"
          onClick={() => setRevision((value) => value + 1)}
        >
          로그인 다시 시도
        </Button>
      )}
    </div>
  )
}

export function LoginPage() {
  const { mode, epoch, error, approvalRequestId, logoutState, loginState, refreshSession } =
    useAdminAuth()
  const [branchSlug, setBranchSlug] = useState(defaultBranch.slug)
  const recheck = useRef<number | undefined>(undefined)
  const redirected = useRef<string | undefined>(undefined)
  const navigate = useNavigate()
  const { key, pathname, search, hash } = useLocation()
  useEffect(() => {
    void adminSession.ready()
  }, [])
  useEffect(() => {
    const redirectKey = `${epoch}:${key}:${pathname}${search}${hash}`
    if (mode !== 'authenticated' || redirected.current === redirectKey) return
    redirected.current = redirectKey
    const state = {
      ...(recheck.current === epoch && createAdminLandingRedirect('/admin', epoch)),
      preferredBranchSlug: branchSlug,
    }
    recheck.current = undefined
    void navigate('/admin', { replace: true, state })
  }, [mode, epoch, navigate, key, pathname, search, hash, branchSlug])
  if (mode === 'authenticated') return null
  if (mode === 'loading') return <SessionLoadingPage />
  if (mode === 'preview')
    return (
      <LoginPanel>
        <p>가상 자료 미리보기입니다. 실제 정보는 저장되지 않습니다.</p>
        <Button asChild className="login-action">
          <Link to="/admin">미리보기 열기</Link>
        </Button>
      </LoginPanel>
    )
  if (mode === 'unconfigured')
    return (
      <LoginPanel>
        <p>이 환경에는 관리자 로그인이 아직 설정되지 않았습니다. 서비스 운영자에게 문의해주세요.</p>
        <Button variant="outline" className="login-action" onClick={() => void refreshSession()}>
          설정 다시 확인
        </Button>
      </LoginPanel>
    )
  if (mode === 'error')
    return (
      <LoginPanel>
        <p role="alert" className="login-error">
          {error}
        </p>
        <Button
          variant="outline"
          className="login-action"
          onClick={() => {
            const result = refreshSession()
            recheck.current = adminSession.getSnapshot().epoch
            void result
          }}
        >
          다시 확인
        </Button>
      </LoginPanel>
    )
  if (logoutState)
    return (
      <LoginPanel focusOnChange={logoutState} preserveActiveFocus>
        {logoutState === 'pending' && <p role="status">로그아웃 상태를 확인하고 있습니다.</p>}
        {logoutState === 'failed' && (
          <>
            <p role="alert" className="login-error">
              로그아웃을 완료하지 못했습니다. 다시 시도해주세요.
            </p>
            <Button
              variant="outline"
              className="login-action"
              onClick={() => void adminSession.retryLogout()}
            >
              로그아웃 다시 시도
            </Button>
          </>
        )}
        {logoutState === 'unavailable' && (
          <p role="alert" className="login-error">
            로그아웃 상태를 확인할 수 없습니다. 요청이 진행 중이면 이 창에서 결과를 기다리거나
            서비스 운영자에게 문의해주세요. 운영자 안내에 따라 별도 브라우저 프로필에서 새로
            로그인할 수 있지만, 이 프로필의 기존 세션 폐기가 확인된 것은 아닙니다.
          </p>
        )}
      </LoginPanel>
    )
  if (loginState)
    return (
      <LoginPanel focusOnChange={loginState}>
        {loginState === 'pending' && <p role="status">다른 창에서 로그인을 확인하고 있습니다.</p>}
        {loginState === 'unavailable' && (
          <p role="alert" className="login-error">
            로그인 결과를 확인할 수 없습니다. 서비스 운영자에게 문의해주세요.
          </p>
        )}
      </LoginPanel>
    )
  return (
    <LoginPanel>
      <label className="login-branch-field">
        관리 지점
        <SelectControl value={branchSlug} onChange={(event) => setBranchSlug(event.target.value)}>
          {branches.map((branch) => (
            <option key={branch.id} value={branch.slug}>
              {branch.name}
            </option>
          ))}
        </SelectControl>
      </label>
      {error && (
        <p role="alert" className="login-error">
          {error}
        </p>
      )}
      <GoogleSignInButton />
      {approvalRequestId && (
        <Alert role={undefined} className="login-approval">
          <p>승인 후 다시 로그인해주세요. 서비스 운영자에게 아래 신청 번호를 알려주세요.</p>
          <code>{approvalRequestId}</code>
        </Alert>
      )}
      {!approvalRequestId && (
        <InfoNotice className="login-approval-hint">
          첫 로그인은 승인 신청으로 접수됩니다.
        </InfoNotice>
      )}
    </LoginPanel>
  )
}

/** 인증이 켜진 관리자 경로는 서버 세션 확인 후에만 화면을 연다. */
export function AdminAuthGate() {
  const { mode, epoch, navigationApproval } = useAdminAuth()
  const navigation = useNavigation()
  const confirmed = useRouteLoaderData<{ epoch: number }>('admin-auth')
  const matches = useMatches()
  if (mode === 'loading') return <SessionLoadingPage />
  if (mode !== 'preview' && mode !== 'authenticated') return <Navigate to="/login" replace />

  // 화면의 라우터 상태보다 이동 승인 epoch가 먼저 반영될 수 있다.
  const awaitingRoute = confirmed?.epoch !== epoch && navigation.state === 'idle'
  const canKeepFrame = navigationApproval && matches.some(({ id }) => id === ADMIN_BRANCH_ROUTE_ID)
  if (awaitingRoute && !canKeepFrame) return <SessionLoadingPage />
  return <Outlet context={awaitingRoute} />
}
