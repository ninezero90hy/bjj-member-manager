import { Button } from '@montage-ui/core'
import { useState } from 'react'
import { Link } from 'react-router'
import { AdminAttendanceMutation } from './AdminAttendanceMutation'
import { AttendanceChangesPanel } from './AttendanceChangesPanel'
import { useAdminAttendance } from '../hooks/useAdminAttendance'
import { useAttendanceRange } from '../hooks/useAttendanceRange'
import { useBranch } from '../hooks/useBranch'
import { EmptyState, PageHeading } from '../components/shared'
import { SelectControl } from '../components/SelectControl'
import { formatKoreanTime } from '../domain/dateTime'
import {
  resolveAttendanceRange,
  type AttendanceEntry,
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

function AttendanceEntries({
  entries,
  memberId = null,
  onSaved = () => undefined,
}: {
  entries: AttendanceEntry[]
  memberId?: string | null
  onSaved?: () => void
}) {
  const branch = useBranch()
  if (!entries.length)
    return (
      <EmptyState title="저장된 출석이 없습니다">이 조회 범위에 저장된 출석이 없습니다.</EmptyState>
    )
  return (
    <div className="table-scroll" role="region" aria-label="출석 기록 표" tabIndex={0}>
      <table>
        <thead>
          <tr>
            <th>회원</th>
            <th>한국 날짜</th>
            <th>출석 시각</th>
            <th>등록 경로</th>
            <th>사유</th>
          </tr>
        </thead>
        <tbody>
          {entries.map((entry) => (
            <tr key={entry.id}>
              <td>
                <Link to={`/admin/${branch.slug}/members/${entry.memberId}`}>{entry.name}</Link>
              </td>
              <td>{entry.attendanceDate}</td>
              <td>{formatKoreanTime(entry.checkedInAt)}</td>
              <td>{entry.source === 'admin' ? '관리자' : '태블릿'}</td>
              <td>
                {entry.reason || '—'}
                {memberId && (
                  <AdminAttendanceMutation
                    key={`${entry.id}:${entry.version}`}
                    branchId={branch.id}
                    memberId={memberId}
                    entry={entry}
                    onSaved={onSaved}
                  />
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function BranchAttendancePanel() {
  const branch = useBranch()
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
  const {
    loading,
    result,
    error,
    today: serverToday,
  } = useAttendanceRange(branch.id, applied.selection, applied.revision)
  const displayedDraft =
    result && draft.revision === applied.draftRevision
      ? { ...draft, startDate: result.startDate, endDate: result.endDate }
      : draft

  function renderResult() {
    if (loading) return <p role="status">출석 기록을 불러오는 중입니다.</p>
    if (error) return <p role="alert">{error}</p>
    if (!result) return null
    return (
      <>
        <p className="table-caption" aria-live="polite">
          조회 기간: {result.startDate} ~ {result.endDate} (한국 시간) · 전체{' '}
          {result.entries.length}건
        </p>
        <AttendanceEntries entries={result.entries} />
      </>
    )
  }

  return (
    <section className="panel" aria-label="기간별 출석 기록" aria-busy={loading}>
      <h2>기간별 출석 기록</h2>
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
        <Button className="montage-button" size="large" type="submit" disabled={loading}>
          조회
        </Button>
        {inputError && (
          <p className="form-error attendance-range-error" id="attendance-range-error" role="alert">
            {inputError}
          </p>
        )}
      </form>
      <p className="helper-text">기간을 선택하거나 날짜를 입력한 뒤 조회를 눌러주세요.</p>
      {renderResult()}
    </section>
  )
}

function MemberAttendancePanel({ memberId }: { memberId: string }) {
  const branch = useBranch()
  const [page, setPage] = useState(1)
  const [revision, setRevision] = useState(0)
  const state = useAdminAttendance(branch.id, memberId, null, page, revision)
  function renderEntries() {
    if (state.loading) return <p role="status">출석 기록을 불러오는 중입니다.</p>
    if (state.error) return <p role="alert">{state.error}</p>
    return (
      <AttendanceEntries
        entries={state.result?.entries ?? []}
        memberId={memberId}
        onSaved={() => setRevision(revision + 1)}
      />
    )
  }
  return (
    <section className="panel" aria-label="회원 출석 이력" aria-busy={state.loading}>
      <h2>회원 출석 이력</h2>
      <AdminAttendanceMutation
        branchId={branch.id}
        memberId={memberId}
        onSaved={() => setRevision(revision + 1)}
      />
      {renderEntries()}
      <nav className="pagination" aria-label="출석 페이지">
        <button
          className="button button-outline"
          disabled={state.loading || page === 1}
          onClick={() => setPage(page - 1)}
          aria-label="이전 출석 페이지"
        >
          이전
        </button>
        <span className="pagination-current" aria-current="page">
          {page}페이지
        </span>
        <button
          className="button button-outline"
          disabled={state.loading || !state.result?.pagination.hasMore}
          onClick={() => setPage(page + 1)}
          aria-label="다음 출석 페이지"
        >
          다음
        </button>
      </nav>
      <AttendanceChangesPanel branchId={branch.id} memberId={memberId} revision={revision} />
      <p className="helper-text">저장된 출석을 한국 날짜·시각으로 표시합니다.</p>
    </section>
  )
}

export function AdminAttendancePanel({ memberId = null }: { memberId?: string | null }) {
  const branch = useBranch()
  if (memberId)
    return <MemberAttendancePanel key={`${branch.id}:${memberId}`} memberId={memberId} />
  return <BranchAttendancePanel key={branch.id} />
}

export function ManagedAttendancePage() {
  const branch = useBranch()
  return (
    <>
      <PageHeading
        eyebrow="ATTENDANCE"
        title="출석 기록"
        description="원하는 기간의 출석 기록을 한 번에 확인합니다."
      />
      <AdminAttendancePanel key={branch.id} />
    </>
  )
}
