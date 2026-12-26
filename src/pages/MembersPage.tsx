import { useAdminListBudget } from '../hooks/useAdminListBudget'
import { InfoNotice } from '../components/InfoNotice'
import { MemberSortControl } from '../components/MemberSortControl'
import { useMemberSort } from '../hooks/useMemberSort'
import { effectiveMemberSort, sortEndDate, sortMembers } from '../domain/memberSort'
import { useBranch } from '../hooks/useBranch'
import { SelectControl } from '../components/SelectControl'
import { useState } from 'react'
import { ArrowLeft, ArrowRight, Search } from 'lucide-react'
import { Link, useLocation, useParams } from 'react-router'
import { memberListReturnSearch } from '../services/adminInPageNavigation'
import {
  AdminStatusBadge,
  EmptyState,
  MemberDirectoryStatus,
  PageHeading,
} from '../components/shared'
import { statusLabels } from '../config/statusLabels'
import { daysUntil, getMembershipStatus } from '../domain/membership'
import type { MembershipProduct, MembershipStatus } from '../domain/types'
import { useMembers } from '../hooks/useMembers'
import { MemberHistoryPanel } from './MemberHistoryPanel'
import { useAdminAuth } from '../hooks/useAdminAuth'
import { ManagedMembersPage, ManagedMemberDetailPage } from './ManagedMembersPage'
import { formatPhoneNumber } from '../domain/phone'
import { Button } from '../components/ui/button'
import { Card } from '../components/ui/card'
import { Table } from '../components/ui/table'
import { Input } from '../components/ui/input'
import '../styles/member-directory.css'

function isMembershipStatus(value: string): value is MembershipStatus {
  return Object.hasOwn(statusLabels, value)
}

export function MembersPage() {
  const { mode } = useAdminAuth()
  if (mode === 'authenticated') return <ManagedMembersPage />
  return <PreviewMembersPage />
}

export function MemberDetailPage() {
  const { mode } = useAdminAuth()
  if (mode === 'authenticated') return <ManagedMemberDetailPage />
  return <PreviewMemberDetailPage />
}

