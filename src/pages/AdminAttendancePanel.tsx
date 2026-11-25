import { Button } from '@montage-ui/core'
import { useId, useRef, useState, type KeyboardEvent } from 'react'
import { AttendanceChangesPanel } from './AttendanceChangesPanel'
import { useAdminAttendance } from '../hooks/useAdminAttendance'
import { useAttendanceRange } from '../hooks/useAttendanceRange'
import { useBranch } from '../hooks/useBranch'
import { AttendanceSummaryPanel } from './AttendanceSummaryPanel'
import { AttendanceEntries } from './AttendanceEntries'
import type { AttendanceEntry, AttendanceSummary } from '../domain/adminAttendance'
import { useAttendanceSummary } from '../hooks/useAttendanceSummary'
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
  revision: number
}

function BranchAttendancePanel() {
  const branch = useBranch()
  const [view, setView] = useState<'all' | 'summary'>('summary')
  const tabButtons = useRef<(HTMLButtonElement | null)[]>([])
  const [resolvedRange, setResolvedRange] = useState<{
    revision: number
    draftRevision: number
    today: string
    startDate: string
    endDate: string
  }>()
  const [draft, setDraft] = useState<AttendanceRangeDraft>({
    period: 'today',
    startDate: '',
    endDate: '',
    revision: 0,
  })
  const [applied, setApplied] = useState<{
    selection: AttendanceRangeSelection
    draftRevision: number
    revision: number
  }>({ selection: { period: 'today' }, draftRevision: 0, revision: 0 })
  const [inputError, setInputError] = useState('')
  const [lastSummary, setLastSummary] = useState<AttendanceSummary>()
  const full = useAttendanceRange(branch.id, applied.selection, applied.revision, view === 'all')
  const summary = useAttendanceSummary(
    branch.id,
    applied.selection,
    applied.revision,
    view === 'summary',
  )
  if (summary.result && summary.result !== lastSummary) setLastSummary(summary.result)
  const summaryResult = summary.result ?? lastSummary
  const current = view === 'all' ? full : summary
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

  function selectView(next: 'all' | 'summary') {
    if (next === view || current.loading) return
    setApplied({
      ...applied,
      revision: applied.revision + 1,
      draftRevision: resolvedRange?.draftRevision ?? applied.draftRevision,
      selection: resolvedRange
        ? { startDate: resolvedRange.startDate, endDate: resolvedRange.endDate }
        : applied.selection,
    })
    setView(next)
  }

  function navigateTabs(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const keys = ['ArrowLeft', 'ArrowRight', 'Home', 'End']
    if (current.loading || !keys.includes(event.key)) return
    event.preventDefault()
    const nextIndex = event.key === 'Home' ? 0 : 1 - index
    const targetIndex = event.key === 'End' ? 1 : nextIndex
    selectView(targetIndex === 0 ? 'summary' : 'all')
    tabButtons.current[targetIndex]?.focus()
  }

  function retry() {
    setApplied((currentApplied) => ({ ...currentApplied, revision: currentApplied.revision + 1 }))
  }

  function refreshSummary() {
    if (!summaryResult) return
    setApplied((currentApplied) => ({
      ...currentApplied,
      selection: { startDate: summaryResult.startDate, endDate: summaryResult.endDate },
      revision: currentApplied.revision + 1,
    }))
  }

  function renderQueryStatus() {
    if (current.loading) return <p role="status">출석 기록을 불러오는 중입니다.</p>
    if (current.error)
      return (
        <>
          <p role="alert">{current.error}</p>
          <Button className="montage-button" type="button" onClick={retry}>
            출석 다시 조회
          </Button>
        </>
      )
    return null
  }

  return (
    <section className="panel" aria-label="기간별 출석 기록" aria-busy={current.loading}>
      <form
        className="attendance-range-filter montage-member-pilot"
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
              setInputError('시작일과 종료일을 확인해주세요. 시작일은 종료일보다 늦을 수 없습니다.')
              return
            }
          }
          setInputError('')
          setDraft(displayedDraft)
          setApplied({
            selection,
            draftRevision: displayedDraft.revision,
            revision: applied.revision + 1,
          })
        }}
      >
        <label className="date-filter-field">
          조회 기간
          <SelectControl
            value={displayedDraft.period}
            disabled={!serverToday}
            onChange={(event) => {
              const selected = PERIOD_OPTIONS.find((option) => option.value === event.target.value)
              if (!selected || !serverToday) return
              const dates =
                selected.value === 'custom'
                  ? { startDate: displayedDraft.startDate, endDate: displayedDraft.endDate }
                  : resolveAttendanceRange({ period: selected.value }, serverToday)
              setDraft({ ...dates, period: selected.value, revision: displayedDraft.revision + 1 })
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
          <input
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
          <input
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
        <Button className="montage-button" size="large" type="submit" disabled={current.loading}>
          조회
        </Button>
        {inputError && (
          <p className="form-error attendance-range-error" id="attendance-range-error" role="alert">
            {inputError}
          </p>
        )}
      </form>
      <div className="member-detail-tabs attendance-tabs" role="tablist" aria-label="출석 보기">
        {[
          { id: 'summary', label: '회원별 출석' },
          { id: 'all', label: '전체 출석 기록' },
        ].map((tab, index) => (
          <button
            key={tab.id}
            ref={(button) => {
              tabButtons.current[index] = button
            }}
            id={`attendance-tab-${tab.id}`}
            className="member-detail-tab"
            type="button"
            role="tab"
            aria-disabled={current.loading}
            aria-controls={`attendance-panel-${tab.id}`}
            aria-selected={view === tab.id}
            tabIndex={view === tab.id ? 0 : -1}
            onClick={() => selectView(tab.id === 'all' ? 'all' : 'summary')}
            onKeyDown={(event) => navigateTabs(event, index)}
          >
            {tab.label}
          </button>
        ))}
      </div>
      {['summary', 'all'].map((tab) => (
        <div
          key={tab}
          id={`attendance-panel-${tab}`}
          role="tabpanel"
          aria-labelledby={`attendance-tab-${tab}`}
          tabIndex={0}
          hidden={view !== tab}
        >
          {view === tab && renderQueryStatus()}
          {tab === 'summary' && summaryResult && (
            <AttendanceSummaryPanel
              result={summaryResult}
              revision={applied.revision}
              enabled={view === 'summary' && !summary.loading && !summary.error}
              onRefreshSummary={refreshSummary}
            />
          )}
          {tab === 'all' && view === 'all' && !full.loading && !full.error && full.result && (
            <AttendanceEntries entries={full.result.entries} />
          )}
        </div>
      ))}
    </section>
  )
}

function MemberAttendancePanel({
  memberId,
  revision,
  onCorrect,
}: {
  memberId: string
  revision: number
  onCorrect: (entry: AttendanceEntry, opener: HTMLButtonElement) => void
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
            className="montage-button"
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
    <section className="panel" aria-label="출석 이력">
      <div className="member-history-tabs" role="tablist" aria-label="출석 이력 종류">
        {tabs.map((tab, index) => (
          <button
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
          </button>
        ))}
      </div>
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
      onCorrect: (entry: AttendanceEntry, opener: HTMLButtonElement) => void
    }
  | { memberId?: null; revision?: never; onCorrect?: never }) {
  const branch = useBranch()
  if (memberId && onCorrect)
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
