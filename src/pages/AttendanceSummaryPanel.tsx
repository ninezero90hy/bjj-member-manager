import { UNLIMITED_WEEKLY_ATTENDANCE_DAYS } from '../domain/membershipProductTerms'
import type { AttendanceContract } from '../domain/adminAttendance'
import { Button } from '../components/ui/button'
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { Link } from 'react-router'
import { AttendanceCalendar } from './AttendanceCalendar'
import { AttendanceEntries } from './AttendanceEntries'
import { useBranch } from '../hooks/useBranch'
import { useMemberAttendanceRange } from '../hooks/useMemberAttendanceRange'
import {
  matchesAttendanceMemberRange,
  type AttendanceMember,
  type AttendanceMembersQueryResult,
  type AttendanceMembersResult,
} from '../domain/attendanceMembers'
import type { AttendanceMemberRange } from '../domain/adminAttendance'
import '../styles/attendance-calendar.css'

function SelectedMemberAttendance({
  member,
  summary,
  revision,
  synchronizingAttempted,
  preparedDetails,
  onSynchronize,
  onSynchronized,
  onRetry,
  headingRef,
  onReadinessChange,
  readinessKey,
  onReturnToRow,
}: {
  member: AttendanceMember
  summary: AttendanceMembersResult
  revision: number
  synchronizingAttempted: boolean
  preparedDetails?: AttendanceMemberRange
  onSynchronize: () => void
  onSynchronized: () => void
  onRetry: () => void
  headingRef: RefObject<HTMLHeadingElement | null>
  onReadinessChange: (key: string, ready: boolean) => void
  readinessKey: string
  onReturnToRow: () => void
}) {
  const branch = useBranch()
  const [retryRevision, setRetryRevision] = useState(0)
  const fetchedDetails = useMemberAttendanceRange(
    branch.id,
    member.memberId,
    { startDate: summary.startDate, endDate: summary.endDate },
    revision + retryRevision,
    !preparedDetails,
  )
  const details = preparedDetails
    ? { loading: false, result: preparedDetails, error: undefined }
    : fetchedDetails
  const mismatch = Boolean(
    details.result && !matchesAttendanceMemberRange(member, summary, details.result),
  )

  useEffect(() => {
    if (!mismatch || synchronizingAttempted) return
    onSynchronize()
  }, [mismatch, synchronizingAttempted, onSynchronize])

  useEffect(() => {
    if (!details.result || mismatch || !synchronizingAttempted) return
    onSynchronized()
  }, [details.result, mismatch, synchronizingAttempted, onSynchronized])

  const ready = Boolean(details.result && !mismatch && !details.loading && !details.error)

  useLayoutEffect(() => {
    onReadinessChange(readinessKey, ready)
    return () => onReadinessChange(readinessKey, false)
  }, [ready, readinessKey, onReadinessChange])

  function retryDetails() {
    setRetryRevision((current) => current + 1)
  }

  function renderResult() {
    if (details.loading) return <p role="status">출석 기록을 불러오는 중입니다.</p>
    if (details.error)
      return (
        <div className="attendance-calendar-error">
          <p role="alert">{details.error}</p>
          <Button size="lg" type="button" variant="outline" onClick={retryDetails}>
            출석 기록 다시 불러오기
          </Button>
        </div>
      )
    if (!details.result) return null
    if (mismatch && !synchronizingAttempted)
      return <p role="status">출석 기준일과 횟수를 다시 확인하고 있습니다.</p>
    if (mismatch)
      return (
        <div className="attendance-calendar-error">
          <p role="alert">출석 기준일 또는 횟수가 변경되었습니다. 다시 불러와 확인해주세요.</p>
          <Button size="lg" type="button" variant="outline" onClick={onRetry}>
            출석 기록 다시 불러오기
          </Button>
        </div>
      )
    return (
      <>
        <AttendanceCalendar
          startDate={summary.startDate}
          endDate={summary.endDate}
          entries={details.result.entries}
        />
        <details className="attendance-calendar-records">
          <summary>상세 기록 펼치기</summary>
          <AttendanceEntries entries={details.result.entries} showMember={false} />
        </details>
      </>
    )
  }

  return (
    <section
      className="attendance-calendar-selection"
      aria-label="선택 회원 출석 기록"
      aria-busy={details.loading}
    >
      <h3 ref={headingRef} tabIndex={-1} data-member-id={member.memberId} data-ready={ready}>
        <Link to={`/admin/${branch.slug}/members/${member.memberId}`}>{member.name}</Link>
      </h3>
      <Button
        size="lg"
        variant="outline"
        type="button"
        className="attendance-calendar-return"
        disabled={!ready}
        onClick={onReturnToRow}
      >
        선택 행으로 돌아가기
      </Button>
      {details.result && !mismatch && !details.loading && !details.error && (
        <p className="attendance-calendar-total">기간 전체 총 {details.result.entries.length}회</p>
      )}
      <p className="attendance-calendar-period">
        {summary.startDate} ~ {summary.endDate}
      </p>
      <p className="attendance-calendar-identity">
        전화 끝번호 {member.phoneLast4}
        <span>ID {member.memberId}</span>
      </p>
      {renderResult()}
    </section>
  )
}

