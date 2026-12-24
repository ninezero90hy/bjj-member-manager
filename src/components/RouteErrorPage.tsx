import { InfoNotice } from './InfoNotice'
import { Button } from './ui/button'
import { Card } from './ui/card'
import { Link, matchPath, useLocation, useRevalidator } from 'react-router'

/** 예상하지 못한 화면 오류는 원문·개인정보 없이 해당 경계에서 복구를 안내한다. */
export function RouteErrorPage({ admin = false }: { admin?: boolean }) {
  const revalidator = useRevalidator()
  const { pathname } = useLocation()
  const adminSurface = admin || matchPath('/admin/*', pathname) || matchPath('/login', pathname)
  const content = (
    <section
      className={
        adminSurface ? 'panel route-error-panel admin-error-surface' : 'panel route-error-panel'
      }
    >
      <h1>화면을 표시하지 못했습니다</h1>
      <InfoNotice role="alert" tone="error">
        다시 조회하거나 다른 메뉴를 선택해주세요.
      </InfoNotice>
      <div className="toolbar">
        {admin ? (
          <>
            <Button
              size="lg"
              variant="outline"
              disabled={revalidator.state !== 'idle'}
              onClick={() => void revalidator.revalidate()}
            >
              다시 조회
            </Button>
            <Button asChild size="lg" variant="outline">
              <Link to="/admin">관리자 홈</Link>
            </Button>
          </>
        ) : (
          <>
            <Button
              size="lg"
              variant="outline"
              disabled={revalidator.state !== 'idle'}
              onClick={() => void revalidator.revalidate()}
            >
              다시 조회
            </Button>
            <Link className="button button-outline" to="/admin">
              관리자 홈
            </Link>
          </>
        )}
      </div>
    </section>
  )
  return admin ? <Card asChild>{content}</Card> : content
}
