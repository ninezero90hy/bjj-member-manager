import {
  Button,
  TextField,
  TextArea,
  Table,
  TableHead,
  TableBody,
  TableRow,
  TableHeadCell,
  TableCell,
} from '@montage-ui/core'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { formatPhoneNumber } from '../domain/phone'
import { ArrowLeft, ArrowRight, Search } from 'lucide-react'
import {
  Link,
  useLocation,
  useNavigate,
  useNavigation,
  useParams,
  useRevalidator,
} from 'react-router'
import { EmptyState, PageHeading, StatusBadge } from '../components/shared'
import { AdminActionDialog } from '../components/AdminActionDialog'
import { SelectControl } from '../components/SelectControl'
import { statusLabels } from '../config/statusLabels'
import {
  MEMBER_STATES,
  parseMemberSearch,
  type ManagedMember,
  type MemberSearch,
} from '../domain/memberManagement'
import { useBranch } from '../hooks/useBranch'
import { useManagedMembers } from '../hooks/useManagedMembers'
import { useMemberRegistration } from '../hooks/useMemberRegistration'
import { MemberDetailWorkspace, type MemberDetailTab } from './MemberDetailWorkspace'
import { PagePlaceholder } from '../components/PagePlaceholder'

const memberStateLabels = { ...statusLabels, withdrawn: '탈퇴' }
const DEFAULT_SEARCH: MemberSearch = { q: '', status: 'all', page: 1 }

function readSearch(search: string): MemberSearch {
  const parameters = new URLSearchParams(search)
  try {
    const parsed = parseMemberSearch(parameters)
    return { ...parsed, q: parameters.get('q') ?? '' }
  } catch {
    return DEFAULT_SEARCH
  }
}

function searchParameters(search: MemberSearch) {
  const parameters = new URLSearchParams()
  if (search.q) parameters.set('q', search.q)
  if (search.status !== 'all') parameters.set('status', search.status)
  if (search.page !== 1) parameters.set('page', String(search.page))
  return parameters.toString()
}

/** 공식 표의 실제 스크롤 영역을 키보드로 탐색할 수 있게 연결한다. */
function initializeMemberTableViewport(viewport: HTMLDivElement | null) {
  if (!viewport) return
  viewport.classList.add('member-directory-viewport')
  viewport.tabIndex = 0
  viewport.setAttribute('role', 'region')
  viewport.setAttribute('aria-label', '회원 목록 표')
}

function MemberStateBadge({ member }: { member: ManagedMember }) {
  if (member.status === 'withdrawn') return <span className="status-badge">탈퇴</span>
  return <StatusBadge status={member.status} />
}

/** 검색 대기에 회원 정보를 남기지 않고 직전 결과 영역의 높이만 보존한다. */
function MemberResults({ pending, children }: { pending: boolean; children: ReactNode }) {
  const region = useRef<HTMLDivElement>(null)
  const [settledHeight, setSettledHeight] = useState(0)
  useEffect(() => {
    if (pending || !region.current) return
    const observer = new ResizeObserver(([entry]) => {
      if (!entry) return
      setSettledHeight(entry.borderBoxSize[0]?.blockSize ?? entry.contentRect.height)
    })
    observer.observe(region.current)
    return () => observer.disconnect()
  }, [pending])
  return (
    <div
      ref={region}
      className="member-results"
      style={{ minHeight: pending ? settledHeight : undefined }}
      aria-busy={pending}
    >
      {children}
    </div>
  )
}

