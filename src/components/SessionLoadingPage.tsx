import { Link, matchPath, useLocation } from 'react-router'
import { useAdminAuth } from '../hooks/useAdminAuth'
import { BrandMark } from './BrandMark'
import { PagePlaceholder } from './PagePlaceholder'

/** 인증·조회 준비 중에는 계정·지점·회원 정보가 없는 프레임만 표시한다. */
export function SessionLoadingPage({
  label,
  allowKiosk = true,
  embedded = false,
}: {
  label?: string
  allowKiosk?: boolean
  embedded?: boolean
}) {
  const { mode } = useAdminAuth()
  const { pathname } = useLocation()
  const isLoginPage = Boolean(matchPath('/login', pathname))
  const adminLoading = isLoginPage || matchPath('/admin/*', pathname)
  const checkingSession = mode === 'loading'
  const Frame = embedded ? 'div' : 'main'
  return (
    <Frame className="auth-loading-frame" data-admin-loading={adminLoading ? '' : undefined}>
      <div className="auth-loading-brand" aria-hidden="true">
        <BrandMark size={38} /> MAT
      </div>
      <section className="auth-loading-content">
        <h1>{checkingSession ? '로그인 상태 확인' : '화면 불러오는 중'}</h1>
        <PagePlaceholder
          label={
            label ?? (checkingSession ? '로그인 상태를 확인하는 중…' : '화면을 불러오는 중입니다.')
          }
        />
        {allowKiosk && !isLoginPage && (
          <Link className="login-kiosk-link" to="/kiosk">
            키오스크 지점 선택
          </Link>
        )}
      </section>
    </Frame>
  )
}