/** 서버가 조회 조건으로 확정한 회원 목록과 선택한 한 명의 같은 기간 달력을 표시한다. */
function attendanceContractLabel(contract: AttendanceContract) {
  if (contract.type === 'sessions') return `횟수권 남은 ${contract.remainingSessions}회`
  return contract.weeklyAttendanceDays === UNLIMITED_WEEKLY_ATTENDANCE_DAYS
    ? '개월권 무제한'
    : `개월권 주${contract.weeklyAttendanceDays}`
}

export function AttendanceSummaryPanel({
  result,
  revision,
  enabled = true,
  selectedMember,
  onSelect,
  onRefreshSummary,
}: {
  result: AttendanceMembersQueryResult
  revision: number
  enabled?: boolean
  selectedMember: AttendanceMember | null
  onSelect: (member: AttendanceMember | null) => void
  onRefreshSummary: () => void
}) {
  const [attemptedKeys, setAttemptedKeys] = useState<string[]>([])
  const [manuallySelectedResult, setManuallySelectedResult] = useState<AttendanceMembersResult>()
  const synchronizationAttempts = useRef(new Set<string>())
  const headingRef = useRef<HTMLHeadingElement>(null)
  const selectedRowRef = useRef<HTMLButtonElement>(null)
  const fallbackRef = useRef<HTMLHeadingElement>(null)
  const [readySelection, setReadySelection] = useState<string | null>(null)
  const reportReadiness = useCallback((key: string, ready: boolean) => {
    setReadySelection((current) => {
      if (ready) return key
      if (current === key) return null
      return current
    })
  }, [])
  const members = result.members
  const selectedId = selectedMember?.memberId
  const showSelectionNotice = Boolean(result.excludedSelectedMemberId && !selectedMember)

  if (!enabled) return null

  function focusAndScroll(target: HTMLElement | null) {
    if (!target || !target.isConnected) return
    target.focus({ preventScroll: true })
    target.scrollIntoView({ block: 'center', inline: 'nearest' })
  }

  function renderMembers() {
    if (members.length === 0 && !result.q && result.includeExpired && !result.productIds?.length)
      return <p>등록된 회원과 출석 기록이 없습니다.</p>
    if (members.length === 0) return <p>검색 결과가 없습니다.</p>

    return (
      <div
        className="attendance-calendar-workspace"
        style={{ gridTemplateRows: `repeat(${members.length}, 44px) auto` }}
      >
        <div className="attendance-calendar-members" role="group" aria-label="회원별 출석 목록">
          {members.map((member) => {
            const selected = member.memberId === selectedId
            const selectionKey = `${result.branchId}:${member.memberId}:${result.startDate}:${result.endDate}`
            const readinessKey = `${selectionKey}:${revision}`
            const ready = readySelection === readinessKey

            function currentReadyHeading() {
              const heading = headingRef.current
              if (!selected || !ready || heading?.dataset.memberId !== selectedId) return null
              if (heading.dataset.ready !== 'true') return null
              return heading
            }

            function moveToCalendar() {
              focusAndScroll(currentReadyHeading())
            }

            function returnToRow() {
              if (!currentReadyHeading()) return
              const row = selectedRowRef.current
              if (row && row.dataset.memberId === selectedId && row.isConnected) {
                focusAndScroll(row)
                return
              }
              focusAndScroll(fallbackRef.current)
            }

            function synchronizeCounts() {
              if (synchronizationAttempts.current.has(selectionKey)) return
              synchronizationAttempts.current.add(selectionKey)
              setAttemptedKeys((current) => [...current, selectionKey])
              onRefreshSummary()
            }

            function clearSynchronizationAttempt() {
              synchronizationAttempts.current.delete(selectionKey)
              setAttemptedKeys((current) => current.filter((key) => key !== selectionKey))
            }

            function retryCounts() {
              clearSynchronizationAttempt()
              onRefreshSummary()
            }

            return (
              <div className="attendance-calendar-member" key={member.memberId}>
                <div className="attendance-calendar-member-row">
                  <Button
                    size="lg"
                    variant="ghost"
                    ref={selected ? selectedRowRef : undefined}
                    data-member-id={member.memberId}
                    type="button"
                    className="attendance-calendar-member-choice"
                    aria-label={`${member.name} 출석 기록 보기`}
                    aria-describedby={`attendance-count-${member.memberId}${member.expired ? ` attendance-expired-${member.memberId}` : ''}`}
                    aria-pressed={selected}
                    onClick={() => {
                      if (!selected) setReadySelection(null)
                      setManuallySelectedResult(result)
                      onSelect(member)
                    }}
                  >
                    <span className="attendance-calendar-member-name">
                      <span>{member.name}</span>
                      {member.expired && (
                        <span
                          id={`attendance-expired-${member.memberId}`}
                          className="attendance-calendar-expired"
                        >
                          만료
                        </span>
                      )}
                      {member.contract && (
                        <span className="attendance-calendar-contract">
                          {attendanceContractLabel(member.contract)}
                        </span>
                      )}
                    </span>
                    <span
                      id={`attendance-count-${member.memberId}`}
                      className="attendance-calendar-member-count"
                    >
                      {member.count}회
                    </span>
                  </Button>
                  {selected && (
                    <Button
                      size="lg"
                      variant="outline"
                      type="button"
                      className="attendance-calendar-go"
                      disabled={!ready}
                      onClick={moveToCalendar}
                    >
                      달력으로 이동
                    </Button>
                  )}
                </div>
                {selected && (
                  <SelectedMemberAttendance
                    key={selectionKey}
                    member={member}
                    summary={result}
                    revision={revision}
                    synchronizingAttempted={attemptedKeys.includes(selectionKey)}
                    preparedDetails={
                      manuallySelectedResult !== result &&
                      result.selectedAttendance?.memberId === member.memberId
                        ? result.selectedAttendance
                        : undefined
                    }
                    onSynchronize={synchronizeCounts}
                    onSynchronized={clearSynchronizationAttempt}
                    onRetry={retryCounts}
                    headingRef={headingRef}
                    readinessKey={readinessKey}
                    onReadinessChange={reportReadiness}
                    onReturnToRow={returnToRow}
                  />
                )}
              </div>
            )
          })}
        </div>
        {!members.some((member) => member.memberId === selectedId) && (
          <p className="attendance-calendar-selection-prompt">
            출석 기록을 확인할 회원을 선택해주세요.
          </p>
        )}
      </div>
    )
  }

  return (
    <div className="attendance-calendar-panel">
      <div className="attendance-query-reference">
        <h3 ref={fallbackRef} tabIndex={-1}>
          회원별 출석 목록
        </h3>
        <p>
          출석 조회 기간 {result.startDate} ~ {result.endDate}
        </p>
        <p>회원권 상태 기준일 {result.today} (한국 시간)</p>
      </div>
      {showSelectionNotice && (
        <p className="attendance-calendar-selection-notice" role="status">
          선택한 회원이 만료 회원 제외 조건으로 목록에서 제외되었습니다. 만료 회원을 포함해 다시
          조회한 뒤 회원을 선택해주세요.
        </p>
      )}
      {renderMembers()}
    </div>
  )
}
