import { useLoaderData } from 'react-router'
import { MemberSortControl } from '../components/MemberSortControl'
import { effectiveMemberSort, sortMembers } from '../domain/memberSort'
import { useMemberSort } from '../hooks/useMemberSort'
import type { AttendanceRouteData } from '../services/attendanceRoutes'
import { Button } from '../components/ui/button'
import { Card } from '../components/ui/card'
import { Input } from '../components/ui/input'
import { TabsList, TabsTrigger } from '../components/ui/tabs'
import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { AttendanceChangesPanel } from './AttendanceChangesPanel'
import { useAdminAttendance } from '../hooks/useAdminAttendance'
import { useAdminAuth } from '../hooks/useAdminAuth'
import { useBranch } from '../hooks/useBranch'
import { AttendanceSummaryPanel } from './AttendanceSummaryPanel'
import { AttendanceProductFilter } from './AttendanceProductFilter'
import { AttendanceEntries } from './AttendanceEntries'
import type { AttendanceEntry } from '../domain/adminAttendance'
import {
  DEFAULT_ATTENDANCE_PAGE_MEMBER_FILTERS,
  type AttendanceMember,
  type AttendanceMemberFilters,
  type AttendanceMembersQueryResult,
} from '../domain/attendanceMembers'
import { useAttendanceMembers } from '../hooks/useAttendanceMembers'
import { SelectControl } from '../components/SelectControl'
import {
  resolveAttendanceRange,
  type AttendanceRangePreset,
  type AttendanceRangeSelection,
} from '../domain/adminAttendance'

const PERIOD_OPTIONS = [
  { value: 'today', label: '오늘' },
  { value: '1m', label: '최근 1개월' },
  { value: '3m', label: '최근 3개월' },
  { value: '6m', label: '최근 6개월' },
  { value: '12m', label: '최근 12개월' },
  { value: 'custom', label: '직접 지정' },
] satisfies { value: AttendanceRangePreset | 'custom'; label: string }[]
type AttendanceRangeDraft = {
  period: AttendanceRangePreset | 'custom'
  startDate: string
  endDate: string
  q: string
  includeExpired: boolean
  productIds: string[]
  revision: number
}

