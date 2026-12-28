import { MemberReservationBadge } from './MemberReservationBadge'
import { QueryFailureNotice } from '../components/QueryFailureNotice'
import { BusinessStatusBadge } from '../components/ui/badge'
import { useMemberPhoneField } from '../hooks/useMemberPhoneField'
import { MemberPhoneField } from '../components/MemberPhoneField'
import { TruncatedText } from '../components/TruncatedText'
import { useCompactAdminHeader } from '../hooks/useCompactAdminHeader'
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
import { ArrowLeft, Search } from 'lucide-react'
import {
  Link,
  useLocation,
  useNavigate,
  useNavigation,
  useNavigationType,
  useParams,
  useRevalidator,
} from 'react-router'
import { AdminStatusBadge, EmptyState, PageHeading } from '../components/shared'
import { AdminSaveRetryDialog } from '../components/AdminSaveRetryDialog'
import { AdminActionDialog } from '../components/AdminActionDialog'
import { SelectControl } from '../components/SelectControl'
import { statusLabels } from '../config/statusLabels'
import {
  MEMBER_STATES,
  type ManagedMember,
  MAX_MEMBER_PRODUCT_FILTERS,
  type MemberRegistration,
  type RegisteredMember,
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
import { useAdminListBudget } from '../hooks/useAdminListBudget'
import { useMemberDirectoryHeight } from '../hooks/useMemberDirectoryHeight'

const DIRECTORY_COLUMNS: {
  label: string
  className?: string
  render: (member: ManagedMember) => ReactNode
}[] = [
  {
    label: '상태',
    className: 'directory-status',
    render: (member) => <AdminStatusBadge status={member.status} />,
  },
  {
    label: '예약',
    className: 'directory-reservation',
    render: ({ reservation }) =>
      reservation ? <MemberReservationBadge reservation={reservation} /> : '—',
  },
  {
    label: '회원권 유형',
    className: 'directory-type',
    render: ({ membership }) => {
      if (membership?.terms?.type === 'sessions')
        return <BusinessStatusBadge>횟수권</BusinessStatusBadge>
      if (membership?.terms?.type === 'months')
        return <BusinessStatusBadge>개월권</BusinessStatusBadge>
      return '—'
    },
  },
  {
    label: '회원권 상품',
    className: 'directory-product',
    render: (member) => <TruncatedText text={member.membership?.productName ?? '—'} />,
  },
  {
    label: '시작일',
    className: 'directory-date',
    render: ({ membership, status }) => {
      if (status === 'upcoming' && membership?.schedules?.[0])
        return membership.schedules[0].startDate
      return membership?.startDate ?? '—'
    },
  },
  {
    label: '종료일',
    className: 'directory-date',
    render: (member) => member.membership?.endDate ?? '—',
  },
  {
    label: '남은 횟수',
    className: 'directory-balance',
    render: (member) => {
      const terms = member.membership?.terms
      return terms?.type === 'sessions' ? terms.remainingSessions + '회' : '—'
    },
  },
  {
    label: '전화번호',
    className: 'directory-phone',
    render: (member) => formatPhoneNumber(member.phone),
  },
  { label: '등록일', className: 'directory-date', render: (member) => member.registeredDate },
]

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
function MemberResults({
  pending,
  compact,
  children,
}: {
  pending: boolean
  compact: boolean
  children: ReactNode
}) {
  const region = useRef<HTMLDivElement>(null)
  const focusedLink = useRef<HTMLAnchorElement>(null)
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
  useLayoutEffect(() => {
    const oldLink = focusedLink.current
    if (!oldLink || oldLink.isConnected || document.activeElement !== document.body) return
    const nextLink = Array.from(region.current?.querySelectorAll('a') ?? []).find(
      (link) => link.getAttribute('href') === oldLink.getAttribute('href'),
    )
    nextLink?.focus()
  }, [compact])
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
      onFocusCapture={(event) => {
        focusedLink.current = event.target instanceof HTMLAnchorElement ? event.target : null
      }}
      onBlurCapture={(event) => {
        if (event.relatedTarget) focusedLink.current = null
      }}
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
  onClose,
  onRegistered,
}: {
  today: string
  onClose: () => void
  onRegistered: () => void
}) {
  const branch = useBranch()
  const navigate = useNavigate()
  const registration = useMemberRegistration(branch.id)
  const [input, setInput] = useState({ name: '', registeredDate: today, note: '' })
  const phone = useMemberPhoneField()
  const errorId = useId()
  function finishRegistration(member?: RegisteredMember) {
    if (!member) return
    onRegistered()
    void navigate(`/admin/${branch.slug}/members/${member.id}`)
  }

  function editField(field: keyof typeof input, value: string) {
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
    <AdminActionDialog open title="회원 등록" closeDisabled={registration.locked} onClose={onClose}>
      <section aria-label="회원 등록" className="member-registration-content">
        <InfoNotice className="member-registration-notice">
          회원 등록 후 회원권을 구매할 수 있습니다.
        </InfoNotice>
        <form
          className="registration-form"
          noValidate
          onSubmit={(event) => {
            event.preventDefault()
            if (registration.locked) return
            const number = phone.validate()
            if (number === undefined && input.name.trim()) return
            void registration.submit({ ...input, phone: number ?? '' }).then(finishRegistration)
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
            <MemberPhoneField
              field={phone}
              onEdit={() => registration.clearFieldError('phone')}
              serverError={
                registration.error?.field === 'phone' ? registration.error.message : undefined
              }
            />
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
            <Button size="lg" disabled={registration.locked} type="submit">
              저장
            </Button>
          </div>
          {registration.retryState && (
            <AdminSaveRetryDialog
              state={registration.retryState}
              onRetry={() => void registration.retry().then(finishRegistration)}
            />
          )}
        </form>
      </section>
    </AdminActionDialog>
  )
}

export function ManagedMembersPage() {
  const branch = useBranch()
  const compact = useCompactAdminHeader()
  const location = useLocation()
  const navigate = useNavigate()
  const navigation = useNavigation()
  const revalidator = useRevalidator()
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
  const [registration, setRegistration] = useState<string>()
  const { loading, error, inputError, result } = useManagedMembers(branch.id, search)
  const [retryLocationKey, setRetryLocationKey] = useState<string>()
  const retrying =
    retryLocationKey === location.key &&
    navigation.state === 'idle' &&
    revalidator.state === 'loading'
  const listingPending = loading || retrying
  const directory = result && 'members' in result ? result : undefined
  const { sort, setSort } = useMemberSort()
  const sortable = (directory?.members ?? []).map((member) => ({
    ...member,
    endDate: sortEndDate(member, directory?.today),
  }))
  const effectiveSort = effectiveMemberSort(sortable, sort)
  const sorted = sortMembers(sortable, effectiveSort, directory?.today ?? '')

  function detailLink(member: ManagedMember) {
    return (
      <Link
        className="member-name-link"
        to={'/admin/' + branch.slug + '/members/' + encodeURIComponent(member.id)}
        state={{ memberList: { pathname: location.pathname, search: location.search } }}
      >
        <TruncatedText className="person-name" text={member.name} />
      </Link>
    )
  }

  function renderMembers() {
    if (inputError)
      return (
        <p role="alert" className="form-error">
          {inputError}
        </p>
      )
    if (error)
      return (
        <QueryFailureNotice
          message="회원 목록을 불러오지 못했습니다."
          pending={retrying}
          disabled={navigation.state !== 'idle'}
          onRetry={() => {
            setRetryLocationKey(location.key)
            void revalidator.revalidate()
          }}
        />
      )
    if (listingPending || !directory)
      return <PagePlaceholder label="회원 정보를 불러오는 중입니다." />
    if (!directory.members.length)
      return (
        <EmptyState title="검색 결과가 없습니다">
          이름이나 전화번호, 회원 상태를 확인해주세요.
        </EmptyState>
      )
    return (
      <div
        className="table-scroll member-directory-scroll"
        data-admin-list="member-directory"
        role="region"
        aria-label="회원 목록 표"
        tabIndex={0}
      >
        {compact ? (
          <div className="managed-member-cards">
            {sorted.map((member) => (
              <article className="managed-member-card" key={member.id}>
                <h3>{detailLink(member)}</h3>
                <dl>
                  {DIRECTORY_COLUMNS.map(({ label, render }) => (
                    <div key={label}>
                      <dt>{label}</dt>
                      <dd>{render(member)}</dd>
                    </div>
                  ))}
                </dl>
              </article>
            ))}
          </div>
        ) : (
          <Table className="admin-directory-table">
            <thead>
              <tr>
                <th scope="col">회원</th>
                {DIRECTORY_COLUMNS.map(({ label, className }) => (
                  <th key={label} scope="col" className={className}>
                    {label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {sorted.map((member) => (
                <tr key={member.id}>
                  <td>{detailLink(member)}</td>
                  {DIRECTORY_COLUMNS.map(({ label, render }) => (
                    <td key={label}>{render(member)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </div>
    )
  }
  return (
    <div className="member-directory managed-member-directory">
      <PageHeading
        eyebrow="MEMBERS"
        title="회원 관리"
        action={
          <Button
            size="lg"
            disabled={!directory || listingPending || navigation.state !== 'idle'}
            onClick={() => {
              if (!directory) return
              setRegistration(directory.today)
            }}
          >
            회원 등록
          </Button>
        }
      />
      {registration && (
        <MemberRegistrationForm
          today={registration}
          onRegistered={() => setRegistration(undefined)}
          onClose={() => setRegistration(undefined)}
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
          <MemberSortControl
            members={sortable}
            sort={sort}
            onChange={setSort}
            disabled={listingPending}
          />
        </div>
        <MemberResults pending={listingPending} compact={compact}>
          {renderMembers()}
        </MemberResults>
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
  const listGroup = useAdminListBudget(Boolean(result && 'member' in result) && !loading && !error)
  if (error) return <p role="alert">{error}</p>
  if (loading || !result || !('member' in result))
    return <PagePlaceholder label="회원 정보를 불러오는 중입니다." />
  const member = result.member
  return (
    <div ref={listGroup} className="admin-list-group managed-member-detail">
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
    </div>
  )
}

/** 회원·지점 이동은 상세 화면 상태를 폐기하고 같은 회원의 저장 후 재조회는 선택 화면을 유지한다. */
export function ManagedMemberDetailPage() {
  const branch = useBranch()
  const { memberId } = useParams()
  return <ScopedManagedMemberDetailPage key={`${branch.id}:${memberId ?? ''}`} />
}
