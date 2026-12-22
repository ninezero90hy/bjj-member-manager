import { InfoNotice } from '../components/InfoNotice'
import { MemberSortControl } from '../components/MemberSortControl'
import { useMemberSort } from '../hooks/useMemberSort'
import { effectiveMemberSort, sortEndDate, sortMembers } from '../domain/memberSort'
import {
  beginMemberFilterNavigation,
  memberListReturnSearch,
} from '../services/adminInPageNavigation'
import { Button } from '../components/ui/button'
import { Input, NoteInput } from '../components/ui/input'
import { Table } from '../components/ui/table'
import { Card } from '../components/ui/card'
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { formatPhoneNumber } from '../domain/phone'
import { ArrowLeft, ArrowRight, Search } from 'lucide-react'
import {
  Link,
  useLocation,
  useNavigate,
  useNavigation,
  useNavigationType,
  useParams,
  useRevalidator,
} from 'react-router'
import {
  AdminStatusBadge,
  EmptyState,
  MemberDirectoryStatus,
  PageHeading,
} from '../components/shared'
import { AdminActionDialog } from '../components/AdminActionDialog'
import { SelectControl } from '../components/SelectControl'
import { statusLabels } from '../config/statusLabels'
import {
  MEMBER_STATES,
  type ManagedMember,
  MAX_MEMBER_PRODUCT_FILTERS,
  type MemberRegistration,
  parseMemberListSearch,
  type MemberListSearch,
} from '../domain/memberManagement'
import { useBranch } from '../hooks/useBranch'
import { useManagedMembers } from '../hooks/useManagedMembers'
import { useMemberRegistration } from '../hooks/useMemberRegistration'
import { MemberDetailWorkspace, type MemberDetailTab } from './MemberDetailWorkspace'
import type { HistoryTab } from './MemberHistoryPanel'
import { PagePlaceholder } from '../components/PagePlaceholder'
import { AttendanceProductFilter } from './AttendanceProductFilter'
import { useMemberDirectoryHeight } from '../hooks/useMemberDirectoryHeight'

function MemberStatusAndStart({ member }: { member: ManagedMember }) {
  const next = member.membership?.schedules?.[0]
  if (member.status !== 'upcoming' || !next)
    return <MemberDirectoryStatus status={member.status} terms={member.membership?.terms} />
  return (
    <span className="member-directory-status">
      <AdminStatusBadge status="upcoming" label="시작 전" />
      <span>{next.startDate}부터 이용 가능</span>
    </span>
  )
}

const memberStateLabels = { ...statusLabels, withdrawn: '탈퇴' }
const DEFAULT_SEARCH: MemberListSearch = { q: '', status: 'all' }
let memberDirectoryReturn:
  { key: string; href: string; top: number; left: number; windowY: number } | undefined

function readSearch(search: string): MemberListSearch {
  const parameters = new URLSearchParams(search)
  parameters.delete('sort')
  try {
    const parsed = parseMemberListSearch(parameters)
    return { ...parsed, q: parameters.get('q') ?? '' }
  } catch {
    return DEFAULT_SEARCH
  }
}

function searchParameters(search: MemberListSearch) {
  const parameters = new URLSearchParams()
  if (search.q) parameters.set('q', search.q)
  if (search.status !== 'all') parameters.set('status', search.status)
  if (search.productIds?.length) parameters.set('productIds', search.productIds.join(','))
  return parameters.toString()
}

