import { useBranch } from '../hooks/useBranch'
import { useState } from 'react'
import { ArrowLeft, ArrowRight, Search } from 'lucide-react'
import { Link, useParams } from 'react-router'
import { EmptyState, PageHeading, StatusBadge } from '../components/shared'
import { statusLabels } from '../config/statusLabels'
import {
  calculateMembershipDates,
  daysUntil,
  getMembershipStatus,
  getRenewalStartDate,
} from '../domain/membership'
import type { Member, MembershipProduct, MembershipStatus } from '../domain/types'
import { useMembers } from '../hooks/useMembers'

export function MembersPage() {
  const branch = useBranch()
  const adminPath = `/admin/${branch.slug}`
  const { members, loading, error } = useMembers()
  const [query, setQuery] = useState('')
  const [status, setStatus] = useState<MembershipStatus | 'all'>('all')
  const normalizedQuery = query.trim().replace(/-/g, '').toLowerCase()
  const filtered = members.filter(
    (member) =>
      (status === 'all' || getMembershipStatus(member) === status) &&
      (member.name.toLowerCase().includes(normalizedQuery) ||
        member.phone.replace(/-/g, '').includes(normalizedQuery)),
  )
  return (
    <>
      <PageHeading
        eyebrow="MEMBERS"
        title="회원 관리"
        description="회원 정보와 회원권 상태를 함께 확인합니다."
        action={
          <Link className="button button-outline" to={`${adminPath}/development`}>
            등록·수정 개발 명세
            <ArrowRight size={15} aria-hidden="true" />
          </Link>
        }
      />
      <section className="panel">
        <div className="toolbar">
          <label className="search-field">
            <Search size={18} aria-hidden="true" />
            <span className="sr-only">회원 이름 또는 전화번호 검색</span>
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="회원 이름 또는 전화번호 검색"
            />
          </label>
          <label className="filter-field">
            <span>회원권 상태</span>
            <select
              value={status}
              onChange={(event) => setStatus(event.target.value as MembershipStatus | 'all')}
            >
              <option value="all">전체 회원</option>
              {Object.entries(statusLabels).map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>
          </label>
        </div>
        {error && (
          <p role="alert" className="form-error">
            {error}
          </p>
        )}
        {error ? null : loading ? (
          <p role="status" className="muted">
            회원 정보를 불러오는 중입니다.
          </p>
        ) : filtered.length === 0 ? (
          <EmptyState title="검색 결과가 없습니다">
            이름이나 전화번호, 회원권 상태를 다시 확인해주세요.
          </EmptyState>
        ) : (
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>회원</th>
                  <th>전화번호</th>
                  <th>벨트</th>
                  <th>회원권</th>
                  <th>종료일</th>
                  <th>상태</th>
                  <th>
                    <span className="sr-only">상세 조회</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((member) => (
                  <tr key={member.id}>
                    <td>
                      <strong>{member.name}</strong>
                    </td>
                    <td>{member.phone}</td>
                    <td>
                      {member.belt} · {member.stripes}그랄
                    </td>
                    <td>{member.membership?.productName ?? '—'}</td>
                    <td>{member.membership?.endDate ?? '—'}</td>
                    <td>
                      <StatusBadge status={getMembershipStatus(member)} />
                    </td>
                    <td>
                      <Link
                        className="table-link"
                        to={`${adminPath}/members/${member.id}`}
                        aria-label={`${member.name} 상세 조회`}
                      >
                        상세
                        <ArrowRight size={14} aria-hidden="true" />
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {!error && (
          <p className="table-caption" aria-live="polite">
            총 {filtered.length}명 · 가상 회원 데이터
          </p>
        )}
      </section>
    </>
  )
}

export function MemberDetailPage() {
  const branch = useBranch()
  const adminPath = `/admin/${branch.slug}`
  const { memberId } = useParams()
  const { members, products, loading, error } = useMembers()
  const member = members.find((item) => item.id === memberId)
  if (loading) return <p role="status">회원 정보를 불러오는 중입니다.</p>
  if (error) return <p role="alert">{error}</p>
  if (!member)
    return (
      <EmptyState title="회원을 찾을 수 없습니다">
        <Link to={`${adminPath}/members`}>회원 목록으로 돌아가기</Link>
      </EmptyState>
    )
  const status = getMembershipStatus(member)
  return (
    <>
      <Link className="back-link" to={`${adminPath}/members`}>
        <ArrowLeft size={16} aria-hidden="true" />
        회원 목록
      </Link>
      <PageHeading
        eyebrow="MEMBER PROFILE"
        title={member.name}
        description="회원의 기본 정보와 현재 회원권을 확인합니다."
      />
      <div className="detail-grid">
        <section className="panel">
          <div className="section-heading">
            <h2>회원 정보</h2>
            <StatusBadge status={status} />
          </div>
          <dl className="detail-list">
            <div>
              <dt>전화번호</dt>
              <dd>{member.phone}</dd>
            </div>
            <div>
              <dt>벨트·스트라이프</dt>
              <dd>
                {member.belt} · {member.stripes}그랄
              </dd>
            </div>
            <div>
              <dt>회원권</dt>
              <dd>{member.membership?.productName ?? '등록된 회원권 없음'}</dd>
            </div>
            <div>
              <dt>이용 기간</dt>
              <dd>
                {member.membership
                  ? `${member.membership.startDate} ~ ${member.membership.endDate}`
                  : '—'}
              </dd>
            </div>
            <div>
              <dt>남은 기간</dt>
              <dd>
                {status === 'active' && member.membership
                  ? `${daysUntil(member.membership.endDate) + 1}일 · 종료일 당일까지 이용`
                  : statusLabels[status]}
              </dd>
            </div>
            <div>
              <dt>메모</dt>
              <dd>{member.note || '—'}</dd>
            </div>
          </dl>
        </section>
        {products.length ? (
          <MembershipPlanner key={member.id} member={member} membershipProducts={products} />
        ) : (
          <section className="panel">
            <EmptyState title="등록된 상품이 없습니다">
              이 지점에는 등록된 가상 상품이 없습니다.
            </EmptyState>
          </section>
        )}
      </div>
      <section className="panel">
        <h2>회원권 변경·출석 이력</h2>
        <EmptyState title="저장된 이력이 없습니다">
          회원권 등록·연장과 출석 저장 기능을 연결하면 이곳에서 이력을 확인합니다.
        </EmptyState>
      </section>
    </>
  )
}

function MembershipPlanner({
  member,
  membershipProducts,
}: {
  member: Member
  membershipProducts: MembershipProduct[]
}) {
  const [productId, setProductId] = useState(membershipProducts[0].id)
  const [startDate, setStartDate] = useState(() => getRenewalStartDate(member.membership?.endDate))
  const product = membershipProducts.find((item) => item.id === productId)!
  let range: { startDate: string; endDate: string } | undefined
  let error = ''
  try {
    range = calculateMembershipDates(startDate, product.durationDays)
  } catch {
    error = '유효한 시작일을 선택해주세요.'
  }
  return (
    <section className="panel">
      <div className="section-heading">
        <h2>회원권 기간 계산</h2>
        <span className="preview-tag">미리보기</span>
      </div>
      <p className="muted">이용 중이면 종료 다음 날, 만료되었으면 오늘부터 계산합니다.</p>
      <div className="form-fields">
        <label>
          회원권 상품
          <select value={productId} onChange={(event) => setProductId(event.target.value)}>
            {membershipProducts.map((item) => (
              <option value={item.id} key={item.id}>
                {item.name} · {item.durationDays}일
              </option>
            ))}
          </select>
        </label>
        <label>
          시작일
          <input
            type="date"
            value={startDate}
            onChange={(event) => setStartDate(event.target.value)}
          />
        </label>
      </div>
      {error ? (
        <p role="alert" className="form-error">
          {error}
        </p>
      ) : (
        <div className="calculation-result" aria-live="polite">
          <span>계산된 이용 기간</span>
          <strong>
            {range!.startDate} ~ {range!.endDate}
          </strong>
          <span>
            {product.durationDays}일 · {product.price.toLocaleString('ko-KR')}원 / 가상 상품 가격
          </span>
        </div>
      )}
      <p className="helper-text">
        기간 계산만 제공합니다. 회원권 등록·연장과 결제 정보는 저장되지 않습니다.
      </p>
    </section>
  )
}
