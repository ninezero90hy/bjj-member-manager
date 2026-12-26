import { useAdminListBudget } from '../hooks/useAdminListBudget'
import { InfoNotice } from '../components/InfoNotice'
import { Card } from '../components/ui/card'
import { Button } from '../components/ui/button'
import { Table } from '../components/ui/table'
import { ManagedAttendancePage } from './AdminAttendancePanel'
import { ManagedProductsPage } from './ManagedProductsPage'
import { useAdminAuth } from '../hooks/useAdminAuth'
import { useBranch } from '../hooks/useBranch'
import { CalendarCheck, Check, Circle, FileText } from 'lucide-react'
import { Link, Navigate } from 'react-router'
import { developmentTrackerUrl, featureGroups, laterFeatures } from '../config/features'
import { EmptyState, PageHeading } from '../components/shared'
import { useMembers } from '../hooks/useMembers'
import { formatKoreanDateTime } from '../domain/dateTime'

export function AttendancePage() {
  const { mode } = useAdminAuth()
  if (mode === 'authenticated') return <ManagedAttendancePage />
  return <PreviewAttendancePage />
}

function PreviewAttendancePage() {
  const branch = useBranch()
  const adminPath = `/admin/${branch.slug}`
  return (
    <>
      <PageHeading eyebrow="ATTENDANCE" title="출석 기록" />
      <Card asChild>
        <section className="panel">
          <CalendarCheck size={30} className="muted" aria-hidden="true" />
          <EmptyState title="출석 기록은 로그인 후 확인할 수 있습니다">
            저장된 출석 기록은 관리자 로그인 후 확인할 수 있습니다.
          </EmptyState>
          <Button asChild size="lg" variant="outline">
            <Link to={`${adminPath}/development`}>출석 기능 개발 범위 보기</Link>
          </Button>
        </section>
      </Card>
    </>
  )
}

export function SettingsPage() {
  const { mode } = useAdminAuth()
  const branch = useBranch()
  if (mode === 'authenticated') return <ManagedProductsPage key={branch.id} />
  return <PreviewSettingsPage />
}

function PreviewSettingsPage() {
  const { products: membershipProducts, metadata, loading, error } = useMembers()
  const listGroup = useAdminListBudget(true)
  function renderProducts() {
    if (error)
      return (
        <p role="alert" className="form-error">
          {error}
        </p>
      )
    if (loading) return <p role="status">상품을 불러오는 중입니다.</p>
    if (!membershipProducts.length)
      return (
        <EmptyState title="등록된 상품이 없습니다">
          이 지점에는 등록된 가상 상품이 없습니다.
        </EmptyState>
      )
    return (
      <div
        className="table-scroll"
        data-admin-list="preview-settings"
        data-admin-list-fit
        role="region"
        aria-label="미리보기 상품 목록"
        tabIndex={0}
      >
        <Table>
          <thead>
            <tr>
              <th>상품명</th>
              <th>기간</th>
            </tr>
          </thead>
          <tbody>
            {membershipProducts.map((item) => (
              <tr key={item.id}>
                <td>
                  <strong>{item.name}</strong>
                </td>
                <td>{item.durationMonths}개월</td>
              </tr>
            ))}
          </tbody>
        </Table>
      </div>
    )
  }

  return (
    <div ref={listGroup} className="admin-list-group">
      <PageHeading eyebrow="SETTINGS" title="기본 설정" />
      <Card asChild>
        <section className="panel">
          <div className="section-heading">
            <h2>기간형 회원권 상품</h2>
            <span className="preview-tag">가상 상품</span>
          </div>
          {renderProducts()}
          <InfoNotice>예시 상품 · 편집할 수 없습니다.</InfoNotice>
        </section>
      </Card>
      <Card asChild>
        <section className="panel">
          <div className="section-heading">
            <h2>데이터 조회 상태</h2>
          </div>
          {metadata ? (
            <dl className="detail-list">
              <div>
                <dt>마지막 불러오기</dt>
                <dd>{formatKoreanDateTime(metadata.loadedAt)}</dd>
              </div>
              <div>
                <dt>조회 원본</dt>
                <dd>가상 자료</dd>
              </div>
              <div>
                <dt>가상 자료 기준일</dt>
                <dd>{metadata.referenceDate}</dd>
              </div>
              <div>
                <dt>한국 시간 기준 날짜</dt>
                <dd>{metadata.today}</dd>
              </div>
            </dl>
          ) : (
            <p className="muted">조회 상태를 확인하지 못했습니다.</p>
          )}
        </section>
      </Card>
      <Card asChild>
        <section className="panel">
          <h2>출석 태블릿</h2>
          <EmptyState title="태블릿 관리는 로그인 후 사용할 수 있습니다">
            미리보기에서는 태블릿을 등록하거나 해제할 수 없습니다. 관리자 로그인 후 출석 태블릿을
            관리해주세요.
          </EmptyState>
        </section>
      </Card>
    </div>
  )
}

