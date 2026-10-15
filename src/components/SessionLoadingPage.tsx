import { Link } from 'react-router'
import { useAdminAuth } from '../hooks/useAdminAuth'
import { PagePlaceholder } from './PagePlaceholder'

/** 인증·조회 준비 중에는 계정·지점·회원 정보가 없는 프레임만 표시한다. */
export function SessionLoadingPage({ label }: { label?: string }) {
  const { mode } = useAdminAuth()
  const checkingSession = mode === 'loading'
  return (
    <main className="auth-loading-frame">
      <div className="auth-loading-brand" aria-hidden="true">
        <span className="brand-symbol">M</span> MAT
      </div>
      <section className="auth-loading-content">
        <h1>{checkingSession ? '로그인 상태 확인' : '화면 불러오는 중'}</h1>
        <PagePlaceholder
          label={
            label ?? (checkingSession ? '로그인 상태를 확인하는 중…' : '화면을 불러오는 중입니다.')
          }
        />
        <Link className="login-kiosk-link" to="/kiosk">
          키오스크 지점 선택
        </Link>
      </section>
    </main>
  )
}
