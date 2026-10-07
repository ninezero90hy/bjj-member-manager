import { MemberTransferPanel } from './MemberTransferPanel'
import { AdminAttendancePanel } from './AdminAttendancePanel'
import { MembershipPausePanel } from './MembershipPausePanel'
import { MembershipRefundPanel } from './MembershipRefundPanel'
import { MembershipCompensationPanel } from './MembershipCompensationPanel'
import { MembershipAdjustmentPanel } from './MembershipAdjustmentPanel'
import { MembershipPurchasePanel } from './MembershipPurchasePanel'
import { MemberChangeHistory } from './MemberChangeHistory'
import { MemberChangePanel } from './MemberChangePanel'
import { useState } from 'react'
import { ArrowLeft, ArrowRight, Search } from 'lucide-react'
import { Link, useNavigate, useParams } from 'react-router'
import { EmptyState, PageHeading, StatusBadge } from '../components/shared'
import { SelectControl } from '../components/SelectControl'
import { statusLabels } from '../config/statusLabels'
import { MEMBER_STATES, type ManagedMember, type MemberSearch } from '../domain/memberManagement'
import { useBranch } from '../hooks/useBranch'
import { useManagedMembers } from '../hooks/useManagedMembers'
import { useMemberRegistration } from '../hooks/useMemberRegistration'
import { MemberHistoryPanel } from './MemberHistoryPanel'

const memberStateLabels = { ...statusLabels, withdrawn: '탈퇴' }
const DEFAULT_SEARCH: MemberSearch = { q: '', status: 'all', page: 1 }

function MemberStateBadge({ member }: { member: ManagedMember }) {
  if (member.status === 'withdrawn') return <span className="status-badge">탈퇴</span>
  return <StatusBadge status={member.status} />
}

function MemberRegistrationForm({ today, onClose }: { today: string; onClose: () => void }) {
  const branch = useBranch()
  const navigate = useNavigate()
  const registration = useMemberRegistration(branch.id)
  const [input, setInput] = useState({ name: '', phone: '', registeredDate: today, note: '' })
  return (
    <section className="panel" aria-label="회원 등록">
      <h2>회원 등록</h2>
      <p className="helper-text">
        회원 기본 정보를 등록합니다. 회원권 구매·결제는 별도 기능입니다. 같은 전화번호를 가진 가족도
        개별 회원으로 등록합니다.
      </p>
      <form
        onSubmit={(event) => {
          event.preventDefault()
          void registration.submit(input).then((member) => {
            if (member) navigate(`/admin/${branch.slug}/members/${member.id}`)
          })
        }}
      >
        <fieldset disabled={registration.locked} className="registration-fields">
          <label>
            이름
            <input
              required
              maxLength={100}
              value={input.name}
              onChange={(event) => setInput({ ...input, name: event.target.value })}
            />
          </label>
          <label>
            전화번호
            <input
              required
              type="tel"
              maxLength={32}
              value={input.phone}
              onChange={(event) => setInput({ ...input, phone: event.target.value })}
            />
          </label>
          <label>
            등록일
            <input
              required
              type="date"
              value={input.registeredDate}
              onChange={(event) => setInput({ ...input, registeredDate: event.target.value })}
            />
          </label>
          <label>
            메모
            <textarea
              maxLength={2000}
              value={input.note}
              onChange={(event) => setInput({ ...input, note: event.target.value })}
            />
          </label>
        </fieldset>
        {registration.error && (
          <p className="form-error" role="alert">
            {registration.error}
          </p>
        )}
        <div className="toolbar">
          <button className="button button-primary" disabled={registration.busy} type="submit">
            {registration.locked ? '같은 요청 다시 확인' : '회원 저장'}
          </button>
          <button
            className="button button-outline"
            type="button"
            disabled={registration.busy}
            onClick={onClose}
          >
            닫기
          </button>
        </div>
        {registration.locked && (
          <p className="helper-text">
            확정 전에는 입력을 변경할 수 없습니다. 닫은 뒤에는 회원 목록에서 저장 여부를 먼저
            확인해주세요.
          </p>
        )}
      </form>
    </section>
  )
}