function PreviewMembersPage() {
  const branch = useBranch()
  const location = useLocation()
  const adminPath = `/admin/${branch.slug}`
  const { members, loading, error, today } = useMembers()
  const listGroup = useAdminListBudget(true)
  const [query, setQuery] = useState('')
  const [status, setStatus] = useState<MembershipStatus | 'all'>('all')
  const normalizedQuery = query.trim().replace(/-/g, '').toLowerCase()
  const filtered = members
    .map((member) => ({ ...member, membershipStatus: getMembershipStatus(member, today) }))
    .filter(
      (member) =>
        (status === 'all' || member.membershipStatus === status) &&
        (member.name.toLowerCase().includes(normalizedQuery) ||
          member.phone.replace(/-/g, '').includes(normalizedQuery)),
    )
  const { sort, setSort } = useMemberSort()
  const sortable = filtered.map((member) => ({
    ...member,
    endDate: sortEndDate(member, today),
  }))
  const effectiveSort = effectiveMemberSort(sortable, sort)
  const sorted = sortMembers(sortable, effectiveSort, today ?? '')
  function renderMemberList() {
    if (error) return null
    if (loading)
      return (
        <p role="status" className="muted">
          회원 정보를 불러오는 중입니다.
        </p>
      )
    if (!filtered.length)
      return (
        <EmptyState title="검색 결과가 없습니다">
          이름이나 전화번호, 회원권 상태를 다시 확인해주세요.
        </EmptyState>
      )
    return (
      <div
        className="table-scroll member-directory-scroll"
        data-admin-list="preview-members"
        data-admin-list-fit
        role="region"
        aria-label="회원 목록 표"
        tabIndex={0}
      >
        <Table>
          <thead>
            <tr>
              <th>회원</th>
              <th>전화번호</th>
              <th>벨트</th>
              <th>회원권</th>
              <th>종료일</th>
              <th className="member-directory-state-column">상태</th>
              <th>
                <span className="sr-only">상세 조회</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {sorted.map((member) => (
              <tr key={member.id}>
                <td>
                  <div className="member-directory-identity">
                    <strong>{member.name}</strong>
                    <span
                      className="member-directory-mobile-status"
                      data-session-balance={
                        member.membership?.terms?.type === 'sessions' || undefined
                      }
                      aria-hidden="true"
                    >
                      <MemberDirectoryStatus
                        status={member.membershipStatus}
                        terms={member.membership?.terms}
                      />
                    </span>
                  </div>
                </td>
                <td>{formatPhoneNumber(member.phone)}</td>
                <td>
                  {member.belt} · {member.stripes}그랄
                </td>
                <td>
                  <span className="table-text">{member.membership?.productName ?? '—'}</span>
                </td>
                <td>{member.membership?.endDate ?? '—'}</td>
                <td className="member-directory-state-column">
                  <MemberDirectoryStatus
                    status={member.membershipStatus}
                    terms={member.membership?.terms}
                  />
                </td>
                <td>
                  <Link
                    className="table-link"
                    to={`${adminPath}/members/${member.id}`}
                    state={{ memberList: { pathname: location.pathname, search: location.search } }}
                    aria-label={`${member.name} 상세 조회`}
                  >
                    상세
                    <ArrowRight size={14} aria-hidden="true" />
                  </Link>
                </td>
              </tr>
            ))}
          </tbody>
        </Table>
      </div>
    )
  }

  return (
    <div ref={listGroup} className="admin-list-group member-directory">
      <PageHeading
        eyebrow="MEMBERS"
        title="회원 관리"
        action={
          <Button asChild variant="outline" size="lg">
            <Link to={`${adminPath}/development`}>
              등록·수정 개발 명세
              <ArrowRight size={15} aria-hidden="true" />
            </Link>
          </Button>
        }
      />
      <Card className="panel">
        <div className="toolbar member-filters member-preview-filters">
          <label className="search-field member-search-filter">
            <Search size={18} aria-hidden="true" />
            <span className="sr-only">회원 이름 또는 전화번호 검색</span>
            <Input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="회원 이름 또는 전화번호 검색"
            />
          </label>
          <MemberSortControl members={sortable} sort={sort} onChange={setSort} />
          <label className="date-filter-field">
            <span>회원권 상태</span>
            <SelectControl
              value={status}
              onChange={(event) => {
                const selectedStatus = event.target.value
                if (selectedStatus === 'all' || isMembershipStatus(selectedStatus))
                  setStatus(selectedStatus)
              }}
            >
              <option value="all">전체 회원</option>
              {Object.entries(statusLabels).map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </SelectControl>
          </label>
        </div>
        {error && (
          <p role="alert" className="form-error">
            {error}
          </p>
        )}
        {renderMemberList()}
        {!loading && !error && (
          <p className="table-caption" aria-live="polite">
            총 {filtered.length}명 · 가상 회원 데이터
          </p>
        )}
      </Card>
    </div>
  )
}

function PreviewMemberDetailPage() {
  const branch = useBranch()
  const location = useLocation()
  const pathname = `/admin/${branch.slug}/members`
  const list = { pathname, search: memberListReturnSearch(pathname, location.state) }
  const { memberId } = useParams()
  const { members, products, loading, error, today } = useMembers()
  const member = members.find((item) => item.id === memberId)
  const listGroup = useAdminListBudget(Boolean(member) && !loading && !error)
  if (loading) return <p role="status">회원 정보를 불러오는 중입니다.</p>
  if (error) return <p role="alert">{error}</p>
  if (!member)
    return (
      <EmptyState title="회원을 찾을 수 없습니다">
        <Link to={list}>회원 목록으로 돌아가기</Link>
      </EmptyState>
    )
  const status = getMembershipStatus(member, today)
  return (
    <div ref={listGroup} className="admin-list-group">
      <Link className="back-link" to={list}>
        <ArrowLeft size={16} aria-hidden="true" />
        회원 목록
      </Link>
      <PageHeading
        eyebrow="MEMBER PROFILE"
        title={<span className="person-name">{member.name}</span>}
      />
      <div className="detail-grid">
        <Card className="panel">
          <div className="section-heading">
            <h2>회원 정보</h2>
            <AdminStatusBadge status={status} />
          </div>
          <dl className="detail-list">
            <div>
              <dt>전화번호</dt>
              <dd>{formatPhoneNumber(member.phone)}</dd>
            </div>
            <div>
              <dt>벨트·스트라이프</dt>
              <dd>
                {member.belt} · {member.stripes}그랄
              </dd>
            </div>
            <div>
              <dt>최근 구매 상품</dt>
              <dd>
                {member.membership
                  ? (member.membership.productName ?? '구매 상품 정보 없음')
                  : '등록된 회원권 없음'}
              </dd>
            </div>
            <div>
              <dt>현재 이용기간</dt>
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
                  ? `${daysUntil(member.membership.endDate, today) + 1}일 · 종료일 당일까지 이용`
                  : statusLabels[status]}
              </dd>
            </div>
            <div>
              <dt>메모</dt>
              <dd>{member.note || '—'}</dd>
            </div>
          </dl>
        </Card>
        {products.length ? (
          <MembershipProductsPreview membershipProducts={products} />
        ) : (
          <Card className="panel">
            <EmptyState title="등록된 상품이 없습니다">
              이 지점에는 등록된 가상 상품이 없습니다.
            </EmptyState>
          </Card>
        )}
      </div>
      <MemberHistoryPanel
        branchId={branch.id}
        memberId={member.id}
        currentPeriodId={member.membership?.id}
      />
    </div>
  )
}

function MembershipProductsPreview({
  membershipProducts,
}: {
  membershipProducts: MembershipProduct[]
}) {
  return (
    <Card className="panel">
      <div className="section-heading">
        <h2>회원권 상품</h2>
        <span className="preview-tag">가상 상품</span>
      </div>
      <dl className="detail-list" data-admin-list="preview-member-products" data-admin-list-fit>
        {membershipProducts.map((product) => (
          <div key={product.id}>
            <dt>{product.name}</dt>
            <dd>{product.durationMonths}개월</dd>
          </div>
        ))}
      </dl>
      <InfoNotice>회원권 등록·연장·결제 기록은 관리자 로그인 후 처리할 수 있습니다.</InfoNotice>
    </Card>
  )
}