function MemberRegistrationForm({
  today,
  open,
  onClose,
  onRegistered,
}: {
  today: string
  open: boolean
  onClose: () => void
  onRegistered: () => void
}) {
  const branch = useBranch()
  const navigate = useNavigate()
  const registration = useMemberRegistration(branch.id)
  const [input, setInput] = useState({ name: '', phone: '', registeredDate: today, note: '' })
  return (
    <AdminActionDialog
      open={open}
      title="회원 등록"
      description={`${branch.name} · 새 회원`}
      closeDisabled={registration.locked}
      onClose={onClose}
    >
      <section className="montage-member-pilot" aria-label="회원 등록">
        <p className="helper-text">회원 등록 후 회원권을 구매할 수 있습니다.</p>
        <form
          className="registration-form"
          onSubmit={(event) => {
            event.preventDefault()
            void registration.submit(input).then((member) => {
              if (!member) return
              onRegistered()
              void navigate(`/admin/${branch.slug}/members/${member.id}`)
            })
          }}
        >
          <fieldset disabled={registration.locked} className="registration-fields">
            <label>
              이름
              <TextField
                data-montage-input
                disabled={registration.locked}
                size="large"
                required
                maxLength={100}
                value={input.name}
                onChange={(event) => setInput({ ...input, name: event.target.value })}
              />
            </label>
            <label>
              전화번호
              <TextField
                data-montage-input
                disabled={registration.locked}
                size="large"
                required
                type="tel"
                maxLength={32}
                value={input.phone}
                onChange={(event) => setInput({ ...input, phone: event.target.value })}
                aria-label="전화번호"
                aria-describedby="registration-phone-help"
              />
              <span id="registration-phone-help" className="helper-text">
                가족과 같은 번호를 사용할 수 있습니다.
              </span>
            </label>
            <label>
              등록일
              <TextField
                data-montage-input
                disabled={registration.locked}
                size="large"
                required
                type="date"
                value={input.registeredDate}
                onChange={(event) => setInput({ ...input, registeredDate: event.target.value })}
              />
            </label>
            <label>
              메모
              <TextArea
                data-montage-input
                disabled={registration.locked}
                size="large"
                minRows={3}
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
            <Button
              className="montage-button"
              size="large"
              variant="outlined"
              color="assistive"
              type="button"
              disabled={registration.locked}
              onClick={onClose}
            >
              취소
            </Button>
            <Button
              className="montage-button"
              size="large"
              disabled={registration.busy}
              type="submit"
            >
              {registration.locked ? '같은 요청 다시 확인' : '회원 저장'}
            </Button>
          </div>
          {registration.locked && (
            <p className="helper-text">
              저장 확인 전에는 입력과 창이 잠깁니다. 같은 요청으로 다시 확인해주세요.
            </p>
          )}
        </form>
      </section>
    </AdminActionDialog>
  )
}

