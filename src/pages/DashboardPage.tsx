import { BusinessStatusBadge } from '../components/ui/badge'
import { useAdminListBudget } from '../hooks/useAdminListBudget'
import { MemberSortControl } from '../components/MemberSortControl'
import { useMemberSort } from '../hooks/useMemberSort'
import { effectiveMemberSort, sortEndDate, sortMembers } from '../domain/memberSort'
import { Card } from '../components/ui/card'
import { useAdminAuth } from '../hooks/useAdminAuth'
import { ManagedDashboardPage } from './ManagedDashboardPage'
import { useBranch } from '../hooks/useBranch'
import { ArrowRight, Clock3, Users } from 'lucide-react'
import { Link } from 'react-router'
import { PageHeading, StatusBadge } from '../components/shared'
import { daysUntil, getMembershipStatus } from '../domain/membership'
import { useMembers } from '../hooks/useMembers'
import { featureGroups } from '../config/features'
import '../styles/admin-dashboard.css'

const PREVIEW_EXPIRY_SUMMARY_ROWS = 3

/** 가상 도장 현황의 짧은 만료 요약은 한 번에 보여준다. */
function minimumPreviewExpiryListHeight(list: HTMLElement) {
  const summaryRows = Array.from(list.children).slice(0, PREVIEW_EXPIRY_SUMMARY_ROWS)
  return Math.ceil(
    summaryRows.reduce((height, row) => height + row.getBoundingClientRect().height, 0),
  )
}

export function DashboardPage() {
  const { mode } = useAdminAuth()
  const branch = useBranch()
  if (mode === 'authenticated') return <ManagedDashboardPage key={branch.id} />
  return <PreviewDashboardPage />
}

function PreviewDashboardPage() {
  const branch = useBranch()
  const adminPath = `/admin/${branch.slug}`
  const { members, loading, error, today } = useMembers()
  const listGroup = useAdminListBudget(!error, minimumPreviewExpiryListHeight)
  const activeMembers = members.filter((member) => getMembershipStatus(member, today) === 'active')
  const expiringMembers = activeMembers.filter(
    (member) => member.membership && daysUntil(member.membership.endDate, today) <= 7,
  )
  const { sort, setSort } = useMemberSort()
  const sortable = expiringMembers.map((member) => ({
    ...member,
    endDate: sortEndDate(member, today),
  }))
  const effectiveSort = effectiveMemberSort(sortable, sort)
  const sorted = sortMembers(sortable, effectiveSort, today ?? '')
  function renderExpiringMembers() {
    if (loading) return <p className="muted">회원 정보를 불러오는 중입니다.</p>
    if (expiringMembers.length)
      return (
        <div
          className="member-summary-list"
          data-admin-list="preview-dashboard"
          data-admin-list-fit
        >
          {sorted.map((member) => (
            <Link
              key={member.id}
              to={`${adminPath}/members/${member.id}`}
              className="member-summary"
            >
              <div>
                <strong className="person-name">{member.name}</strong>
                <span>
                  {member.membership?.productName} · {member.membership?.endDate}
                </span>
              </div>
              {daysUntil(member.membership!.endDate, today) === 0 ? (
                <BusinessStatusBadge tone="warning">오늘 만료</BusinessStatusBadge>
              ) : (
                <span>{`D-${daysUntil(member.membership!.endDate, today)}`}</span>
              )}
            </Link>
          ))}
        </div>
      )
    return <p className="muted">7일 이내 만료 예정인 샘플 회원이 없습니다.</p>
  }

  if (error) {
    return (
      <>
        <PageHeading eyebrow="GYM OVERVIEW" title="도장 현황" />
        <Card asChild>
          <section className="panel">
            <p className="form-error" role="alert">
              {error}
            </p>
          </section>
        </Card>
      </>
    )
  }
  return (
    <div ref={listGroup} className="admin-list-group">
      <PageHeading eyebrow="GYM OVERVIEW" title="도장 현황" />
      <div className="stats-grid">
        <Card asChild>
          <article className="stat-card">
            <div className="stat-label">
              샘플 회원
              <Users size={19} aria-hidden="true" />
            </div>
            <strong>
              {loading ? '—' : members.length}
              <small>명</small>
            </strong>
          </article>
        </Card>
        <Card asChild>
          <article className="stat-card">
            <div className="stat-label">
              이용 중인 회원
              <Users size={19} aria-hidden="true" />
            </div>
            <strong>
              {loading ? '—' : activeMembers.length}
              <small>명</small>
            </strong>
          </article>
        </Card>
        <Card asChild>
          <article className="stat-card">
            <div className="stat-label">
              7일 이내 만료
              <Clock3 size={19} aria-hidden="true" />
            </div>
            <strong>
              {loading ? '—' : expiringMembers.length}
              <small>명</small>
            </strong>
          </article>
        </Card>
      </div>
      <Card asChild>
        <section className="panel dashboard-expiry-panel">
          <div className="section-heading">
            <h2>만료 예정 회원</h2>
            <Link className="dashboard-member-list-link" to={`${adminPath}/members`}>
              회원 목록으로 이동
              <ArrowRight size={15} aria-hidden="true" />
            </Link>
          </div>
          <MemberSortControl members={sortable} sort={sort} onChange={setSort} />
          {renderExpiringMembers()}
        </section>
      </Card>
      <Card asChild>
        <section className="panel">
          <div className="section-heading">
            <h2>이 프로젝트에서 만들 기능</h2>
          </div>
          <div className="feature-summary-grid">
            {featureGroups.map((group, index) => (
              <div key={group.id} className="feature-summary">
                <span className="feature-number">0{index + 1}</span>
                <h3>{group.title}</h3>
                <p>{group.description}</p>
              </div>
            ))}
          </div>
        </section>
      </Card>
      <p className="legend-line">
        <StatusBadge status="active" />
        현재 회원권의 날짜와 휴회 여부로 상태를 계산합니다.
      </p>
    </div>
  )
}
