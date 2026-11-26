import {
  ArrowUpRight,
  CalendarCheck,
  LayoutDashboard,
  ListChecks,
  Settings2,
  Users,
} from 'lucide-react'
import { useLayoutEffect, useRef, type MouseEvent, type ReactNode } from 'react'
import { branches, defaultBranch } from '../config/branches'
import { GENERAL_ADMIN_PATHS } from '../config/adminNavigation'
import { BranchContext } from '../hooks/useBranch'
import { useAdminAuth } from '../hooks/useAdminAuth'
import { useCompactAdminHeader } from '../hooks/useCompactAdminHeader'
import { SelectControl } from './SelectControl'
import { AdminMobileHeader } from './AdminMobileHeader'
import { NotFoundPage } from '../pages/ProjectPages'
import { SessionLoadingPage } from './SessionLoadingPage'
import { deferAdminMenu, useAdminReturn } from '../services/adminReturnNavigation'
import {
  Link,
  Navigate,
  NavLink,
  Outlet,
  useLocation,
  useNavigate,
  useNavigation,
  useParams,
  useRouteLoaderData,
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
  return (
    <main className="account-page">
      <section className="panel">
        <h1>{unavailable ? '이 지점에 접근할 수 없습니다' : '배정된 지점이 없습니다'}</h1>
        <p>총관리자에게 지점 배정을 요청해주세요.</p>
        <nav className="branch-access-links" aria-label="접근 가능한 지점">
          {session?.dojos.map((dojo) => (
            <Link className="button button-outline" key={dojo.id} to={`/admin/${dojo.slug}`}>
              {dojo.name} 열기
            </Link>
          ))}
          {session?.admin.role === 'super_admin' && (
            <Link className="button button-outline" to="/admin/accounts">
              관리자 계정 관리
            </Link>
          )}
        </nav>
        <div className="branch-access-links">
          <button className="button button-outline" onClick={() => void refreshSession()}>
            권한 다시 확인
          </button>
          <button className="button button-outline" onClick={() => void logout()}>
            로그아웃
          </button>
        </div>
      </section>
    </main>
  )
}

/** 인증된 관리자는 서버가 배정한 첫 지점으로 이동한다. 지점 미배정은 안내 화면에 머문다. */
export function AdminLandingPage() {
  const { mode, session } = useAdminAuth()
  if (mode === 'preview') return <Navigate to={`/admin/${defaultBranch.slug}`} replace />
  const branch = session?.dojos[0]
  if (!branch) return <AdminBranchAccessNotice />
  return <Navigate to={`/admin/${branch.slug}`} replace />
}