export function ManagedMembersPage() {
  const branch = useBranch()
  const location = useLocation()
  const navigate = useNavigate()
  const navigation = useNavigation()
  const [draft, setDraft] = useState(() => ({
    key: location.key,
    search: readSearch(location.search),
  }))
  const search = draft.key === location.key ? draft.search : readSearch(location.search)
  if (draft.key !== location.key) setDraft({ key: location.key, search })
  function setSearch(next: MemberSearch, replace = false) {
    setDraft({ key: location.key, search: next })
    void navigate({ search: searchParameters(next) }, { replace, preventScrollReset: true })
  }
  const [registration, setRegistration] = useState<{ today: string; opened: boolean }>()
  const { loading, error, result } = useManagedMembers(branch.id, search)
  const directory = result && 'members' in result ? result : undefined

  function renderMembers() {
    if (error)
      return (
        <p role="alert" className="form-error">
          {error}
        </p>
      )
    if (loading || !directory) return <PagePlaceholder label="회원 정보를 불러오는 중입니다." />
    if (!directory.members.length)
      return (
        <EmptyState title="검색 결과가 없습니다">
          이름이나 전화번호, 회원 상태를 확인해주세요.
        </EmptyState>
      )
    return (
      <div className="table-scroll member-directory-scroll">
        <Table
          viewportRef={initializeMemberTableViewport}
          sx={{
            '--table-head-cell-padding-x': 'var(--mat-table-cell-padding-x)',
            '--table-head-cell-padding-y': 'var(--mat-table-head-padding-y)',
            '--table-head-cell-min-height': 'var(--mat-table-head-height)',
            '--table-cell-padding-x': 'var(--mat-table-cell-padding-x)',
            '--table-cell-padding-y': 'var(--mat-table-cell-padding-y)',
            '--table-cell-min-height': 'var(--mat-table-row-height)',
            '& th, & td': { paddingInline: 'var(--mat-table-cell-padding-x)' },
            '& thead th': {
              fontSize: 'var(--mat-text-caption)',
              lineHeight: 'var(--mat-line-caption)',
            },
            '& tbody td': {
              fontSize: 'var(--mat-text-label)',
              lineHeight: 'var(--mat-line-label)',
            },
          }}
        >
          <TableHead>
            <TableRow>
              <TableHeadCell>회원</TableHeadCell>
              <TableHeadCell>전화번호</TableHeadCell>
              <TableHeadCell>등록일</TableHeadCell>
              <TableHeadCell>회원권</TableHeadCell>
              <TableHeadCell>종료일</TableHeadCell>
              <TableHeadCell>상태</TableHeadCell>
              <TableHeadCell>상세 조회</TableHeadCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {directory.members.map((member) => (
              <TableRow key={member.id}>
                <TableCell>
                  <strong>{member.name}</strong>
                </TableCell>
                <TableCell>{formatPhoneNumber(member.phone)}</TableCell>
                <TableCell>{member.registeredDate}</TableCell>
                <TableCell>
                  <span className="table-text">{member.membership?.productName ?? '—'}</span>
                </TableCell>
                <TableCell>{member.membership?.endDate ?? '—'}</TableCell>
                <TableCell sx={{ '--table-cell-padding-y': 'var(--mat-table-badge-padding-y)' }}>
                  <MemberStateBadge member={member} />
                </TableCell>
                <TableCell sx={{ '--table-cell-padding-y': 'var(--mat-table-action-padding-y)' }}>
                  <Link
                    className="table-link"
                    aria-label={`${member.name} 상세 조회`}
                    to={`/admin/${branch.slug}/members/${member.id}`}
                  >
                    상세
                    <ArrowRight size={14} aria-hidden="true" />
                  </Link>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    )
  }
  return (
    <div className="montage-member-pilot">
      <PageHeading
        eyebrow="MEMBERS"
        title="회원 관리"
        action={
          <Button
            className="montage-button"
            size="large"
            disabled={!directory || loading || navigation.state !== 'idle'}
            onClick={() => {
              if (!directory) return
              setRegistration((previous) => ({
                today: previous?.today ?? directory.today,
                opened: true,
              }))
            }}
          >
            회원 등록
          </Button>
        }
      />
      {registration && (
        <MemberRegistrationForm
          today={registration.today}
          open={registration.opened}
          onRegistered={() => setRegistration(undefined)}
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
              onChange={(event) => setSearch({ ...search, q: event.target.value, page: 1 }, true)}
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
        <MemberResults pending={loading}>
          {renderMembers()}
          <nav className="pagination" aria-label="회원 목록 페이지">
            <Button
              className="montage-button"
              size="large"
              variant="outlined"
              color="assistive"
              disabled={loading || search.page === 1}
              onClick={() => setSearch({ ...search, page: search.page - 1 })}
              aria-label="이전 페이지"
              aria-labelledby={undefined}
            >
              이전
            </Button>
            <span className="pagination-current" aria-current="page">
              {search.page}페이지
            </span>
            <Button
              className="montage-button"
              size="large"
              variant="outlined"
              color="assistive"
              disabled={loading || !directory?.pagination.hasMore}
              onClick={() => setSearch({ ...search, page: search.page + 1 })}
              aria-label="다음 페이지"
              aria-labelledby={undefined}
            >
              다음
            </Button>
          </nav>
          {directory && <p className="table-caption">이 페이지 {directory.members.length}명</p>}
        </MemberResults>
      </section>
    </div>
  )
}

function ScopedManagedMemberDetailPage() {
  const branch = useBranch()
  const { memberId } = useParams()
  const revalidator = useRevalidator()
  const [revision, setRevision] = useState(0)
  const detailScope = `${branch.id}:${memberId ?? ''}`
  const [selectedView, setSelectedView] = useState<{ scope: string; tab: MemberDetailTab }>()
  const { loading, error, result } = useManagedMembers(branch.id, DEFAULT_SEARCH, memberId)
  if (error) return <p role="alert">{error}</p>
  if (loading || !result || !('member' in result))
    return <PagePlaceholder label="회원 정보를 불러오는 중입니다." />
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
        onSaved={() => {
          setRevision((previous) => previous + 1)
          void revalidator.revalidate()
        }}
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
