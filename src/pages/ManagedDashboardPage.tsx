import { Button } from '../components/ui/button'
import { Card } from '../components/ui/card'
import { Link, useNavigation } from 'react-router'
import { EmptyState, PageHeading } from '../components/shared'
import { useBranch } from '../hooks/useBranch'
import { useAdminDashboard } from '../hooks/useAdminDashboard'
import { daysUntil } from '../domain/membership'

/** 인증 홈에서 서버 날짜와 실제 D1 집계를 표시하며 회원 상세·연장 이동을 제공한다. */
export function ManagedDashboardPage() {
  const branch = useBranch()
  const navigation = useNavigation()
  const { result, loading, error } = useAdminDashboard(branch.id)
  const pending = navigation.state !== 'idle'
  const adminPath = `/admin/${branch.slug}`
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
          <p className="helper-text dashboard-reference-date">{result.today} · 한국 시간</p>
          <div className="stats-grid">
            <Card asChild>
              <article className="stat-card" aria-label="오늘 출석 인원">
                <div className="stat-label">오늘 출석</div>
                <strong>
                  {result.attendanceCount}
                  <small>명</small>
                </strong>
                <Button asChild size="lg" variant="outline">
                  <Link to={`${adminPath}/attendance`}>출석 기록 확인</Link>
                </Button>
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
                <div className="stat-label">7일 이내 만료</div>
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
          <details className="helper-text">
            <summary>집계 기준</summary>
            <p>오늘 출석은 회원당 하루 한 건이며, 환불 후에도 기존 출석 기록을 포함합니다.</p>
            <p>이용 중인 회원은 현재 이용기간·실제 휴회·환불 상태를 반영합니다.</p>
            <p>
              만료 예정은 마지막 이용일이 오늘부터 7일 뒤까지인 회원이며, 양끝 날짜를 포함합니다.
            </p>
          </details>
          <Card asChild>
            <section className="panel" aria-label="만료 예정 회원" aria-busy={pending}>
              <div className="section-heading">
                <h2>만료 예정 회원</h2>
                <Link to={`${adminPath}/members`}>회원 목록</Link>
              </div>
              {!result.members.length && (
                <EmptyState title="7일 이내 만료 예정 회원이 없습니다">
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
            </section>
          </Card>
        </>
      )}
    </>
  )
}
