import { InfoNotice } from './InfoNotice'
import { Button } from './ui/button'
import { Card } from './ui/card'
import {
  ArrowUpRight,
  CalendarCheck,
  LayoutDashboard,
  ListChecks,
  Settings2,
  Users,
} from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { branches, defaultBranch } from '../config/branches'
import { GENERAL_ADMIN_PATHS } from '../config/adminNavigation'
import { BranchContext } from '../hooks/useBranch'
import { useAdminAuth } from '../hooks/useAdminAuth'
import { createAdminLandingRedirect } from '../services/adminLandingRedirect'
import { isMemberFilterNavigation } from '../services/adminInPageNavigation'
import {
  getAdminNavigationBranchSlug,
  isAccessNoticeDestination,
  isAdminNavigation,
} from '../services/adminRouteNavigation'
import { useCompactAdminHeader } from '../hooks/useCompactAdminHeader'
import { SelectControl } from './SelectControl'
import { BrandMark } from './BrandMark'
import { AdminMobileHeader } from './AdminMobileHeader'
import { DashboardExpirySettings } from './DashboardExpirySettings'
import { PageSkeleton } from './PagePlaceholder'
import { SessionLoadingPage } from './SessionLoadingPage'
import { NotFoundPage } from '../pages/ProjectPages'
import {
  Link,
  Navigate,
  NavLink,
  Outlet,
  useLocation,
  useNavigate,
  useNavigation,
  useOutletContext,
  useParams,
} from 'react-router'

const navigation = [
  {
    to: `/admin${GENERAL_ADMIN_PATHS.dashboard}`,
    label: '도장 현황',
    icon: LayoutDashboard,
    end: true,
  },
  { to: `/admin${GENERAL_ADMIN_PATHS.members}`, label: '회원 관리', icon: Users },
  { to: `/admin${GENERAL_ADMIN_PATHS.attendance}`, label: '출석 기록', icon: CalendarCheck },
  { to: `/admin${GENERAL_ADMIN_PATHS.settings}`, label: '기본 설정', icon: Settings2 },
  { to: '/admin/development', label: '개발 기능', icon: ListChecks },
]

function AdminBranchAccessNotice({ unavailable = false }: { unavailable?: boolean }) {
  const { session, logout, refreshSession } = useAdminAuth()
  const moving = isAdminNavigation(useNavigation())
  const location = useLocation()
  const title = useRef<HTMLHeadingElement>(null)
  const previousFocus = useRef<HTMLElement | null>(null)
  useLayoutEffect(() => {
    const lostFocus = previousFocus.current && !previousFocus.current.isConnected
    if (document.activeElement !== document.body) return
    if ((moving && lostFocus) || (!moving && isAccessNoticeDestination(location.state)))
      title.current?.focus({ preventScroll: true })
  }, [location.key, location.state, moving])
  return (
    <main
      className="account-page"
      aria-busy={moving || undefined}
      onFocusCapture={(event) => {
        if (event.target instanceof HTMLElement) previousFocus.current = event.target
      }}
    >
      <Card asChild>
        <section className="panel">
          <h1 ref={title} tabIndex={-1}>
            {unavailable ? '이 지점에 접근할 수 없습니다' : '배정된 지점이 없습니다'}
          </h1>
          {moving && <PageSkeleton />}
          {!moving && (
            <>
              <InfoNotice>총관리자에게 지점 배정을 요청해주세요.</InfoNotice>
              <nav className="branch-access-links" aria-label="접근 가능한 지점">
                {session?.dojos.map((dojo) => (
                  <Button asChild size="lg" variant="outline" key={dojo.id}>
                    <Link to={`/admin/${dojo.slug}`} state={{ focusFromAccessNotice: true }}>
                      {dojo.name} 열기
                    </Link>
                  </Button>
                ))}
                {session?.admin.role === 'super_admin' && (
                  <Button asChild size="lg" variant="outline">
                    <Link to="/admin/accounts" state={{ focusFromAccessNotice: true }}>
                      관리자 계정 관리
                    </Link>
                  </Button>
                )}
              </nav>
              <div className="branch-access-links">
                <Button size="lg" variant="outline" onClick={() => void refreshSession()}>
                  권한 다시 확인
                </Button>
                <Button size="lg" variant="outline" onClick={() => void logout()}>
                  로그아웃
                </Button>
              </div>
            </>
          )}
        </section>
      </Card>
    </main>
  )
}