export function DevelopmentPage() {
  const { mode } = useAdminAuth()
  const branch = useBranch()
  if (mode === 'authenticated') return <Navigate to={`/admin/${branch.slug}`} replace />
  return (
    <>
      <PageHeading
        eyebrow="DEVELOPMENT SCOPE"
        title="개발 기능"
        description="운영 결정과 세부 작업의 진행 상태는 GitHub 이슈에서 관리합니다."
      />
      <p>
        <Button asChild size="lg" variant="outline">
          <a href={developmentTrackerUrl} target="_blank" rel="noopener noreferrer">
            GitHub 개발 이슈 보기
          </a>
        </Button>{' '}
        <Button asChild size="lg" variant="outline">
          <a href="/design-system/" target="_blank" rel="noopener noreferrer">
            MAT 공용 UI 샘플
          </a>
        </Button>
      </p>
      <div className="scope-grid">
        {featureGroups.map((group) => (
          <Card asChild key={group.id}>
            <section className="panel scope-card">
              <h2>{group.title}</h2>
              <p className="muted">{group.description}</p>
              <h3>현재 미리보기</h3>
              <ul>
                {group.preview.map((feature) => (
                  <li key={feature}>
                    <Check size={16} className="green" aria-hidden="true" />
                    {feature}
                  </li>
                ))}
              </ul>
              <h3>앞으로 개발할 기능</h3>
              <ul>
                {group.planned.map((feature) => (
                  <li key={feature}>
                    <Circle size={13} className="muted" aria-hidden="true" />
                    {feature}
                  </li>
                ))}
              </ul>
            </section>
          </Card>
        ))}
      </div>
      <Card asChild>
        <section className="panel">
          <div className="section-heading">
            <h2>프로젝트에 포함된 문서</h2>
            <FileText size={19} aria-hidden="true" />
          </div>
          <dl className="detail-list">
            <div>
              <dt>docs/requirements.md</dt>
              <dd>화면별 기능·운영 규칙·수용 기준</dd>
            </div>
            <div>
              <dt>docs/architecture.md</dt>
              <dd>데이터 구조·API·서버 권한 설계</dd>
            </div>
            <div>
              <dt>docs/roadmap.md</dt>
              <dd>현재 구현 범위·GitHub 이슈 관리 안내</dd>
            </div>
            <div>
              <dt>docs/reference-cornerman.md</dt>
              <dd>코너맨에서 확인한 기능과 참고 화면</dd>
            </div>
          </dl>
        </section>
      </Card>
      <Card asChild>
        <section className="panel">
          <h2>운영 이후 확장 후보</h2>
          <div className="tag-list">
            {laterFeatures.map((feature) => (
              <span key={feature}>{feature}</span>
            ))}
          </div>
        </section>
      </Card>
    </>
  )
}

export function NotFoundPage({ admin = false }: { admin?: boolean }) {
  const explanation = (
    <>
      <p className="eyebrow">404</p>
      <h1>페이지를 찾을 수 없습니다</h1>
      <InfoNotice>주소를 확인하거나 도장 현황으로 이동해주세요.</InfoNotice>
    </>
  )
  if (admin)
    return (
      <main className="admin-error-surface not-found-page">
        <Card className="not-found-card">
          {explanation}
          <Button asChild size="lg">
            <Link to="/admin">도장 현황으로 이동</Link>
          </Button>
        </Card>
      </main>
    )

  return (
    <main className="standalone-page">
      {explanation}
      <Link className="button button-primary" to="/admin">
        도장 현황으로 이동
      </Link>
    </main>
  )
}
