import { Link, useLocation, useNavigate, useNavigation } from 'react-router'
import { EmptyState, PageHeading } from '../components/shared'
import { useBranch } from '../hooks/useBranch'
import { useAdminDashboard } from '../hooks/useAdminDashboard'
import { daysUntil } from '../domain/membership'
import { parseDashboardSearch } from '../domain/adminDashboard'

function currentPage(search: string) {
  try {
    return parseDashboardSearch(new URLSearchParams(search))
  } catch {
    return 1
  }
}

/** 인증 홈에서 서버 날짜와 실제 D1 집계를 표시하며 회원 상세·연장 이동을 제공한다. */
export function ManagedDashboardPage() {
  const branch = useBranch()
  const location = useLocation()
  const navigate = useNavigate()
  const navigation = useNavigation()
  const page = currentPage(location.search)
  const { result, loading, error } = useAdminDashboard(branch.id, page)
  const pending = navigation.state !== 'idle'
  const adminPath = `/admin/${branch.slug}`
  function changePage(nextPage: number) {
    void navigate(`${adminPath}${nextPage === 1 ? '' : `?page=${nextPage}`}`)
  }
  return (
    <>
      <PageHeading
        eyebrow="GYM OVERVIEW"
        title="도장 현황"
        description="저장된 회원·회원권·출석을 한국 시간 기준으로 집계합니다."
      />
      <section aria-label="현황 조회">
        {loading && <p role="status">도장 현황을 불러오는 중입니다.</p>}
        {error && (
          <p role="alert" className="form-error">
            {error}
          </p>
        )}
      </section>
      {result && (
        <>
          <p className="helper-text dashboard-reference-date">
            기준 날짜: {result.today} (한국 시간)
          </p>
          <div className="stats-grid">
            <article className="stat-card" aria-label="오늘 출석 인원">
              <div className="stat-label">오늘 출석</div>
              <strong>
                {result.attendanceCount}
                <small>명</small>
              </strong>
              <p>하루 한 건 · 환불 후에도 기록 유지</p>
              <Link className="button button-outline" to={`${adminPath}/attendance`}>
                출석 기록 확인
              </Link>
            </article>
            <article className="stat-card" aria-label="이용 중 회원 수">
              <div className="stat-label">이용 중인 회원</div>
              <strong>
                {result.activeCount}
                <small>명</small>
              </strong>
              <p>현재 이용기간·실제 휴회·환불 반영</p>
            </article>
            <article className="stat-card" aria-label="만료 예정 회원 수">
              <div className="stat-label">7일 이내 만료</div>
              <strong>
                {result.expiringCount}
                <small>명</small>
              </strong>
              <p>
                {result.today} ~ {result.expiryThrough} · 양끝 포함
              </p>
            </article>
          </div>
          <section className="panel" aria-label="만료 예정 회원" aria-busy={pending}>
            <div className="section-heading">
              <h2>만료 예정 회원</h2>
              <Link to={`${adminPath}/members`}>회원 목록</Link>
            </div>
            {!result.members.length && (
              <EmptyState
                title={
                  result.expiringCount === 0
                    ? '7일 이내 만료 예정 회원이 없습니다'
                    : '이 페이지에는 만료 예정 회원이 없습니다'
                }
              >
                전체 회원권 상태는 회원 목록에서 확인할 수 있습니다.
              </EmptyState>
            )}
            <div className="member-summary-list">
              {result.members.map((member) => (
                <div key={member.id} className="member-summary">
                  <div>
                    <Link to={`${adminPath}/members/${encodeURIComponent(member.id)}`}>
                      {member.name}
                    </Link>
                    <span>
                      종료일 {member.endDate} ·{' '}
                      {daysUntil(member.endDate, result.today) === 0
                        ? '오늘 만료'
                        : `D-${daysUntil(member.endDate, result.today)}`}
                    </span>
                  </div>
                  <Link to={`${adminPath}/members/${encodeURIComponent(member.id)}?purchase=1`}>
                    회원권 연장 · {member.name}
                  </Link>
                </div>
              ))}
            </div>
            <nav className="pagination" aria-label="만료 예정 회원 목록 페이지">
              <button
                className="button button-outline"
                disabled={pending || page === 1}
                onClick={() => changePage(page - 1)}
                aria-label="이전 만료 페이지"
              >
                이전
              </button>
              <span className="pagination-current" aria-current="page">
                {page} 페이지
              </span>
              <button
                className="button button-outline"
                disabled={pending || !result.pagination.hasMore}
                onClick={() => changePage(page + 1)}
                aria-label="다음 만료 페이지"
              >
                다음
              </button>
            </nav>
          </section>
        </>
      )}
    </>
  )
}
