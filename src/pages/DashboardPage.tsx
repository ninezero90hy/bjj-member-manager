import { Button } from '../components/ui/button'
import { Card } from '../components/ui/card'
import { useAdminAuth } from '../hooks/useAdminAuth'
import { ManagedDashboardPage } from './ManagedDashboardPage'
import { useBranch } from '../hooks/useBranch'
import { ArrowRight, Clock3, Tablet, Users } from 'lucide-react'
import { Link } from 'react-router'
import { PageHeading, StatusBadge } from '../components/shared'
import { daysUntil, getMembershipStatus } from '../domain/membership'
import { useMembers } from '../hooks/useMembers'
import { featureGroups } from '../config/features'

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
  const activeMembers = members.filter((member) => getMembershipStatus(member, today) === 'active')
  const expiringMembers = activeMembers.filter(
    (member) => member.membership && daysUntil(member.membership.endDate, today) <= 7,
  )
  function renderExpiringMembers() {
    if (loading) return <p className="muted">회원 정보를 불러오는 중입니다.</p>
    if (expiringMembers.length)
      return (
        <div className="member-summary-list">
          {expiringMembers.map((member) => (
            <Link
              key={member.id}
              to={`${adminPath}/members/${member.id}`}
              className="member-summary"
            >
              <div>
                <strong>{member.name}</strong>
                <span>
                  {member.membership?.productName} · {member.membership?.endDate}
                </span>
              </div>
              <span className="status-badge status-expired">
                {daysUntil(member.membership!.endDate, today) === 0
                  ? '오늘 만료'
                  : `D-${daysUntil(member.membership!.endDate, today)}`}
              </span>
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
    <>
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
      <details className="helper-text">
        <summary>집계 기준</summary>
        <p>서버의 한국 날짜로 회원권 상태를 확인하며, 종료일 당일까지 이용할 수 있습니다.</p>
      </details>
      <div className="dashboard-grid">
        <Card asChild>
          <section className="panel">
            <div className="section-heading">
              <h2>만료 예정 회원</h2>
              <Link to={`${adminPath}/members`}>
                회원 목록
                <ArrowRight size={15} aria-hidden="true" />
              </Link>
            </div>
            {renderExpiringMembers()}
          </section>
        </Card>
        <Card asChild>
          <section className="panel kiosk-teaser">
            <Tablet size={32} aria-hidden="true" />
            <h2>태블릿으로 회원권 확인</h2>
            <p>휴대폰 뒤 4자리로 회원을 찾는 흐름을 확인하세요.</p>
            <p className="demo-codes">1004 · 휴회 예시 / 1001 · 중복 번호</p>
            <Button asChild size="lg">
              <Link to={`/kiosk/${branch.slug}`}>
                출석 화면 미리보기
                <ArrowRight size={16} aria-hidden="true" />
              </Link>
            </Button>
          </section>
        </Card>
      </div>
      <Card asChild>
        <section className="panel">
          <div className="section-heading">
            <h2>이 프로젝트에서 만들 기능</h2>
            <Link to={`${adminPath}/development`}>
              개발 범위 보기
              <ArrowRight size={15} aria-hidden="true" />
            </Link>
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
    </>
  )
}