function BranchAttendancePanel() {
  const branch = useBranch()
  const { mode, epoch } = useAdminAuth()
  const lastFocused = useRef<HTMLElement | null>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const loaded = useLoaderData<AttendanceRouteData>()
  const initial = loaded.resource === 'members' ? loaded : undefined
  const initialSelection = initial?.selection ?? { period: 'today' as const }
  const [selectedMember, setSelectedMember] = useState<AttendanceMember | null>(null)
  const [resolvedRange, setResolvedRange] = useState<{
    revision: number
    draftRevision: number
    today: string
    startDate: string
    endDate: string
  }>()
  const [draft, setDraft] = useState<AttendanceRangeDraft>({
    period: 'period' in initialSelection ? initialSelection.period : 'custom',
    startDate: 'startDate' in initialSelection ? initialSelection.startDate : '',
    endDate: 'endDate' in initialSelection ? initialSelection.endDate : '',
    q: initial?.filters?.q ?? '',
    includeExpired:
      initial?.filters?.includeExpired ?? DEFAULT_ATTENDANCE_PAGE_MEMBER_FILTERS.includeExpired,
    productIds: initial?.filters?.productIds ?? [],
    revision: 0,
  })
  const [applied, setApplied] = useState<{
    selection: AttendanceRangeSelection
    filters: AttendanceMemberFilters
    selectedMemberId?: string
    draftRevision: number
    revision: number
  }>({
    selection: initialSelection,
    filters: initial?.filters ?? DEFAULT_ATTENDANCE_PAGE_MEMBER_FILTERS,
    selectedMemberId: initial?.selectedMemberId,
    draftRevision: 0,
    revision: initial?.revision ?? 0,
  })
  const [inputError, setInputError] = useState('')
  const [lastResult, setLastResult] = useState<{
    result: AttendanceMembersQueryResult
    epoch: number
    filters: AttendanceMemberFilters
    revision: number
  }>()
  const current = useAttendanceMembers(
    branch.id,
    applied.selection,
    applied.filters,
    applied.revision,
    true,
    applied.selectedMemberId,
  )
  if (current.result && current.result !== lastResult?.result)
    setLastResult({
      result: current.result,
      epoch,
      filters: applied.filters,
      revision: applied.revision,
    })
  if (current.result && selectedMember) {
    const currentSelectedMember = current.result.members.find(
      (member) => member.memberId === selectedMember.memberId,
    )
    if (
      current.result.excludedSelectedMemberId === selectedMember.memberId ||
      current.result.excludedSelectedProductMemberId === selectedMember.memberId ||
      (!applied.filters.q && applied.filters.productIds?.length && !currentSelectedMember)
    )
      setSelectedMember(null)
    if (currentSelectedMember && currentSelectedMember !== selectedMember)
      setSelectedMember(currentSelectedMember)
  }
  const scopedResult =
    mode === 'authenticated' &&
    lastResult?.epoch === epoch &&
    lastResult.result.branchId === branch.id
      ? lastResult
      : undefined
  const summaryResult = current.result ?? scopedResult?.result
  const summaryEnabled = !current.loading && (!current.error || current.invalidProductFilter)
  const { sort, setSort } = useMemberSort()
  const sortableMembers =
    summaryResult?.members.map((member) => ({
      ...member,
      id: member.memberId,
      attendanceCount: member.count,
    })) ?? []
  const effectiveSort = effectiveMemberSort(sortableMembers, sort, { attendance: true })
  const sortedMembers = sortMembers(sortableMembers, effectiveSort, summaryResult?.today ?? '')
  useLayoutEffect(() => {
    if (!current.loading && !current.error) return
    const previous = lastFocused.current
    const active = document.activeElement
    if (!previous || (previous.isConnected && !previous.matches(':disabled'))) return
    if (active !== document.body && active !== previous) return
    searchRef.current?.focus({ preventScroll: true })
  }, [current.loading, current.error])
  const range = current.result
  const serverToday = range?.today ?? resolvedRange?.today
  if (
    range &&
    (resolvedRange?.revision !== applied.revision ||
      resolvedRange.today !== range.today ||
      resolvedRange.startDate !== range.startDate ||
      resolvedRange.endDate !== range.endDate)
  )
    setResolvedRange({
      revision: applied.revision,
      draftRevision: applied.draftRevision,
      today: range.today,
      startDate: range.startDate,
      endDate: range.endDate,
    })
  const displayedDraft =
    resolvedRange &&
    resolvedRange.revision === applied.revision &&
    draft.revision === applied.draftRevision
      ? { ...draft, startDate: resolvedRange.startDate, endDate: resolvedRange.endDate }
      : draft

  function retry() {
    setApplied((currentApplied) => ({ ...currentApplied, revision: currentApplied.revision + 1 }))
  }

  function refreshSummary() {
    if (!summaryResult) return
    setApplied((currentApplied) => ({
      ...currentApplied,
      selection: { startDate: summaryResult.startDate, endDate: summaryResult.endDate },
      filters:
        current.invalidProductFilter && scopedResult
          ? scopedResult.filters
          : currentApplied.filters,
      selectedMemberId: selectedMember?.memberId,
      revision: currentApplied.revision + 1,
    }))
  }

  function renderQueryStatus() {
    if (current.loading) return <p role="status">출석 기록을 불러오는 중입니다.</p>
    if (current.error)
      return (
        <>
          <p role="alert">{current.error}</p>
          <Button size="lg" variant="outline" type="button" onClick={retry}>
            출석 다시 조회
          </Button>
        </>
      )
    return null
  }

  return (
    <Card asChild>
      <section
        className="panel"
        aria-label="기간별 출석 기록"
        aria-busy={current.loading}
        onFocusCapture={(event) => {
          if (event.target instanceof HTMLElement) lastFocused.current = event.target
        }}
        onBlurCapture={(event) => {
          const previous = event.target
          if (!(previous instanceof HTMLElement) || previous !== lastFocused.current) return
          if (previous.isConnected && !previous.matches(':disabled')) lastFocused.current = null
        }}
      >
        <form
          className="attendance-range-filter"
          noValidate
          onSubmit={(event) => {
            event.preventDefault()
            const selection: AttendanceRangeSelection =
              displayedDraft.period === 'custom'
                ? { startDate: displayedDraft.startDate, endDate: displayedDraft.endDate }
                : { period: displayedDraft.period }
            if ('startDate' in selection) {
              try {
                resolveAttendanceRange(selection, serverToday ?? '')
              } catch {
                setInputError(
                  '시작일과 종료일을 확인해주세요. 시작일은 종료일보다 늦을 수 없습니다.',
                )
                return
              }
            }
            setInputError('')
            setDraft(displayedDraft)
            setApplied({
              selection,
              filters: {
                q: displayedDraft.q.trim(),
                includeExpired: displayedDraft.includeExpired,
                ...(displayedDraft.productIds.length
                  ? { productIds: displayedDraft.productIds }
                  : {}),
              },
              selectedMemberId: selectedMember?.memberId,
              draftRevision: displayedDraft.revision,
              revision: applied.revision + 1,
            })
          }}
        >
          <label className="date-filter-field attendance-period-field">
            조회 기간
            <SelectControl
              value={displayedDraft.period}
              disabled={!serverToday}
              onChange={(event) => {
                const selected = PERIOD_OPTIONS.find(
                  (option) => option.value === event.target.value,
                )
                if (!selected || !serverToday) return
                const dates =
                  selected.value === 'custom'
                    ? { startDate: displayedDraft.startDate, endDate: displayedDraft.endDate }
                    : resolveAttendanceRange({ period: selected.value }, serverToday)
                setDraft({
                  ...displayedDraft,
                  ...dates,
                  period: selected.value,
                  revision: displayedDraft.revision + 1,
                })
                setInputError('')
              }}
            >
              {PERIOD_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </SelectControl>
          </label>
          <label className="date-filter-field">
            시작일
            <Input
              type="date"
              required
              disabled={!serverToday}
              value={displayedDraft.startDate}
              aria-invalid={Boolean(inputError)}
              aria-describedby={inputError ? 'attendance-range-error' : undefined}
              onChange={(event) => {
                setDraft({
                  ...displayedDraft,
                  period: 'custom',
                  startDate: event.target.value,
                  revision: displayedDraft.revision + 1,
                })
                setInputError('')
              }}
            />
          </label>
          <label className="date-filter-field">
            종료일
            <Input
              type="date"
              required
              disabled={!serverToday}
              value={displayedDraft.endDate}
              aria-invalid={Boolean(inputError)}
              aria-describedby={inputError ? 'attendance-range-error' : undefined}
              onChange={(event) => {
                setDraft({
                  ...displayedDraft,
                  period: 'custom',
                  endDate: event.target.value,
                  revision: displayedDraft.revision + 1,
                })
                setInputError('')
              }}
            />
          </label>
          <label className="date-filter-field attendance-name-field">
            이름
            <Input
              type="search"
              ref={searchRef}
              value={displayedDraft.q}
              onChange={(event) => setDraft({ ...displayedDraft, q: event.currentTarget.value })}
              placeholder="이름 검색"
              autoComplete="off"
            />
          </label>
          <AttendanceProductFilter
            branchId={branch.id}
            value={displayedDraft.productIds}
            onChange={(productIds) => setDraft({ ...displayedDraft, productIds })}
          />
          <div className="date-filter-field">
            <span>회원권 상태</span>
            <label className="attendance-expired-field">
              <input
                type="checkbox"
                checked={displayedDraft.includeExpired}
                onChange={(event) =>
                  setDraft({ ...displayedDraft, includeExpired: event.currentTarget.checked })
                }
              />
              만료 회원 포함
            </label>
          </div>
          <MemberSortControl
            members={sortableMembers}
            sort={sort}
            onChange={setSort}
            attendance
            disabled={!summaryResult || !summaryEnabled}
          />
          <Button
            className="attendance-query-button"
            size="lg"
            type="submit"
            disabled={current.loading}
          >
            조회
          </Button>
          {inputError && (
            <p
              className="form-error attendance-range-error"
              id="attendance-range-error"
              role="alert"
            >
              {inputError}
            </p>
          )}
        </form>
        {renderQueryStatus()}
        {summaryResult && (
          <AttendanceSummaryPanel
            result={summaryResult}
            members={sortedMembers}
            revision={
              current.result ? applied.revision : (scopedResult?.revision ?? applied.revision)
            }
            enabled={summaryEnabled}
            selectedMember={selectedMember}
            onSelect={setSelectedMember}
            onRefreshSummary={refreshSummary}
          />
        )}
      </section>
    </Card>
  )
}

function MemberAttendancePanel({
  memberId,
  revision,
  onCorrect,
}: {
  memberId: string
  revision: number
  onCorrect?: (entry: AttendanceEntry, opener: HTMLButtonElement) => void
}) {
  const branch = useBranch()
  const prefix = useId()
  const [selected, setSelected] = useState(0)
  const buttons = useRef<(HTMLButtonElement | null)[]>([])
  const [retryRevision, setRetryRevision] = useState(0)
  const state = useAdminAttendance(branch.id, memberId, null, revision + retryRevision)
  const tabs = ['회원 출석 이력', '출석 변경 이력']
  function navigate(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const destinations: Record<string, number> = {
      ArrowLeft: 1 - index,
      ArrowRight: 1 - index,
      Home: 0,
      End: 1,
    }
    const next = destinations[event.key]
    if (next === undefined) return
    event.preventDefault()
    setSelected(next)
    buttons.current[next]?.focus()
  }
  function renderEntries() {
    if (state.loading) return <p role="status">출석 기록을 불러오는 중입니다.</p>
    if (state.error)
      return (
        <>
          <p role="alert">{state.error}</p>
          <Button
            size="lg"
            variant="outline"
            type="button"
            onClick={() => setRetryRevision((value) => value + 1)}
          >
            출석 다시 조회
          </Button>
        </>
      )
    return <AttendanceEntries entries={state.result?.entries ?? []} onCorrect={onCorrect} />
  }
  return (
    <Card asChild>
      <section className="panel" aria-label="출석 이력">
        <TabsList className="member-history-tabs" role="tablist" aria-label="출석 이력 종류">
          {tabs.map((tab, index) => (
            <TabsTrigger
              key={tab}
              ref={(button) => {
                buttons.current[index] = button
              }}
              id={`${prefix}-tab-${index}`}
              type="button"
              role="tab"
              className="member-detail-tab"
              aria-controls={`${prefix}-panel-${index}`}
              aria-selected={selected === index}
              tabIndex={selected === index ? 0 : -1}
              onClick={() => setSelected(index)}
              onKeyDown={(event) => navigate(event, index)}
            >
              {tab}
            </TabsTrigger>
          ))}
        </TabsList>
        <div
          id={`${prefix}-panel-0`}
          role="tabpanel"
          aria-labelledby={`${prefix}-tab-0`}
          tabIndex={0}
          hidden={selected !== 0}
        >
          <section aria-label="회원 출석 이력" aria-busy={state.loading}>
            <h2>회원 출석 이력</h2>
            {renderEntries()}
          </section>
        </div>
        <div
          id={`${prefix}-panel-1`}
          role="tabpanel"
          aria-labelledby={`${prefix}-tab-1`}
          tabIndex={0}
          hidden={selected !== 1}
        >
          <AttendanceChangesPanel branchId={branch.id} memberId={memberId} revision={revision} />
        </div>
      </section>
    </Card>
  )
}

export function AdminAttendancePanel({
  memberId = null,
  revision = 0,
  onCorrect,
}:
  | {
      memberId: string
      revision?: number
      onCorrect?: (entry: AttendanceEntry, opener: HTMLButtonElement) => void
    }
  | { memberId?: null; revision?: never; onCorrect?: never }) {
  const branch = useBranch()
  if (memberId)
    return (
      <MemberAttendancePanel
        key={`${branch.id}:${memberId}`}
        memberId={memberId}
        revision={revision}
        onCorrect={onCorrect}
      />
    )
  return <BranchAttendancePanel key={branch.id} />
}

export function ManagedAttendancePage() {
  const branch = useBranch()
  return (
    <>
      <div className="page-heading">
        <h1>출석 기록</h1>
      </div>
      <AdminAttendancePanel key={branch.id} />
    </>
  )
}