/** 인증된 관리자는 서버가 배정한 범위에서 선택한 지점이나 첫 지점으로 이동한다. 지점 미배정은 안내 화면에 머문다. */
export function AdminLandingPage() {
  const { mode, epoch, session } = useAdminAuth()
  const navigate = useNavigate()
  const state: unknown = useLocation().state
  const preferredSlug =
    state && typeof state === 'object' && 'preferredBranchSlug' in state
      ? state.preferredBranchSlug
      : undefined
  const branch = session?.dojos.find((dojo) => dojo.slug === preferredSlug) ?? session?.dojos[0]
  useEffect(() => {
    if (mode !== 'authenticated' || !branch) return
    const target = `/admin/${branch.slug}`
    const state = createAdminLandingRedirect(target, epoch)
    void navigate(target, { replace: true, state })
  }, [branch, epoch, mode, navigate])
  if (mode === 'preview') return <Navigate to={`/admin/${defaultBranch.slug}`} replace />
  if (!branch) return <AdminBranchAccessNotice />
  return null
}

export function AdminLayout({
  pendingBranchSlug,
  children,
}: {
  pendingBranchSlug?: string
  children?: ReactNode
} = {}) {
  const { mode, epoch, session, logout } = useAdminAuth()
  const { branchSlug: routeBranchSlug } = useParams()
  const branchSlug = pendingBranchSlug ?? routeBranchSlug
  const navigate = useNavigate()
  const location = useLocation()
  const transition = useNavigation()
  const awaitingRoute = useOutletContext<boolean | undefined>()
  const returning = Boolean(
    mode === 'authenticated' &&
    (awaitingRoute ||
      (isAdminNavigation(transition) &&
        !isMemberFilterNavigation(location.pathname, transition.location))),
  )
  const compactHeader = useCompactAdminHeader()
  const main = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    if (returning || !isAccessNoticeDestination(location.state)) return
    if (document.activeElement === document.body) main.current?.focus({ preventScroll: true })
  }, [location.key, location.state, returning])
  const desktopHeader = useRef<HTMLElement>(null)
  const [desktopHeaderHeight, setDesktopHeaderHeight] = useState<number | undefined>()
  useLayoutEffect(() => {
    const element = desktopHeader.current
    if (!element || returning) return
    const observer = new ResizeObserver(() => {
      setDesktopHeaderHeight(element.getBoundingClientRect().height)
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [compactHeader, returning])
  const availableBranches = mode === 'preview' ? branches : (session?.dojos ?? [])
  const branch = availableBranches.find((candidate) => candidate.slug === branchSlug)
  if (!branch && awaitingRoute) return <SessionLoadingPage />
  if (!branch && mode === 'preview') return <NotFoundPage admin />
  if (!branch) return <AdminBranchAccessNotice unavailable />
  const adminPath = `/admin/${branch.slug}`
  const pendingSlug = getAdminNavigationBranchSlug(transition)
  const menuBranch = availableBranches.find((candidate) => candidate.slug === pendingSlug) ?? branch
  const menuPath = `/admin/${menuBranch.slug}`
  const selectBranch = (slug: string) => void navigate(`/admin/${slug}`, { flushSync: true })
  const accessKey = session
    ? `${session.admin.id}:${session.admin.version}:${branch.id}`
    : branch.id
  const visibleNavigation = navigation.filter(
    ({ to }) => mode === 'preview' || to !== '/admin/development',
  )
  const navigationLinks = (
    <>
      {!returning && session?.admin.role === 'super_admin' && (
        <NavLink
          to="/admin/accounts"
          state={{ branchSlug: branch.slug }}
          className="nav-link"
          data-return-protected
          data-return-account
        >
          <Users size={19} aria-hidden="true" />
          관리자 계정
        </NavLink>
      )}
      {returning && session?.admin.role === 'super_admin' && (
        <div className="nav-link admin-return-placeholder" aria-hidden="true">
          <Users size={19} aria-hidden="true" />
          관리자 계정
        </div>
      )}
      {visibleNavigation.map(({ to, label, icon: Icon, end }) => (
        <NavLink
          key={to}
          to={to.replace('/admin', menuPath)}
          end={end}
          data-return-focus={to === `/admin${GENERAL_ADMIN_PATHS.dashboard}` ? '' : undefined}
          className={({ isActive, isPending }) =>
            `nav-link${isActive ? ' active' : ''}${isPending ? ' pending' : ''}`
          }
        >
          <Icon size={19} aria-hidden="true" />
          {label}
        </NavLink>
      ))}
    </>
  )
  const shell = (expirySettings: ReactNode) => (
    <BranchContext.Provider value={branch}>
      <div className="admin-shell">
        {compactHeader && (
          <AdminMobileHeader
            key={location.key}
            branch={branch}
            availableBranches={availableBranches}
            returning={returning}
            onSelectBranch={selectBranch}
            settings={expirySettings}
          >
            {navigationLinks}
          </AdminMobileHeader>
        )}
        {!compactHeader && (
          <Link to={adminPath} className="brand admin-brand">
            <BrandMark size={32} />
            <span>
              MAT<span className="brand-caption">주짓수 도장 관리</span>
            </span>
          </Link>
        )}
        {!compactHeader && (
          <header
            ref={desktopHeader}
            className="topbar"
            style={{ minHeight: returning ? desktopHeaderHeight : undefined }}
          >
            {!returning && (
              <label className="branch-selector" data-return-protected>
                <span className="branch-selector-label">관리 지점</span>
                <SelectControl
                  aria-label="관리 지점"
                  value={branch.slug}
                  onChange={(event) => selectBranch(event.target.value)}
                >
                  {availableBranches.map((item) => (
                    <option key={item.id} value={item.slug}>
                      {item.name}
                    </option>
                  ))}
                </SelectControl>
              </label>
            )}
            {!returning && (
              <Button asChild size="lg" variant="outline">
                <Link to={`/kiosk/${branch.slug}`} data-return-protected>
                  태블릿 화면
                  <ArrowUpRight size={16} aria-hidden="true" />
                </Link>
              </Button>
            )}
            {!returning && session && (
              <div className="admin-session-control" data-return-protected>
                <span className="person-name">{session.admin.name}</span>
                <Button size="lg" variant="outline" onClick={() => void logout()}>
                  로그아웃
                </Button>
                {expirySettings}
              </div>
            )}
          </header>
        )}
        {!compactHeader && (
          <aside className="sidebar">
            <p className="nav-caption">도장 운영</p>
            <nav aria-label="관리자 메뉴">{navigationLinks}</nav>
          </aside>
        )}
        <div className="admin-main">
          <main ref={main} id="main-content" className="page-content" tabIndex={-1}>
            {mode === 'preview' && (
              <div className="preview-notice">가상 미리보기 · 변경 내용은 저장되지 않습니다.</div>
            )}
            {returning ? (
              <div aria-busy="true">
                <div className="admin-title-skeleton" aria-hidden="true" />
                <PageSkeleton />
              </div>
            ) : (
              <div key={accessKey}>{children ?? <Outlet />}</div>
            )}
          </main>
          <footer className="footer">MAT · 도장 회원 관리</footer>
        </div>
      </div>
    </BranchContext.Provider>
  )
  return (
    <DashboardExpirySettings
      scopeKey={`${epoch}:${branch.id}:${location.key}`}
      branch={branch}
      available={!returning && Boolean(session)}
    >
      {shell}
    </DashboardExpirySettings>
  )
}
