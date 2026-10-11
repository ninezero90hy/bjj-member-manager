import { MemberTransferPanel } from './MemberTransferPanel'
import { useState } from 'react'
import { formatPhoneNumber } from '../domain/phone'
import { ArrowLeft, ArrowRight, Search } from 'lucide-react'
import { Link, useNavigate, useParams } from 'react-router'
import { EmptyState, PageHeading, StatusBadge } from '../components/shared'
import { AdminActionDialog } from '../components/AdminActionDialog'
import { SelectControl } from '../components/SelectControl'
import { statusLabels } from '../config/statusLabels'
import { MEMBER_STATES, type ManagedMember, type MemberSearch } from '../domain/memberManagement'
import { useBranch } from '../hooks/useBranch'
import { useManagedMembers } from '../hooks/useManagedMembers'
import { useMemberRegistration } from '../hooks/useMemberRegistration'
import { MemberDetailWorkspace, type MemberDetailTab } from './MemberDetailWorkspace'

const memberStateLabels = { ...statusLabels, withdrawn: '탈퇴' }
const DEFAULT_SEARCH: MemberSearch = { q: '', status: 'all', page: 1 }

function MemberStateBadge({ member }: { member: ManagedMember }) {
  if (member.status === 'withdrawn') return <span className="status-badge">탈퇴</span>
  return <StatusBadge status={member.status} />
}

function MemberRegistrationForm({
  today,
  open,
  onClose,
}: {
  today: string
  open: boolean
  onClose: () => void
}) {
  const branch = useBranch()
  const navigate = useNavigate()
  const registration = useMemberRegistration(branch.id)
  const [input, setInput] = useState({ name: '', phone: '', registeredDate: today, note: '' })
  return (
    <AdminActionDialog
      open={open}
      title="회원 등록"
      description={`${branch.name} · 새 회원의 기본 정보를 등록합니다.`}
      closeDisabled={registration.locked}
      onClose={onClose}
    >
      <section aria-label="회원 등록">
        <p className="helper-text">
          회원 기본 정보를 등록합니다. 회원권 구매·결제는 별도 기능입니다. 같은 전화번호를 가진
          가족도 개별 회원으로 등록합니다.
        </p>
        <form
          className="registration-form"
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
          <div className="toolbar admin-action-footer">
            <button
              className="button button-outline"
              type="button"
              disabled={registration.locked}
              onClick={onClose}
            >
              취소
            </button>
            <button className="button button-primary" disabled={registration.busy} type="submit">
              {registration.locked ? '같은 요청 다시 확인' : '회원 저장'}
            </button>
          </div>
          {registration.locked && (
            <p className="helper-text">
              저장 여부를 확인할 때까지 입력을 변경하거나 창을 닫을 수 없습니다. 같은 요청으로 다시
              확인해주세요.
            </p>
          )}
        </form>
      </section>
    </AdminActionDialog>
  )
}

export function ManagedMembersPage() {
  const branch = useBranch()
  const [search, setSearch] = useState<MemberSearch>(DEFAULT_SEARCH)
  const [revision, setRevision] = useState(0)
  const [transferOpen, setTransferOpen] = useState(false)
  const [registration, setRegistration] = useState<{ today: string; opened: boolean }>()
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
                <td>{formatPhoneNumber(member.phone)}</td>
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
            onClick={() => {
              if (!directory) return
              setRegistration((previous) => ({
                today: previous?.today ?? directory.today,
                opened: true,
              }))
            }}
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
      {registration && (
        <MemberRegistrationForm
          today={registration.today}
          open={registration.opened}
          onClose={() => {
            setRegistration((previous) => previous && { ...previous, opened: false })
          }}
        />
      )}
      <section className="panel">
        <div className="toolbar">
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

function ScopedManagedMemberDetailPage() {
  const branch = useBranch()
  const { memberId } = useParams()
  const [revision, setRevision] = useState(0)
  const detailScope = `${branch.id}:${memberId ?? ''}`
  const [selectedView, setSelectedView] = useState<{ scope: string; tab: MemberDetailTab }>()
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
      <MemberDetailWorkspace
        key={`${branch.id}:${member.id}`}
        member={member}
        today={result.today}
        revision={revision}
        onSaved={() => setRevision(revision + 1)}
        selectedTab={selectedView?.scope === detailScope ? selectedView.tab : 'membership'}
        onTabChange={(tab) => setSelectedView({ scope: detailScope, tab })}
      />
    </>
  )
}

/** 회원·지점 이동은 상세 화면 상태를 폐기하고 같은 회원의 저장 후 재조회는 선택 화면을 유지한다. */
export function ManagedMemberDetailPage() {
  const branch = useBranch()
  const { memberId } = useParams()
  return <ScopedManagedMemberDetailPage key={`${branch.id}:${memberId ?? ''}`} />
}