/** 검색 대기에 회원 정보를 남기지 않고 직전 결과 영역의 높이만 보존한다. */
function MemberResults({ pending, children }: { pending: boolean; children: ReactNode }) {
  const region = useRef<HTMLDivElement>(null)
  const location = useLocation()
  const navigationType = useNavigationType()
  const [settledHeight, setSettledHeight] = useState(0)
  useMemberDirectoryHeight(region)
  useLayoutEffect(() => {
    const saved = memberDirectoryReturn
    const list = region.current?.querySelector<HTMLElement>('.member-directory-scroll')
    if (pending || navigationType !== 'POP' || saved?.key !== location.key || !list) return
    const link = Array.from(list.querySelectorAll('a')).find(
      (candidate) => candidate.getAttribute('href') === saved.href,
    )
    if (!link) return
    list.scrollTop = saved.top
    list.scrollLeft = saved.left
    window.scrollTo(0, saved.windowY)
    link.focus({ preventScroll: true })
    memberDirectoryReturn = undefined
  }, [pending, navigationType, location.key])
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
      style={{
        minHeight: pending
          ? `max(${settledHeight}px, var(--member-results-height, 0px))`
          : undefined,
      }}
      aria-busy={pending}
      onClickCapture={(event) => {
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey)
          return
        if (!(event.target instanceof Element)) return
        const link = event.target.closest('a')
        const list = link?.closest('.member-directory-scroll')
        const href = link?.getAttribute('href')
        if (!list || !href) return
        memberDirectoryReturn = {
          key: location.key,
          href,
          top: list.scrollTop,
          left: list.scrollLeft,
          windowY: window.scrollY,
        }
      }}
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
  const errorId = useId()
  function editField(field: keyof MemberRegistration, value: string) {
    setInput((current) => ({ ...current, [field]: value }))
    registration.clearFieldError(field)
  }
  function fieldError(field: keyof MemberRegistration) {
    if (registration.error?.field !== field) return null
    return (
      <span className="form-error" role="alert" id={errorId}>
        {registration.error.message}
      </span>
    )
  }
  function errorAttributes(field: keyof MemberRegistration) {
    if (registration.error?.field !== field) return {}
    return { 'aria-invalid': true, 'aria-describedby': errorId }
  }
  return (
    <AdminActionDialog
      open={open}
      title="회원 등록"
      closeDisabled={registration.locked}
      preservesDraft
      onClose={onClose}
    >
      <section aria-label="회원 등록" className="member-registration-content">
        <InfoNotice className="member-registration-notice">
          회원 등록 후 회원권을 구매할 수 있습니다.
        </InfoNotice>
        <form
          className="registration-form"
          noValidate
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
              <Input
                disabled={registration.locked}
                required
                maxLength={100}
                aria-label="이름"
                {...errorAttributes('name')}
                value={input.name}
                onChange={(event) => editField('name', event.target.value)}
              />
              {fieldError('name')}
            </label>
            <label>
              전화번호
              <Input
                disabled={registration.locked}
                required
                type="tel"
                maxLength={32}
                {...errorAttributes('phone')}
                value={input.phone}
                onChange={(event) => editField('phone', event.target.value)}
                aria-label="전화번호"
              />
              {fieldError('phone')}
            </label>
            <label>
              등록일
              <Input
                disabled={registration.locked}
                required
                type="date"
                aria-label="등록일"
                {...errorAttributes('registeredDate')}
                value={input.registeredDate}
                onChange={(event) => editField('registeredDate', event.target.value)}
              />
              {fieldError('registeredDate')}
            </label>
            <label className="form-field-wide">
              메모
              <NoteInput
                disabled={registration.locked}
                maxLength={2000}
                aria-label="메모"
                {...errorAttributes('note')}
                value={input.note}
                onChange={(event) => editField('note', event.target.value)}
              />
              {fieldError('note')}
            </label>
          </fieldset>
          {registration.error && !registration.error.field && (
            <p className="form-error" role="alert">
              {registration.error.message}
            </p>
          )}
          <div className="toolbar admin-action-footer">
            <Button
              variant="outline"
              size="lg"
              type="button"
              disabled={registration.locked}
              onClick={onClose}
            >
              취소
            </Button>
            <Button size="lg" disabled={registration.busy} type="submit">
              {registration.locked ? '같은 요청 다시 확인' : '저장'}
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
  function setSearch(next: MemberListSearch, replace = false) {
    setDraft({ key: location.key, search: next })
    const parameters = new URLSearchParams(searchParameters(next))
    const currentSort = new URLSearchParams(location.search).get('sort')
    if (currentSort) parameters.set('sort', currentSort)
    const target = parameters.toString()
    const search = target ? `?${target}` : ''
    const state = beginMemberFilterNavigation(location.pathname, search)
    void navigate({ search }, { replace, preventScrollReset: true, state })
  }
  const [registration, setRegistration] = useState<{ today: string; opened: boolean }>()
  const { loading, error, result } = useManagedMembers(branch.id, search)
  const directory = result && 'members' in result ? result : undefined
  const { sort, setSort } = useMemberSort()
  const sortable = (directory?.members ?? []).map((member) => ({
    ...member,
    endDate: sortEndDate(member, directory?.today),
  }))
  const effectiveSort = effectiveMemberSort(sortable, sort)
  const sorted = sortMembers(sortable, effectiveSort, directory?.today ?? '')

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
      <div
        className="table-scroll member-directory-scroll"
        role="region"
        aria-label="회원 목록 표"
        tabIndex={0}
      >
        <Table>
          <thead>
            <tr>
              <th scope="col">회원</th>
              <th scope="col">전화번호</th>
              <th scope="col">등록일</th>
              <th scope="col">회원권</th>
              <th scope="col">종료일</th>
              <th scope="col" className="member-directory-state-column">
                상태
              </th>
              <th scope="col">상세 조회</th>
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
                        status={member.status}
                        terms={member.membership?.terms}
                      />
                    </span>
                  </div>
                </td>
                <td>{formatPhoneNumber(member.phone)}</td>
                <td>{member.registeredDate}</td>
                <td>
                  <span className="table-text">{member.membership?.productName ?? '—'}</span>
                </td>
                <td>{member.membership?.endDate ?? '—'}</td>
                <td className="member-directory-state-column">
                  <MemberStatusAndStart member={member} />
                </td>
                <td>
                  <Link
                    className="table-link"
                    aria-label={`${member.name} 상세 조회`}
                    to={`/admin/${branch.slug}/members/${member.id}`}
                    state={{ memberList: { pathname: location.pathname, search: location.search } }}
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
    <div className="member-directory">
      <PageHeading
        eyebrow="MEMBERS"
        title="회원 관리"
        action={
          <Button
            size="lg"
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
      <Card className="panel">
        <div className="toolbar member-filters">
          <label className="date-filter-field member-search-filter">
            <span>회원 이름 또는 전화번호 검색</span>
            <span className="search-field">
              <Search size={18} aria-hidden="true" />
              <Input
                value={search.q}
                maxLength={100}
                placeholder="이름 또는 전화번호"
                onChange={(event) => setSearch({ ...search, q: event.target.value }, true)}
              />
            </span>
          </label>
          <AttendanceProductFilter
            branchId={branch.id}
            value={search.productIds ?? []}
            onChange={(productIds) => setSearch({ ...search, productIds })}
            maxSelections={MAX_MEMBER_PRODUCT_FILTERS}
          />
          <label className="date-filter-field">
            <span>회원권 상태</span>
            <SelectControl
              aria-label="회원권 상태"
              value={search.status}
              onChange={(event) => {
                const status = event.target.value
                if (status === 'all' || MEMBER_STATES.some((candidate) => candidate === status)) {
                  const selected = MEMBER_STATES.find((candidate) => candidate === status)
                  setSearch({ ...search, status: selected ?? 'all' })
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
          <MemberSortControl members={sortable} sort={sort} onChange={setSort} disabled={loading} />
        </div>
        <MemberResults pending={loading}>{renderMembers()}</MemberResults>
      </Card>
    </div>
  )
}

function ScopedManagedMemberDetailPage() {
  const branch = useBranch()
  const location = useLocation()
  const listPathname = `/admin/${branch.slug}/members`
  const { memberId } = useParams()
  const revalidator = useRevalidator()
  const [revision, setRevision] = useState(0)
  const [selectedHistoryTab, setSelectedHistoryTab] = useState<HistoryTab>('구매 이력')
  const detailScope = `${branch.id}:${memberId ?? ''}`
  const [selectedView, setSelectedView] = useState<{ scope: string; tab: MemberDetailTab }>()
  const { loading, error, result } = useManagedMembers(branch.id, DEFAULT_SEARCH, memberId)
  if (error) return <p role="alert">{error}</p>
  if (loading || !result || !('member' in result))
    return <PagePlaceholder label="회원 정보를 불러오는 중입니다." />
  const member = result.member
  return (
    <>
      <Link
        className="back-link"
        to={{
          pathname: listPathname,
          search: memberListReturnSearch(listPathname, location.state),
        }}
      >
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
        selectedHistoryTab={selectedHistoryTab}
        onHistoryTabChange={setSelectedHistoryTab}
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