export function ManagedMembersPage() {
  const branch = useBranch()
  const [search, setSearch] = useState<MemberSearch>(DEFAULT_SEARCH)
  const [revision, setRevision] = useState(0)
  const [transferOpen, setTransferOpen] = useState(false)
  const [registrationDate, setRegistrationDate] = useState<string>()
  const { loading, error, result } = useManagedMembers(branch.id, search, revision)
  const directory = result && 'members' in result ? result : undefined

  function renderMembers() {
    if (error)
      return (
        <p role="alert" className="form-error">
          {error}
        </p>
      )
    if (loading || !directory) return <p role="status">회원 정보를 불러오는 중입니다.</p>
    if (!directory.members.length)
      return (
        <EmptyState title="검색 결과가 없습니다">
          이름이나 전화번호, 회원 상태를 확인해주세요.
        </EmptyState>
      )
    return (
      <div className="table-scroll">
        <table>
          <thead>
            <tr>
              <th>회원</th>
              <th>전화번호</th>
              <th>등록일</th>
              <th>회원권</th>
              <th>종료일</th>
              <th>상태</th>
              <th>상세 조회</th>
            </tr>
          </thead>
          <tbody>
            {directory.members.map((member) => (
              <tr key={member.id}>
                <td>
                  <strong>{member.name}</strong>
                </td>
                <td>{member.phone}</td>
                <td>{member.registeredDate}</td>
                <td>{member.membership?.productName ?? '—'}</td>
                <td>{member.membership?.endDate ?? '—'}</td>
                <td>
                  <MemberStateBadge member={member} />
                </td>
                <td>
                  <Link
                    className="table-link"
                    aria-label={`${member.name} 상세 조회`}
                    to={`/admin/${branch.slug}/members/${member.id}`}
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
    )
  }
  return (
    <>
      <PageHeading
        eyebrow="MEMBERS"
        title="회원 관리"
        description="허용된 지점의 저장된 회원을 조회하고 등록합니다."
        action={
          <button
            className="button button-primary"
            disabled={!directory || loading}
            onClick={() => setRegistrationDate(directory?.today)}
          >
            회원 등록
          </button>
        }
      />
      <div className="toolbar">
        <button
          className="button button-outline"
          disabled={transferOpen}
          onClick={() => setTransferOpen(true)}
        >
          회원 가져오기·내보내기
        </button>
      </div>
      {transferOpen && (
        <MemberTransferPanel
          key={branch.id}
          branch={branch}
          onClose={() => {
            setTransferOpen(false)
            setRevision(revision + 1)
          }}
        />
      )}
      {registrationDate && (
        <MemberRegistrationForm
          today={registrationDate}
          onClose={() => {
            setRegistrationDate(undefined)
            setRevision(revision + 1)
          }}
        />
      )}
      <section className="panel">
        <div className="toolbar">
          <button
            className="button button-outline"
            disabled={loading}
            onClick={() => setRevision(revision + 1)}
          >
            다시 불러오기
          </button>
          <label className="search-field">
            <Search size={18} aria-hidden="true" />
            <span className="sr-only">회원 이름 또는 전화번호 검색</span>
            <input
              value={search.q}
              maxLength={100}
              placeholder="회원 이름 또는 전화번호 검색"
              onChange={(event) => setSearch({ ...search, q: event.target.value, page: 1 })}
            />
          </label>
          <label className="filter-field">
            <span>회원권 상태</span>
            <SelectControl
              aria-label="회원권 상태"
              value={search.status}
              onChange={(event) => {
                const status = event.target.value
                if (status === 'all' || MEMBER_STATES.some((candidate) => candidate === status)) {
                  const selected = MEMBER_STATES.find((candidate) => candidate === status)
                  setSearch({ ...search, status: selected ?? 'all', page: 1 })
                }
              }}
            >
              <option value="all">전체 회원</option>
              {MEMBER_STATES.map((status) => (
                <option key={status} value={status}>
                  {memberStateLabels[status]}
                </option>
              ))}
            </SelectControl>
          </label>
        </div>
        {renderMembers()}
        <nav className="pagination" aria-label="회원 목록 페이지">
          <button
            className="button button-outline"
            disabled={loading || search.page === 1}
            onClick={() => setSearch({ ...search, page: search.page - 1 })}
            aria-label="이전 페이지"
          >
            이전
          </button>
          <span className="pagination-current" aria-current="page">
            {search.page}페이지
          </span>
          <button
            className="button button-outline"
            disabled={loading || !directory?.pagination.hasMore}
            onClick={() => setSearch({ ...search, page: search.page + 1 })}
            aria-label="다음 페이지"
          >
            다음
          </button>
        </nav>
        {directory && <p className="table-caption">이 페이지 {directory.members.length}명</p>}
      </section>
    </>
  )
}

function membershipAvailability(member: ManagedMember) {
  if (!member.membership) return '등록된 회원권이 없습니다.'
  if (member.status === 'withdrawn') return '탈퇴 상태이며 이전 이용기간은 보존 기록입니다.'
  if (member.status === 'refunded')
    return '환불로 이용 중지된 기간입니다. 표시된 날짜는 보존 기록이며 이용 가능 안내가 아닙니다.'
  if (member.status === 'expired') return `${member.membership.endDate}에 만료된 기간입니다.`
  if (member.status === 'paused')
    return `${member.membership.endDate}까지의 이용기간이며 현재 휴회 날짜에는 이용할 수 없습니다.`
  if (member.status === 'upcoming')
    return `${member.membership.startDate}부터 ${member.membership.endDate}까지 이용 가능 (시작 전)`
  return `${member.membership.endDate}까지 이용 가능`
}

export function ManagedMemberDetailPage() {
  const branch = useBranch()
  const { memberId } = useParams()
  const [revision, setRevision] = useState(0)
  const { loading, error, result } = useManagedMembers(
    branch.id,
    DEFAULT_SEARCH,
    revision,
    memberId,
  )
  if (error) return <p role="alert">{error}</p>
  if (loading || !result || !('member' in result))
    return <p role="status">회원 정보를 불러오는 중입니다.</p>
  const member = result.member
  return (
    <>
      <Link className="back-link" to={`/admin/${branch.slug}/members`}>
        <ArrowLeft size={16} aria-hidden="true" />
        회원 목록
      </Link>
      <PageHeading
        eyebrow="MEMBER PROFILE"
        title={member.name}
        description="저장된 기본 정보와 현재 관리 기간을 확인합니다."
      />
      <section className="panel">
        <div className="section-heading">
          <h2>회원 정보</h2>
          <MemberStateBadge member={member} />
        </div>
        <dl className="detail-list">
          <div>
            <dt>전화번호</dt>
            <dd>{member.phone}</dd>
          </div>
          <div>
            <dt>등록일</dt>
            <dd>{member.registeredDate}</dd>
          </div>
          <div>
            <dt>벨트·스트라이프</dt>
            <dd>
              {member.belt} · {member.stripes}그랄
            </dd>
          </div>
          <div>
            <dt>현재 이용기간</dt>
            <dd>
              {member.membership
                ? `${member.membership.startDate} ~ ${member.membership.endDate}`
                : '등록된 회원권 없음'}
            </dd>
          </div>
          <div>
            <dt>최근 구매 상품</dt>
            <dd>{member.membership?.productName ?? '—'}</dd>
          </div>
          <div>
            <dt>메모</dt>
            <dd>{member.note || '—'}</dd>
          </div>
        </dl>
      </section>
      <p className="helper-text">{membershipAvailability(member)}</p>
      <MemberChangePanel
        key={`edit:${branch.id}:${member.id}:${member.version}`}
        member={member}
        onReload={() => setRevision(revision + 1)}
      />
      <MembershipPurchasePanel
        key={`purchase:${branch.id}:${member.id}:${member.version}`}
        member={member}
        today={result.today}
        onSaved={() => setRevision(revision + 1)}
      />
      <MembershipPausePanel
        key={`pause:${branch.id}:${member.id}:${member.version}`}
        member={member}
        today={result.today}
        onSaved={() => setRevision(revision + 1)}
      />
      <MembershipRefundPanel
        key={`refund:${branch.id}:${member.id}:${member.version}`}
        member={member}
        today={result.today}
        onSaved={() => setRevision(revision + 1)}
      />
      <MembershipCompensationPanel
        key={`compensation:${branch.id}:${member.id}:${member.version}`}
        member={member}
        onSaved={() => setRevision(revision + 1)}
      />
      <MembershipAdjustmentPanel
        key={`adjustment:${branch.id}:${member.id}:${member.version}`}
        member={member}
        onSaved={() => setRevision(revision + 1)}
      />
      <AdminAttendancePanel
        key={`attendance:${branch.id}:${member.id}:${revision}`}
        memberId={member.id}
      />
      <MemberChangeHistory
        key={`changes:${branch.id}:${member.id}:${member.version}`}
        branchId={branch.id}
        memberId={member.id}
      />
      <MemberHistoryPanel
        branchId={branch.id}
        memberId={member.id}
        currentPeriodId={member.membership?.id}
        managedMember={member}
        today={result.today}
        onSaved={() => setRevision(revision + 1)}
      />
    </>
  )
}