export function AdminLayout({
  pendingBranchSlug,
  children,
}: {
  pendingBranchSlug?: string
  children?: ReactNode
} = {}) {
  const { mode, epoch, session, logout } = useAdminAuth()
  const returnCycle = useAdminReturn()
  const confirmed = useRouteLoaderData<{ epoch: number }>('admin-auth')
  const returning = Boolean(
    returnCycle &&
    returnCycle.epoch === epoch &&
    (mode === 'loading' || confirmed?.epoch !== epoch),
  )
  const { branchSlug: routeBranchSlug } = useParams()
  const branchSlug = pendingBranchSlug ?? routeBranchSlug
  const navigate = useNavigate()
  const location = useLocation()
  const transition = useNavigation()
  const compactHeader = useCompactAdminHeader()
  const shell = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const scrollY = returnCycle?.layout?.windowScrollY
    if (!returning || scrollY === undefined) return
    window.scrollTo(window.scrollX, scrollY)
  }, [returning, returnCycle?.epoch, returnCycle?.layout?.windowScrollY])
  useLayoutEffect(() => {
    if (!returning || !returnCycle?.restoreFocus) return
    const active = document.activeElement
    if (
      active instanceof HTMLElement &&
      active.isConnected &&
      active !== document.body &&
      active !== document.documentElement &&
      active.tagName !== 'DIALOG'
    )
      return
    shell.current?.querySelector<HTMLElement>('[data-return-focus]')?.focus({ preventScroll: true })
  }, [returning, returnCycle?.epoch, returnCycle?.restoreFocus])
  const availableBranches = mode === 'preview' ? branches : (session?.dojos ?? [])
  const branch =
    returning && returnCycle && returnCycle.branchSlug === branchSlug
      ? { id: returnCycle.branchId, slug: returnCycle.branchSlug, name: '' }
      : availableBranches.find((candidate) => candidate.slug === branchSlug)
  if (!branch && mode === 'preview') return <NotFoundPage />
  if (!branch) return <AdminBranchAccessNotice unavailable />
  const adminPath = `/admin/${branch.slug}`
  const targetSlug = transition.location?.pathname.match(/^\/admin\/([^/]+)(?:\/|$)/u)?.[1]
  const leavingBranch = Boolean(
    targetSlug && targetSlug !== 'accounts' && targetSlug !== branch.slug,
  )
  if (leavingBranch) return <SessionLoadingPage label="다른 지점으로 이동 중입니다." />
  const accessKey = session
    ? `${session.admin.id}:${session.admin.version}:${branch.id}`
    : branch.id
  const visibleNavigation = navigation.filter(
    ({ to }) => mode === 'preview' || to !== '/admin/development',
  )
  const pendingPath = transition.location?.pathname
  const pendingLabel =
    pendingPath === '/admin/accounts'
      ? '관리자 계정'
      : visibleNavigation.find(({ to }) => to.replace('/admin', adminPath) === pendingPath)?.label
  function deferMenu(event: MouseEvent<HTMLAnchorElement>, destination: string) {
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    )
      return
    if (deferAdminMenu(destination)) event.preventDefault()
  }
  const navigationLinks = (
    <>
      {!returning && session?.admin.role === 'super_admin' && (
        <NavLink
          to="/admin/accounts"
          className="nav-link"
          data-return-protected
          data-return-account
        >
          <Users size={19} aria-hidden="true" />
          관리자 계정
        </NavLink>
      )}
      {returning && returnCycle?.accountMenuSpace && (
        <span
          className="nav-link admin-return-placeholder"
          aria-hidden="true"
          style={
            !compactHeader && returnCycle?.layout?.accountWidth
              ? {
                  width: returnCycle.layout.accountWidth,
                  minHeight: returnCycle.layout.accountHeight,
                }
              : undefined
          }
        >
          <Users size={19} aria-hidden="true" />
          {'\u00a0'}
        </span>
      )}
      {visibleNavigation.map(({ to, label, icon: Icon, end }) => (
        <NavLink
          key={to}
          to={to.replace('/admin', adminPath)}
          end={end}
          onClick={(event) => deferMenu(event, to.replace('/admin', adminPath))}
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
  return (
    <BranchContext.Provider value={branch}>
      <div
        className="admin-shell"
        ref={shell}
        style={returning ? { minHeight: returnCycle?.layout?.shellMinHeight } : undefined}
      >
        {compactHeader && (
          <AdminMobileHeader
            key={location.key}
            branch={branch}
            availableBranches={availableBranches}
            returning={returning}
            pending={Boolean(returning && returnCycle?.destination)}
            menuScrollTop={returnCycle?.layout?.menuScrollTop}
            utilityHeight={returnCycle?.layout?.utilityHeight}
          >
            {navigationLinks}
          </AdminMobileHeader>
        )}
        {!compactHeader && (
          <header
            className="topbar"
            style={returning ? { minHeight: returnCycle?.layout?.headerHeight } : undefined}
          >
            {!returning && (
              <Link to={adminPath} className="brand" data-return-protected>
                <span className="brand-symbol">M</span>
                <span>
                  MAT<span className="brand-caption">주짓수 도장 관리</span>
                </span>
              </Link>
            )}
            {!returning && (
              <label className="branch-selector" data-return-protected>
                <span className="branch-selector-label">관리 지점</span>
                <SelectControl
                  aria-label="관리 지점"
                  value={branch.slug}
                  onChange={(event) => navigate(`/admin/${event.target.value}`)}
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
              <Link
                className="button button-outline"
                to={`/kiosk/${branch.slug}`}
                data-return-protected
              >
                태블릿 화면
                <ArrowUpRight size={16} aria-hidden="true" />
              </Link>
            )}
            {!returning && session && (
              <div className="admin-session-control" data-return-protected>
                <span>{session.admin.name}</span>
                <button className="button button-outline" onClick={() => void logout()}>
                  로그아웃
                </button>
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
          <main id="main-content" className="page-content">
            {compactHeader && pendingLabel && pendingPath !== location.pathname && (
              <p className="mobile-navigation-status" role="status">
                {pendingLabel} 화면으로 이동 중
              </p>
            )}
            {mode === 'preview' && (
              <div className="preview-notice">가상 미리보기 · 변경 내용은 저장되지 않습니다.</div>
            )}
            {returning ? (
              <>
                {returnCycle?.destination && (
                  <p className="admin-return-status" role="status">
                    권한 확인 후 선택한 화면으로 이동합니다.
                  </p>
                )}
                <SessionLoadingPage allowKiosk={false} embedded />
              </>
            ) : (
              <div key={accessKey}>{children ?? <Outlet />}</div>
            )}
          </main>
          <footer className="footer">MAT · 도장 회원 관리</footer>
        </div>
      </div>
    </BranchContext.Provider>
  )
}
