import {
  ArrowUpRight,
  CalendarCheck,
  CircleHelp,
  LayoutDashboard,
  ListChecks,
  Settings2,
  Users,
} from 'lucide-react'
import { branches, findBranch } from '../config/branches'
import { BranchContext } from '../hooks/useBranch'
import { useAdminAuth } from '../hooks/useAdminAuth'
import { NotFoundPage } from '../pages/ProjectPages'
import { Link, NavLink, Outlet, useNavigate, useParams } from 'react-router'

const navigation = [
  { to: '/admin', label: '도장 현황', icon: LayoutDashboard, end: true },
  { to: '/admin/members', label: '회원 관리', icon: Users },
  { to: '/admin/attendance', label: '출석 기록', icon: CalendarCheck },
  { to: '/admin/settings', label: '기본 설정', icon: Settings2 },
  { to: '/admin/development', label: '개발 기능', icon: ListChecks },
]

export function AdminLayout() {
  const { session, logout } = useAdminAuth()
  const { branchSlug } = useParams()
  const navigate = useNavigate()
  const branch = findBranch(branchSlug)
  if (!branch) return <NotFoundPage />
  const adminPath = `/admin/${branch.slug}`
  return (
    <BranchContext.Provider value={branch}>
      <div className="admin-shell">
        <aside className="sidebar">
          <Link to={adminPath} className="brand">
            <span className="brand-symbol">M</span>
            <span>
              MAT<span className="brand-caption">주짓수 도장 관리</span>
            </span>
          </Link>
          <p className="nav-caption">도장 운영</p>
          <nav aria-label="관리자 메뉴">
            {session?.admin.role === 'super_admin' && (
              <NavLink to="/admin/accounts" className="nav-link">
                <Users size={19} aria-hidden="true" />
                관리자 계정
              </NavLink>
            )}
            {navigation.map(({ to, label, icon: Icon, end }) => (
              <NavLink
                key={to}
                to={to.replace('/admin', adminPath)}
                end={end}
                className={({ isActive }) => `nav-link${isActive ? ' active' : ''}`}
              >
                <Icon size={19} aria-hidden="true" />
                {label}
              </NavLink>
            ))}
          </nav>
          <div className="sidebar-bottom">
            <CircleHelp size={18} aria-hidden="true" />
            <div>
              개발용 스타터<span>가상 데이터 · 저장 기능 미연결</span>
            </div>
          </div>
        </aside>
        <div className="admin-main">
          <header className="topbar">
            <label className="branch-selector">
              <span>관리 지점</span>
              <select
                aria-label="관리 지점"
                value={branch.slug}
                onChange={(event) => navigate(`/admin/${event.target.value}`)}
              >
                {branches.map((item) => (
                  <option key={item.id} value={item.slug}>
                    {item.name}
                  </option>
                ))}
              </select>
            </label>
            <Link className="button button-outline" to={`/kiosk/${branch.slug}`}>
              태블릿 화면
              <ArrowUpRight size={16} aria-hidden="true" />
            </Link>
            {session && (
              <div className="admin-session-control">
                <span>{session.admin.name}</span>
                <button className="button button-outline" onClick={() => void logout()}>
                  로그아웃
                </button>
              </div>
            )}
          </header>
          <main id="main-content" className="page-content">
            <div className="preview-notice">
              가상 회원으로 구성한 화면 미리보기입니다. 회원 정보와 출석은 저장되지 않습니다.
            </div>
            <div key={branch.id}>
              <Outlet />
            </div>
          </main>
          <footer className="footer">
            MAT · 회원 관리 프로젝트
            <span>{branch.name} · 기간형 회원권 · 하루 1회 출석</span>
          </footer>
        </div>
      </div>
    </BranchContext.Provider>
  )
}
