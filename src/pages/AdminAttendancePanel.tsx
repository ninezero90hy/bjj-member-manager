import { QueryFailureNotice } from '../components/QueryFailureNotice'
import { todayInSeoul } from '../domain/membership'
import { InfoNotice } from '../components/InfoNotice'
import { useAttendanceFilterApplication } from '../hooks/useAttendanceFilterApplication'
import { useLoaderData } from 'react-router'
import { MemberSortControl } from '../components/MemberSortControl'
import { effectiveMemberSort, sortMembers } from '../domain/memberSort'
import { useMemberSort } from '../hooks/useMemberSort'
import type { AttendanceRouteData } from '../services/attendanceRoutes'
import { Button } from '../components/ui/button'
import { Card } from '../components/ui/card'
import { Input } from '../components/ui/input'
import { TabsList, TabsTrigger } from '../components/ui/tabs'
import { useCallback, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { AttendanceChangesPanel } from './AttendanceChangesPanel'
import { useAdminAttendance } from '../hooks/useAdminAttendance'
import { useAdminAuth } from '../hooks/useAdminAuth'
import { useBranch } from '../hooks/useBranch'
import { AttendanceSummaryPanel } from './AttendanceSummaryPanel'
import { AttendanceProductFilter } from './AttendanceProductFilter'
import { AttendanceEntries } from './AttendanceEntries'
import type { AttendanceEntry } from '../domain/adminAttendance'
import {
  type AttendanceMember,
  type AttendanceMembersQueryResult,
} from '../domain/attendanceMembers'
import { SelectControl } from '../components/SelectControl'
import { resolveAttendanceRange, type AttendanceRangePreset } from '../domain/adminAttendance'

const PERIOD_OPTIONS = [
  { value: 'today', label: '오늘' },
  { value: '1m', label: '최근 1개월' },
  { value: '3m', label: '최근 3개월' },
  { value: '6m', label: '최근 6개월' },
  { value: '12m', label: '최근 12개월' },
  { value: 'custom', label: '직접 지정' },
] satisfies { value: AttendanceRangePreset | 'custom'; label: string }[]
function BranchAttendancePanel() {
  const branch = useBranch()
  const { mode, epoch } = useAdminAuth()
  const lastFocused = useRef<HTMLElement | null>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const productHintId = useId()
  const loaded = useLoaderData<AttendanceRouteData>()
  const initial = loaded.resource === 'members' ? loaded : undefined
  const [selectedMember, setSelectedMember] = useState<AttendanceMember | null>(null)
  const clearSelection = useCallback(() => setSelectedMember(null), [])
  const [retryRevision, setRetryRevision] = useState<number>()
  const {
    draft,
    setDraft,
    current,
    composing,
    setComposing,
    applied,
    waiting,
    startError,
    endError,
    nameError,
    retry,
    refreshRange,
  } = useAttendanceFilterApplication(branch.id, initial, selectedMember?.memberId, clearSelection)
  const [lastResult, setLastResult] = useState<{
    result: AttendanceMembersQueryResult
    epoch: number
    revision: number
  }>()
  if (current.result && current.result !== lastResult?.result)
    setLastResult({
      result: current.result,
      epoch,
      revision: applied.revision,
    })
  const scopedResult =
    mode === 'authenticated' &&
    lastResult?.epoch === epoch &&
    lastResult.result.branchId === branch.id
      ? lastResult
      : undefined
  const summaryResult = current.result ?? scopedResult?.result
  const serverToday = summaryResult?.today ?? todayInSeoul()
  const appliedPresetMatches =
    'period' in applied.selection && applied.selection.period === draft.period
  const confirmedRange =
    !waiting && appliedPresetMatches ? (current.result ?? applied.refreshRange) : undefined
  const presetRange =
    draft.period !== 'custom'
      ? (confirmedRange ?? resolveAttendanceRange({ period: draft.period }, serverToday))
      : undefined
  const displayedDraft = presetRange
    ? { ...draft, startDate: presetRange.startDate, endDate: presetRange.endDate }
    : draft
  const summaryEnabled = !waiting && !current.loading && !current.error
  if (current.error && selectedMember) setSelectedMember(null)
  if (summaryEnabled && current.result && selectedMember) {
    const currentSelectedMember =
      current.result.members.find((member) => member.memberId === selectedMember.memberId) ?? null
    if (currentSelectedMember !== selectedMember) setSelectedMember(currentSelectedMember)
  }
  const pending = waiting || current.loading
  const retrying = pending && retryRevision === applied.revision && !waiting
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
  function refreshSummary() {
    if (!summaryResult) return
    refreshRange(summaryResult.startDate, summaryResult.endDate)
  }

  function renderQueryStatus() {
    if (current.error || retrying)
      return (
        <QueryFailureNotice
          message="출석 기록을 불러오지 못했습니다."
          detail={current.invalidProductFilter ? current.error : undefined}
          pending={retrying}
          disabled={pending || Boolean(startError || endError || nameError || composing)}
          onRetry={() => {
            clearSelection()
            setRetryRevision(applied.revision + 1)
            retry()
          }}
        />
      )
    if (pending) return <p role="status">출석 기록을 불러오는 중입니다.</p>
    return null
  }

  return (
    <Card asChild>
      <section
        className="panel attendance-records-panel"
        aria-label="기간별 출석 기록"
        aria-busy={pending}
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
          onSubmit={(event) => event.preventDefault()}
        >
          <label className="date-filter-field attendance-period-field">
            조회 기간
            <SelectControl
              value={displayedDraft.period}
              onChange={(event) => {
                const selected = PERIOD_OPTIONS.find(
                  (option) => option.value === event.target.value,
                )
                if (!selected) return
                const dates =
                  selected.value === 'custom'
                    ? { startDate: displayedDraft.startDate, endDate: displayedDraft.endDate }
                    : resolveAttendanceRange({ period: selected.value }, serverToday)
                setDraft({
                  ...displayedDraft,
                  ...dates,
                  period: selected.value,
                  inheritedPeriod:
                    selected.value === 'custom' && draft.period !== 'custom'
                      ? draft.period
                      : undefined,
                })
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
              aria-label="시작일"
              required
              value={displayedDraft.startDate}
              aria-invalid={Boolean(startError)}
              aria-describedby={startError ? 'attendance-start-error' : undefined}
              onChange={(event) => {
                setDraft({
                  ...displayedDraft,
                  period: 'custom',
                  inheritedPeriod: undefined,
                  startDate: event.target.value,
                })
              }}
            />
            {startError && (
              <span id="attendance-start-error" className="form-error" role="alert">
                {startError}
              </span>
            )}
          </label>
          <label className="date-filter-field">
            종료일
            <Input
              type="date"
              aria-label="종료일"
              required
              value={displayedDraft.endDate}
              aria-invalid={Boolean(endError)}
              aria-describedby={endError ? 'attendance-end-error' : undefined}
              onChange={(event) => {
                setDraft({
                  ...displayedDraft,
                  period: 'custom',
                  inheritedPeriod: undefined,
                  endDate: event.target.value,
                })
              }}
            />
            {endError && (
              <span id="attendance-end-error" className="form-error" role="alert">
                {endError}
              </span>
            )}
          </label>
          <label className="date-filter-field attendance-name-field">
            이름
            <Input
              type="search"
              ref={searchRef}
              value={displayedDraft.q}
              onCompositionStart={() => setComposing(true)}
              onCompositionEnd={(event) => {
                setDraft({ ...displayedDraft, q: event.currentTarget.value })
                setComposing(false)
              }}
              onChange={(event) => setDraft({ ...displayedDraft, q: event.currentTarget.value })}
              aria-label="이름"
              aria-invalid={Boolean(nameError)}
              aria-describedby={nameError ? 'attendance-name-error' : undefined}
              placeholder="이름 검색"
              autoComplete="off"
            />
            {nameError && (
              <span id="attendance-name-error" className="form-error" role="alert">
                {nameError}
              </span>
            )}
          </label>
          <div className="attendance-product-filter-group">
            <AttendanceProductFilter
              branchId={branch.id}
              value={displayedDraft.productIds}
              descriptionId={productHintId}
              onChange={(productIds) => setDraft({ ...displayedDraft, productIds })}
            />
            <InfoNotice className="attendance-product-hint" id={productHintId}>
              조회 기간에 선택한 상품으로 출석한 회원을 표시합니다.
            </InfoNotice>
          </div>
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
    return (
      <AttendanceEntries
        currentMemberId={memberId}
        entries={state.result?.entries ?? []}
        onCorrect={onCorrect}
      />
    )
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
