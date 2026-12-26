import { MemberSortControl } from '../components/MemberSortControl'
import { useMemberSort } from '../hooks/useMemberSort'
import { effectiveMemberSort, sortMembers } from '../domain/memberSort'
import { Card } from '../components/ui/card'
import { DashboardExpiryTable } from './DashboardExpiryTable'
import { DashboardRecentExpiryPanel } from './DashboardRecentExpiryPanel'
import { Link, useNavigation } from 'react-router'
import { EmptyState, PageHeading } from '../components/shared'
import { useBranch } from '../hooks/useBranch'
import { useAdminDashboard } from '../hooks/useAdminDashboard'
import { useAdminListBudget } from '../hooks/useAdminListBudget'
import { daysUntil } from '../domain/membership'

/** 인증 홈에서 출석·회원권 집계와 만료 예정 회원의 상세·연장 링크를 표시한다. */
export function ManagedDashboardPage() {
  const branch = useBranch()
  const navigation = useNavigation()
  const { result, loading, error } = useAdminDashboard(branch.id)
  const listGroup = useAdminListBudget(Boolean(result))
  const pending = navigation.state !== 'idle'
  const { sort, setSort } = useMemberSort()
  const effectiveSort = effectiveMemberSort(result?.members ?? [], sort, { expiryDefault: true })
  const members = sortMembers(result?.members ?? [], effectiveSort, result?.today ?? '')
  const adminPath = `/admin/${branch.slug}`
  const expiryLabel = result ? `${daysUntil(result.expiryThrough, result.today)}일 이내 만료` : ''
  return (
    <>
      <PageHeading eyebrow="GYM OVERVIEW" title="도장 현황" />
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
          <div className="stats-grid">
            <Card asChild>
              <article className="stat-card" aria-label="오늘 출석 인원">
                <div className="stat-label">오늘 출석</div>
                <strong>
                  {result.attendanceCount}
                  <small>명</small>
                </strong>
              </article>
            </Card>
            <Card asChild>
              <article className="stat-card" aria-label="이용 중 회원 수">
                <div className="stat-label">이용 중인 회원</div>
                <strong>
                  {result.activeCount}
                  <small>명</small>
                </strong>
              </article>
            </Card>
            <Card asChild>
              <article className="stat-card" aria-label="만료 예정 회원 수">
                <div className="stat-label">{expiryLabel}</div>
                <strong>
                  {result.expiringCount}
                  <small>명</small>
                </strong>
                <p>
                  만료일 {result.today}~{result.expiryThrough} 포함
                </p>
              </article>
            </Card>
          </div>
          <div className="dashboard-expiry-layout">
            <div
              ref={listGroup}
              className="admin-list-group dashboard-expiry-lists"
              data-recent={Boolean(result.recentlyExpiredMembers)}
            >
              <Card asChild>
                <section
                  className="panel dashboard-expiry-panel"
                  aria-label="만료 예정 회원"
                  aria-busy={pending}
                >
                  <div className="section-heading">
                    <div>
                      <h2>만료 예정 회원</h2>
                      {result.recentlyExpiredMembers && (
                        <p className="dashboard-expiry-range">
                          {result.today} ~ {result.expiryThrough}
                        </p>
                      )}
                    </div>
                    <Link className="dashboard-member-list-link" to={`${adminPath}/members`}>
                      회원 목록으로 이동 <span aria-hidden="true">→</span>
                    </Link>
                  </div>
                  <MemberSortControl
                    members={result.members}
                    sort={sort}
                    onChange={setSort}
                    expiryDefault
                  />
                  <div
                    data-admin-list="dashboard-upcoming"
                    data-admin-list-fit
                    className={`dashboard-expiry-scroll${result.members.length === 0 ? ' dashboard-expiry-empty' : ''}`}
                  >
                    {!result.members.length && (
                      <EmptyState title={`${expiryLabel} 예정 회원이 없습니다`}>
                        전체 회원권 상태는 회원 목록에서 확인할 수 있습니다.
                      </EmptyState>
                    )}
                    {result.members.length > 0 && (
                      <DashboardExpiryTable
                        members={members}
                        today={result.today}
                        adminPath={adminPath}
                      />
                    )}
                  </div>
                </section>
              </Card>
              {result.recentlyExpiredMembers && (
                <DashboardRecentExpiryPanel
                  key={branch.id}
                  members={result.recentlyExpiredMembers}
                  today={result.today}
                  adminPath={adminPath}
                  pending={pending}
                />
              )}
            </div>
          </div>
        </>
      )}
    </>
  )
}
